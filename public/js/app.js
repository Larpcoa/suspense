// App shell: rail, sidebar, main pane, members, call stage, routing.
import { h, icon, clear, logo, toast, initials, debounce, copyText, relTime } from './util.js';
import { api, fileUrl } from './api.js';
import { S, on, emit, user, displayName, isUnread, dmOther, voiceOf, dmTitle, isRequest, isIgnored, notifyLevel, isMuted, mentionsMe, pref, F_SILENT, putDm, can, permsOf, rolesOf, nameStyle, isVoiceKind } from './state.js';
import * as SV from './srv.js';
import { channelPerms as _cp } from './perms.js';
import { chatView, setChatSocket } from './chat.js';
import { avatar, serverIcon, menu, popover, closePop, profileCard, setProfileActions, confirmModal, formModal } from './ui.js';
import { call, join, leave, toggleMute, toggleDeaf, toggleCam, toggleScreen, participants, isSpeaking, remoteTrack, ringtone, chime, userVolume, setUserVolume, initVoice, pttMode, pttKey, keyLabel } from './voice.js';
import { renderStage, updateSpeaking, voiceUserMenu, stageGone } from './call.js';
import * as M from './modals.js';
import { plain } from './markdown.js';
import { pinsPanel, inboxPanel, savedPanel, searchBox, jumpTo } from './panels.js';
import { friendsView, requestsView, statusMenu, notifyMenu, newMessageModal, groupSettings, addToGroup, groupIcon, blockUser, statusLine } from './social.js';
import { emojiGlyph } from './pickers.js';
import { plateClass } from './cosmetics.js';
import { activityLine, rememberAccount, accountsMenu } from './profile.js';
import * as LK from './look.js';
import * as MOD from './mod.js';
import * as AP from './apps.js';
import * as SEC from './secure.js';
import * as X from './e2e.js';
import * as EX from './extras.js';

let sock;
let els = {};
let view = null;      // current chat view (or friends/requests view)
let membersOpen = localStorage.getItem('suspense.members') !== '0';
const devMode = () => localStorage.getItem('suspense.dev') === '1';

// ---------- routing ----------
export function navigate(path, replace) {
  if (location.pathname !== path) history[replace ? 'replaceState' : 'pushState'](null, '', path);
  route();
}
window.addEventListener('popstate', () => route());

function parseRoute() {
  const p = location.pathname.split('/').filter(Boolean);
  if (p[0] === 'dm' && p[1]) return { view: 'dm', ch: p[1], mid: p[2] || null };
  if (p[0] === 's' && p[1]) return { view: 'server', sid: p[1], ch: p[2] || null, mid: p[3] || null };
  if (p[0] === 'requests') return { view: 'requests' };
  if (p[0] === 'explore') return { view: 'explore' };
  if (p[0] === 'install' && p[1]) return { view: 'install', id: p[1] };
  if (p[0] === 'template' && p[1]) return { view: 'template', code: p[1] };
  return { view: 'home' };
}

function lastChannel(sid) {
  const saved = localStorage.getItem('suspense.last.' + sid);
  const s = S.servers.get(sid);
  if (!s) return null;
  if (saved && s.channels.find(c => c.id === saved)) return saved;
  if (saved === 'guide') return 'guide';
  const t = s.channels.find(c => c.kind === 'text') || s.channels.find(c => c.kind === 'news');
  return t ? t.id : (s.channels.find(c => c.kind !== 'category') || {}).id || 'guide';
}

let pendingFocus = null;
function route() {
  const r = parseRoute();
  if (r.view === 'install') { history.replaceState(null, '', '/'); AP.installModal(r.id); return route(); }
  if (r.view === 'server') {
    if (!S.servers.has(r.sid)) return navigate('/', true);
    const ch = r.ch === 'guide' ? 'guide' : r.ch && S.channels.get(r.ch) && S.channels.get(r.ch).sid === r.sid && S.channels.get(r.ch).kind !== 'category' ? r.ch : lastChannel(r.sid);
    if (ch !== r.ch) return navigate(`/s/${r.sid}/${ch}`, true);
    localStorage.setItem('suspense.last.' + r.sid, ch);
    localStorage.setItem('suspense.lastServer', r.sid);
  }
  if (r.view === 'dm' && !S.dms.has(r.ch)) return navigate('/', true);
  if (r.mid) {
    // jump to a message: open the channel focused on it, then drop the id from the URL
    pendingFocus = r.mid;
    const clean = r.view === 'dm' ? `/dm/${r.ch}` : `/s/${r.sid}/${r.ch}`;
    history.replaceState(null, '', clean);
    r.mid = null;
    if (view && view.jumpTo && S.route.ch === r.ch) { view.jumpTo(pendingFocus); pendingFocus = null; return; }
  }
  const key = JSON.stringify(r);
  const changed = key !== lastRouteKey || (!view && !els.stageWrap);
  lastRouteKey = key;
  S.route = r;
  if (changed) els.app && els.app.classList.remove('drawer');
  renderRail();
  renderSide();
  if (changed) renderMain(); else { renderHead(); renderStageMaybe(); }
  renderMembers();
}
let lastRouteKey = '';

