// Server UI: channel + category creation, channel settings and permission
// overrides, server settings (overview, roles, members, emoji, invites, rules
// and onboarding, insights, template), events, forum view, discovery,
// templates, onboarding + welcome screens, announcement follows.
import { h, icon, clear, toast, copyText, relTime, fullDate } from './util.js';
import { api, upload, fileUrl, emojiUrl } from './api.js';
import { S, user, displayName, apply, can, permsOf, rolesOf, nameStyle, myRids } from './state.js';
import { modal, formModal, confirmModal, avatar, pickFile, menu, popover, closePop, serverIcon, profileCard, lightbox } from './ui.js';
import { openPicker, emojiGlyph } from './pickers.js';
import { PERMS, LABEL, CHANNEL_PERMS, parse } from './perms.js';
import { render } from './markdown.js';
import { playSoundLocal } from './voice.js';
import * as MOD from './mod.js';
import * as AP from './apps.js';
import * as TL from './tools.js';

export const KIND_ICON = { text: 'hash', news: 'megaphone', forum: 'forum', media: 'image', voice: 'voice', stage: 'stage', category: 'folder', thread: 'thread' };
const KIND_NAME = { text: 'Text', news: 'Announce', forum: 'Forum', media: 'Media', voice: 'Voice', stage: 'Stage' };
const SWATCH = ['#ff5a36', '#f59e0b', '#eab308', '#34c06b', '#14b8a6', '#22d3ee', '#3b82f6', '#6366f1', '#a855f7', '#ec4899', '#f43f5e', '#94a3b8'];
const SLOW = [[0, 'Off'], [5, '5s'], [10, '10s'], [15, '15s'], [30, '30s'], [60, '1m'], [120, '2m'], [300, '5m'], [600, '10m'], [900, '15m'], [1800, '30m'], [3600, '1h'], [7200, '2h'], [21600, '6h']];
const live = (s) => S.servers.get(s.id) || s;
const badge = (s, size) => h('span.srv-badge', { style: { width: size + 'px', height: size + 'px', fontSize: Math.round(size * 0.34) + 'px', '--tc': s.tagcolor || 'var(--text-3)' } }, serverIcon(s, size));

function sw(on, set) {
  const b = h('button.switch' + (on ? '.on' : ''), { type: 'button', role: 'switch', onclick: async () => {
    const next = !b.classList.contains('on');
    b.classList.toggle('on', next);
    try { if (await set(next) === false) b.classList.toggle('on', !next); } catch (x) { b.classList.toggle('on', !next); toast(x.message, true); }
  } });
  return b;
}
const row = (label, ctl, sub) => h('div.row-set', null, h('span', null, label, sub ? h('small.dim', null, sub) : null), ctl);
const select = (opts, val, onchange) => {
  const el = h('select.input.sel', { onchange: () => onchange(el.value) });
  for (const [v, l] of opts) el.append(h('option', { value: String(v), selected: String(v) === String(val) }, l));
  return el;
};
function imagePick(current, label, wide) {
  let id = current;
  const pic = h('button.pic' + (wide ? '.wide-pic' : ''), { type: 'button', title: label });
  const show = (src) => { clear(pic); pic.append(src ? h('img', { src }) : icon('upload')); };
  show(current ? fileUrl(current) : null);
  pic.onclick = async () => {
    const [f] = await pickFile('image/png,image/jpeg,image/gif,image/webp');
    if (!f) return;
    if (f.size > 8 * 1024 * 1024) return toast('Images are capped at 8 MB', true);
    show(URL.createObjectURL(f));
    try { id = (await upload(f)).id; } catch (x) { toast(x.message, true); }
  };
  const el = h('div.uploader', null, pic, h('div', null, h('b', null, label), current ? h('button.btn.link', { type: 'button', onclick: () => { id = null; show(null); } }, 'Remove') : null));
  return { el, get: () => id };
}
function emojiButton(value, onPick, cls = '') {
  const b = h('button.emoji-btn' + cls, { type: 'button', title: 'Pick an emoji' });
  const draw = (v) => { clear(b); b.append(v ? emojiGlyph(v) : icon('smile', 'sm')); };
  draw(value);
  b.onclick = () => openPicker(b, { emojiOnly: true, place: 'bottom-start', onEmoji: (v) => { draw(v); onPick(v); } });
  return b;
}
function settingsShell(close, tabs, start, panes, foot) {
  let tab = tabs.some(t => t[0] === start) ? start : tabs[0][0];
  const nav = h('nav'), pane = h('div.pane');
  const draw = () => {
    nav.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    clear(pane);
    const inner = panes[tab]();
    inner.classList.add('view-enter');
    pane.append(inner);
  };
  for (const t of tabs) {
    if (t === '-') { nav.append(h('hr')); continue; }
    const [k, label, danger, run] = t;
    nav.append(h('button' + (danger ? '.danger' : ''), { dataset: run ? {} : { tab: k }, onclick: () => { if (run) return run(); tab = k; draw(); } }, label));
  }
  draw();
  return { el: h('div', null, h('div.settings', null, nav, pane), h('div.modal-foot', { style: { borderTop: '1px solid var(--line-soft)' } }, foot || null, h('button.btn', { onclick: close }, 'Done'))), redraw: draw };
}

// ---------- create ----------
export function createChannel(s, kind = 'text', navigate, cat) {
  const cats = live(s).channels.filter(c => c.kind === 'category');
  let k = kind === 'voice' ? 'voice' : kind;
  const name = h('input.input', { maxLength: 40, required: true, placeholder: 'new-channel' });
  const kinds = h('div.kind-pick');
  const drawKinds = () => {
    clear(kinds);
    for (const id of ['text', 'voice', 'stage', 'news', 'forum', 'media']) kinds.append(h('button.kind' + (k === id ? '.on' : ''), { type: 'button', onclick: () => { k = id; name.placeholder = id === 'voice' ? 'Hangout' : id === 'stage' ? 'Town hall' : 'new-channel'; drawKinds(); } }, icon(KIND_ICON[id]), h('span', null, KIND_NAME[id])));
  };
  drawKinds();
  let priv = false;
  const catSel = h('select.input.sel');
  catSel.append(h('option', { value: '' }, 'No category'));
  for (const c of cats) catSel.append(h('option', { value: c.id, selected: c.id === (cat || (cats[0] && kind !== 'voice' && kind !== 'stage' ? cats[0].id : cats.find(x => /voice/i.test(x.name))?.id)) }, c.name));
  formModal({
    title: 'Create channel',
    fields: [kinds, h('label.field', null, h('span', null, 'Name'), name), cats.length ? h('label.field', null, h('span', null, 'Category'), catSel) : null,
      row('Private', sw(false, (v) => { priv = v; }))],
    cta: 'Create',
    submit: async (f, close) => {
      const c = await api('POST', `/servers/${s.id}/channels`, { name: name.value, kind: k, cat: catSel.value || null, private: priv });
      close();
      setTimeout(() => navigate(`/s/${s.id}/${c.id}`), 60);
    },
  });
}

export function createCategory(s) {
  const name = h('input.input', { maxLength: 40, required: true, placeholder: 'New category' });
  let priv = false;
  formModal({ title: 'Create category', fields: [h('label.field', null, h('span', null, 'Name'), name), row('Private', sw(false, (v) => { priv = v; }))], cta: 'Create',
    submit: async (f, close) => { await api('POST', `/servers/${s.id}/channels`, { name: name.value, kind: 'category', private: priv }); close(); } });
}

// ---------- invites ----------
export async function invite(s) {
  const ages = [[1800, '30 minutes'], [3600, '1 hour'], [21600, '6 hours'], [43200, '12 hours'], [86400, '1 day'], [604800, '7 days'], [0, 'Never']];
  const uses = [[0, 'No limit'], [1, '1 use'], [5, '5 uses'], [10, '10 uses'], [25, '25 uses'], [50, '50 uses'], [100, '100 uses']];
  let res;
  try { res = await api('POST', `/servers/${s.id}/invites`, {}); } catch (x) { return toast(x.message, true); }
  modal((close) => {
    const link = (c) => `${location.origin}/invite/${c}`;
    const inp = h('input.input', { value: link(res.code), readOnly: true, onfocus: (e) => e.target.select() });
    const note = h('p.dim.small', null, res.expires ? `Expires ${relTime(res.expires).replace(/ ago$/, '')}` : '');
    const fix = () => { note.textContent = res.expires ? `Expires ${fullDate(res.expires)}${res.maxUses ? ` · ${res.maxUses} use${res.maxUses > 1 ? 's' : ''}` : ''}` : (res.maxUses ? `${res.maxUses} uses` : 'Never expires'); };
    fix();
    let age = 604800, max = 0;
    const regen = async () => { try { res = await api('POST', `/servers/${s.id}/invites`, { maxAge: age, maxUses: max }); inp.value = link(res.code); fix(); inp.classList.remove('flash-in'); void inp.offsetWidth; inp.classList.add('flash-in'); } catch (x) { toast(x.message, true); } };
    const opts = h('div.invite-opts.collapsed', null,
      h('label.field', null, h('span', null, 'Expire after'), select(ages, age, (v) => { age = +v; regen(); })),
      h('label.field', null, h('span', null, 'Max uses'), select(uses, max, (v) => { max = +v; regen(); })));
    const sv = live(s);
    return h('div', null,
      h('div.modal-body', null, h('h2', null, `Invite to ${s.name}`),
        h('div.invite-row', null, inp, h('button.btn.primary', { onclick: () => { copyText(inp.value); toast('Copied'); } }, 'Copy')), note,
        sv.vanity ? h('div.vanity-row', null, h('span.dim', null, 'Vanity link'), h('button.btn.link', { onclick: () => { copyText(link(sv.vanity)); toast('Copied'); } }, link(sv.vanity))) : null,
        opts),
      h('div.modal-foot', null, h('button.btn.link.left', { onclick: (e) => { opts.classList.toggle('collapsed'); e.currentTarget.textContent = opts.classList.contains('collapsed') ? 'Edit link' : 'Hide options'; } }, 'Edit link'), h('button.btn', { onclick: close }, 'Done')));
  });
}

