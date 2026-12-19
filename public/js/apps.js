// Apps and bots on the client: slash commands from apps (with a typed option
// bar), interactions (thinking, modals, failures), rich embeds, built-in
// cards, components (buttons, select menus, sections, galleries,
// containers), the developer portal, installing apps, server integrations
// (apps + webhooks), the app directory and bot voice playback.
import { h, icon, clear, toast, copyText, relTime, debounce, idTime } from './util.js';
import { api, fileUrl } from './api.js';
import { S, on, emit, user, displayName, apply, can, permsOf, rolesOf, serverOf, voiceOf } from './state.js';
import { render } from './markdown.js';
import { modal, formModal, confirmModal, avatar, menu, popover, closePop, lightbox, profileCard, pickFile } from './ui.js';
import { emojiGlyph } from './pickers.js';

const live = (s) => S.servers.get(s.id) || s;
const field = (label, el, sub) => h('label.field', null, h('span', null, label), el, sub ? h('small.dim.f-sub', null, sub) : null);
const select = (opts, val) => { const el = h('select.input.sel'); for (const [v, l] of opts) el.append(h('option', { value: String(v), selected: String(v) === String(val) }, l)); return el; };
const sw = (on_, set) => {
  const b = h('button.switch' + (on_ ? '.on' : ''), { type: 'button', role: 'switch', onclick: async () => {
    const next = !b.classList.contains('on');
    b.classList.toggle('on', next);
    try { if (await set(next) === false) b.classList.toggle('on', !next); } catch (x) { b.classList.toggle('on', !next); toast(x.message, true); }
  } });
  return b;
};
const row = (label, ctl, sub) => h('div.row-set', null, h('span', null, label, sub ? h('small.dim', null, sub) : null), ctl);
export const PERM_CHOICES = [['view', 'View channels'], ['send', 'Send messages'], ['embed', 'Embed links'], ['attach', 'Attach files'], ['react', 'Add reactions'], ['readHistory', 'Read message history'],
  ['manageMessages', 'Manage messages'], ['manageChannels', 'Manage channels'], ['manageRoles', 'Manage roles'], ['manageWebhooks', 'Manage webhooks'], ['kick', 'Kick members'], ['ban', 'Ban members'], ['timeout', 'Time out members'],
  ['connect', 'Connect to voice'], ['speak', 'Speak'], ['moveMembers', 'Move members'], ['muteMembers', 'Mute members'], ['mentionEveryone', 'Mention everyone'], ['admin', 'Administrator']];
const INTENTS = [['content', 'Message content', 'Read what people write, not just messages that mention the bot'], ['members', 'Members', 'Joins, leaves and member updates'], ['presence', 'Presence', 'Who is online and what they\'re doing']];

// ---------- commands ----------
const cmdCache = new Map();
on('raw:commands', () => cmdCache.clear());
on('server', () => cmdCache.clear());
export function loadCommands(chId, force) {
  const c = cmdCache.get(chId);
  if (c && !force && Date.now() - c.at < 60000) return c.p;
  const p = api('GET', `/channels/${chId}/commands`).then(r => { const e = cmdCache.get(chId); if (e) e.list = r.commands; return r.commands; }).catch(() => []);
  cmdCache.set(chId, { at: Date.now(), p, list: c ? c.list : null });
  return p;
}
export const cachedCommands = (chId) => (cmdCache.get(chId) || {}).list || null;
const appFace = (c, size = 20) => c.bot ? avatar(c.bot, size, { deco: false }) : h('span.glyph', null, icon('slash', 'sm'));
export function slashItems(chId, q, taken) {
  const list = cachedCommands(chId);
  if (!list) { loadCommands(chId); return []; }
  return list.filter(c => c.type === 1 && c.name.startsWith(q) && !taken.has(c.name))
    .map(c => ({ glyph: appFace(c), label: '/' + c.name, dim: c.desc ? `${c.desc} · ${c.appName}` : c.appName, appCmd: c }));
}
export const menuCommands = (chId, type) => (cachedCommands(chId) || []).filter(c => c.type === type);

