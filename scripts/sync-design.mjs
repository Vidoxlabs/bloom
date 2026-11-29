import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { positionals: [input], values } = parseArgs({ allowPositionals: true, options: {
  'brand-dir': { type: 'string' }, check: { type: 'boolean' },
} });
if (!input) throw new Error('Pass the path to the CSS emitted by videsign.');
const brandDirectory = values['brand-dir'] ?? join(dirname(input), '..', 'brand');
const styles = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
const used = [...new Set([...styles.matchAll(/var\((--vi-[\w-]+)\)/g)].map(match => match[1]))].sort();
const source = readFileSync(input, 'utf8');
const declarations = new Map([...source.matchAll(/^\s*(--vi-[\w-]+):\s*([^;]+);/gm)].map(match => [match[1], match[2]]));
const brand = JSON.parse(readFileSync(join(brandDirectory, 'tokens.json'), 'utf8'));
for (const name of ['brand-field-dark', 'brand-field-light']) {
  if (typeof brand[name] === 'string') declarations.set('--vi-' + name, brand[name]);
}
const lines = used.map(key => {
  if (!declarations.has(key)) throw new Error('Unresolved design token ' + key);
  return '  ' + key + ': ' + declarations.get(key) + ';';
});
const css = '/* Bloom theme. Generated from the videsign properties used by this application. */\n:root {\n' + lines.join('\n') + '\n}\n';

// Preserve the masters' geometry and clear space. Monochrome ink comes from the
// theme, so the sprite carries geometry only and uses the current text color.
function symbol(id, file) {
  const svg = readFileSync(join(brandDirectory, file), 'utf8').trim();
  const match = svg.match(/^<svg [^>]*\bviewBox="([^"]+)"[^>]*>(.*)<\/svg>$/s);
  if (!match) throw new Error('Invalid brand master ' + file);
  const [, viewBox, paths] = match;
  const geometry = paths.replace(/ fill="#[0-9a-f]{6}"/gi, '')
    .replace(/\bd="([^"]+)"/g, (_, path) => 'd="' + path.replace(/([AaCcHhLlMmQqSsTtVvZz])(?=[-+\d.])/g, '$1 ') + '"');
  return `      <symbol id="${id}" viewBox="${viewBox}">${geometry}</symbol>`;
}
const sprite = [
  '  <!-- Generated brand artwork -->',
  '  <svg aria-hidden="true" class="brand-artwork" width="0" height="0">',
  '    <defs>',
  symbol('brand-mark', 'brand_mark_header_v008.svg'),
  symbol('brand-wordmark', 'brand_wordmark_dark_v002.svg'),
  '    </defs>',
  '  </svg>',
  '  <!-- End generated brand artwork -->',
].join('\n');
const index = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const block = /  <!-- Generated brand artwork -->[\s\S]*?  <!-- End generated brand artwork -->/;
if (!block.test(index)) throw new Error('Missing brand artwork markers.');
const html = index.replace(block, () => sprite);

for (const [name, contents] of [['tokens.css', css], ['index.html', html]]) {
  const target = fileURLToPath(new URL('../public/' + name, import.meta.url));
  if (values.check) {
    if (readFileSync(target, 'utf8') !== contents) throw new Error(name + ' differs from the supplied design definitions.');
  } else writeFileSync(target, contents);
}
console.log(used.length + ' videsign properties and 2 brand masters verified.');
