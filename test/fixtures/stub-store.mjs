// A stubbed store command on PATH, in the shape of the team precedent: the real command
// name is resolved, the stub answers it, and no real store is ever called. The stub
// records its arguments and answers presence and read calls; it never prompts. Shared by
// the setup and credential-store suites.
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FAKE = 'stub-key-value-never-a-real-one';

/**
 * @param {import('node:test').TestContext} t the test context, for the cleanup
 * @param {{ present?: boolean }} [options]
 */
export function stubStore(t, { present = true } = {}) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'bloom-store-stub-')));
  const log = join(directory, 'calls.log');
  const value = join(directory, 'value');
  const script = [
    '#!/bin/sh',
    `echo "$@" >> ${JSON.stringify(log)}`,
    `case "$*" in *-w*|*lookup*) if [ -f ${JSON.stringify(value)} ]; then while IFS= read -r line; do echo "$line"; done < ${JSON.stringify(value)}; fi;; esac`,
    'case "$*" in *absent*) exit 1;; esac',
    `exit ${present ? 0 : 1}`
  ].join('\n');
  // One stub under each store command name, so the tests run on every POSIX platform.
  writeFileSync(join(directory, 'security'), script, { mode: 0o755 });
  writeFileSync(join(directory, 'secret-tool'), script, { mode: 0o755 });
  writeFileSync(value, FAKE + '\n', { mode: 0o600 });
  const previous = process.env.PATH;
  process.env.PATH = `${directory}${previous ? ':' + previous : ''}`;
  t.after(() => {
    process.env.PATH = previous;
    rmSync(directory, { recursive: true, force: true });
  });
  return { log, directory };
}

export const STUB_KEY_VALUE = FAKE;
