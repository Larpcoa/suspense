// Friends, message requests, presence + custom status, notification
// settings, group DMs.
import { h, icon, clear, toast, copyText } from './util.js';
import { api } from './api.js';
import { S, on, user, displayName, dmTitle, isRequest, pref, isMuted, putDm } from './state.js';
import { modal, formModal, menu, avatar, popover, closePop, confirmModal, profileCard, pickFile } from './ui.js';
import { openPicker, emojiGlyph } from './pickers.js';
import { upload, fileUrl } from './api.js';
import * as PF from './profile.js';

export const PRESENCE = {
  online: ['Online', 'on'],
  idle: ['Idle', 'idle'],
  dnd: ['Do Not Disturb', 'dnd'],
  invisible: ['Invisible', 'off'],
};

export function presenceOf(uid) {
  if (uid === S.me.id) return S.me.presence === 'invisible' ? 'off' : (PRESENCE[S.me.presence] || PRESENCE.online)[1];
  if (!S.online.has(uid)) return 'off';
  const p = user(uid).presence;
  return p === 'idle' ? 'idle' : p === 'dnd' ? 'dnd' : 'on';
}

export function statusLine(uid) {
  const u = user(uid);
  if (!u.status && !u.semoji) return null;
  return h('span.status-line', null, u.semoji ? emojiGlyph(u.semoji) : null, u.status ? h('span', null, u.status) : null);
}

// ---------- presence + custom status ----------
export function statusMenu(anchor) {
  const set = async (presence) => { try { await api('PATCH', '/me', { presence }); } catch (x) { toast(x.message, true); } };
  const items = Object.entries(PRESENCE).map(([k, [label, cls]]) => ({ k, label, cls }));
  const el = h('div.menu.status-menu');
  for (const it of items) {
    el.append(h('button' + (S.me.presence === it.k ? '.on' : ''), { onclick: () => { closePop(); set(it.k); } },
      h('i.pdot.' + it.cls), h('span', null, it.label),
      it.k === 'dnd' ? h('small', null, 'Mutes notifications') : it.k === 'invisible' ? h('small', null, 'Look offline') : null));
  }
  el.append(h('hr'));
  el.append(h('button', { onclick: () => { closePop(); customStatusModal(); } }, h('span.grow', null, S.me.status ? 'Edit custom status' : 'Set a custom status'), icon('smile', 'sm')));
  if (S.me.status || S.me.semoji) el.append(h('button.danger', { onclick: async () => { closePop(); await api('PATCH', '/me', { status: '', semoji: null, suntil: null }); } }, h('span.grow', null, 'Clear status'), icon('x', 'sm')));
  el.append(h('button', { onclick: () => { closePop(); PF.activityModal(); } }, h('span.grow', null, S.me.act ? 'Edit activity' : 'Set an activity'), icon('bolt', 'sm')));
  el.append(h('hr'));
  if (!S.me.guest) el.append(h('button', { onclick: () => { closePop(); setTimeout(() => PF.accountsMenu(anchor), 140); } }, h('span.grow', null, 'Switch accounts'), icon('users', 'sm')));
  el.append(h('button', { onclick: () => { closePop(); copyText(S.me.name); } }, h('span.grow', null, 'Copy username'), icon('copy', 'sm')));
  popover(anchor, el, { place: 'top-start' });
}

export function customStatusModal() {
  let emoji = S.me.semoji || null;
  const eb = h('button.status-emoji', { type: 'button', onclick: () => openPicker(eb, { emojiOnly: true, place: 'right-start', onEmoji: (v) => { emoji = v; draw(); } }) });
  const draw = () => { clear(eb); eb.append(emoji ? emojiGlyph(emoji) : icon('smile')); };
  draw();
  const text = h('input.input', { maxLength: 80, placeholder: 'What\'s happening?', value: S.me.status || '' });
  const until = h('select.input', null,
    ...[['0', 'Don\'t clear'], ['1800000', '30 minutes'], ['3600000', '1 hour'], ['14400000', '4 hours'], ['today', 'Today']].map(([v, l]) => h('option', { value: v }, l)));
  formModal({
    title: 'Custom status',
    fields: [h('div.status-input', null, eb, text), h('label.field', null, h('span', null, 'Clear after'), until)],
    extra: h('button.btn.link', { type: 'button', onclick: () => { emoji = null; text.value = ''; draw(); } }, 'Clear'),
    submit: async (f, close) => {
      let suntil = null;
      if (until.value === 'today') { const d = new Date(); d.setHours(23, 59, 59, 0); suntil = +d; }
      else if (+until.value) suntil = Date.now() + +until.value;
      await api('PATCH', '/me', { status: text.value.trim(), semoji: emoji, suntil });
      close();
    },
  });
}

