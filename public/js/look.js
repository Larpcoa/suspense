// Appearance + accessibility: themes, accent color, custom CSS, custom app
// icons, message density, text size, zoom, motion, saturation, role colors,
// text-to-speech, rebindable shortcuts, streamer mode, date/time region.
import { h, icon, clear, toast } from './util.js';
import { api } from './api.js';
import { S, on, pref } from './state.js';

const LS = (k, d) => { const v = localStorage.getItem('suspense.' + k); return v === null ? d : v; };
const SET = (k, v) => { if (v === null || v === undefined) localStorage.removeItem('suspense.' + k); else localStorage.setItem('suspense.' + k, v); };
const root = document.documentElement;

// ---------- themes ----------
export const THEMES = [
  ['dark', 'Dark', '#161618', '#111113'], ['amoled', 'Black', '#000000', '#000000'], ['light', 'Light', '#ffffff', '#f4f4f5'],
  ['midnight', 'Midnight', '#121726', '#0d111c'], ['forest', 'Forest', '#121a16', '#0d1310'], ['plum', 'Plum', '#1b1320', '#140e18'],
  ['mocha', 'Mocha', '#1c1714', '#15110f'], ['paper', 'Paper', '#fbf7ef', '#f3ede2'],
];
const LIGHT = new Set(['light', 'paper']);
export const ACCENTS = ['#ff5a36', '#f59e0b', '#22c55e', '#14b8a6', '#3b82f6', '#6366f1', '#a855f7', '#ec4899', '#ef4444'];
export const palette = () => LS('palette', null) || LS('theme', 'dark');
const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16 & 255}, ${n >> 8 & 255}, ${n & 255}, ${a})`; };

export function setTheme(t) {
  root.classList.add('theme-anim');
  root.dataset.theme = LIGHT.has(t) ? 'light' : 'dark';
  root.dataset.palette = t;
  SET('theme', root.dataset.theme);
  SET('palette', t);
  const th = THEMES.find(x => x[0] === t);
  const meta = document.querySelector('meta[name=theme-color]');
  if (meta && th) meta.content = th[3];
  setTimeout(() => root.classList.remove('theme-anim'), 400);
  applyIcon();
}
function applyAccent() {
  const a = LS('accent', null);
  if (!a) { for (const v of ['--accent', '--accent-soft', '--mention-bg']) root.style.removeProperty(v); return; }
  root.style.setProperty('--accent', a);
  root.style.setProperty('--accent-soft', rgba(a, 0.14));
  root.style.setProperty('--mention-bg', rgba(a, 0.07));
}
function applyCss() {
  let el = document.getElementById('user-css');
  const css = LS('css', '');
  if (!css) { if (el) el.remove(); return; }
  if (!el) { el = document.createElement('style'); el.id = 'user-css'; document.head.append(el); }
  el.textContent = css;
}

// Everything that's stored locally gets applied here (also re-run on change).
export function applyLook() {
  const t = palette();
  root.dataset.theme = LIGHT.has(t) ? 'light' : 'dark';
  root.dataset.palette = t;
  applyAccent();
  root.classList.toggle('compact', LS('density', 'cozy') === 'compact');
  root.style.setProperty('--chat-size', LS('fontSize', '15') + 'px');
  const z = +LS('zoom', '100');
  root.style.zoom = z === 100 ? '' : z / 100;
  const m = LS('motion', 'system');
  root.classList.toggle('reduce-motion', m === 'reduce' || (m === 'system' && matchMedia('(prefers-reduced-motion: reduce)').matches));
  document.body.style.filter = +LS('saturation', '100') < 100 ? `saturate(${LS('saturation', '100')}%)` : '';
  root.classList.toggle('no-role-colors', LS('roleColors', 'on') === 'off');
  root.classList.toggle('underline-links', LS('underline', 'off') === 'on');
  root.classList.toggle('streamer', streamerOn());
  applyCss();
  applyIcon();
}

// ---------- app icon ----------
export const ICON_PRESETS = {
  default: { bg: ['#111113', '#111113'], fg: '#ededee', dot: '#ff5a36', glyph: 'dots' },
  light: { bg: ['#f4f4f5', '#e4e4e7'], fg: '#111113', dot: '#ff5a36', glyph: 'dots' },
  ember: { bg: ['#ff7a45', '#e0331a'], fg: '#ffffff', dot: '#1c1009', glyph: 'dots' },
  ocean: { bg: ['#0ea5e9', '#1e3a8a'], fg: '#e0f2fe', dot: '#fde047', glyph: 'dots' },
  forest: { bg: ['#14532d', '#052e16'], fg: '#bbf7d0', dot: '#facc15', glyph: 'dots' },
  neon: { bg: ['#0b0b0c', '#0b0b0c'], fg: '#22d3ee', dot: '#f472b6', glyph: 'dots' },
  grape: { bg: ['#a855f7', '#6d28d9'], fg: '#faf5ff', dot: '#fde68a', glyph: 's' },
  mono: { bg: ['#ffffff', '#ffffff'], fg: '#111113', dot: '#111113', glyph: 's' },
};
export function iconSpec() { try { return JSON.parse(LS('icon', 'null')) || ICON_PRESETS.default; } catch { return ICON_PRESETS.default; } }
export function drawIcon(spec, size = 256) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const r = size * (spec.round === 'circle' ? 0.5 : spec.round === 'square' ? 0.08 : 0.22);
  const grad = g.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, spec.bg[0]); grad.addColorStop(1, spec.bg[1]);
  g.fillStyle = grad;
  g.beginPath(); g.roundRect(0, 0, size, size, r); g.fill();
  const u = size / 64;
  if (spec.glyph === 'dots') {
    for (const [x, col] of [[18, spec.fg], [32, spec.fg], [46, spec.dot]]) { g.fillStyle = col; g.beginPath(); g.arc(x * u, 32 * u, 5.6 * u, 0, Math.PI * 2); g.fill(); }
  } else if (spec.glyph === 'image' && spec.img) {
    // drawn by the caller once the image loads
  } else {
    const text = spec.glyph === 's' ? 'S' : spec.glyph;
    g.fillStyle = spec.fg;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `${/\p{Extended_Pictographic}/u.test(text) ? 34 * u : 36 * u}px ui-rounded, system-ui, sans-serif`;
    if (text === 'S') g.font = `800 ${40 * u}px ui-rounded, system-ui, sans-serif`;
    g.fillText(text, 32 * u, 34.5 * u);
    if (text === 'S') { g.fillStyle = spec.dot; g.beginPath(); g.arc(49 * u, 47 * u, 4.5 * u, 0, Math.PI * 2); g.fill(); }
  }
  return c;
}
let iconUrl = null;
export function applyIcon() {
  const spec = iconSpec();
  const isDefault = JSON.stringify(spec) === JSON.stringify(ICON_PRESETS.default);
  const set = (href) => {
    for (const rel of ['icon', 'apple-touch-icon']) {
      let l = document.querySelector(`link[rel="${rel}"]`);
      if (!l) { l = document.createElement('link'); l.rel = rel; document.head.append(l); }
      if (rel === 'icon') l.type = href.endsWith('.svg') ? 'image/svg+xml' : 'image/png';
      l.href = rel === 'apple-touch-icon' && href.endsWith('.svg') ? '/icon-192.png' : href;
    }
  };
  if (isDefault) { set('/icon.svg'); return; }
  if (spec.glyph === 'image' && spec.img) {
    const img = new Image();
    img.onload = () => { const c = drawIcon({ ...spec, glyph: '' }, 256); const g = c.getContext('2d'); g.save(); g.beginPath(); g.roundRect(0, 0, 256, 256, spec.round === 'circle' ? 128 : spec.round === 'square' ? 20 : 56); g.clip(); g.drawImage(img, 0, 0, 256, 256); g.restore(); set(c.toDataURL('image/png')); };
    img.src = spec.img;
    return;
  }
  iconUrl = drawIcon(spec, 256).toDataURL('image/png');
  set(iconUrl);
}
function setIcon(spec) {
  SET('icon', JSON.stringify(spec));
  applyIcon();
  api('PUT', '/prefs', { k: 'icon', v: spec.glyph === 'image' ? null : spec }).catch(() => {});
}
on('ready', () => {
  // the icon follows you across devices (uploaded images stay on this device)
  const p = pref('icon');
  if (p && typeof p === 'object' && !localStorage.getItem('suspense.icon')) { SET('icon', JSON.stringify(p)); applyIcon(); }
});

function iconBuilder() {
  let spec = { round: 'rounded', ...iconSpec() };
  const wrap = h('div.icon-builder');
  const big = h('div.ib-preview');
  const presets = h('div.ib-presets');
  const custom = h('div.ib-custom');
  const draw = () => {
    clear(big);
    const c = drawIcon(spec, 160);
    if (spec.glyph === 'image' && spec.img) { const g = c.getContext('2d'); const img = new Image(); img.onload = () => { g.save(); g.beginPath(); g.roundRect(0, 0, 160, 160, spec.round === 'circle' ? 80 : spec.round === 'square' ? 12 : 35); g.clip(); g.drawImage(img, 0, 0, 160, 160); g.restore(); }; img.src = spec.img; }
    big.append(c, h('div.ib-dock', null, ...['#3b82f6', '#22c55e', '#f59e0b'].map(col => h('i', { style: { background: col } })), drawIcon(spec, 44)));
    clear(presets);
    for (const [k, p] of Object.entries(ICON_PRESETS)) {
      const on = spec.glyph === p.glyph && spec.fg === p.fg && spec.dot === p.dot && spec.bg[0] === p.bg[0] && spec.bg[1] === p.bg[1];
      presets.append(h('button.ib-p' + (on ? '.on' : ''), { title: k, onclick: () => { spec = { ...p, round: spec.round }; setIcon(spec); draw(); } }, drawIcon({ ...p, round: spec.round }, 52)));
    }
  };
  const color = (val, set) => h('input.color-in', { type: 'color', value: val, oninput: (e) => { set(e.target.value); setIcon(spec); draw(); } });
  const glyphs = [['dots', 'Dots'], ['s', 'Letter'], ['emoji', 'Emoji'], ['image', 'Image']];
  const emo = h('input.input.ib-emoji', { maxLength: 4, placeholder: '🦈', value: !['dots', 's', 'image'].includes(spec.glyph) ? spec.glyph : '' });
  emo.oninput = () => { if (emo.value.trim()) { spec = { ...spec, glyph: emo.value.trim() }; setIcon(spec); draw(); } };
  const glyphSeg = h('div.seg', { style: { '--n': 4, '--i': Math.max(0, glyphs.findIndex(g => g[0] === (['dots', 's', 'image'].includes(spec.glyph) ? spec.glyph : 'emoji'))) } });
  glyphs.forEach(([k, l], i) => glyphSeg.append(h('button' + (glyphSeg.style.getPropertyValue('--i') == i ? '.on' : ''), { onclick: async () => {
    glyphSeg.style.setProperty('--i', i);
    glyphSeg.querySelectorAll('button').forEach((b, j) => b.classList.toggle('on', i === j));
    if (k === 'emoji') { spec = { ...spec, glyph: emo.value.trim() || '🦈' }; emo.focus(); }
    else if (k === 'image') {
      const inp = h('input', { type: 'file', accept: 'image/*' });
      inp.onchange = () => { const f = inp.files[0]; if (!f) return; const rd = new FileReader(); rd.onload = () => { const im = new Image(); im.onload = () => { const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d'); const s = Math.max(256 / im.width, 256 / im.height); g.drawImage(im, (256 - im.width * s) / 2, (256 - im.height * s) / 2, im.width * s, im.height * s); spec = { ...spec, glyph: 'image', img: c.toDataURL('image/jpeg', 0.85) }; setIcon(spec); draw(); }; im.src = rd.result; }; rd.readAsDataURL(f); };
      inp.click();
      return;
    } else spec = { ...spec, glyph: k };
    setIcon(spec); draw();
  } }, l)));
  const shapes = [['rounded', 'Rounded'], ['circle', 'Circle'], ['square', 'Square']];
  const shapeSeg = h('div.seg', { style: { '--n': 3, '--i': shapes.findIndex(s => s[0] === (spec.round || 'rounded')) } });
  shapes.forEach(([k, l], i) => shapeSeg.append(h('button' + ((spec.round || 'rounded') === k ? '.on' : ''), { onclick: () => {
    shapeSeg.style.setProperty('--i', i); shapeSeg.querySelectorAll('button').forEach((b, j) => b.classList.toggle('on', i === j));
    spec = { ...spec, round: k }; setIcon(spec); draw();
  } }, l)));
  custom.append(
    h('div.row-set', null, h('span', null, 'Background'), h('div.pe-row', null, color(spec.bg[0], (v) => { spec = { ...spec, bg: [v, spec.bg[1]] }; }), color(spec.bg[1], (v) => { spec = { ...spec, bg: [spec.bg[0], v] }; }))),
    h('div.row-set', null, h('span', null, 'Mark'), h('div.pe-row', null, color(spec.fg, (v) => { spec = { ...spec, fg: v }; }), color(spec.dot, (v) => { spec = { ...spec, dot: v }; }))),
    h('div.row-set', null, h('span', null, 'Symbol'), h('div.pe-row', null, glyphSeg, emo)),
    h('div.row-set', null, h('span', null, 'Shape'), shapeSeg),
    h('div.row-set', null, h('span', null, 'Download'), h('button.btn.small', { onclick: () => { const a = document.createElement('a'); a.href = drawIcon(spec, 1024).toDataURL('image/png'); a.download = 'suspense-icon.png'; a.click(); } }, 'PNG')));
  draw();
  wrap.append(h('div.ib-top', null, big, presets), custom);
  return wrap;
}

// ---------- panes ----------
const seg = (opts, cur, onpick) => {
  const i0 = Math.max(0, opts.findIndex(o => o[0] === cur));
  const el = h('div.seg', { style: { '--n': opts.length, '--i': i0 } });
  opts.forEach(([v, l], i) => el.append(h('button' + (i === i0 ? '.on' : ''), { onclick: () => { el.style.setProperty('--i', i); el.querySelectorAll('button').forEach((b, j) => b.classList.toggle('on', i === j)); onpick(v); } }, l)));
  return el;
};
const sw = (on, set) => {
  const b = h('button.switch' + (on ? '.on' : ''), { role: 'switch', onclick: () => { const v = !b.classList.contains('on'); b.classList.toggle('on', v); set(v); } });
  return b;
};
const slider = (min, max, step, val, fmt, onset) => {
  const r = h('input', { type: 'range', min, max, step, value: val });
  const l = h('span.dim.rv', null, fmt(val));
  r.oninput = () => { l.textContent = fmt(r.value); onset(r.value); };
  return h('div.range-row', null, r, l);
};
const row = (label, ctl) => h('div.row-set', null, h('span', null, label), ctl);

export function lookPane() {
  const wrap = h('div', null, h('h2', null, 'Appearance'));
  const grid = h('div.theme-grid');
  const cur = () => palette();
  const drawThemes = () => {
    clear(grid);
    for (const [k, l, bg, side] of THEMES) grid.append(h('button.theme-card' + (cur() === k ? '.on' : ''), { onclick: () => { setTheme(k); drawThemes(); } },
      h('span.tc-prev', { style: { background: bg } }, h('i', { style: { background: side } }), h('b', { style: { background: LIGHT.has(k) ? '#d4d4d8' : '#3f3f46' } }), h('b.short', { style: { background: LIGHT.has(k) ? '#e4e4e7' : '#2c2c31' } })), h('span', null, l)));
  };
  drawThemes();
  const acc = h('div.swatches');
  const drawAcc = () => {
    clear(acc);
    const a = LS('accent', null);
    acc.append(h('button.acc-reset' + (!a ? '.on' : ''), { title: 'Default', style: { background: '#ff5a36' }, onclick: () => { SET('accent', null); applyAccent(); drawAcc(); } }));
    for (const c of ACCENTS.slice(1)) acc.append(h('button' + (a === c ? '.on' : ''), { style: { background: c }, onclick: () => { SET('accent', c); applyAccent(); drawAcc(); } }));
    acc.append(h('input.color-in', { type: 'color', value: a || '#ff5a36', oninput: (e) => { SET('accent', e.target.value); applyAccent(); } }));
  };
  drawAcc();
  const css = h('textarea.input.css-box', { rows: 6, spellcheck: false, placeholder: '.msg .author { letter-spacing: .02em; }' }, LS('css', ''));
  let cssT = null;
  css.oninput = () => { clearTimeout(cssT); cssT = setTimeout(() => { SET('css', css.value || null); applyCss(); }, 250); };
  wrap.append(
    h('h3', null, 'Theme'), grid,
    h('h3', null, 'Accent'), acc,
    h('h3', null, 'Messages'),
    row('Display', seg([['cozy', 'Cozy'], ['compact', 'Compact']], LS('density', 'cozy'), (v) => { SET('density', v); applyLook(); })),
    row('Text size', slider(12, 20, 1, LS('fontSize', '15'), (v) => v + 'px', (v) => { SET('fontSize', v); applyLook(); })),
    row('Zoom', slider(80, 150, 10, LS('zoom', '100'), (v) => v + '%', (v) => { SET('zoom', v); applyLook(); })),
    h('h3', null, 'App icon'), iconBuilder(),
    h('h3', null, 'Custom CSS'), css,
    h('div.css-acts', null, h('button.btn.small', { onclick: () => { css.value = ''; SET('css', null); applyCss(); } }, 'Clear')));
  return wrap;
}

export function a11yPane() {
  const wrap = h('div', null, h('h2', null, 'Accessibility'));
  const voices = h('select.input.sel');
  const fillVoices = () => {
    clear(voices);
    voices.append(h('option', { value: '' }, 'System default'));
    for (const v of (window.speechSynthesis ? speechSynthesis.getVoices() : [])) voices.append(h('option', { value: v.voiceURI, selected: LS('ttsVoice', '') === v.voiceURI }, `${v.name} (${v.lang})`));
  };
  fillVoices();
  if (window.speechSynthesis) speechSynthesis.onvoiceschanged = fillVoices;
  voices.onchange = () => SET('ttsVoice', voices.value || null);
  wrap.append(
    row('Reduce motion', seg([['system', 'System'], ['reduce', 'On'], ['full', 'Off']], LS('motion', 'system'), (v) => { SET('motion', v); applyLook(); })),
    row('Saturation', slider(0, 100, 5, LS('saturation', '100'), (v) => v + '%', (v) => { SET('saturation', v); applyLook(); })),
    row('Role colors in names', sw(LS('roleColors', 'on') !== 'off', (v) => { SET('roleColors', v ? 'on' : 'off'); applyLook(); })),
    row('Underline links', sw(LS('underline', 'off') === 'on', (v) => { SET('underline', v ? 'on' : 'off'); applyLook(); })),
    h('h3', null, 'Text to speech'),
    row('Play /tts messages', sw(LS('tts', 'on') !== 'off', (v) => SET('tts', v ? 'on' : 'off'))),
    row('Read every message in the open channel', sw(LS('ttsAll', 'off') === 'on', (v) => SET('ttsAll', v ? 'on' : 'off'))),
    row('Voice', voices),
    row('Speed', slider(0.5, 2, 0.1, LS('ttsRate', '1'), (v) => (+v).toFixed(1) + 'x', (v) => SET('ttsRate', v))),
    h('div.css-acts', null, h('button.btn.small', { onclick: () => speak('Suspense', 'This is what text to speech sounds like.', true) }, icon('sound', 'sm'), 'Test')));
  return wrap;
}

// ---------- text to speech ----------
let lastSpoken = '';
export function speak(who, text, force) {
  if (!window.speechSynthesis || !text) return;
  if (!force && streamerOn()) return;
  const say = `${who} said ${text}`.slice(0, 400);
  if (say === lastSpoken && !force) return;
  lastSpoken = say;
  const u = new SpeechSynthesisUtterance(say);
  u.rate = +LS('ttsRate', '1');
  const v = LS('ttsVoice', '');
  if (v) { const vo = speechSynthesis.getVoices().find(x => x.voiceURI === v); if (vo) u.voice = vo; }
  speechSynthesis.speak(u);
}
export const ttsOn = () => LS('tts', 'on') !== 'off';
export const ttsAll = () => LS('ttsAll', 'off') === 'on';

// ---------- keybinds ----------
const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
export const KEY_ACTIONS = [
  ['switcher', 'Quick switcher', 'Mod+K'], ['search', 'Search', 'Mod+F'], ['mute', 'Toggle mute', 'Mod+Shift+M'], ['deafen', 'Toggle deafen', 'Mod+Shift+D'],
  ['camera', 'Toggle camera', 'Mod+Shift+V'], ['leave', 'Leave call', 'Mod+Shift+E'], ['prev', 'Previous channel', 'Alt+ArrowUp'], ['next', 'Next channel', 'Alt+ArrowDown'],
  ['prevUnread', 'Previous unread', 'Alt+Shift+ArrowUp'], ['nextUnread', 'Next unread', 'Alt+Shift+ArrowDown'], ['settings', 'Open settings', 'Mod+Comma'],
  ['streamer', 'Toggle streamer mode', 'Mod+Shift+S'], ['inbox', 'Mentions inbox', 'Mod+I'],
];
function keyMap() { try { return { ...Object.fromEntries(KEY_ACTIONS.map(a => [a[0], a[2]])), ...JSON.parse(LS('keys', '{}')) }; } catch { return Object.fromEntries(KEY_ACTIONS.map(a => [a[0], a[2]])); } }
export function comboOf(e) {
  const parts = [];
  if (MAC ? e.metaKey : e.ctrlKey) parts.push('Mod');
  if (MAC && e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  const k = e.code.replace(/^Key/, '').replace(/^Digit/, '');
  if (!/^(Meta|Control|Alt|Shift)(Left|Right)?$/.test(e.code)) parts.push(k);
  return parts.join('+');
}
export function keyIs(e, action) {
  const c = keyMap()[action];
  if (!c) return false;
  if (comboOf(e) === c) return true;
  // on a Mac, Ctrl works as well as Cmd for the default shortcuts
  if (MAC && e.ctrlKey && !e.metaKey && c.startsWith('Mod+')) return comboOf({ ...pick(e), metaKey: true, ctrlKey: false }) === c;
  return false;
}
const pick = (e) => ({ metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, code: e.code });
export const comboLabel = (c) => !c ? 'Not set' : c.split('+').map(p => ({ Mod: MAC ? '⌘' : 'Ctrl', Alt: MAC ? '⌥' : 'Alt', Shift: MAC ? '⇧' : 'Shift', Ctrl: '⌃', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Comma: ',', Period: '.', Slash: '/', Backquote: '`', Escape: 'Esc' }[p] || p)).join(MAC ? '' : ' + ');