// ---------- boot ----------
export function startApp(socket) {
  sock = socket;
  setChatSocket(socket);
  initVoice(socket);
  const root = document.getElementById('root');
  clear(root);
  els.rail = h('nav.rail');
  els.side = h('aside.side');
  els.main = h('main.main');
  els.members = h('aside.members.scroll');
  els.app = h('div.app', null, els.rail, els.side, els.main, els.members);
  root.append(els.app);
  els.app.addEventListener('click', (e) => { if (e.target === els.app) els.app.classList.remove('drawer'); });

  on('nav', () => route());
  on('unread', () => { renderRail(); renderSideLists(); updateTitle(); });
  on('presence', () => { renderMembers(); renderSideLists(); });
  on('members', () => renderMembers());
  on('users', () => { renderMembers(); renderSideLists(); renderMe(); renderHead(); });
  on('voice', () => { renderSideLists(); renderStageMaybe(); AP.syncBotAudio(call.ch); });
  on('call', () => { renderRail(); renderSideLists(); renderCallPanel(); renderMe(); renderStageMaybe(); AP.syncBotAudio(call.ch); });
  on('speaking', () => updateSpeaking());
  on('ptt', () => { updateSpeaking(); const ph = document.querySelector('.ptt-hint'); if (ph) ph.classList.toggle('down', call.pttDown); });
  on('act', () => renderStageMaybe());
  on('channel', (id) => { if (id === S.route.ch) renderHead(); });
  on('dm', (id) => { if (id === S.route.ch) { renderHead(); renderMembers(); } });
  on('prefs', () => { renderSideLists(); renderRail(); renderHead(); });
  on('rel', () => { renderSideLists(); });
  on('saved', () => renderHead());
  on('server.gone', (sid) => { if (S.route.sid === sid) { toast('You\'re no longer in that server'); navigate('/', true); } });
  on('channel.gone', (id) => { if (S.route.ch === id) navigate(S.route.sid ? `/s/${S.route.sid}` : '/', true); });
  on('msg', ({ msg }) => {
    notify(msg); readAloud(msg);
    if (msg.fx && msg.ch === S.route.ch) requestAnimationFrame(() => EX.playEffect(msg.fx, document.querySelector(`.msg[data-id="${msg.id}"]`)));
  });
  for (const t of ['story', 'story.gone', 'story.view']) on('raw:' + t, (m) => EX.onStoryEvent(m));
  EX.loadStories();
  on('call', () => LK.setAutoStreamer(!!call.screen));
  rememberAccount();
  on('remind', (m) => reminder(m));
  on('raw:notice', (m) => toast(m.text, true));
  on('raw:e2e.key', (m) => SEC.onSocket(m));
  on('raw:e2e.link', (m) => SEC.onSocket(m));
  X.onChange((w) => { if (w && w.keyChanged) { const d = S.route.ch && S.dms.get(S.route.ch); if (d && d.users.includes(w.keyChanged)) toast(`${displayName(w.keyChanged)}'s safety number changed`); } renderHead(); });
  SEC.setupBanner(document.body);
  on('raw:ring', (m) => showRing(m));
  on('raw:ring.stop', (m) => hideRing(m.ch));
  on('raw:ring.declined', (m) => { if (call.ch === m.ch) toast(`${displayName(m.uid)} declined the call`); });
  on('raw:error', (m) => toast(m.error, true));
  on('event.start', (m) => { const e = m.event; if (e && (e.going || e.creator === S.me.id)) toast(`${e.name} is starting`); });
  on('server', (sid) => { if (sid && sid === S.route.sid) { renderHead(); renderSide(); gateCheck(); if (view && view.refresh) view.refresh(); } });
  on('channel', (id) => { if (id === S.route.ch && view && view.refresh) view.refresh(); });

  setProfileActions((uid) => {
    if (uid === S.me.id) return h('div.acts', null, h('button.btn', { onclick: () => { closePop(); M.userSettings(); } }, icon('edit', 'sm'), 'Edit profile'));
    const inCall = call.ch && [...call.peers.values()].some(p => p.uid === uid);
    const rel = S.rel[uid];
    const more = h('button.btn', { title: 'More', onclick: () => menu(more, [
      rel === 'friend' ? { label: 'Remove friend', icon: 'x', run: () => api('DELETE', '/friends/' + uid) }
        : rel === 'out' ? { label: 'Cancel request', icon: 'x', run: () => api('DELETE', '/friends/' + uid) }
        : rel !== 'block' ? { label: rel === 'in' ? 'Accept friend request' : 'Add friend', icon: 'userPlus', run: () => api('POST', '/friends', { uid }).then(r => toast(r.state === 'friend' ? 'You\'re now friends' : 'Request sent')).catch(x => toast(x.message, true)) } : null,
      rel === 'block' ? { label: 'Unblock', icon: 'block', run: () => api('DELETE', '/blocks/' + uid) } : { label: 'Block', icon: 'block', danger: true, run: () => blockUser(uid) },
      S.route.ch ? AP.appMenuItems(S.route.ch, 2, uid, more) : null,
      { label: 'Report', icon: 'flag', danger: true, run: () => MOD.reportModal({ kind: 'user', target: uid, sid: S.route.sid && S.servers.get(S.route.sid) && S.servers.get(S.route.sid).members.includes(uid) ? S.route.sid : null }) },
      ...(S.route.sid && MOD.memberModItems(S.route.sid, uid).length ? ['-', ...MOD.memberModItems(S.route.sid, uid)] : []),
      '-',
      { label: 'Copy username', icon: 'copy', run: () => copyText(user(uid).name) },
      devMode() ? { label: 'Copy user ID', icon: 'hashId', run: () => copyText(uid) } : null,
    ], { place: 'bottom-end' }) }, icon('dots', 'sm'));
    return [
      h('div.acts', null,
        h('button.btn.primary', { onclick: () => { closePop(); openDm(uid); } }, icon('msg', 'sm'), 'Message'),
        h('button.btn', { title: 'Call', onclick: () => { closePop(); openDm(uid, true); } }, icon('phone', 'sm')),
        more),
      inCall ? h('label.field', { style: { marginTop: '14px', marginBottom: 0 } }, h('span', null, 'User volume'),
        h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: userVolume(uid), style: { width: '100%' }, oninput: (e) => setUserVolume(uid, +e.target.value) })) : null,
    ];
  });

  els.main.addEventListener('dragover', (e) => { if (view && view.dropFiles && e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  els.main.addEventListener('drop', (e) => { if (view && view.dropFiles && e.dataTransfer.files.length) { e.preventDefault(); view.dropFiles([...e.dataTransfer.files]); } });

  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || document.querySelector('.keycap.rec')) return;
    const K = (a) => LK.keyIs(e, a);
    const modalOpen = () => document.querySelector('.scrim:not(.out)');
    if (K('mute')) { e.preventDefault(); if (call.ch) toggleMute(); }
    else if (K('deafen')) { e.preventDefault(); if (call.ch) toggleDeaf(); }
    else if (K('camera')) { e.preventDefault(); if (call.ch) toggleCam(); }
    else if (K('leave')) { e.preventDefault(); if (call.ch) leave(); }
    else if (K('search')) { const i = els.head && els.head.querySelector('.search-box input'); if (i) { e.preventDefault(); i.focus(); } }
    else if (K('switcher')) { e.preventDefault(); if (!modalOpen()) M.quickSwitcher(navigate); }
    else if (K('prev') || K('next')) { e.preventDefault(); stepChannel(K('prev') ? -1 : 1, false); }
    else if (K('prevUnread') || K('nextUnread')) { e.preventDefault(); stepChannel(K('prevUnread') ? -1 : 1, true); }
    else if (K('settings')) { e.preventDefault(); if (!modalOpen()) M.userSettings(); }
    else if (K('streamer')) { e.preventDefault(); LK.setStreamer(!LK.streamerOn()); }
    else if (K('inbox')) { const b = els.head && els.head.querySelector('.icon-btn[title="Mentions"]'); if (b) { e.preventDefault(); inboxPanel(b); } }
    if (e.key === 'Escape' && view && view.focus && !document.querySelector('.scrim:not(.out), .pop:not(.out)') && document.activeElement.tagName !== 'TEXTAREA') markCurrentRead();
    if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key.length === 1 && view && view.focus && !document.querySelector('.scrim:not(.out), .pop:not(.out)') && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) view.focus();
  });

  if (location.pathname === '/' && localStorage.getItem('suspense.lastServer') && S.servers.has(localStorage.getItem('suspense.lastServer')) && !sessionStorage.getItem('suspense.booted')) {
    sessionStorage.setItem('suspense.booted', '1');
    history.replaceState(null, '', '/s/' + localStorage.getItem('suspense.lastServer'));
  }
  route();
  updateTitle();
}

function markCurrentRead() {
  const ch = S.route.ch;
  const c = ch && S.channels.get(ch);
  if (!c || !c.last) return;
  S.holdRead.delete(ch);
  api('POST', `/channels/${ch}/read`, { id: c.last }).catch(() => {});
}

function markServerRead(s) {
  for (const c of s.channels) if (!isVoiceKind(c.kind) && isUnread(c.id)) api('POST', `/channels/${c.id}/read`, { id: c.last }).catch(() => {});
}

// Alt+Up/Down walks channels; with Shift it only stops at unread ones.
function stepChannel(dir, unreadOnly) {
  const r = S.route;
  let list;
  if (r.view === 'server') list = S.servers.get(r.sid).channels.filter(c => !isVoiceKind(c.kind)).map(c => ({ path: `/s/${r.sid}/${c.id}`, id: c.id }));
  else list = sortedDms().map(d => ({ path: '/dm/' + d.id, id: d.id }));
  const i = list.findIndex(x => x.id === r.ch);
  for (let k = 1; k <= list.length; k++) {
    const x = list[(i + dir * k + list.length * 2) % list.length];
    if (!unreadOnly || isUnread(x.id) || S.dmUnread[x.id]) { navigate(x.path); return; }
  }
}

export async function openDm(uid, startCall) {
  try {
    const d = await api('POST', '/dms', { uid });
    putDm(d);
    navigate('/dm/' + d.id);
    if (startCall) join(d.id);
  } catch (x) { toast(x.message, true); }
}

const sortedDms = () => [...S.dms.values()].filter(d => !isRequest(d) && !isIgnored(d)).sort((a, b) => (b.last || b.id).localeCompare(a.last || a.id));
const serverMentions = (s) => isMuted(s.id) ? 0 : s.channels.reduce((n, c) => n + (isMuted(c.id) ? 0 : (S.mentions[c.id] || 0)), 0);
const chanUnread = (c) => !isVoiceKind(c.kind) && !isMuted(c.id) && !isMuted(c.sid) && notifyLevel(c.id) !== 'none' && isUnread(c.id);

