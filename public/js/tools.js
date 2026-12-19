// Server settings → Tools: the built-in features run by the Suspense app.
import { h, icon, clear, toast } from './util.js';
import { api } from './api.js';
import { S } from './state.js';
import { formModal, menu } from './ui.js';
import { openPicker, emojiGlyph } from './pickers.js';

const live = (s) => S.servers.get(s.id) || s;
const field = (label, el, sub) => h('label.field', null, h('span', null, label), el, sub ? h('small.dim.f-sub', null, sub) : null);
const row = (label, ctl, sub) => h('div.row-set', null, h('span', null, label, sub ? h('small.dim', null, sub) : null), ctl);
const sel = (opts, val, onchange) => { const el = h('select.input.sel', { onchange: () => onchange && onchange(el.value) }); for (const [v, l] of opts) el.append(h('option', { value: String(v), selected: String(v) === String(val ?? '') }, l)); return el; };
const sw = (on_, set) => {
  const b = h('button.switch' + (on_ ? '.on' : ''), { type: 'button', role: 'switch', onclick: async (e) => {
    e.stopPropagation();
    const next = !b.classList.contains('on');
    b.classList.toggle('on', next);
    try { if (await set(next) === false) b.classList.toggle('on', !next); } catch (x) { b.classList.toggle('on', !next); toast(x.message, true); }
  } });
  return b;
};
const text = (s) => s.channels.filter(c => ['text', 'news'].includes(c.kind));
const chanOpts = (s, none = 'None', kinds = ['text', 'news']) => [['', none], ...s.channels.filter(c => kinds.includes(c.kind)).map(c => [c.id, (c.kind === 'voice' ? '' : c.kind === 'category' ? '' : '#') + c.name])];
const roleOpts = (s, none = 'None') => [['', none], ...s.roles.filter(r => r.id !== s.id && !r.managed).sort((a, b) => b.pos - a.pos).map(r => [r.id, r.name])];
function roleChips(s, chosen, onchange) {
  const set = new Set(chosen || []);
  const box = h('div.perm-chips');
  for (const r of s.roles.filter(r => r.id !== s.id && !r.managed).sort((a, b) => b.pos - a.pos)) {
    box.append(h('button.chip' + (set.has(r.id) ? '.on' : ''), { type: 'button', style: { '--rc': r.color || 'var(--text-3)' }, onclick: (e) => { set.has(r.id) ? set.delete(r.id) : set.add(r.id); e.currentTarget.classList.toggle('on'); onchange([...set]); } }, h('i.role-dot', { style: { background: r.color || 'var(--text-3)' } }), r.name));
  }
  if (!box.childElementCount) box.append(h('span.dim.small', null, 'No roles yet'));
  return box;
}
function chanChips(s, chosen, onchange) {
  const set = new Set(chosen || []);
  const box = h('div.perm-chips');
  for (const c of text(s)) box.append(h('button.chip' + (set.has(c.id) ? '.on' : ''), { type: 'button', onclick: (e) => { set.has(c.id) ? set.delete(c.id) : set.add(c.id); e.currentTarget.classList.toggle('on'); onchange([...set]); } }, '#' + c.name));
  return box;
}
function emojiBtn(val, set) {
  const b = h('button.emoji-pick', { type: 'button', onclick: () => openPicker(b, { emojiOnly: true, onEmoji: (v) => { set(v); clear(b); b.append(emojiGlyph(v)); } }) }, val ? emojiGlyph(val) : icon('smile', 'sm'));
  return b;
}

