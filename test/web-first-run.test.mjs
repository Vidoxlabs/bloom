// The first-run screen's server side: the same flow module as the terminal, the same
// records, the same store functions, and real turns refused with the typed reasons
// until setup completes. No key ever enters the page: an own-key route hands back the
// one terminal command, and readiness is watched by presence only.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createSetupFlowController } from '../src/setup/web-flow.mjs';
import { createSetupHandler } from '../src/setup/web-http.mjs';
import { createWebWorkspace } from '../src/web.mjs';
import { readAnswers, readDefinition, readPolicy } from '../src/setup/store.mjs';
import { storeTool } from '../src/setup/credential-store.mjs';

const bin = fileURLToPath(new URL('../bin/bloom.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/setup-smoke.json', import.meta.url));
const marker = 'bloom-web-first-run-marker';
const base = 'https://' + marker + '.invalid/v1';
const localHttpsBase = 'https://localhost/' + marker + '/v1';

const removeOptions = process.platform === 'win32'
  ? { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }
  : { recursive: true, force: true };

function tempDirectory(t) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'bloom-web-first-run-')));
  t.after(() => rmSync(directory, removeOptions));
  return directory;
}

// The same answers as the fixture, as the flow's own lines: local-model route, simple
// workflow, level 5, inline questions, no context routes, a blank first agent.
const fixtureLines = ['1', '3', '1', '5', '2', '', '4', 'Smoke', 'Quiet, exact, and done quickly', 'Prove the whole path works with no secrets', '1'];

async function runFlow(controller, lines) {
  const batches = [controller.start()];
  for (const line of lines) batches.push(await controller.answer(line));
  return batches;
}

// Every request the suite makes is bounded, so a platform that never answers fails the
// test visibly instead of hanging the run.
const boundedFetch = (url, options = {}) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('the request did not answer in time')), 8000);
  return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
};

function startSetupServer(controller) {
  const server = createServer(createSetupHandler({ controller, readiness: () => controller.readiness() }));
  server.requestTimeout = 5000;
  server.headersTimeout = 6000;
  const loopback = ['127', '0', '0', '1'].join('.');
  // The page's fetches keep sockets alive; a close that waits for them would hang the
  // suite, so every connection is closed with the listener.
  const close = () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
  return new Promise((resolve) => server.listen(0, loopback, () => resolve({
    origin: 'http://' + loopback + ':' + server.address().port,
    close
  })));
}

