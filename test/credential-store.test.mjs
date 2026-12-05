import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createChatProvider } from '../src/models.mjs';
import { exportSession } from '../src/cli/session-io.mjs';
import { doctor } from '../src/cli/doctor.mjs';
import { buildAnswers, buildDefinition, buildPolicy, setupIds, writeSetupRecords } from '../src/setup/store.mjs';
import { loadSetupScript } from '../src/setup/script.mjs';
import { routesFromAnswers } from '../src/setup/flow.mjs';
import { setupReadiness } from '../src/setup/readiness.mjs';
import {
  checkKeyReference, keyPresent, keyReference, lazyCredential, readKeyValue, storeExplain, storeKeyInteractively, storeTool
} from '../src/setup/credential-store.mjs';
import { openCodingSession, copyDemoRepo } from './fixtures/coding-session.mjs';
import { stubStore, STUB_KEY_VALUE } from './fixtures/stub-store.mjs';

const marker = 'bloom-store-endpoint-marker';
const base = 'https://' + marker + '.invalid/v1';
const FAKE = STUB_KEY_VALUE;

test('the store adapter names each platform\'s own commands', () => {
  const darwin = storeTool('darwin');
  assert.equal(darwin.platform, 'darwin');
  assert.deepEqual(darwin.add('svc', 'acct').args, ['add-generic-password', '-s', 'svc', '-a', 'acct', '-w']);
  assert.deepEqual(darwin.presence('svc', 'acct').args, ['find-generic-password', '-s', 'svc', '-a', 'acct']);
  assert.equal(darwin.read('svc', 'acct').args.at(-1), '-w');
  const linux = storeTool('linux');
  assert.equal(linux.add('svc', 'acct').command, 'secret-tool');
  assert.equal(storeTool('win32').platform, 'win32');
  assert.match(storeExplain('win32'), /credential store/);
  assert.match(storeExplain('darwin'), /credential store/);
  assert.equal(storeTool('freebsd').platform, 'none');
  assert.match(storeExplain('freebsd'), /no credential store adapter/);
});

test('the Windows adapter writes through the helper, and no argument ever carries a value', () => {
  const calls = [];
  const runner = (command, args, options) => {
    calls.push({ command, args, options });
    return { status: 0, stdout: '' };
  };
  const tool = storeTool('win32', runner);
  const stored = storeKeyInteractively({ tool, service: 'bloom', account: 'first' });
  assert.equal(stored.ok, true);
  assert.equal(calls.length, 1, 'one write');
  const [call] = calls;
  assert.equal(call.command, 'powershell');
  assert.equal(call.args[0], '-NoProfile');
  assert.equal(call.args[1], '-ExecutionPolicy');
  assert.equal(call.args[2], 'Bypass');
  assert.match(call.args[4], /windows-store\.ps1$/, 'the fixed helper runs');
  assert.deepEqual(call.args.slice(5), ['write', 'bloom/first', 'first'], 'mode, target, account, and nothing else');
  assert.equal(call.options.stdio, 'inherit', 'the helper prompts in the person\'s own terminal');
});

test('the Windows adapter refuses a target outside the closed shape before any child process starts', () => {
  const calls = [];
  const runner = (command, args) => {
    calls.push({ command, args });
    return { status: 0 };
  };
  const tool = storeTool('win32', runner);
  assert.throws(() => storeKeyInteractively({ tool, service: 'bloom', account: 'Not A Name' }), /target must be/);
  assert.throws(() => keyPresent({ tool, service: 'other service', account: 'first' }), /target must be/);
  assert.throws(() => readKeyValue({ tool, service: 'bloom', account: '' }), /target must be/);
  assert.equal(calls.length, 0, 'nothing was started');
});

test('the Windows adapter reports presence and reads at call time through the injected runner', () => {
  const answers = new Map([['bloom/first', { status: 0, stdout: FAKE + '\n' }], ['bloom/absent', { status: 1, stdout: '' }]]);
  const runner = (command, args) => answers.get(args.at(-2)) ?? { status: 1, stdout: '' };
  const tool = storeTool('win32', runner);
  assert.equal(keyPresent({ tool, service: 'bloom', account: 'first' }).present, true);
  assert.equal(readKeyValue({ tool, service: 'bloom', account: 'first' }), FAKE);
  assert.equal(keyPresent({ tool, service: 'bloom', account: 'absent' }).present, false);
  assert.equal(readKeyValue({ tool, service: 'bloom', account: 'absent' }), undefined);
});