const TOOLS = [
  ['welcome', 'Welcome', 'Greets new members, hands out roles'],
  ['leveling', 'Leveling', 'XP for chatting, ranks, role rewards'],
  ['voicehub', 'Join to create', 'A voice channel that spawns private rooms'],
  ['tickets', 'Tickets', 'Private support channels with transcripts'],
  ['starboard', 'Starboard', 'Best messages get reposted'],
  ['logging', 'Logging', 'Edits, deletes, joins, mod actions'],
  ['counters', 'Counters', 'Channels that show live stats'],
  ['economy', 'Economy', 'Coins, dailies, a shop, gambling'],
  ['autoreply', 'Auto replies & tags', 'Answers keywords, saved snippets'],
  ['suggestions', 'Suggestions', 'Ideas with voting'],
  ['birthdays', 'Birthdays', 'Shout-outs and a birthday role'],
  ['feeds', 'Feeds', 'Posts from RSS and Atom feeds'],
  ['fun', 'Games', 'Trivia, tic-tac-toe, 8-ball, dice'],
];

export function toolsPane(s0) {
  const wrap = h('div.tools-pane', null, h('h2', null, 'Tools'));
  const list = h('div.tool-list');
  const panelsBox = h('div');
  let st = null;
  const open = new Set();
  wrap.append(list, h('h3', null, 'Role menus'), panelsBox);
  const s = () => live(s0);
  const put = async (k, body) => { st = await api('PUT', `/servers/${s().id}/tools/${k}`, body); return st; };
  const drawAll = () => { clear(list); for (const t of TOOLS) list.append(card(t)); drawPanels(); };
  const card = ([k, name, sub]) => {
    const t = st.tools[k];
    const el = h('div.tool-card' + (t.on ? '.on' : '') + (open.has(k) ? '.open' : ''), { dataset: { k } });
    const body = h('div.tool-body');
    const headEl = h('div.tool-head', { onclick: () => { if (!st.tools[k].on) return; open.has(k) ? open.delete(k) : open.add(k); el.classList.toggle('open'); if (open.has(k)) fill(); } },
      h('div.tool-t', null, h('b', null, name), h('small.dim', null, sub)),
      k === 'fun' ? null : h('span.tool-chev', null, icon('down', 'sm')),
      sw(t.on, async (v) => {
        await put(k, { on: v });
        el.classList.toggle('on', v);
        if (v && k !== 'fun') { open.add(k); el.classList.add('open'); fill(); }
        if (!v) { open.delete(k); el.classList.remove('open'); }
        toast(v ? `${name} on` : `${name} off`);
      }));
    const fill = () => { clear(body); const inner = h('div.tool-inner'); const build = EDITORS[k]; if (build) build(inner, st.tools[k].cfg, (cfg) => save(k, cfg), s(), st, refresh); body.append(inner); };
    const save = async (k2, cfg) => { try { await put(k2, { cfg }); toast('Saved'); } catch (x) { toast(x.message, true); } };
    const refresh = async () => { st = await api('GET', `/servers/${s().id}/tools`); fill(); };
    if (open.has(k) && t.on) fill();
    el.append(headEl, body);
    return el;
  };
  // ---------- role menus ----------
  const drawPanels = () => {
    clear(panelsBox);
    const l = h('div.app-list');
    for (const p of st.panels) {
      const c = s().channels.find(x => x.id === p.ch);
      l.append(h('div.app-row.static', null, h('span.tool-ic', null, icon(p.mode === 'select' ? 'menu' : p.mode === 'reactions' ? 'smile' : 'check', 'sm')),
        h('div.ar-t', null, h('b', null, p.title), h('small.dim', null, `${c ? '#' + c.name : 'deleted channel'} · ${p.roles.length} role${p.roles.length === 1 ? '' : 's'} · ${p.mode}`)),
        h('button.icon-btn.danger', { title: 'Delete', onclick: async () => { st = await api('DELETE', `/panels/${p.id}`); drawPanels(); } }, icon('trash', 'sm'))));
    }
    if (!st.panels.length) l.append(h('div.empty-small', null, 'No role menus'));
    panelsBox.append(l, h('button.btn.small', { onclick: () => panelModal(s(), (r) => { st = r; drawPanels(); }) }, icon('plus', 'sm'), 'New role menu'));
  };
  api('GET', `/servers/${s0.id}/tools`).then(r => { st = r; drawAll(); }).catch(x => wrap.append(h('p.err', null, x.message)));
  return wrap;
}