// ---------- channel settings ----------
export function channelSettings(c0, start = 'overview') {
  const s = S.servers.get(c0.sid);
  const C = () => S.channels.get(c0.id) || c0;
  const isThread = c0.kind === 'thread';
  modal((close) => {
    const tabs = [['overview', 'Overview']];
    if (!isThread && can(s.id, 'manageRoles', c0.id)) tabs.push(['perms', 'Permissions']);
    if (c0.kind === 'forum' || c0.kind === 'media') tabs.push(['tags', 'Tags']);
    tabs.push('-', ['del', `Delete ${isThread ? 'thread' : c0.kind === 'category' ? 'category' : 'channel'}`, true, () => {
      close();
      confirmModal(`Delete ${c0.kind === 'category' ? c0.name : (c0.kind === 'voice' || c0.kind === 'stage' ? '' : '#') + c0.name}`, c0.kind === 'category' ? 'Its channels stay, without a category.' : 'Its messages go with it.', 'Delete', () => api('DELETE', `/channels/${c0.id}`));
    }]);
    const overview = () => {
      const c = C();
      const name = h('input.input', { value: c.name, maxLength: 40 });
      const topic = h('textarea.input', { rows: c.kind === 'forum' || c.kind === 'media' ? 4 : 2, maxLength: 1024 }, c.topic || '');
      const err = h('div.err');
      const save = async (patch) => { try { await api('PATCH', `/channels/${c.id}`, patch); } catch (x) { toast(x.message, true); } };
      const wrap = h('div', null, h('h2', null, isThread ? 'Thread' : c.kind === 'category' ? 'Category' : 'Channel'),
        h('label.field', null, h('span', null, 'Name'), name));
      if (!['voice', 'stage', 'category'].includes(c.kind) && !isThread) wrap.append(h('label.field', null, h('span', null, c.kind === 'forum' || c.kind === 'media' ? 'Post guidelines' : 'Topic'), topic));
      wrap.append(err, h('button.btn.primary', { onclick: async () => { err.textContent = ''; try { await api('PATCH', `/channels/${c.id}`, { name: name.value, ...(c.kind !== 'voice' && c.kind !== 'category' && !isThread ? { topic: topic.value } : {}) }); toast('Saved'); } catch (x) { err.textContent = x.message; } } }, 'Save'));
      if (['text', 'news', 'forum', 'media'].includes(c.kind)) {
        wrap.append(h('div.set-group', null,
          row('Slowmode', select(SLOW, c.slow || 0, (v) => save({ slow: +v }))),
          row('Age-restricted', sw(!!c.nsfw, (v) => save({ nsfw: v }))),
          ['text', 'news'].includes(c.kind) ? row('Announcement channel', sw(c.kind === 'news', (v) => save({ kind: v ? 'news' : 'text' }))) : null));
      }
      if (isThread) wrap.append(h('div.set-group', null, row('Closed', sw(!!c.archived, (v) => save({ archived: v })))));
      return wrap;
    };
    const perms = () => permEditor(s, C);
    const tags = () => tagEditor(C);
    const shell = settingsShell(close, tabs, start, { overview, perms, tags });
    return shell.el;
  }, { wide: true, xl: true });
}

function permEditor(s, C) {
  const wrap = h('div.perm-ed');
  let sel = { t: 'role', id: s.id };
  const draw = () => {
    clear(wrap);
    const c = C();
    const sv = live(s);
    const own = c.ow || (c.cat && (S.channels.get(c.cat) || {}).ow) || [];
    const synced = !c.ow && c.cat;
    const list = h('div.ow-list');
    const entries = [{ t: 'role', id: s.id }, ...own.filter(o => !(o.t === 'role' && o.id === s.id))];
    for (const o of entries) {
      const r = o.t === 'role' ? sv.roles.find(x => x.id === o.id) : null;
      const label = o.t === 'role' ? (r ? r.name : 'deleted role') : displayName(o.id, s.id);
      list.append(h('button.ow' + (sel.t === o.t && sel.id === o.id ? '.on' : ''), { onclick: () => { sel = { t: o.t, id: o.id }; draw(); } },
        o.t === 'role' ? h('i.role-dot', { style: { background: (r && r.color) || 'var(--text-3)' } }) : avatar(o.id, 18), h('span', null, label)));
    }
    const add = h('button.btn.small.ghost', { onclick: () => {
      const items = [];
      for (const r of sv.roles) if (r.id !== s.id && !own.some(o => o.id === r.id)) items.push({ label: r.name, icon: 'shield', run: () => { sel = { t: 'role', id: r.id }; put(sel, '', '').then(draw); } });
      for (const u of sv.members.slice(0, 40)) if (!own.some(o => o.id === u)) items.push({ label: displayName(u, s.id), icon: 'users', run: () => { sel = { t: 'member', id: u }; put(sel, '', '').then(draw); } });
      if (!items.length) return toast('Everyone already has an entry');
      menu(add, items, { place: 'bottom-start' });
    } }, icon('plus', 'sm'), 'Add role or member');
    const cur = own.find(o => o.t === sel.t && o.id === sel.id) || { allow: '', deny: '' };
    const allow = parse(cur.allow), deny = parse(cur.deny);
    const grid = h('div.perm-grid');
    for (const [group, items] of PERMS) {
      const its = items.filter(([k]) => CHANNEL_PERMS.includes(k) && (c.kind !== 'voice' && c.kind !== 'stage' || !['send', 'sendThreads', 'createThreads', 'polls', 'voiceMsgs', 'manageThreads'].includes(k)) && (c.kind === 'voice' || c.kind === 'stage' || c.kind === 'category' || !['connect', 'speak', 'video', 'vad', 'priority', 'muteMembers', 'deafenMembers', 'moveMembers', 'soundboard'].includes(k)));
      if (!its.length) continue;
      grid.append(h('div.perm-group', null, group));
      for (const [k, label] of its) {
        const state = allow.has(k) ? 1 : deny.has(k) ? -1 : 0;
        const tri = h('div.tri', { dataset: { s: String(state) } },
          h('button.no', { title: 'Deny', onclick: () => setP(k, -1) }, icon('x', 'sm')),
          h('button.mid', { title: 'Inherit', onclick: () => setP(k, 0) }, icon('slash', 'sm')),
          h('button.yes', { title: 'Allow', onclick: () => setP(k, 1) }, icon('check', 'sm')));
        grid.append(h('div.perm-row', null, h('span', null, label), tri));
      }
    }
    const setP = async (k, v) => {
      allow.delete(k); deny.delete(k);
      if (v === 1) allow.add(k); if (v === -1) deny.add(k);
      await put(sel, [...allow].join(','), [...deny].join(','));
      draw();
    };
    const head = h('div.perm-head', null, h('b', null, sel.t === 'role' ? (sv.roles.find(r => r.id === sel.id) || {}).name : displayName(sel.id, s.id)),
      sel.id !== s.id ? h('button.btn.link.small', { onclick: async () => { await put(sel, '', '', true); sel = { t: 'role', id: s.id }; draw(); } }, 'Remove') : null);
    wrap.append(h('h2', null, 'Permissions'),
      synced ? h('div.note', null, icon('link', 'sm'), `Synced with ${(S.channels.get(c.cat) || {}).name || 'its category'}`) : c.cat ? h('div.note', null, h('span', null, 'Not synced with its category'), h('button.btn.small', { onclick: async () => { await api('POST', `/channels/${c.id}/sync`); setTimeout(draw, 120); } }, 'Sync now')) : null,
      h('div.perm-cols', null, h('div', null, list, add), h('div', null, head, grid)));
  };
  const put = async (o, allow, deny, remove) => {
    try { await api('PUT', `/channels/${C().id}/overrides`, { t: o.t, id: o.id, allow, deny, remove }); await new Promise(r => setTimeout(r, 80)); }
    catch (x) { toast(x.message, true); }
  };
  draw();
  return wrap;
}

function tagEditor(C) {
  const wrap = h('div');
  let tags = (C().tags || []).map(t => ({ ...t }));
  const list = h('div.tag-list');
  const draw = () => {
    clear(list);
    tags.forEach((t, i) => list.append(h('div.tag-edit', null,
      emojiButton(t.emoji, (v) => { t.emoji = v; }),
      h('input.input', { value: t.name, maxLength: 20, oninput: (e) => { t.name = e.target.value; } }),
      h('label.check', { title: 'Only moderators can apply it' }, h('input', { type: 'checkbox', checked: !!t.mod, onchange: (e) => { t.mod = e.target.checked; } }), 'Mods only'),
      h('button.icon-btn', { onclick: () => { tags.splice(i, 1); draw(); } }, icon('trash', 'sm')))));
  };
  draw();
  wrap.append(h('h2', null, 'Tags'), list,
    h('div.row-btns', null, h('button.btn', { onclick: () => { if (tags.length >= 20) return; tags.push({ name: '', emoji: null }); draw(); list.lastChild?.querySelector('input.input')?.focus(); } }, icon('plus', 'sm'), 'Add tag'),
      h('button.btn.primary', { onclick: async () => { try { await api('PATCH', `/channels/${C().id}`, { tags: tags.filter(t => t.name.trim()) }); toast('Saved'); } catch (x) { toast(x.message, true); } } }, 'Save tags')));
  return wrap;
}