test('a missing store or a refused prompt is reported as refused, never as stored', () => {
  const missing = storeTool('win32', () => ({ error: { code: 'ENOENT' }, status: null, stdout: '' }));
  assert.equal(storeKeyInteractively({ tool: missing, service: 'bloom', account: 'first' }).ok, false);
  assert.equal(keyPresent({ tool: missing, service: 'bloom', account: 'first' }).present, false);
  const refused = storeTool('win32', () => ({ status: 1, stdout: '' }));
  assert.equal(storeKeyInteractively({ tool: refused, service: 'bloom', account: 'first' }).ok, false);
});

// The one case that touches a real store, and only on the Windows CI runner: one clearly
// synthetic value in, read back through the same helper, then removed. A person's machine
// never runs it, and a runner without a usable store skips it rather than failing.
const SYNTHETIC = 'bloom-synthetic-check-value-not-a-credential';

test('the Windows adapter round-trips one synthetic value through the real store', async t => {
  if (process.platform !== 'win32' || !process.env.CI) {
    t.skip('the real Windows store is exercised only on the CI runner');
    return;
  }
  const { spawnSync: realSpawn } = await import('node:child_process');
  const tool = storeTool('win32');
  const writeSpec = tool.add('bloom', 'synthetic-check');
  const helper = writeSpec.args[4];
  // A hard timeout on every leg: a runner without a usable store skips the case rather
  // than hanging the suite waiting on it.
  const run = (spec) => realSpawn(spec.command, spec.args, { encoding: 'utf8', timeout: 30_000 });
  const write = realSpawn(writeSpec.command, writeSpec.args, { input: SYNTHETIC + '\n', encoding: 'utf8', timeout: 30_000 });
  if (write.error || write.status !== 0) {
    t.skip('the runner has no usable Windows credential store');
    return;
  }
  try {
    const presence = run(tool.presence('bloom', 'synthetic-check'));
    assert.equal(presence.status, 0, 'the entry exists');
    assert.equal(presence.stdout, '', 'the presence check prints nothing');
    const read = run(tool.read('bloom', 'synthetic-check'));
    assert.equal(read.status, 0);
    assert.equal(read.stdout.trim(), SYNTHETIC, 'the round trip returns the synthetic value');
  } finally {
    const remove = realSpawn('powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helper, 'remove', 'bloom/synthetic-check', 'synthetic-check'],
      { encoding: 'utf8', timeout: 30_000 });
    if (remove.status !== 0) t.diagnostic('the synthetic entry could not be removed from the runner store');
  }
});

test('a key reference is a closed shape and setup offers stable names', () => {
  assert.deepEqual(keyReference('first'), { store: 'os', service: 'bloom', account: 'first' });
  assert.equal(checkKeyReference(keyReference('first')), true);
  assert.equal(checkKeyReference({ store: 'os', service: 'bloom', account: 'first', apiKey: 'x' }), false);
  assert.equal(checkKeyReference({ store: 'garden', service: 'bloom', account: 'first' }), false);
  assert.equal(checkKeyReference(null), false);
});

test('the presence check reads only the exit code, never a value', { skip: process.platform === 'win32' }, async t => {
  const stub = stubStore(t);
  const tool = storeTool('darwin');
  const present = keyPresent({ tool, service: 'bloom', account: 'first' });
  assert.equal(present.present, true);
  const read = readFileSync(stub.log, 'utf8');
  assert.match(read, /find-generic-password/);
  assert.doesNotMatch(read, /-w/);
  assert.doesNotMatch(read, new RegExp(FAKE));
});

test('a missing key is reported absent without a value', { skip: process.platform === 'win32' }, async t => {
  stubStore(t, { present: false });
  const tool = storeTool('darwin');
  const present = keyPresent({ tool, service: 'bloom', account: 'absent' });
  assert.equal(present.present, false);
});

test('storing runs the store\'s own prompt; the value never passes through bloom', { skip: process.platform === 'win32' }, async t => {
  const stub = stubStore(t);
  const tool = storeTool('darwin');
  const stored = storeKeyInteractively({ tool, service: 'bloom', account: 'first' });
  assert.equal(stored.ok, true);
  const read = readFileSync(stub.log, 'utf8');
  assert.match(read, /add-generic-password -s bloom -a first -w/);
  assert.doesNotMatch(read, new RegExp(FAKE));
});

test('the call-time read returns the stubbed value, and only then', { skip: process.platform === 'win32' }, async t => {
  stubStore(t);
  const tool = storeTool('darwin');
  const value = readKeyValue({ tool, service: 'bloom', account: 'first' });
  assert.equal(value, FAKE);
  assert.equal(readKeyValue({ tool: storeTool('win32'), service: 'bloom', account: 'first' }), undefined);
});

