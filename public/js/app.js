// App shell: rail, sidebar, main pane, members, call stage, routing.
import { h, icon, clear, logo, toast, initials, debounce, copyText, relTime } from './util.js';
import { api, fileUrl } from './api.js';
import { S, on, emit, user, displayName, isUnread, dmOther, voiceOf, dmTitle, isRequest, isIgnored, notifyLevel, isMuted, mentionsMe, pref, F_SILENT, putDm } from './state.js';
import { chatView, setChatSocket } from './chat.js';
import { avatar, serverIcon, menu, popover, closePop, profileCard, setProfileActions, confirmModal } from './ui.js';
import { call, join, leave, toggleMute, toggleDeaf, toggleCam, toggleScreen, participants, isSpeaking, remoteTrack, ringtone, chime, userVolume, setUserVolume, initVoice } from './voice.js';
import * as M from './modals.js';
import { plain } from './markdown.js';
import { pinsPanel, inboxPanel, savedPanel, searchBox, jumpTo } from './panels.js';
import { friendsView, requestsView, statusMenu, notifyMenu, newMessageModal, groupSettings, addToGroup, groupIcon, blockUser, statusLine } from './social.js';
import { emojiGlyph } from './pickers.js';

let sock;
let els = {};
let view = null;      // current chat view (or friends/requests view)
let stageCleanup = null;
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
  return { view: 'home' };
}

function lastChannel(sid) {
  const saved = localStorage.getItem('suspense.last.' + sid);
  const s = S.servers.get(sid);
  if (!s) return null;
  if (saved && s.channels.find(c => c.id === saved)) return saved;
  const t = s.channels.find(c => c.kind === 'text');
  return t ? t.id : (s.channels[0] && s.channels[0].id);
}

