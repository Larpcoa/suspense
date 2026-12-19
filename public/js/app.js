// App shell: rail, sidebar, main pane, members, call stage, routing.
import { h, icon, clear, logo, toast, initials, debounce } from './util.js';
import { api, fileUrl } from './api.js';
import { S, on, emit, user, displayName, isUnread, dmOther, voiceOf } from './state.js';
import { chatView, setChatSocket } from './chat.js';
import { avatar, serverIcon, menu, popover, closePop, profileCard, setProfileActions } from './ui.js';
import { call, join, leave, toggleMute, toggleDeaf, toggleCam, toggleScreen, participants, isSpeaking, remoteTrack, ringtone, chime, userVolume, setUserVolume, initVoice } from './voice.js';
import * as M from './modals.js';
import { plain } from './markdown.js';

let sock;
let els = {};
let view = null;      // current chat view
let stageCleanup = null;
let membersOpen = localStorage.getItem('suspense.members') !== '0';

// ---------- routing ----------
export function navigate(path, replace) {
  if (location.pathname !== path) history[replace ? 'replaceState' : 'pushState'](null, '', path);
  route();
}
window.addEventListener('popstate', () => route());

function parseRoute() {
  const p = location.pathname.split('/').filter(Boolean);
  if (p[0] === 'dm' && p[1]) return { view: 'dm', ch: p[1] };
  if (p[0] === 's' && p[1]) return { view: 'server', sid: p[1], ch: p[2] || null };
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
  const key = JSON.stringify(r);
  const changed = key !== lastRouteKey || !view && !els.stageWrap;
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
  on('users', () => { renderMembers(); renderSideLists(); renderMe(); });
  on('voice', () => { renderSideLists(); renderStageMaybe(); });
  on('call', () => { renderRail(); renderSideLists(); renderCallPanel(); renderMe(); renderStageMaybe(); });
  on('speaking', () => updateSpeaking());
  on('channel', (id) => { if (id === S.route.ch) renderHead(); });
  on('server.gone', (sid) => { if (S.route.sid === sid) { toast('You\'re no longer in that server'); navigate('/', true); } });
  on('channel.gone', (id) => { if (S.route.ch === id) navigate(`/s/${S.route.sid}`, true); });
  on('msg', ({ msg }) => notify(msg));
  on('raw:ring', (m) => showRing(m));
  on('raw:ring.stop', (m) => hideRing(m.ch));
  on('raw:ring.declined', (m) => { if (call.ch === m.ch) toast(`${displayName(m.uid)} declined the call`); });
  on('raw:error', (m) => toast(m.error, true));

  setProfileActions((uid) => {
    if (uid === S.me.id) return h('div.acts', null, h('button.btn', { onclick: () => { closePop(); M.userSettings(); } }, icon('edit', 'sm'), 'Edit profile'));
    const inCall = call.ch && [...call.peers.values()].some(p => p.uid === uid);
    return [
      h('div.acts', null,
        h('button.btn.primary', { onclick: () => { closePop(); openDm(uid); } }, icon('msg', 'sm'), 'Message'),
        h('button.btn', { title: 'Call', onclick: () => { closePop(); openDm(uid, true); } }, icon('phone', 'sm'))),
      inCall ? h('label.field', { style: { marginTop: '14px', marginBottom: 0 } }, h('span', null, 'User volume'),
        h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: userVolume(uid), style: { width: '100%' }, oninput: (e) => setUserVolume(uid, +e.target.value) })) : null,
    ];
  });

  // drag files anywhere onto the chat
  els.main.addEventListener('dragover', (e) => { if (view && e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  els.main.addEventListener('drop', (e) => { if (view && e.dataTransfer.files.length) { e.preventDefault(); view.dropFiles([...e.dataTransfer.files]); } });

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'm') { e.preventDefault(); if (call.ch) toggleMute(); }
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'd') { e.preventDefault(); if (call.ch) toggleDeaf(); }
    // typing anywhere focuses the composer
    if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key.length === 1 && view && !document.querySelector('.scrim:not(.out), .pop:not(.out)') && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) view.focus();
  });

  if (location.pathname === '/' && localStorage.getItem('suspense.lastServer') && S.servers.has(localStorage.getItem('suspense.lastServer')) && !sessionStorage.getItem('suspense.booted')) {
    sessionStorage.setItem('suspense.booted', '1');
    history.replaceState(null, '', '/s/' + localStorage.getItem('suspense.lastServer'));
  }
  route();
  updateTitle();
}

