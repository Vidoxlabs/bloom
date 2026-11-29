import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const revisionAtEnd = /#([0-9a-f]{40})$/i;

export function checkLockedGitPins(manifest, lockfile) {
  const dependencies = {
    ...manifest.devDependencies,
    ...manifest.dependencies,
    ...manifest.optionalDependencies,
  };
  const problems = [];
  for (const [name, specifier] of Object.entries(dependencies)) {
    if (!specifier.startsWith('github:')) continue;
    const expected = revisionAtEnd.exec(specifier)?.[1];
    if (!expected) {
      problems.push(`${name}: pin the GitHub dependency to a full commit SHA`);
      continue;
    }
    const resolved = lockfile.packages?.[`node_modules/${name}`]?.resolved;
    const actual = revisionAtEnd.exec(resolved)?.[1];
    if (expected.toLowerCase() !== actual?.toLowerCase()) {
      problems.push(`${name}: lockfile resolves ${actual ?? 'no commit'}, expected ${expected}`);
    }
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const lockfile = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  const problems = checkLockedGitPins(manifest, lockfile);
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exitCode = 1;
  }
}