// ---------- rail ----------
// The rail order is a synced pref: server ids and folders { f, n, c, s: [ids] }.
function railLayout() {
  const saved = pref('rail');
  const out = [], seen = new Set();
  if (Array.isArray(saved)) for (const e of saved) {
    if (typeof e === 'string') { if (S.servers.has(e) && !seen.has(e)) { out.push(e); seen.add(e); } }
    else if (e && e.f && Array.isArray(e.s)) { const ids = e.s.filter(id => S.servers.has(id) && !seen.has(id)); ids.forEach(id => seen.add(id)); if (ids.length) out.push({ ...e, s: ids }); }
  }
  for (const id of S.servers.keys()) if (!seen.has(id)) out.push(id);
  return out;
}
const saveRail = (layout) => { S.prefs.rail = JSON.stringify(layout); railSig = ''; renderRail(); api('PUT', '/prefs', { k: 'rail', v: layout }).catch(x => toast(x.message, true)); };
const openFolders = () => new Set(JSON.parse(localStorage.getItem('suspense.folders') || '[]'));
function toggleFolder(id) {
  const o = openFolders();
  o.has(id) ? o.delete(id) : o.add(id);
  localStorage.setItem('suspense.folders', JSON.stringify([...o]));
  const el = els.rail.querySelector(`.rail-folder[data-folder="${id}"]`);
  if (el) { railSig = ''; renderRail(); }
}
function folderMenu(anchor, f) {
  menu(anchor, [
    { label: 'Folder settings', icon: 'edit', run: () => {
      const name = h('input.input', { value: f.n || '', maxLength: 32, placeholder: 'Folder' });
      let color = f.c || '#6b7cff';
      const sws = h('div.swatches.small');
      const draw = () => { clear(sws); for (const c of ['#6b7cff', '#ff5a36', '#f59e0b', '#34c06b', '#22d3ee', '#a855f7', '#ec4899', '#94a3b8']) sws.append(h('button' + (c === color ? '.on' : ''), { type: 'button', style: { background: c }, onclick: () => { color = c; draw(); } })); };
      draw();
      formModal({ title: 'Folder', fields: [h('label.field', null, h('span', null, 'Name'), name), h('div.field', null, h('span', null, 'Color'), sws)],
        submit: async (form, close) => { saveRail(railLayout().map(e => e.f === f.f ? { ...e, n: name.value.trim(), c: color } : e)); close(); } });
    } },
    { label: 'Ungroup', icon: 'x', run: () => saveRail(railLayout().flatMap(e => e.f === f.f ? e.s : [e])) },
  ], { place: 'right-start' });
}
function wireRailDrag(list) {
  let drag = null;
  const marks = () => list.querySelectorAll('.r-before, .r-merge').forEach(x => x.classList.remove('r-before', 'r-merge'));
  list.addEventListener('dragstart', (e) => {
    const el = e.target.closest('[data-rdrag]');
    if (!el) return;
    e.stopPropagation();
    drag = el.dataset.rdrag;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', drag);
    requestAnimationFrame(() => el.classList.add('dragging'));
  });
  list.addEventListener('dragend', () => { list.querySelectorAll('.dragging').forEach(x => x.classList.remove('dragging')); marks(); drag = null; });
  const target = (e) => {
    let el = e.target.closest('[data-rdrag]');
    if (!el || el.dataset.rdrag === drag) return null;
    if (el.dataset.rdrag.startsWith('f:') && el.contains(list.querySelector(`[data-rdrag="${drag}"]`)) && !e.target.closest('.folder-btn')) return null;
    const r = (el.querySelector('.rail-btn') || el).getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    const merge = !drag.startsWith('f:') && y > 0.28 && y < 0.72;
    return { el, id: el.dataset.rdrag, merge, after: y >= 0.72 };
  };
  list.addEventListener('dragover', (e) => {
    if (!drag) return;
    const t = target(e);
    marks();
    if (!t) return;
    e.preventDefault();
    (t.merge ? t.el : t.el).classList.add(t.merge ? 'r-merge' : 'r-before');
  });
  list.addEventListener('drop', (e) => {
    if (!drag) return;
    const t = target(e);
    marks();
    if (!t) return;
    e.preventDefault();
    let L = railLayout();
    // take the dragged thing out
    let moving;
    if (drag.startsWith('f:')) { const i = L.findIndex(x => x.f === drag.slice(2)); moving = L[i]; L.splice(i, 1); }
    else { moving = drag; L = L.map(x => typeof x === 'string' ? x : { ...x, s: x.s.filter(id => id !== drag) }).filter(x => x === drag ? false : typeof x === 'string' || x.s.length); }
    const tid = t.id.startsWith('f:') ? t.id.slice(2) : t.id;
    const inFolder = (sid) => L.find(x => typeof x !== 'string' && x.s.includes(sid));
    if (t.merge) {
      if (t.id.startsWith('f:')) { L = L.map(x => x.f === tid ? { ...x, s: [...x.s, moving] } : x); }
      else {
        const host = inFolder(tid);
        if (host) host.s.splice(host.s.indexOf(tid) + 1, 0, moving);
        else { const i = L.indexOf(tid); L.splice(i, 1, { f: Math.random().toString(36).slice(2, 10), n: '', c: '#6b7cff', s: [tid, moving] }); }
      }
    } else {
      const host = !t.id.startsWith('f:') && inFolder(tid);
      if (host && typeof moving === 'string') host.s.splice(host.s.indexOf(tid) + (t.after ? 1 : 0), 0, moving);
      else {
        let i = t.id.startsWith('f:') ? L.findIndex(x => x.f === tid) : L.findIndex(x => x === tid || (typeof x !== 'string' && x.s.includes(tid)));
        if (i < 0) i = L.length; else if (t.after) i++;
        L.splice(i, 0, moving);
      }
    }
    saveRail(L);
  });
}

let railSig = '', railSeen = new Set();
function renderRail() {
  const r = els.rail;
  if (!r) return;
  const dmAlerts = sortedDms().filter(d => S.dmUnread[d.id] && !isMuted(d.id) && !(S.route.view === 'dm' && S.route.ch === d.id));
  const servers = [...S.servers.values()];
  const reqs = [...S.dms.values()].filter(isRequest).length;
  const pendingFriends = Object.values(S.rel).filter(x => x === 'in').length;
  const sig = JSON.stringify([dmAlerts.map(d => [d.id, S.dmUnread[d.id], d.group ? d.icon : user(dmOther(d)).avatar]), reqs + pendingFriends,
    servers.map(s => [s.id, s.name, s.icon, serverMentions(s), !!(call.ch && s.channels.some(c => c.id === call.ch))]), S.prefs.rail, localStorage.getItem('suspense.folders')]);
  if (sig !== railSig) {
    railSig = sig;
    clear(r);
    const home = h('div.rail-item', { dataset: { home: '1' } },
      h('button.rail-btn.rail-logo', { title: 'Messages', onclick: () => navigate('/') }, logo()),
      reqs + pendingFriends ? h('span.rail-badge', null, reqs + pendingFriends) : null);
    const list = h('div.rail-list');
    const seen = new Set();
    for (const d of dmAlerts) {
      const other = dmOther(d);
      seen.add('d' + d.id);
      list.append(h('div.rail-item' + (railSeen.has('d' + d.id) ? '' : '.enter'), null, h('button.rail-btn.has-img', { title: d.group ? dmTitle(d) : displayName(other), style: { borderRadius: '50%' }, onclick: () => navigate('/dm/' + d.id) }, d.group ? groupIcon(d, 44) : avatar(other, 44)),
        h('span.rail-badge', null, S.dmUnread[d.id] > 99 ? '99+' : S.dmUnread[d.id])));
    }
    list.append(h('div.rail-sep'));
    const serverItem = (s) => {
      const mentions = serverMentions(s);
      const voiceHere = call.ch && s.channels.some(c => c.id === call.ch);
      seen.add(s.id);
      const btn = h('button.rail-btn' + (s.icon ? '.has-img' : ''), {
        title: s.name,
        onclick: () => navigate(`/s/${s.id}`),
        oncontextmenu: (e) => { e.preventDefault(); serverMenu(btn, s, 'right-start'); },
      }, serverIcon(s));
      return h('div.rail-item' + (railSeen.size && !railSeen.has(s.id) ? '.enter' : '') + (isMuted(s.id) ? '.muted' : ''), { dataset: { sid: s.id, rdrag: s.id }, draggable: true }, btn,
        mentions ? h('span.rail-badge', null, mentions) : voiceHere ? h('span.rail-badge', { style: { background: 'var(--ok)', minWidth: '10px', height: '10px', padding: 0 } }) : null);
    };
    for (const e of railLayout()) {
      if (typeof e === 'string') { const sv = S.servers.get(e); if (sv) list.append(serverItem(sv)); continue; }
      const svs = e.s.map(id => S.servers.get(id)).filter(Boolean);
      if (!svs.length) continue;
      const open = openFolders().has(e.f);
      const n = svs.reduce((a, sv) => a + serverMentions(sv), 0);
      const unread = svs.some(sv => !isMuted(sv.id) && sv.channels.some(chanUnread));
      const fbtn = h('button.rail-btn.folder-btn', { title: e.n || 'Folder', style: { '--fc': e.c || '#6b7cff' }, onclick: () => toggleFolder(e.f), oncontextmenu: (ev) => { ev.preventDefault(); folderMenu(fbtn, e); } },
        open ? icon('folder') : h('span.mini-grid', null, svs.slice(0, 4).map(sv => serverIcon(sv, 18))));
      list.append(h('div.rail-folder' + (open ? '.open' : '') + (unread && !open ? '.unread' : ''), { dataset: { folder: e.f, rdrag: 'f:' + e.f }, draggable: true, style: { '--fc': e.c || '#6b7cff' } },
        h('div.rail-item', null, fbtn, n && !open ? h('span.rail-badge', null, n) : null),
        h('div.folder-body', null, h('div.folder-inner', null, svs.map(serverItem)))));
    }
    wireRailDrag(list);
    railSeen = seen;
    const add = h('button.rail-btn.ghost', { title: 'Add a server', onclick: () => menu(add, [
      { label: 'Create a server', icon: 'plus', run: () => M.createServer(navigate) },
      { label: 'Join a server', icon: 'link', run: () => M.joinServer(navigate) },
    ], { place: 'right-start' }) }, icon('plus'));
    list.append(h('div.rail-item', null, add),
      h('div.rail-item', { dataset: { explore: '1' } }, h('button.rail-btn.ghost', { title: 'Explore', onclick: () => navigate('/explore') }, icon('compass'))));
    r.append(home, h('div.rail-scroll', null, list));
  }
  r.querySelector('[data-home]').classList.toggle('active', !['server', 'explore', 'template'].includes(S.route.view));
  r.querySelector('[data-explore]')?.classList.toggle('active', S.route.view === 'explore');
  r.querySelectorAll('.rail-item[data-sid]').forEach(it => {
    const s = S.servers.get(it.dataset.sid);
    const active = S.route.view === 'server' && S.route.sid === it.dataset.sid;
    it.classList.toggle('active', active);
    it.classList.toggle('unread', !!s && !active && !isMuted(s.id) && s.channels.some(chanUnread));
  });
}

