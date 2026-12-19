// Popover panels: pinned messages, search, mentions inbox, saved messages.
import { h, icon, clear, idTime, stampOf, toast, relTime } from './util.js';
import { api } from './api.js';
import { S, emit, user, displayName, dmTitle } from './state.js';
import { render } from './markdown.js';
import { avatar, popover, closePop } from './ui.js';
import { navigate } from './app.js';

export function jumpTo(m) {
  const c = S.channels.get(m.ch);
  if (!c) { toast('You can\'t see that channel anymore', true); return; }
  closePop();
  navigate(c.sid ? `/s/${c.sid}/${c.id}/${m.id}` : `/dm/${c.id}/${m.id}`);
}

export function placeLabel(chId) {
  const c = S.channels.get(chId);
  if (!c) return '';
  if (!c.sid) return dmTitle(S.dms.get(chId));
  const s = S.servers.get(c.sid);
  return `#${c.name}${s ? ' · ' + s.name : ''}`;
}

function merge(users) {
  for (const [k, v] of Object.entries(users || {})) if (!S.users[k]) S.users[k] = v;
}

// Compact message card used by every panel.
export function msgPreview(m, opts = {}) {
  const t = idTime(m.id);
  const body = h('div.pv-body');
  if (m.body) body.innerHTML = render(m.body);
  else if (m.poll) body.textContent = '📊 ' + m.poll.q;
  else if (m.fwd) body.textContent = 'Forwarded message';
  const atts = (m.att || []).length;
  return h('div.pv', null,
    opts.place ? h('div.pv-place', null, placeLabel(m.ch)) : null,
    h('div.pv-row', null,
      avatar(m.author, 32),
      h('div.pv-main', null,
        h('div.pv-meta', null, h('b', { style: { color: user(m.author).color } }, displayName(m.author)), h('time', null, stampOf(t))),
        body,
        atts ? h('div.pv-att', null, icon('clip', 'sm'), `${atts} attachment${atts > 1 ? 's' : ''}`) : null,
        opts.extra || null),
      h('div.pv-acts', null,
        opts.actions || null,
        h('button.btn.small', { onclick: () => jumpTo(m) }, 'Jump'))));
}

function panel(anchor, title, opts = {}) {
  const list = h('div.panel-list.scroll');
  const head = h('div.panel-head', null, h('h3', null, title), opts.headExtra || null);
  const el = popover(anchor, h('div.panel', null, head, list), { place: opts.place || 'bottom-end', cls: 'panel-pop' });
  return { el, list, head };
}

function empty(list, text) {
  clear(list);
  list.append(h('div.panel-empty', null, icon('inbox'), h('p', null, text)));
}

function loading(list) {
  clear(list);
  list.append(h('div.panel-empty', null, h('div.spin')));
}

// ---------- pins ----------
export async function pinsPanel(anchor, chId) {
  const { list } = panel(anchor, 'Pinned messages');
  loading(list);
  try {
    const r = await api('GET', `/channels/${chId}/pins`);
    merge(r.users);
    if (!r.messages.length) return empty(list, 'Nothing pinned yet');
    clear(list);
    for (const m of r.messages) list.append(msgPreview(m));
  } catch (x) { empty(list, x.message); }
}

// ---------- mentions inbox ----------
export async function inboxPanel(anchor) {
  const { list } = panel(anchor, 'Mentions');
  loading(list);
  try {
    const r = await api('GET', '/mentions');
    merge(r.users);
    if (!r.messages.length) return empty(list, 'No mentions yet');
    clear(list);
    for (const m of r.messages) list.append(msgPreview(m, { place: true }));
  } catch (x) { empty(list, x.message); }
}

// ---------- saved ----------
export async function savedPanel(anchor) {
  const { list } = panel(anchor, 'Saved');
  loading(list);
  const draw = async () => {
    try {
      const r = await api('GET', '/saved');
      merge(r.users);
      S.due = 0;
      emit('saved');
      if (!r.items.length) return empty(list, 'Saved messages and reminders show up here');
      clear(list);
      for (const it of r.items) {
        const due = it.remind && it.remind <= Date.now();
        const extra = it.remind ? h('div.pv-remind' + (due ? '.due' : ''), null, icon('clock', 'sm'), due ? 'Reminder due' : 'Remind ' + relTime(it.remind)) : null;
        const done = h('button.btn.small.ghost', { title: 'Remove', onclick: async () => { await api('DELETE', `/messages/${it.msg.id}/save`); card.classList.add('out'); setTimeout(() => card.remove(), 160); } }, icon('check', 'sm'));
        const card = msgPreview(it.msg, { place: true, extra, actions: done });
        list.append(card);
      }
    } catch (x) { empty(list, x.message); }
  };
  draw();
}