export function moveToMenu(anchor, s, c) {
  const cats = live(s).channels.filter(x => x.kind === 'category' && x.id !== c.cat);
  const items = [c.cat ? { label: 'No category', icon: 'x', run: () => moveTo(s, c, null) } : null, ...cats.map(k => ({ label: k.name, icon: 'folder', run: () => moveTo(s, c, k.id) }))];
  if (!items.filter(Boolean).length) return toast('No other categories');
  menu(anchor, items, { place: 'right-start' });
}
export async function moveTo(s, c, cat, beforeId) {
  const list = live(s).channels.filter(x => x.kind !== 'thread').map(x => ({ id: x.id, cat: x.cat || null, kind: x.kind }));
  const i = list.findIndex(x => x.id === c.id);
  const [it] = list.splice(i, 1);
  it.cat = c.kind === 'category' ? null : cat;
  let at = beforeId ? list.findIndex(x => x.id === beforeId) : -1;
  if (at < 0) {
    // drop at the end of the category (or the end of the uncategorized block)
    const idx = list.map((x, j) => [x, j]).filter(([x]) => (cat ? x.cat === cat || x.id === cat : !x.cat && x.kind !== 'category'));
    at = idx.length ? idx[idx.length - 1][1] + 1 : (cat ? list.length : 0);
  }
  list.splice(at, 0, it);
  try { await api('PUT', `/servers/${s.id}/layout`, { items: list }); } catch (x) { toast(x.message, true); }
}

// ---------- server settings ----------
export function serverSettings(s0, navigate, start = 'overview') {
  const s = S.servers.get(s0.id) || s0;
  const P = permsOf(s.id);
  const owner = s.owner === S.me.id;
  modal((close) => {
    const tabs = [];
    if (P.has('manageServer')) tabs.push(['overview', 'Overview']);
    if (P.has('manageRoles')) tabs.push(['roles', 'Roles']);
    tabs.push(['emoji', 'Emoji'], ['sounds', 'Soundboard']);
    if (P.has('manageRoles') || P.has('kick') || P.has('ban') || P.has('timeout') || P.has('manageNicks')) tabs.push(['members', 'Members']);
    if (P.has('manageServer')) tabs.push(['invites', 'Invites'], ['rules', 'Rules & onboarding'], ['template', 'Template']);
    if (P.has('viewInsights')) tabs.push(['insights', 'Insights']);
    if (P.has('manageServer')) tabs.push('-', ['tools', 'Tools'], ['integrations', 'Integrations']);
    else if (P.has('manageWebhooks')) tabs.push('-', ['integrations', 'Integrations']);
    const mod = ['kick', 'ban', 'timeout', 'manageMessages'].some(x => P.has(x));
    if (P.has('manageServer') || mod || P.has('viewAudit')) tabs.push('-');
    if (P.has('manageServer')) tabs.push(['safety', 'Safety'], ['automod', 'AutoMod']);
    if (mod) tabs.push(['reports', s.openReports ? `Reports · ${s.openReports}` : 'Reports']);
    if (P.has('ban')) tabs.push(['bans', 'Bans']);
    if (P.has('viewAudit')) tabs.push(['audit', 'Audit log']);
    if (owner) tabs.push('-', ['del', 'Delete server', true, () => { close(); deleteServer(s, navigate); }]);
    const shell = settingsShell(close, tabs, start, {
      overview: () => overviewPane(s), roles: () => rolesPane(s), emoji: () => emojiPane(s), sounds: () => soundsPane(s), members: () => membersPane(s),
      invites: () => invitesPane(s), rules: () => rulesPane(s), template: () => templatePane(s), insights: () => insightsPane(s),
      tools: () => TL.toolsPane(s), integrations: () => AP.integrationsPane(s),
      safety: () => MOD.safetyPane(s), automod: () => MOD.automodPane(s), reports: () => MOD.reportsPane(s), bans: () => MOD.bansPane(s), audit: () => MOD.auditPane(s),
    });
    return shell.el;
  }, { wide: true, xl: true });
}

function deleteServer(s, navigate) {
  const conf = h('input.input', { placeholder: s.name });
  formModal({ title: `Delete ${s.name}`, lead: 'Type the server name to confirm.', fields: h('label.field', null, h('span', null, 'Server name'), conf), cta: 'Delete server', danger: true,
    submit: async (f, close) => { if (conf.value.trim() !== s.name) throw new Error('Name doesn\'t match'); await api('DELETE', `/servers/${s.id}`); close(); navigate('/'); } });
}

function overviewPane(s0) {
  const s = live(s0);
  const icon_ = imagePick(s.icon, 'Server icon');
  const banner = imagePick(s.banner, 'Banner', true);
  const splash = imagePick(s.splash, 'Invite background', true);
  const name = h('input.input', { value: s.name, maxLength: 40 });
  const descr = h('textarea.input', { rows: 2, maxLength: 300 }, s.descr || '');
  const tag = h('input.input.tag-in', { value: s.tag || '', maxLength: 4, placeholder: 'ABCD', oninput: (e) => { e.target.value = e.target.value.toUpperCase(); prev(); } });
  let tagcolor = s.tagcolor || '#ff5a36';
  const tagPrev = h('span.stag');
  const prev = () => { tagPrev.textContent = tag.value || 'TAG'; tagPrev.style.setProperty('--tc', tagcolor); };
  prev();
  const sws = h('div.swatches.small');
  const drawSw = () => { clear(sws); for (const c of SWATCH) sws.append(h('button' + (c === tagcolor ? '.on' : ''), { type: 'button', style: { background: c }, onclick: () => { tagcolor = c; drawSw(); prev(); } })); };
  drawSw();
  const vanity = h('input.input', { value: s.vanity || '', maxLength: 32, placeholder: 'your-server', oninput: (e) => { e.target.value = e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''); } });
  let discover = s.discover;
  const err = h('div.err');
  return h('div', null, h('h2', null, 'Overview'),
    h('div.two', null, icon_.el, banner.el), splash.el,
    h('label.field', null, h('span', null, 'Name'), name),
    h('label.field', null, h('span', null, 'Description'), descr),
    h('div.field', null, h('span', null, 'Server tag'), h('div.tag-row', null, tag, sws, tagPrev)),
    h('label.field', null, h('span', null, 'Vanity link'), h('div.prefix-in', null, h('span', null, location.host + '/invite/'), vanity)),
    row('Show in Explore', sw(discover, (v) => { discover = v; })),
    err,
    h('button.btn.primary', { onclick: async () => {
      err.textContent = '';
      try { await api('PATCH', `/servers/${s.id}`, { name: name.value, descr: descr.value, icon: icon_.get(), banner: banner.get(), splash: splash.get(), tag: tag.value, tagcolor, vanity: vanity.value, discover }); toast('Saved'); }
      catch (x) { err.textContent = x.message; }
    } }, 'Save changes'));
}