function serverMenu(anchor, s, place = 'bottom-start') {
  const owner = s.owner === S.me.id;
  const P = permsOf(s.id);
  const settings = ['manageServer', 'manageRoles', 'kick', 'ban', 'timeout', 'manageMessages', 'viewAudit', 'viewInsights', 'manageEmoji'].some(x => P.has(x));
  menu(anchor, [
    P.has('createInvite') ? { label: 'Invite people', icon: 'userPlus', run: () => M.invite(s) } : null,
    settings ? { label: 'Server settings', icon: 'gear', run: () => M.serverSettings(s, navigate) } : null,
    s.openReports ? { label: `Reports · ${s.openReports}`, icon: 'flag', run: () => M.serverSettings(s, navigate, 'reports') } : null,
    P.has('manageChannels') ? { label: 'Create channel', icon: 'plus', run: () => SV.createChannel(s, 'text', navigate) } : null,
    P.has('manageChannels') ? { label: 'Create category', icon: 'folder', run: () => SV.createCategory(s) } : null,
    { label: 'Events', icon: 'calendar', run: () => SV.eventsModal(s, navigate) },
    '-',
    { label: 'Mark as read', icon: 'check', run: () => markServerRead(s) },
    { label: 'Notification settings', icon: 'bell', run: () => notifyMenu(anchor, s.id, 'server', place) },
    { label: 'Edit server profile', icon: 'edit', run: () => SV.serverProfileModal(s) },
    { label: 'Custom emoji', icon: 'smile', run: () => M.serverSettings(s, navigate, 'emoji') },
    devMode() ? { label: 'Copy server ID', icon: 'hashId', run: () => copyText(s.id) } : null,
    '-',
    owner ? { label: 'Delete server', icon: 'trash', danger: true, run: () => M.deleteServer(s, navigate) }
      : { label: 'Leave server', icon: 'out', danger: true, run: () => M.leaveServer(s, navigate) },
    owner ? null : { label: 'Report server', icon: 'flag', danger: true, run: () => MOD.reportModal({ kind: 'server', target: s.id }) },
  ], { place });
}

function channelMenu(anchor, s, c, place = 'right-start') {
  const manage = c.kind === 'thread' ? (c.owner === S.me.id || can(s.id, 'manageThreads', c.id)) : can(s.id, 'manageChannels', c.id);
  const isCat = c.kind === 'category';
  menu(anchor, [
    !isCat && !isVoiceKind(c.kind) ? { label: 'Mark as read', icon: 'check', run: () => api('POST', `/channels/${c.id}/read`, { id: c.last }) } : null,
    isCat ? { label: 'Mark as read', icon: 'check', run: () => s.channels.filter(x => x.cat === c.id && isUnread(x.id)).forEach(x => api('POST', `/channels/${x.id}/read`, { id: x.last }).catch(() => {})) } : null,
    !isCat && !isVoiceKind(c.kind) ? { label: 'Notification settings', icon: 'bell', run: () => notifyMenu(anchor, c.id, c.kind === 'thread' ? 'thread' : 'channel', place) } : null,
    isCat ? { label: collapsed(c.id) ? 'Expand' : 'Collapse', icon: 'down', run: () => toggleCat(c.id) } : null,
    !isCat ? { label: 'Copy link', icon: 'link', run: () => copyText(`${location.origin}/s/${s.id}/${c.id}`) } : null,
    c.kind === 'news' ? { label: 'Follow', icon: 'megaphone', run: () => SV.followModal(c) } : null,
    devMode() ? { label: 'Copy ID', icon: 'hashId', run: () => copyText(c.id) } : null,
    manage ? '-' : null,
    manage && !isCat && c.kind !== 'thread' ? { label: 'Move to', icon: 'folder', run: () => SV.moveToMenu(anchor, s, c) } : null,
    manage && isCat ? { label: 'Create channel', icon: 'plus', run: () => SV.createChannel(s, 'text', navigate, c.id) } : null,
    manage ? { label: c.kind === 'thread' ? 'Edit thread' : isCat ? 'Edit category' : 'Edit channel', icon: 'gear', run: () => M.channelSettings(c) } : null,
    manage && ['text', 'news', 'forum', 'media'].includes(c.kind) ? (() => {
      const ev = (c.ow ? (typeof c.ow === 'string' ? JSON.parse(c.ow) : c.ow) : []).find(o => o.id === s.id);
      const locked = !!(ev && String(ev.deny || '').split(',').includes('send'));
      return { label: locked ? 'Unlock channel' : 'Lock channel', icon: 'lock', run: () => api('POST', `/channels/${c.id}/lock`, { on: !locked }).then(() => toast(locked ? 'Unlocked' : 'Locked. Only mods can talk')).catch(x => toast(x.message, true)) };
    })() : null,
  ], { place });
}

const collapsedSet = () => new Set(JSON.parse(localStorage.getItem('suspense.collapsed') || '[]'));
const collapsed = (id) => collapsedSet().has(id);
function toggleCat(id) {
  const c = collapsedSet();
  c.has(id) ? c.delete(id) : c.add(id);
  localStorage.setItem('suspense.collapsed', JSON.stringify([...c]));
  const g = els.sideBody && els.sideBody.querySelector(`.cat-group[data-cat="${id}"]`);
  if (g) g.classList.toggle('closed', c.has(id));
}

// Drag a channel onto another channel (drops before it) or onto a category label (drops at its end).
function wireDrag(body, s) {
  let dragId = null;
  const clearMarks = () => body.querySelectorAll('.drop-before, .drop-into').forEach(x => x.classList.remove('drop-before', 'drop-into'));
  body.addEventListener('dragstart', (e) => {
    const el = e.target.closest('[data-drag]');
    if (!el) return;
    dragId = el.dataset.drag;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragId);
    requestAnimationFrame(() => el.classList.add('dragging'));
  });
  body.addEventListener('dragend', (e) => { e.target.closest && e.target.closest('[data-drag]')?.classList.remove('dragging'); clearMarks(); dragId = null; });
  body.addEventListener('dragover', (e) => {
    if (!dragId) return;
    const el = e.target.closest('[data-drag]');
    if (!el || el.dataset.drag === dragId) return;
    e.preventDefault();
    clearMarks();
    const dragged = S.channels.get(dragId), target = S.channels.get(el.dataset.drag);
    if (!dragged || !target) return;
    if (target.kind === 'category' && dragged.kind !== 'category') el.classList.add('drop-into');
    else if (dragged.kind === 'category' && target.kind !== 'category') return;
    else el.classList.add('drop-before');
  });
  body.addEventListener('drop', (e) => {
    if (!dragId) return;
    const el = e.target.closest('[data-drag]');
    clearMarks();
    if (!el || el.dataset.drag === dragId) return;
    e.preventDefault();
    const dragged = S.channels.get(dragId), target = S.channels.get(el.dataset.drag);
    if (!dragged || !target) return;
    if (dragged.kind === 'category') { if (target.kind === 'category') SV.moveTo(s, dragged, null, target.id); return; }
    if (target.kind === 'category') SV.moveTo(s, dragged, target.id);
    else SV.moveTo(s, dragged, target.cat || null, target.id);
  });
}

// ---------- sidebar ----------
let sideKey = '';
function renderSide() {
  const r = S.route;
  const sv = S.servers.get(r.sid) || {};
  const key = r.view === 'server' ? ['s', r.sid, sv.name, sv.banner, sv.tag, sv.tagcolor, sv.openReports, sv.invpause > Date.now(), sv.dmpause > Date.now(), MOD.isTimedOut(r.sid)].join(':') : 'dm';
  if (key === sideKey && els.sideBody) { renderSideLists(); return; }
  sideKey = key;
  sideSig = '';
  const side = els.side;
  clear(side);
  if (r.view === 'server') {
    const s = S.servers.get(r.sid);
    const head = h('button.side-head' + (s.banner ? '.has-banner' : ''), { onclick: () => serverMenu(head, s), style: s.banner ? { '--banner': `url(${fileUrl(s.banner)})` } : {} },
      h('span.grow', null, s.name), s.tag ? h('span.stag', { style: { '--tc': s.tagcolor || 'var(--accent)' } }, s.tag) : null,
      s.openReports ? h('span.rep-count', { title: 'Open reports' }, s.openReports) : null, icon('down', 'sm'));
    side.append(head);
    const pills = [];
    if (s.invpause > Date.now()) pills.push(h('span.lock-pill', null, icon('lock', 'sm'), 'Invites paused'));
    if (s.dmpause > Date.now()) pills.push(h('span.lock-pill', null, icon('lock', 'sm'), 'DMs paused'));
    if (MOD.isTimedOut(s.id)) pills.push(h('span.lock-pill.warn', null, icon('clock', 'sm'), 'Timed out'));
    if (pills.length) side.append(h('div.lock-pills', null, pills));
  } else {
    side.append(h('div.side-head', null, h('span.grow', null, 'Messages'),
      h('button.icon-btn', { title: 'New message', onclick: () => newMessageModal(openDm, navigate) }, icon('plus', 'sm'))));
  }
  els.sideBody = h('div.side-body.scroll');
  els.callPanel = h('div');
  els.me = h('div.me-panel');
  side.append(els.sideBody, els.callPanel, els.me);
  callPanelFor = null;
  renderSideLists();
  renderCallPanel();
  renderMe();
}