// The option bar that replaces the text box while you fill in a command.
export function commandBar(chId, cmd, { onCancel, onDone, prefill }) {
  const sid = (serverOf(chId) || {}).id || null;
  const server = sid && S.servers.get(sid);
  const dm = S.dms.get(chId);
  const values = { ...(prefill || {}) };
  const fields = [];
  const head = h('div.cmd-pill', null, appFace(cmd, 18), h('b', null, '/' + cmd.name), h('span.dim', null, cmd.appName));
  const holder = h('div.cmd-opts');
  const shown = new Set(cmd.opts.filter(o => o.required || values[o.name] != null).map(o => o.name));
  const err = h('div.cmd-err');
  const el = h('div.cmd-bar.enter', { tabIndex: -1 }, head, holder, err);
  const people = () => (server ? server.members : dm ? dm.users : [S.me.id]).map(user).filter(u => !u.bot || u.bot === 1);
  let first = null;
  const draw = () => {
    clear(holder);
    fields.length = 0;
    for (const o of cmd.opts) {
      if (!shown.has(o.name)) continue;
      let input;
      const set = (v) => { if (v === '' || v == null) delete values[o.name]; else values[o.name] = v; f.classList.toggle('filled', v !== '' && v != null); };
      if (o.choices) {
        input = h('select.cmd-in', { onchange: () => set(input.value === '' ? '' : o.type === 'string' ? input.value : +input.value) }, h('option', { value: '' }, o.desc || 'Pick one'), o.choices.map(c => h('option', { value: c.value, selected: values[o.name] === c.value }, c.name)));
      } else if (o.type === 'bool') {
        input = h('select.cmd-in', { onchange: () => set(input.value === '' ? '' : input.value === 'true') }, h('option', { value: '' }, '—'), h('option', { value: 'true', selected: values[o.name] === true }, 'True'), h('option', { value: 'false', selected: values[o.name] === false }, 'False'));
      } else if (o.type === 'user') {
        input = h('select.cmd-in', { onchange: () => set(input.value) }, h('option', { value: '' }, 'Pick someone'), people().map(u => h('option', { value: u.id, selected: values[o.name] === u.id }, displayName(u.id, sid))));
      } else if (o.type === 'channel') {
        input = h('select.cmd-in', { onchange: () => set(input.value) }, h('option', { value: '' }, 'Pick a channel'), (server ? server.channels.filter(c => c.kind !== 'category' && c.kind !== 'thread') : []).map(c => h('option', { value: c.id, selected: values[o.name] === c.id }, (c.kind === 'voice' ? '🔊 ' : '#') + c.name)));
      } else if (o.type === 'role') {
        input = h('select.cmd-in', { onchange: () => set(input.value) }, h('option', { value: '' }, 'Pick a role'), (server ? server.roles.filter(r => r.id !== sid && !r.managed) : []).map(r => h('option', { value: r.id, selected: values[o.name] === r.id }, '@' + r.name)));
      } else {
        const num = o.type === 'int' || o.type === 'number';
        input = h('input.cmd-in', { type: num ? 'number' : 'text', placeholder: o.desc || o.name, value: values[o.name] ?? '', min: o.min, max: o.max, step: o.type === 'int' ? 1 : 'any', size: Math.max(6, Math.min(28, (o.desc || o.name).length)),
          oninput: () => { set(num ? (input.value === '' ? '' : +input.value) : input.value); if (o.auto) suggest(o, input); input.size = Math.max(6, Math.min(40, input.value.length + 2)); } });
        if (o.auto) input.addEventListener('focus', () => suggest(o, input));
      }
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!sugBox.isConnected) submit(); }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (sugBox.isConnected) closeSug(); else cancel(); }
        if (e.key === 'Backspace' && input.value === '' && input.tagName === 'INPUT' && fields[0] && fields[0].input === input) { e.preventDefault(); cancel(); }
      });
      const f = h('label.cmd-opt' + (o.required ? '.req' : '') + (values[o.name] != null ? '.filled' : ''), null, h('span.on', null, o.name), input,
        o.required ? null : h('button.cmd-x', { type: 'button', title: 'Remove', onclick: () => { shown.delete(o.name); delete values[o.name]; draw(); } }, icon('x', 'sm')));
      holder.append(f);
      fields.push({ o, input, f });
    }
    const rest = cmd.opts.filter(o => !shown.has(o.name));
    if (rest.length) {
      const more = h('button.cmd-more', { type: 'button', onclick: () => menu(more, rest.map(o => ({ label: o.name + (o.desc ? ` · ${o.desc}` : ''), icon: 'plus', run: () => { shown.add(o.name); draw(); const ff = fields.find(x => x.o === o); if (ff) ff.input.focus(); } })), { place: 'top-start' }) }, icon('plus', 'sm'), rest.length === 1 ? rest[0].name : `${rest.length} more`);
      holder.append(more);
    }
    first = fields[0] ? fields[0].input : null;
  };
  // autocomplete suggestions for options that ask for them
  const sugBox = h('div.cmd-sug.ac');
  let sugFor = null;
  const closeSug = () => { sugBox.remove(); sugFor = null; };
  const suggest = debounce(async (o, input) => {
    try {
      const r = await api('POST', '/interactions', { kind: 'autocomplete', ch: chId, cmd: cmd.id, options: { ...values, [o.name]: input.value }, focused: o.name });
      clear(sugBox);
      if (!r.choices || !r.choices.length) return closeSug();
      sugFor = { o, input };
      for (const c of r.choices.slice(0, 25)) sugBox.append(h('div.ac-item', { onmousedown: (e) => { e.preventDefault(); input.value = c.name; values[o.name] = c.value; input.closest('.cmd-opt').classList.add('filled'); closeSug(); input.focus(); } }, h('span', null, c.name)));
      if (!sugBox.isConnected) el.prepend(sugBox);
    } catch { closeSug(); }
  }, 180);
  draw();
  // keys on the bar itself (for commands with nothing to type yet)
  el.addEventListener('keydown', (e) => {
    if (e.defaultPrevented) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
    else if (e.key === 'Enter' && e.target === el) { e.preventDefault(); submit(); }
    else if (e.key === 'Backspace' && e.target === el) { e.preventDefault(); cancel(); }
  });
  const cancel = () => { closeSug(); el.classList.add('out'); setTimeout(() => onCancel && onCancel(), 140); };
  let busy = false;
  async function submit() {
    if (busy) return;
    const miss = cmd.opts.find(o => o.required && (values[o.name] == null || values[o.name] === ''));
    if (miss) { const ff = fields.find(x => x.o === miss); if (ff) { ff.f.classList.remove('shake'); void ff.f.offsetWidth; ff.f.classList.add('shake'); ff.input.focus(); } return; }
    busy = true;
    el.classList.add('busy');
    err.textContent = '';
    try {
      await runInteraction({ kind: 'command', ch: chId, cmd: cmd.id, options: values }, cmd);
      onDone && onDone();
    } catch (x) {
      err.textContent = x.message;
      el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake');
    } finally { busy = false; el.classList.remove('busy'); }
  }
  return { el, submit, cancel, focus: () => (first || el).focus() };
}

