// Profile cosmetics, all free: avatar decorations (SVG drawn around the
// avatar), profile effects (animated layers over the profile card) and
// nameplates (backgrounds behind a name in lists).
import { h } from './util.js';

// Avatar sits in a 100x100 box; decorations draw in -14..114.
const D = {
  halo: { name: 'Halo', svg: `<ellipse cx="50" cy="-2" rx="30" ry="7" fill="none" stroke="#fde68a" stroke-width="4"/><ellipse cx="50" cy="-2" rx="30" ry="7" fill="none" stroke="#fff7cc" stroke-width="1.4" opacity=".9"/>`, anim: 'float' },
  orbit: { name: 'Orbit', svg: `<circle cx="50" cy="50" r="57" fill="none" stroke="rgba(255,255,255,.28)" stroke-width="1.5" stroke-dasharray="2 5"/><g class="spin"><circle cx="50" cy="-7" r="5" fill="#a5b4fc"/><circle cx="50" cy="107" r="3" fill="#f0abfc"/></g>` },
  leaves: { name: 'Leaves', svg: `<g fill="#4ade80" stroke="#166534" stroke-width="1.2"><path d="M-4 70c10-14 24-12 26-2-10 10-22 10-26 2z"/><path d="M6 92c4-16 18-20 24-10-6 12-18 16-24 10z"/><path d="M28 110c-2-16 10-24 18-16-2 14-12 20-18 16z"/></g><g fill="#86efac"><path d="M100 18c-12-8-24-2-22 8 10 4 20 0 22-8z"/><path d="M110 40c-14-4-22 6-18 14 10 0 18-6 18-14z"/></g>`, anim: 'sway' },
  ears: { name: 'Cat ears', svg: `<path d="M10 26 4 -10 38 8z" fill="#27272a" stroke="#3f3f46" stroke-width="2" stroke-linejoin="round"/><path d="M13 18 10 0 28 10z" fill="#f9a8d4"/><path d="M90 26 96 -10 62 8z" fill="#27272a" stroke="#3f3f46" stroke-width="2" stroke-linejoin="round"/><path d="M87 18 90 0 72 10z" fill="#f9a8d4"/>`, anim: 'twitch' },
  headphones: { name: 'Headphones', svg: `<path d="M-2 58C-2 14 22-6 50-6s52 20 52 64" fill="none" stroke="#18181b" stroke-width="8" stroke-linecap="round"/><path d="M-2 58C-2 14 22-6 50-6s52 20 52 64" fill="none" stroke="#52525b" stroke-width="3" stroke-linecap="round"/><rect x="-12" y="48" width="18" height="34" rx="8" fill="#ff5a36"/><rect x="94" y="48" width="18" height="34" rx="8" fill="#ff5a36"/>` },
  flame: { name: 'Flame', svg: `<defs><linearGradient id="fl" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#ef4444"/><stop offset=".6" stop-color="#f97316"/><stop offset="1" stop-color="#fde047"/></linearGradient></defs><g fill="url(#fl)" class="flick"><path d="M2 96c-10-14-4-30 6-38-2 12 8 14 8 24 0 8-6 14-14 14z"/><path d="M20 112c-12-8-12-24-4-32 0 10 10 10 12 18 2 8-2 14-8 14z"/><path d="M98 96c10-14 4-30-6-38 2 12-8 14-8 24 0 8 6 14 14 14z"/><path d="M80 112c12-8 12-24 4-32 0 10-10 10-12 18-2 8 2 14 8 14z"/><path d="M50 118c-10-4-12-18-4-26 0 8 8 8 10 14 2 6-1 12-6 12z"/></g>` },
  frost: { name: 'Frost', svg: `<g stroke="#bae6fd" stroke-width="2.2" stroke-linecap="round" fill="none"><path d="M6 6l16 16M14 2v14M2 14h14"/><path d="M94 94 78 78M86 98V84M98 86H84"/><path d="M104 30h-14M97 23v14M92 25l10 10M102 25 92 35"/></g><circle cx="50" cy="50" r="55" fill="none" stroke="#e0f2fe" stroke-width="1.2" opacity=".55" stroke-dasharray="1 7"/>`, anim: 'glint' },
  crown: { name: 'Crown', svg: `<g transform="rotate(18 82 8)"><path d="M62 18 64 -6 74 6 82 -10 90 6 100 -6 102 18z" fill="#fbbf24" stroke="#b45309" stroke-width="2" stroke-linejoin="round"/><circle cx="82" cy="10" r="3" fill="#ef4444"/><circle cx="70" cy="12" r="2" fill="#60a5fa"/><circle cx="94" cy="12" r="2" fill="#60a5fa"/></g>` },
  glitch: { name: 'Glitch', svg: `<g fill="none" stroke-width="3" class="jit"><path d="M50-6a56 56 0 0 1 48 28" stroke="#22d3ee"/><path d="M106 50a56 56 0 0 1-20 42" stroke="#f472b6"/><path d="M50 106a56 56 0 0 1-44-24" stroke="#22d3ee"/><path d="M-6 50A56 56 0 0 1 14 8" stroke="#f472b6"/></g><rect x="88" y="10" width="14" height="4" fill="#22d3ee"/><rect x="-6" y="84" width="10" height="3" fill="#f472b6"/>` },
  bubbles: { name: 'Bubbles', svg: `<g fill="rgba(186,230,253,.18)" stroke="#bae6fd" stroke-width="1.4" class="rise"><circle cx="-2" cy="80" r="6"/><circle cx="6" cy="60" r="3.5"/><circle cx="104" cy="70" r="7"/><circle cx="98" cy="46" r="4"/><circle cx="108" cy="28" r="2.5"/></g>` },
};
export const DECOS = Object.keys(D);
export const decoName = (k) => (D[k] ? D[k].name : 'None');
export function decoration(k, size) {
  const d = D[k];
  if (!d) return null;
  const el = h('span.deco' + (d.anim ? '.a-' + d.anim : ''), { 'aria-hidden': 'true' });
  el.innerHTML = `<svg viewBox="-14 -14 128 128">${d.svg}</svg>`;
  return el;
}

