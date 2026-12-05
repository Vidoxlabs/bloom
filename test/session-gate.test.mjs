import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createCodingRuntime } from '../src/coding-loop.mjs';
import { action, scriptedProvider } from './fixtures/demo-provider.mjs';
import { copyDemoRepo, openCodingSession } from './fixtures/coding-session.mjs';
import { completeSetup } from './helpers/setup-records.mjs';

const bin = fileURLToPath(new URL('../bin/bloom.mjs', import.meta.url));
const marker = 'bloom-gate-endpoint-marker';
const base = 'https://' + marker + '.invalid/v1';

const policyAt = (level, over = {}) => ({
  kind: 'autonomy.policy', schema: 1, id: 'policy-gate', level,
  overrides: {}, standingRules: [], spendBudget: null, ...over
});

function tempDirectory(t) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'bloom-gate-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function configureProvider(dataDirectory) {
  mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
  writeFileSync(join(dataDirectory, 'config.json'), JSON.stringify({
    version: 1,
    providers: { lab: { kind: 'chat-completions', baseURL: base, locality: 'local' } },
    models: { aliases: [{ alias: 'fixture', backendModel: 'fixture-backend', workload: 'code' }], default: 'fixture' }
  }), { mode: 0o600 });
}

// One scripted pass per level: a read, a write, a command, then the finish.
const pass = level => [
  action('workspace.dir.list', { path: '.' }),
  action('workspace.file.write', { path: 'GATE.md', content: 'written\n' }),
  action('workspace.shell.execute', { command: 'node', args: ['-v'] }),
  action('run.answer.create', { text: 'Done.' }),
];

const askedToolIds = ['workspace.dir.list', 'workspace.file.write', 'workspace.shell.execute', 'run.answer.create'];

test('every level enforces the design brief table over reads, writes, and commands', async t => {
  const expected = {
    //          read asked?  write asked?  command asked?
    1: [true, true, true],
    2: [false, true, true],
    3: [false, false, true],
    4: [false, false, true],
    5: [false, false, true],  // without a standing rule, commands still ask at level 5
  };
  for (const [level, [readAsked, writeAsked, commandAsked]] of Object.entries(expected)) {
    const directory = tempDirectory(t);
    const workspace = copyDemoRepo(join(directory, 'workspace'));
    const opened = openCodingSession({
      dataDirectory: join(directory, 'data'), workspace,
      provider: scriptedProvider(pass(Number(level))),
      runtime: { policy: policyAt(Number(level)) }
    });
    const asked = [];
    const { events, ending } = await opened.run('Run the pass.', (request) => {
      asked.push(request.toolId);
      return 'allow_once';
    });
    assert.equal(ending.status, 'finished', `level ${level}`);
    assert.deepEqual(asked.filter(id => id === 'workspace.dir.list').length > 0, readAsked, `level ${level} read`);
    assert.deepEqual(asked.filter(id => id === 'workspace.file.write').length > 0, writeAsked, `level ${level} write`);
    assert.deepEqual(asked.filter(id => id === 'workspace.shell.execute').length > 0, commandAsked, `level ${level} command`);
    assert.ok(events.some(event => event.type === 'turn.finished'), `level ${level} finished`);
    await opened.close();
  }
});

test('the approval card quotes the setting and its change path', async t => {
  const directory = tempDirectory(t);
  const workspace = copyDemoRepo(join(directory, 'workspace'));
  const opened = openCodingSession({
    dataDirectory: join(directory, 'data'), workspace,
    provider: scriptedProvider([action('workspace.file.write', { path: 'GATE.md', content: 'x\n' }), action('run.answer.create', { text: 'Done.' })]),
    runtime: { policy: policyAt(2) }
  });
  let card = null;
  await opened.run('Write.', (request) => { card = request; return 'allow_once'; });
  assert.match(card.detail, /^You set this agent to Work alongside\./);
  assert.match(card.detail, /Change: settings\.autonomy\.level/);
  assert.equal(card.actionClass, 'write');
  await opened.close();
});

test('always-allow writes the per-class override and the next call runs on its own', async t => {
  const directory = tempDirectory(t);
  const dataDirectory = join(directory, 'data');
  const workspace = copyDemoRepo(join(directory, 'workspace'));
  completeSetup(dataDirectory, { level: 2 });
  // The policy is read before each gated action, so an override written mid-run applies
  // to the next one: exactly how the terminal wires the saved policy file.
  let current = policyAt(2);
  const runtime = createCodingRuntime({
    provider: scriptedProvider([
      action('workspace.file.write', { path: 'ONE.md', content: 'one\n' }),
      action('workspace.file.write', { path: 'TWO.md', content: 'two\n' }),
      action('run.answer.create', { text: 'Done.' }),
    ]),
    searchPath: join(process.execPath, '..'),
    policy: () => current,
    onAllowClass: (actionClass) => {
      assert.equal(actionClass, 'write');
      current = policyAt(2, { overrides: { write: 3 } });
      return current;
    }
  });
  const asked = [];
  await runtime.run({ workspace, prompt: 'Write twice.', signal: new AbortController().signal }, {
    bind() {},
    emit() {},
    permission: async (request) => {
      asked.push(request.toolId);
      const always = request.options.find(option => option.kind === 'allow_class');
      assert.ok(always, 'the card offers always-allow for the write class');
      assert.match(always.label, /writes run at level 3/);
      assert.match(always.label, /settings\.autonomy\.overrides/);
      return 'allow-class';
    }
  });
  assert.deepEqual(asked, ['workspace.file.write'], 'only the first write asked');
  assert.equal(readFileSync(join(workspace, 'TWO.md'), 'utf8'), 'two\n');
});