// ---------- notification settings ----------
const MUTES = [['15 minutes', 15 * 60e3], ['1 hour', 3600e3], ['3 hours', 3 * 3600e3], ['8 hours', 8 * 3600e3], ['24 hours', 864e5], ['Until I turn it back on', -1]];

export function notifyMenu(anchor, id, kind, place = 'bottom-start') {
  const cur = pref('n:' + id) || {};
  const save = async (patch) => {
    const v = { ...(pref('n:' + id) || {}), ...patch };
    for (const k of Object.keys(v)) if (v[k] === null) delete v[k];
    await api('PUT', '/prefs', { k: 'n:' + id, v: Object.keys(v).length ? v : null });
  };
  const muted = isMuted(id);
  const el = h('div.menu');
  if (muted) el.append(h('button', { onclick: () => { closePop(); save({ mute: null }); } }, h('span.grow', null, `Unmute ${kind}`), icon('bell', 'sm')));
  else {
    const sub = h('div.menu-sub');
    for (const [label, ms] of MUTES) sub.append(h('button', { onclick: () => { closePop(); save({ mute: ms === -1 ? -1 : Date.now() + ms }); } }, label));
    el.append(h('div.menu-group', null, h('div.menu-label', null, `Mute ${kind}`), sub));
  }
  el.append(h('hr'));
  const levels = [['all', 'All messages'], ['mentions', 'Only @mentions'], ['none', 'Nothing']];
  for (const [k, label] of levels) {
    el.append(h('button.radio' + ((cur.level || null) === k ? '.on' : ''), { onclick: () => { closePop(); save({ level: k }); } }, h('i.rad'), h('span.grow', null, label)));
  }
  if (cur.level) el.append(h('button', { onclick: () => { closePop(); save({ level: null }); } }, h('span.grow.dim', null, 'Use default')));
  popover(anchor, el, { place });
}