function rolesPane(s0) {
  const wrap = h('div.roles-pane');
  let open = null;
  const draw = () => {
    clear(wrap);
    const s = live(s0);
    if (open && !s.roles.find(r => r.id === open)) open = null;
    if (open) { wrap.append(roleEditor(s, s.roles.find(r => r.id === open), () => { open = null; draw(); }, draw)); return; }
    const list = h('div.role-list');
    const roles = s.roles.filter(r => r.id !== s.id);
    const count = (rid) => Object.values(s.mroles || {}).filter(l => l.includes(rid)).length;
    let dragId = null;
    roles.forEach((r) => {
      const el = h('div.role-row', { draggable: true, dataset: { id: r.id },
        ondragstart: (e) => { dragId = r.id; el.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; },
        ondragend: () => el.classList.remove('dragging'),
        ondragover: (e) => { e.preventDefault(); el.classList.add('drop'); },
        ondragleave: () => el.classList.remove('drop'),
        ondrop: async (e) => {
          e.preventDefault(); el.classList.remove('drop');
          if (!dragId || dragId === r.id) return;
          const ids = roles.map(x => x.id).filter(x => x !== dragId);
          ids.splice(ids.indexOf(r.id), 0, dragId);
          try { await api('PUT', `/servers/${s.id}/roles`, { ids }); setTimeout(draw, 120); } catch (x) { toast(x.message, true); }
        },
        onclick: () => { open = r.id; draw(); } },
        icon('grip', 'sm grip'), h('i.role-dot', { style: { background: r.color2 ? `linear-gradient(135deg, ${r.color}, ${r.color2})` : (r.color || 'var(--text-3)') } }),
        r.icon ? emojiGlyph(r.icon) : null,
        h('b', { style: nameStyleFromRole(r) }, r.name), h('span.dim', null, `${count(r.id)}`), icon('right', 'sm'));
      list.append(el);
    });
    const ev = s.roles.find(r => r.id === s.id);
    wrap.append(h('div.pane-head', null, h('h2', null, 'Roles'), h('button.btn.primary.small', { onclick: async () => {
      try { const r = await api('POST', `/servers/${s.id}/roles`, { name: 'new role', color: SWATCH[roles.length % SWATCH.length] }); open = r.id; setTimeout(draw, 150); } catch (x) { toast(x.message, true); }
    } }, icon('plus', 'sm'), 'Create role')),
      h('button.role-row.everyone', { onclick: () => { open = ev.id; draw(); } }, icon('users', 'sm'), h('b', null, '@everyone'), h('span.dim', null, 'Default permissions'), icon('right', 'sm')),
      roles.length ? list : h('p.dim', null, 'No roles yet.'));
  };
  draw();
  return wrap;
}
const nameStyleFromRole = (r) => r.color2 ? { backgroundImage: `linear-gradient(90deg, ${r.color}, ${r.color2})`, WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' } : r.color ? { color: r.color } : {};

function roleEditor(s, r, back, redraw) {
  const every = r.id === s.id;
  const wrap = h('div.role-ed');
  const save = async (patch) => { try { await api('PATCH', `/roles/${r.id}`, patch); Object.assign(r, patch); } catch (x) { toast(x.message, true); throw x; } };
  const name = h('input.input', { value: r.name, maxLength: 40, disabled: every });
  name.addEventListener('change', () => save({ name: name.value }));
  let color = r.color, color2 = r.color2;
  const preview = h('b.role-preview');
  const prev = () => { preview.textContent = name.value || r.name; Object.assign(preview.style, { backgroundImage: '', color: '', webkitBackgroundClip: '', backgroundClip: '' }); Object.assign(preview.style, nameStyleFromRole({ color, color2 })); };
  name.addEventListener('input', prev);
  const sws = h('div.swatches');
  const drawSw = () => {
    clear(sws);
    for (const c of SWATCH) sws.append(h('button' + (c === color ? '.on' : ''), { type: 'button', style: { background: c }, onclick: () => { color = c; drawSw(); prev(); save({ color }); } }));
    const custom = h('input.color-in', { type: 'color', value: color || '#ffffff', title: 'Custom', onchange: (e) => { color = e.target.value; drawSw(); prev(); save({ color }); } });
    sws.append(custom, h('button.no-color' + (!color ? '.on' : ''), { type: 'button', title: 'No color', onclick: () => { color = null; color2 = null; drawSw(); prev(); save({ color: null, color2: null }); } }, icon('slash', 'sm')));
  };
  drawSw();
  const grad = h('input.color-in', { type: 'color', value: color2 || '#22d3ee', onchange: (e) => { color2 = e.target.value; prev(); save({ color2 }); } });
  prev();
  const P = permsOf(s.id);
  const perms = parse(r.perms);
  const grid = h('div.perm-grid');
  for (const [group, items] of PERMS) {
    grid.append(h('div.perm-group', null, group));
    for (const [k, label] of items) grid.append(h('div.perm-row', null, h('span', null, label, k === 'admin' ? h('small.dim', null, 'Every permission, everywhere') : null),
      P.has(k) ? sw(perms.has(k), async (v) => { v ? perms.add(k) : perms.delete(k); await save({ perms: [...perms].join(',') }); }) : h('span.dim.small', null, perms.has(k) ? 'On' : 'Off')));
  }
  const members = h('div.role-members');
  const drawMembers = () => {
    clear(members);
    const sv = live(s);
    const has = sv.members.filter(u => (sv.mroles[u] || []).includes(r.id));
    for (const u of has) members.append(h('div.chip-user', null, avatar(u, 20), h('span', null, displayName(u, s.id)),
      h('button', { title: 'Remove', onclick: async () => { await setRoles(s, u, (live(s).mroles[u] || []).filter(x => x !== r.id)); setTimeout(drawMembers, 120); } }, icon('x', 'sm'))));
    const add = h('button.btn.small', { onclick: () => {
      const cands = live(s).members.filter(u => !(live(s).mroles[u] || []).includes(r.id));
      if (!cands.length) return toast('Everyone has this role');
      menu(add, cands.slice(0, 50).map(u => ({ label: displayName(u, s.id), run: async () => { await setRoles(s, u, [...(live(s).mroles[u] || []), r.id]); setTimeout(drawMembers, 120); } })), { place: 'bottom-start' });
    } }, icon('plus', 'sm'), 'Add members');
    members.append(add);
  };
  if (!every) drawMembers();
  wrap.append(
    h('div.pane-head', null, h('button.btn.link.small', { onclick: back }, '← Roles'), preview),
    every ? null : h('label.field', null, h('span', null, 'Name'), name),
    every ? null : h('div.field', null, h('span', null, 'Color'), sws),
    every ? null : row('Gradient', h('div.inline', null, sw(!!color2, async (v) => { color2 = v ? grad.value : null; prev(); await save({ color2 }); }), grad)),
    every ? null : row('Icon', emojiButton(r.icon, (v) => save({ icon: v }))),
    every ? null : row('Show separately in the member list', sw(!!r.hoist, (v) => save({ hoist: v }))),
    every ? null : row('Anyone can @mention it', sw(!!r.ment, (v) => save({ ment: v }))),
    every ? null : h('div.field', null, h('span', null, 'Members'), members),
    h('h3.sub-h', null, 'Permissions'), grid,
    every ? null : h('button.btn.danger.small', { style: { marginTop: '18px' }, onclick: () => confirmModal(`Delete ${r.name}`, null, 'Delete role', async () => { await api('DELETE', `/roles/${r.id}`); back(); }) }, 'Delete role'));
  return wrap;
}
async function setRoles(s, uid, rids) {
  try { await api('PATCH', `/servers/${s.id}/members/${uid}`, { roles: rids }); } catch (x) { toast(x.message, true); }
}

function membersPane(s0) {
  const wrap = h('div');
  const q = h('input.input', { placeholder: 'Search members', oninput: () => draw() });
  const list = h('div.mem-list');
  const P = permsOf(s0.id);
  let only = null;
  const filt = h('select.input.sel', { onchange: async () => {
    if (!filt.value) { only = null; return draw(); }
    try { const d = await api('GET', `/servers/${s0.id}/search?f=${filt.value}&sort=${filt.value === 'recent' ? 'joined' : 'name'}`); Object.assign(S.users, d.users); only = d.members.map(m => m.uid); draw(); }
    catch (x) { toast(x.message, true); }
  } });
  for (const [v, l] of [['', 'Everyone'], ['recent', 'Joined today'], ['new', 'New accounts'], ['tout', 'Timed out'], ['warned', 'Has warnings'], ['noroles', 'No roles'], ['noavatar', 'No avatar'], ['guest', 'Guests']]) filt.append(h('option', { value: v }, l));
  const draw = () => {
    clear(list);
    const s = live(s0);
    const term = q.value.trim().toLowerCase();
    const pool = only ? only.filter(u => s.members.includes(u)) : s.members;
    if (only && !pool.length) list.append(h('p.dim', null, 'Nobody matches.'));
    for (const uid of pool) {
      const u = user(uid);
      if (term && !(u.name.includes(term) || (u.display || '').toLowerCase().includes(term) || ((s.nicks || {})[uid] || '').toLowerCase().includes(term))) continue;
      const chips = h('div.role-chips');
      for (const r of rolesOf(s, uid)) chips.append(h('span.role-chip', null, h('i.role-dot', { style: { background: r.color || 'var(--text-3)' } }), r.name,
        P.has('manageRoles') ? h('button', { onclick: () => setRoles(s, uid, myRids(s, uid).filter(x => x !== r.id)).then(() => setTimeout(draw, 120)) }, icon('x', 'sm')) : null));
      if (P.has('manageRoles')) {
        const add = h('button.role-chip.add', { onclick: () => {
          const opts = s.roles.filter(r => r.id !== s.id && !myRids(s, uid).includes(r.id));
          if (!opts.length) return;
          menu(add, opts.map(r => ({ label: r.name, run: () => setRoles(s, uid, [...myRids(s, uid), r.id]).then(() => setTimeout(draw, 120)) })), { place: 'bottom-start' });
        } }, icon('plus', 'sm'));
        chips.append(add);
      }
      const acts = [];
      if (P.has('manageNicks') || uid === S.me.id) acts.push({ label: 'Change nickname', icon: 'edit', run: () => nickModal(s, uid) });
      acts.push(...MOD.memberModItems(s.id, uid));
      const more = h('button.icon-btn', { onclick: () => acts.length && menu(more, acts, { place: 'left-start' }) }, icon('dots', 'sm'));
      list.append(h('div.mem-row', null, avatar(uid, 32), h('div.grow', null, h('b', { style: nameStyle(s.id, uid) }, displayName(uid, s.id)), h('span.dim', null, ' @' + u.name, uid === s.owner ? ' · owner' : ''), MOD.isTimedOut(s.id, uid) ? h('span.tout-chip', null, icon('clock', 'sm'), MOD.left(s.touts[uid])) : null), chips, acts.length ? more : null));
    }
  };
  draw();
  const isMod = ['kick', 'ban', 'timeout', 'manageMessages'].some(x => P.has(x));
  wrap.append(h('h2', null, `Members`), isMod ? h('div.mem-search', null, q, filt) : q, list);
  return wrap;
}
export function serverProfileModal(s) {
  const uid = S.me.id;
  let file = (s.savatars || {})[uid] || null, show = file ? fileUrl(file) : null;
  const inp = h('input.input', { value: (s.nicks || {})[uid] || '', maxLength: 32, placeholder: user(uid).display });
  const pic = h('button.sp-pic', { type: 'button', title: 'Change server avatar' });
  const draw = () => { clear(pic); pic.append(show ? h('img', { src: show, alt: '' }) : avatar(uid, 72, { global: true, deco: false }), h('span.sp-edit', null, icon('edit', 'sm'))); };
  draw();
  pic.onclick = async () => {
    const [f] = await pickFile('image/png,image/jpeg,image/gif,image/webp');
    if (!f) return;
    if (f.size > 8 * 1024 * 1024) return toast('Images are capped at 8 MB', true);
    show = URL.createObjectURL(f); draw();
    try { file = (await upload(f)).id; } catch (x) { toast(x.message, true); }
  };
  const reset = h('button.btn.small.link', { type: 'button', onclick: () => { file = null; show = null; draw(); } }, 'Use my main avatar');
  formModal({
    title: `Your profile in ${s.name}`,
    fields: [h('div.sp-row', null, pic, h('div', null, h('div.dim', { style: { fontSize: '13px', marginBottom: '6px' } }, 'Only people in this server see these.'), reset)),
      h('label.field', null, h('span', null, 'Nickname'), inp)],
    submit: async (f, close) => {
      await api('PATCH', `/servers/${s.id}/members/${uid}`, { nick: inp.value });
      await api('PUT', `/servers/${s.id}/avatar`, { file });
      close();
    },
  });
}
export function nickModal(s, uid) {
  const inp = h('input.input', { value: (s.nicks || {})[uid] || '', maxLength: 32, placeholder: user(uid).display });
  formModal({ title: 'Nickname', fields: h('label.field', null, h('span', null, `In ${s.name}`), inp), submit: async (f, close) => { await api('PATCH', `/servers/${s.id}/members/${uid}`, { nick: inp.value }); close(); } });
}

function emojiPane(s0) {
  const s = live(s0);
  const canAdd = can(s.id, 'manageEmoji');
  const wrap = h('div', null, h('h2', null, 'Emoji'));
  let file = null;
  const prev = h('div.prev', { title: 'Pick an image' }, icon('upload'));
  const name = h('input.input', { placeholder: 'emoji_name', maxLength: 32 });
  const err = h('div.err');
  prev.onclick = async () => {
    const [f] = await pickFile('image/png,image/gif,image/webp,image/jpeg');
    if (!f) return;
    if (f.size > 512 * 1024) { err.textContent = 'Emoji images are capped at 512 KB'; return; }
    file = f; clear(prev); prev.append(h('img', { src: URL.createObjectURL(f) }));
    if (!name.value) name.value = f.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 32);
  };
  const list = h('div.emoji-admin');
  const count = h('p.dim');
  const drawList = () => {
    clear(list);
    const es = live(s).emojis;
    count.textContent = `${es.length} / 200`;
    for (const e of es) list.append(h('div.e', null, h('img', { src: emojiUrl(e.id), loading: 'lazy' }), h('span', null, `:${e.name}:`),
      (e.creator === S.me.id || canAdd) ? h('button', { title: 'Delete', onclick: async () => { try { await api('DELETE', `/emojis/${e.id}`); setTimeout(drawList, 80); } catch (x) { toast(x.message, true); } } }, icon('x', 'sm')) : null));
  };
  const addBtn = h('button.btn.primary', { onclick: async () => {
    err.textContent = '';
    if (!file) { err.textContent = 'Pick an image first'; return; }
    addBtn.disabled = true;
    try { const up = await upload(file); await api('POST', `/servers/${s.id}/emojis`, { name: name.value, file: up.id }); file = null; name.value = ''; clear(prev); prev.append(icon('upload')); setTimeout(drawList, 80); }
    catch (x) { err.textContent = x.message; }
    addBtn.disabled = false;
  } }, 'Upload');
  drawList();
  wrap.append(h('div.emoji-add', null, prev, h('label.field', { style: { flex: 1, margin: 0 } }, h('span', null, 'Name'), name), addBtn), err, count, list);
  return wrap;
}

