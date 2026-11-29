import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createWebWorkspace } from '../src/web.mjs';
import { action, scriptedProvider } from './fixtures/demo-provider.mjs';
import { openCodingSession } from './fixtures/coding-session.mjs';

function directory() {
  const data = realpathSync(mkdtempSync(join(process.cwd(), '.starter-test-')));
  return data;
}

async function turn(web, id, text) {
  const { turnId } = web.harness.start(id, { text });
  for (let attempt = 0; attempt < 100 && web.harness.active.size; attempt++) await delay(10);
  return web.store.eventsAfter(id, 0).filter(event => event.turnId === turnId);
}

test('a new workspace answers in the labelled scripted Guide and reuses its transcript', async t => {
  const dataDirectory = directory();
  const first = createWebWorkspace({ dataDirectory });
  const { sessionId, mode } = first.starter.snapshot();
  assert.equal(mode, 'demo');
  assert.equal(first.store.getSession(sessionId).title, 'Guide');
  const events = await turn(first, sessionId, 'What can you do?');
  assert.ok(events.some(event => event.type === 'assistant.delta' && event.data.text.includes('scripted')));
  await first.harness.close();
  first.store.close();
  const second = createWebWorkspace({ dataDirectory });
  t.after(async () => { await second.harness.close(); second.store.close(); rmSync(dataDirectory, { recursive: true, force: true }); });
  assert.equal(second.starter.snapshot().sessionId, sessionId);
  assert.equal(second.store.listSessions().filter(session => session.adapter === 'guide').length, 1);
  assert.equal(second.store.eventsAfter(sessionId, 0).filter(event => event.type === 'assistant.delta').length, 1);
});

test('the Guide uses the detected model without forwarding an arbitrary model override', async t => {
  const messages = [];
  const device = ['127', '0', '0', '1'].join('.');
  const dataDirectory = directory();
  const web = createWebWorkspace({
    dataDirectory,
    detectedModel: { baseURL: 'http://' + device + '/v1', model: 'fixture-model' },
    fetcher: async (_url, options) => {
      messages.push(JSON.parse(options.body));
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.authorization, undefined);
      return Response.json({ choices: [{ message: { content: 'A device reply.' }, finish_reason: 'stop' }] });
    }
  });
  t.after(async () => { await web.harness.close(); web.store.close(); rmSync(dataDirectory, { recursive: true, force: true }); });
  const { sessionId, mode } = web.starter.snapshot();
  assert.equal(mode, 'local');
  web.harness.start(sessionId, { text: 'Hello', model: 'unexpected-cloud' });
  for (let attempt = 0; attempt < 100 && web.harness.active.size; attempt++) await delay(10);
  assert.equal(messages[0].model, 'fixture-model');
  assert.ok(web.store.eventsAfter(sessionId, 0).some(event => event.data.text === 'A device reply.'));
});

test('starter coding reads the opened folder, asks before writes, and keeps commands blocked', async () => {
  const workspace = realpathSync(mkdtempSync(join(process.cwd(), '.starter-coding-')));
  writeFileSync(join(workspace, 'INPUT.md'), 'local input');
  const policy = { kind: 'autonomy.policy', schema: 1, id: 'bloom-starter', origin: 'starter', level: 2,
    overrides: {}, standingRules: [], spendBudget: null };
  const provider = scriptedProvider([
    action('workspace.file.read', { path: 'INPUT.md' }),
    action('workspace.file.write', { path: 'OUTPUT.md', content: 'one approved write' }),
    action('workspace.shell.execute', { command: 'node', args: ['-v'] }),
    action('run.answer.create', { text: 'Done.' }),
  ]);
  const opened = openCodingSession({ workspace, dataDirectory: join(workspace, 'data'),
    runtime: { policy, workspaceOpened: true }, provider });
  try {
    const questions = [];
    const { events } = await opened.run('Read, edit, then run a command.', request => {
      questions.push(request);
      return 'allow_once';
    });
    assert.deepEqual(questions.map(question => question.actionClass), ['write', 'external']);
    assert.ok(questions.every(question => question.detail.includes('Starter safety')));
    assert.ok(questions.every(question => question.options.map(option => option.kind).join(',') === 'allow_once,reject_once'));
    assert.equal(readFileSync(join(workspace, 'OUTPUT.md'), 'utf8'), 'one approved write');
    assert.ok(events.some(event => event.type === 'tool.updated' && event.data.effect === 'read' && event.data.status === 'completed'));
    assert.ok(events.some(event => event.type === 'tool.updated' && event.data.toolId === 'workspace.shell.execute' && event.data.status === 'refused'));
  } finally {
    await opened.close();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('a declared model only receives a credential-free listing request and can stay off across starts', async () => {
  const dataDirectory = directory();
  const loopback = ['127', '0', '0', '1'].join('.');
  const base = 'http://' + loopback + '/v1';
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, options });
    return Response.json({ data: [{ id: 'remote-cloud' }, { id: 'ready-model' }] });
  };
  const env = { BLOOM_LOCAL_MODEL_BASE_URL: base };
  const first = createWebWorkspace({ dataDirectory, env, fetcher });
  try {
    await first.starter.discover();
    assert.equal(first.starter.snapshot().mode, 'local');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, base + '/models');
    assert.equal(calls[0].options.method, 'GET');
    assert.equal(calls[0].options.redirect, 'error');
    assert.equal(calls[0].options.body, undefined);
    assert.equal(calls[0].options.headers, undefined);
    assert.throws(() => first.harness.createSession({ adapter: 'starter-coding' }), { code: 'STARTER_FOLDER_REQUIRED' });
    await first.starter.connect({ enabled: false });
  } finally {
    await first.harness.close();
    first.store.close();
  }
  const second = createWebWorkspace({ dataDirectory, env, fetcher });
  try {
    await second.starter.discover();
    assert.equal(second.starter.snapshot().mode, 'demo');
    assert.equal(calls.length, 1);
  } finally {
    await second.harness.close();
    second.store.close();
    rmSync(dataDirectory, { recursive: true, force: true });
  }
});

test('a partial advanced record is preserved and opens Guide with a resume entry point', async () => {
  const dataDirectory = directory();
  mkdirSync(dataDirectory, { recursive: true });
  const path = join(dataDirectory, 'setup.answers.json');
  const old = JSON.stringify({ kind: 'setup.answers', schema: 1,
    answers: { 'workflow-style': 'simple' }, review: { finished: false } });
  writeFileSync(path, old);
  const web = createWebWorkspace({ dataDirectory });
  try {
    const { sessionId, resume } = web.starter.snapshot();
    assert.equal(resume, true);
    assert.ok((await turn(web, sessionId, 'Can I continue?')).some(event => event.type === 'assistant.delta'));
    assert.equal(readFileSync(path, 'utf8'), old);
  } finally {
    await web.harness.close();
    web.store.close();
    rmSync(dataDirectory, { recursive: true, force: true });
  }
});