export async function openDm(uid, startCall) {
  try {
    const d = await api('POST', '/dms', { uid });
    S.users[d.user.id] = d.user;
    if (!S.dms.has(d.id)) { S.dms.set(d.id, { id: d.id, users: d.users, last: d.last }); S.channels.set(d.id, { id: d.id, kind: 'dm', sid: null, last: d.last }); }
    navigate('/dm/' + d.id);
    if (startCall) join(d.id);
  } catch (x) { toast(x.message, true); }
}

// ---------- rail ----------
// Rebuilt only when its structure changes; otherwise classes are toggled in place so indicators animate.
let railSig = '', railSeen = new Set();
function renderRail() {
  const r = els.rail;
  const dmAlerts = [...S.dms.values()].filter(d => S.dmUnread[d.id] && !(S.route.view === 'dm' && S.route.ch === d.id));
  const servers = [...S.servers.values()];
  const sig = JSON.stringify([dmAlerts.map(d => [d.id, S.dmUnread[d.id], user(dmOther(d)).avatar]),
    servers.map(s => [s.id, s.name, s.icon, s.channels.reduce((n, c) => n + (S.mentions[c.id] || 0), 0), !!(call.ch && s.channels.some(c => c.id === call.ch))])]);
  if (sig !== railSig) {
    railSig = sig;
    clear(r);
    const home = h('div.rail-item', { dataset: { home: '1' } },
      h('button.rail-btn.rail-logo', { title: 'Messages', onclick: () => navigate('/') }, logo()));
    const list = h('div.rail-list');
    const seen = new Set();
    for (const d of dmAlerts) {
      const other = dmOther(d);
      seen.add('d' + d.id);
      list.append(h('div.rail-item' + (railSeen.has('d' + d.id) ? '' : '.enter'), null, h('button.rail-btn.has-img', { title: displayName(other), style: { borderRadius: '50%' }, onclick: () => navigate('/dm/' + d.id) }, avatar(other, 44)),
        h('span.rail-badge', null, S.dmUnread[d.id] > 99 ? '99+' : S.dmUnread[d.id])));
    }
    list.append(h('div.rail-sep'));
    for (const s of servers) {
      const mentions = s.channels.reduce((n, c) => n + (S.mentions[c.id] || 0), 0);
      const voiceHere = call.ch && s.channels.some(c => c.id === call.ch);
      seen.add(s.id);
      const btn = h('button.rail-btn' + (s.icon ? '.has-img' : ''), {
        title: s.name,
        onclick: () => navigate(`/s/${s.id}`),
        oncontextmenu: (e) => { e.preventDefault(); serverMenu(btn, s, 'right-start'); },
      }, serverIcon(s));
      list.append(h('div.rail-item' + (railSeen.size && !railSeen.has(s.id) ? '.enter' : ''), { dataset: { sid: s.id } }, btn,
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
  // in-place state
  r.querySelector('[data-home]').classList.toggle('active', S.route.view !== 'server');
  r.querySelectorAll('.rail-item[data-sid]').forEach(it => {
    const s = S.servers.get(it.dataset.sid);
    const active = S.route.view === 'server' && S.route.sid === it.dataset.sid;
    it.classList.toggle('active', active);
    it.classList.toggle('unread', !!s && !active && s.channels.some(c => c.kind === 'text' && isUnread(c.id)));
  });
}

function serverMenu(anchor, s, place = 'bottom-start') {
  const owner = s.owner === S.me.id;
  menu(anchor, [
    { label: 'Invite people', icon: 'users', run: () => M.invite(s) },
    owner ? { label: 'Server settings', icon: 'gear', run: () => M.serverSettings(s, navigate) } : null,
    owner ? { label: 'Create channel', icon: 'plus', run: () => M.createChannel(s, 'text', navigate) } : null,
    { label: 'Custom emoji', icon: 'smile', run: () => M.serverSettings(s, navigate, 'emoji') },
    '-',
    owner ? { label: 'Delete server', icon: 'trash', danger: true, run: () => M.deleteServer(s, navigate) }
      : { label: 'Leave server', icon: 'out', danger: true, run: () => M.leaveServer(s, navigate) },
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
      h('button.icon-btn', { title: 'New message', onclick: () => M.newDm(openDm) }, icon('plus', 'sm'))));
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
    sig = JSON.stringify([s.id, s.owner === S.me.id, s.channels.map(c => [c.id, c.name, c.kind, S.mentions[c.id] || 0]),
      s.channels.filter(c => c.kind === 'voice').map(c => participants(c.id).map(p => [p.cid, displayName(p.uid), user(p.uid).avatar, p.muted, p.deaf, p.video, p.screen]))]);
  } else {
    const dms = [...S.dms.values()].sort((a, b) => (b.last || b.id).localeCompare(a.last || a.id));
    sig = JSON.stringify(['dm', dms.map(d => { const o = dmOther(d), u = user(o); return [d.id, u.display, u.avatar, u.status, S.online.has(o), participants(d.id).length > 0, S.dmUnread[d.id] || 0]; })]);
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
        for (const c of list) g.append(...channelRow(s, c, owner, !!prevSig));
        body.append(g);
      };
      group('Text', 'text', s.channels.filter(c => c.kind === 'text'));
      group('Voice', 'voice', s.channels.filter(c => c.kind === 'voice'));
    } else {
      const dms = [...S.dms.values()].sort((a, b) => (b.last || b.id).localeCompare(a.last || a.id));
      const g = h('div.side-group');
      g.append(h('button.chan', { dataset: { ch: 'home' }, onclick: () => navigate('/') }, icon('users'), h('span.name', null, 'Home')));
      if (dms.length) g.append(h('div', { style: { height: '10px' } }));
      for (const d of dms) {
        const other = dmOther(d);
        const u = user(other);
        const inCall = participants(d.id).length > 0;
        const n = S.dmUnread[d.id];
        g.append(h('button.dm-row', { dataset: { ch: d.id }, onclick: () => navigate('/dm/' + d.id) },
          avatar(other, 32, { status: true, ring: 'var(--bg-side)' }),
          h('span.name', null, u.display, inCall ? h('span.sub', { style: { color: 'var(--ok)' } }, 'In a call') : u.status ? h('span.sub', null, u.status) : null),
          n ? h('span.chan', { style: { width: 'auto', height: 'auto', padding: 0 } }, h('span.count', null, n)) : null));
      }
      body.append(g);
    }
    body.scrollTop = top;
    updateSpeaking();
  }
  // in-place state
  body.querySelectorAll('[data-ch]').forEach(el => {
    const id = el.dataset.ch;
    const active = id === 'home' ? r.view === 'home' : r.ch === id;
    el.classList.toggle('active', active);
    if (el.classList.contains('chan') && id !== 'home') el.classList.toggle('unread', !active && S.channels.get(id) && S.channels.get(id).kind === 'text' && isUnread(id));
    if (el.classList.contains('dm-row')) el.classList.toggle('unread', !!S.dmUnread[id]);
  });
}

function channelRow(s, c, owner, animate) {
  const active = false;
  const rows = [];
  if (c.kind === 'text') {
    const m = S.mentions[c.id];
    rows.push(h('button.chan', { dataset: { ch: c.id }, onclick: () => navigate(`/s/${s.id}/${c.id}`) },
      icon('hash'), h('span.name', null, c.name),
      m ? h('span.count', null, m) : null,
      owner ? h('span.tools', null, h('span', { title: 'Edit channel', onclick: (e) => { e.stopPropagation(); M.channelSettings(c); } }, icon('gear', 'sm'))) : null));
  } else {
    const ps = participants(c.id);
    rows.push(h('button.chan', {
      dataset: { ch: c.id },
      onclick: () => { navigate(`/s/${s.id}/${c.id}`); if (call.ch !== c.id) join(c.id); },
    }, icon('voice'), h('span.name', null, c.name),
      owner ? h('span.tools', null, h('span', { title: 'Edit channel', onclick: (e) => { e.stopPropagation(); M.channelSettings(c); } }, icon('gear', 'sm'))) : null));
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
  if (c.kind === 'dm') where = displayName(dmOther(S.dms.get(c.id)));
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
  const card = h('button.me-card', { onclick: () => profileCard(card, me.id, 'top-start') },
    avatar(me.id, 34, { status: true, ring: 'var(--bg-rail)' }),
    h('span.who', null, h('b', null, me.display), h('span', null, me.status || '@' + me.name)));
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
  if (r.view === 'home') { const hv = homeView(); hv.classList.add('view-enter'); main.append(hv); return; }
  const c = S.channels.get(r.ch);
  if (!c) return;
  if (c.kind === 'voice') {
    els.stageWrap = h('div', { style: { display: 'contents' } });
    main.append(els.stageWrap);
    renderStage();
    return;
  }
  els.stageWrap = h('div', { style: { display: 'contents' } });
  main.append(els.stageWrap);
  if (c.kind === 'dm') renderStage();
  view = chatView(c.id);
  view.el.classList.add('view-enter');
  main.append(view.el);
  view.focus();
}

function renderHead() {
  const head = els.head;
  if (!head) return;
  clear(head);
  const r = S.route;
  head.append(h('button.icon-btn.menu-toggle', { title: 'Menu', onclick: () => els.app.classList.toggle('drawer') }, icon('menu')));
  if (r.view === 'home') { head.append(h('div.title', null, icon('users'), h('span', null, 'Home'))); return; }
  const c = S.channels.get(r.ch);
  if (!c) return;
  if (c.kind === 'dm') {
    const other = dmOther(S.dms.get(c.id));
    const u = user(other);
    head.append(h('div.title', { style: { cursor: 'pointer' }, onclick: (e) => profileCard(e.currentTarget, other, 'bottom-start') }, avatar(other, 26, { status: true, ring: 'var(--bg-main)' }), h('span', null, u.display)),
      u.status ? h('div.topic', null, u.status) : h('div.spacer'),
      h('div.acts', null,
        h('button.icon-btn', { title: 'Start voice call', onclick: () => join(c.id) }, icon('phone')),
        h('button.icon-btn', { title: 'Start video call', onclick: async () => { await join(c.id); if (!call.cam) toggleCam(); } }, icon('video'))));
    return;
  }
  head.append(h('div.title', null, icon(c.kind === 'voice' ? 'voice' : 'hash'), h('span', null, c.name)),
    c.topic ? h('div.topic', { title: c.topic }, c.topic) : h('div.spacer'),
    h('div.acts', null,
      h('button.icon-btn' + (membersOpen ? '.on' : ''), { title: 'Member list', onclick: () => {
        membersOpen = !membersOpen;
        localStorage.setItem('suspense.members', membersOpen ? '1' : '0');
        els.app.classList.toggle('show-members', membersOpen);
        renderMembers(); renderHead();
      } }, icon('users'))));
}

function homeView() {
  const findInput = h('input.input', { placeholder: 'Username', autocapitalize: 'off', spellcheck: false });
  const go = () => { const v = findInput.value.trim(); if (v) M.startDmByName(v, openDm); };
  findInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  const card = (ic, title, sub, run) => h('button.home-card', { onclick: run }, h('span.ic', null, icon(ic)), h('span', null, h('b', null, title), sub ? h('span', null, sub) : null));
  return h('div.home.scroll', null,
    h('h1', null, S.me.display),
    h('div.home-grid', null,
      card('plus', 'Create a server', null, () => M.createServer(navigate)),
      card('link', 'Join a server', null, () => M.joinServer(navigate)),
      S.me.guest ? card('check', 'Save your account', null, () => M.userSettings('account')) : card('gear', 'Profile', null, () => M.userSettings())),
    h('div.home-sec', null,
      h('div.find-dm', null, findInput, h('button.btn.primary', { onclick: go }, 'Message'))));
}

// ---------- members ----------
function renderMembers() {
  const box = els.members;
  if (!box) return;
  const r = S.route;
  const show = r.view === 'server' && S.channels.get(r.ch) && S.channels.get(r.ch).kind === 'text' && membersOpen;
  box.style.display = show ? '' : 'none';
  els.app.classList.toggle('show-members', show);
  if (!show) return;
  clear(box);
  const s = S.servers.get(r.sid);
  const ids = s.members.slice().sort((a, b) => displayName(a).localeCompare(displayName(b)));
  const onl = ids.filter(id => S.online.has(id)), off = ids.filter(id => !S.online.has(id));
  const row = (id, offline) => {
    const u = user(id);
    const vc = voiceOf(id);
    const el = h('button.member' + (offline ? '.offline' : ''), { onclick: () => profileCard(el, id, 'left-start') },
      avatar(id, 32, { status: true, ring: 'var(--bg-side)' }),
      h('span.who', null, h('b', { style: { color: u.color } }, u.display, s.owner === id ? icon('crown', 'crown') : null),
        vc ? h('span', { style: { color: 'var(--ok)' } }, 'In voice') : u.status ? h('span', null, u.status) : null));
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
  const n = Object.values(S.dmUnread).reduce((a, b) => a + b, 0) + Object.values(S.mentions).reduce((a, b) => a + b, 0);
  document.title = n ? `(${n}) Suspense` : 'Suspense';
}

function notify(msg) {
  if (msg.author === S.me.id || msg.kind !== 'msg') return;
  const isDm = S.dms.has(msg.ch);
  const mention = msg.body && msg.body.includes(`<@${S.me.id}>`);
  const here = S.route.ch === msg.ch && !document.hidden;
  if (here || !(isDm || mention)) return;
  chime('msg');
  if ('Notification' in window && Notification.permission === 'granted' && localStorage.getItem('suspense.notify') !== 'off' && document.hidden) {
    const c = S.channels.get(msg.ch);
    const where = isDm ? displayName(msg.author) : `${displayName(msg.author)} in #${c.name}`;
    const n = new Notification(where, { body: plain(msg.body) || 'Sent an attachment', tag: msg.ch, icon: '/icon-192.png' });
    n.onclick = () => { window.focus(); navigate(isDm ? '/dm/' + msg.ch : `/s/${c.sid}/${c.id}`); n.close(); };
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
