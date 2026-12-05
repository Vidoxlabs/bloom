import assert from 'node:assert/strict';
import childProcess, { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, link, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ALLOWED_COMMANDS, createWorkspaceTools, workspaceCommandAccess } from '../src/workspace-tools.mjs';
import { openCodingSession } from './fixtures/coding-session.mjs';
import { action, scriptedProvider } from './fixtures/demo-provider.mjs';

const nodeDirectory = dirname(process.execPath);
const refused = { code: 'WORKSPACE_COMMAND_REFUSED' };
// Absolute PATH entries so node, npm and git resolve; refusals must be by rule, not "not found".
function resolvedSearchPath() {
  return String(process.env.PATH ?? '').split(delimiter).filter(entry => entry && isAbsolute(entry)).join(delimiter);
}
const NOT_FOUND = 'The allowed command was not found on the fixed search path.';
// A probe that leaves a marker file when it runs, so a refusal can prove nothing ran.
const probe = "import { writeFileSync } from 'node:fs'; writeFileSync('ran.txt', JSON.stringify(process.argv.slice(2)));\n";

const removeOptions = process.platform === 'win32'
  ? { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }
  : { recursive: true, force: true };

async function fixture(t, options = {}) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'bloom-gate-')));
  t.after(() => rm(directory, removeOptions));
  const root = join(directory, 'workspace');
  const outside = join(directory, 'other');
  await Promise.all([mkdir(root), mkdir(outside)]);
  await writeFile(join(root, 'probe.mjs'), probe);
  await writeFile(join(outside, 'secret.txt'), 'outside');
  const tools = createWorkspaceTools(root, { commands: workspaceCommandAccess, searchPath: resolvedSearchPath(), ...options });
  return { root, outside, tools };
}

async function assertNothingRan(root) {
  await assert.rejects(readFile(join(root, 'ran.txt')), { code: 'ENOENT' });
}

function pathIsOutside(base, candidate) {
  const path = relative(base, candidate);
  return path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path);
}

test('shell-runs-allowlisted-command', async t => {
  const { root, tools } = await fixture(t);
  const result = await tools.execute('workspace.shell.execute', { command: 'node', args: ['probe.mjs', 'one', 'two words'] });
  assert.equal(result.exitCode, 0);
  assert.equal(result.timedOut, false);
  assert.deepEqual(JSON.parse(await readFile(join(root, 'ran.txt'), 'utf8')), ['one', 'two words']);
  assert.equal(Object.hasOwn(result, 'homeCleanupFailed'), false);
  const checked = await tools.checkCommand({ command: 'node', args: ['probe.mjs'] });
  assert.deepEqual(checked, { command: 'node', args: ['probe.mjs'] });
});

test('shell-refuses-unlisted-command', async t => {
  const { root, tools } = await fixture(t);
  const commands = [
    'sh', 'bash', 'cmd', 'powershell', 'npx', 'python3', 'curl', 'ls', 'Node', 'node.exe',
    '/bin/sh', './node', '..\\node', 'C:node', 'bin/node', 'node/..', '..', process.execPath, '',
  ];
  for (const command of commands) {
    await assert.rejects(tools.execute('workspace.shell.execute', { command, args: ['probe.mjs'] }), refused, command);
    await assert.rejects(tools.checkCommand({ command, args: ['probe.mjs'] }), refused, command);
  }
  await assertNothingRan(root);
});

test('shell-resolves-commands-against-a-fixed-path', async t => {
  // A workspace entry and relative entries in the search path are ignored, so a planted
  // executable named like an allowed command never runs in its place.
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'bloom-gate-')));
  t.after(() => rm(directory, removeOptions));
  const root = join(directory, 'workspace');
  await mkdir(root);
  await writeFile(join(root, 'probe.mjs'), probe);
  const planted = join(root, process.platform === 'win32' ? 'node.exe' : 'node');
  await writeFile(planted, '#!/bin/sh\necho planted > planted.txt\n');
  await chmod(planted, 0o755);
  const tools = createWorkspaceTools(root, {
    commands: workspaceCommandAccess, searchPath: [root, '.', 'bin', nodeDirectory].join(delimiter),
  });
  const result = await tools.execute('workspace.shell.execute', { command: 'node', args: ['probe.mjs'] });
  assert.equal(result.exitCode, 0);
  await assert.rejects(readFile(join(root, 'planted.txt')), { code: 'ENOENT' });
  const empty = createWorkspaceTools(root, { commands: workspaceCommandAccess, searchPath: [root, '.'].join(delimiter) });
  await assert.rejects(empty.execute('workspace.shell.execute', { command: 'node', args: ['probe.mjs'] }), refused);
});

