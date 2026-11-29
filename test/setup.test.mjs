import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkAgentDefinition, checkAutonomyPolicy } from '@vidoxlabs/seed';

import { loadSetupScript } from '../src/setup/script.mjs';
import { runSetupFlow, routesFromAnswers } from '../src/setup/flow.mjs';
import { readAnswersFile } from '../src/setup/answers.mjs';
import {
  buildAnswers, buildDefinition, buildPolicy, readAnswers, readDefinition, readPolicy, setupIds, writeSetupRecords
} from '../src/setup/store.mjs';
import { setupReadiness } from '../src/setup/readiness.mjs';
import { setupCommand, configureRoutes } from '../src/cli/setup.mjs';
import { writeProviderConfig } from '../src/cli/config.mjs';
import { storeTool } from '../src/setup/credential-store.mjs';
import { stubStore } from './fixtures/stub-store.mjs';
import { BloomError } from '../src/errors.mjs';

const bin = fileURLToPath(new URL('../bin/bloom.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/setup-level-2.json', import.meta.url));
const marker = 'bloom-setup-endpoint-marker';
const base = 'https://' + marker + '.invalid/v1';
const { script, digest, stepsById } = loadSetupScript();

function tempDirectory(t) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'bloom-setup-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** A line feeder for the flow: pops one scripted line per question. */
function feeder(lines) {
  const queue = [...lines];
  const output = [];
  return {
    input: async () => queue.shift() ?? null,
    output: (text) => output.push(text),
    outputLines: output,
    remaining: () => queue.length
  };
}

// One full pass: begin, local-model route, advanced, level 2, inline, no context routes,
// blank agent with its three identity lines, finish.
const fullPass = [
  '1',
  '3',
  '2',
  '2',
  '2',
  '',
  '4',
  'Scout', 'Curious, careful, and plain-spoken', 'Read the workspace and summarize what it finds',
  '1'
];

test('the shipped setup script is the canonical copy and preselects nothing', () => {
  assert.equal(digest.length, 64);
  const text = readFileSync(new URL('../src/setup/setup-script.json', import.meta.url), 'utf8');
  assert.doesNotMatch(text, /"selected"|"default"/);
  const autonomy = stepsById.get('autonomy');
  assert.deepEqual(autonomy.choices.map((choice) => choice.value), [1, 2, 3, 4, 5]);
  assert.equal(script.steps.length, 8);
});

test('the flow asks every step and the autonomy step takes only an explicit level', async () => {
  const feed = feeder([...fullPass.slice(0, 3), '', 'x', '9', '2', ...fullPass.slice(4)]);
  const result = await runSetupFlow({ script, input: feed.input, output: feed.output });
  assert.equal(result.finished, true);
  assert.equal(result.answers.autonomy, 2, 'the level is the answer, never a default');
  assert.deepEqual(result.answers['model-routes'], ['local-model']);
  assert.equal(result.answers['workflow-style'], 'advanced');
  assert.equal(result.answers.questions, 'inline');
  assert.deepEqual(result.answers['context-routes'], []);
  assert.equal(result.identity.displayName, 'Scout');
  assert.ok(feed.outputLines.some((line) => line.includes('Nothing is preselected')), 'the no-default rule is said aloud');
  assert.equal(feed.remaining(), 0, 'every scripted line was consumed');
});

test('the review screen shows every answer with the setting it changes at', async () => {
  const feed = feeder(fullPass);
  await runSetupFlow({ script, input: feed.input, output: feed.output });
  for (const path of ['settings.models.routes', 'settings.workflow.style', 'settings.autonomy.level', 'settings.questions.delivery']) {
    assert.ok(feed.outputLines.some((line) => line.includes(`Change later at ${path}.`)), path);
  }
});

test('look around first leaves setup unfinished and writes nothing', async () => {
  const feed = feeder(['2']);
  const result = await runSetupFlow({ script, input: feed.input, output: feed.output });
  assert.equal(result, null);
  assert.ok(feed.outputLines.some((line) => line.includes('Setup stays unfinished')));
});