test('an environment name wins over the store; nothing is read without a route to it', { skip: process.platform === 'win32' }, async t => {
  stubStore(t);
  const tool = storeTool('darwin');
  assert.equal(lazyCredential({ envName: 'BLOOM_TEST_KEY', env: { BLOOM_TEST_KEY: 'from-env' }, reference: keyReference('first'), tool }), 'from-env');
  assert.equal(lazyCredential({ envName: 'BLOOM_TEST_KEY', env: {}, reference: keyReference('first'), tool }), FAKE);
  assert.equal(lazyCredential({ envName: undefined, env: {}, reference: keyReference('first'), tool }), FAKE);
  assert.equal(lazyCredential({ env: {}, tool }), undefined);
});

test('the provider reads the key at call time and it stops at the header', { skip: process.platform === 'win32' }, async t => {
  stubStore(t);
  const tool = storeTool('darwin');
  const headers = [];
  const fetcher = async (url, options) => {
    headers.push(options.headers.authorization);
    return new Response(JSON.stringify({
      model: 'stubbed', choices: [{ message: { content: '```json\n{"tool":"run.answer.create","args":{"text":"done"}}\n```' }, finish_reason: 'stop' }]
    }), { headers: { 'content-type': 'application/json' } });
  };
  const provider = createChatProvider({
    baseURL: base,
    apiKey: () => lazyCredential({ reference: keyReference('first'), tool }),
    fetcher
  });
  const generation = await provider.generate({ system: 'x', prompt: 'y', model: 'stubbed' });
  assert.equal(generation.text.length > 0, true);
  assert.deepEqual(headers, ['Bearer ' + FAKE]);
  // The value never rides along anywhere else: not in the provider's own shape.
  assert.doesNotMatch(JSON.stringify(provider), new RegExp(FAKE));
});

test('readiness completes an own-key route whose key is in the store', { skip: process.platform === 'win32' }, async t => {
  stubStore(t);
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'bloom-store-ready-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const dataDirectory = join(directory, 'data');
  const { script, digest, stepsById } = loadSetupScript();
  const { policyId, confirmationId } = setupIds();
  const answers = {
    'model-routes': ['api-key'], 'workflow-style': 'simple', autonomy: 3, questions: 'inline',
    'context-routes': [], 'first-agent': 'blank'
  };
  const definition = buildDefinition({
    template: null, identity: { displayName: 'Scout', character: 'Curious', job: 'Summarize' },
    workflowStyle: 'simple', autonomy: 3, routes: routesFromAnswers(stepsById, answers), policyId, confirmationId
  });
  writeSetupRecords(dataDirectory, {
    answers: buildAnswers({ script, digest, answers, definition }),
    definition,
    policy: buildPolicy({ level: 3, policyId })
  });
  writeFileSync(join(dataDirectory, 'config.json'), JSON.stringify({
    version: 1,
    providers: { first: { kind: 'chat-completions', baseURL: base, apiKeyRef: keyReference('first') } },
    models: { aliases: [{ alias: 'default', backendModel: 'fixture-backend', workload: 'code' }], default: 'default' }
  }), { mode: 0o600 });
  const state = setupReadiness({ dataDirectory });
  assert.equal(state.complete, true, JSON.stringify(state.reasons));
  assert.match(state.routes[0].detail, /credential store/);
  // A missing key keeps the session blocked with its typed reason.
  const absent = { ...keyReference('first'), account: 'absent' };
  writeFileSync(join(dataDirectory, 'config.json'), JSON.stringify({
    version: 1,
    providers: { first: { kind: 'chat-completions', baseURL: base, apiKeyRef: absent } },
    models: { aliases: [{ alias: 'default', backendModel: 'fixture-backend', workload: 'code' }], default: 'default' }
  }), { mode: 0o600 });
  const blocked = setupReadiness({ dataDirectory });
  assert.equal(blocked.complete, false);
  assert.match(blocked.routes[0].detail, /not in the credential store/);
});