function soundsPane(s0) {
  const s = live(s0);
  const canAdd = can(s.id, 'manageEmoji');
  const wrap = h('div', null, h('h2', null, 'Soundboard'));
  let file = null, emoji = '🔊';
  const pick = h('button.prev.snd-pick', { type: 'button', title: 'Pick an audio file' }, icon('upload'));
  const name = h('input.input', { placeholder: 'airhorn', maxLength: 32 });
  const emo = emojiButton(emoji, (v) => { emoji = v; });
  const vol = h('input', { type: 'range', min: 0.05, max: 1, step: 0.05, value: 1 });
  const err = h('div.err');
  pick.onclick = async () => {
    const [f] = await pickFile('audio/mpeg,audio/ogg,audio/wav,audio/webm,audio/mp4,audio/x-m4a');
    if (!f) return;
    if (f.size > 512 * 1024) { err.textContent = 'Sounds are capped at 512 KB'; return; }
    file = f;
    clear(pick); pick.append(icon('sound'));
    pick.classList.add('has');
    if (!name.value) name.value = f.name.replace(/\.[^.]+$/, '').slice(0, 32);
    try { const a = new Audio(URL.createObjectURL(f)); a.volume = +vol.value; a.play(); } catch {}
  };
  const list = h('div.sound-admin');
  const count = h('p.dim');
  const drawList = () => {
    clear(list);
    const ss = live(s).sounds || [];
    count.textContent = `${ss.length} / 48`;
    for (const x of ss) list.append(h('div.e', null,
      h('button.icon-btn', { title: 'Preview', onclick: () => playSoundLocal(x, true) }, icon('play', 'sm')),
      h('span.em', null, x.emoji ? emojiGlyph(x.emoji) : '🔊'), h('span', null, x.name), h('span.dim', null, displayName(x.creator, s.id)),
      (x.creator === S.me.id || canAdd) ? h('button.icon-btn', { title: 'Delete', onclick: async () => { try { await api('DELETE', `/sounds/${x.id}`); setTimeout(drawList, 80); } catch (e) { toast(e.message, true); } } }, icon('x', 'sm')) : null));
    if (!ss.length) list.append(h('p.dim', null, 'Everyone still gets the default sounds.'));
  };
  const addBtn = h('button.btn.primary', { onclick: async () => {
    err.textContent = '';
    if (!file) { err.textContent = 'Pick an audio file first'; return; }
    addBtn.disabled = true;
    try {
      const up = await upload(file);
      await api('POST', `/servers/${s.id}/sounds`, { name: name.value, file: up.id, emoji, vol: +vol.value });
      file = null; name.value = ''; clear(pick); pick.append(icon('upload')); pick.classList.remove('has');
      setTimeout(drawList, 80);
    } catch (x) { err.textContent = x.message; }
    addBtn.disabled = false;
  } }, 'Upload');
  drawList();
  if (canAdd) wrap.append(h('div.emoji-add', null, pick, emo, h('label.field', { style: { flex: 1, margin: 0 } }, h('span', null, 'Name'), name), addBtn),
    h('div.row-set', null, h('span', null, 'Volume'), h('div.range-row', null, vol)), err);
  wrap.append(count, list);
  return wrap;
}

function invitesPane(s) {
  const wrap = h('div', null, h('h2', null, 'Invites'));
  const list = h('div.inv-list', null, h('div.spin'));
  wrap.append(list);
  const load = async () => {
    try {
      const r = await api('GET', `/servers/${s.id}/invites`);
      Object.assign(S.users, r.users || {});
      clear(list);
      if (!r.invites.length) list.append(h('p.dim', null, 'No active invites.'));
      for (const i of r.invites) list.append(h('div.inv-row', null, avatar(i.creator, 24), h('code', null, i.code),
        h('span.dim', null, `${i.uses}${i.maxUses ? ' / ' + i.maxUses : ''} uses`), h('span.dim', null, i.expires ? 'expires ' + fullDate(i.expires) : 'never expires'),
        h('button.icon-btn', { title: 'Revoke', onclick: async () => { await api('DELETE', `/invites/${i.code}`); load(); } }, icon('trash', 'sm'))));
    } catch (x) { clear(list); list.append(h('p.err', null, x.message)); }
  };
  load();
  return wrap;
}