test('going back at review restarts the flow and answers again', async () => {
  const feed = feeder([...fullPass.slice(0, 10), '2', ...fullPass]);
  const result = await runSetupFlow({ script, input: feed.input, output: feed.output });
  assert.equal(result.finished, true);
  assert.equal(result.answers.autonomy, 2);
  assert.equal(feed.remaining(), 0);
});

test('an answers file must name an explicit level', () => {
  const answers = JSON.parse(readFileSync(fixture, 'utf8'));
  const directory = tempDirectory(test);
  const path = join(directory, 'answers.json');
  const without = { ...answers, answers: { ...answers.answers } };
  delete without.answers.autonomy;
  writeFileSync(path, JSON.stringify(without));
  assert.throws(() => readAnswersFile({ script, file: path }), (error) =>
    error instanceof BloomError && /no autonomy level/.test(error.message));
  writeFileSync(path, JSON.stringify({ ...answers, answers: { ...answers.answers, autonomy: '2' } }));
  assert.throws(() => readAnswersFile({ script, file: path }), /no autonomy level/);
  const valid = readAnswersFile({ script, file: fixture });
  assert.equal(valid.answers.autonomy, 2);
  assert.equal(valid.identity.displayName, 'Scout');
});

test('an answers file with a choice the script does not offer is refused', () => {
  const answers = JSON.parse(readFileSync(fixture, 'utf8'));
  const directory = tempDirectory(test);
  const path = join(directory, 'answers.json');
  writeFileSync(path, JSON.stringify({ ...answers, answers: { ...answers.answers, 'workflow-style': 'lucid' } }));
  assert.throws(() => readAnswersFile({ script, file: path }), /workflow-style/);
});

test('a template that fits seed pre-fills the first agent and passes its tool scope', async () => {
  const template = {
    kind: 'agent.template', schema: 1, template: 'planner',
    displayName: 'Planner', character: 'Thinks in steps', job: 'Plans the work',
    workflowStyle: 'simple', autonomy: 'chosen-in-setup',
    modelRoutes: [{ kind: 'local-model', label: 'Use a model on this machine' }],
    toolScope: ['docs.read', 'docs.write'], instructions: ['Ask before big steps.']
  };
  const feed = feeder(['1', '2', '2', '3', '1', '1', '1', '', '', '', '1']);
  const result = await runSetupFlow({ script, input: feed.input, output: feed.output, template });
  assert.equal(result.finished, true);
  assert.equal(result.answers.autonomy, 3, 'the person still chooses the level');
  assert.equal(result.identity.displayName, 'Planner', 'Enter keeps the template\'s words');
  const { policyId, confirmationId } = setupIds();
  const definition = buildDefinition({
    template, firstAgentKind: result.answers['first-agent'], identity: result.identity, workflowStyle: result.answers['workflow-style'],
    autonomy: result.answers.autonomy, routes: routesFromAnswers(stepsById, result.answers),
    policyId, confirmationId
  });
  assert.equal(checkAgentDefinition(definition).ok, true);
  assert.deepEqual([...definition.toolScope], ['docs.read', 'docs.write']);
  assert.equal(definition.fromTemplate, 'planner');
});

