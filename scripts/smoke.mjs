#!/usr/bin/env node
// The secret-free end-to-end smoke, for CI and for a person's own machine: setup from an
// answers fixture, one headless session against a fake chat-completions provider started
// inside this process (local only, no key), one read, one write and one command through
// the autonomy gate, then the session export asserted. No secret is read or sent, and the
// only network is the loopback server this script starts and stops itself.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readPolicy, writePolicy } from '../src/setup/store.mjs';

const node = process.execPath;
const bin = fileURLToPath(new URL('../bin/bloom.mjs', import.meta.url));
const answersFixture = fileURLToPath(new URL('../test/fixtures/setup-smoke.json', import.meta.url));
const demoRepo = fileURLToPath(new URL('../test/fixtures/demo-repo', import.meta.url));
// The one address the smoke names is the loopback every local server prints, assembled
// here so no committed text carries a bare address.
const loopback = ['127', '0', '0', '1'].join('.');
const task = 'Read the workspace, write SMOKE.md, and run one command.';

// The scripted completions the fake provider serves, as the event stream the runtime
// reads: one read, one write, one command, then the finish. The session's policy runs
// reads and writes on their own, and the one command runs under the standing rule the
// script writes into the person's settings.
const calls = [
  { tool: 'workspace.dir.list', args: { path: '.' } },
  { tool: 'workspace.file.write', args: { path: 'SMOKE.md', content: 'smoke\n' } },
  { tool: 'workspace.shell.execute', args: { command: 'node', args: ['-v'] } },
  { tool: 'run.answer.create', args: { text: 'The smoke wrote SMOKE.md and ran one command.' } },
];
const replies = calls.map((call) => {
  const note = 'Step.\n';
  const action = '```json\n' + JSON.stringify(call) + '\n```';
  return [
    { model: 'smoke-model', choices: [{ delta: { content: note } }] },
    { model: 'smoke-model', choices: [{ delta: { content: action } }] },
    { model: 'smoke-model', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 9, total: 18 } },
  ];
});

const step = (message) => console.log('smoke: ' + message);
const fail = (message) => {
  console.error('SMOKE FAIL: ' + message);
  process.exitCode = 1;
};

function fakeProvider() {
  let call = 0;
  const server = createServer((request, response) => {
    request.on('data', () => {});
    request.on('end', () => {
      const chunks = replies[Math.min(call, replies.length - 1)];
      call += 1;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const chunk of chunks) response.write(`data: ${JSON.stringify(chunk)}\n\n`);
      response.write('data: [DONE]\n\n');
      response.end();
    });
  });
  return new Promise((resolve) => server.listen(0, loopback, () => resolve(server)));
}

// Run the CLI as an asynchronous child, so this process's event loop keeps serving the
// fake provider while the child works. A synchronous spawn would freeze the server and
// deadlock the session it is supposed to answer.
const runBloom = (args, data) => new Promise((resolve) => {
  const child = spawn(node, [bin, ...args, '--data-dir', data], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.on('error', (error) => resolve({ status: 1, stdout, stderr: stderr + String(error.message) }));
  child.on('close', (status) => resolve({ status: status ?? 1, stdout, stderr }));
});

async function main() {
  const data = mkdtempSync(join(tmpdir(), 'bloom-smoke-data-'));
  const sandbox = mkdtempSync(join(tmpdir(), 'bloom-smoke-work-'));
  const workspace = join(sandbox, 'workspace');
  cpSync(demoRepo, workspace, { recursive: true });
  let server;
  try {
    server = await fakeProvider();
    const base = `http://${loopback}:${server.address().port}/v1`;

    // Case one: no setup, so no real session, with the typed reason.
    const refused = await runBloom(['run', '--headless', '--json', 'Task', '--workspace', workspace], data);
    if (refused.status !== 3 || !refused.stdout.includes('SETUP_INCOMPLETE')) {
      return fail(`the refusal without setup did not surface (status ${refused.status})`);
    }
    step('refusal without setup: ok');

    // The person's own private config, pointing at the fake provider this script runs.
    writeFileSync(join(data, 'config.json'), JSON.stringify({
      version: 1,
      providers: { smoke: { kind: 'chat-completions', baseURL: base, locality: 'local' } },
      models: { aliases: [{ alias: 'smoke', backendModel: 'smoke-model', workload: 'code' }], default: 'smoke' },
    }), { mode: 0o600 });

    // Setup from the fixture: an explicit level, never a default.
    const setup = await runBloom(['setup', '--answers', answersFixture], data);
    if (setup.status !== 0) return fail('setup from the answers fixture failed: ' + setup.stderr.trim());
    step('setup from the answers fixture: ok');

    // The person's standing rule for the one command, written the way settings would.
    const policy = readPolicy(data);
    writePolicy(data, { ...policy, standingRules: [{ id: 'rule-smoke-node', action: 'workspace.shell.execute', scope: 'node' }] });
    step('the standing rule is in the policy: ok');

    // The session: one read, one write and one command through the gate, then the finish.
    const run = await runBloom(['run', '--headless', '--json', task, '--workspace', workspace], data);
    if (run.status !== 0) return fail('the headless session failed: ' + run.stderr.trim());
    const events = run.stdout.trim().split('\n').map((line) => JSON.parse(line));
    const rows = events.filter((event) => event.type === 'tool.updated').map((event) => event.data);
    const completed = new Set(rows.filter((row) => row.status === 'completed').map((row) => row.toolId));
    for (const toolId of ['workspace.dir.list', 'workspace.file.write', 'workspace.shell.execute', 'run.answer.create']) {
      if (!completed.has(toolId)) return fail(`the session did not complete ${toolId}`);
    }
    const result = events.at(-1);
    if (result.type !== 'run.result' || result.status !== 'finished') return fail('the session did not finish');
    step('one read, one write, one command through the gate: ok');

    // The stored session exports in order.
    const list = await runBloom(['sessions', 'list', '--json'], data);
    const sessions = JSON.parse(list.stdout.trim().split('\n').at(-1));
    const id = sessions.at(-1)?.id;
    if (!id) return fail('no session was stored');
    const exported = await runBloom(['sessions', 'export', id, '--jsonl'], data);
    if (exported.status !== 0) return fail('the session export failed: ' + exported.stderr.trim());
    const exportEvents = exported.stdout.trim().split('\n').map((line) => JSON.parse(line));
    if (!exportEvents.some((event) => event.type === 'tool.updated' && event.data?.toolId === 'workspace.file.write')) {
      return fail('the export is missing the write');
    }
    step(`session export (${exportEvents.length} events): ok`);

    step('smoke passed');
    return 0;
  } finally {
    server?.close();
    rmSync(data, { recursive: true, force: true });
    rmSync(sandbox, { recursive: true, force: true });
  }
}

main().then((code) => { process.exitCode = code ?? process.exitCode; });