let sideSig = '', seenVoice = new Set();
function renderSideLists() {
  if (!els.sideBody) return;
  const body = els.sideBody;
  const r = S.route;
  let sig;
  if (r.view === 'server') {
    const s = S.servers.get(r.sid);
    if (!s) return;
    sig = JSON.stringify([s.id, [...permsOf(s.id)].length, !!s.rules, (s.welcome || {}).items, (s.events || []).map(e => [e.id, e.live]), s.channels.map(c => [c.id, c.name, c.kind, c.parent, c.cat, c.ow, c.nsfw, c.archived, S.mentions[c.id] || 0, isMuted(c.id)]),
      s.channels.filter(c => isVoiceKind(c.kind)).map(c => [c.vstatus, participants(c.id).map(p => [p.cid, displayName(p.uid), user(p.uid).avatar, p.muted, p.deaf, p.video, p.screen, p.smute, p.sdeaf, p.suppress, p.hand, p.dev])])]);
  } else {
    const dms = sortedDms();
    const reqs = [...S.dms.values()].filter(isRequest).length;
    const pend = Object.values(S.rel).filter(x => x === 'in').length;
    sig = JSON.stringify(['dm', reqs, pend, pref('labels'), EX.activeLabel(), dms.map(d => { const o = dmOther(d), u = user(o); return [d.id, dmTitle(d), d.icon, d.users.length, u.avatar, u.status, u.semoji, u.presence, u.plate, u.deco, u.act && u.act.name, displayName(o, null), S.online.has(o), participants(d.id).length > 0, S.dmUnread[d.id] || 0, isMuted(d.id)]; })]);
  }
  if (sig !== sideSig) {
    const prevSig = sideSig;
    sideSig = sig;
    const top = body.scrollTop;
    clear(body);
    if (r.view === 'server') {
      const s = S.servers.get(r.sid);
      const manage = can(s.id, 'manageChannels');
      const top = h('div.side-group.side-top');
      const live = (s.events || []).filter(e => e.live).length;
      if ((s.welcome && s.welcome.items && s.welcome.items.length) || s.rules) top.append(h('button.chan', { dataset: { ch: 'guide' }, onclick: () => navigate(`/s/${s.id}/guide`) }, h('span.ci', null, icon('compass')), h('span.name', null, 'Server guide')));
      top.append(h('button.chan' + (live ? '.live-ev' : ''), { onclick: () => SV.eventsModal(s, navigate) }, h('span.ci', null, icon('calendar')), h('span.name', null, live ? 'Event happening now' : (s.events || []).length ? `${s.events.length} event${s.events.length > 1 ? 's' : ''}` : 'Events'), live ? h('span.count.ok', null, 'LIVE') : null));
      body.append(top);
      const chans = s.channels.filter(c => c.kind !== 'thread');
      const rowsFor = (c) => {
        const out = channelRow(s, c, manage, !!prevSig);
        if (['text', 'news'].includes(c.kind)) {
          const threads = s.channels.filter(t => t.kind === 'thread' && t.parent === c.id && !t.archived)
            .sort((a, b) => (b.last || b.id).localeCompare(a.last || a.id)).slice(0, 6);
          if (threads.length) {
            const tg = h('div.thread-rows');
            for (const t of threads) tg.append(h('button.chan.thread-row' + (isMuted(t.id) ? '.muted' : ''), { dataset: { ch: t.id }, onclick: () => navigate(`/s/${s.id}/${t.id}`), oncontextmenu: (e) => { e.preventDefault(); channelMenu(e.currentTarget, s, t); } },
              h('i.branch'), h('span.name', null, t.name), S.mentions[t.id] ? h('span.count', null, S.mentions[t.id]) : null));
            out.push(tg);
          }
        }
        return out;
      };
      const loose = chans.filter(c => c.kind !== 'category' && !c.cat);
      if (loose.length) body.append(h('div.side-group', null, ...loose.flatMap(rowsFor)));
      for (const cat of chans.filter(c => c.kind === 'category')) {
        const kids = chans.filter(c => c.cat === cat.id);
        const label = h('div.side-label.cat-label' + (kids.some(chanUnread) ? '.unread' : ''), { draggable: manage, dataset: { drag: cat.id }, onclick: () => toggleCat(cat.id), oncontextmenu: (e) => { e.preventDefault(); channelMenu(e.currentTarget, s, cat); } },
          icon('down', 'sm chev'), h('span', null, cat.name),
          manage ? h('button', { title: 'Create channel', onclick: (e) => { e.stopPropagation(); SV.createChannel(s, 'text', navigate, cat.id); } }, icon('plus', 'sm')) : null);
        body.append(h('div.side-group.cat-group' + (collapsed(cat.id) ? '.closed' : ''), { dataset: { cat: cat.id } }, label,
          h('div.cat-body', null, h('div.cat-inner', null, ...kids.flatMap(rowsFor)))));
      }
      if (manage) wireDrag(body, s);
    } else {
      const g = h('div.side-group');
      const pend = Object.values(S.rel).filter(x => x === 'in').length;
      const reqs = [...S.dms.values()].filter(isRequest).length;
      g.append(h('button.chan', { dataset: { ch: 'home' }, onclick: () => navigate('/') }, icon('users'), h('span.name', null, 'Friends'), pend ? h('span.count', null, pend) : null));
      if (reqs) g.append(h('button.chan', { dataset: { ch: 'requests' }, onclick: () => navigate('/requests') }, icon('inbox'), h('span.name', null, 'Message requests'), h('span.count', null, reqs)));
      const dms = sortedDms().filter(d => EX.dmPassesFilter(d.id));
      g.prepend(EX.storyStrip());
      if (dms.length || EX.activeLabel()) g.append(h('div.side-label', { style: { marginTop: '12px' } }, h('span', null, 'Direct messages')));
      const lf = EX.labelFilterBar();
      if (lf) g.append(lf);
      for (const d of dms) {
        const other = dmOther(d);
        const u = user(other);
        const inCall = participants(d.id).length > 0;
        const n = isMuted(d.id) ? 0 : S.dmUnread[d.id];
        const row = h('button.dm-row' + (isMuted(d.id) ? '.muted' : '') + (d.group ? '' : plateClass(u)), { dataset: { ch: d.id }, onclick: () => navigate('/dm/' + d.id), oncontextmenu: (e) => { e.preventDefault(); dmMenu(row, d); } },
          d.group ? groupIcon(d, 32) : avatar(other, 32, { status: true, ring: 'var(--bg-side)' }),
          h('span.name', null, d.group ? dmTitle(d) : displayName(other, null),
            inCall ? h('span.sub', { style: { color: 'var(--ok)' } }, 'In a call')
              : d.group ? h('span.sub', null, `${d.users.length} members`)
              : u.act ? h('span.sub', null, activityLine(u))
              : (u.status || u.semoji) ? h('span.sub', null, statusLine(other)) : null),
          EX.labelDots(d.id),
          n ? h('span.chan', { style: { width: 'auto', height: 'auto', padding: 0 } }, h('span.count', null, n)) : null,
          h('span.row-x', { title: 'More', onclick: (e) => { e.stopPropagation(); dmMenu(row, d); } }, icon('dots', 'sm')));
        g.append(row);
      }
      body.append(g);
    }
    body.scrollTop = top;
    updateSpeaking();
  }
  body.querySelectorAll('[data-ch]').forEach(el => {
    const id = el.dataset.ch;
    const active = id === 'home' ? r.view === 'home' : id === 'requests' ? r.view === 'requests' : r.ch === id;
    el.classList.toggle('active', active);
    const c = S.channels.get(id);
    if (el.classList.contains('chan') && c) el.classList.toggle('unread', !active && chanUnread(c));
    if (el.classList.contains('dm-row')) el.classList.toggle('unread', !!S.dmUnread[id] && !isMuted(id));
  });
}

function dmMenu(anchor, d) {
  menu(anchor, [
    { label: 'Mark as read', icon: 'check', run: () => d.last && api('POST', `/channels/${d.id}/read`, { id: d.last }) },
    { label: 'Notification settings', icon: 'bell', run: () => notifyMenu(anchor, d.id, 'conversation', 'right-start') },
    d.group ? { label: 'Edit group', icon: 'edit', run: () => groupSettings(d) } : null,
    d.group ? { label: 'Add people', icon: 'userPlus', run: () => addToGroup(d) } : null,
    !d.group ? { label: 'Profile', icon: 'users', run: () => profileCard(anchor, dmOther(d)) } : null,
    { label: 'Labels', icon: 'tag', run: () => menu(anchor, EX.labelMenuItems(d), { place: 'right-start' }) },
    devMode() ? { label: 'Copy channel ID', icon: 'hashId', run: () => copyText(d.id) } : null,
    d.group ? '-' : null,
    d.group ? { label: 'Leave group', icon: 'out', danger: true, run: () => confirmModal('Leave group', `You won't get messages from ${dmTitle(d)} anymore.`, 'Leave', () => api('DELETE', `/dms/${d.id}/members/${S.me.id}`)) } : null,
  ], { place: 'right-start' });
}

