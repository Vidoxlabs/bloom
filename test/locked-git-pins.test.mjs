import assert from 'node:assert/strict';
import test from 'node:test';
import { checkLockedGitPins } from '../scripts/check-locked-git-pins.mjs';

const name = '@vidoxlabs/seed';
const pin = 'a'.repeat(40);
const manifest = { dependencies: { [name]: `github:Vidoxlabs/seed#${pin}`, semver: '^7.0.0' } };

function lockWithSeedAt(revision, version = '0.12.0') {
  return {
    packages: {
      [`node_modules/${name}`]: {
        version,
        resolved: `git+file:seed#${revision}`,
      },
    },
  };
}

test('accepts matching GitHub dependency pins and skips registry dependencies', () => {
  assert.deepEqual(checkLockedGitPins(manifest, lockWithSeedAt(pin)), []);
});

test('rejects a stale lock revision even when the dependency version is unchanged', () => {
  assert.match(checkLockedGitPins(manifest, lockWithSeedAt('b'.repeat(40)))[0], /@vidoxlabs\/seed/);
});

test('rejects a GitHub dependency missing its lock entry', () => {
  assert.match(checkLockedGitPins(manifest, { packages: {} })[0], /@vidoxlabs\/seed/);
});

test('rejects the seed pin and lock revision recorded in bloom fddf4d1', () => {
  const expected = 'ecabdb9c6aa8e0692e37aba5ae05de83e11f89af';
  const stale = '0d158cd7e1fb5098162c98d303ddde8172001062';
  const historicalManifest = { dependencies: { [name]: `github:Vidoxlabs/seed#${expected}` } };
  assert.deepEqual(checkLockedGitPins(historicalManifest, lockWithSeedAt(stale, '0.10.0')), [
    `${name}: lockfile resolves ${stale}, expected ${expected}`,
  ]);
});