test('the first-run flow finishes through the web surface and writes the same records as the terminal', async t => {
  const directory = tempDirectory(t);
  const webDirectory = join(directory, 'web');
  const cliDirectory = join(directory, 'cli');

  const controller = createSetupFlowController({ dataDirectory: webDirectory });
  const batches = await runFlow(controller, fixtureLines);
  const last = batches.at(-1);
  assert.equal(last.done, true);
  assert.equal(last.autonomy, 5, 'the stored level is the explicit answer');
  assert.ok(last.routes.some((route) => route.kind === 'local-model'), 'the route step names the local-model route');

  // The route step writes the private config through the same writer the terminal uses.
  const applied = controller.applyRoute({ kind: 'local-model', fields: { baseURL: base, backendModel: 'fixture-backend' } });
  assert.equal(applied.written, 'local-model');
  const readiness = controller.readiness();
  assert.equal(readiness.complete, true, JSON.stringify(readiness.reasons));

  // The same answers through the terminal's answers mode must produce the same records:
  // the answers (minus the generated agent id and time), the definition (minus the
  // generated ids), and the policy (minus its id).
  const { spawnSync } = await import('node:child_process');
  const cli = spawnSync(process.execPath, [bin, 'setup', '--data-dir', cliDirectory, '--answers', fixture], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  const webAnswers = readAnswers(webDirectory);
  const cliAnswers = readAnswers(cliDirectory);
  const stripVolatile = (value, drop) => {
    const copy = structuredClone(value);
    for (const key of drop) delete copy[key];
    delete copy.completedAt;
    // The flow records the welcome step's own answer; the answers-file format carries no
    // welcome key, so the interactive records hold one extra bookkeeping field.
    delete copy.welcome;
    return copy;
  };
  assert.deepEqual(
    stripVolatile(webAnswers.answers, ['agent-id']),
    stripVolatile(cliAnswers.answers, ['agent-id']),
    'the stored answers are the same answers');
  // The records are frozen (they are validated, closed shapes), so the volatile fields
  // are picked out rather than deleted.
  const shapeOf = (definition) => {
    const { id, autonomy, ownerConfirmation, ...shape } = definition;
    return shape;
  };
  assert.deepEqual(shapeOf(readDefinition(webDirectory)), shapeOf(readDefinition(cliDirectory)), 'the definitions agree');
  const policyShape = (policy) => {
    const { id, ...shape } = policy;
    return shape;
  };
  assert.deepEqual(policyShape(readPolicy(webDirectory)), policyShape(readPolicy(cliDirectory)), 'the policies agree');
});

test('the autonomy step opens with nothing chosen and re-asks until an explicit level', async t => {
  const directory = tempDirectory(t);
  const controller = createSetupFlowController({ dataDirectory: join(directory, 'data') });
  controller.start();
  await controller.answer('1');
  await controller.answer('3');
  await controller.answer('1');
  const refused = await controller.answer('x');
  assert.equal(refused.done, false, 'a non-number does not pass');
  assert.ok(refused.lines.some((line) => line.includes('Nothing is preselected')), 'the no-default rule is said');
  const tooHigh = await controller.answer('9');
  assert.equal(tooHigh.done, false, 'a level outside 1 to 5 does not pass');
  assert.ok(tooHigh.lines.some((line) => line.includes('Nothing is preselected')));
  const accepted = await controller.answer('3');
  assert.equal(accepted.done, false, 'the flow moves on only after the explicit level');
  assert.ok(!accepted.lines.some((line) => line.includes('Nothing is preselected')), 'the level is not asked again');
});

test('an own-key route hands the page the one terminal command and never takes a key', async t => {
  const directory = tempDirectory(t);
  const dataDirectory = join(directory, 'data');
  const controller = createSetupFlowController({ dataDirectory });
  await runFlow(controller, ['1', '2', '1', '2', '2', '', '4', 'Scout', 'Curious', 'Summarize', '1']);
  const applied = controller.applyRoute({ kind: 'api-key', fields: { name: ' first ', baseURL: localHttpsBase, backendModel: 'fixture-backend' } });
  assert.equal(applied.written, 'store');
  assert.equal(typeof applied.command, 'string');
  assert.ok(applied.command.includes('first'), 'the command names the trimmed account');
  assert.ok(!/[?&](token|key|password)=/.test(applied.command), 'no value rides the command');
  // The command is shown for a person to paste into a terminal: an argument with spaces
  // (the Linux store's own label) stays one quoted argument, so the pasted command
  // runs as the spec does.
  const linux = createSetupFlowController({ dataDirectory: join(directory, 'linux'), tool: storeTool('linux') });
  const shown = linux.storeCommand('first');
  const label = storeTool('linux').add('bloom', 'first').args.find((argument) => argument.includes(' '));
  assert.ok(label && shown.includes(`'${label}'`), 'the spaced label is quoted as one argument in the pasted command');
  const config = JSON.parse(readFileSync(join(dataDirectory, 'config.json'), 'utf8'));
  assert.deepEqual(config.providers.first.apiKeyRef, { store: 'os', service: 'bloom', account: 'first' });
  assert.equal(config.providers.first.apiKeyRef.store, 'os');
});

test('an own-key route rejects cloud endpoints on the web screen, and incomplete setup still resumes first-run', async t => {
  const directory = tempDirectory(t);
  const dataDirectory = join(directory, 'data');
  const controller = createSetupFlowController({ dataDirectory });
  await runFlow(controller, ['1', '2', '1', '2', '2', '', '4', 'Scout', 'Curious', 'Summarize', '1']);
  assert.throws(
    () => controller.applyRoute({ kind: 'api-key', fields: { name: 'first', baseURL: base, backendModel: 'fixture-backend' } }),
    { code: 'SETUP_INPUT_INVALID' }
  );
  // Even if a non-local provider was written before setup completed (for example without its key),
  // opening the workspace still surfaces SETUP_INCOMPLETE so first-run can resume.
  const { writeProviderConfig } = await import('../src/cli/config.mjs');
  writeProviderConfig(dataDirectory, {
    name: 'first',
    provider: { kind: 'chat-completions', baseURL: base, apiKeyRef: { store: 'os', service: 'bloom', account: 'first' } },
    models: { aliases: [{ alias: 'default', backendModel: 'fixture-backend', workload: 'code' }], default: 'default' }
  });
  assert.throws(() => createWebWorkspace({ dataDirectory }), { code: 'SETUP_INCOMPLETE' });
});

test('a leftover cloud provider opens first-run when setup or non-local route is incomplete, and refuses cloud on completed local-model setup', async t => {
  const { writeProviderConfig } = await import('../src/cli/config.mjs');
  const { completeSetup } = await import('./helpers/setup-records.mjs');
  const writeCloud = (dir) => writeProviderConfig(dir, {
    name: 'lab',
    provider: { kind: 'chat-completions', baseURL: base, locality: 'cloud' },
    models: { aliases: [{ alias: 'default', backendModel: 'fixture-backend', workload: 'code' }], default: 'default' }
  });

  // 1a. No setup records + leftover cloud config -> SETUP_INCOMPLETE.
  const noSetupDir = join(tempDirectory(t), 'no-setup');
  writeCloud(noSetupDir);
  assert.throws(() => createWebWorkspace({ dataDirectory: noSetupDir }), { code: 'SETUP_INCOMPLETE' });

  // 1b. Subscription-only route (not runnable yet) + leftover cloud config -> SETUP_INCOMPLETE.
  const subscriptionDir = join(tempDirectory(t), 'subscription-plus-cloud');
  completeSetup(subscriptionDir, { routes: ['subscription'] });
  writeCloud(subscriptionDir);
  assert.throws(() => createWebWorkspace({ dataDirectory: subscriptionDir }), { code: 'SETUP_INCOMPLETE' });

  // 2. Completed local-model setup + cloud config -> EGRESS_REFUSED.
  const localDir = join(tempDirectory(t), 'local-plus-cloud');
  completeSetup(localDir, { routes: ['local-model'] });
  writeCloud(localDir);
  assert.throws(() => createWebWorkspace({ dataDirectory: localDir }), { code: 'EGRESS_REFUSED' });
});

test('a page reload mid-flow shows the same conversation instead of failing', async t => {
  const directory = tempDirectory(t);
  const controller = createSetupFlowController({ dataDirectory: join(directory, 'data') });
  const first = controller.page();
  assert.equal(first.waiting, true, 'a fresh flow waits for its first answer');
  assert.ok(first.lines.join('\n').includes('What this is'), 'the first page shows the welcome step');
  const answer = await controller.answer('1');
  assert.ok(answer.lines.length, 'the first answer shows the next step');
  assert.ok(!answer.lines.some((line) => line.includes('What this is')), 'the answer does not repeat the loaded welcome step');
  await controller.answer('3');
  const reload = controller.page();
  assert.ok(reload.waiting, 'the reloaded flow still waits for its next answer');
  const text = reload.lines.join('\n');
  assert.ok(text.includes('What this is'), 'the reloaded page shows the welcome step');
  assert.ok(text.includes('How much you want to see'), 'and every step answered so far');
  const resumed = await controller.answer('1');
  assert.equal(resumed.done, false, 'the flow continues from where the reload found it');
});

test('the setup surface refuses real turns with the typed reasons, and readiness completes the install', async t => {
  const directory = tempDirectory(t);
  const dataDirectory = join(directory, 'data');
  const controller = createSetupFlowController({ dataDirectory });
  const { origin, close } = await startSetupServer(controller);
  let web;
  try {
    const welcome = await boundedFetch(origin + '/api/setup');
    assert.equal(welcome.status, 200);
    const start = await welcome.json();
    assert.ok(Array.isArray(start.lines) && start.lines.some((line) => line.includes('What this is')));
    assert.equal(start.readiness.complete, false);

    const refused = await boundedFetch(origin + '/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(refused.status, 409);
    const body = await refused.json();
    assert.equal(body.code, 'SETUP_INCOMPLETE');
    assert.match(body.message, /setup-not-run/);

    await runFlow(controller, fixtureLines);
    controller.applyRoute({ kind: 'local-model', fields: { baseURL: base, backendModel: 'fixture-backend' } });
    const ready = await boundedFetch(origin + '/api/setup/readiness');
    const state = await ready.json();
    assert.equal(state.complete, true, JSON.stringify(state.reasons));

    // With setup complete, the same data directory opens the real workspace.
    web = createWebWorkspace({ dataDirectory, fetcher: () => { throw new Error('no turns in this check'); } });
  } finally {
    web?.store.close();
    await close();
  }
});

test('a completed web setup runs a real turn against a fake provider', async t => {
  const directory = tempDirectory(t);
  const dataDirectory = join(directory, 'data');
  const controller = createSetupFlowController({ dataDirectory });
  await runFlow(controller, fixtureLines);

  const reply = '```json\n{"tool":"run.answer.create","args":{"text":"The web setup finished."}}\n```';
  const loopback = ['127', '0', '0', '1'].join('.');
  const chunks = [
    { model: 'fixture-backend', choices: [{ delta: { content: 'Step.\n' } }] },
    { model: 'fixture-backend', choices: [{ delta: { content: reply } }] },
    { model: 'fixture-backend', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 9, total_tokens: 18 } },
  ];
  const server = createServer((request, response) => {
    request.on('data', () => {});
    request.on('end', () => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const chunk of chunks) response.write(`data: ${JSON.stringify(chunk)}\n\n`);
      response.write('data: [DONE]\n\n');
      response.end();
    });
  });
  server.requestTimeout = 5000;
  server.headersTimeout = 6000;
  const closeServer = () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
  await new Promise((resolve) => server.listen(0, loopback, resolve));
  try {
    controller.applyRoute({ kind: 'local-model', fields: { baseURL: `http://${loopback}:${server.address().port}/v1`, backendModel: 'fixture-backend' } });

    const web = createWebWorkspace({ dataDirectory, fetcher: boundedFetch });
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(directory, 'workspace'), { recursive: true });
    const session = web.harness.createSession({ workspace: join(directory, 'workspace'), adapter: 'coding' });
    let finished = null;
    const done = new Promise((resolve) => { finished = resolve; });
    const unsubscribe = web.harness.subscribe(session.id, (event) => {
      if (event.type === 'turn.finished') finished(event.data);
    });
    try {
      web.harness.start(session.id, { text: 'Say the setup finished.' });
      const ending = await Promise.race([done, new Promise((_, reject) => setTimeout(() => reject(new Error('the turn did not finish')), 10_000))]);
      assert.equal(ending.status, 'finished');
    } finally {
      unsubscribe();
      await web.harness.close();
      web.store.close();
    }
  } finally {
    await closeServer();
  }
});

