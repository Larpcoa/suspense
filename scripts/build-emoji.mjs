// Builds public/emoji.json: [[group, unicode, shortcodes[], keywords]] trimmed for the picker.
import { readFileSync, writeFileSync } from 'node:fs';
const data = JSON.parse(readFileSync('node_modules/emojibase-data/en/compact.json', 'utf8'));
const sc = JSON.parse(readFileSync('node_modules/emojibase-data/en/shortcodes/github.json', 'utf8'));
const out = [];
for (const e of data) {
  if (e.group === undefined || e.group === 2) continue; // skip components
  let codes = sc[e.hexcode] || [];
  if (!Array.isArray(codes)) codes = [codes];
  if (!codes.length) codes = [e.label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')];
  const kw = [...new Set([...(e.tags || []), ...e.label.toLowerCase().split(/\W+/)])].filter(Boolean).join(' ');
  out.push([e.group, e.unicode, codes, kw, e.skins ? 1 : 0, e.order]);
}
out.sort((a, b) => a[5] - b[5]);
writeFileSync('public/emoji.json', JSON.stringify(out.map(o => o.slice(0, 5))));
console.log(out.length, 'emoji');