test('the doctor reports the key store by presence, never a value', { skip: process.platform === 'win32' }, async t => {
  stubStore(t);
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'bloom-store-doctor-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const dataDirectory = join(directory, 'data');
  mkdirSync(dataDirectory, { recursive: true });
  writeFileSync(join(dataDirectory, 'config.json'), JSON.stringify({
    version: 1,
    providers: { first: { kind: 'chat-completions', baseURL: base, apiKeyRef: keyReference('first') } },
    models: { aliases: [{ alias: 'default', backendModel: 'fixture-backend', workload: 'code' }], default: 'default' }
  }), { mode: 0o600 });
  const lines = [];
  const sink = { write: chunk => { lines.push(String(chunk)); } };
  const exit = await doctor(dataDirectory, {}, { stdin: { isTTY: false }, stdout: { isTTY: false, ...sink, write: chunk => lines.push(String(chunk)) } });
  const text = lines.join('');
  assert.match(text, /pass\s+Key store/);
  assert.doesNotMatch(text, new RegExp(FAKE));
  assert.equal(typeof exit, 'number');
});

async function doctorText(dataDirectory, { env, tool } = {}) {
  const lines = [];
  const stdout = { isTTY: false, write: chunk => { lines.push(String(chunk)); } };
  await doctor(dataDirectory, {}, { stdin: { isTTY: false }, stdout, ...(env ? { env } : {}), ...(tool ? { tool } : {}) });
  return lines.join('');
}

test('the doctor reports an environment key setting by presence, never its value', { skip: process.platform === 'win32' }, async t => {
  stubStore(t);
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'bloom-store-env-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const dataDirectory = join(directory, 'data');
  mkdirSync(dataDirectory, { recursive: true });
  writeFileSync(join(dataDirectory, 'config.json'), JSON.stringify({
    version: 1,
    providers: { first: { kind: 'chat-completions', baseURL: base, apiKeyEnv: 'BLOOM_TEST_KEY' } },
    models: { aliases: [{ alias: 'default', backendModel: 'fixture-backend', workload: 'code' }], default: 'default' }
  }), { mode: 0o600 });
  const present = await doctorText(dataDirectory, { env: { BLOOM_TEST_KEY: FAKE } });
  assert.match(present, /pass\s+Key store/);
  assert.match(present, /BLOOM_TEST_KEY setting is present/);
  assert.doesNotMatch(present, new RegExp(FAKE));
  const empty = await doctorText(dataDirectory, { env: {} });
  assert.match(empty, /fail\s+Key store/);
  assert.match(empty, /BLOOM_TEST_KEY setting is empty/);
  assert.doesNotMatch(empty, new RegExp(FAKE));
});

test('the doctor says there is no store on a platform without an adapter', async t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'bloom-store-none-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const dataDirectory = join(directory, 'data');
  mkdirSync(dataDirectory, { recursive: true });
  writeFileSync(join(dataDirectory, 'config.json'), JSON.stringify({
    version: 1,
    providers: { first: { kind: 'chat-completions', baseURL: base, apiKeyRef: keyReference('first') } },
    models: { aliases: [{ alias: 'default', backendModel: 'fixture-backend', workload: 'code' }], default: 'default' }
  }), { mode: 0o600 });
  const text = await doctorText(dataDirectory, { env: {}, tool: storeTool('freebsd') });
  assert.match(text, /unknown\s+Key store/);
  assert.match(text, /no credential store adapter/);
  assert.match(text, /environment variable/);
  assert.doesNotMatch(text, /not in the store/, 'the absent-store line is not the no-adapter line');
});

test('a coding session keeps the key out of the event store and the export', { skip: process.platform === 'win32' }, async t => {
  stubStore(t);
  const tool = storeTool('darwin');
  const fetcher = async () => new Response(JSON.stringify({
    model: 'stubbed', choices: [{ message: { content: '```json\n{"tool":"run.answer.create","args":{"text":"Nothing to change."}}\n```' }, finish_reason: 'stop' }]
  }), { headers: { 'content-type': 'application/json' } });
  const provider = createChatProvider({
    baseURL: base,
    apiKey: () => lazyCredential({ reference: keyReference('first'), tool }),
    fetcher
  });
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'bloom-store-session-')));
  const workspace = copyDemoRepo(join(directory, 'workspace'));
  const opened = openCodingSession({
    dataDirectory: join(directory, 'data'), workspace, provider,
    // The stub endpoint answers in one body; the loop's streaming window is off.
    runtime: { profile: { streaming: { value: false, source: 'reported' } } }
  });
  t.after(async () => {
    await opened.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const { events, ending } = await opened.run('Say hello.');
  assert.equal(ending.status, 'finished');
  let text = '';
  exportSession(opened.store, opened.session, { write: chunk => { text += chunk; } }, undefined, { exportedAt: new Date(0).toISOString() });
  assert.doesNotMatch(text, new RegExp(FAKE));
  assert.doesNotMatch(JSON.stringify(events), new RegExp(FAKE));
});
