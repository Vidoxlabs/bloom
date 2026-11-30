import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createHandler } from '../src/http.mjs';
import { createWebWorkspace } from '../src/web.mjs';
import { action, scriptedProvider } from './fixtures/demo-provider.mjs';
import { openCodingSession } from './fixtures/coding-session.mjs';
import { completeSetup } from './helpers/setup-records.mjs';

const removeOptions = { recursive: true, force: true, maxRetries: 10, retryDelay: 50 };
const removeDir = (dir) => rmSync(dir, removeOptions);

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
  t.after(async () => { await second.harness.close(); second.store.close(); removeDir(dataDirectory); });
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
  t.after(async () => { await web.harness.close(); web.store.close(); removeDir(dataDirectory); });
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
    removeDir(workspace);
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
    removeDir(dataDirectory);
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
    removeDir(dataDirectory);
  }
});

test('unfinished HTTP workspace refuses team and non-Guide sessions, and Guide adopts the configured model after setup', async t => {
  const dataDirectory = directory();
  const loopback = ['127', '0', '0', '1'].join('.');
  const requests = [];
  const fetcher = async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return Response.json({ choices: [{ message: { content: 'Configured local reply.' }, finish_reason: 'stop' }] });
  };
  const web = createWebWorkspace({ dataDirectory, fetcher });
  const server = createServer(createHandler(web.harness, { starter: web.starter }));
  await new Promise((resolve) => server.listen(0, loopback, resolve));
  const origin = 'http://' + loopback + ':' + server.address().port;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await web.harness.close();
    web.store.close();
    removeDir(dataDirectory);
  });

  const teamAttempt = await fetch(origin + '/api/teams', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Early team' }),
  });
  assert.equal(teamAttempt.status, 409);
  assert.equal((await teamAttempt.json()).code, 'SETUP_INCOMPLETE');

  const sessionAttempt = await fetch(origin + '/api/sessions', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}),
  });
  assert.equal(sessionAttempt.status, 409);
  assert.equal((await sessionAttempt.json()).code, 'SETUP_INCOMPLETE');

  // Even a pre-existing non-Guide session cannot run turns before setup finishes.
  const stale = web.store.createSession({ workspace: dataDirectory, adapter: 'coding', model: null });
  const turnAttempt = await fetch(origin + '/api/sessions/' + stale.id + '/turns', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Run anyway' }),
  });
  assert.equal(turnAttempt.status, 409);
  assert.equal((await turnAttempt.json()).code, 'SETUP_INCOMPLETE');

  // Complete setup on disk with a local provider and trigger activation via /api/info.
  completeSetup(dataDirectory, { level: 3 });
  writeFileSync(join(dataDirectory, 'config.json'), JSON.stringify({
    version: 1,
    providers: { first: { kind: 'chat-completions', baseURL: 'http://' + loopback + '/v1', locality: 'local' } },
    models: { aliases: [{ alias: 'default', backendModel: 'configured-local', workload: 'code' }], default: 'default' },
  }));
  const info = await (await fetch(origin + '/api/info')).json();
  assert.equal(info.starter, undefined);

  const guideId = web.store.ensureGuideSession('');
  const events = await turn(web, guideId, 'Are you using the configured model?');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, 'configured-local');
  assert.ok(events.some(event => event.type === 'assistant.delta' && event.data.text === 'Configured local reply.'));
});