// ---------- search ----------
const FILTERS = [
  ['from:', 'user', 'From a person'],
  ['mentions:', 'user', 'Mentions a person'],
  ['has:', 'link, file, image, video, sound, gif, embed, poll, forward', 'Has something'],
  ['in:', 'channel', 'In a channel'],
  ['before:', 'date', 'Before a date'],
  ['after:', 'date', 'After a date'],
  ['during:', 'date', 'On a date'],
  ['pinned:', 'true', 'Pinned only'],
];

function parseQuery(q, sid) {
  const params = new URLSearchParams();
  const words = [];
  const has = [];
  for (const tok of q.match(/\S+:"[^"]*"|\S+/g) || []) {
    const m = /^(from|mentions|has|in|before|after|during|on|pinned):(.+)$/i.exec(tok);
    if (!m) { words.push(tok); continue; }
    const k = m[1].toLowerCase(), v = m[2].replace(/^"|"$/g, '');
    if (k === 'from' || k === 'mentions') params.set(k, v.replace(/^@/, ''));
    else if (k === 'has') has.push(v.toLowerCase());
    else if (k === 'in') {
      const s = S.servers.get(sid);
      const c = s && s.channels.find(c => c.name.toLowerCase() === v.replace(/^#/, '').toLowerCase());
      if (!c) throw new Error(`No channel called ${v}`);
      params.set('ch', c.id);
    } else if (k === 'pinned') { if (/^(true|yes|1)$/i.test(v)) params.set('pinned', '1'); }
    else {
      const d = new Date(v + (v.length <= 10 ? 'T00:00' : ''));
      if (isNaN(d)) throw new Error(`Can't read the date ${v}`);
      if (k === 'before') params.set('before', +d);
      else if (k === 'after') params.set('after', +d + 864e5);
      else { params.set('after', +d); params.set('before', +d + 864e5); }
    }
  }
  if (has.length) params.set('has', has.join(','));
  if (words.length) params.set('q', words.join(' '));
  if (sid) params.set('sid', sid);
  return params;
}

export function searchBox(getScope) {
  const input = h('input', { placeholder: 'Search', spellcheck: false, autocomplete: 'off' });
  const box = h('div.search-box', null, icon('search', 'sm'), input);
  let hintOpen = false;
  const hints = () => {
    if (hintOpen || input.value) return;
    hintOpen = true;
    const el = h('div.search-hints');
    for (const [k, ex, label] of FILTERS) {
      el.append(h('button', { onmousedown: (e) => { e.preventDefault(); input.value = (input.value ? input.value + ' ' : '') + k; input.focus(); closePop(); } }, h('b', null, k), h('span', null, label), h('i', null, ex)));
    }
    popover(box, el, { place: 'bottom-end', cls: 'hint-pop', onClose: () => { hintOpen = false; } });
  };
  input.addEventListener('focus', hints);
  input.addEventListener('input', () => { if (input.value && hintOpen) closePop(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { input.value = ''; input.blur(); closePop(); }
    if (e.key === 'Enter') { e.preventDefault(); runSearch(box, input.value.trim(), getScope()); }
  });
  return box;
}

export async function runSearch(anchor, q, scope, offset = 0) {
  if (!q) return;
  let params;
  try { params = parseQuery(q, scope.sid); } catch (x) { toast(x.message, true); return; }
  params.set('offset', offset);
  const sort = h('select.mini-select', { onchange: () => fetchPage(0) }, h('option', { value: 'new' }, 'Newest'), h('option', { value: 'old' }, 'Oldest'));
  const { list, head } = panel(anchor, 'Results', { headExtra: sort });
  const fetchPage = async (off) => {
    loading(list);
    params.set('offset', off);
    params.set('sort', sort.value);
    try {
      const r = await api('GET', '/search?' + params);
      merge(r.users);
      head.querySelector('h3').textContent = r.total === 1 ? '1 result' : `${r.total.toLocaleString()} results`;
      if (!r.messages.length) return empty(list, 'Nothing matched');
      clear(list);
      for (const m of r.messages) list.append(msgPreview(m, { place: !params.get('ch') }));
      if (r.total > 25) {
        const pages = Math.ceil(r.total / 25), cur = off / 25;
        list.append(h('div.pager', null,
          h('button.btn.small', { disabled: cur === 0, onclick: () => fetchPage(off - 25) }, 'Back'),
          h('span', null, `${cur + 1} / ${pages}`),
          h('button.btn.small', { disabled: cur + 1 >= pages, onclick: () => fetchPage(off + 25) }, 'Next')));
      }
    } catch (x) { empty(list, x.message); }
  };
  fetchPage(offset);
}
