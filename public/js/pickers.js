// Emoji picker (unicode + custom server emoji) and GIF picker, sharing one popover.
import { h, icon, clear, debounce, toast } from './util.js';
import { emojiUrl, api } from './api.js';
import { S } from './state.js';
import { shortcodes } from './markdown.js';
import { popover, closePop } from './ui.js';

let EMOJI = null; // [[group, char, codes[], kw, skins]]
let loading = null;
export function loadEmoji() {
  if (EMOJI) return Promise.resolve(EMOJI);
  if (!loading) loading = fetch('/emoji.json').then(r => r.json()).then(d => {
    EMOJI = d;
    for (const [, ch, codes] of d) for (const c of codes) if (!shortcodes.has(c)) shortcodes.set(c, ch);
    return d;
  });
  return loading;
}
export function emojiList() { return EMOJI || []; }

const GROUPS = [
  [0, 'Smileys', '😀'], [1, 'People', '👋'], [3, 'Nature', '🌿'], [4, 'Food', '🍜'],
  [5, 'Travel', '🚲'], [6, 'Activities', '🏀'], [7, 'Objects', '💡'], [8, 'Symbols', '❤️'], [9, 'Flags', '🏳️'],
];

const RECENT_KEY = 'suspense.recentEmoji';
export function recentEmoji() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; }
}
function pushRecent(v) {
  const r = recentEmoji().filter(x => x !== v);
  r.unshift(v);
  localStorage.setItem(RECENT_KEY, JSON.stringify(r.slice(0, 27)));
}
const DEFAULT_RECENT = ['👍', '😂', '❤️', '🔥', '😭', '💀', '🙏', '👀', '✅'];

// Custom emoji value: "<:name:id>" / "<a:name:id>"
export const customToken = (e) => `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>`;
export function emojiGlyph(v, size) {
  const m = /^<a?:(\w+):([0-9a-z]{11})>$/.exec(v);
  if (m) return h('img.cemoji', { src: emojiUrl(m[2]), alt: `:${m[1]}:`, style: size ? { width: size + 'px', height: size + 'px' } : null });
  return document.createTextNode(v);
}

/**
 * Open the picker anchored to `anchor`.
 * opts: { tab: 'emoji'|'gif', onEmoji(value), onGif(gif), emojiOnly }
 */
export function openPicker(anchor, opts) {
  const root = h('div.picker');
  let tab = opts.tab || 'emoji';
  const tabs = h('div.picker-tabs');
  const content = h('div', { style: { display: 'contents' } });
  const draw = () => {
    if (!opts.emojiOnly && !tabs.childElementCount) {
      for (const [k, label] of [['gif', 'GIFs'], ['emoji', 'Emoji']]) {
        tabs.append(h('button', { dataset: { tab: k }, onclick: () => { if (tab !== k) { tab = k; draw(); } } }, label));
      }
    }
    tabs.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    clear(content);
    const pane = tab === 'gif' ? gifPane(opts) : emojiPane(opts);
    pane.classList.add('view-enter');
    content.append(pane);
    const i = pane.querySelector('input');
    if (i && matchMedia('(pointer: fine)').matches) setTimeout(() => i.focus(), 20);
  };
  root.append(tabs, content);
  draw();
  popover(anchor, root, { place: opts.place || 'top-end', onClose: opts.onClose });
  setTimeout(() => { const i = root.querySelector('input'); if (i && matchMedia('(pointer: fine)').matches) i.focus(); }, 30);
}