// ---------- interactions ----------
export async function runInteraction(body, cmd) {
  const r = await api('POST', '/interactions', body);
  if (r && r.type === 'modal') interactionModal(r.modal, body);
  return r;
}
export function interactionModal(md, from) {
  formModal({
    title: md.title,
    fields: md.fields.map(f => {
      const el = f.style === 'long' ? h('textarea.input', { rows: 4, name: f.id, placeholder: f.placeholder || '', maxLength: f.max || 4000, required: !!f.required }, f.value || '')
        : h('input.input', { name: f.id, placeholder: f.placeholder || '', maxLength: f.max || 400, minLength: f.min || 0, required: !!f.required, value: f.value || '' });
      return field(f.label, el);
    }),
    cta: 'Submit',
    submit: async (form, close) => {
      const fields = {};
      for (const f of md.fields) fields[f.id] = form.querySelector(`[name="${CSS.escape(f.id)}"]`).value;
      await runInteraction({ kind: 'modal', iid: md.iid, id: md.id, fields });
      close();
    },
  });
}
async function clickComponent(m, comp, values, el) {
  if (el) el.classList.add('busy');
  try {
    if (m.ephemeral && !m.id) return;
    await runInteraction({ kind: 'component', mid: m.id, id: comp.id, values, ch: m.ch });
  } catch (x) {
    toast(x.message, true);
  } finally { if (el && el.isConnected) el.classList.remove('busy'); }
}