test('a platform without an adapter writes the environment name, plainly', async t => {
  const directory = tempDirectory(t);
  const dataDirectory = join(directory, 'data');
  const controller = createSetupFlowController({ dataDirectory, tool: storeTool('freebsd') });
  await runFlow(controller, ['1', '2', '1', '2', '2', '', '4', 'Scout', 'Curious', 'Summarize', '1']);
  const applied = controller.applyRoute({ kind: 'api-key', fields: { name: 'first', baseURL: localHttpsBase, backendModel: 'fixture-backend' } });
  assert.equal(applied.written, 'environment');
  assert.equal(applied.envName, 'BLOOM_FIRST_KEY');
  const config = JSON.parse(readFileSync(join(dataDirectory, 'config.json'), 'utf8'));
  assert.equal(config.providers.first.apiKeyEnv, 'BLOOM_FIRST_KEY');
  assert.equal(config.providers.first.apiKeyRef, undefined);
});

test('a reload returns the pending model route and the result after it is saved', async t => {
  const controller = createSetupFlowController({ dataDirectory: tempDirectory(t) });
  const batches = await runFlow(controller, fixtureLines);
  assert.deepEqual(controller.page().routes, batches.at(-1).routes);
  assert.equal(controller.page().appliedRoute, null);

  const applied = controller.applyRoute({ kind: 'local-model', fields: { baseURL: base, backendModel: 'fixture-backend' } });
  assert.deepEqual(controller.page().appliedRoute, applied);
});

test('looking around leaves setup unfinished and a reload starts the welcome again', async t => {
  const dataDirectory = tempDirectory(t);
  const controller = createSetupFlowController({ dataDirectory });
  const opening = [...controller.page().lines];
  assert.equal((await controller.answer('2')).lookedAround, true);
  assert.equal(readAnswers(dataDirectory), null);
  const page = controller.page();
  assert.equal(page.waiting, true);
  assert.deepEqual(page.lines, opening);
  const next = await controller.answer('1');
  assert.equal(next.done, false);
});