function emojiPane(opts) {
  const wrap = h('div', { style: { display: 'flex', flexDirection: 'column', flex: '1', minHeight: '0' } });
  const input = h('input.input', { placeholder: 'Find an emoji', spellcheck: false });
  const cats = h('div.e-cats');
  const body = h('div.picker-body.scroll');
  const foot = h('div.picker-foot');
  wrap.append(h('div.picker-search', null, input), cats, body, foot);

  const pick = (v, close = true) => {
    pushRecent(v);
    opts.onEmoji(v);
    if (close) closePop();
  };
  const hover = (glyph, name) => {
    clear(foot);
    foot.append(h('span.glyph', null, glyph), h('span', null, name));
  };
  const btnFor = (char, codes) => {
    const b = h('button', { title: `:${codes[0]}:`, onclick: (e) => pick(char, !e.shiftKey), onmouseenter: () => hover(char, `:${codes[0]}:`) }, char);
    return b;
  };
  const btnCustom = (e) => h('button', {
    title: `:${e.name}:`,
    onclick: (ev) => pick(customToken(e), !ev.shiftKey),
    onmouseenter: () => hover(h('img', { src: emojiUrl(e.id) }), `:${e.name}:  from ${e.server ? e.server.name : ''}`),
  }, h('img', { src: emojiUrl(e.id), alt: e.name, loading: 'lazy' }));

  const sections = [];
  const renderAll = () => {
    clear(body); clear(cats); sections.length = 0;
    const servers = [...S.servers.values()].filter(s => s.emojis.length);
    const sec = (id, label, iconNode, items) => {
      const head = h('div.e-section', { id }, iconNode, label);
      const grid = h('div.e-grid', null, items);
      body.append(head, grid);
      sections.push(head);
      cats.append(h('button', { title: label, onclick: () => { body.scrollTop = head.offsetTop - body.offsetTop - 2; } }, iconNode ? iconNode.cloneNode(true) : label[0]));
    };
    const rec = recentEmoji();
    const recItems = (rec.length ? rec : DEFAULT_RECENT).map(v => {
      if (v.startsWith('<')) {
        const m = /^<a?:(\w+):([0-9a-z]{11})>$/.exec(v);
        const e = m && [...S.servers.values()].flatMap(s => s.emojis).find(x => x.id === m[2]);
        return e ? btnCustom(e) : null;
      }
      const rowEmoji = (EMOJI || []).find(x => x[1] === v);
      return btnFor(v, rowEmoji ? rowEmoji[2] : ['emoji']);
    }).filter(Boolean);
    sec('e-recent', 'Frequently used', h('span', null, '🕘'), recItems);
    for (const s of servers) {
      const ic = s.icon ? h('img', { src: `/f/${s.icon}/` }) : h('span', { style: { fontSize: '11px', fontWeight: 700, filter: 'none' } }, s.name.slice(0, 2));
      sec('e-s-' + s.id, s.name, ic, s.emojis.map(e => btnCustom({ ...e, server: s })));
    }
    if (EMOJI) for (const [g, label, glyph] of GROUPS) {
      sec('e-g-' + g, label, h('span', null, glyph), EMOJI.filter(e => e[0] === g).map(e => btnFor(e[1], e[2])));
    } else body.append(h('div.gif-note', null, ''));
  };
  const renderSearch = (q) => {
    clear(body);
    const custom = [...S.servers.values()].flatMap(s => s.emojis.map(e => ({ ...e, server: s }))).filter(e => e.name.toLowerCase().includes(q));
    const uni = (EMOJI || []).filter(e => e[2].some(c => c.includes(q)) || e[3].includes(q)).slice(0, 180);
    if (!custom.length && !uni.length) { body.append(h('div.gif-note', null, 'No results')); return; }
    body.append(h('div.e-grid', null, custom.map(btnCustom), uni.map(e => btnFor(e[1], e[2]))));
  };
  input.addEventListener('input', () => { const q = input.value.trim().toLowerCase().replace(/:/g, ''); q ? renderSearch(q) : renderAll(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { const b = body.querySelector('.e-grid button'); if (b) b.click(); }
  });
  renderAll();
  if (!EMOJI) loadEmoji().then(() => { if (!input.value) renderAll(); });
  return wrap;
}

// ---------- GIFs ----------
const FAV_KEY = 'suspense.favGifs';
const favs = () => { try { return JSON.parse(localStorage.getItem(FAV_KEY)) || []; } catch { return []; } };
const saveFavs = (f) => localStorage.setItem(FAV_KEY, JSON.stringify(f.slice(0, 200)));
const CATS = ['reaction', 'happy', 'lol', 'sad', 'mad', 'shocked', 'yes', 'no', 'thank you', 'dance', 'hype', 'bye', 'cringe', 'love', 'confused', 'sleepy'];
let provider;

function gifPane(opts) {
  const wrap = h('div', { style: { display: 'flex', flexDirection: 'column', flex: '1', minHeight: '0' } });
  const input = h('input.input', { placeholder: provider === 'giphy' ? 'Search GIPHY' : 'Search KLIPY', spellcheck: false });
  const body = h('div.picker-body.scroll');
  wrap.append(h('div.picker-search', null, input), body);
  let page = 1, q = '', busy = false, more = false, cols, heights, token = 0;

  const send = (g) => { opts.onGif({ url: g.url, mp4: g.mp4, w: g.w, h: g.h, title: g.title, src: g.src }); closePop(); };
  const tile = (g) => {
    const ratio = g.h && g.w ? g.h / g.w : 1;
    const media = g.previewMp4
      ? h('video', { src: g.previewMp4, autoplay: true, loop: true, muted: true, playsInline: true })
      : h('img', { src: g.preview, loading: 'lazy', alt: g.title });
    const isFav = favs().some(f => f.url === g.url);
    const star = h('button.star' + (isFav ? '.on' : ''), {
      title: isFav ? 'Remove from favorites' : 'Favorite',
      onclick: (e) => {
        e.stopPropagation();
        let f = favs();
        if (f.some(x => x.url === g.url)) { f = f.filter(x => x.url !== g.url); star.classList.remove('on'); }
        else { f.unshift(g); star.classList.add('on'); }
        saveFavs(f);
      },
    }, icon('star', 'sm'));
    return { el: h('div.gif-item', { title: g.title, onclick: () => send(g), style: { aspectRatio: `${g.w || 1} / ${g.h || 1}` } }, media, star), ratio };
  };
  const startCols = () => {
    clear(body);
    cols = [h('div.gif-col'), h('div.gif-col')];
    heights = [0, 0];
    body.append(h('div.gif-cols', null, cols));
  };
  const addTiles = (list) => {
    for (const g of list) {
      const t = tile(g);
      const i = heights[0] <= heights[1] ? 0 : 1;
      cols[i].append(t.el);
      heights[i] += t.ratio;
    }
  };
  const load = async (reset) => {
    if (busy && !reset) return;
    const my = ++token;
    busy = true;
    if (reset) { page = 1; startCols(); }
    try {
      const r = await fetch(`/api/gifs?q=${encodeURIComponent(q)}&page=${page}&cid=${S.me ? S.me.id : ''}`).then(r => r.json());
      if (my !== token) return;
      if (r.provider) provider = r.provider;
      if (!r.results.length && page === 1) {
        clear(body);
        body.append(h('div.gif-note', null, r.error ? r.error : 'No results'));
      } else addTiles(r.results);
      more = r.more;
      page++;
    } catch {
      if (my === token) { clear(body); body.append(h('div.gif-note', null, 'GIF search is offline')); }
    } finally { if (my === token) busy = false; }
  };
  const home = () => {
    token++; more = false; cols = null;
    clear(body);
    const f = favs();
    const grid = h('div.gif-cats');
    if (f.length) grid.append(h('button.gif-cat', { onclick: showFavs }, h('img', { src: f[0].preview }), h('span', null, '★ Favorites')));
    grid.append(h('button.gif-cat.plain', { onclick: () => { q = ''; load(true); } }, h('span', null, 'Trending')));
    for (const c of CATS) grid.append(h('button.gif-cat.plain', { onclick: () => { input.value = c; q = c; load(true); } }, h('span', null, c)));
    body.append(grid);
  };
  const showFavs = () => { token++; startCols(); addTiles(favs()); more = false; cols = null; };
  input.addEventListener('input', debounce(() => { q = input.value.trim(); q ? load(true) : home(); }, 280));
  body.addEventListener('scroll', () => {
    if (more && !busy && cols && body.scrollTop + body.clientHeight > body.scrollHeight - 300) load(false);
  });
  if (opts.query) { input.value = opts.query; q = opts.query; load(true); } else home();
  return wrap;
}

export async function initGifs() {
  try { const c = await api('GET', '/config'); provider = c.gifs; } catch {}
}
