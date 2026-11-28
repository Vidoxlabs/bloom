// The OS credential store adapter. The key's value never passes through bloom on its way
// in: the store's own command prompts the person, with the terminal inherited. On the way
// out, the value is read at call time, only in the provider adapter, and never logged,
// printed, exported, or persisted. The presence check reads only the item's existence,
// never its value. A platform with no adapter is typed none; setup and the doctor then
// name the environment alternative plainly.
import { spawnSync } from 'node:child_process';
import { platform as osPlatform } from 'node:os';
import { fileURLToPath } from 'node:url';

import { BloomError } from '../errors.mjs';

// The helper the Windows adapter runs: it prompts through the window's own hidden input
// and writes through the Windows credential API, so the value never rides a command line.
const WINDOWS_HELPER = fileURLToPath(new URL('./windows-store.ps1', import.meta.url));

// The one closed target shape the Windows adapter writes or reads: the reference's
// service, a slash, and the provider account. Anything else is refused before a child
// process is ever started.
const WINDOWS_TARGET = /^([a-z][a-z0-9_-]{0,39})\/([a-z][a-z0-9_-]{0,39})$/;

function windowsTarget(service, account) {
  const match = WINDOWS_TARGET.exec(`${service}/${account}`);
  if (!match) {
    throw new BloomError('STORE_TARGET_INVALID',
      'The credential store target must be the service and the provider account, lowercase, digits, dashes or underscores.');
  }
  return { target: `${service}/${account}`, account: match[2] };
}

function windowsSpec(mode, target, account) {
  return {
    command: 'powershell',
    args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', WINDOWS_HELPER, mode, target, account]
  };
}

/** The commands one platform's store speaks. `read` exists for the provider adapter only.
 * `runner` executes a spec and is injectable, so the tests stub the child process. */
export function storeTool(platform = osPlatform(), runner = spawnSync) {
  if (platform === 'darwin') {
    return {
      platform: 'darwin',
      runner,
      add: (service, account) => ({ command: 'security', args: ['add-generic-password', '-s', service, '-a', account, '-w'] }),
      presence: (service, account) => ({ command: 'security', args: ['find-generic-password', '-s', service, '-a', account] }),
      read: (service, account) => ({ command: 'security', args: ['find-generic-password', '-s', service, '-a', account, '-w'] })
    };
  }
  if (platform === 'linux') {
    return {
      platform: 'linux',
      runner,
      add: (service, account) => ({ command: 'secret-tool', args: ['store', '--label=bloom model key', 'service', service, 'account', account] }),
      presence: (service, account) => ({ command: 'secret-tool', args: ['lookup', 'service', service, 'account', account] }),
      read: (service, account) => ({ command: 'secret-tool', args: ['lookup', 'service', service, 'account', account] })
    };
  }
  if (platform === 'win32') {
    return {
      platform: 'win32',
      runner,
      add: (service, account) => {
        const { target, account: user } = windowsTarget(service, account);
        return windowsSpec('write', target, user);
      },
      presence: (service, account) => {
        const { target, account: user } = windowsTarget(service, account);
        return windowsSpec('presence', target, user);
      },
      read: (service, account) => {
        const { target, account: user } = windowsTarget(service, account);
        return windowsSpec('read', target, user);
      }
    };
  }
  return { platform: 'none', runner };
}

const run = (tool, spec, options) => tool.runner(spec.command, spec.args, options);

/**
 * Run the store's own prompt so the person types the key into the operating system's
 * prompt, not into bloom. The terminal is inherited; the value never passes through here.
 * @param {{ tool: any, service: string, account: string, stdio?: string }} input
 */
export function storeKeyInteractively({ tool, service, account, stdio = 'inherit' }) {
  if (!tool || tool.platform === 'none') {
    return { ok: false, reason: 'This platform has no credential store adapter yet; use the environment variable named in the config file.' };
  }
  const result = run(tool, tool.add(service, account), { stdio, env: process.env });
  return { ok: result.status === 0, reason: result.status === 0 ? undefined : 'The store refused the key; nothing was saved.' };
}

/**
 * Does the item exist? Reads only the exit code. The value is never captured here: the
 * presence command's output is discarded, and on the platforms whose presence command
 * would print the value, the output stream is closed before it is read.
 * @param {{ tool: any, service: string, account: string }} input
 */
export function keyPresent({ tool, service, account }) {
  if (!tool || tool.platform === 'none') return { present: false, detail: 'no store adapter on this platform' };
  const result = run(tool, tool.presence(service, account), { stdio: 'ignore', env: process.env });
  return { present: result.status === 0, detail: result.status === 0 ? 'present' : 'absent' };
}

/**
 * Read the key at call time, for the provider adapter only. Never called by setup, the
 * doctor, or a test against a real store.
 * @param {{ tool: any, service: string, account: string }} input
 * @returns {string | undefined}
 */
export function readKeyValue({ tool, service, account }) {
  if (!tool || tool.platform === 'none') return undefined;
  const result = run(tool, tool.read(service, account), { encoding: 'utf8', env: process.env });
  if (result.status !== 0) return undefined;
  const value = (result.stdout ?? '').trim();
  return value ? value : undefined;
}

/** The default service and account names setup offers for one provider. */
export function keyReference(providerName) {
  return { store: 'os', service: 'bloom', account: providerName };
}

/** A config reference is a closed shape: store, service, account, and nothing else. */
export function checkKeyReference(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value).sort();
  if (keys.join(',') !== 'account,service,store') return false;
  return value.store === 'os' && typeof value.service === 'string' && value.service.length > 0 &&
    typeof value.account === 'string' && value.account.length > 0;
}

/**
 * The lazy credential the provider adapter reads at call time. An environment name wins
 * first, so CI and headless runs never touch the store.
 * @param {{ envName?: string, env?: Record<string, string | undefined>, reference?: any, tool?: any }} input
 */
export function lazyCredential({ envName, env = process.env, reference, tool }) {
  if (envName && env[envName]) return env[envName];
  if (reference && checkKeyReference(reference)) {
    const resolvedTool = tool ?? storeTool();
    if (resolvedTool.platform === 'none') return undefined;
    return readKeyValue({ tool: resolvedTool, service: reference.service, account: reference.account });
  }
  return undefined;
}

/** One line for error paths: what the store can and cannot do here. A platform whose
 * storeTool has no adapter is told so, and named the environment alternative. */
export function storeExplain(platform = osPlatform()) {
  if (storeTool(platform).platform === 'none') {
    return 'This platform has no credential store adapter, so the key comes from an environment variable named in the config file.';
  }
  return 'The key lives in this computer\'s credential store; bloom reads it only when a call is made.';
}

export { BloomError };
