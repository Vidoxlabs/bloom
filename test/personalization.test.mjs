import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHandler } from '../src/http.mjs';
import { configureRoutes } from '../src/cli/setup.mjs';
import { createWebWorkspace } from '../src/web.mjs';
import { checkAgentDefinition, checkAutonomyPolicy } from '@vidoxlabs/seed';

import { createPersonalization } from '../src/setup/personalization.mjs';
import { Store } from '../src/store.mjs';
import { setupReadiness } from '../src/setup/readiness.mjs';
import { loadSetupScript } from '../src/setup/script.mjs';
import {
  ANSWERS_FILE, POLICY_FILE, buildAnswers, buildDefinition, buildPolicy,
  readAnswers, readDefinition, readPolicy, setupIds, writeSetupRecords,
} from '../src/setup/store.mjs';

function fixture(t) {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'bloom-personalization-'));
  t.after(() => rmSync(dataDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const open = () => createPersonalization({ dataDirectory });
  return { dataDirectory, open, guide: open() };
}

function apply(guide, action, value, view = guide.view()) {
  return guide.apply({ action, revision: view.revision, step: view.step, value });
}

test('personalization stays optional and resumes at the same question after restart', (t) => {
  const { dataDirectory, open, guide } = fixture(t);
  assert.equal(guide.view().status, 'idle');
  assert.equal(existsSync(join(dataDirectory, ANSWERS_FILE)), false);
  assert.equal(apply(guide, 'skip-all').status, 'deferred');
  assert.equal(apply(open(), 'resume').question.id, 'name');
  assert.equal(apply(guide, 'skip').question.id, 'role');
  const paused = apply(guide, 'pause');
  assert.equal(paused.status, 'paused');
  assert.equal(paused.question, null);
  assert.equal(open().view().step, 'role');
  assert.equal(apply(open(), 'resume').question.id, 'role');
  assert.equal(apply(open(), 'skip-all').status, 'deferred');
  assert.equal(apply(open(), 'resume').question.id, 'role');
  assert.equal(readAnswers(dataDirectory).progress.personalization.step, 'role');
  assert.equal(readDefinition(dataDirectory), null);
});

test('a stale or mismatched answer cannot advance another question', (t) => {
  const { open, guide } = fixture(t);
  const name = apply(guide, 'start');
  const role = apply(guide, 'answer', 'Scout', name);
  assert.equal(role.step, 'role');
  assert.throws(() => apply(open(), 'answer', 'Duplicate', name), { code: 'PERSONALIZATION_STALE', status: 409 });
  assert.throws(() => apply(open(), 'skip', undefined, { ...role, step: 'name' }), { code: 'PERSONALIZATION_STALE', status: 409 });
  assert.deepEqual(open().view(), role);
});

test('the shared store transaction serializes concurrent updates', (t) => {
  const { dataDirectory } = fixture(t);
  const other = new Store(dataDirectory);
  const store = new Store(dataDirectory);
  try {
    store.db.exec('PRAGMA busy_timeout = 0');
    const guide = createPersonalization({ dataDirectory, store });
    const initial = guide.view();
    other.transaction(() => {
      assert.throws(() => apply(guide, 'start', undefined, initial), (error) => error.errcode === 5);
      assert.deepEqual(guide.view(), initial);
    });
    assert.equal(apply(guide, 'start').step, 'name');
  } finally {
    store.close();
    other.close();
  }
});

test('personalization saves checked records and an explicit level takes effect immediately', (t) => {
  const { dataDirectory, open, guide } = fixture(t);
  apply(guide, 'start');
  apply(guide, 'answer', 'Scout');
  apply(guide, 'answer', 'Summarize the notes I give you.');
  assert.equal(apply(guide, 'answer', 'local-model').step, 'autonomy');
  assert.equal(readPolicy(dataDirectory), null);
  assert.equal(apply(guide, 'answer', 3).autonomyLevel, 3);
  assert.equal(readPolicy(dataDirectory).level, 3);
  assert.equal(readDefinition(dataDirectory), null);
  assert.equal(open().view().autonomyLevel, 3);
  apply(guide, 'answer', 'inbox');
  const folder = join(dataDirectory, 'notes');
  assert.ok(!JSON.stringify(apply(guide, 'answer', folder)).includes(folder));
  apply(guide, 'answer', ['upload', 'paired-companion']);
  const completed = apply(guide, 'answer', 'simple');
  assert.equal(completed.status, 'complete');
  assert.equal(completed.question, null);
  assert.deepEqual(open().view(), completed);
  const definition = readDefinition(dataDirectory);
  const policy = readPolicy(dataDirectory);
  assert.equal(checkAgentDefinition(definition).ok, true);
  assert.equal(checkAutonomyPolicy(policy).ok, true);
  assert.equal(definition.displayName, 'Scout');
  assert.equal(definition.job, 'Summarize the notes I give you.');
  assert.equal(definition.autonomy.policy, policy.id);
  assert.deepEqual(definition.modelRoutes.map(({ kind }) => kind), ['local-model']);
  assert.equal(definition.workflowStyle, 'simple');
  const saved = readAnswers(dataDirectory);
  assert.equal(saved.answers.questions, 'inbox');
  assert.equal(saved.answers['data-folder'], folder);
  assert.deepEqual(saved.answers['context-routes'], ['upload', 'paired-companion']);
  assert.equal(saved.review.finished, true);
  assert.equal(setupReadiness({ dataDirectory }).complete, false);
});

test('the own-key route offers a terminal handoff and rejects pasted credentials', (t) => {
  const { dataDirectory, guide } = fixture(t);
  apply(guide, 'start');
  apply(guide, 'skip');
  apply(guide, 'skip');
  const handoff = apply(guide, 'answer', 'api-key');
  assert.equal(handoff.step, 'own-key');
  assert.equal(handoff.terminalCommand, 'bloom setup --own-key');
  assert.equal(handoff.question.input, 'choice');
  const pasted = ['sk', 'thisisasyntheticvalue'].join('-');
  assert.throws(() => apply(guide, 'answer', pasted), (error) =>
    error.code === 'PERSONALIZATION_INPUT_INVALID' && !error.message.includes(pasted));
  assert.throws(() => guide.apply({ action: 'answer', revision: handoff.revision, step: handoff.step, key: pasted }),
    { code: 'PERSONALIZATION_INPUT_INVALID' });
  assert.ok(!readFileSync(join(dataDirectory, ANSWERS_FILE), 'utf8').includes(pasted));
  assert.equal(apply(guide, 'answer', 'terminal').terminalCommand, 'bloom setup --own-key');
  while (guide.view().step !== 'finish') apply(guide, 'skip');
  assert.equal(apply(guide, 'answer', 'simple').terminalCommand, 'bloom setup --own-key');
  assert.equal(readAnswers(dataDirectory).answers['own-key'], 'terminal');
  assert.equal(existsSync(join(dataDirectory, 'config.json')), false);
});

test('finishing with skipped preferences records no owner level or model choice', (t) => {
  const { dataDirectory, guide } = fixture(t);
  apply(guide, 'start');
  while (guide.view().step !== 'finish') apply(guide, 'skip');
  apply(guide, 'answer', 'advanced');
  const definition = readDefinition(dataDirectory);
  assert.equal(checkAgentDefinition(definition).ok, true);
  assert.equal(definition.autonomy, null);
  assert.deepEqual(definition.modelRoutes, []);
  assert.equal(readPolicy(dataDirectory), null);
  const chip = apply(guide, 'level', 2);
  assert.equal(chip.autonomyLevel, 2);
  assert.equal(chip.status, 'complete');
  assert.equal(readDefinition(dataDirectory).autonomy.policy, readPolicy(dataDirectory).id);
});

test('setting a level explicitly replaces a starter record', (t) => {
  const { dataDirectory, guide } = fixture(t);
  const starter = { ...buildPolicy({ level: 2, policyId: 'policy-starter' }), origin: 'starter' };
  writeFileSync(join(dataDirectory, POLICY_FILE), JSON.stringify(starter));
  assert.equal(guide.view().autonomyLevel, null);
  assert.equal(apply(guide, 'level', 1).autonomyLevel, 1);
  assert.equal(readPolicy(dataDirectory).level, 1);
  assert.equal(Object.hasOwn(readPolicy(dataDirectory), 'origin'), false);
});

test('a finished legacy setup keeps its exact policy and unrelated answers when editing identity', (t) => {
  const { dataDirectory, guide } = fixture(t);
  const { script, digest } = loadSetupScript();
  const ids = setupIds();
  const definition = buildDefinition({
    ...ids, workflowStyle: 'advanced', routes: [{ kind: 'local-model', label: 'Local model' }],
    identity: { displayName: 'Scout', character: 'Thoughtful', job: 'Read notes' },
  });
  const policy = { ...buildPolicy({ ...ids, level: 4 }), overrides: { write: 2 } };
  const answers = buildAnswers({
    script, digest, definition, answers: { autonomy: 4, 'context-routes': ['upload'], questions: 'inline' },
  });
  answers.progress = { other: { stage: 2 } };
  writeSetupRecords(dataDirectory, { answers, definition, policy });
  const policyText = readFileSync(join(dataDirectory, POLICY_FILE), 'utf8');
  assert.equal(guide.view().status, 'idle');
  apply(guide, 'start');
  apply(guide, 'answer', 'New Scout');
  apply(guide, 'pause');
  assert.deepEqual(readDefinition(dataDirectory), definition);
  assert.equal(readAnswers(dataDirectory).review.finished, true);
  apply(guide, 'resume');
  while (guide.view().step !== 'finish') apply(guide, 'skip');
  apply(guide, 'answer', 'advanced');
  assert.equal(readFileSync(join(dataDirectory, POLICY_FILE), 'utf8'), policyText);
  assert.deepEqual(readDefinition(dataDirectory), { ...definition, displayName: 'New Scout' });
  const saved = readAnswers(dataDirectory);
  assert.deepEqual(saved.progress.other, { stage: 2 });
  assert.deepEqual(saved.answers['context-routes'], ['upload']);
  assert.equal(saved.answers.questions, 'inline');
});

test('finishing an older draft records the confirmation for its existing identity', (t) => {
  const { dataDirectory, guide } = fixture(t);
  const { script, digest } = loadSetupScript();
  const ids = setupIds();
  const definition = buildDefinition({
    ...ids, confirmationId: undefined, workflowStyle: null, routes: [],
    identity: { displayName: 'Scout', character: 'Thoughtful', job: 'Read notes' },
  });
  const policy = buildPolicy({ ...ids, level: 2 });
  const answers = buildAnswers({ script, digest, definition, answers: { autonomy: 2 } });
  answers.review.finished = false;
  writeSetupRecords(dataDirectory, { answers, definition, policy });
  apply(guide, 'start');
  while (guide.view().step !== 'finish') apply(guide, 'skip');
  assert.equal(readDefinition(dataDirectory).ownerConfirmation, null);
  apply(guide, 'answer', 'simple');
  const finished = readDefinition(dataDirectory);
  assert.equal(finished.id, definition.id);
  assert.match(finished.ownerConfirmation.confirmation, /^confirm-/);
});

test('private or malformed field values fail without being echoed or advancing the guide', (t) => {
  const { guide } = fixture(t);
  const name = apply(guide, 'start');
  const pasted = ['sk', 'thisisasyntheticvalue'].join('-');
  assert.throws(() => apply(guide, 'answer', pasted), (error) =>
    error.code === 'PERSONALIZATION_INPUT_INVALID' && !error.message.includes(pasted));
  assert.deepEqual(guide.view(), name);
  while (guide.view().step !== 'data-folder') apply(guide, 'skip');
  const folder = guide.view();
  assert.throws(() => apply(guide, 'answer', 'relative-folder'), { code: 'PERSONALIZATION_INPUT_INVALID' });
  assert.deepEqual(guide.view(), folder);
});

test('HTTP /api/personalization skips, pauses, resumes, sets explicit level, and unlocks assistant chat', async (t) => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'bloom-personalization-http-'));
  const workspace = createWebWorkspace({ dataDirectory, workspace: dataDirectory, demo: false });
  const handler = createHandler(workspace.harness, {
    starter: workspace.starter,
    personalization: workspace.personalization,
    syncAssistant: workspace.syncAssistant,
  });
  const loopback = ['127', '0', '0', '1'].join('.');
  const server = createServer((req, res) => handler(req, res));
  await new Promise((resolve) => server.listen(0, loopback, resolve));
  const { port } = server.address();
  const baseUrl = `http://${loopback}:${port}`;
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await workspace.harness.close();
    workspace.store.close();
    rmSync(dataDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  async function api(path, body) {
    const response = await fetch(`${baseUrl}${path}`, body === undefined ? undefined : {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }

  const info = await api('/api/info');
  assert.equal(info.status, 200);
  assert.equal(info.data.personalization, true);
  assert.equal(info.data.starter.policy.origin, 'starter');

  let state = (await api('/api/personalization')).data;
  assert.equal(state.status, 'idle');
  assert.equal(state.autonomyLevel, null);

  state = (await api('/api/personalization', { action: 'skip-all', revision: state.revision })).data;
  assert.equal(state.status, 'deferred');
  state = (await api('/api/personalization', { action: 'resume', revision: state.revision })).data;
  assert.equal(state.step, 'name');

  state = (await api('/api/personalization', { action: 'answer', revision: state.revision, step: state.step, value: 'Aria' })).data;
  assert.equal(state.step, 'role');
  state = (await api('/api/personalization', { action: 'pause', revision: state.revision })).data;
  assert.equal(state.status, 'paused');

  state = (await api('/api/personalization', { action: 'resume', revision: state.revision })).data;
  assert.equal(state.step, 'role');
  state = (await api('/api/personalization', { action: 'level', revision: state.revision, value: 3 })).data;
  assert.equal(state.autonomyLevel, 3);
  assert.equal(readPolicy(dataDirectory).level, 3);
  assert.equal(Object.hasOwn(readPolicy(dataDirectory), 'origin'), false);

  while (state.step && state.step !== 'finish') {
    state = (await api('/api/personalization', { action: 'skip', revision: state.revision, step: state.step })).data;
  }
  state = (await api('/api/personalization', { action: 'answer', revision: state.revision, step: 'finish', value: 'simple' })).data;
  assert.equal(state.status, 'complete');
  assert.ok(state.assistantSessionId);

  const turn = await api(`/api/sessions/${state.assistantSessionId}/turns`, { text: 'Hello Aria' });
  assert.equal(turn.status < 300, true);
  let events = [];
  for (let i = 0; i < 40; i++) {
    events = workspace.store.eventsAfter(state.assistantSessionId, 0);
    if (events.some((event) => event.type === 'assistant.delta' && event.data?.text?.includes('Aria'))) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.ok(events.some((event) => event.type === 'assistant.delta' && event.data?.text?.includes('Aria')));
});

test('CLI bloom setup --own-key rejects mixed mode flags cleanly', (t) => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'bloom-cli-own-key-'));
  t.after(() => rmSync(dataDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const bin = fileURLToPath(new URL('../bin/bloom.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [bin, 'setup', '--own-key', '--status', '--data-dir', dataDirectory], {
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Use --own-key on its own/);
});

test('own-key localOnly refuses cloud endpoints so web workspaces stay openable', async (t) => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'bloom-own-key-local-'));
  let workspace;
  t.after(async () => {
    await workspace?.harness?.close();
    workspace?.store?.close();
    rmSync(dataDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const loopback = ['127', '0', '0', '1'].join('.');
  const cloudBase = 'https://' + ['bloom-own-key', 'invalid'].join('.') + '/v1';
  const lines = ['localgw', cloudBase, `http://${loopback}/fixture-local/v1`, 'local-model'];
  const outputs = [];
  await configureRoutes({
    answers: { 'model-routes': ['api-key'] },
    input: async () => lines.shift() ?? '',
    output: (text) => outputs.push(text),
    directory: dataDirectory,
    tool: { platform: 'none' },
    localOnly: true,
  });
  assert.ok(outputs.some((line) => /local endpoints/i.test(line)));
  workspace = createWebWorkspace({ dataDirectory, workspace: dataDirectory, demo: false });
});

test('writeSetupRecords preserves personalization progress on setup.answers.json', (t) => {
  const { dataDirectory, guide } = fixture(t);
  apply(guide, 'start');
  apply(guide, 'answer', 'Kai');
  apply(guide, 'pause');
  const { script, digest } = loadSetupScript();
  const ids = setupIds();
  const definition = buildDefinition({
    ...ids,
    workflowStyle: 'simple',
    routes: [{ kind: 'local-model', label: 'Local model' }],
    identity: { displayName: 'Scout', character: 'Direct', job: 'Assist' },
  });
  const policy = buildPolicy({ ...ids, level: 2 });
  const answers = buildAnswers({
    script,
    digest,
    definition,
    answers: { autonomy: 2, 'context-routes': ['upload'], questions: 'inline' },
  });
  writeSetupRecords(dataDirectory, { answers, definition, policy });
  assert.equal(readAnswers(dataDirectory).progress?.personalization?.status, 'paused');
});