function channelRow(s, c, manage, animate) {
  const rows = [];
  const tools = h('span.tools', null, h('span', { title: 'Channel options', onclick: (e) => { e.stopPropagation(); channelMenu(e.currentTarget, s, c); } }, icon(manage ? 'gear' : 'bell', 'sm')));
  const priv = (c.ow || (c.cat && (S.channels.get(c.cat) || {}).ow) || []).some(o => o.t === 'role' && o.id === s.id && (o.deny || '').split(',').includes('view'));
  const drag = manage ? { draggable: true } : {};
  if (!isVoiceKind(c.kind)) {
    const m = isMuted(c.id) ? 0 : S.mentions[c.id];
    rows.push(h('button.chan' + (isMuted(c.id) ? '.muted' : ''), { ...drag, dataset: { ch: c.id, drag: c.id }, onclick: () => navigate(`/s/${s.id}/${c.id}`), oncontextmenu: (e) => { e.preventDefault(); channelMenu(e.currentTarget, s, c); } },
      h('span.ci', null, icon(SV.KIND_ICON[c.kind] || 'hash'), priv ? icon('lock', 'lockb') : null), h('span.name', null, c.name),
      m ? h('span.count', null, m) : null, tools));
  } else {
    const ps = participants(c.id);
    rows.push(h('button.chan', {
      ...drag,
      dataset: { ch: c.id, drag: c.id },
      onclick: () => { if (!can(s.id, 'connect', c.id)) return toast('You can\'t join that channel', true); navigate(`/s/${s.id}/${c.id}`); if (call.ch !== c.id) join(c.id); },
      oncontextmenu: (e) => { e.preventDefault(); channelMenu(e.currentTarget, s, c); },
    }, h('span.ci', null, icon(c.kind === 'stage' ? 'stage' : 'voice'), priv ? icon('lock', 'lockb') : null), h('span.name', null, c.name, c.vstatus ? h('small.vst', null, c.vstatus) : null), manage ? tools : null));
    if (ps.length) {
      const list = h('div.voice-users');
      for (const p of ps) {
        setTimeout(() => seenVoice.add(p.cid));
        const av = avatar(p.uid, 24);
        av.dataset.cid = p.cid;
        if (isSpeaking(p.cid)) av.classList.add('speaking');
        list.append(h('div.voice-user' + (animate && !seenVoice.has(p.cid) ? '.enter' : '') + (c.kind === 'stage' && p.suppress ? '.v-aud' : ''), {
          onclick: (e) => voiceUserMenu(e.currentTarget, c, { ...p, ch: c.id }),
          oncontextmenu: (e) => { e.preventDefault(); voiceUserMenu(e.currentTarget, c, { ...p, ch: c.id }); },
          onmouseenter: (e) => p.screen && call.ch === c.id && p.cid !== S.cid ? streamPeek(e.currentTarget, p) : null,
          onmouseleave: () => peekOff(),
        }, av, h('span.name', null, displayName(p.uid, s.id)),
          h('span.flags', null,
            p.hand ? icon('hand', 'handf') : null,
            p.screen ? h('span.live', null, 'LIVE') : null,
            p.video ? icon('video') : null,
            p.dev === 'mobile' ? icon('mobile') : null,
            p.sdeaf ? icon('headOff', 'forced') : p.deaf ? icon('headOff') : p.smute ? icon('micOff', 'forced') : (p.muted && !(c.kind === 'stage' && p.suppress)) ? icon('micOff') : null)));
      }
      rows.push(list);
    }
  }
  return rows;
}

let callPanelFor = null;
function renderCallPanel() {
  const box = els.callPanel;
  if (!box) return;
  clear(box);
  if (!call.ch) { callPanelFor = null; return; }
  const c = S.channels.get(call.ch);
  if (!c) return;
  let where;
  if (c.kind === 'dm') where = dmTitle(S.dms.get(c.id));
  else where = `${c.name} / ${S.servers.get(c.sid).name}`;
  const peers = [...call.peers.values()];
  const waiting = call.joining || peers.some(p => p.state !== 'connected');
  const alone = !call.joining && participants(call.ch).length <= 1;
  const panel = h('div.call-panel', null,
    h('div.top', null,
      h('div.state', null,
        h('b' + (waiting && !alone ? '.wait' : ''), null, call.joining ? 'Connecting…' : waiting && !alone ? 'Connecting…' : c.kind === 'dm' && alone ? 'Ringing…' : c.kind === 'stage' ? 'Stage connected' : 'Voice connected'),
        h('span', { onclick: () => navigate(c.kind === 'dm' ? '/dm/' + c.id : `/s/${c.sid}/${c.id}`) }, where)),
      peers.length && peers.every(p => p.verified) ? h('span.call-lock', { title: 'End-to-end encrypted. Every connection is signed by the other person\'s keys.' }, icon('lock', 'sm')) : null,
      h('button.icon-btn.danger', { title: 'Disconnect', onclick: () => leave() }, icon('hang'))),
    h('div.row', null,
      h('button.mini-btn' + (call.cam ? '.on' : ''), { onclick: () => toggleCam() }, icon(call.cam ? 'video' : 'videoOff', 'sm'), 'Video'),
      h('button.mini-btn' + (call.screen ? '.on' : ''), { onclick: () => toggleScreen() }, icon('screen', 'sm'), call.screen ? 'Stop' : 'Screen')),
    pttMode() ? h('div.ptt-hint' + (call.pttDown ? '.down' : ''), null, icon('mic', 'sm'), 'Hold ', h('kbd', null, keyLabel(pttKey())), ' to talk') : null);
  if (callPanelFor !== call.ch) panel.classList.add('enter');
  callPanelFor = call.ch;
  box.append(panel);
}

let prevMe = null;
function renderMe() {
  const box = els.me;
  if (!box) return;
  clear(box);
  const me = S.me;
  const sub = (me.status || me.semoji) ? statusLine(me.id) : h('span', null, me.presence === 'invisible' ? 'Invisible' : me.presence === 'dnd' ? 'Do Not Disturb' : me.presence === 'idle' ? 'Idle' : '@' + me.name);
  const card = h('button.me-card', { title: 'Set status', onclick: () => statusMenu(card) },
    avatar(me.id, 34, { status: true, ring: 'var(--bg-rail)' }),
    h('span.who', null, h('b', null, me.display), sub));
  const m = call.muted || call.deaf, d = call.deaf;
  const fm = prevMe && prevMe.m !== m ? '.flip' : '', fd = prevMe && prevMe.d !== d ? '.flip' : '';
  prevMe = { m, d };
  box.append(card,
    h('button.icon-btn' + fm + (call.muted || call.deaf ? '.off' : ''), { title: call.muted ? 'Unmute' : 'Mute', onclick: () => toggleMute() }, icon(call.muted || call.deaf ? 'micOff' : 'mic')),
    h('button.icon-btn' + fd + (call.deaf ? '.off' : ''), { title: call.deaf ? 'Undeafen' : 'Deafen', onclick: () => toggleDeaf() }, icon(call.deaf ? 'headOff' : 'head')),
    h('button.icon-btn', { title: 'Settings', onclick: () => M.userSettings() }, icon('gear')));
}

// ---------- main ----------
function renderMain() {
  if (view) { view.destroy(); view = null; }
  const main = els.main;
  clear(main);
  stageGone();
  peekOff();
  els.stageWrap = null;
  const r = S.route;
  els.head = h('header.main-head');
  main.append(els.head);
  renderHead();
  if (r.view === 'home' || r.view === 'requests') {
    view = r.view === 'home' ? friendsView(openDm, navigate) : requestsView((ch) => navigate('/dm/' + ch));
    view.el.classList.add('view-enter');
    main.append(view.el);
    return;
  }
  const simple = (el) => { el.classList.add('view-enter'); view = { el, destroy() {} }; main.append(h('div.main-scroll.scroll', null, el)); };
  if (r.view === 'explore') return simple(SV.discoverView(navigate));
  if (r.view === 'template') return simple(SV.templateView(r.code, navigate));
  if (r.ch === 'guide') { gateCheck(); return simple(SV.guideView(S.servers.get(r.sid), navigate)); }
  const c = S.channels.get(r.ch);
  if (!c) return;
  const nsfwOf = c.nsfw || (c.kind === 'thread' && (S.channels.get(c.parent) || {}).nsfw);
  if (nsfwOf && !localStorage.getItem('suspense.age.' + (c.kind === 'thread' ? c.parent : c.id))) {
    const el = h('div.age-gate', null, h('div.age-ic', null, '18+'), h('h2', null, 'Age-restricted channel'), h('p.dim', null, 'This channel may have content that isn\'t for everyone.'),
      h('div.row-btns', null, h('button.btn', { onclick: () => navigate(S.route.sid ? `/s/${S.route.sid}/guide` : '/') }, 'Nope'),
        h('button.btn.primary', { onclick: () => { localStorage.setItem('suspense.age.' + (c.kind === 'thread' ? c.parent : c.id), '1'); renderMain(); } }, 'I\'m 18 or older')));
    return simple(el);
  }
  if (c.kind === 'forum' || c.kind === 'media') {
    gateCheck();
    const el = SV.forumView(c, navigate);
    el.classList.add('view-enter');
    view = { el, destroy() {}, refresh: el.refresh };
    main.append(h('div.main-scroll.scroll', null, el));
    return;
  }
  if (r.view === 'server') gateCheck();
  els.stageWrap = h('div', { style: { display: 'contents' } });
  main.append(els.stageWrap);
  if (isVoiceKind(c.kind)) { renderStage(els.stageWrap, c); return; }
  if (c.kind === 'dm') renderStage(els.stageWrap, c);
  const focus = pendingFocus;
  pendingFocus = null;
  view = chatView(c.id, { focus });
  EX.applyTheme(view.el, c);
  view.el.classList.add('view-enter');
  main.append(view.el);
  view.focus();
}