// ---------- friends (home) ----------
export function friendsView(openDm, navigate) {
  let tab = localStorage.getItem('suspense.friendsTab') || 'online';
  const tabs = h('div.tabs');
  const body = h('div.friends-body');
  const root = h('div.friends.scroll', null,
    S.me.guest ? h('div.guest-banner', null, h('span', null, 'You\'re on a guest account'), h('button.btn.small.primary', { onclick: () => import('./modals.js').then(M => M.userSettings('account')) }, 'Save it')) : null,
    tabs, body);
  const counts = () => {
    const pend = Object.values(S.rel).filter(s => s === 'in').length;
    return { pend };
  };
  const drawTabs = () => {
    clear(tabs);
    const { pend } = counts();
    for (const [k, label] of [['online', 'Online'], ['all', 'All'], ['pending', 'Pending'], ['blocked', 'Blocked']]) {
      tabs.append(h('button.tab' + (tab === k ? '.on' : ''), { onclick: () => { tab = k; localStorage.setItem('suspense.friendsTab', k); drawTabs(); draw(); } }, label, k === 'pending' && pend ? h('span.count', null, pend) : null));
    }
    tabs.append(h('button.tab.add' + (tab === 'add' ? '.on' : ''), { onclick: () => { tab = 'add'; drawTabs(); draw(); } }, 'Add friend'));
  };
  const row = (uid, sub, actions) => h('div.friend-row', { onclick: (e) => { if (!e.target.closest('button')) profileCard(e.currentTarget.querySelector('.av'), uid, 'right-start'); } },
    avatar(uid, 36, { status: true, ring: 'var(--bg-main)' }),
    h('div.grow', null, h('b', null, displayName(uid), h('span.dim', null, ' @' + user(uid).name)), h('div.dim', null, sub)),
    h('div.friend-acts', null, actions));
  const act = (ic, title, run, cls = '') => h('button.round-act' + cls, { title, onclick: async (e) => { e.stopPropagation(); try { await run(); } catch (x) { toast(x.message, true); } } }, icon(ic, 'sm'));
  const draw = () => {
    clear(body);
    body.classList.remove('view-enter'); void body.offsetWidth; body.classList.add('view-enter');
    if (tab === 'add') {
      const inp = h('input.input', { placeholder: 'Username', autocapitalize: 'off', spellcheck: false });
      const msg = h('div.add-msg');
      const go = async () => {
        msg.className = 'add-msg';
        try {
          const r = await api('POST', '/friends', { name: inp.value.trim() });
          msg.textContent = r.state === 'friend' ? 'You\'re now friends' : 'Request sent';
          msg.classList.add('ok');
          inp.value = '';
        } catch (x) { msg.textContent = x.message; msg.classList.add('bad'); }
      };
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      body.append(h('h2', null, 'Add friend'), h('div.find-dm', null, inp, h('button.btn.primary', { onclick: go }, 'Send request')), msg);
      setTimeout(() => inp.focus(), 30);
      return;
    }
    const ids = Object.entries(S.rel);
    let list = [];
    if (tab === 'online') list = ids.filter(([u, s]) => s === 'friend' && S.online.has(u));
    else if (tab === 'all') list = ids.filter(([, s]) => s === 'friend');
    else if (tab === 'pending') list = ids.filter(([, s]) => s === 'in' || s === 'out');
    else list = ids.filter(([, s]) => s === 'block');
    list.sort((a, b) => displayName(a[0]).localeCompare(displayName(b[0])));
    const titles = { online: 'Online', all: 'All friends', pending: 'Pending', blocked: 'Blocked' };
    body.append(h('div.list-title', null, `${titles[tab]} — ${list.length}`));
    if (!list.length) {
      body.append(h('div.panel-empty', null, icon(tab === 'blocked' ? 'block' : 'users'), h('p', null,
        tab === 'pending' ? 'No pending requests' : tab === 'blocked' ? 'You haven\'t blocked anyone' : tab === 'online' ? 'No friends online' : 'No friends yet')));
      if (tab !== 'blocked' && tab !== 'pending') body.append(h('button.btn.primary.center', { onclick: () => { tab = 'add'; drawTabs(); draw(); } }, 'Add friend'));
      return;
    }
    for (const [uid, st] of list) {
      if (st === 'friend') {
        const more = h('button.round-act', { title: 'More', onclick: (e) => { e.stopPropagation(); menu(more, [
          { label: 'Start voice call', icon: 'phone', run: () => openDm(uid, true) },
          '-',
          { label: 'Remove friend', icon: 'x', danger: true, run: () => confirmModal('Remove friend', `Remove ${displayName(uid)} from your friends?`, 'Remove', () => api('DELETE', '/friends/' + uid)) },
          { label: 'Block', icon: 'block', danger: true, run: () => blockUser(uid) },
        ], { place: 'left-start' }); } }, icon('dots', 'sm'));
        body.append(row(uid, user(uid).status || (S.online.has(uid) ? 'Online' : 'Offline'), [act('msg', 'Message', () => openDm(uid)), more]));
      }
      else if (st === 'in') body.append(row(uid, 'Wants to be friends', [act('check', 'Accept', () => api('POST', '/friends', { uid }), '.ok'), act('x', 'Ignore', () => api('DELETE', '/friends/' + uid), '.bad')]));
      else if (st === 'out') body.append(row(uid, 'Request sent', [act('x', 'Cancel', () => api('DELETE', '/friends/' + uid), '.bad')]));
      else body.append(row(uid, 'Blocked', [act('block', 'Unblock', () => api('DELETE', '/blocks/' + uid))]));
    }
  };
  drawTabs();
  draw();
  const unsubs = [on('rel', () => { drawTabs(); if (tab !== 'add') draw(); }), on('presence', () => { if (tab === 'online' || tab === 'all') draw(); })];
  return { el: root, destroy: () => unsubs.forEach(u => u()) };
}

export function blockUser(uid) {
  confirmModal(`Block ${displayName(uid)}`, 'They won\'t be able to message you, and you\'ll stop being friends.', 'Block', () => api('PUT', '/blocks/' + uid));
}

// ---------- message requests ----------
export function requestsView(openChannel) {
  const root = h('div.friends.scroll');
  const draw = () => {
    clear(root);
    const reqs = [...S.dms.values()].filter(isRequest).sort((a, b) => (b.last || '').localeCompare(a.last || ''));
    root.append(h('div.list-title', null, `Message requests — ${reqs.length}`));
    if (!reqs.length) { root.append(h('div.panel-empty', null, icon('inbox'), h('p', null, 'No message requests'))); return; }
    for (const d of reqs) {
      const other = d.users.find(u => u !== S.me.id);
      root.append(h('div.friend-row', { onclick: (e) => { if (!e.target.closest('button')) openChannel(d.id); } },
        avatar(other, 36), h('div.grow', null, h('b', null, displayName(other)), h('div.dim', null, '@' + user(other).name)),
        h('div.friend-acts', null,
          h('button.btn.small.primary', { onclick: () => api('POST', `/dms/${d.id}/accept`) }, 'Accept'),
          h('button.btn.small', { onclick: () => api('POST', `/dms/${d.id}/ignore`) }, 'Ignore'),
          h('button.round-act.bad', { title: 'Block', onclick: () => blockUser(other) }, icon('block', 'sm')))));
    }
  };
  draw();
  const unsub = on('nav', draw);
  return { el: root, destroy: unsub };
}