export function keysPane() {
  const wrap = h('div', null, h('h2', null, 'Keybinds'));
  const list = h('div.keys-list');
  const draw = () => {
    clear(list);
    const map = keyMap();
    for (const [k, label, def] of KEY_ACTIONS) {
      const kc = h('button.keycap', { type: 'button' }, comboLabel(map[k]));
      kc.onclick = () => {
        kc.classList.add('rec'); kc.textContent = 'Press keys';
        const kd = (e) => {
          e.preventDefault(); e.stopPropagation();
          if (/^(Meta|Control|Alt|Shift)/.test(e.code)) return;
          removeEventListener('keydown', kd, true);
          const custom = JSON.parse(LS('keys', '{}'));
          if (e.code === 'Escape') { draw(); return; }
          if (e.code === 'Backspace' || e.code === 'Delete') custom[k] = '';
          else {
            const c = comboOf(e);
            for (const [ok] of KEY_ACTIONS) if (ok !== k && keyMap()[ok] === c) custom[ok] = '';
            custom[k] = c;
          }
          SET('keys', JSON.stringify(custom));
          api('PUT', '/prefs', { k: 'keys', v: custom }).catch(() => {});
          draw();
        };
        addEventListener('keydown', kd, true);
      };
      const changed = map[k] !== def;
      list.append(h('div.row-set', null, h('span', null, label), h('div.pe-row', null, changed ? h('button.btn.small.link', { onclick: () => { const c = JSON.parse(LS('keys', '{}')); delete c[k]; SET('keys', JSON.stringify(c)); api('PUT', '/prefs', { k: 'keys', v: c }).catch(() => {}); draw(); } }, 'Reset') : null, kc)));
    }
  };
  draw();
  wrap.append(list, h('p.dim.keys-note', null, 'Backspace clears a shortcut. Push to talk lives in Voice & video.'));
  return wrap;
}
on('ready', () => { const p = pref('keys'); if (p && typeof p === 'object' && !localStorage.getItem('suspense.keys')) SET('keys', JSON.stringify(p)); });