function headTools(scope, extra = []) {
  const bell = (id, kind) => { const b = h('button.icon-btn' + (isMuted(id) ? '.on' : ''), { title: 'Notification settings', onclick: () => notifyMenu(b, id, kind, 'bottom-end') }, icon(isMuted(id) ? 'bellOff' : 'bell')); return b; };
  const inbox = h('button.icon-btn', { title: 'Mentions', onclick: () => inboxPanel(inbox) }, icon('at'));
  const saved = h('button.icon-btn' + (S.due ? '.dot' : ''), { title: 'Saved', onclick: () => savedPanel(saved) }, icon('bookmark'));
  const parts = [...extra];
  if (scope.notify) parts.push(bell(scope.notify, scope.notifyKind));
  if (scope.pins) { const p = h('button.icon-btn', { title: 'Pinned messages', onclick: () => pinsPanel(p, scope.pins) }, icon('pin')); parts.push(p); }
  if (scope.members) parts.push(h('button.icon-btn' + (membersOpen ? '.on' : ''), { title: 'Member list', onclick: () => {
    membersOpen = !membersOpen;
    localStorage.setItem('suspense.members', membersOpen ? '1' : '0');
    els.app.classList.toggle('show-members', membersOpen);
    renderMembers(); renderHead();
  } }, icon('users')));
  if (scope.search !== false) parts.push(searchBox(() => ({ sid: scope.sid || null })));
  parts.push(inbox, saved);
  return h('div.acts', null, parts);
}

function renderHead() {
  const head = els.head;
  if (!head) return;
  clear(head);
  const r = S.route;
  head.append(h('button.icon-btn.menu-toggle', { title: 'Menu', onclick: () => els.app.classList.toggle('drawer') }, icon('menu')));
  if (r.view === 'home') { head.append(h('div.title', null, icon('users'), h('span', null, 'Friends')), h('div.spacer'), headTools({})); return; }
  if (r.view === 'requests') { head.append(h('div.title', null, icon('inbox'), h('span', null, 'Message requests')), h('div.spacer'), headTools({})); return; }
  if (r.view === 'explore') { head.append(h('div.title', null, icon('compass'), h('span', null, 'Explore')), h('div.spacer'), headTools({ search: false })); return; }
  if (r.view === 'template') { head.append(h('div.title', null, icon('template'), h('span', null, 'Server template')), h('div.spacer')); return; }
  if (r.ch === 'guide') { const s = S.servers.get(r.sid); head.append(h('div.title', null, icon('compass'), h('span', null, 'Server guide')), h('div.spacer'), headTools({ sid: s.id, notify: s.id, notifyKind: 'server' })); return; }
  const c = S.channels.get(r.ch);
  if (!c) return;
  const chatEl = document.querySelector('.main .chat');
  if (chatEl) EX.applyTheme(chatEl, c);
  if (c.kind === 'dm') {
    const d = S.dms.get(c.id);
    X.warmDm(d);
    const calls = [
      ...SEC.headButtons(c),
      EX.chatMenuButton(c),
      h('button.icon-btn', { title: 'Start voice call', onclick: () => join(c.id) }, icon('phone')),
      h('button.icon-btn', { title: 'Start video call', onclick: async () => { await join(c.id); if (!call.cam) toggleCam(); } }, icon('video')),
    ];
    if (d.group) {
      head.append(h('div.title', { style: { cursor: 'pointer' }, onclick: () => groupSettings(d) }, groupIcon(d, 26), h('span', null, dmTitle(d))),
        h('div.spacer'),
        headTools({ pins: c.id, notify: c.id, notifyKind: 'conversation', members: true }, [...calls, h('button.icon-btn', { title: 'Add people', onclick: () => addToGroup(d) }, icon('userPlus'))]));
      return;
    }
    const other = dmOther(d);
    const u = user(other);
    head.append(h('div.title', { style: { cursor: 'pointer' }, onclick: (e) => profileCard(e.currentTarget, other, 'bottom-start') }, avatar(other, 26, { status: true, ring: 'var(--bg-main)' }), h('span', null, u.display)),
      (u.status || u.semoji) ? h('div.topic', null, statusLine(other)) : h('div.spacer'),
      headTools({ pins: c.id, notify: c.id, notifyKind: 'conversation' }, calls));
    return;
  }
  const s = S.servers.get(c.sid);
  if (c.kind === 'thread') {
    const parent = S.channels.get(c.parent);
    head.append(h('div.title.crumbs', null,
      parent ? h('a', { onclick: () => navigate(`/s/${c.sid}/${parent.id}`) }, icon(SV.KIND_ICON[parent.kind] || 'hash'), parent.name) : null,
      h('span.sep', null, '›'), icon('thread'), h('span', null, c.name)),
      h('div.spacer'),
      headTools({ pins: c.id, notify: c.id, notifyKind: 'thread', members: true, sid: c.sid }, (c.owner === S.me.id || can(c.sid, 'manageThreads', c.id)) ? [h('button.icon-btn', { title: 'Thread settings', onclick: () => M.channelSettings(c) }, icon('gear'))] : []));
    return;
  }
  const extra = [...(isVoiceKind(c.kind) ? [] : SEC.headButtons(c)), ...(isVoiceKind(c.kind) || c.kind === 'forum' || c.kind === 'media' ? [] : [EX.chatMenuButton(c)])];
  if (c.kind === 'news') extra.push(h('button.btn.small.follow-btn', { onclick: () => SV.followModal(c) }, icon('megaphone', 'sm'), 'Follow'));
  if (c.slow) extra.push(h('span.slow-chip', { title: `Slowmode: one message every ${c.slow}s` }, icon('clock', 'sm'), c.slow >= 60 ? Math.round(c.slow / 60) + 'm' : c.slow + 's'));
  head.append(h('div.title', null, icon(SV.KIND_ICON[c.kind] || 'hash'), h('span', null, c.name), c.nsfw ? h('span.nsfw-tag', null, '18+') : null),
    c.topic && c.kind !== 'forum' && c.kind !== 'media' ? h('div.topic', { title: c.topic }, c.topic) : h('div.spacer'),
    isVoiceKind(c.kind) ? h('div.acts') : headTools({ pins: c.kind === 'forum' || c.kind === 'media' ? null : c.id, notify: c.id, notifyKind: 'channel', members: c.kind !== 'forum' && c.kind !== 'media', sid: c.sid, search: c.kind === 'forum' || c.kind === 'media' ? false : undefined }, extra));
}

// ---------- members ----------
function renderMembers() {
  const box = els.members;
  if (!box) return;
  const r = S.route;
  const c = r.ch && S.channels.get(r.ch);
  const d = c && c.kind === 'dm' ? S.dms.get(c.id) : null;
  const show = membersOpen && c && ((r.view === 'server' && ['text', 'news', 'thread'].includes(c.kind)) || (d && d.group));
  box.style.display = show ? '' : 'none';
  els.app.classList.toggle('show-members', !!show);
  if (!show) return;
  clear(box);
  const s = r.view === 'server' ? S.servers.get(r.sid) : null;
  let ids = (s ? s.members : d.users).slice();
  if (s && c.kind !== 'thread') ids = ids.filter(uid => uid === s.owner || SV_canSee(s, uid, c));
  ids.sort((a, b) => displayName(a).localeCompare(displayName(b)));
  const owner = s ? s.owner : d.owner;
  const isOn = (id) => S.online.has(id) || (id === S.me.id && S.me.presence !== 'invisible');
  const row = (id, offline) => {
    const u = user(id);
    const vc = voiceOf(id);
    const top = s ? rolesOf(s, id).find(r => r.icon) : null;
    const el = h('button.member' + (offline ? '.offline' : '') + plateClass(u), { onclick: () => profileCard(el, id, 'left-start') },
      avatar(id, 32, { status: true, ring: 'var(--bg-side)' }),
      h('span.who', null, h('b', null, h('span.nm', { style: nameStyle(s ? s.id : null, id) }, displayName(id)), top ? h('span.ricon', { title: top.name }, emojiGlyph(top.icon)) : null, u.bot ? h('span.app-tag', null, 'APP') : null, owner === id ? icon('crown', 'crown') : null),
        vc ? h('span', { style: { color: 'var(--ok)' } }, 'In voice') : u.act ? activityLine(u) : (u.status || u.semoji) ? statusLine(id) : null));
    return el;
  };
  const groups = [];
  const onl = ids.filter(isOn), off = ids.filter(id => !isOn(id));
  if (s) {
    const hoisted = (s.roles || []).filter(x => x.hoist && x.id !== s.id).sort((a, b) => b.pos - a.pos);
    const placed = new Set();
    for (const role of hoisted) {
      const list = onl.filter(id => !placed.has(id) && (s.mroles[id] || []).includes(role.id));
      list.forEach(id => placed.add(id));
      if (list.length) groups.push([role.name, list, false]);
    }
    const rest = onl.filter(id => !placed.has(id));
    if (rest.length) groups.push(['Online', rest, false]);
  } else if (onl.length) groups.push(['Online', onl, false]);
  if (off.length) groups.push(['Offline', off, true]);
  for (const [label, list, offline] of groups) box.append(h('h4', null, `${label} — ${list.length}`), ...list.map(id => row(id, offline)));
}
const SV_canSee = (s, uid, c) => {
  try { return SV_perms(s, uid, c).has('view'); } catch { return true; }
};
const SV_perms = (s, uid, c) => _cp({ id: s.id, owner: s.owner, roles: s.roles || [] }, uid, (s.mroles || {})[uid] || [], c, (id) => S.channels.get(id));