// ---------- new DM / group ----------
export function newMessageModal(openDm, navigate) {
  const picked = new Map();
  const filter = h('input.input', { placeholder: 'Type a username' });
  const chips = h('div.chips');
  const list = h('div.fwd-list.scroll');
  const pool = () => {
    const ids = new Set([...Object.entries(S.rel).filter(([, s]) => s === 'friend').map(([u]) => u)]);
    for (const s of S.servers.values()) for (const m of s.members) ids.add(m);
    ids.delete(S.me.id);
    return [...ids].filter(u => S.rel[u] !== 'block').sort((a, b) => (S.rel[b] === 'friend') - (S.rel[a] === 'friend') || displayName(a).localeCompare(displayName(b)));
  };
  const draw = () => {
    clear(chips);
    for (const [uid] of picked) chips.append(h('button.chip.on', { type: 'button', onclick: () => { picked.delete(uid); draw(); } }, displayName(uid), icon('x', 'sm')));
    clear(list);
    const q = filter.value.trim().toLowerCase().replace(/^@/, '');
    const ids = pool().filter(u => !q || user(u).name.includes(q) || displayName(u).toLowerCase().includes(q)).slice(0, 50);
    for (const uid of ids) {
      const cb = h('input', { type: 'checkbox', checked: picked.has(uid), onchange: () => { if (cb.checked) { if (picked.size >= 9) { cb.checked = false; toast('Groups hold up to 10 people'); return; } picked.set(uid, 1); } else picked.delete(uid); draw(); } });
      list.append(h('label.fwd-row', null, avatar(uid, 28, { status: true, ring: 'var(--bg-modal)' }), h('div.grow', null, h('b', null, displayName(uid)), h('span.dim', null, '@' + user(uid).name)), cb));
    }
    if (!ids.length && q) list.append(h('div.dim', { style: { padding: '10px' } }, 'Press Enter to message @' + q));
  };
  filter.addEventListener('input', draw);
  filter.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !picked.size && filter.value.trim()) { e.preventDefault(); form().requestSubmit(); }
  });
  draw();
  let formEl;
  const form = () => formEl || document.querySelector('.modal form');
  formModal({
    title: 'New message',
    cta: 'Go',
    fields: [chips, filter, list],
    submit: async (f, close) => {
      formEl = f;
      const ids = [...picked.keys()];
      if (!ids.length) {
        const name = filter.value.trim().replace(/^@/, '');
        if (!name) throw new Error('Pick someone');
        const d = await api('POST', '/dms', { name });
        putDm(d);
        close();
        navigate('/dm/' + d.id);
        return;
      }
      if (ids.length === 1) { close(); openDm(ids[0]); return; }
      const d = await api('POST', '/dms', { names: ids.map(u => user(u).name) });
      putDm(d);
      close();
      navigate('/dm/' + d.id);
    },
  });
}

export function groupSettings(d) {
  const name = h('input.input', { maxLength: 100, value: d.name || '', placeholder: dmTitle({ ...d, name: '' }) });
  let icon_ = d.icon;
  const pic = h('button.group-pic', { type: 'button', onclick: async () => {
    const [f] = await pickFile('image/*');
    if (!f) return;
    try { const r = await upload(f); icon_ = r.id; drawPic(); } catch (x) { toast(x.message, true); }
  } });
  const drawPic = () => { clear(pic); pic.append(icon_ ? h('img', { src: fileUrl(icon_) }) : icon('image')); };
  drawPic();
  formModal({
    title: 'Group',
    fields: [h('div.status-input', null, pic, name)],
    submit: async (f, close) => { await api('PATCH', `/dms/${d.id}`, { name: name.value, icon: icon_ }); close(); },
  });
}

export function addToGroup(d) {
  const inp = h('input.input', { placeholder: 'Username', autocapitalize: 'off' });
  formModal({
    title: 'Add people',
    cta: 'Add',
    fields: [inp],
    submit: async (f, close) => { await api('POST', `/dms/${d.id}/members`, { name: inp.value.trim() }); close(); },
  });
}

export function groupIcon(d, size = 32) {
  if (d.icon) return h('div.av', { style: { width: size + 'px', height: size + 'px' } }, h('div.face', null, h('img', { src: fileUrl(d.icon), alt: '' })));
  const others = d.users.filter(u => u !== S.me.id).slice(0, 2);
  return h('div.av.group-av', { style: { width: size + 'px', height: size + 'px' } },
    ...others.map((u, i) => h('div.mini', { style: { background: user(u).color } }, displayName(u).slice(0, 1).toUpperCase())));
}