function rulesPane(s0) {
  const s = live(s0);
  const rules = h('textarea.input', { rows: 6, maxLength: 4000, placeholder: '1. Be kind\n2. No spam' }, s.rules || '');
  let qs = JSON.parse(JSON.stringify(s.onboarding || []));
  const qbox = h('div.q-list');
  const roles = s.roles.filter(r => r.id !== s.id);
  const drawQ = () => {
    clear(qbox);
    qs.forEach((q, qi) => {
      const opts = h('div.q-opts');
      q.options.forEach((o, oi) => {
        const rbtn = h('button.btn.small.ghost', { type: 'button', onclick: () => menu(rbtn, roles.map(r => ({ label: (o.roles.includes(r.id) ? '✓ ' : '') + r.name, run: () => { o.roles = o.roles.includes(r.id) ? o.roles.filter(x => x !== r.id) : [...o.roles, r.id]; drawQ(); } })), { place: 'bottom-start' }) },
          o.roles.length ? o.roles.map(id => (roles.find(r => r.id === id) || {}).name).filter(Boolean).join(', ') : 'Give roles…');
        opts.append(h('div.q-opt', null, emojiButton(o.emoji, (v) => { o.emoji = v; }), h('input.input', { value: o.label, maxLength: 50, placeholder: 'Answer', oninput: (e) => { o.label = e.target.value; } }), rbtn,
          h('button.icon-btn', { type: 'button', onclick: () => { q.options.splice(oi, 1); drawQ(); } }, icon('x', 'sm'))));
      });
      qbox.append(h('div.q-card', null,
        h('div.q-top', null, h('input.input', { value: q.q, maxLength: 100, placeholder: 'Question', oninput: (e) => { q.q = e.target.value; } }), h('button.icon-btn', { type: 'button', onclick: () => { qs.splice(qi, 1); drawQ(); } }, icon('trash', 'sm'))),
        opts,
        h('div.q-foot', null, h('button.btn.small', { type: 'button', onclick: () => { q.options.push({ label: '', emoji: null, roles: [] }); drawQ(); } }, icon('plus', 'sm'), 'Answer'),
          h('label.check', null, h('input', { type: 'checkbox', checked: q.multi, onchange: (e) => { q.multi = e.target.checked; } }), 'Pick several'),
          h('label.check', null, h('input', { type: 'checkbox', checked: q.required, onchange: (e) => { q.required = e.target.checked; } }), 'Required'))));
    });
  };
  drawQ();
  const w = s.welcome || { descr: '', items: [] };
  const wdesc = h('input.input', { value: w.descr || '', maxLength: 200, placeholder: 'What is this place?' });
  let witems = (w.items || []).map(i => ({ ...i }));
  const wbox = h('div.w-items');
  const chans = s.channels.filter(c => ['text', 'news', 'forum', 'media', 'voice', 'stage'].includes(c.kind));
  const drawW = () => {
    clear(wbox);
    witems.forEach((it, i) => wbox.append(h('div.q-opt', null, emojiButton(it.emoji, (v) => { it.emoji = v; }),
      select(chans.map(c => [c.id, (c.kind === 'voice' || c.kind === 'stage' ? '' : '#') + c.name]), it.ch, (v) => { it.ch = v; }),
      h('input.input', { value: it.text, maxLength: 60, placeholder: 'What it\'s for', oninput: (e) => { it.text = e.target.value; } }),
      h('button.icon-btn', { type: 'button', onclick: () => { witems.splice(i, 1); drawW(); } }, icon('x', 'sm')))));
  };
  drawW();
  const err = h('div.err');
  return h('div', null, h('h2', null, 'Rules & onboarding'),
    h('label.field', null, h('span', null, 'Rules'), rules, h('small', null, 'New members agree to these before they can talk.')),
    h('h3.sub-h', null, 'Onboarding questions'), qbox,
    h('button.btn.small', { type: 'button', onclick: () => { if (qs.length < 8) { qs.push({ q: '', multi: false, required: false, options: [{ label: '', emoji: null, roles: [] }] }); drawQ(); } } }, icon('plus', 'sm'), 'Add question'),
    h('h3.sub-h', null, 'Welcome screen'), h('label.field', null, h('span', null, 'Description'), wdesc), wbox,
    h('button.btn.small', { type: 'button', onclick: () => { if (witems.length < 5 && chans[0]) { witems.push({ ch: chans[0].id, text: '', emoji: null }); drawW(); } } }, icon('plus', 'sm'), 'Add channel'),
    err, h('div.row-btns', null, h('button.btn.primary', { onclick: async () => {
      err.textContent = '';
      try { await api('PATCH', `/servers/${s.id}`, { rules: rules.value, onboarding: qs, welcome: { descr: wdesc.value, items: witems } }); toast('Saved'); }
      catch (x) { err.textContent = x.message; }
    } }, 'Save')));
}

function templatePane(s) {
  const out = h('div.tpl-out');
  const name = h('input.input', { value: s.name, maxLength: 60 });
  return h('div', null, h('h2', null, 'Template'),
    h('p.dim', null, 'Copies channels, roles, permissions and rules. Never messages or members.'),
    h('label.field', null, h('span', null, 'Template name'), name),
    h('button.btn.primary', { onclick: async () => {
      try {
        const r = await api('POST', `/servers/${s.id}/template`, { name: name.value });
        const link = `${location.origin}/template/${r.code}`;
        clear(out);
        out.append(h('div.invite-row', null, h('input.input', { value: link, readOnly: true, onfocus: (e) => e.target.select() }), h('button.btn', { onclick: () => { copyText(link); toast('Copied'); } }, 'Copy')));
      } catch (x) { toast(x.message, true); }
    } }, 'Create or refresh link'), out);
}

function insightsPane(s) {
  const wrap = h('div', null, h('h2', null, 'Insights'), h('div.spin'));
  api('GET', `/servers/${s.id}/insights`).then(d => {
    wrap.lastChild.remove();
    const bars = (vals, label) => {
      const max = Math.max(1, ...vals);
      return h('div.chart', null, h('div.chart-label', null, label),
        h('div.bars', null, vals.map((v, i) => h('div.bar', { title: `${new Date(d.since + i * 86400000).toLocaleDateString(localStorage.getItem('suspense.region') || undefined, { month: 'short', day: 'numeric' })}: ${v}`, style: { '--h': (v / max * 100) + '%', '--d': i * 25 + 'ms' } }))),
        h('div.chart-axis', null, h('span', null, new Date(d.since).toLocaleDateString(localStorage.getItem('suspense.region') || undefined, { month: 'short', day: 'numeric' })), h('span', null, 'Today')));
    };
    for (const p of d.people) S.users[p.uid] = S.users[p.uid] || p.user;
    wrap.append(
      h('div.stats', null, [[d.members, 'members'], [d.online, 'online now'], [d.messages, 'messages, 14 days'], [d.active, 'people talking']].map(([n, l]) => h('div.stat', null, h('b', null, n.toLocaleString()), h('span', null, l)))),
      bars(d.days, 'Messages per day'), bars(d.joins, 'New members per day'),
      h('div.two', null,
        h('div', null, h('h3.sub-h', null, 'Busiest channels'), d.top.length ? d.top.map(c => h('div.rank', null, h('span', null, '#' + c.name), h('b', null, c.n))) : h('p.dim', null, 'Quiet so far.')),
        h('div', null, h('h3.sub-h', null, 'Most active'), d.people.length ? d.people.map(p => h('div.rank', null, h('span.inline', null, avatar(p.uid, 18), displayName(p.uid, s.id)), h('b', null, p.n))) : h('p.dim', null, 'Quiet so far.'))));
  }).catch(x => { wrap.lastChild.replaceWith(h('p.err', null, x.message)); });
  return wrap;
}

// ---------- events ----------
export function eventsModal(s0, navigate) {
  modal((close) => {
    const body = h('div.modal-body');
    const draw = () => {
      clear(body);
      const s = live(s0);
      body.append(h('div.pane-head', null, h('h2', null, 'Events'), can(s.id, 'createEvents') ? h('button.btn.primary.small', { onclick: () => createEvent(s, draw) }, icon('plus', 'sm'), 'Create event') : null));
      if (!s.events.length) body.append(h('div.panel-empty', null, icon('calendar'), h('p', null, 'Nothing planned.')));
      for (const e of s.events) {
        const where = e.ch ? (S.channels.get(e.ch) || {}).name : e.loc;
        const date = new Date(e.start);
        const card = h('div.event-card' + (e.live ? '.live' : ''), null,
          h('div.ev-date', null, h('span', null, date.toLocaleDateString(localStorage.getItem('suspense.region') || undefined, { month: 'short' })), h('b', null, date.getDate())),
          h('div.grow', null,
            h('div.ev-when', null, e.live ? h('span.live-dot', null, 'Happening now') : date.toLocaleString(localStorage.getItem('suspense.region') || undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) + ` · ${relTime(e.start).replace(' ago', '')}`),
            h('b.ev-name', null, e.name),
            e.descr ? h('p.ev-desc', null, e.descr) : null,
            h('div.ev-meta', null, icon(e.ch ? 'voice' : 'pin', 'sm'), h('span', null, where || 'Somewhere'), h('span.dim', null, `· ${e.interested} interested`))),
          h('div.ev-acts', null,
            e.ch && e.live ? h('button.btn.primary.small', { onclick: () => { close(); navigate(`/s/${s.id}/${e.ch}`); } }, 'Join') : null,
            h('button.btn.small' + (e.going ? '.on-ok' : ''), { onclick: async (ev) => { try { await api('PUT', `/events/${e.id}/rsvp`, { on: !e.going }); setTimeout(draw, 120); } catch (x) { toast(x.message, true); } } }, icon(e.going ? 'check' : 'bell', 'sm'), e.going ? 'Interested' : 'Interested?'),
            (e.creator === S.me.id || can(s.id, 'manageEvents')) ? h('button.icon-btn', { onclick: (ev) => menu(ev.currentTarget, [
              { label: 'Edit', icon: 'edit', run: () => createEvent(s, draw, e) },
              e.live ? { label: 'End event', icon: 'stop', run: () => api('PATCH', `/events/${e.id}`, { endNow: true }).then(() => setTimeout(draw, 120)) } : null,
              { label: 'Delete', icon: 'trash', danger: true, run: () => api('DELETE', `/events/${e.id}`).then(() => setTimeout(draw, 120)) },
            ], { place: 'left-start' }) }, icon('dots', 'sm')) : null));
        body.append(card);
      }
    };
    draw();
    return h('div', null, body, h('div.modal-foot', null, h('button.btn', { onclick: close }, 'Done')));
  }, { wide: true });
}