// ---------- gates: rules, onboarding, welcome, age ----------
const gated = new Set();
function gateCheck() {
  const r = S.route;
  if (r.view !== 'server') return;
  const s = S.servers.get(r.sid);
  if (!s) return;
  const me = S.me.id;
  if (s.pending === true && s.rules) {
    if (!gated.has('r' + s.id)) { gated.add('r' + s.id); setTimeout(() => SV.rulesModal(s), 250); }
    return;
  }
  if (s.onboarding && s.onboarding.length && s.onboarded === false && s.owner !== me) {
    if (!gated.has('o' + s.id)) { gated.add('o' + s.id); setTimeout(() => SV.onboardingModal(s, () => welcome(s)), 250); }
    return;
  }
  welcome(s);
}
function welcome(s) {
  if (!s.welcome || !s.welcome.items || !s.welcome.items.length || s.owner === S.me.id) return;
  const k = 'suspense.welcomed.' + s.id;
  if (localStorage.getItem(k)) return;
  localStorage.setItem(k, '1');
  setTimeout(() => SV.welcomeModal(s, navigate), 300);
}

// live stream preview when hovering someone who's sharing in your call
let peekEl = null, peekT = null;
function streamPeek(anchor, p) {
  clearTimeout(peekT);
  peekT = setTimeout(() => {
    const tr = remoteTrack(p.cid, 'screen');
    if (!tr || !anchor.isConnected) return;
    peekOff();
    const v = h('video', { autoplay: true, muted: true, playsInline: true });
    v.srcObject = new MediaStream([tr]);
    const r = anchor.getBoundingClientRect();
    peekEl = h('div.peek', { style: { left: r.right + 10 + 'px', top: Math.max(8, r.top - 40) + 'px' } }, v, h('span', null, h('span.live', null, 'LIVE'), displayName(p.uid)));
    document.body.append(peekEl);
    v.play().catch(() => {});
  }, 350);
}
function peekOff() { clearTimeout(peekT); if (peekEl) { const el = peekEl; el.classList.add('out'); setTimeout(() => el.remove(), 160); peekEl = null; } }

// ---------- call stage ----------
function renderStageMaybe() {
  const r = S.route;
  if (r.view === 'home' || !els.stageWrap) return;
  const c = S.channels.get(r.ch);
  if (c && (isVoiceKind(c.kind) || c.kind === 'dm')) renderStage(els.stageWrap, c);
}

// ---------- notifications + ring ----------
function updateTitle() {
  const dmN = Object.entries(S.dmUnread).filter(([ch]) => !isMuted(ch) && S.dms.has(ch) && !isRequest(S.dms.get(ch))).reduce((a, [, n]) => a + n, 0);
  const mN = Object.entries(S.mentions).filter(([ch]) => { const c = S.channels.get(ch); return c && !isMuted(ch) && !isMuted(c.sid); }).reduce((a, [, n]) => a + n, 0);
  const n = dmN + mN;
  document.title = n ? `(${n}) Suspense` : 'Suspense';
  if (navigator.setAppBadge) (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}

function inQuietHours() {
  const q = pref('quiet');
  if (!q || !q.on || !q.from || !q.to) return false;
  const now = new Date(), mins = now.getHours() * 60 + now.getMinutes();
  const [fh, fm] = q.from.split(':').map(Number), [th, tm] = q.to.split(':').map(Number);
  const a = fh * 60 + fm, b = th * 60 + tm;
  return a <= b ? mins >= a && mins < b : mins >= a || mins < b;
}

function shouldNotify(msg) {
  if (msg.author === S.me.id || (msg.kind !== 'msg')) return false;
  if (msg.flags & F_SILENT) return false;
  const d = S.dms.get(msg.ch);
  if (d && (isRequest(d) || isIgnored(d))) return false;
  if (S.rel[msg.author] === 'block') return false;
  const lvl = notifyLevel(msg.ch);
  if (lvl === 'none') return false;
  if (lvl === 'mentions' && !mentionsMe(msg)) return false;
  return true;
}

function readAloud(msg) {
  if (!msg || msg.author === S.me.id || !msg.body) return;
  const here = S.route.ch === msg.ch && !document.hidden;
  const tts = (msg.flags & 64) && LK.ttsOn() && (S.route.ch === msg.ch || !document.hidden);
  if (!tts && !(here && LK.ttsAll())) return;
  LK.speak(displayName(msg.author), plain(msg.body).slice(0, 300));
}

function notify(msg) {
  if (!shouldNotify(msg)) return;
  const here = S.route.ch === msg.ch && !document.hidden;
  if (here) return;
  if (S.me.presence === 'dnd' || inQuietHours()) return;
  if (!LK.streamerOn()) chime('msg');
  if ('Notification' in window && Notification.permission === 'granted' && localStorage.getItem('suspense.notify') !== 'off' && document.hidden) {
    const c = S.channels.get(msg.ch);
    const d = S.dms.get(msg.ch);
    const where = d ? (d.group ? `${displayName(msg.author)} in ${dmTitle(d)}` : displayName(msg.author)) : `${displayName(msg.author)} in #${c.name}`;
    const preview = (localStorage.getItem('suspense.notifyPreview') === 'off' || LK.streamerOn()) ? 'New message' : (plain(msg.body || '') || (msg.poll ? 'Poll: ' + msg.poll.q : 'Sent an attachment'));
    const n = new Notification(where, { body: preview, tag: msg.ch, icon: '/icon-192.png' });
    n.onclick = () => { window.focus(); navigate(d ? '/dm/' + msg.ch : `/s/${c.sid}/${c.id}`); n.close(); };
  }
}

function reminder(m) {
  const msg = m.msg;
  chime('msg');
  const t = h('div.remind-toast', null,
    h('div.rt-head', null, icon('clock', 'sm'), h('b', null, 'Reminder')),
    h('div.rt-body', null, h('b', null, displayName(msg.author)), ': ', plain(msg.body || '') || 'a message'),
    h('div.rt-acts', null,
      h('button.btn.small.primary', { onclick: () => { t.remove(); jumpTo(msg); } }, 'Jump'),
      h('button.btn.small', { onclick: () => t.remove() }, 'Dismiss')));
  document.body.append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 200); }, 20000);
  if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
    const n = new Notification('Reminder', { body: plain(msg.body || '') || 'A saved message', icon: '/icon-192.png' });
    n.onclick = () => { window.focus(); jumpTo(msg); n.close(); };
  }
}

let ringEl = null, ringCh = null, ringTimer = null;
function showRing(m) {
  if (call.ch === m.ch) return;
  hideRing();
  ringCh = m.ch;
  ringtone(true);
  const gd = S.dms.get(m.ch);
  ringEl = h('div.ring', null, avatar(m.from, 72), h('h3', null, displayName(m.from)), h('p', null, gd && gd.group ? `calling ${dmTitle(gd)}` : 'is calling you'),
    h('div.acts', null,
      h('button.round.hang', { title: 'Decline', onclick: () => { sock.send({ t: 'ring.decline', ch: m.ch }); hideRing(); } }, icon('hang')),
      h('button.round.join', { title: 'Accept', style: { padding: '0 18px' }, onclick: () => { const ch = m.ch; hideRing(); navigate('/dm/' + ch); join(ch); } }, icon('phone'), 'Accept')));
  document.body.append(ringEl);
  ringTimer = setTimeout(() => hideRing(), 30000);
  if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
    new Notification(`${displayName(m.from)} is calling`, { tag: 'ring-' + m.ch, icon: '/icon-192.png' });
  }
}
function hideRing(ch) {
  if (ch && ch !== ringCh) return;
  ringtone(false);
  clearTimeout(ringTimer);
  if (ringEl) { const el = ringEl; el.classList.add('out'); setTimeout(() => el.remove(), 180); }
  ringEl = null; ringCh = null;
}