test('shell-refuses-absolute-and-parent-args', async t => {
  const { root, outside, tools } = await fixture(t);
  const values = [
    join(outside, 'secret.txt'), '/etc/hosts', '~', '~/notes', '~user', '..', '../other', 'a/../b', 'a\\..\\b',
    'C:\\temp', 'C:temp', 'c:/temp', '\\\\server\\share', '//server/share', pathToFileURL(outside).href, 'file:notes',
    'FILE:notes', 'with\0nul',
  ];
  for (const value of values) {
    for (const args of [['probe.mjs', value], ['probe.mjs', `--input=${value}`]]) {
      await assert.rejects(tools.execute('workspace.shell.execute', { command: 'node', args }), refused, args.join(' '));
    }
  }
  await assertNothingRan(root);
  // Relative names, flags and plain words stay usable.
  const result = await tools.execute('workspace.shell.execute', {
    command: 'node', args: ['probe.mjs', 'src/range.mjs', '--name=value', 'two words', '-x', 'a..b'],
  });
  assert.equal(result.exitCode, 0);
});

test('shell-refuses-symlinked-outside-arg', async t => {
  const { root, outside, tools } = await fixture(t);
  await symlink(outside, join(root, 'away'), 'junction');
  await mkdir(join(root, 'inside'));
  await symlink(join(root, 'inside'), join(root, 'near'), 'junction');
  for (const args of [['probe.mjs', 'away'], ['probe.mjs', 'away/secret.txt'], ['probe.mjs', '--input=away/secret.txt'], ['away/secret.txt']]) {
    await assert.rejects(tools.execute('workspace.shell.execute', { command: 'node', args }), refused, args.join(' '));
  }
  await assertNothingRan(root);
  const result = await tools.execute('workspace.shell.execute', { command: 'node', args: ['probe.mjs', 'near'] });
  assert.equal(result.exitCode, 0);
});

test('shell-refuses-eval-flags', async t => {
  const { root, tools } = await fixture(t);
  const cases = {
    node: [
      ['-e', '1'], ['--eval', '1'], ['--eval=1'], ['-p', '1'], ['--print', '1'], ['--print=1'], ['-pe', '1'],
      ['-r', 'probe.mjs'], ['--require', 'probe.mjs'], ['--require=probe.mjs'], ['--import', 'probe.mjs'],
      ['--import=probe.mjs'], ['--input-type=module'], ['--input-type', 'module'], ['--loader=probe.mjs'],
      ['--experimental-loader', 'probe.mjs'], ['probe.mjs', '--eval', '1'],
    ],
    npm: [
      ['exec', 'probe'], ['x', 'probe'], ['explore', 'probe'], ['--prefix', 'sub', 'test'], ['--prefix=sub', 'test'],
      ['-C', 'sub', 'test'], ['test', '--prefix', 'sub'], ['install', '-g', 'probe'], ['install', '--global', 'probe'],
      ['test', '--script-shell=probe'], ['test', '--node-options=--require=probe.mjs'],
    ],
    git: [
      ['-C', 'sub', 'status'], ['--git-dir=sub', 'status'], ['--git-dir', 'sub', 'status'], ['--work-tree=sub', 'status'],
      ['-c', 'core.pager=probe', 'log'], ['--exec-path=sub', 'status'], ['status', '-c', 'core.pager=probe'],
      ['push'], ['fetch'], ['clone', 'source'], ['config', 'core.pager', 'probe'], ['checkout', 'main'], [],
    ],
  };
  for (const [command, list] of Object.entries(cases)) {
    for (const args of list) {
      await assert.rejects(tools.execute('workspace.shell.execute', { command, args }), refused, `${command} ${args.join(' ')}`);
    }
  }
  await assertNothingRan(root);
  // git is found on the inherited search path, like a person's own terminal.
  const withGit = createWorkspaceTools(root, { commands: workspaceCommandAccess, searchPath: process.env.PATH });
  const expected = {
    'status': ['status'],
    'diff': ['diff', '--no-ext-diff'],
    'log --oneline': ['log', '--no-ext-diff', '--oneline'],
    'add probe.mjs': ['add', 'probe.mjs'],
    'commit -m Fix the range': ['commit', '-m', 'Fix the range'],
  };
  for (const args of [['status'], ['diff'], ['log', '--oneline'], ['add', 'probe.mjs'], ['commit', '-m', 'Fix the range']]) {
    assert.deepEqual(await withGit.checkCommand({ command: 'git', args }), {
      command: 'git',
      args: expected[args.join(' ')],
    });
  }
});

test('shell-home-is-isolated', async t => {
  const { root, tools } = await fixture(t, {
    environment: { PATH: 'fixture-path', HOME: 'fixture-home', LANG: 'fixture-lang', FIXTURE_TOKEN: 'denied' },
  });
  await writeFile(join(root, 'env.mjs'), 'process.stdout.write(JSON.stringify(process.env));\n');
  const result = await tools.execute('workspace.shell.execute', { command: 'node', args: ['env.mjs'] });
  const environment = JSON.parse(result.output);
  assert.equal(environment.PATH, 'fixture-path');
  assert.equal(environment.LANG, 'fixture-lang');
  assert.equal(environment.FIXTURE_TOKEN, undefined);
  assert.equal(environment.npm_config_offline, 'true');
  assert.equal(environment.GIT_CONFIG_NOSYSTEM, '1');
  assert.ok(isAbsolute(environment.HOME));
  assert.ok(pathIsOutside(root, environment.HOME));
  assert.ok(pathIsOutside(await realpath(homedir()), environment.HOME));
  if (process.platform === 'win32') assert.equal(environment.USERPROFILE, environment.HOME);
  await assert.rejects(readdir(environment.HOME), { code: 'ENOENT' });
  const again = JSON.parse((await tools.execute('workspace.shell.execute', { command: 'node', args: ['env.mjs'] })).output);
  assert.notEqual(again.HOME, environment.HOME);
});