const localInput = (t) => { const d = new Date(t - new Date(t).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); };
export function createEvent(s, done, e) {
  const voice = s.channels.filter(c => c.kind === 'voice' || c.kind === 'stage');
  let where = e ? (e.ch ? 'voice' : 'place') : (voice.length ? 'voice' : 'place');
  const name = h('input.input', { value: e ? e.name : '', maxLength: 100, required: true, placeholder: 'Movie night' });
  const start = h('input.input', { type: 'datetime-local', value: localInput(e ? e.start : Date.now() + 3600000 - (Date.now() % 1800000)), required: true });
  const end = h('input.input', { type: 'datetime-local', value: e && e.end ? localInput(e.end) : '' });
  const ch = h('select.input.sel');
  for (const c of voice) ch.append(h('option', { value: c.id, selected: e && e.ch === c.id }, c.name));
  const loc = h('input.input', { value: e && e.loc ? e.loc : '', maxLength: 100, placeholder: 'Room 204' });
  const descr = h('textarea.input', { rows: 3, maxLength: 1000 }, e ? e.descr : '');
  const whereBox = h('div');
  const seg = h('div.seg', { style: { '--n': 2, '--i': where === 'voice' ? 0 : 1 } });
  const drawWhere = () => { clear(whereBox); whereBox.append(where === 'voice' ? h('label.field', null, h('span', null, 'Voice channel'), ch) : h('label.field', null, h('span', null, 'Location'), loc)); seg.style.setProperty('--i', where === 'voice' ? 0 : 1); seg.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', (i === 0) === (where === 'voice'))); };
  seg.append(h('button' + (where === 'voice' ? '.on' : ''), { type: 'button', disabled: !voice.length, onclick: () => { where = 'voice'; drawWhere(); } }, 'Voice channel'), h('button' + (where !== 'voice' ? '.on' : ''), { type: 'button', onclick: () => { where = 'place'; drawWhere(); } }, 'Somewhere else'));
  drawWhere();
  formModal({
    title: e ? 'Edit event' : 'Create event',
    fields: [h('div.field', null, seg), whereBox, h('label.field', null, h('span', null, 'Name'), name), h('div.row-2', null, h('label.field', null, h('span', null, 'Starts'), start), h('label.field', null, h('span', null, 'Ends'), end)), h('label.field', null, h('span', null, 'Description'), descr)],
    cta: e ? 'Save' : 'Create',
    submit: async (f, close) => {
      const body = { name: name.value, start: new Date(start.value).getTime(), end: end.value ? new Date(end.value).getTime() : null, descr: descr.value, ...(where === 'voice' ? { ch: ch.value } : { loc: loc.value }) };
      if (e) await api('PATCH', `/events/${e.id}`, body); else await api('POST', `/servers/${s.id}/events`, body);
      close();
      done && setTimeout(done, 150);
    },
  });
}

// ---------- forum ----------
export function forumView(c0, navigate, ctx) {
  let c = S.channels.get(c0.id) || c0;
  const wrap = h('div.forum');
  let sort = localStorage.getItem('suspense.fsort.' + c.id) || 'active';
  let filter = null, posts = [], q = '';
  const list = h('div.forum-list' + (c.kind === 'media' ? '.media' : ''));
  const tagChips = h('div.chips.forum-tags');
  const search = h('input.input.forum-search', { placeholder: 'Search posts', oninput: () => { q = search.value.trim().toLowerCase(); draw(); } });
  const tagOf = (id) => (c.tags || []).find(t => t.id === id);
  const draw = () => {
    c = S.channels.get(c0.id) || c;
    clear(tagChips);
    tagChips.style.display = (c.tags || []).length ? '' : 'none';
    for (const t of c.tags || []) tagChips.append(h('button.chip' + (filter === t.id ? '.on' : ''), { onclick: () => { filter = filter === t.id ? null : t.id; draw(); } }, t.emoji ? emojiGlyph(t.emoji) : null, t.name));
    clear(list);
    const shown = posts.filter(p => (!filter || p.ptags.includes(filter)) && (!q || p.name.toLowerCase().includes(q) || (p.first && (p.first.body || '').toLowerCase().includes(q))));
    if (!shown.length) list.append(h('div.panel-empty', null, icon('forum'), h('p', null, posts.length ? 'No posts match.' : 'No posts yet. Start one.')));
    shown.forEach((p, i) => {
      const img = p.first && (p.first.att || []).find(a => a.type === 'file' && /^image\//.test(a.mime));
      const card = h('button.post-card', { style: { '--d': Math.min(i, 12) * 25 + 'ms' }, onclick: () => navigate(`/s/${c.sid}/${p.id}`) },
        h('div.post-main', null,
          p.ptags.length ? h('div.post-tags', null, p.ptags.map(id => tagOf(id)).filter(Boolean).map(t => h('span.ptag', null, t.emoji ? emojiGlyph(t.emoji) : null, t.name))) : null,
          h('b.post-title', null, p.name),
          p.first && p.first.body ? h('div.post-snip', null, (p.first.body || '').replace(/[*_~`>#|]/g, '').slice(0, 180)) : null,
          h('div.post-meta', null, avatar(p.owner, 18), h('span', { style: nameStyle(c.sid, p.owner) }, displayName(p.owner, c.sid)),
            h('span.dim', null, `· ${p.replies} ${p.replies === 1 ? 'reply' : 'replies'} · ${relTime(idT(p.last || p.id))}`),
            p.react ? h('span.post-react', null, emojiGlyph(p.react.emoji), p.react.n) : null, p.archived ? h('span.dim', null, '· closed') : null)),
        img ? h('img.post-img', { src: fileUrl(img.id), loading: 'lazy', alt: img.alt || '' }) : null);
      list.append(card);
    });
  };
  const load = async () => {
    try {
      const r = await api('GET', `/channels/${c.id}/posts?sort=${sort === 'new' ? 'new' : 'active'}`);
      Object.assign(S.users, r.users || {});
      posts = r.posts;
      draw();
    } catch (x) { clear(list); list.append(h('p.err', null, x.message)); }
  };
  const sortSel = select([['active', 'Recent activity'], ['new', 'Newest']], sort, (v) => { sort = v; localStorage.setItem('suspense.fsort.' + c.id, v); load(); });
  wrap.append(
    h('div.forum-head', null,
      h('div.forum-bar', null, search, sortSel, can(c.sid, 'send', c.id) ? h('button.btn.primary', { onclick: () => newPost(S.channels.get(c.id) || c, navigate) }, icon('plus', 'sm'), c.kind === 'media' ? 'New media post' : 'New post') : null),
      c.topic ? h('details.guidelines', null, h('summary', null, 'Guidelines'), h('div.body', { html: render(c.topic) })) : null,
      tagChips),
    list);
  list.append(h('div.spin'));
  load();
  wrap.refresh = load;
  return wrap;
}
const idT = (id) => Math.floor(parseInt(id, 36) / 1024);

export function newPost(c, navigate) {
  const title = h('input.input', { maxLength: 100, required: true, placeholder: 'Title' });
  const body = h('textarea.input', { rows: 5, maxLength: 4000, placeholder: c.kind === 'media' ? 'Add a caption' : 'What\'s up?' });
  const picked = new Set();
  const canMod = can(c.sid, 'manageThreads', c.id);
  const tagsEl = h('div.chips');
  const drawTags = () => { clear(tagsEl); for (const t of (c.tags || []).filter(t => !t.mod || canMod)) tagsEl.append(h('button.chip' + (picked.has(t.id) ? '.on' : ''), { type: 'button', onclick: () => { picked.has(t.id) ? picked.delete(t.id) : picked.size < 5 && picked.add(t.id); drawTags(); } }, t.emoji ? emojiGlyph(t.emoji) : null, t.name)); };
  drawTags();
  let files = [];
  const tray = h('div.post-tray');
  const drawTray = () => { clear(tray); for (const f of files) tray.append(h('div.thumb-mini', null, /^image\//.test(f.mime) ? h('img', { src: fileUrl(f.id) }) : icon('file'), h('button', { type: 'button', onclick: () => { files = files.filter(x => x !== f); drawTray(); } }, icon('x', 'sm')))); };
  const attach = h('button.btn.small', { type: 'button', onclick: async () => {
    const fs = await pickFile(c.kind === 'media' ? 'image/*,video/*' : '', true);
    for (const f of fs) { try { files.push({ ...(await upload(f)), mime: f.type }); drawTray(); } catch (x) { toast(x.message, true); } }
  } }, icon('clip', 'sm'), 'Attach');
  formModal({
    title: c.kind === 'media' ? 'New media post' : 'New post',
    wide: true,
    fields: [h('label.field', null, h('span', null, 'Title'), title), h('label.field', null, h('span', null, c.kind === 'media' ? 'Caption' : 'Message'), body),
      h('div.row-btns', null, attach), tray, (c.tags || []).length ? h('div.field', null, h('span', null, 'Tags'), tagsEl) : null],
    cta: 'Post',
    submit: async (f, close) => {
      const t = await api('POST', `/channels/${c.id}/posts`, { title: title.value, body: body.value, files: files.map(x => x.id), tags: [...picked] });
      close();
      setTimeout(() => navigate(`/s/${c.sid}/${t.id}`), 80);
    },
  });
}

// ---------- discovery ----------
export function discoverView(navigate) {
  const wrap = h('div.discover');
  const q = h('input.input.big-search', { placeholder: 'Search communities', type: 'search' });
  const grid = h('div.disc-grid');
  let timer;
  const load = async () => {
    try {
      const r = await api('GET', `/discover?q=${encodeURIComponent(q.value.trim())}`);
      clear(grid);
      if (!r.servers.length) grid.append(h('div.panel-empty', null, icon('compass'), h('p', null, 'Nothing here yet.')));
      r.servers.forEach((s, i) => grid.append(h('div.disc-card', { style: { '--d': i * 30 + 'ms' } },
        h('div.disc-banner', { style: s.banner || s.splash ? { backgroundImage: `url(${fileUrl(s.banner || s.splash)})` } : {} }),
        h('div.disc-icon', null, badge(s, 48)),
        h('div.disc-body', null, h('b', null, s.name, s.tag ? h('span.stag', { style: { '--tc': 'var(--text-3)' } }, s.tag) : null), h('p', null, s.descr || ''),
          h('div.disc-meta', null, h('span.inline', null, h('i.dot-on'), `${s.online} online`), h('span.dim', null, `${s.members} members`))),
        h('button.btn' + (s.joined ? '' : '.primary'), { onclick: async () => {
          if (s.joined) return navigate(`/s/${s.id}`);
          try { const sv = await api('POST', `/servers/${s.id}/join`); if (!S.servers.has(sv.id)) apply({ t: 'server', server: sv }); navigate(`/s/${sv.id}`); } catch (x) { toast(x.message, true); }
        } }, s.joined ? 'Open' : 'Join'))));
    } catch (x) { clear(grid); grid.append(h('p.err', null, x.message)); }
  };
  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 250); });
  wrap.append(h('div.disc-head', null, h('h1', null, 'Explore'), h('div.disc-search', null, q, h('button.btn', { onclick: () => AP.directoryModal() }, icon('bot', 'sm'), 'Apps'))), grid);
  load();
  return wrap;
}

// ---------- templates ----------
export function templateView(code, navigate) {
  const wrap = h('div.discover', null, h('div.spin'));
  api('GET', `/templates/${code}`).then(t => {
    clear(wrap);
    const name = h('input.input', { value: t.name, maxLength: 40 });
    const tree = h('div.tpl-tree');
    const byKey = new Map(t.channels.map(c => [c.key, c]));
    for (const c of t.channels.filter(c => c.kind === 'category' || !c.cat)) {
      tree.append(h('div.tpl-ch' + (c.kind === 'category' ? '.cat' : ''), null, icon(KIND_ICON[c.kind] || 'hash', 'sm'), c.name));
      if (c.kind === 'category') for (const k of t.channels.filter(x => x.cat === c.key)) tree.append(h('div.tpl-ch.in', null, icon(KIND_ICON[k.kind] || 'hash', 'sm'), k.name));
    }
    wrap.append(h('div.tpl-card', null, h('h1', null, t.name), h('p.dim', null, `Template by ${t.creator ? t.creator.display : 'someone'} · used ${t.uses} time${t.uses === 1 ? '' : 's'}`),
      h('div.two', null, h('div', null, h('h3.sub-h', null, 'Channels'), tree), h('div', null, h('h3.sub-h', null, 'Roles'), t.roles.length ? t.roles.map(r => h('div.role-chip', null, h('i.role-dot', { style: { background: r.color || 'var(--text-3)' } }), r.name)) : h('p.dim', null, 'Just @everyone'))),
      h('label.field', null, h('span', null, 'Server name'), name),
      h('button.btn.primary', { onclick: async () => {
        try { const s = await api('POST', '/servers', { name: name.value, template: code }); if (!S.servers.has(s.id)) apply({ t: 'server', server: s }); navigate(`/s/${s.id}`); } catch (x) { toast(x.message, true); }
      } }, 'Create server')));
  }).catch(x => { clear(wrap); wrap.append(h('div.panel-empty', null, icon('template'), h('p', null, x.message))); });
  return wrap;
}

// ---------- onboarding, welcome, rules ----------
export function onboardingModal(s, then) {
  const answers = s.onboarding.map(() => []);
  let step = 0;
  modal((close) => {
    const body = h('div.modal-body.onb');
    const foot = h('div.modal-foot');
    const draw = () => {
      clear(body); clear(foot);
      const q = s.onboarding[step];
      body.append(h('div.onb-step', null, `${step + 1} of ${s.onboarding.length}`), h('h2', null, q.q), h('p.dim', null, q.multi ? 'Pick as many as you like' : 'Pick one'));
      const opts = h('div.onb-opts');
      q.options.forEach((o, i) => opts.append(h('button.onb-opt' + (answers[step].includes(i) ? '.on' : ''), { onclick: () => {
        const a = answers[step];
        if (a.includes(i)) a.splice(a.indexOf(i), 1); else { if (!q.multi) a.length = 0; a.push(i); }
        draw();
      } }, o.emoji ? emojiGlyph(o.emoji) : null, h('span', null, o.label))));
      body.append(opts);
      const last = step === s.onboarding.length - 1;
      foot.append(step ? h('button.btn.link.left', { onclick: () => { step--; draw(); } }, 'Back') : null,
        !q.required ? h('button.btn.link', { onclick: () => next(last) }, 'Skip') : null,
        h('button.btn.primary', { disabled: q.required && !answers[step].length, onclick: () => next(last) }, last ? 'Finish' : 'Next'));
    };
    const next = async (last) => {
      if (!last) { step++; draw(); return; }
      try { await api('POST', `/servers/${s.id}/onboarding`, { answers }); close(); then && then(); } catch (x) { toast(x.message, true); }
    };
    draw();
    return h('div', null, body, foot);
  });
}

export function welcomeModal(s, navigate) {
  const w = s.welcome;
  modal((close) => h('div', null,
    h('div.modal-body.welcome', null,
      h('div.welcome-icon', null, badge(s, 64)),
      h('h2', null, `Welcome to ${s.name}`), w.descr ? h('p.dim', null, w.descr) : null,
      h('div.welcome-items', null, w.items.map(it => {
        const c = S.channels.get(it.ch);
        if (!c) return null;
        return h('button.welcome-item', { onclick: () => { close(); navigate(`/s/${s.id}/${c.id}`); } }, h('span.we', null, it.emoji ? emojiGlyph(it.emoji) : icon(KIND_ICON[c.kind] || 'hash')),
          h('span.grow', null, h('b', null, it.text || c.name), h('span.dim', null, (c.kind === 'voice' || c.kind === 'stage' ? '' : '#') + c.name)), icon('right', 'sm'));
      }))),
    h('div.modal-foot', null, h('button.btn.primary', { onclick: close }, 'Got it'))));
}

export function rulesModal(s) {
  modal((close) => h('div', null,
    h('div.modal-body', null, h('h2', null, `${s.name} rules`), h('div.rules-text.body', { html: render(s.rules) })),
    h('div.modal-foot', null, h('button.btn.link', { onclick: close }, 'Not now'), h('button.btn.primary', { onclick: async () => { try { await api('POST', `/servers/${s.id}/rules`); close(); toast('Welcome in'); } catch (x) { toast(x.message, true); } } }, 'I agree'))));
}

export function guideView(s, navigate) {
  const w = s.welcome || { descr: '', items: [] };
  return h('div.guide', null,
    s.banner ? h('div.guide-banner', { style: { backgroundImage: `url(${fileUrl(s.banner)})` } }) : null,
    h('div.guide-body', null, h('div.welcome-icon', null, badge(s, 72)), h('h1', null, s.name), s.descr ? h('p.dim', null, s.descr) : null, w.descr ? h('p', null, w.descr) : null,
      w.items.length ? h('h3.sub-h', null, 'Start here') : null,
      h('div.welcome-items', null, w.items.map(it => { const c = S.channels.get(it.ch); return c ? h('button.welcome-item', { onclick: () => navigate(`/s/${s.id}/${c.id}`) }, h('span.we', null, it.emoji ? emojiGlyph(it.emoji) : icon(KIND_ICON[c.kind] || 'hash')), h('span.grow', null, h('b', null, it.text || c.name), h('span.dim', null, (c.kind === 'voice' || c.kind === 'stage' ? '' : '#') + c.name)), icon('right', 'sm')) : null; })),
      s.rules ? h('div', null, h('h3.sub-h', null, 'Rules'), h('div.rules-text.body', { html: render(s.rules) })) : null,
      s.events.length ? h('div', null, h('h3.sub-h', null, 'Coming up'), s.events.slice(0, 3).map(e => h('div.rank', null, h('span', null, e.name), h('span.dim', null, new Date(e.start).toLocaleString(localStorage.getItem('suspense.region') || undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }))))) : null));
}

// ---------- announcement follows ----------
export function followModal(c) {
  const targets = [];
  for (const s of S.servers.values()) for (const ch of s.channels) if (['text', 'news'].includes(ch.kind) && ch.id !== c.id && can(s.id, 'manageWebhooks', ch.id)) targets.push([ch.id, `${s.name} · #${ch.name}`]);
  if (!targets.length) return toast('You need a server where you can manage webhooks', true);
  const sel = h('select.input.sel');
  for (const [id, l] of targets) sel.append(h('option', { value: id }, l));
  formModal({ title: `Follow #${c.name}`, lead: 'Published posts get copied into the channel you pick.', fields: h('label.field', null, h('span', null, 'Post to'), sel), cta: 'Follow',
    submit: async (f, close) => { await api('POST', `/channels/${c.id}/follow`, { dst: sel.value }); close(); toast('Following'); } });
}

// ---------- server tag picker ----------
export function tagPicker() {
  const opts = [...S.servers.values()].filter(s => s.tag);
  if (!opts.length) return toast('None of your servers have a tag yet');
  menu(document.activeElement || document.body, [{ label: 'No tag', icon: 'x', run: () => api('PUT', '/me/tag', { sid: null }) }, ...opts.map(s => ({ label: `${s.tag} · ${s.name}`, icon: 'tag', run: () => api('PUT', '/me/tag', { sid: s.id }) }))]);
}