let pendingFocus = null;
function route() {
  const r = parseRoute();
  if (r.view === 'server') {
    if (!S.servers.has(r.sid)) return navigate('/', true);
    const ch = r.ch && S.channels.get(r.ch) && S.channels.get(r.ch).sid === r.sid ? r.ch : lastChannel(r.sid);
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
  on('voice', () => { renderSideLists(); renderStageMaybe(); });
  on('call', () => { renderRail(); renderSideLists(); renderCallPanel(); renderMe(); renderStageMaybe(); });
  on('speaking', () => updateSpeaking());
  on('channel', (id) => { if (id === S.route.ch) renderHead(); });
  on('dm', (id) => { if (id === S.route.ch) { renderHead(); renderMembers(); } });
  on('prefs', () => { renderSideLists(); renderRail(); renderHead(); });
  on('rel', () => { renderSideLists(); });
  on('saved', () => renderHead());
  on('server.gone', (sid) => { if (S.route.sid === sid) { toast('You\'re no longer in that server'); navigate('/', true); } });
  on('channel.gone', (id) => { if (S.route.ch === id) navigate(S.route.sid ? `/s/${S.route.sid}` : '/', true); });
  on('msg', ({ msg }) => notify(msg));
  on('remind', (m) => reminder(m));
  on('raw:notice', (m) => toast(m.text, true));
  on('raw:ring', (m) => showRing(m));
  on('raw:ring.stop', (m) => hideRing(m.ch));
  on('raw:ring.declined', (m) => { if (call.ch === m.ch) toast(`${displayName(m.uid)} declined the call`); });
  on('raw:error', (m) => toast(m.error, true));

  setProfileActions((uid) => {
    if (uid === S.me.id) return h('div.acts', null, h('button.btn', { onclick: () => { closePop(); M.userSettings(); } }, icon('edit', 'sm'), 'Edit profile'));
    const inCall = call.ch && [...call.peers.values()].some(p => p.uid === uid);
    const rel = S.rel[uid];
    const more = h('button.btn', { title: 'More', onclick: () => menu(more, [
      rel === 'friend' ? { label: 'Remove friend', icon: 'x', run: () => api('DELETE', '/friends/' + uid) }
        : rel === 'out' ? { label: 'Cancel request', icon: 'x', run: () => api('DELETE', '/friends/' + uid) }
        : rel !== 'block' ? { label: rel === 'in' ? 'Accept friend request' : 'Add friend', icon: 'userPlus', run: () => api('POST', '/friends', { uid }).then(r => toast(r.state === 'friend' ? 'You\'re now friends' : 'Request sent')).catch(x => toast(x.message, true)) } : null,
      rel === 'block' ? { label: 'Unblock', icon: 'block', run: () => api('DELETE', '/blocks/' + uid) } : { label: 'Block', icon: 'block', danger: true, run: () => blockUser(uid) },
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
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.shiftKey && e.key.toLowerCase() === 'm') { e.preventDefault(); if (call.ch) toggleMute(); }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'd') { e.preventDefault(); if (call.ch) toggleDeaf(); }
    if (mod && e.key.toLowerCase() === 'f' && els.head) { const i = els.head.querySelector('.search-box input'); if (i) { e.preventDefault(); i.focus(); } }
    if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); M.quickSwitcher(navigate); }
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); stepChannel(e.key === 'ArrowUp' ? -1 : 1, e.shiftKey); }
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
  for (const c of s.channels) if (c.kind !== 'voice' && isUnread(c.id)) api('POST', `/channels/${c.id}/read`, { id: c.last }).catch(() => {});
}

// Alt+Up/Down walks channels; with Shift it only stops at unread ones.
function stepChannel(dir, unreadOnly) {
  const r = S.route;
  let list;
  if (r.view === 'server') list = S.servers.get(r.sid).channels.filter(c => c.kind !== 'voice').map(c => ({ path: `/s/${r.sid}/${c.id}`, id: c.id }));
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
const chanUnread = (c) => c.kind !== 'voice' && !isMuted(c.id) && !isMuted(c.sid) && notifyLevel(c.id) !== 'none' && isUnread(c.id);

// ---------- rail ----------
let railSig = '', railSeen = new Set();
function renderRail() {
  const r = els.rail;
  if (!r) return;
  const dmAlerts = sortedDms().filter(d => S.dmUnread[d.id] && !isMuted(d.id) && !(S.route.view === 'dm' && S.route.ch === d.id));
  const servers = [...S.servers.values()];
  const reqs = [...S.dms.values()].filter(isRequest).length;
  const pendingFriends = Object.values(S.rel).filter(x => x === 'in').length;
  const sig = JSON.stringify([dmAlerts.map(d => [d.id, S.dmUnread[d.id], d.group ? d.icon : user(dmOther(d)).avatar]), reqs + pendingFriends,
    servers.map(s => [s.id, s.name, s.icon, serverMentions(s), !!(call.ch && s.channels.some(c => c.id === call.ch))])]);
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
    for (const s of servers) {
      const mentions = serverMentions(s);
      const voiceHere = call.ch && s.channels.some(c => c.id === call.ch);
      seen.add(s.id);
      const btn = h('button.rail-btn' + (s.icon ? '.has-img' : ''), {
        title: s.name,
        onclick: () => navigate(`/s/${s.id}`),
        oncontextmenu: (e) => { e.preventDefault(); serverMenu(btn, s, 'right-start'); },
      }, serverIcon(s));
      list.append(h('div.rail-item' + (railSeen.size && !railSeen.has(s.id) ? '.enter' : '') + (isMuted(s.id) ? '.muted' : ''), { dataset: { sid: s.id } }, btn,
        mentions ? h('span.rail-badge', null, mentions) : voiceHere ? h('span.rail-badge', { style: { background: 'var(--ok)', minWidth: '10px', height: '10px', padding: 0 } }) : null));
    }
    railSeen = seen;
    const add = h('button.rail-btn.ghost', { title: 'Add a server', onclick: () => menu(add, [
      { label: 'Create a server', icon: 'plus', run: () => M.createServer(navigate) },
      { label: 'Join a server', icon: 'link', run: () => M.joinServer(navigate) },
    ], { place: 'right-start' }) }, icon('plus'));
    list.append(h('div.rail-item', null, add));
    r.append(home, h('div.rail-scroll', null, list));
  }
  r.querySelector('[data-home]').classList.toggle('active', S.route.view !== 'server');
  r.querySelectorAll('.rail-item[data-sid]').forEach(it => {
    const s = S.servers.get(it.dataset.sid);
    const active = S.route.view === 'server' && S.route.sid === it.dataset.sid;
    it.classList.toggle('active', active);
    it.classList.toggle('unread', !!s && !active && !isMuted(s.id) && s.channels.some(chanUnread));
  });
}

function serverMenu(anchor, s, place = 'bottom-start') {
  const owner = s.owner === S.me.id;
  menu(anchor, [
    { label: 'Invite people', icon: 'users', run: () => M.invite(s) },
    { label: 'Mark as read', icon: 'check', run: () => markServerRead(s) },
    { label: 'Notification settings', icon: 'bell', run: () => notifyMenu(anchor, s.id, 'server', place) },
    owner ? { label: 'Server settings', icon: 'gear', run: () => M.serverSettings(s, navigate) } : null,
    owner ? { label: 'Create channel', icon: 'plus', run: () => M.createChannel(s, 'text', navigate) } : null,
    { label: 'Custom emoji', icon: 'smile', run: () => M.serverSettings(s, navigate, 'emoji') },
    devMode() ? { label: 'Copy server ID', icon: 'hashId', run: () => copyText(s.id) } : null,
    '-',
    owner ? { label: 'Delete server', icon: 'trash', danger: true, run: () => M.deleteServer(s, navigate) }
      : { label: 'Leave server', icon: 'out', danger: true, run: () => M.leaveServer(s, navigate) },
  ], { place });
}

function channelMenu(anchor, s, c, place = 'right-start') {
  const owner = s.owner === S.me.id || (c.kind === 'thread' && c.owner === S.me.id);
  menu(anchor, [
    c.kind !== 'voice' ? { label: 'Mark as read', icon: 'check', run: () => api('POST', `/channels/${c.id}/read`, { id: c.last }) } : null,
    c.kind !== 'voice' ? { label: 'Notification settings', icon: 'bell', run: () => notifyMenu(anchor, c.id, c.kind === 'thread' ? 'thread' : 'channel', place) } : null,
    { label: 'Copy link', icon: 'link', run: () => copyText(`${location.origin}/s/${s.id}/${c.id}`) },
    devMode() ? { label: 'Copy channel ID', icon: 'hashId', run: () => copyText(c.id) } : null,
    owner ? '-' : null,
    owner ? { label: c.kind === 'thread' ? 'Edit thread' : 'Edit channel', icon: 'gear', run: () => M.channelSettings(c) } : null,
  ], { place });
}

// ---------- sidebar ----------
let sideKey = '';
function renderSide() {
  const r = S.route;
  const key = r.view === 'server' ? 's:' + r.sid + ':' + (S.servers.get(r.sid) || {}).name : 'dm';
  if (key === sideKey && els.sideBody) { renderSideLists(); return; }
  sideKey = key;
  sideSig = '';
  const side = els.side;
  clear(side);
  if (r.view === 'server') {
    const s = S.servers.get(r.sid);
    const head = h('button.side-head', { onclick: () => serverMenu(head, s) }, h('span.grow', null, s.name), icon('down', 'sm'));
    side.append(head);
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
    sig = JSON.stringify([s.id, s.owner === S.me.id, s.channels.map(c => [c.id, c.name, c.kind, c.parent, S.mentions[c.id] || 0, isMuted(c.id)]),
      s.channels.filter(c => c.kind === 'voice').map(c => participants(c.id).map(p => [p.cid, displayName(p.uid), user(p.uid).avatar, p.muted, p.deaf, p.video, p.screen]))]);
  } else {
    const dms = sortedDms();
    const reqs = [...S.dms.values()].filter(isRequest).length;
    const pend = Object.values(S.rel).filter(x => x === 'in').length;
    sig = JSON.stringify(['dm', reqs, pend, dms.map(d => { const o = dmOther(d), u = user(o); return [d.id, dmTitle(d), d.icon, d.users.length, u.avatar, u.status, u.semoji, u.presence, S.online.has(o), participants(d.id).length > 0, S.dmUnread[d.id] || 0, isMuted(d.id)]; })]);
  }
  if (sig !== sideSig) {
    const prevSig = sideSig;
    sideSig = sig;
    const top = body.scrollTop;
    clear(body);
    if (r.view === 'server') {
      const s = S.servers.get(r.sid);
      const owner = s.owner === S.me.id;
      const group = (label, kind, list) => {
        const g = h('div.side-group', null, h('div.side-label', null, h('span', null, label),
          owner ? h('button', { title: `Create ${kind} channel`, onclick: () => M.createChannel(s, kind, navigate) }, icon('plus', 'sm')) : null));
        for (const c of list) {
          g.append(...channelRow(s, c, owner, !!prevSig));
          if (c.kind === 'text') {
            const threads = s.channels.filter(t => t.kind === 'thread' && t.parent === c.id)
              .sort((a, b) => (b.last || b.id).localeCompare(a.last || a.id)).slice(0, 6);
            if (threads.length) {
              const tg = h('div.thread-rows');
              for (const t of threads) tg.append(h('button.chan.thread-row' + (isMuted(t.id) ? '.muted' : ''), { dataset: { ch: t.id }, onclick: () => navigate(`/s/${s.id}/${t.id}`), oncontextmenu: (e) => { e.preventDefault(); channelMenu(e.currentTarget, s, t); } },
                h('i.branch'), h('span.name', null, t.name), S.mentions[t.id] ? h('span.count', null, S.mentions[t.id]) : null));
              g.append(tg);
            }
          }
        }
        body.append(g);
      };
      group('Text', 'text', s.channels.filter(c => c.kind === 'text'));
      group('Voice', 'voice', s.channels.filter(c => c.kind === 'voice'));
    } else {
      const g = h('div.side-group');
      const pend = Object.values(S.rel).filter(x => x === 'in').length;
      const reqs = [...S.dms.values()].filter(isRequest).length;
      g.append(h('button.chan', { dataset: { ch: 'home' }, onclick: () => navigate('/') }, icon('users'), h('span.name', null, 'Friends'), pend ? h('span.count', null, pend) : null));
      if (reqs) g.append(h('button.chan', { dataset: { ch: 'requests' }, onclick: () => navigate('/requests') }, icon('inbox'), h('span.name', null, 'Message requests'), h('span.count', null, reqs)));
      const dms = sortedDms();
      if (dms.length) g.append(h('div.side-label', { style: { marginTop: '12px' } }, h('span', null, 'Direct messages')));
      for (const d of dms) {
        const other = dmOther(d);
        const u = user(other);
        const inCall = participants(d.id).length > 0;
        const n = isMuted(d.id) ? 0 : S.dmUnread[d.id];
        const row = h('button.dm-row' + (isMuted(d.id) ? '.muted' : ''), { dataset: { ch: d.id }, onclick: () => navigate('/dm/' + d.id), oncontextmenu: (e) => { e.preventDefault(); dmMenu(row, d); } },
          d.group ? groupIcon(d, 32) : avatar(other, 32, { status: true, ring: 'var(--bg-side)' }),
          h('span.name', null, d.group ? dmTitle(d) : u.display,
            inCall ? h('span.sub', { style: { color: 'var(--ok)' } }, 'In a call')
              : d.group ? h('span.sub', null, `${d.users.length} members`)
              : (u.status || u.semoji) ? h('span.sub', null, statusLine(other)) : null),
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
    devMode() ? { label: 'Copy channel ID', icon: 'hashId', run: () => copyText(d.id) } : null,
    d.group ? '-' : null,
    d.group ? { label: 'Leave group', icon: 'out', danger: true, run: () => confirmModal('Leave group', `You won't get messages from ${dmTitle(d)} anymore.`, 'Leave', () => api('DELETE', `/dms/${d.id}/members/${S.me.id}`)) } : null,
  ], { place: 'right-start' });
}

function channelRow(s, c, owner, animate) {
  const rows = [];
  const tools = h('span.tools', null, h('span', { title: 'Channel options', onclick: (e) => { e.stopPropagation(); channelMenu(e.currentTarget, s, c); } }, icon(owner ? 'gear' : 'bell', 'sm')));
  if (c.kind === 'text') {
    const m = isMuted(c.id) ? 0 : S.mentions[c.id];
    rows.push(h('button.chan' + (isMuted(c.id) ? '.muted' : ''), { dataset: { ch: c.id }, onclick: () => navigate(`/s/${s.id}/${c.id}`), oncontextmenu: (e) => { e.preventDefault(); channelMenu(e.currentTarget, s, c); } },
      icon('hash'), h('span.name', null, c.name),
      m ? h('span.count', null, m) : null, tools));
  } else {
    const ps = participants(c.id);
    rows.push(h('button.chan', {
      dataset: { ch: c.id },
      onclick: () => { navigate(`/s/${s.id}/${c.id}`); if (call.ch !== c.id) join(c.id); },
      oncontextmenu: (e) => { e.preventDefault(); channelMenu(e.currentTarget, s, c); },
    }, icon('voice'), h('span.name', null, c.name), owner ? tools : null));
    if (ps.length) {
      const list = h('div.voice-users');
      for (const p of ps) {
        setTimeout(() => seenVoice.add(p.cid));
        const av = avatar(p.uid, 24);
        av.dataset.cid = p.cid;
        if (isSpeaking(p.cid)) av.classList.add('speaking');
        list.append(h('div.voice-user' + (animate && !seenVoice.has(p.cid) ? '.enter' : ''), { onclick: (e) => profileCard(e.currentTarget, p.uid) }, av, h('span.name', null, displayName(p.uid)),
          h('span.flags', null,
            p.screen ? h('span.live', null, 'LIVE') : null,
            p.video ? icon('video') : null,
            p.deaf ? icon('headOff') : p.muted ? icon('micOff') : null)));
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
        h('b' + (waiting && !alone ? '.wait' : ''), null, call.joining ? 'Connecting…' : waiting && !alone ? 'Connecting…' : c.kind === 'dm' && alone ? 'Ringing…' : 'Voice connected'),
        h('span', { onclick: () => navigate(c.kind === 'dm' ? '/dm/' + c.id : `/s/${c.sid}/${c.id}`) }, where)),
      h('button.icon-btn.danger', { title: 'Disconnect', onclick: () => leave() }, icon('hang'))),
    h('div.row', null,
      h('button.mini-btn' + (call.cam ? '.on' : ''), { onclick: () => toggleCam() }, icon(call.cam ? 'video' : 'videoOff', 'sm'), 'Video'),
      h('button.mini-btn' + (call.screen ? '.on' : ''), { onclick: () => toggleScreen() }, icon('screen', 'sm'), call.screen ? 'Stop' : 'Screen')));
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
  if (stageCleanup) { stageCleanup(); stageCleanup = null; }
  const main = els.main;
  clear(main);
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
  const c = S.channels.get(r.ch);
  if (!c) return;
  els.stageWrap = h('div', { style: { display: 'contents' } });
  main.append(els.stageWrap);
  if (c.kind === 'voice') { renderStage(); return; }
  if (c.kind === 'dm') renderStage();
  const focus = pendingFocus;
  pendingFocus = null;
  view = chatView(c.id, { focus });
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
  const c = S.channels.get(r.ch);
  if (!c) return;
  if (c.kind === 'dm') {
    const d = S.dms.get(c.id);
    const calls = [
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
      parent ? h('a', { onclick: () => navigate(`/s/${c.sid}/${parent.id}`) }, icon('hash'), parent.name) : null,
      h('span.sep', null, '›'), icon('thread'), h('span', null, c.name)),
      h('div.spacer'),
      headTools({ pins: c.id, notify: c.id, notifyKind: 'thread', members: true, sid: c.sid }));
    return;
  }
  head.append(h('div.title', null, icon(c.kind === 'voice' ? 'voice' : 'hash'), h('span', null, c.name)),
    c.topic ? h('div.topic', { title: c.topic }, c.topic) : h('div.spacer'),
    c.kind === 'voice' ? h('div.acts') : headTools({ pins: c.id, notify: c.id, notifyKind: 'channel', members: true, sid: c.sid }));
}

// ---------- members ----------
function renderMembers() {
  const box = els.members;
  if (!box) return;
  const r = S.route;
  const c = r.ch && S.channels.get(r.ch);
  const d = c && c.kind === 'dm' ? S.dms.get(c.id) : null;
  const show = membersOpen && c && ((r.view === 'server' && (c.kind === 'text' || c.kind === 'thread')) || (d && d.group));
  box.style.display = show ? '' : 'none';
  els.app.classList.toggle('show-members', !!show);
  if (!show) return;
  clear(box);
  const s = r.view === 'server' ? S.servers.get(r.sid) : null;
  const ids = (s ? s.members : d.users).slice().sort((a, b) => displayName(a).localeCompare(displayName(b)));
  const owner = s ? s.owner : d.owner;
  const onl = ids.filter(id => S.online.has(id) || id === S.me.id && S.me.presence !== 'invisible'), off = ids.filter(id => !onl.includes(id));
  const row = (id, offline) => {
    const u = user(id);
    const vc = voiceOf(id);
    const el = h('button.member' + (offline ? '.offline' : ''), { onclick: () => profileCard(el, id, 'left-start') },
      avatar(id, 32, { status: true, ring: 'var(--bg-side)' }),
      h('span.who', null, h('b', { style: { color: s ? u.color : null } }, u.display, owner === id ? icon('crown', 'crown') : null),
        vc ? h('span', { style: { color: 'var(--ok)' } }, 'In voice') : (u.status || u.semoji) ? statusLine(id) : null));
    return el;
  };
  box.append(h('h4', null, `Online — ${onl.length}`), ...onl.map(id => row(id)));
  if (off.length) box.append(h('h4', null, `Offline — ${off.length}`), ...off.map(id => row(id, true)));
}

// ---------- call stage ----------
const videoEls = new Map(); // track id -> <video>
function videoFor(track, mirror) {
  let v = videoEls.get(track.id);
  if (!v) {
    v = h('video', { autoplay: true, playsInline: true, muted: true });
    v.srcObject = new MediaStream([track]);
    videoEls.set(track.id, v);
    track.addEventListener('ended', () => videoEls.delete(track.id));
  }
  return v;
}

function renderStageMaybe() {
  const r = S.route;
  if (r.view === 'home') return;
  const c = S.channels.get(r.ch);
  if (c && (c.kind === 'voice' || c.kind === 'dm')) renderStage();
}

let prevStage = null;
function renderStage() {
  const wrap = els.stageWrap;
  if (!wrap) return;
  const c = S.channels.get(S.route.ch);
  const ps = participants(c.id);
  const mine = call.ch === c.id;
  if (stageCleanup) { stageCleanup(); stageCleanup = null; }
  clear(wrap);
  if (c.kind === 'dm' && !ps.length && !mine) return;
  const stage = h('div.stage' + (c.kind === 'dm' ? '.in-dm' : ''));
  const grid = h('div.stage-grid');
  const tiles = [];
  for (const p of ps) {
    const me = p.cid === S.cid;
    const cam = me ? call.cam : (p.video ? remoteTrack(p.cid, 'cam') : null);
    const scr = me ? call.screen : (p.screen ? remoteTrack(p.cid, 'screen') : null);
    if (scr) tiles.push(tile(p, scr, 'screen', me));
    tiles.push(tile(p, cam, 'cam', me));
  }
  const bar = h('div.stage-bar');
  if (mine) {
    const st = { m: call.muted || call.deaf, d: call.deaf, c: !!call.cam, s: !!call.screen };
    const f = (k) => (prevStage && prevStage[k] !== st[k] ? '.flip' : '');
    prevStage = st;
    bar.append(
      h('button.round' + f('m') + (call.muted || call.deaf ? '.off' : ''), { title: call.muted ? 'Unmute' : 'Mute', onclick: () => toggleMute() }, icon(call.muted || call.deaf ? 'micOff' : 'mic')),
      h('button.round' + f('d') + (call.deaf ? '.off' : ''), { title: call.deaf ? 'Undeafen' : 'Deafen', onclick: () => toggleDeaf() }, icon(call.deaf ? 'headOff' : 'head')),
      h('button.round' + f('c') + (call.cam ? '.on' : ''), { title: call.cam ? 'Turn off camera' : 'Turn on camera', onclick: () => toggleCam() }, icon(call.cam ? 'video' : 'videoOff')),
      h('button.round' + f('s') + (call.screen ? '.on' : ''), { title: call.screen ? 'Stop sharing' : 'Share your screen', onclick: () => toggleScreen() }, icon('screen')),
      h('button.round.hang', { title: 'Leave call', onclick: () => leave() }, icon('hang')));
  } else {
    bar.append(h('button.round.join', { onclick: () => join(c.id) }, icon('phone'), c.kind === 'dm' ? 'Join call' : 'Join voice'));
  }
  if (!tiles.length) {
    grid.append(h('div.stage-empty', null, h('h3', null, c.kind === 'voice' ? c.name : 'Call'),
      ''));
  } else grid.append(...tiles);
  stage.append(grid, bar);
  wrap.append(stage);
  // fit tiles to the stage
  const layout = () => {
    const n = tiles.length;
    if (!n) return;
    const W = grid.clientWidth - 24, H = grid.clientHeight - 24, gap = 8;
    let best = { w: 0, cols: 1 };
    for (let cols = 1; cols <= n; cols++) {
      const rows = Math.ceil(n / cols);
      const w = Math.min((W - gap * (cols - 1)) / cols, ((H - gap * (rows - 1)) / rows) * 16 / 9);
      if (w > best.w) best = { w, cols };
    }
    grid.style.gridTemplateColumns = `repeat(${best.cols}, ${Math.floor(best.w)}px)`;
  };
  const ro = new ResizeObserver(layout);
  ro.observe(grid);
  layout();
  stageCleanup = () => ro.disconnect();
  updateSpeaking();
}

const seenTiles = new Set();
function tile(p, track, kind, me) {
  const u = user(p.uid);
  const tkey = p.cid + kind;
  const fresh = !seenTiles.has(tkey);
  seenTiles.add(tkey);
  const t = h('div.tile' + (fresh ? '.enter' : '') + (kind === 'screen' ? '.screen' : '') + (me && kind === 'cam' ? '.mirror' : ''), { dataset: { cid: p.cid, kind } });
  if (track) {
    const v = videoFor(track);
    t.append(v);
    v.play().catch(() => {});
    t.append(h('button.fs', { title: 'Full screen', onclick: () => (t.requestFullscreen ? t.requestFullscreen() : v.webkitEnterFullscreen && v.webkitEnterFullscreen()) }, icon('expand', 'sm')));
  } else {
    t.style.background = 'color-mix(in srgb, ' + u.color + ' 22%, #1d1b19)';
    t.append(avatar(p.uid, 96));
  }
  t.append(h('div.label', null, kind === 'cam' && (p.deaf ? icon('headOff') : p.muted ? icon('micOff') : null), h('span', null, (kind === 'screen' ? `${u.display}'s screen` : u.display) + (me ? ' (you)' : ''))));
  return t;
}

function updateSpeaking() {
  document.querySelectorAll('.tile[data-kind="cam"]').forEach(t => t.classList.toggle('speaking', isSpeaking(t.dataset.cid)));
  document.querySelectorAll('.voice-user .av').forEach(a => a.classList.toggle('speaking', isSpeaking(a.dataset.cid)));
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

function notify(msg) {
  if (!shouldNotify(msg)) return;
  const here = S.route.ch === msg.ch && !document.hidden;
  if (here) return;
  if (S.me.presence === 'dnd' || inQuietHours()) return;
  chime('msg');
  if ('Notification' in window && Notification.permission === 'granted' && localStorage.getItem('suspense.notify') !== 'off' && document.hidden) {
    const c = S.channels.get(msg.ch);
    const d = S.dms.get(msg.ch);
    const where = d ? (d.group ? `${displayName(msg.author)} in ${dmTitle(d)}` : displayName(msg.author)) : `${displayName(msg.author)} in #${c.name}`;
    const preview = localStorage.getItem('suspense.notifyPreview') === 'off' ? 'New message' : (plain(msg.body || '') || (msg.poll ? 'Poll: ' + msg.poll.q : 'Sent an attachment'));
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
  ringEl = h('div.ring', null, avatar(m.from, 72), h('h3', null, displayName(m.from)), h('p', null, 'is calling you'),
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