function panelModal(s, done) {
  const roles = [];
  const ch = sel(chanOpts(s, 'Pick a channel'), (text(s)[0] || {}).id);
  const mode = sel([['buttons', 'Buttons'], ['select', 'Dropdown'], ['reactions', 'Reactions']], 'buttons');
  let single = false;
  const list = h('div.panel-roles');
  const draw = () => {
    clear(list);
    roles.forEach((r, i) => list.append(h('div.pr-row', null, emojiBtn(r.emoji, (v) => { r.emoji = v; }), h('b', null, (s.roles.find(x => x.id === r.role) || {}).name),
      h('input.input.small', { value: r.label, placeholder: 'Label', oninput: (e) => { r.label = e.target.value; } }),
      h('button.icon-btn', { type: 'button', onclick: () => { roles.splice(i, 1); draw(); } }, icon('x', 'sm')))));
    const avail = s.roles.filter(r => r.id !== s.id && !r.managed && !roles.some(x => x.role === r.id));
    if (avail.length) { const add = h('button.btn.small', { type: 'button', onclick: () => menu(add, avail.map(r => ({ label: r.name, run: () => { roles.push({ role: r.id, label: r.name, emoji: null }); draw(); } }))) }, icon('plus', 'sm'), 'Add role'); list.append(add); }
  };
  draw();
  formModal({ title: 'New role menu', wide: true, fields: [
    field('Title', h('input.input', { name: 't', value: 'Pick your roles', maxLength: 100 })),
    field('Description', h('textarea.input', { name: 'd', rows: 2, maxLength: 500 })),
    h('div.pe-row', null, field('Channel', ch), field('Style', mode)),
    row('One role only', sw(false, (v) => { single = v; })),
    field('Roles', list),
  ], cta: 'Post', submit: async (f, close) => {
    const r = await api('POST', `/servers/${s.id}/panels`, { ch: ch.value, mode: mode.value, title: f.t.value, descr: f.d.value, single, roles });
    close(); done(r); toast('Role menu posted');
  } });
}

// a tiny list editor: rows of inputs with add/remove
function listEditor(items, cols, onchange, addLabel = 'Add') {
  const box = h('div.list-ed');
  const draw = () => {
    clear(box);
    items.forEach((it, i) => {
      const r = h('div.le-row');
      for (const c of cols) {
        if (c.type === 'select') r.append(sel(typeof c.opts === 'function' ? c.opts() : c.opts, it[c.k], (v) => { it[c.k] = c.num ? +v : v || null; onchange(); }));
        else if (c.type === 'emoji') r.append(emojiBtn(it[c.k], (v) => { it[c.k] = v; onchange(); }));
        else r.append(h('input.input.small' + (c.grow ? '.grow' : ''), { value: it[c.k] ?? '', type: c.num ? 'number' : 'text', placeholder: c.ph || '', style: c.w ? { width: c.w } : null, onchange: (e) => { it[c.k] = c.num ? +e.target.value : e.target.value; onchange(); } }));
      }
      r.append(h('button.icon-btn', { type: 'button', title: 'Remove', onclick: () => { items.splice(i, 1); draw(); onchange(); } }, icon('x', 'sm')));
      box.append(r);
    });
    box.append(h('button.btn.small', { type: 'button', onclick: () => { const blank = {}; for (const c of cols) blank[c.k] = c.def ?? (c.num ? 0 : ''); items.push(blank); draw(); } }, icon('plus', 'sm'), addLabel));
  };
  draw();
  return box;
}