test('headless honours the level and the approve flag can only narrow it', async t => {
  const directory = tempDirectory(t);
  const workspace = copyDemoRepo(join(directory, 'workspace'));
  const replies = [
    action('workspace.file.write', { path: 'HEADLESS.md', content: 'x\n' }),
    action('run.answer.create', { text: 'Done.' }),
  ];
  // At level 3 a reversible write runs on its own, even headless: the person chose that.
  const atThree = openCodingSession({
    dataDirectory: join(directory, 'data'), workspace, headless: true,
    provider: scriptedProvider(replies), runtime: { policy: policyAt(3) }
  });
  const { events } = await atThree.run('Write.');
  assert.equal(existsSync(join(workspace, 'HEADLESS.md')), true, 'the level allowed the write');
  await atThree.close();

  // At level 1 a read would ask; headless can ask nobody, and allow-read is the only grant.
  const readDir = tempDirectory(t);
  const readWorkspace = copyDemoRepo(join(readDir, 'workspace'));
  const atOne = openCodingSession({
    dataDirectory: join(readDir, 'data'), workspace: readWorkspace, headless: true,
    provider: scriptedProvider([action('workspace.dir.list', { path: '.' }), action('run.answer.create', { text: 'Done.' })]),
    runtime: { policy: policyAt(1), headlessApprove: 'allow-read' }
  });
  const readRun = await atOne.run('Look.');
  assert.ok(readRun.events.some(event => event.type === 'tool.updated' && event.data.toolId === 'workspace.dir.list' && event.data.status === 'completed'),
    'allow-read granted the read the level asked about');
  await atOne.close();
});

test('the command containment still refuses what the gate allowed', async t => {
  const directory = tempDirectory(t);
  const workspace = copyDemoRepo(join(directory, 'workspace'));
  const opened = openCodingSession({
    dataDirectory: join(directory, 'data'), workspace,
    provider: scriptedProvider([
      action('workspace.shell.execute', { command: 'git', args: ['push'] }),
      action('run.answer.create', { text: 'Done.' }),
    ]),
    runtime: { policy: policyAt(4) }
  });
  const { events } = await opened.run('Push.', () => 'allow_once');
  const row = events.find(event => event.type === 'tool.updated' && event.data.toolId === 'workspace.shell.execute');
  assert.equal(row.data.status, 'refused');
  await opened.close();
});

test('a standing rule the person wrote covers one exact command at level 5', { skip: process.platform === 'win32' ? 'commands that need a shell are refused on this platform, so no command can be covered' : false }, async t => {
  const directory = tempDirectory(t);
  // Two fixture executables this test writes itself, on a fixed search path it also
  // creates, so the case never depends on how Node and npm are installed here.
  const bin = join(directory, 'fixture-bin');
  mkdirSync(bin, { recursive: true });
  for (const [name, reply] of [['node', 'fixture-node'], ['npm', 'fixture-npm']]) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho ${reply}\n`, { mode: 0o755 });
  }
  const workspace = copyDemoRepo(join(directory, 'workspace'));
  const replies = [
    action('workspace.shell.execute', { command: 'node', args: ['-v'] }),
    action('workspace.shell.execute', { command: 'npm', args: ['--version'] }),
    action('run.answer.create', { text: 'Done.' }),
  ];
  const opened = openCodingSession({
    dataDirectory: join(directory, 'data'), workspace,
    provider: scriptedProvider(replies),
    runtime: {
      policy: policyAt(5, {
        standingRules: [{ id: 'rule-node', action: 'workspace.shell.execute', scope: 'node' }]
      }),
      searchPath: bin
    }
  });
  const asked = [];
  const { events } = await opened.run('Run commands.', (request) => { asked.push(request.toolId); return 'allow_once'; });
  const rows = events.filter(event => event.type === 'tool.updated').map(event => event.data);
  assert.deepEqual(asked, ['workspace.shell.execute'], 'only the uncovered command asked');
  assert.equal(rows.find(row => row.summary.startsWith('node')).status, 'completed');
  assert.equal(rows.find(row => row.summary.startsWith('npm')).status, 'completed');
  await opened.close();
});

test('chat and run refuse a real session without completed setup, and the demo is exempt', () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'bloom-gate-cli-')));
  try {
    configureProvider(join(directory, 'data'));
    const refused = spawnSync(process.execPath, [bin, 'run', '--headless', '--json', 'Task',
      '--data-dir', join(directory, 'data')], { encoding: 'utf8', timeout: 15_000 });
    assert.equal(refused.status, 3, refused.stderr);
    assert.match(refused.stderr, /Setup is not complete/);
    assert.match(refused.stderr, /setup-not-run/);
    const parsed = JSON.parse(refused.stdout.trim().split('\n').at(-1));
    assert.equal(parsed.reason, 'SETUP_INCOMPLETE');

    const demo = spawnSync(process.execPath, [bin, 'run', '--headless', '--demo', '--json', 'Try it',
      '--data-dir', join(directory, 'data')], { encoding: 'utf8', timeout: 15_000 });
    assert.equal(demo.status, 0, demo.stderr);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the web workspace starts Guide while terminal setup is unfinished, and preserves a finished configuration', async () => {
  const { createWebWorkspace } = await import('../src/web.mjs');
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'bloom-gate-web-')));
  try {
    const dataDirectory = join(directory, 'data');
    configureProvider(dataDirectory);
    const initial = createWebWorkspace({ dataDirectory });
    assert.equal(initial.starter.snapshot().mode, 'demo');
    initial.store.close();
    completeSetup(dataDirectory, { level: 2 });
    const web = createWebWorkspace({ dataDirectory, fetcher: () => { throw new Error('no turns here'); } });
    assert.equal(web.starter, undefined);
    assert.ok(web.harness['info']().adapters.some(({ id }) => id === 'coding'));
    web.store.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