// ---------- message decorations ----------
export const isBot = (uid) => { const u = S.users[uid]; return !!(u && u.bot); };
export function appTag(m) {
  if (m.as && m.as.hook) return h('span.app-tag', { title: 'Webhook' }, 'HOOK');
  if (isBot(m.author)) return h('span.app-tag', { title: user(m.author).bot === 2 ? 'Built into Suspense' : 'App' }, user(m.author).bot === 2 ? icon('check', 'sm') : null, 'APP');
  return null;
}
export function iactLine(m) {
  if (!m.iact) return null;
  return h('div.iact-line', null, avatar(m.iact.uid, 16, { deco: false }), h('b', { onclick: (e) => profileCard(e.currentTarget, m.iact.uid) }, displayName(m.iact.uid)), ' used ', h('span.iact-cmd', null, m.iact.name));
}
// webhook messages carry their own name and picture
export function asAvatar(m, size = 40) {
  const a = m.as;
  if (!a) return null;
  const pic = a.avatar ? (/^https?:|^\/p\//.test(a.avatar) ? a.avatar : fileUrl(a.avatar)) : null;
  const face = h('div.face', { style: { background: pic ? 'var(--bg-raise)' : '#5b6170', fontSize: Math.round(size * 0.38) + 'px' } }, pic ? h('img', { src: pic, alt: '', loading: 'lazy' }) : (a.name || '?').slice(0, 1).toUpperCase());
  return h('div.av', { style: { width: size + 'px', height: size + 'px' } }, face);
}
export function ephemeralBar(m) {
  if (!m.ephemeral) return null;
  return h('div.eph-bar', null, icon('eye', 'sm'), 'Only you can see this · ', h('button.linkish', { onclick: () => apply({ t: 'msg.gone', ch: m.ch, id: m.id }) }, 'Dismiss'));
}
export function loadingEl(m) {
  if (!m.loading) return null;
  return h('div.thinking', null, h('span.dots', null, h('i'), h('i'), h('i')), `${displayName(m.author)} is thinking`);
}

// ---------- embeds ----------
const md = (s) => { const d = h('div'); d.innerHTML = render(String(s || '')); return d; };
export function richEmbed(e, m, wire) {
  if (e.card) return cardEl(e, m);
  const card = h('div.embed.rich', { style: { '--bar': e.color || 'var(--line-strong)' } });
  const text = h('div.embed-text');
  if (e.author) text.append(h('div.embed-author', null, e.author.icon ? h('img', { src: e.author.icon, alt: '' }) : null, e.author.url ? h('a', { href: e.author.url, target: '_blank', rel: 'noopener noreferrer nofollow' }, e.author.name) : h('span', null, e.author.name)));
  if (e.title) text.append(e.url ? h('a.embed-title', { href: e.url, target: '_blank', rel: 'noopener noreferrer nofollow' }, e.title) : h('div.embed-title', null, e.title));
  if (e.desc) { const d = md(e.desc); d.className = 'embed-desc md'; wire && wire(d); text.append(d); }
  if (e.fields && e.fields.length) {
    const grid = h('div.embed-fields');
    for (const f of e.fields) { const v = md(f.value); v.className = 'ef-v md'; wire && wire(v); grid.append(h('div.ef' + (f.inline ? '.ef-in' : ''), null, h('div.ef-n', null, f.name), v)); }
    text.append(grid);
  }
  if (e.image) text.append(h('img.embed-img.rich', { src: e.image, alt: '', loading: 'lazy', onclick: () => lightbox(e.image, 'image') }));
  if (e.footer || e.ts) text.append(h('div.embed-foot', null, e.footer && e.footer.icon ? h('img', { src: e.footer.icon, alt: '' }) : null, e.footer ? e.footer.text : null, e.footer && e.ts ? ' · ' : null, e.ts ? new Date(e.ts).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : null));
  card.append(text);
  if (e.thumb) card.append(h('img.embed-thumb', { src: e.thumb, alt: '', loading: 'lazy', onclick: () => lightbox(e.thumb, 'image') }));
  return card;
}
function cardEl(e, m) {
  const d = e.data || {};
  if (e.card === 'rank') {
    const pct = Math.max(2, Math.min(100, Math.round(d.xp / Math.max(1, d.need) * 100)));
    const u = user(d.uid);
    return h('div.card-rank', { style: { '--rc': u.color || 'var(--accent)' } },
      avatar(d.uid, 64),
      h('div.rk-main', null,
        h('div.rk-top', null, h('b', { onclick: (ev) => profileCard(ev.currentTarget, d.uid) }, displayName(d.uid)), h('span.rk-stats', null, d.rank ? h('span', null, h('small', null, 'RANK'), '#' + d.rank) : null, h('span', null, h('small', null, 'LEVEL'), d.level))),
        h('div.rk-bar', null, h('i', { style: { width: pct + '%' } })),
        h('div.rk-sub', null, h('span', null, `${d.xp.toLocaleString()} / ${d.need.toLocaleString()} xp`), h('span', null, `${(d.msgs || 0).toLocaleString()} messages`))));
  }
  if (e.card === 'board') {
    return h('div.card-board', null, h('div.cb-title', null, d.title),
      (d.rows || []).map((r, i) => h('div.cb-row' + (i < 3 ? '.top' + (i + 1) : ''), null, h('span.cb-n', null, i + 1), avatar(r.uid, 26, { deco: false }),
        h('span.cb-name', { onclick: (ev) => profileCard(ev.currentTarget, r.uid) }, displayName(r.uid)), h('span.cb-sub', null, r.sub), h('b.cb-v', null, d.unit === 'level' ? 'Lv ' + r.v : `${d.unit} ${r.v}`))));
  }
  if (e.card === 'welcome') {
    const s = S.servers.get(d.sid);
    const banner = s && s.banner ? `url(${fileUrl(s.banner)})` : null;
    return h('div.card-welcome', { style: banner ? { '--wb': banner } : null }, h('div.cw-bg'),
      avatar(d.uid, 72),
      h('div.cw-text', null, h('div.cw-hi', null, 'Welcome'), h('div.cw-name', null, displayName(d.uid)), h('div.cw-n', null, `Member #${(d.n || 0).toLocaleString()}`)));
  }
  if (e.card === 'star') {
    const where = S.channels.get(d.ch);
    return h('div.card-star', null,
      h('div.cs-head', null, avatar(d.uid, 24, { deco: false }), h('b', null, displayName(d.uid)), h('time', null, relTime(d.at))),
      d.body ? (() => { const b = md(d.body); b.className = 'cs-body md'; return b; })() : null,
      d.image ? h('img.cs-img', { src: d.image, alt: '', onclick: () => lightbox(d.image, 'image') }) : null,
      where ? h('button.cs-jump', { onclick: () => import('./panels.js').then(P => P.jumpTo(d.ch, d.mid)) }, 'Jump to message ', icon('arrow', 'sm')) : null);
  }
  return h('div');
}

// ---------- components ----------
export function compsEl(m, wire) {
  const box = h('div.comps');
  const disabled = !!m.loading;
  const add = (list, into) => {
    for (const c of list || []) {
      if (c.type === 'row') into.append(rowEl(m, c, disabled));
      else if (c.type === 'text') { const d = md(c.content); d.className = 'c-text md'; wire && wire(d); into.append(d); }
      else if (c.type === 'separator') into.append(h('hr.c-sep' + (c.big ? '.big' : '')));
      else if (c.type === 'section') {
        const t = md(c.text); t.className = 'c-sec-text md'; wire && wire(t);
        const acc = c.accessory ? (c.accessory.type === 'thumb' ? h('img.c-thumb', { src: c.accessory.url, alt: '', onclick: () => lightbox(c.accessory.url, 'image') }) : buttonEl(m, c.accessory, disabled)) : null;
        into.append(h('div.c-sec', null, t, acc));
      } else if (c.type === 'gallery') {
        into.append(h('div.c-gal.n' + Math.min(c.items.length, 4), null, c.items.map(g => h('img', { src: g.url, alt: g.desc || '', title: g.desc || '', loading: 'lazy', onclick: () => lightbox(g.url, 'image') }))));
      } else if (c.type === 'container') {
        const inner = h('div.c-box', { style: c.color ? { '--bar': c.color } : null });
        add(c.items, inner);
        into.append(inner);
      }
    }
  };
  add(m.comps, box);
  return box;
}
function buttonEl(m, b, disabled) {
  const label = [b.emoji ? h('span.be', null, emojiGlyph(b.emoji)) : null, b.label ? h('span', null, b.label) : null];
  if (b.style === 'link') return h('a.cbtn.link', { href: b.url, target: '_blank', rel: 'noopener noreferrer nofollow' }, label, icon('out', 'sm'));
  const el = h('button.cbtn.' + b.style, { disabled: b.disabled || disabled, onclick: () => clickComponent(m, b, undefined, el) }, label);
  return el;
}
function rowEl(m, r, disabled) {
  const sel = r.items.find(i => i.type === 'select');
  if (sel) return h('div.c-row', null, selectEl(m, sel, disabled));
  return h('div.c-row', null, r.items.map(b => buttonEl(m, b, disabled)));
}
function selectEl(m, s, disabled) {
  const server = serverOf(m.ch);
  const opts = s.kind === 'string' ? s.options
    : s.kind === 'user' ? (server ? server.members : (S.dms.get(m.ch) || { users: [] }).users).map(u => ({ label: displayName(u, server && server.id), value: u, av: u }))
    : s.kind === 'role' ? (server ? server.roles.filter(r => r.id !== server.id && !r.managed) : []).map(r => ({ label: r.name, value: r.id, color: r.color }))
    : (server ? server.channels.filter(c => c.kind !== 'category' && c.kind !== 'thread') : []).map(c => ({ label: (c.kind === 'voice' ? '' : '#') + c.name, value: c.id }));
  let chosen = new Set((s.options || []).filter(o => o.default).map(o => o.value));
  const txt = h('span.cs-ph');
  const paint = () => {
    const names = opts.filter(o => chosen.has(o.value)).map(o => o.label);
    txt.textContent = names.length ? names.join(', ') : (s.placeholder || 'Make a selection');
    txt.classList.toggle('dim', !names.length);
  };
  paint();
  const el = h('button.c-select', { disabled: s.disabled || disabled, onclick: () => {
    const multi = s.max > 1;
    const list = h('div.c-sel-list.scroll');
    const draw = () => {
      clear(list);
      for (const o of opts) {
        const on_ = chosen.has(o.value);
        list.append(h('button.c-opt' + (on_ ? '.on' : ''), { type: 'button', onclick: () => {
          if (multi) { if (on_) chosen.delete(o.value); else if (chosen.size < s.max) chosen.add(o.value); draw(); paint(); }
          else { chosen = new Set([o.value]); paint(); closePop(); clickComponent(m, s, [o.value], el); }
        } },
        o.av ? avatar(o.av, 20, { deco: false }) : o.emoji ? h('span.be', null, emojiGlyph(o.emoji)) : o.color ? h('i.role-dot', { style: { background: o.color } }) : null,
        h('span.c-opt-t', null, h('span', null, o.label), o.desc ? h('small', null, o.desc) : null),
        multi ? h('span.c-check', null, on_ ? icon('check', 'sm') : null) : null));
      }
    };
    draw();
    const done = multi ? h('button.btn.small.primary.c-done', { type: 'button', onclick: () => { if (chosen.size < s.min) { toast(`Pick at least ${s.min}`, true); return; } closePop(); clickComponent(m, s, [...chosen], el); } }, 'Done') : null;
    popover(el, h('div.c-sel-pop', { style: { width: el.offsetWidth + 'px' } }, list, done), { place: 'bottom-start' });
  } }, txt, icon('down', 'sm'));
  return el;
}

// ---------- context menu "Apps" ----------
export function appMenuItems(chId, type, target, anchor) {
  const list = menuCommands(chId, type);
  if (!list.length) return null;
  return { label: 'Apps', icon: 'bot', run: () => menu(anchor, list.map(c => ({ label: c.name, icon: c.app === 'suspense' ? 'sparkle' : 'bot', run: () => runInteraction({ kind: 'command', ch: chId, cmd: c.id, target }).catch(x => toast(x.message, true)) }))) };
}

// ---------- developer portal (user settings) ----------
export function developerPane() {
  if (S.me.guest) return h('div', null, h('h2', null, 'Developer'), h('div.empty-small', null, 'Save your account in Account to make apps.'));
  const wrap = h('div', null, h('div.pane-head', null, h('h2', null, 'Developer'), h('button.btn.small.primary', { onclick: () => newApp() }, icon('plus', 'sm'), 'New app')));
  const listEl = h('div.app-list');
  wrap.append(listEl, h('p.dim.small.dev-note', null, 'Bots connect to ', h('code', null, '/ws?token=Bot%20…'), ' or answer an HTTPS endpoint. REST lives under ', h('code', null, '/api'), ' with ', h('code', null, 'Authorization: Bot <token>'), '.'));
  const draw = async () => {
    const r = await api('GET', '/apps').catch(() => ({ apps: [] }));
    clear(listEl);
    if (!r.apps.length) listEl.append(h('div.empty-small', null, 'No apps yet'));
    for (const a of r.apps) listEl.append(h('button.app-row', { onclick: () => appEditor(a.id, draw) }, appIcon(a, 40), h('div.ar-t', null, h('b', null, a.name), h('small.dim', null, a.descr || `${a.servers} server${a.servers === 1 ? '' : 's'}`)), icon('right', 'sm')));
  };
  const newApp = () => formModal({ title: 'New app', fields: field('Name', h('input.input', { name: 'name', maxLength: 32, required: true })), cta: 'Create',
    submit: async (f, close) => { const r = await api('POST', '/apps', { name: f.name.value.trim() }); close(); draw(); showToken(r.token, true, () => appEditor(r.app.id, draw)); } });
  draw();
  return wrap;
}
const appIcon = (a, size) => {
  if (!a.avatar && S.users[a.bot]) return avatar(a.bot, size, { deco: false });
  const face = a.avatar ? h('div.face', null, h('img', { src: fileUrl(a.avatar), alt: '' }))
    : h('div.face', { style: { background: (S.users[a.bot] || {}).color || '#5b8def', fontSize: Math.round(size * 0.38) + 'px' } }, (a.name || '?').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase());
  return h('div.av', { style: { width: size + 'px', height: size + 'px' } }, face);
};
function showToken(token, fresh, then) {
  modal((close) => h('div.modal-col', null, h('div.modal-body', null, h('h2', null, fresh ? 'Your bot token' : 'New bot token'),
    h('p.lead', null, 'Copy it now. It won\'t be shown again, and anyone with it controls the bot.'),
    h('div.token-box', null, h('code', null, token), h('button.btn.small', { onclick: () => { copyText(token); toast('Copied'); } }, icon('copy', 'sm'), 'Copy'))),
    h('div.modal-foot', null, h('button.btn.primary', { onclick: close }, 'Done'))), { onClose: then });
}
async function appEditor(id, onChange) {
  let a = await api('GET', `/apps/${id}`);
  modal((close) => {
    const body = h('div.modal-body.app-ed');
    const draw = () => {
      clear(body);
      const name = h('input.input', { value: a.name, maxLength: 32 });
      const descr = h('textarea.input', { rows: 2, maxLength: 400 }, a.descr || '');
      const url = h('input.input', { value: a.url || '', placeholder: 'https://example.com/interactions' });
      const pic = h('button.app-pic', { type: 'button', title: 'Change picture', onclick: async () => {
        const [f] = await pickFile('image/*');
        if (!f) return;
        try { const up = await import('./api.js').then(A => A.upload(f)); a = await api('PATCH', `/apps/${a.id}`, { avatar: up.id }); draw(); onChange(); } catch (x) { toast(x.message, true); }
      } }, appIcon(a, 72), h('span', null, icon('edit', 'sm')));
      const save = async (patch, ok = 'Saved') => { try { a = { ...a, ...(await api('PATCH', `/apps/${a.id}`, patch)) }; toast(ok); onChange(); draw(); } catch (x) { toast(x.message, true); } };
      const intents = h('div.intent-list', null, INTENTS.map(([k, l, sub]) => row(l, sw(a.intents.includes(k), (v) => save({ intents: v ? [...a.intents, k] : a.intents.filter(x => x !== k) })), sub)));
      const perms = new Set(a.perms);
      const permBox = h('div.perm-chips', null, PERM_CHOICES.map(([k, l]) => h('button.chip' + (perms.has(k) ? '.on' : ''), { type: 'button', onclick: (e) => { perms.has(k) ? perms.delete(k) : perms.add(k); e.currentTarget.classList.toggle('on'); } }, l)));
      const invite = `${location.origin}/install/${a.id}`;
      body.append(
        h('div.app-ed-head', null, pic, h('div', null, h('h2', null, a.name), h('div.dim.small', null, `${a.servers} server${a.servers === 1 ? '' : 's'} · @${a.botName}`))),
        field('Name', name), field('Description', descr),
        h('div.pe-row', null, h('button.btn.small.primary', { onclick: () => save({ name: name.value.trim(), descr: descr.value.trim() }) }, 'Save')),
        h('h3', null, 'Install'),
        row('Public', sw(a.public, (v) => save({ public: v })), 'Anyone can add it and it shows in the app directory.'),
        field('Permissions it asks for', permBox),
        h('div.pe-row', null, h('button.btn.small', { onclick: () => save({ perms: [...perms] }) }, 'Save permissions'),
          h('button.btn.small', { onclick: () => { copyText(invite); toast('Install link copied'); } }, icon('link', 'sm'), 'Copy install link'),
          h('button.btn.small', { onclick: () => installModal(a.id) }, icon('plus', 'sm'), 'Add to a server')),
        h('h3', null, 'Bot'),
        h('div.pe-row', null, h('button.btn.small', { onclick: () => confirmModal('Reset token?', 'The old token stops working right away.', 'Reset', async () => { const r = await api('POST', `/apps/${a.id}/token`); showToken(r.token); }) }, 'Reset token'),
          h('button.btn.small', { onclick: () => { copyText(a.id); toast('App ID copied'); } }, 'Copy app ID')),
        h('div.dim.small', null, 'Gateway intents'), intents,
        field('Interactions endpoint', url, 'Leave empty to get interactions over the gateway. We send a signed ping first.'),
        h('div.pe-row', null, h('button.btn.small', { onclick: () => save({ url: url.value.trim() }, url.value.trim() ? 'Endpoint verified' : 'Saved') }, 'Save endpoint'),
          a.url ? h('button.btn.small', { onclick: () => { copyText(a.secret); toast('Signing secret copied'); } }, 'Copy signing secret') : null),
        h('h3', null, `Commands · ${a.commands.length}`),
        a.commands.length ? h('div.cmd-list', null, a.commands.map(c => h('div.cmd-li', null, h('code', null, c.type === 1 ? '/' + c.name : c.name), h('span.dim', null, c.type === 2 ? 'User menu' : c.type === 3 ? 'Message menu' : c.desc), c.opts.length ? h('span.dim.small', null, c.opts.map(o => o.required ? o.name : `[${o.name}]`).join(' ')) : null)))
          : h('div.dim.small', null, 'Register commands with ', h('code', null, `PUT /api/apps/${a.id}/commands`)),
        h('h3.danger-h', null, 'Danger zone'),
        h('button.btn.small.danger', { onclick: () => confirmModal(`Delete ${a.name}?`, 'The bot leaves every server and its commands disappear.', 'Delete app', async () => { await api('DELETE', `/apps/${a.id}`); close(); onChange(); }) }, 'Delete app'));
    };
    draw();
    return h('div.modal-col', null, body, h('div.modal-foot', null, h('button.btn.primary', { onclick: close }, 'Done')));
  }, { wide: true });
}

// ---------- installing ----------
export async function installModal(appId) {
  let a;
  try { a = await api('GET', `/apps/${appId}`); } catch (x) { toast(x.message, true); return; }
  const mine = [...S.servers.values()].filter(s => permsOf(s.id).has('manageServer'));
  let where = mine[0] ? mine[0].id : 'user';
  const perms = new Set(a.perms);
  modal((close) => {
    const err = h('div.err', { style: { display: 'none' } });
    const permBox = h('div.inst-perms');
    const drawPerms = () => {
      clear(permBox);
      if (where === 'user') { permBox.append(h('p.dim.small', null, 'Its commands work for you in any chat, including DMs. It can\'t read your messages.')); return; }
      const P = permsOf(where);
      permBox.append(h('div.dim.small', null, 'It will be able to'), PERM_CHOICES.filter(([k]) => a.perms.includes(k)).map(([k, l]) => {
        const allowed = P.has(k) || P.has('admin');
        return h('label.inst-perm' + (allowed ? '' : '.no'), null, h('input', { type: 'checkbox', checked: perms.has(k) && allowed, disabled: !allowed, onchange: (e) => e.target.checked ? perms.add(k) : perms.delete(k) }), h('span', null, l));
      }));
    };
    const picker = h('div.inst-where', null,
      mine.map(s => h('button.inst-opt' + (where === s.id ? '.on' : ''), { type: 'button', dataset: { v: s.id }, onclick: (e) => { where = s.id; picker.querySelectorAll('.inst-opt').forEach(b => b.classList.toggle('on', b.dataset.v === where)); drawPerms(); } }, h('span.inst-ic', null, s.icon ? h('img', { src: fileUrl(s.icon), alt: '' }) : s.name.slice(0, 1)), h('span', null, s.name))),
      h('button.inst-opt' + (where === 'user' ? '.on' : ''), { type: 'button', dataset: { v: 'user' }, onclick: () => { where = 'user'; picker.querySelectorAll('.inst-opt').forEach(b => b.classList.toggle('on', b.dataset.v === where)); drawPerms(); } }, h('span.inst-ic', null, icon('users', 'sm')), h('span', null, 'Just me (any chat)')));
    drawPerms();
    const btn = h('button.btn.primary', { onclick: async () => {
      btn.disabled = true; err.style.display = 'none';
      try {
        await api('POST', `/apps/${a.id}/install`, where === 'user' ? { user: true } : { sid: where, perms: [...perms] });
        cmdCache.clear();
        toast(`${a.name} added`);
        close();
      } catch (x) { err.textContent = x.message; err.style.display = 'block'; }
      finally { btn.disabled = false; }
    } }, 'Add app');
    return h('div.modal-col', null, h('div.modal-body.inst', null,
      h('div.inst-head', null, appIcon(a, 64), h('div', null, h('h2', null, a.name), h('div.dim.small', null, a.descr || 'No description'))),
      h('div.dim.small', null, 'Add to'), picker, permBox, err),
      h('div.modal-foot', null, h('button.btn.link', { onclick: close }, 'Cancel'), btn));
  });
}

// ---------- server integrations ----------
export function integrationsPane(s0) {
  const s = live(s0);
  const wrap = h('div', null, h('h2', null, 'Integrations'));
  const appsEl = h('div.app-list');
  const hooksEl = h('div.hook-list');
  const canHooks = permsOf(s.id).has('manageWebhooks');
  const drawApps = async () => {
    const r = await api('GET', `/servers/${s.id}/apps`).catch(() => ({ apps: [] }));
    clear(appsEl);
    if (!r.apps.length) appsEl.append(h('div.empty-small', null, 'No apps here yet'));
    for (const a of r.apps) appsEl.append(h('div.app-row.static', null, appIcon(a, 36), h('div.ar-t', null, h('b', null, a.name), h('small.dim', null, a.descr || '')),
      h('button.btn.small.danger', { onclick: () => confirmModal(`Remove ${a.name}?`, 'The bot leaves and its role is deleted.', 'Remove', async () => { await api('DELETE', `/servers/${s.id}/apps/${a.id}`); drawApps(); }) }, 'Remove')));
  };
  const drawHooks = async () => {
    if (!canHooks) return;
    const r = await api('GET', `/servers/${s.id}/webhooks`).catch(() => ({ webhooks: [] }));
    clear(hooksEl);
    if (!r.webhooks.length) hooksEl.append(h('div.empty-small', null, 'No webhooks'));
    for (const w of r.webhooks) {
      const c = live(s).channels.find(x => x.id === w.ch);
      hooksEl.append(h('div.app-row.static', null, asAvatar({ as: { name: w.name, avatar: w.avatar } }, 36), h('div.ar-t', null, h('b', null, w.name), h('small.dim', null, c ? '#' + c.name : 'Deleted channel', ' · made ', relTime(w.created))),
        h('button.btn.small', { onclick: () => { copyText(location.origin + w.url); toast('Webhook URL copied'); } }, icon('copy', 'sm'), 'Copy URL'),
        h('button.icon-btn', { title: 'Edit', onclick: () => hookEdit(s, w, drawHooks) }, icon('edit', 'sm')),
        h('button.icon-btn.danger', { title: 'Delete', onclick: () => confirmModal(`Delete ${w.name}?`, 'Anything posting to it will start failing.', 'Delete', async () => { await api('DELETE', `/webhooks/${w.id}`); drawHooks(); }) }, icon('trash', 'sm'))));
    }
  };
  wrap.append(h('div.pane-head', null, h('h3', null, 'Apps'), h('button.btn.small', { onclick: () => directoryModal(s.id) }, icon('compass', 'sm'), 'Browse apps')), appsEl);
  if (canHooks) {
    const texts = s.channels.filter(c => ['text', 'news', 'forum', 'media'].includes(c.kind));
    wrap.append(h('div.pane-head', null, h('h3', null, 'Webhooks'), h('button.btn.small', { onclick: () => {
      const ch = select(texts.map(c => [c.id, '#' + c.name]), texts[0] && texts[0].id);
      formModal({ title: 'New webhook', fields: [field('Name', h('input.input', { name: 'n', maxLength: 32, value: 'Webhook', required: true })), field('Channel', ch)], cta: 'Create',
        submit: async (f, close) => { const w = await api('POST', `/channels/${ch.value}/webhooks`, { name: f.n.value.trim() }); close(); drawHooks(); copyText(location.origin + w.url); toast('Created · URL copied'); } });
    } }, icon('plus', 'sm'), 'New webhook')), hooksEl, h('p.dim.small', null, 'POST JSON like ', h('code', null, '{"content":"hi","username":"CI"}'), ' to the URL. GitHub push events work as-is.'));
  }
  drawApps(); drawHooks();
  return wrap;
}
function hookEdit(s, w, done) {
  const texts = live(s).channels.filter(c => ['text', 'news', 'forum', 'media'].includes(c.kind));
  const ch = select(texts.map(c => [c.id, '#' + c.name]), w.ch);
  let pic = w.avatar;
  const picBtn = h('button.btn.small', { type: 'button', onclick: async () => { const [f] = await pickFile('image/*'); if (!f) return; const up = await import('./api.js').then(A => A.upload(f)); pic = up.id; picBtn.textContent = 'Picture set'; } }, 'Change picture');
  formModal({ title: 'Edit webhook', fields: [field('Name', h('input.input', { name: 'n', maxLength: 32, value: w.name })), field('Channel', ch), picBtn], cta: 'Save',
    submit: async (f, close) => { await api('PATCH', `/webhooks/${w.id}`, { name: f.n.value.trim(), ch: ch.value, avatar: pic }); close(); done(); } });
}

// ---------- directory ----------
export function directoryModal(sid) {
  modal((close) => {
    const q = h('input.input', { placeholder: 'Search apps', oninput: debounce(() => draw(), 200) });
    const list = h('div.dir-grid');
    const draw = async () => {
      const r = await api('GET', '/directory?q=' + encodeURIComponent(q.value.trim())).catch(() => ({ apps: [] }));
      clear(list);
      if (!r.apps.length) list.append(h('div.empty-small', null, 'Nothing found'));
      for (const a of r.apps) list.append(h('div.dir-card', null, h('div.dir-top', null, appIcon(a, 44), h('div', null, h('b', null, a.name), h('small.dim', null, `${a.servers} server${a.servers === 1 ? '' : 's'}`))),
        h('p', null, a.descr || 'No description'), h('button.btn.small.primary', { onclick: () => { close(); installModal(a.id); } }, 'Add')));
    };
    draw();
    return h('div.modal-col', null, h('div.modal-body', null, h('h2', null, 'Apps'), q, list), h('div.modal-foot', null, h('button.btn', { onclick: close }, 'Close')));
  }, { wide: true });
}

// ---------- bot voice playback ----------
const players = new Map();
export function syncBotAudio(myCh) {
  const want = new Map();
  if (myCh) for (const p of (S.voice.get(myCh) || new Map()).values()) if (p.playing) want.set(p.uid, p);
  for (const [uid, a] of players) if (!want.has(uid) || a.dataset.src !== want.get(uid).playing) { a.pause(); a.remove(); players.delete(uid); }
  for (const [uid, p] of want) {
    if (players.has(uid)) { players.get(uid).volume = Math.max(0, Math.min(1, (p.vol ?? 100) / 100)); continue; }
    const a = new Audio(p.playing);
    a.dataset.src = p.playing;
    a.loop = !!p.loop;
    a.volume = Math.max(0, Math.min(1, (p.vol ?? 100) / 100));
    const off = p.started ? (Date.now() - p.started) / 1000 : 0;
    a.addEventListener('loadedmetadata', () => { if (off > 0 && isFinite(a.duration)) a.currentTime = a.loop ? off % a.duration : Math.min(off, a.duration); });
    a.play().catch(() => {});
    players.set(uid, a);
  }
}