const EDITORS = {
  welcome(el, c, save, s) {
    const cfg = { ch: null, msg: 'Welcome {user} to **{server}**!', card: true, roles: [], dm: '', leave: false, leaveCh: null, leaveMsg: '**{name}** left.', ...c };
    const go = () => save(cfg);
    el.append(
      field('Channel', sel(chanOpts(s, 'Don\'t post'), cfg.ch, (v) => { cfg.ch = v || null; go(); })),
      field('Message', h('textarea.input', { rows: 2, maxLength: 500, onchange: (e) => { cfg.msg = e.target.value; go(); } }, cfg.msg), '{user} {server} {count}'),
      row('Welcome card', sw(cfg.card !== false, (v) => { cfg.card = v; return go(); })),
      field('Give these roles', roleChips(s, cfg.roles, (v) => { cfg.roles = v; go(); })),
      field('DM new members', h('textarea.input', { rows: 2, maxLength: 1000, placeholder: 'Optional', onchange: (e) => { cfg.dm = e.target.value; go(); } }, cfg.dm || '')),
      row('Say when someone leaves', sw(cfg.leave, (v) => { cfg.leave = v; return go(); })),
      h('div.pe-row', null, sel(chanOpts(s, 'Channel'), cfg.leaveCh, (v) => { cfg.leaveCh = v || null; go(); }), h('input.input.grow', { value: cfg.leaveMsg, maxLength: 300, onchange: (e) => { cfg.leaveMsg = e.target.value; go(); } })));
  },
  leveling(el, c, save, s) {
    const cfg = { announce: 'here', msg: 'GG {user}, you reached level {level}!', noxp: [], rewards: [], ...c };
    const go = () => save(cfg);
    el.append(
      field('Level-up message goes to', sel([['here', 'Where they leveled up'], ['off', 'Nowhere'], ...text(s).map(x => [x.id, '#' + x.name])], cfg.announce, (v) => { cfg.announce = v; go(); })),
      field('Message', h('input.input', { value: cfg.msg, maxLength: 300, onchange: (e) => { cfg.msg = e.target.value; go(); } }), '{user} {level}'),
      field('No XP in', chanChips(s, cfg.noxp, (v) => { cfg.noxp = v; go(); })),
      field('Role rewards', listEditor(cfg.rewards, [{ k: 'level', num: true, ph: 'Level', w: '80px', def: 5 }, { k: 'role', type: 'select', opts: () => roleOpts(s, 'Pick a role') }], go, 'Add reward')),
      h('button.btn.small', { onclick: () => leaderboard(s) }, icon('chart', 'sm'), 'Leaderboard'));
  },
  voicehub(el, c, save, s) {
    const cfg = { name: '{user}\'s room', ...c };
    const hub = s.channels.find(x => x.id === cfg.hub);
    el.append(h('div.dim.small', null, hub ? `Joining 🔊 ${hub.name} makes a room` : 'Hub channel missing. Turn it off and on.'),
      field('Room name', h('input.input', { value: cfg.name, maxLength: 40, onchange: (e) => { cfg.name = e.target.value; save(cfg); } }), '{user}'));
  },
  tickets(el, c, save, s) {
    const cfg = { cat: null, staff: [], log: null, msg: '', ...c };
    const go = () => save(cfg);
    const where = sel(chanOpts(s, 'Pick a channel'), (text(s)[0] || {}).id);
    el.append(
      field('Staff', roleChips(s, cfg.staff, (v) => { cfg.staff = v; go(); })),
      h('div.pe-row', null, field('Category', sel(chanOpts(s, 'None', ['category']), cfg.cat, (v) => { cfg.cat = v || null; go(); })), field('Transcripts go to', sel(chanOpts(s, 'Nowhere'), cfg.log, (v) => { cfg.log = v || null; go(); }))),
      field('Panel text', h('input.input', { value: cfg.msg, maxLength: 500, placeholder: 'Open a ticket and the staff will get back to you privately.', onchange: (e) => { cfg.msg = e.target.value; go(); } })),
      h('div.pe-row', null, where, h('button.btn.small.primary', { onclick: () => api('POST', `/servers/${s.id}/ticketpanel`, { ch: where.value }).then(() => toast('Panel posted')).catch(x => toast(x.message, true)) }, 'Post panel')));
  },
  starboard(el, c, save, s) {
    const cfg = { ch: null, emoji: '⭐', min: 3, self: false, ...c };
    const go = () => save(cfg);
    el.append(
      h('div.pe-row', null, field('Channel', sel(chanOpts(s, 'Pick a channel'), cfg.ch, (v) => { cfg.ch = v || null; go(); })), field('Emoji', emojiBtn(cfg.emoji, (v) => { cfg.emoji = v; go(); })),
        field('Needs', h('input.input.num', { type: 'number', min: 1, max: 50, value: cfg.min, onchange: (e) => { cfg.min = +e.target.value; go(); } }))),
      row('Count the author\'s own star', sw(cfg.self, (v) => { cfg.self = v; return go(); })));
  },
  logging(el, c, save, s) {
    const cfg = { ch: null, cats: { msgs: true, members: true, roles: true, channels: true, server: true, mod: true, voice: false }, ...c };
    const go = () => save(cfg);
    el.append(field('Channel', sel(chanOpts(s, 'Pick a channel'), cfg.ch, (v) => { cfg.ch = v || null; go(); })),
      [['msgs', 'Edited and deleted messages'], ['members', 'Joins and leaves'], ['mod', 'Moderation'], ['roles', 'Roles'], ['channels', 'Channels'], ['server', 'Server settings'], ['voice', 'Voice']].map(([k, l]) => row(l, sw(!!cfg.cats[k], (v) => { cfg.cats[k] = v; return go(); }))));
  },
  counters(el, c, save, s, st, refresh) {
    const items = (c.items || []);
    const KINDS = [['members', 'Members'], ['humans', 'Humans'], ['bots', 'Bots'], ['online', 'Online'], ['channels', 'Channels'], ['roles', 'Roles']];
    const l = h('div.app-list');
    for (const it of items) { const ch = s.channels.find(x => x.id === it.ch); if (ch) l.append(h('div.app-row.static', null, h('span.tool-ic', null, icon('chart', 'sm')), h('div.ar-t', null, h('b', null, ch.name), h('small.dim', null, KINDS.find(k => k[0] === it.kind)[1])))); }
    if (!items.length) l.append(h('div.empty-small', null, 'No counters yet'));
    const kind = sel(KINDS, 'members');
    el.append(l, h('div.pe-row', null, kind, h('button.btn.small', { onclick: () => api('POST', `/servers/${s.id}/counters`, { kind: kind.value }).then(refresh).catch(x => toast(x.message, true)) }, icon('plus', 'sm'), 'Add counter')),
      h('small.dim', null, 'Delete a counter by deleting its channel.'));
  },
  economy(el, c, save, s) {
    const cfg = { name: 'coins', emoji: '🪙', daily: 100, shop: [], ...c };
    const go = () => save(cfg);
    el.append(h('div.pe-row', null,
      field('Currency', h('input.input', { value: cfg.name, maxLength: 20, onchange: (e) => { cfg.name = e.target.value; go(); } })),
      field('Emoji', emojiBtn(cfg.emoji, (v) => { cfg.emoji = v; go(); })),
      field('Daily', h('input.input.num', { type: 'number', min: 1, value: cfg.daily, onchange: (e) => { cfg.daily = +e.target.value; go(); } }))),
      field('Shop', listEditor(cfg.shop, [{ k: 'name', ph: 'Item', grow: true }, { k: 'price', num: true, ph: 'Price', w: '90px', def: 100 }, { k: 'role', type: 'select', opts: () => roleOpts(s, 'No role') }], go, 'Add item')));
  },
  autoreply(el, c, save, s, st, refresh) {
    const cfg = { items: [], ...c };
    const go = () => save(cfg);
    el.append(field('Auto replies', listEditor(cfg.items, [{ k: 'trigger', ph: 'When someone says', grow: true }, { k: 'match', type: 'select', opts: [['contains', 'Contains'], ['starts', 'Starts with'], ['exact', 'Exactly']], def: 'contains' }, { k: 'reply', ph: 'Reply with', grow: true }, { k: 'react', type: 'emoji' }], go, 'Add reply')));
    const tags = h('div.app-list');
    for (const t of st.tags) tags.append(h('div.app-row.static', null, h('code', null, t.name), h('div.ar-t', null, h('small.dim', null, t.body.slice(0, 80))), h('span.dim.small', null, `${t.uses} uses`),
      h('button.icon-btn.danger', { title: 'Delete', onclick: () => api('DELETE', `/servers/${s.id}/tags/${t.name}`).then(refresh) }, icon('trash', 'sm'))));
    el.append(h('h4', null, 'Tags'), tags, h('button.btn.small', { onclick: () => formModal({ title: 'New tag', fields: [field('Name', h('input.input', { name: 'n', maxLength: 32, placeholder: 'rules' })), field('Text', h('textarea.input', { name: 'b', rows: 4, maxLength: 2000 }))], cta: 'Save',
      submit: async (f, close) => { await api('PUT', `/servers/${s.id}/tags/${encodeURIComponent(f.n.value.trim().toLowerCase())}`, { body: f.b.value }); close(); refresh(); } }) }, icon('plus', 'sm'), 'New tag'));
  },
  suggestions(el, c, save, s) {
    el.append(field('Post suggestions in', sel(chanOpts(s, 'Wherever /suggest is used'), c.ch, (v) => save({ ch: v || null }))));
  },
  birthdays(el, c, save, s) {
    const cfg = { ch: null, role: null, msg: 'Happy birthday {user}! 🎂', ...c };
    const go = () => save(cfg);
    el.append(h('div.pe-row', null, field('Channel', sel(chanOpts(s, 'Don\'t post'), cfg.ch, (v) => { cfg.ch = v || null; go(); })), field('Role for the day', sel(roleOpts(s), cfg.role, (v) => { cfg.role = v || null; go(); }))),
      field('Message', h('input.input', { value: cfg.msg, maxLength: 300, onchange: (e) => { cfg.msg = e.target.value; go(); } }), '{user}'));
  },
  feeds(el, c, save, s) {
    const cfg = { items: [], ...c };
    el.append(listEditor(cfg.items, [{ k: 'url', ph: 'https://example.com/feed.xml', grow: true }, { k: 'ch', type: 'select', opts: () => chanOpts(s, 'Channel') }, { k: 'label', ph: 'Name', w: '110px' }], () => save(cfg), 'Add feed'),
      h('small.dim', null, 'Checked every 10 minutes.'));
  },
};

async function leaderboard(s) {
  const { modal } = await import('./ui.js');
  const { avatar } = await import('./ui.js');
  const r = await api('GET', `/servers/${s.id}/levels`);
  Object.assign(S.users, Object.fromEntries(Object.entries(r.users || {}).filter(([k]) => !S.users[k])));
  modal((close) => h('div.modal-col', null, h('div.modal-body', null, h('h2', null, 'Leaderboard'),
    h('div.card-board.flat', null, r.rows.length ? r.rows.map((x, i) => h('div.cb-row' + (i < 3 ? '.top' + (i + 1) : ''), null, h('span.cb-n', null, i + 1), avatar(x.uid, 26, { deco: false }), h('span.cb-name', null, (S.users[x.uid] || {}).display || 'Someone'), h('span.cb-sub', null, `${x.msgs} msgs`), h('b.cb-v', null, 'Lv ' + x.lvl))) : h('div.empty-small', null, 'Nobody yet'))),
    h('div.modal-foot', null, h('button.btn', { onclick: close }, 'Close'))));
}