test('the setup command only copies template settings for the chosen first-agent kind', async t => {
  const template = {
    kind: 'agent.template', schema: 1, template: 'planner',
    displayName: 'Planner', character: 'Thinks in steps', job: 'Plans the work',
    workflowStyle: 'simple', autonomy: 'chosen-in-setup',
    modelRoutes: [{ kind: 'subscription', label: 'Use a subscription I already have' }],
    toolScope: ['docs.read', 'docs.write'], instructions: ['Ask before big steps.']
  };
  const { answers } = JSON.parse(readFileSync(fixture, 'utf8'));
  const identityKeys = ['first-agent-name', 'first-agent-character', 'first-agent-job'];
  const choices = stepsById.get('first-agent').choices;

  for (const mode of ['interactive', 'answers']) {
    for (const kind of ['planner', 'builder', 'blank']) {
      await t.test(`${mode}: ${kind}`, child => {
        const directory = tempDirectory(child);
        const templatePath = join(directory, 'template.json');
        const answersPath = join(directory, 'answers.json');
        writeFileSync(templatePath, JSON.stringify(template));
        writeFileSync(answersPath, JSON.stringify({ answers: { ...answers, 'first-agent': kind } }));
        const matching = kind === template.template;
        const selection = String(choices.findIndex(choice => choice.value === kind) + 1);
        const lines = ['1', '1', ...fullPass.slice(2, 6), selection,
          ...(matching ? ['', '', ''] : identityKeys.map(key => answers[key])), '1', ''];
        const run = spawnSync(process.execPath, [bin, 'setup', '--data-dir', directory, '--template', templatePath,
          ...(mode === 'answers' ? ['--answers', answersPath] : [])],
        { encoding: 'utf8', timeout: 20_000, input: mode === 'interactive' ? lines.join('\n') : undefined });

        assert.equal(run.status, 0, run.error?.message ?? run.stderr);
        const definition = readDefinition(directory);
        assert.equal(definition.displayName, matching && mode === 'interactive' ? template.displayName : answers['first-agent-name']);
        assert.deepEqual({ from: definition.fromTemplate, tools: definition.toolScope, instructions: definition.instructions }, {
          from: matching ? kind : null,
          tools: matching ? template.toolScope : [],
          instructions: matching ? template.instructions : []
        });
      });
    }
  }
});

test('a template outside seed\'s contract is refused with its reasons', async () => {
  const draftShape = { id: 'planner', displayName: 'Planner', autonomy: { level: 'chosen-in-setup' }, toolGrants: ['shell.run'] };
  const directory = tempDirectory(test);
  const path = join(directory, 'template.json');
  writeFileSync(path, JSON.stringify(draftShape));
  await assert.rejects(
    () => setupCommand(directory, { template: path }, { stdin: process.stdin, stdout: process.stdout }),
    (error) => error instanceof BloomError && /agent\.template contract/.test(error.message));
});

test('setup writes three records that validate and hold no key or endpoint', () => {
  const directory = tempDirectory(test);
  const { policyId, confirmationId } = setupIds();
  const parsed = readAnswersFile({ script, file: fixture });
  const definition = buildDefinition({
    template: null, identity: parsed.identity, workflowStyle: parsed.answers['workflow-style'],
    autonomy: parsed.answers.autonomy, routes: routesFromAnswers(stepsById, parsed.answers),
    policyId, confirmationId
  });
  const policy = buildPolicy({ level: parsed.answers.autonomy, policyId });
  const record = buildAnswers({ script, digest, answers: parsed.answers, definition });
  writeSetupRecords(directory, { answers: record, definition, policy });

  assert.ok(existsSync(join(directory, 'setup.answers.json')));
  assert.ok(existsSync(join(directory, 'agents', `${definition.id}.json`)));
  assert.ok(existsSync(join(directory, 'autonomy.policy.json')));
  const reread = readDefinition(directory);
  assert.equal(checkAgentDefinition(reread).ok, true);
  assert.equal(reread.id, definition.id);
  const rereadPolicy = readPolicy(directory);
  assert.equal(checkAutonomyPolicy(rereadPolicy).ok, true);
  assert.equal(rereadPolicy.level, 2);
  assert.equal(readAnswers(directory).answers['agent-id'], definition.id);
  // No stored record holds a key, a token, or an endpoint shape; the script digest is the
  // one long hex string, and it is the setup script's identity, not a credential.
  for (const file of ['setup.answers.json', `agents/${definition.id}.json`, 'autonomy.policy.json']) {
    const text = readFileSync(join(directory, file), 'utf8').split(digest).join('');
    assert.doesNotMatch(text, /https?:\/\/|\blocalhost\b|sk-[A-Za-z0-9]{8,}|[A-Fa-f0-9]{32}/, file);
  }
});