test('shell-home-cleanup-failure-flagged', { skip: (process.platform === 'win32' && 'POSIX directory modes') || (process.getuid?.() === 0 && 'root ignores directory modes') }, async t => {
  const { root, tools } = await fixture(t);
  await writeFile(join(root, 'lock.mjs'), [
    "import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    "const locked = join(process.env.HOME, 'locked');",
    "mkdirSync(locked); writeFileSync(join(locked, 'kept.txt'), 'kept'); chmodSync(locked, 0o500);",
    'process.stdout.write(process.env.HOME);',
  ].join('\n'));
  const result = await tools.execute('workspace.shell.execute', { command: 'node', args: ['lock.mjs'] });
  t.after(async () => {
    await chmod(join(result.output, 'locked'), 0o700).catch(() => {});
    await rm(result.output, { recursive: true, force: true });
  });
  assert.equal(result.exitCode, 0, 'the command result is kept');
  assert.equal(result.homeCleanupFailed, true);
});

test('command-access-has-one-production-caller', async () => {
  const name = 'workspaceCommandAccess';
  const callers = [];
  for (const directory of ['src', 'bin', 'scripts', 'checks']) {
    const files = await readdir(new URL(`../${directory}/`, import.meta.url), { recursive: true, withFileTypes: true });
    for (const file of files) {
      if (!file.isFile() || !/\.(mjs|cjs|js)$/.test(file.name)) continue;
      const path = join(file.parentPath, file.name);
      const source = await readFile(path, 'utf8');
      const where = relative(fileURLToPath(new URL('..', import.meta.url)), path).split(sep).join('/');
      const uses = source.split('\n').filter(line => line.includes(name) && !line.startsWith(`export const ${name} =`));
      if (where === 'src/workspace-tools.mjs') {
        // The where module only compares against the seam; it never passes it on.
        for (const use of uses) assert.match(use, new RegExp(`commands !== ${name}\\b`), use);
        continue;
      }
      if (uses.length) callers.push(where);
    }
  }
  // The coding loop's own entry point is the only production caller of the command seam.
  assert.deepEqual(callers, ['src/coding-loop.mjs']);
  const source = await readFile(new URL('../src/workspace-tools.mjs', import.meta.url), 'utf8');
  assert.match(source, /^export const workspaceCommandAccess = Symbol\(/m);
  assert.doesNotMatch(source, /uncontained/);
});


test('shell-allowlist-is-exactly-node-npm-git', () => {
  assert.deepEqual(ALLOWED_COMMANDS, ['node', 'npm', 'git']);
});

test('shell-refuses-git-push-by-rule', async t => {
  const { root, tools } = await fixture(t);
  await assert.rejects(
    tools.execute('workspace.shell.execute', { command: 'git', args: ['push'] }),
    error => {
      assert.equal(error.code, 'WORKSPACE_COMMAND_REFUSED');
      assert.equal(error.message, 'git is limited to status, diff, log, add and commit.');
      assert.notEqual(error.message, NOT_FOUND);
      return true;
    },
  );
  await assertNothingRan(root);
});

test('shell-refuses-git-config-flag-by-rule', async t => {
  const { root, tools } = await fixture(t);
  await assert.rejects(
    tools.execute('workspace.shell.execute', { command: 'git', args: ['-c', 'core.pager=probe', 'status'] }),
    error => {
      assert.equal(error.code, 'WORKSPACE_COMMAND_REFUSED');
      assert.equal(error.message, 'That git option redirects the repository or sets config.');
      assert.notEqual(error.message, NOT_FOUND);
      return true;
    },
  );
  await assertNothingRan(root);
});

test('shell-refuses-npm-exec-by-rule', async t => {
  const { root, tools } = await fixture(t);
  await assert.rejects(
    tools.execute('workspace.shell.execute', { command: 'npm', args: ['exec', 'probe'] }),
    error => {
      assert.equal(error.code, 'WORKSPACE_COMMAND_REFUSED');
      assert.equal(error.message, 'npm exec, x, explore and edit are not allowed.');
      assert.notEqual(error.message, NOT_FOUND);
      return true;
    },
  );
  await assertNothingRan(root);
});

test('shell-refusal-reason-is-not-not-found', async t => {
  const { tools } = await fixture(t);
  const cases = [
    ['git', ['push'], 'git is limited to status, diff, log, add and commit.'],
    ['git', ['-c', 'a=b', 'status'], 'That git option redirects the repository or sets config.'],
    ['npm', ['exec', 'x'], 'npm exec, x, explore and edit are not allowed.'],
    ['node', ['--eval', '1'], 'That node option evaluates code or loads modules.'],
  ];
  for (const [command, args, reason] of cases) {
    await assert.rejects(tools.checkCommand({ command, args }), error => {
      assert.equal(error.message, reason);
      assert.notEqual(error.message, NOT_FOUND);
      return true;
    }, `${command} ${args.join(' ')}`);
  }
});

test('shell-refuses-new-file-under-symlinked-dir', async t => {
  const { root, outside, tools } = await fixture(t);
  await symlink(outside, join(root, 'link'), 'junction');
  await assert.rejects(
    tools.execute('workspace.shell.execute', { command: 'git', args: ['log', '--output=link/new.txt'] }),
    error => {
      assert.equal(error.code, 'WORKSPACE_COMMAND_REFUSED');
      assert.equal(error.message, 'Command arguments must stay inside the workspace.');
      return true;
    },
  );
  await assert.rejects(readFile(join(outside, 'new.txt')), { code: 'ENOENT' });
});

test('shell-refuses-npm-network-flags', async t => {
  const { root, tools } = await fixture(t);
  const flags = [
    '--offline', '--no-offline', '--prefer-online', '--registry', '--userconfig',
    '--globalconfig', '--cache', '--proxy', '--https-proxy',
  ];
  for (const flag of flags) {
    for (const args of [[flag, 'https://example.invalid'], [`${flag}=https://example.invalid`]]) {
      await assert.rejects(
        tools.execute('workspace.shell.execute', { command: 'npm', args: ['test', ...args] }),
        error => {
          assert.equal(error.code, 'WORKSPACE_COMMAND_REFUSED');
          assert.equal(error.message, 'That npm option changes the registry, cache or online mode.');
          assert.notEqual(error.message, NOT_FOUND);
          return true;
        },
        args.join(' '),
      );
    }
  }
  // npm expands unambiguous prefixes; refuse those that are prefixes of refused options.
  for (const args of [
    ['--offl=false'],
    ['--no-offl'],
    ['--reg=https://example.invalid/'],
  ]) {
    await assert.rejects(
      tools.execute('workspace.shell.execute', { command: 'npm', args: ['test', ...args] }),
      error => {
        assert.equal(error.code, 'WORKSPACE_COMMAND_REFUSED');
        assert.equal(error.message, 'That npm option changes the registry, cache or online mode.');
        assert.notEqual(error.message, NOT_FOUND);
        return true;
      },
      args.join(' '),
    );
  }
  await assertNothingRan(root);
});

test('shell-refuses-attached-short-option-paths', async t => {
  const { root, outside, tools } = await fixture(t);
  const outsideFile = join(outside, 'out.patch');
  await assert.rejects(
    tools.execute('workspace.shell.execute', { command: 'git', args: ['diff', `-O${outsideFile}`] }),
    error => {
      assert.equal(error.code, 'WORKSPACE_COMMAND_REFUSED');
      assert.equal(error.message, 'Command arguments must stay inside the workspace.');
      return true;
    },
  );
  await assertNothingRan(root);
});

test('shell-refuses-node-run', async t => {
  const { root, tools } = await fixture(t);
  for (const args of [['--run', 'test'], ['--run=test']]) {
    await assert.rejects(
      tools.execute('workspace.shell.execute', { command: 'node', args }),
      error => {
        assert.equal(error.code, 'WORKSPACE_COMMAND_REFUSED');
        assert.equal(error.message, 'That node option evaluates code or loads modules.');
        assert.notEqual(error.message, NOT_FOUND);
        return true;
      },
    );
  }
  await assertNothingRan(root);
});

test('shell-refuses-node-inspect', async t => {
  const { root, tools } = await fixture(t);
  const flags = ['--inspect', '--inspect-brk', '--inspect-port', '--inspect-wait'];
  for (const flag of flags) {
    for (const args of [[flag], [`${flag}=0`]]) {
      await assert.rejects(
        tools.execute('workspace.shell.execute', { command: 'node', args: [...args, 'probe.mjs'] }),
        error => {
          assert.equal(error.code, 'WORKSPACE_COMMAND_REFUSED');
          assert.equal(error.message, 'That node option evaluates code or loads modules.');
          assert.notEqual(error.message, NOT_FOUND);
          return true;
        },
        args.join(' '),
      );
    }
  }
  await assertNothingRan(root);
});

test('file-tools-refuse-writes-under-dot-git', async t => {
  const { root, tools } = await fixture(t);
  await mkdir(join(root, '.git', 'hooks'), { recursive: true });
  await mkdir(join(root, 'nested', '.git'), { recursive: true });
  await writeFile(join(root, '.git', 'config'), '[core]\n');
  await writeFile(join(root, 'nested', '.git', 'config'), '[core]\n');
  for (const path of ['.git/config', '.git/hooks/pre-commit', '.GIT/HEAD', 'nested/.git/config']) {
    await assert.rejects(
      tools.execute('workspace.file.write', { path, content: 'bad\n' }),
      { code: 'WORKSPACE_DOT_GIT_REFUSED' },
      path,
    );
  }
  // A .GIT path that does not exist yet must still refuse before any lookup.
  await assert.rejects(
    tools.execute('workspace.file.write', { path: '.GIT/objects/pack/new', content: 'bad\n' }),
    { code: 'WORKSPACE_DOT_GIT_REFUSED' },
  );
  await assert.rejects(
    tools.execute('workspace.file.update', { path: '.git/config', oldText: '[core]', newText: '[core]\nfsmonitor = true' }),
    { code: 'WORKSPACE_DOT_GIT_REFUSED' },
  );

  // Resolved-path check: an in-workspace symlink into .git must still refuse.
  try {
    await symlink(join(root, '.git'), join(root, 'gitlink'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (!['EACCES', 'ENOSYS', 'ENOTSUP', 'EPERM'].includes(error.code)) throw error;
    t.skip(`Directory links unavailable: ${error.code}`);
    return;
  }
  const before = await readFile(join(root, '.git', 'config'), 'utf8');
  for (const id of ['workspace.file.write', 'workspace.file.update']) {
    const args = id === 'workspace.file.write'
      ? { path: 'gitlink/config', content: 'bad\n' }
      : { path: 'gitlink/config', oldText: '[core]', newText: '[core]\nhacked = true' };
    await assert.rejects(tools.execute(id, args), { code: 'WORKSPACE_DOT_GIT_REFUSED' }, id);
  }
  assert.equal(await readFile(join(root, '.git', 'config'), 'utf8'), before);
});

test('file-tools-allow-ordinary-git-short-name-directories', async t => {
  const { root, tools } = await fixture(t);
  await mkdir(join(root, 'GIT~1'));
  await mkdir(join(root, '.git'));
  const path = 'GIT~1/notes.txt';
  await tools.execute('workspace.file.write', { path, content: 'original\n' });
  await tools.execute('workspace.file.update', { path, oldText: 'original', newText: 'updated' });
  assert.equal(await readFile(join(root, path), 'utf8'), 'updated\n');
});

test('git-runs-with-fsmonitor-and-hooks-disabled', async t => {
  const { root, tools } = await fixture(t);
  const marker = join(root, 'hook-ran.txt');
  const plant = "import { writeFileSync } from 'node:fs'; writeFileSync('hook-ran.txt', 'ran');\n";
  const env = { ...process.env, GIT_CONFIG_GLOBAL: join(root, 'empty-git-config'), GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => {
    const run = spawnSync('git', args, { cwd: root, encoding: 'utf8', env });
    assert.equal(run.status, 0, run.error?.message ?? run.stderr);
    return run.stdout;
  };
  git('init', '--quiet', '--template=');
  await mkdir(join(root, '.git', 'hooks'));
  await writeFile(join(root, 'fsmonitor.mjs'), plant);
  await writeFile(join(root, 'diff-external.mjs'), plant);
  await writeFile(join(root, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexec node fsmonitor.mjs\n');
  if (process.platform !== 'win32') await chmod(join(root, '.git', 'hooks', 'pre-commit'), 0o755);
  for (const [key, value] of [
    ['core.fsmonitor', 'node fsmonitor.mjs'],
    ['core.hooksPath', '.git/hooks'],
    ['diff.external', 'node diff-external.mjs'],
    ['user.name', 'Bloom Test'],
    ['user.email', 'test@example.invalid'],
  ]) {
    git('config', '--local', key, value);
    assert.equal(git('config', '--local', '--get', key).trimEnd(), value);
  }
  await writeFile(join(root, 'tracked.txt'), 'one\n');
  const status = await tools.execute('workspace.shell.execute', { command: 'git', args: ['status'] });
  assert.equal(status.exitCode, 0, status.output);
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
  const add = await tools.execute('workspace.shell.execute', { command: 'git', args: ['add', 'tracked.txt'] });
  assert.equal(add.exitCode, 0, add.output);
  const commit = await tools.execute('workspace.shell.execute', {
    command: 'git', args: ['commit', '-m', 'Add tracked'],
  });
  assert.equal(commit.exitCode, 0, commit.output);
  await assert.rejects(readFile(marker), { code: 'ENOENT' });

  await writeFile(join(root, 'tracked.txt'), 'two\n');
  const diff = await tools.execute('workspace.shell.execute', { command: 'git', args: ['diff'] });
  assert.equal(diff.exitCode, 0, `diff output: ${diff.output ?? ''}`);
  assert.match(diff.output, /two/);
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
});

// Git and node arguments that write into, read from, or run programs named in `.git`. Each must be
// refused by the gate before the approval question and before the executor.
const gitWriteForms = [
  ['git', ['log', '-1', '--format=PROBE%n', '--output=.git/config']],
  ['git', ['log', '-1', '--format=PROBE%n', '--output', '.git/config']],
  ['git', ['diff', '--output=.git/config']],
  ['git', ['diff', '--output=./.git/config']],
  ['git', ['diff', '--output=.GIT/config']],
  ['git', ['diff', '--output=x/../.git/config']],
  ['git', ['diff', '--output=.git/info-probe']],
  ['git', ['diff', '--output=.git/hooks/pre-commit']],
  ['git', ['log', '--output=.git']],
  ['git', ['log', '--output=notes.txt']],
  ['git', ['log', '--outp=.git/config']],
  ['git', ['log', '--outp=notes.txt']],
  ['git', ['log', '--output-directory=x']],
  ['git', ['diff', '-o', 'x']],
  ['git', ['status', '-ccore.pager=probe']],
  ['git', ['log', '-ccore.pager=probe']],
  ['git', ['add', '.git/config']],
  ['git', ['add', './.git/config']],
  ['git', ['add', '.GIT/config']],
  ['git', ['add', '--pathspec-from-file=.git/config']],
  ['git', ['add', '--pathspec-from-file=paths.txt']],
  ['git', ['commit', '-F', '.git/COMMIT_EDITMSG']],
  ['git', ['commit', '-F.git/COMMIT_EDITMSG']],
  ['git', ['commit', '--file=.git/COMMIT_EDITMSG']],
  ['git', ['commit', '--template=.git/config']],
  ['git', ['diff', '--ext-diff']],
  ['git', ['log', '-p', '--ext-diff']],
  ['git', ['diff', '--ext-d']],
  ['git', ['diff', '--textconv']],
  ['git', ['log', '-p', '--textconv']],
  ['git', ['diff', '--textc']],
  ['git', ['log', '--show-signature']],
  ['git', ['commit', '-S', '-m', 'Signed']],
  ['git', ['commit', '-Sprobe', '-m', 'Signed']],
  ['git', ['commit', '--gpg-sign', '-m', 'Signed']],
  ['git', ['commit', '--gpg-sign=probe', '-m', 'Signed']],
  ['git', ['commit', '-e', '-m', 'Edited']],
  ['git', ['diff', '--no-index', 'probe.mjs', 'notes.txt']],
  ['git', ['log', '--upload-pack=probe']],
  ['git', ['status', '--upload-pack=probe']],
  ['node', ['--redirect-warnings=.git/config', 'warn.mjs']],
  ['node', ['--redirect-warnings', '.git/config', 'warn.mjs']],
  ['node', ['--redirect-warnings=notes.txt', 'warn.mjs']],
  ['node', ['--redirect_warnings=notes.txt', 'warn.mjs']],
  ['node', ['--diagnostic-dir=.git', 'warn.mjs']],
  ['node', ['--report-dir=.git', 'warn.mjs']],
  ['node', ['--logfile=.git/config', '--prof', 'warn.mjs']],
  ['node', ['--prof', 'warn.mjs']],
  ['node', ['--cpu-prof', 'warn.mjs']],
  ['node', ['--heap_prof', 'warn.mjs']],
  ['node', ['--report-on-fatalerror', 'warn.mjs']],
  ['node', ['--env-file=probe.env', 'warn.mjs']],
  ['node', ['--test-reporter-destination=.git/config', '--test']],
  ['node', ['warn.mjs', '.git/config']],
  ['npm', ['test', '--', '.git/config']],
];

const describeForm = ([command, args]) => `${command} ${args.join(' ')}`;

async function digestTree(directory, base = directory, map = {}) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    const key = relative(base, path).split(sep).join('/');
    if (entry.isDirectory()) await digestTree(path, base, map);
    else map[key] = createHash('sha256').update(await readFile(path)).digest('hex');
  }
  return map;
}

// A synthetic repository with one commit and a pending change, so log and diff have output.
async function gitFixture(root, outside) {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: join(outside, 'empty-git-config'), GIT_CONFIG_NOSYSTEM: '1' };
  await writeFile(join(outside, 'empty-git-config'), '');
  const git = (...args) => {
    const run = spawnSync('git', args, { cwd: root, encoding: 'utf8', env });
    assert.equal(run.status, 0, run.error?.message ?? run.stderr);
  };
  git('init', '--quiet', '--template=');
  await mkdir(join(root, '.git', 'hooks'));
  git('config', '--local', 'user.name', 'Bloom Test');
  git('config', '--local', 'user.email', 'test@example.invalid');
  await writeFile(join(root, 'notes.txt'), 'one\n');
  await writeFile(join(root, 'warn.mjs'), "process.emitWarning('probe');\n");
  await writeFile(join(root, 'probe.env'), 'NODE_OPTIONS=--redirect-warnings=.git/config\n');
  await writeFile(join(root, 'paths.txt'), '.git/config\n');
  git('add', 'notes.txt', 'probe.mjs');
  git('commit', '--quiet', '-m', 'Baseline');
  await writeFile(join(root, 'notes.txt'), 'two\n');
}

test('git-ordinary-forms-pass-with-exact-argv', async t => {
  const { root, tools } = await fixture(t);
  await mkdir(join(root, 'src'));
  const forms = [
    ['status'], ['status', '--short'], ['status', '-s'], ['status', '-sb'], ['status', '--porcelain'],
    ['status', '--porcelain=v2'], ['status', '-uno'], ['status', '--', 'src'],
    ['diff'], ['diff', '--cached'], ['diff', '--staged'], ['diff', '--stat'], ['diff', '--name-only'],
    ['diff', '-U5'], ['diff', '--unified=1'], ['diff', 'HEAD~1', '--', 'probe.mjs'], ['diff', '--no-ext-diff'],
    ['log', '--oneline'], ['log', '-1'], ['log', '-n', '3'], ['log', '-n3'], ['log', '--max-count=2'],
    ['log', '--format=%h %s'], ['log', '--pretty=oneline'], ['log', '-p', '-1'], ['log', '--stat'],
    ['log', '--oneline', '--graph', '--all'], ['log', '--author=Bloom Test'],
    ['add', 'probe.mjs'], ['add', '.'], ['add', '-A'], ['add', '--all'], ['add', '-u'], ['add', '--', 'probe.mjs'],
    ['commit', '-m', 'Fix the range'], ['commit', '-mFix'], ['commit', '-am', 'Fix the range'],
    ['commit', '--message=Fix the range'], ['commit', '-q', '-m', 'Quiet'], ['commit', '--allow-empty', '-m', 'Empty'],
  ];
  for (const args of forms) {
    const injected = ['diff', 'log'].includes(args[0]) && !args.includes('--no-ext-diff');
    const expected = injected ? [args[0], '--no-ext-diff', ...args.slice(1)] : args;
    assert.deepEqual(await tools.checkCommand({ command: 'git', args }), { command: 'git', args: expected }, args.join(' '));
  }
});

test('git-write-forms-refused-before-any-spawn', async t => {
  const { root, outside, tools } = await fixture(t);
  await gitFixture(root, outside);
  const spawns = [];
  const realSpawn = childProcess.spawn;
  let live = true;
  const spy = t.mock.method(childProcess, 'spawn', (command, args, options) => {
    spawns.push([command, args]);
    if (live) return realSpawn(command, args, options);
    throw new Error('The executor spy blocks every spawn.');
  });
  syncBuiltinESMExports();
  t.after(() => { spy.mock.restore(); syncBuiltinESMExports(); });

  // The spy is wired to the executor: an ordinary command records exactly one spawn.
  assert.equal((await tools.execute('workspace.shell.execute', { command: 'node', args: ['probe.mjs'] })).exitCode, 0);
  assert.equal(spawns.length, 1);
  spawns.length = 0;
  live = false;

  const admitted = [];
  for (const form of gitWriteForms) {
    const [command, args] = form;
    for (const run of [() => tools.checkCommand({ command, args }), () => tools.execute('workspace.shell.execute', { command, args })]) {
      try {
        await run();
        admitted.push(describeForm(form));
      } catch (error) {
        if (error.code !== 'WORKSPACE_COMMAND_REFUSED') admitted.push(`${describeForm(form)} (${error.code})`);
      }
    }
  }
  assert.deepEqual(admitted, [], 'every form is refused with WORKSPACE_COMMAND_REFUSED');
  assert.deepEqual(spawns, [], 'no refused form reaches the executor');
});

test('git-write-forms-leave-dot-git-byte-identical', async t => {
  const { root, outside, tools } = await fixture(t, { timeoutMs: 3000 });
  await gitFixture(root, outside);
  const changed = [];
  for (const form of gitWriteForms) {
    const [command, args] = form;
    const before = await digestTree(join(root, '.git'));
    let outcome = 'refused';
    try {
      await tools.execute('workspace.shell.execute', { command, args });
      outcome = 'admitted';
    } catch (error) {
      if (error.code !== 'WORKSPACE_COMMAND_REFUSED') outcome = error.code;
    }
    const after = await digestTree(join(root, '.git'));
    const touched = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => before[key] !== after[key]);
    if (outcome !== 'refused' || touched.length) changed.push({ form: describeForm(form), outcome, touched });
  }
  assert.deepEqual(changed, [], 'each form is refused and .git is unchanged');
});

// A hardlink shares the metadata inode, so its path never names .git. A node script could make one;
// git has no admitted option that writes to a named file, and file writes replace by rename, which
// breaks the link instead of writing through it.
test('hardlink-to-dot-git-metadata-is-never-written-through', async t => {
  const { root, outside, tools } = await fixture(t, { timeoutMs: 3000 });
  await gitFixture(root, outside);
  try {
    await link(join(root, '.git', 'config'), join(root, 'alias'));
  } catch (error) {
    if (!['EACCES', 'ENOSYS', 'ENOTSUP', 'EPERM', 'EXDEV'].includes(error.code)) throw error;
    t.skip(`Hard links unavailable: ${error.code}`);
    return;
  }
  const before = await digestTree(join(root, '.git'));
  for (const args of [['log', '-1', '--output=alias'], ['diff', '--output=alias'], ['log', '--outp=alias']]) {
    await assert.rejects(tools.checkCommand({ command: 'git', args }), { code: 'WORKSPACE_COMMAND_REFUSED' }, args.join(' '));
  }
  await tools.execute('workspace.file.update', { path: 'alias', oldText: '[core]', newText: '[core]\nfsmonitor = true' });
  assert.match(await readFile(join(root, 'alias'), 'utf8'), /fsmonitor/);
  assert.deepEqual(await digestTree(join(root, '.git')), before, '.git is unchanged');
});

test('dot-git-segment-refused-through-links-and-attached-values', async t => {
  const { root, outside, tools } = await fixture(t);
  await gitFixture(root, outside);
  try {
    await symlink(join(root, '.git'), join(root, 'gitlink'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (!['EACCES', 'ENOSYS', 'ENOTSUP', 'EPERM'].includes(error.code)) throw error;
    t.skip(`Directory links unavailable: ${error.code}`);
    return;
  }
  const forms = [
    ['git', ['add', 'gitlink/config']],
    ['git', ['log', '--', 'gitlink/config']],
    ['git', ['commit', '-am.git/config']],
    ['git', ['diff', '--', '.Git/config']],
    ['node', ['--redirect-warnings=gitlink/config', 'warn.mjs']],
    ['node', ['warn.mjs', 'gitlink/config']],
  ];
  for (const [command, args] of forms) {
    await assert.rejects(tools.checkCommand({ command, args }), refused, `${command} ${args.join(' ')}`);
  }
});

test('coding-loop-reports-git-write-refusal-without-asking', async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'bloom-gate-')));
  const root = join(directory, 'workspace');
  const outside = join(directory, 'other');
  await Promise.all([mkdir(root), mkdir(outside)]);
  await writeFile(join(root, 'probe.mjs'), probe);
  await gitFixture(root, outside);
  const before = await digestTree(join(root, '.git'));
  const forms = [
    { command: 'git', args: ['log', '-1', '--format=PROBE%n', '--output=.git/config'] },
    { command: 'git', args: ['diff', '--ext-diff'] },
    { command: 'node', args: ['--redirect-warnings=.git/config', 'warn.mjs'] },
  ];
  const provider = scriptedProvider([
    ...forms.map(form => action('workspace.shell.execute', form)),
    action('run.answer.create', { text: 'Stopped.' }),
  ]);
  const opened = openCodingSession({
    dataDirectory: join(outside, 'data'), workspace: root, provider, runtime: { searchPath: resolvedSearchPath() },
  });
  t.after(async () => {
    try { await opened.close(); }
    finally { await rm(directory, removeOptions); }
  });
  const asked = [];
  const { events, ending } = await opened.run('Look at the history.', request => { asked.push(request.toolId); return 'allow_once'; });
  assert.equal(ending.status, 'finished');
  assert.deepEqual(asked, [], 'a refused form asks no approval question');
  const rows = events.filter(event => event.type === 'tool.updated').map(event => event.data)
    .filter(row => row.toolId === 'workspace.shell.execute');
  assert.equal(rows.length, forms.length);
  for (const row of rows) {
    assert.equal(row.status, 'refused');
    assert.equal(row.reason, 'WORKSPACE_COMMAND_REFUSED');
  }
  // The refusal reason reaches the model as the observation for each refused call.
  const observations = provider.prompts.at(-1).match(/^refused: .+$/gm) ?? [];
  assert.equal(observations.length, forms.length, provider.prompts.at(-1));
  assert.deepEqual(await digestTree(join(root, '.git')), before);
});