// ---------- streamer mode ----------
let autoStreamer = false;
export const streamerOn = () => LS('streamer', 'off') === 'on' || autoStreamer;
export function setStreamer(v) { SET('streamer', v ? 'on' : 'off'); applyLook(); toast(v ? 'Streamer mode on' : 'Streamer mode off'); }
export function setAutoStreamer(v) { if (LS('streamerAuto', 'off') !== 'on') v = false; if (autoStreamer === v) return; autoStreamer = v; applyLook(); }

// ---------- region ----------
export const REGIONS = [['', 'Match my browser'], ['en-US', 'English (US)'], ['en-GB', 'English (UK)'], ['es-ES', 'Español'], ['fr-FR', 'Français'], ['de-DE', 'Deutsch'], ['pt-BR', 'Português (Brasil)'], ['it-IT', 'Italiano'], ['nl-NL', 'Nederlands'], ['pl-PL', 'Polski'], ['sv-SE', 'Svenska'], ['ja-JP', '日本語'], ['ko-KR', '한국어'], ['zh-CN', '中文']];
export const locale = () => LS('region', '') || undefined;

export function advancedExtras() {
  const reg = h('select.input.sel', { onchange: () => { SET('region', reg.value || null); toast('Dates and times updated'); setTimeout(() => location.reload(), 500); } }, REGIONS.map(([v, l]) => h('option', { value: v, selected: LS('region', '') === v }, l)));
  return [
    h('h3', null, 'Streamer mode'),
    row('Streamer mode', sw(LS('streamer', 'off') === 'on', (v) => setStreamer(v))),
    row('Turn on while I share my screen', sw(LS('streamerAuto', 'off') === 'on', (v) => SET('streamerAuto', v ? 'on' : 'off'))),
    h('p.dim.keys-note', null, 'Hides usernames, notes, connections and invite links, and mutes notification sounds and previews.'),
    h('h3', null, 'Region'),
    row('Date and time format', reg),
  ];
}