test('readiness reports typed reasons and completes with a local provider', () => {
  const directory = tempDirectory(test);
  const fresh = setupReadiness({ dataDirectory: directory });
  assert.equal(fresh.complete, false);
  assert.deepEqual(fresh.reasons.map((reason) => reason.code), ['setup-not-run']);

  const { policyId, confirmationId } = setupIds();
  const parsed = readAnswersFile({ script, file: fixture });
  const definition = buildDefinition({
    template: null, identity: parsed.identity, workflowStyle: parsed.answers['workflow-style'],
    autonomy: parsed.answers.autonomy, routes: routesFromAnswers(stepsById, parsed.answers),
    policyId, confirmationId
  });
  writeSetupRecords(directory, {
    answers: buildAnswers({ script, digest, answers: parsed.answers, definition }),
    definition,
    policy: buildPolicy({ level: parsed.answers.autonomy, policyId })
  });
  const withoutProvider = setupReadiness({ dataDirectory: directory });
  assert.equal(withoutProvider.complete, false);
  const reason = withoutProvider.reasons.find((entry) => entry.code === 'no-runnable-route');
  assert.ok(reason, JSON.stringify(withoutProvider.reasons));
  assert.match(reason.detail, /no provider is configured/);

  writeFileSync(join(directory, 'config.json'), JSON.stringify({
    version: 1,
    providers: { lab: { kind: 'chat-completions', baseURL: base, locality: 'local' } },
    models: { aliases: [{ alias: 'fixture', backendModel: 'fixture-backend', workload: 'code' }], default: 'fixture' }
  }), { mode: 0o600 });
  const ready = setupReadiness({ dataDirectory: directory });
  assert.equal(ready.complete, true, JSON.stringify(ready.reasons));
});

test('readiness types the subscription route and an empty key setting', () => {
  const directory = tempDirectory(test);
  const { policyId, confirmationId } = setupIds();
  const answers = {
    'model-routes': ['subscription', 'api-key'],
    'workflow-style': 'simple',
    autonomy: 4,
    questions: 'inbox',
    'context-routes': [],
    'first-agent': 'blank'
  };
  const definition = buildDefinition({
    template: null,
    identity: { displayName: 'Scout', character: 'Curious', job: 'Summarize' },
    workflowStyle: 'simple', autonomy: 4,
    routes: routesFromAnswers(stepsById, answers), policyId, confirmationId
  });
  writeSetupRecords(directory, {
    answers: buildAnswers({ script, digest, answers, definition }),
    definition,
    policy: buildPolicy({ level: 4, policyId })
  });
  const subscription = setupReadiness({ dataDirectory: directory });
  assert.equal(subscription.complete, false);
  assert.match(subscription.routes[0].detail, /subscription routes are not runnable yet/);

  writeFileSync(join(directory, 'config.json'), JSON.stringify({
    version: 1,
    providers: { lab: { kind: 'chat-completions', baseURL: base, locality: 'local', apiKeyEnv: 'BLOOM_TEST_KEY' } },
    models: { aliases: [{ alias: 'fixture', backendModel: 'fixture-backend', workload: 'code' }], default: 'fixture' }
  }), { mode: 0o600 });
  const emptyKey = setupReadiness({ dataDirectory: directory, env: {} });
  assert.equal(emptyKey.complete, false);
  assert.match(emptyKey.routes[1].detail, /the BLOOM_TEST_KEY setting is empty/);
});

test('the command completes setup from an answers file', () => {
  const directory = tempDirectory(test);
  const result = spawnSync(process.execPath, [bin, 'setup', '--data-dir', directory, '--answers', fixture], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Work alongside \(level 2\)/);
  assert.ok(existsSync(join(directory, 'setup.answers.json')));
  const status = spawnSync(process.execPath, [bin, 'setup', '--data-dir', directory, '--status', '--json'], { encoding: 'utf8' });
  const parsed = JSON.parse(status.stdout);
  assert.equal(parsed.complete, false);
  assert.ok(parsed.reasons.some((reason) => reason.code === 'no-runnable-route'));
});

test('the command refuses to complete an answers file with no level', () => {
  const directory = tempDirectory(test);
  const path = join(directory, 'answers.json');
  writeFileSync(path, JSON.stringify({ answers: {
    'model-routes': ['local-model'], 'workflow-style': 'simple', questions: 'inbox', 'context-routes': [],
    'first-agent': 'blank', 'first-agent-name': 'S', 'first-agent-character': 'C', 'first-agent-job': 'J'
  } }));
  const result = spawnSync(process.execPath, [bin, 'setup', '--data-dir', directory, '--answers', path], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no autonomy level/);
  assert.equal(existsSync(join(directory, 'setup.answers.json')), false, 'nothing is written');
});