// Profile effects: a layer of particles over the card.
const E = {
  snow: { name: 'Snowfall', n: 26 }, stars: { name: 'Starlight', n: 22 }, confetti: { name: 'Confetti', n: 22 }, rain: { name: 'Rain', n: 30 },
  fireflies: { name: 'Fireflies', n: 14 }, aurora: { name: 'Aurora', n: 3 }, petals: { name: 'Petals', n: 14 }, scan: { name: 'Scanline', n: 1 },
};
export const EFFECTS = Object.keys(E);
export const effectName = (k) => (E[k] ? E[k].name : 'None');
const CONF = ['#ff5a36', '#fbbf24', '#4ade80', '#60a5fa', '#f472b6', '#c084fc'];
export function effectLayer(k, seed = 1) {
  const e = E[k];
  if (!e) return null;
  let x = seed * 9301 + 49297;
  const rnd = () => ((x = (x * 9301 + 49297) % 233280) / 233280);
  const layer = h('div.pfx.pfx-' + k, { 'aria-hidden': 'true' });
  for (let i = 0; i < e.n; i++) {
    const p = h('i');
    const s = p.style;
    s.setProperty('--x', (rnd() * 100).toFixed(1) + '%');
    s.setProperty('--y', (rnd() * 100).toFixed(1) + '%');
    s.setProperty('--d', (rnd() * -12).toFixed(2) + 's');
    s.setProperty('--t', (0.7 + rnd() * 0.8).toFixed(2));
    s.setProperty('--s', (0.5 + rnd()).toFixed(2));
    if (k === 'confetti') s.setProperty('--c', CONF[i % CONF.length]);
    if (k === 'aurora') s.setProperty('--c', ['#34d399', '#818cf8', '#22d3ee'][i]);
    layer.append(p);
  }
  return layer;
}

// Nameplates: a strip behind the name in member and DM lists.
const P = { dusk: 'Dusk', tide: 'Tide', moss: 'Moss', ember: 'Ember', grid: 'Grid', static: 'Static', paper: 'Paper', chrome: 'Chrome' };
export const PLATES = Object.keys(P);
export const plateName = (k) => P[k] || 'None';
export const plateClass = (u) => (u && u.plate && P[u.plate] ? '.plate.plate-' + u.plate : '');
export const FONTS = [['default', 'Default'], ['serif', 'Serif'], ['mono', 'Mono'], ['round', 'Rounded'], ['wide', 'Wide'], ['hand', 'Handwritten']];