test('git-write-refusal-reasons-name-the-rule', async t => {
  const { tools } = await fixture(t);
  const notAllowed = sub => `That option is not allowed for git ${sub}.`;
  const dotGit = 'Command arguments cannot name a path under .git.';
  const cases = [
    ['git', ['log', '--output=notes.txt'], notAllowed('log')],
    ['git', ['log', '--outp=notes.txt'], notAllowed('log')],
    ['git', ['diff', '--ext-d'], notAllowed('diff')],
    ['git', ['diff', '--textc'], notAllowed('diff')],
    ['git', ['diff', '-o', 'x'], notAllowed('diff')],
    ['git', ['status', '-ccore.pager=probe'], notAllowed('status')],
    ['git', ['commit', '-Sprobe', '-m', 'Signed'], notAllowed('commit')],
    ['git', ['commit', '-m', '--output=notes.txt'], notAllowed('commit')],
    ['git', ['log', '--format', '%s'], notAllowed('log')],
    ['git', ['add', '.git/config'], dotGit],
    ['git', ['diff', '--', '.GIT/config'], dotGit],
    ['git', ['commit', '-am.git/config'], dotGit],
    ['node', ['warn.mjs', './.git/config'], dotGit],
    ['npm', ['test', '--', 'sub/.git/config'], dotGit],
    ['node', ['--redirect-warnings=notes.txt', 'warn.mjs'], 'That node option writes files or reads options from a file.'],
    ['node', ['--env_file=probe.env', 'warn.mjs'], 'That node option writes files or reads options from a file.'],
  ];
  for (const [command, args, reason] of cases) {
    await assert.rejects(tools.checkCommand({ command, args }), error => {
      assert.equal(error.code, 'WORKSPACE_COMMAND_REFUSED');
      assert.equal(error.message, reason);
      return true;
    }, `${command} ${args.join(' ')}`);
  }
  // Names that only contain .git stay usable.
  for (const args of [['add', '.gitignore'], ['add', 'docs/notes.git.md'], ['log', '--grep=git']]) {
    await tools.checkCommand({ command: 'git', args });
  }
});