test('an own-key route refuses a provider name the config cannot read and asks again', { skip: process.platform === 'win32' ? 'the stubbed store commands are POSIX scripts' : false }, async t => {
  const stub = stubStore(t);
  const directory = tempDirectory(t);
  const feed = feeder(['1', 'My Provider', 'UPPER', 'first', base, 'fixture-backend']);
  await configureRoutes({
    answers: { 'model-routes': ['api-key'] }, input: feed.input, output: feed.output,
    directory, tool: storeTool('darwin')
  });
  const config = JSON.parse(readFileSync(join(directory, 'config.json'), 'utf8'));
  assert.deepEqual(Object.keys(config.providers), ['first'], 'only the accepted name keys the config');
  assert.equal(config.providers.first.apiKeyRef.account, 'first');
  const log = readFileSync(stub.log, 'utf8');
  assert.doesNotMatch(log, /My Provider|UPPER/, 'a rejected name never reaches the store');
  assert.match(log, /first/, 'the accepted name reaches the store');
  assert.ok(feed.outputLines.some((line) => /lowercase letters/.test(line)), 'the refusal says the shape');
  assert.equal(feed.remaining(), 0);
});

test('a provider name the terminal reader would reject is never written', () => {
  const directory = tempDirectory(test);
  assert.throws(
    () => writeProviderConfig(directory, {
      name: 'My Provider',
      provider: { kind: 'chat-completions', baseURL: base, locality: 'local' }
    }),
    /Name the provider/);
  assert.equal(existsSync(join(directory, 'config.json')), false, 'nothing is written');
});

test('an own-key route offers no store where the platform has no adapter', async t => {
  const directory = tempDirectory(t);
  const feed = feeder(['first', base, 'fixture-backend']);
  await configureRoutes({
    answers: { 'model-routes': ['api-key'] }, input: feed.input, output: feed.output,
    directory, tool: storeTool('freebsd')
  });
  const config = JSON.parse(readFileSync(join(directory, 'config.json'), 'utf8'));
  assert.equal(config.providers.first.apiKeyEnv, 'BLOOM_FIRST_KEY');
  assert.equal(config.providers.first.apiKeyRef, undefined, 'no store reference without an adapter');
  const copy = feed.outputLines.join('\n');
  assert.match(copy, /BLOOM_FIRST_KEY/);
  assert.match(copy, /environment variable/, 'the copy says where the key comes from and why');
  assert.doesNotMatch(copy, /credential store now\?/, 'the store offer is absent without an adapter');
  assert.equal(feed.remaining(), 0);
});

test('an own-key route offers the store on Windows now that the adapter exists', async t => {
  const directory = tempDirectory(t);
  const feed = feeder(['1', 'first', base, 'fixture-backend']);
  const calls = [];
  const runner = (command, args, options) => {
    calls.push({ command, args, options });
    return { status: 0, stdout: '' };
  };
  await configureRoutes({
    answers: { 'model-routes': ['api-key'] }, input: feed.input, output: feed.output,
    directory, tool: storeTool('win32', runner)
  });
  const config = JSON.parse(readFileSync(join(directory, 'config.json'), 'utf8'));
  assert.deepEqual(config.providers.first.apiKeyRef, { store: 'os', service: 'bloom', account: 'first' });
  assert.equal(config.providers.first.apiKeyEnv, undefined, 'the store is the route, not an environment name');
  assert.equal(calls.length, 2, 'the store write and the presence check');
  for (const call of calls) {
    assert.equal(call.command, 'powershell');
    assert.deepEqual(call.args.slice(5), (call.args[5] === 'write' ? ['write', 'bloom/first', 'first'] : ['presence', 'bloom/first', 'first']),
      'the argument vector carries the mode, the target and the account, and nothing else');
  }
  const copy = feed.outputLines.join('\n');
  assert.match(copy, /credential store now\?/, 'the store is offered');
  assert.match(copy, /The key is in the store/, 'the presence check confirmed it');
  assert.equal(feed.remaining(), 0);
});
