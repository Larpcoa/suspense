// The call screen: tiles, spotlight, stage channels, soundboard, activities,
// and the per-user voice menu (volume + moderator actions).
import { h, icon, clear, toast } from './util.js';
import { api } from './api.js';
import { S, on, user, displayName, can } from './state.js';
import { avatar, popover, closePop, menu, profileCard } from './ui.js';
import { emojiGlyph } from './pickers.js';
import {
  call, join, leave, toggleMute, toggleDeaf, toggleCam, toggleScreen, participants, isSpeaking, remoteTrack,
  userVolume, setUserVolume, streamVolume, setStreamVolume, pttMode, pttKey, keyLabel, micLive,
  DEFAULT_SOUNDS, playSound, playSoundLocal, startActivity, actSet, actStroke, stopActivity, sendVoiceState,
  CAM_FILTERS, camFxPref, setCamFx, goLivePref, setGoLive,
} from './voice.js';

// ---------- tiles ----------
const videoEls = new Map(); // track id -> <video>
function videoFor(track) {
  let v = videoEls.get(track.id);
  if (!v) {
    v = h('video', { autoplay: true, playsInline: true, muted: true });
    v.srcObject = new MediaStream([track]);
    videoEls.set(track.id, v);
    track.addEventListener('ended', () => videoEls.delete(track.id));
  }
  return v;
}
const seenTiles = new Set();
let spotKey = null;
function tile(p, track, kind, me, sid) {
  const u = user(p.uid);
  const tkey = p.cid + kind;
  const fresh = !seenTiles.has(tkey);
  seenTiles.add(tkey);
  const t = h('div.tile' + (fresh ? '.enter' : '') + (kind === 'screen' ? '.screen' : '') + (me && kind === 'cam' ? '.mirror' : '') + (spotKey === tkey ? '.spot' : ''), { dataset: { cid: p.cid, kind, key: tkey } });
  if (track) {
    const v = videoFor(track);
    t.append(v);
    v.play().catch(() => {});
  } else {
    t.style.background = 'color-mix(in srgb, ' + u.color + ' 22%, #1a1a1d)';
    t.append(avatar(p.uid, 96));
  }
  const acts = h('div.tile-acts');
  acts.append(h('button', { title: spotKey === tkey ? 'Back to grid' : 'Focus', onclick: (e) => { e.stopPropagation(); spotKey = spotKey === tkey ? null : tkey; rerender(); } }, icon(spotKey === tkey ? 'grid' : 'spot', 'sm')));
  if (track) acts.append(h('button', { title: 'Full screen', onclick: (e) => { e.stopPropagation(); const v = t.querySelector('video'); t.requestFullscreen ? t.requestFullscreen() : v && v.webkitEnterFullscreen && v.webkitEnterFullscreen(); } }, icon('expand', 'sm')));
  t.append(acts);
  if (kind === 'screen' && !me && remoteTrack(p.cid, 'screenAudio')) {
    const r = h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: streamVolume(p.uid), oninput: (e) => setStreamVolume(p.uid, +e.target.value), onclick: (e) => e.stopPropagation() });
    t.append(h('div.tile-vol', { title: 'Stream volume' }, icon('sound', 'sm'), r));
  }
  const flags = [];
  if (kind === 'cam') {
    if (p.sdeaf) flags.push(icon('headOff', 'forced')); else if (p.deaf) flags.push(icon('headOff'));
    else if (p.smute) flags.push(icon('micOff', 'forced')); else if (p.muted) flags.push(icon('micOff'));
  }
  t.append(h('div.label', null, ...flags, kind === 'screen' ? h('span.live', null, 'LIVE') : null, h('span', null, (kind === 'screen' ? `${displayName(p.uid, sid)}'s screen` : displayName(p.uid, sid)) + (me ? ' (you)' : ''))));
  t.addEventListener('dblclick', () => { spotKey = spotKey === tkey ? null : tkey; rerender(); });
  t.addEventListener('contextmenu', (e) => { e.preventDefault(); voiceUserMenu({ x: e.clientX, y: e.clientY }, S.channels.get(p.ch || call.ch), p); });
  return t;
}

export function updateSpeaking() {
  document.querySelectorAll('.tile[data-kind="cam"], .speaker').forEach(t => t.classList.toggle('speaking', isSpeaking(t.dataset.cid)));
  document.querySelectorAll('.voice-user .av').forEach(a => a.classList.toggle('speaking', isSpeaking(a.dataset.cid)));
  const mic = document.querySelector('.stage-bar [data-mic]');
  if (mic) mic.classList.toggle('talking', call.ch && micLive() && isSpeaking(S.cid));
}

// ---------- stage renderer ----------
let st = null;   // persistent skeleton so the activity iframe never reloads
let rerender = () => {};
export function renderStage(wrap, c) {
  rerender = () => renderStage(wrap, c);
  const ps = participants(c.id).map(p => ({ ...p, ch: c.id }));
  const mine = call.ch === c.id;
  if (c.kind === 'dm' && !ps.length && !mine) { clearStage(wrap); return; }
  if (c.kind === 'stage') { clearStage(wrap); stageLayout(wrap, c, ps, mine); return; }
  if (!st || st.wrap !== wrap || st.ch !== c.id || !st.stage.isConnected) {
    clearStage(wrap);
    const stage = h('div.stage' + (c.kind === 'dm' ? '.in-dm' : ''));
    const top = h('div.stage-top');
    const body = h('div.stage-body');
    const main = h('div.stage-main');
    const grid = h('div.stage-grid');
    const bar = h('div.stage-bar');
    body.append(main, grid);
    stage.append(top, body, bar);
    wrap.append(stage);
    const ro = new ResizeObserver(() => fit());
    ro.observe(grid);
    st = { wrap, ch: c.id, stage, top, body, main, grid, bar, ro, act: null, actKey: null, mainKey: null };
  }
  const sid = c.sid;
  const act = mine ? S.acts.get(c.id) : null;
  // activity panel lives in main and is reused while the same one runs
  const key = act ? act.ch + act.kind + act.started : null;
  if (key !== st.actKey) {
    if (st.act) { st.act.destroy(); st.act = null; }
    st.actKey = key;
    if (act) st.act = activityPanel(act, c);
  } else if (st.act) st.act.update(act);

  const tiles = [];
  for (const p of ps) {
    const me = p.cid === S.cid;
    const cam = me ? call.cam : (p.video ? remoteTrack(p.cid, 'cam') : null);
    const scr = me ? call.screen : (p.screen ? remoteTrack(p.cid, 'screen') : null);
    if (scr) tiles.push(tile(p, scr, 'screen', me, sid));
    tiles.push(tile(p, cam, 'cam', me, sid));
  }
  if (spotKey && !tiles.some(t => t.dataset.key === spotKey)) spotKey = null;
  const spot = !act && spotKey ? tiles.find(t => t.dataset.key === spotKey) : null;

  // main area: activity or focused tile
  if (act) { if (st.main.firstChild !== st.act.el) { clear(st.main); st.main.append(st.act.el); } }
  else { clear(st.main); if (spot) st.main.append(spot); }
  st.body.classList.toggle('has-main', !!(act || spot));
  st.stage.classList.toggle('has-act', !!act);
  clear(st.grid);
  const rest = tiles.filter(t => t !== spot);
  if (!tiles.length) st.grid.append(h('div.stage-empty', null, h('h3', null, c.kind === 'dm' ? 'Call' : c.name)));
  else st.grid.append(...rest);
  st.n = rest.length;

  // status line + running activity hint
  clear(st.top);
  if (c.kind !== 'dm') st.top.append(statusPill(c, mine));
  const running = S.acts.get(c.id);
  if (running && !mine) st.top.append(h('span.act-hint', null, icon(ACTS[running.kind].icon, 'sm'), ACTS[running.kind].name));

  drawBar(st.bar, c, mine);
  fit();
  updateSpeaking();
}
function clearStage(wrap) {
  if (st) { if (st.act) st.act.destroy(); st.ro.disconnect(); st = null; }
  clear(wrap);
}
export function stageGone() { if (st && !st.stage.isConnected) { if (st.act) st.act.destroy(); st.ro.disconnect(); st = null; } }

function fit() {
  if (!st) return;
  const grid = st.grid, n = st.n || 0;
  if (!n) return;
  if (st.body.classList.contains('has-main')) { grid.style.gridTemplateColumns = ''; return; }
  const W = grid.clientWidth - 24, H = grid.clientHeight - 24, gap = 8;
  let best = { w: 0, cols: 1 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const w = Math.min((W - gap * (cols - 1)) / cols, ((H - gap * (rows - 1)) / rows) * 16 / 9);
    if (w > best.w) best = { w, cols };
  }
  grid.style.gridTemplateColumns = `repeat(${best.cols}, ${Math.max(60, Math.floor(best.w))}px)`;
}

let prevBar = null;
function drawBar(bar, c, mine) {
  clear(bar);
  if (!mine) {
    bar.append(h('button.round.join', { onclick: () => join(c.id) }, icon('phone'), c.kind === 'dm' ? 'Join call' : 'Join voice'));
    return;
  }
  const ptt = pttMode();
  const st2 = { m: !micLive() && !ptt, d: call.deaf, c: !!call.cam, s: !!call.screen };
  const f = (k) => (prevBar && prevBar[k] !== st2[k] ? '.flip' : '');
  prevBar = st2;
  const off = call.muted || call.deaf || call.forced.smute;
  bar.append(
    h('button.round' + f('m') + (off ? '.off' : '') + (ptt && !off ? '.ptt' : ''), { dataset: { mic: '1' }, title: off ? 'Unmute' : ptt ? `Push to talk (${keyLabel(pttKey())})` : 'Mute', onclick: () => toggleMute() },
      icon(off ? 'micOff' : 'mic'), ptt && !off ? h('span.ptt-tag', null, keyLabel(pttKey())) : null),
    h('button.round' + f('d') + (call.deaf ? '.off' : ''), { title: call.deaf ? 'Undeafen' : 'Deafen', onclick: () => toggleDeaf() }, icon(call.deaf ? 'headOff' : 'head')),
    split(h('button.round' + f('c') + (call.cam ? '.on' : ''), { title: call.cam ? 'Turn off camera' : 'Turn on camera', onclick: () => toggleCam() }, icon(call.cam ? 'video' : 'videoOff')), (a) => effectsPop(a), 'Video effects'),
    split(h('button.round' + f('s') + (call.screen ? '.on' : ''), { title: call.screen ? 'Stop sharing' : 'Share your screen', onclick: () => toggleScreen() }, icon('screen')), (a) => goLivePop(a), 'Stream quality'),
    h('button.round', { title: 'Activities', onclick: (e) => activitiesPop(e.currentTarget, c) }, icon('rocket')),
    canBoard(c) ? h('button.round', { title: 'Soundboard', onclick: (e) => soundboardPop(e.currentTarget, c) }, icon('sound')) : null,
    h('button.round.hang', { title: 'Leave call', onclick: () => leave() }, icon('hang')));
}
function split(btn, open, title) {
  return h('div.split', null, btn, h('button.caret', { title, onclick: (e) => open(e.currentTarget) }, icon('caret', 'sm')));
}
const canBoard = (c) => !c.sid || can(c.sid, 'soundboard', c.id);

function statusPill(c, mine) {
  const canSet = mine || can(c.sid, 'manageChannels', c.id);
  const txt = c.vstatus;
  if (!txt && !canSet) return h('span');
  const b = h('button.vstatus' + (txt ? '' : '.empty'), { disabled: !canSet, title: canSet ? 'Set a channel status' : '' }, icon('status', 'sm'), h('span', null, txt || 'Set a status'));
  b.onclick = () => {
    const inp = h('input.input', { value: txt || '', maxLength: 120, placeholder: 'What\'s happening here?' });
    const save = async () => { closePop(); try { await api('PUT', `/channels/${c.id}/vstatus`, { status: inp.value }); } catch (x) { toast(x.message, true); } };
    inp.onkeydown = (e) => { if (e.key === 'Enter') save(); };
    popover(b, h('div.vstatus-pop', null, inp, h('div.row', null, txt ? h('button.btn.small', { onclick: () => { inp.value = ''; save(); } }, 'Clear') : null, h('button.btn.small.primary', { onclick: save }, 'Save'))), { place: 'bottom-start' });
    setTimeout(() => inp.focus(), 30);
  };
  return b;
}

// ---------- stage channels ----------
const isMod = (c) => can(c.sid, 'muteMembers', c.id) || can(c.sid, 'moveMembers', c.id) || can(c.sid, 'manageChannels', c.id);
function stageLayout(wrap, c, ps, mine) {
  const speakers = ps.filter(p => !p.suppress);
  const audience = ps.filter(p => p.suppress).sort((a, b) => (b.hand ? 1 : 0) - (a.hand ? 1 : 0) || (a.hand || 0) - (b.hand || 0));
  const me = ps.find(p => p.cid === S.cid);
  const mod = isMod(c);
  const stage = h('div.stage.stage-room');
  const top = h('div.stage-top', null, h('div.stage-title', null, icon('stage'), h('b', null, c.topic || c.name)), statusPill(c, mine));
  const sp = h('div.speakers');
  for (const p of speakers) {
    const isMe = p.cid === S.cid;
    const cam = isMe ? call.cam : (p.video ? remoteTrack(p.cid, 'cam') : null);
    const scr = isMe ? call.screen : (p.screen ? remoteTrack(p.cid, 'screen') : null);
    if (scr) sp.append(tile(p, scr, 'screen', isMe, c.sid));
    if (cam) sp.append(tile(p, cam, 'cam', isMe, c.sid));
    else sp.append(h('button.speaker', { dataset: { cid: p.cid }, onclick: (e) => voiceUserMenu(e.currentTarget, c, p) },
      avatar(p.uid, 84), h('span.nm', null, (p.smute || p.muted) ? icon('micOff', 'sm') : null, displayName(p.uid, c.sid)), h('span.role', null, 'Speaker')));
  }
  if (!speakers.length) sp.append(h('div.stage-empty', null, h('h3', null, 'No one is speaking yet')));
  const aud = h('div.audience', null, h('div.aud-head', null, h('b', null, `Audience`), h('span.dim', null, audience.length)));
  const list = h('div.aud-list');
  for (const p of audience) list.append(h('button.aud' + (p.hand ? '.hand' : ''), { title: displayName(p.uid, c.sid), onclick: (e) => voiceUserMenu(e.currentTarget, c, p) },
    avatar(p.uid, 44), p.hand ? h('span.hand-badge', null, icon('hand', 'sm')) : null, h('span.nm', null, displayName(p.uid, c.sid))));
  aud.append(list);
  const hands = audience.filter(p => p.hand);
  const reqs = mod && mine && hands.length ? h('div.requests', null, h('div.aud-head', null, icon('hand', 'sm'), h('b', null, 'Requests to speak')),
    hands.map(p => h('div.req', null, avatar(p.uid, 28), h('span', null, displayName(p.uid, c.sid)),
      h('button.btn.small.primary', { onclick: () => modAct(c, p.uid, { suppress: false }) }, 'Invite'),
      h('button.btn.small', { onclick: () => modAct(c, p.uid, { suppress: true }) }, 'Dismiss')))) : null;
  const bar = h('div.stage-bar');
  if (!mine) bar.append(h('button.round.join', { onclick: () => join(c.id) }, icon('stage'), 'Join stage'));
  else if (me && me.suppress) {
    bar.append(
      h('button.round.wide' + (me.hand ? '.on' : ''), { onclick: () => sendVoiceState({ hand: !me.hand }) }, icon('hand'), me.hand ? 'Lower hand' : 'Request to speak'),
      mod ? h('button.round.wide', { onclick: () => sendVoiceState({ suppress: false }) }, icon('stage'), 'Become a speaker') : null,
      h('button.round', { title: call.deaf ? 'Undeafen' : 'Deafen', onclick: () => toggleDeaf() }, icon(call.deaf ? 'headOff' : 'head')),
      h('button.round.hang', { title: 'Leave quietly', onclick: () => leave() }, icon('hang')));
  } else {
    const off = call.muted || call.deaf || call.forced.smute;
    bar.append(
      h('button.round' + (off ? '.off' : ''), { dataset: { mic: '1' }, title: off ? 'Unmute' : 'Mute', onclick: () => toggleMute() }, icon(off ? 'micOff' : 'mic')),
      split(h('button.round' + (call.cam ? '.on' : ''), { title: 'Camera', onclick: () => toggleCam() }, icon(call.cam ? 'video' : 'videoOff')), (a) => effectsPop(a), 'Video effects'),
      split(h('button.round' + (call.screen ? '.on' : ''), { title: 'Share your screen', onclick: () => toggleScreen() }, icon('screen')), (a) => goLivePop(a), 'Stream quality'),
      canBoard(c) ? h('button.round', { title: 'Soundboard', onclick: (e) => soundboardPop(e.currentTarget, c) }, icon('sound')) : null,
      h('button.round.wide', { onclick: () => sendVoiceState({ suppress: true }) }, icon('users'), 'Move to audience'),
      h('button.round.hang', { title: 'Leave', onclick: () => leave() }, icon('hang')));
  }
  stage.append(top, h('div.stage-scroll.scroll', null, sp, reqs, aud), bar);
  wrap.append(stage);
  updateSpeaking();
}

// ---------- voice user menu ----------
async function modAct(c, uid, body) {
  try { await api('PATCH', `/channels/${c.id}/voice/${uid}`, body); } catch (x) { toast(x.message, true); }
}
export function voiceUserMenu(anchor, c, p) {
  if (!c) return;
  const me = p.uid === S.me.id;
  const inMyCall = call.ch === c.id;
  const sid = c.sid;
  const box = h('div.menu.vu-menu');
  box.append(h('div.vu-head', null, avatar(p.uid, 32), h('div.who', null, h('b', null, displayName(p.uid, sid)), h('span.dim', null, '@' + user(p.uid).name)),
    p.dev === 'mobile' ? icon('mobile', 'sm') : null));
  const item = (label, ic, run, danger) => box.append(h('button' + (danger ? '.danger' : ''), { onclick: () => { closePop(); run(); } }, h('span', null, label), ic ? icon(ic, 'sm') : null));
  if (!me && inMyCall) {
    const vol = h('input', { type: 'range', min: 0, max: 2, step: 0.05, value: userVolume(p.uid) });
    const vl = h('span.dim', null, Math.round(userVolume(p.uid) * 100) + '%');
    vol.oninput = () => { setUserVolume(p.uid, +vol.value); vl.textContent = Math.round(vol.value * 100) + '%'; };
    box.append(h('div.vu-vol', null, h('span', null, 'User volume'), vl), vol);
    if (p.screen && remoteTrack(p.cid, 'screenAudio')) {
      const sv = h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: streamVolume(p.uid), oninput: (e) => setStreamVolume(p.uid, +e.target.value) });
      box.append(h('div.vu-vol', null, h('span', null, 'Stream volume')), sv);
    }
    box.append(h('hr'));
  }
  item('Profile', 'users', () => profileCard(anchor, p.uid));
  if (sid) {
    const stage = c.kind === 'stage';
    const mod = isMod(c);
    if (stage && p.suppress && mod) item('Invite to speak', 'stage', () => modAct(c, p.uid, { suppress: false }));
    if (stage && !p.suppress && (mod || me)) item('Move to audience', 'users', () => me ? sendVoiceState({ suppress: true }) : modAct(c, p.uid, { suppress: true }));
    if (!me || can(sid, 'muteMembers', c.id)) {
      const items = [];
      if (can(sid, 'muteMembers', c.id)) items.push(['smute', p.smute ? 'Server unmute' : 'Server mute', 'micOff']);
      if (can(sid, 'deafenMembers', c.id)) items.push(['sdeaf', p.sdeaf ? 'Server undeafen' : 'Server deafen', 'headOff']);
      if (items.length) box.append(h('hr'));
      for (const [k, l, ic] of items) item(l, ic, () => modAct(c, p.uid, { [k]: !p[k] }));
      if (can(sid, 'moveMembers', c.id)) {
        const others = (S.servers.get(sid).channels || []).filter(x => (x.kind === 'voice' || x.kind === 'stage') && x.id !== c.id);
        if (others.length) item('Move to', 'right', () => menu(anchor, others.map(x => ({ label: x.name, icon: x.kind === 'stage' ? 'stage' : 'voice', run: () => modAct(c, p.uid, { move: x.id }) }))));
        item('Disconnect', 'hang', () => modAct(c, p.uid, { kick: true }), true);
      }
    }
  }
  popover(anchor, box, { place: 'right-start' });
}

// ---------- popovers: effects, stream quality ----------
function effectsPop(anchor) {
  let pref = camFxPref();
  const box = h('div.fx-pop');
  const draw = () => {
    clear(box);
    box.append(h('div.pop-title', null, 'Video effects'));
    const grid = h('div.fx-filters');
    for (const k of Object.keys(CAM_FILTERS)) grid.append(h('button.fx' + (pref.filter === k ? '.on' : ''), { onclick: async () => { pref = { ...pref, filter: k }; draw(); await setCamFx(pref); } },
      h('i', { style: { filter: CAM_FILTERS[k] || 'none' } }), h('span', null, k === 'none' ? 'None' : k[0].toUpperCase() + k.slice(1))));
    const sw = h('button.switch' + (pref.blur ? '.on' : ''), { role: 'switch', onclick: async () => { pref = { ...pref, blur: !pref.blur }; sw.classList.toggle('on', pref.blur); await setCamFx(pref); } });
    box.append(grid, h('div.row-set', null, h('span', null, 'Blur background'), sw));
  };
  draw();
  popover(anchor, box, { place: 'top' });
}
function segOf(opts, val, onpick) {
  const i0 = Math.max(0, opts.findIndex(o => o[0] === val));
  const seg = h('div.seg', { style: { '--n': opts.length, '--i': i0 } });
  opts.forEach(([v, l], i) => seg.append(h('button' + (i === i0 ? '.on' : ''), { onclick: () => {
    seg.style.setProperty('--i', i);
    seg.querySelectorAll('button').forEach((b, j) => b.classList.toggle('on', i === j));
    onpick(v);
  } }, l)));
  return seg;
}
function goLivePop(anchor) {
  const g = goLivePref();
  const set = (patch) => setGoLive({ ...goLivePref(), ...patch });
  const sw = h('button.switch' + (g.audio ? '.on' : ''), { role: 'switch', onclick: () => { const v = !goLivePref().audio; sw.classList.toggle('on', v); set({ audio: v }); } });
  popover(anchor, h('div.golive-pop', null,
    h('div.pop-title', null, 'Stream quality'),
    h('span.label', null, 'Resolution'), segOf([[720, '720p'], [1080, '1080p'], [1440, '1440p'], [0, 'Source']], g.res, (v) => set({ res: v })),
    h('span.label', null, 'Frame rate'), segOf([[15, '15'], [30, '30'], [60, '60']], g.fps, (v) => set({ fps: v })),
    h('div.row-set', null, h('span', null, 'Share audio'), sw)), { place: 'top' });
}

// ---------- soundboard ----------
function soundboardPop(anchor, c) {
  const box = h('div.soundboard');
  const groups = [];
  const here = c.sid ? S.servers.get(c.sid) : null;
  if (here && (here.sounds || []).length) groups.push([here.name, here.sounds]);
  for (const s of S.servers.values()) if (s !== here && (s.sounds || []).length && (!here || can(here.id, 'externalEmoji', c.id))) groups.push([s.name, s.sounds]);
  groups.push(['Default', DEFAULT_SOUNDS]);
  let cool = false;
  for (const [name, list] of groups) {
    const g = h('div.sb-grid');
    for (const snd of list) {
      const b = h('button.snd', { title: snd.name, onclick: () => {
        if (cool) return;
        if (call.muted || call.forced.smute || call.forced.suppress) { toast('Unmute to use the soundboard'); return; }
        playSound(snd.id);
        cool = true;
        box.classList.add('cool');
        setTimeout(() => { cool = false; box.classList.remove('cool'); }, 1500);
      } }, h('span.e', null, snd.emoji ? emojiGlyph(snd.emoji) : '🔊'), h('span.n', null, snd.name),
        h('span.prev', { title: 'Preview', onclick: (e) => { e.stopPropagation(); playSoundLocal(snd, true); } }, icon('play', 'sm')));
      g.append(b);
    }
    box.append(h('div.sb-head', null, name), g);
  }
  popover(anchor, box, { place: 'top' });
}
on('soundfx', (m) => {
  const e = m.sound && m.sound.emoji;
  for (const el of document.querySelectorAll(`.tile[data-cid="${m.cid}"][data-kind="cam"], .speaker[data-cid="${m.cid}"], .voice-user .av[data-cid="${m.cid}"]`)) {
    const f = h('span.sfx', null, e ? emojiGlyph(e) : '🔊');
    (el.classList.contains('av') ? el.parentElement : el).append(f);
    setTimeout(() => f.remove(), 1600);
  }
});

// ---------- activities ----------
const ACTS = {
  watch: { name: 'Watch Together', icon: 'tv', descr: 'YouTube, synced for everyone' },
  sketch: { name: 'Sketch', icon: 'brush', descr: 'One shared canvas' },
  four: { name: 'Four in a Row', icon: 'dots4', descr: 'Two players, everyone watches' },
};
function activitiesPop(anchor, c) {
  const box = h('div.acts-pop');
  const draw = (watching) => {
    clear(box);
    box.append(h('div.pop-title', null, 'Activities'));
    if (watching) {
      const inp = h('input.input', { placeholder: 'Paste a YouTube link' });
      const go = () => { if (!inp.value.trim()) return; startActivity('watch', { url: inp.value.trim() }); closePop(); };
      inp.onkeydown = (e) => { if (e.key === 'Enter') go(); };
      box.append(inp, h('div.row', null, h('button.btn.small', { onclick: () => draw(false) }, 'Back'), h('button.btn.small.primary', { onclick: go }, 'Start')));
      setTimeout(() => inp.focus(), 30);
      return;
    }
    for (const [k, a] of Object.entries(ACTS)) box.append(h('button.act-card', { onclick: () => { if (k === 'watch') draw(true); else { startActivity(k); closePop(); } } },
      h('span.ai', null, icon(a.icon)), h('span', null, h('b', null, a.name), h('small', null, a.descr))));
  };
  draw(false);
  popover(anchor, box, { place: 'top' });
}

function activityPanel(act, c) {
  const el = h('div.activity');
  const head = h('div.act-head');
  const body = h('div.act-body');
  el.append(head, body);
  let cur = act;
  const drawHead = () => {
    clear(head);
    const hostHere = participants(c.id).some(p => p.uid === cur.host);
    const canStop = cur.host === S.me.id || !hostHere || (c.sid && can(c.sid, 'moveMembers', c.id));
    head.append(icon(ACTS[cur.kind].icon, 'sm'), h('b', null, ACTS[cur.kind].name), h('span.dim', null, `started by ${displayName(cur.host, c.sid)}`), h('span.spacer'),
      canStop ? h('button.icon-btn', { title: 'End activity', onclick: () => stopActivity() }, icon('x', 'sm')) : null);
  };
  drawHead();
  const impl = (cur.kind === 'watch' ? watchPanel : cur.kind === 'sketch' ? sketchPanel : fourPanel)(body, act, c);
  return {
    el,
    update(a) { cur = a; drawHead(); impl.update(a); },
    destroy() { impl.destroy(); el.remove(); },
  };
}

// watch together: YouTube iframe API, host-agnostic sync from shared state
let ytReady = null;
function ytApi() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (!ytReady) ytReady = new Promise((res) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { if (prev) prev(); res(window.YT); };
    document.head.append(h('script', { src: 'https://www.youtube.com/iframe_api', async: true }));
  });
  return ytReady;
}
function watchPanel(body, act, c) {
  const holder = h('div.yt-holder', null, h('div'));
  const queue = h('div.yt-queue');
  const inp = h('input.input', { placeholder: 'Paste a YouTube link' });
  const playNow = h('button.btn.small.primary', { onclick: () => { if (inp.value.trim()) { actSet({ url: inp.value.trim() }); inp.value = ''; } } }, 'Play now');
  const addQ = h('button.btn.small', { onclick: () => { if (inp.value.trim()) { actSet({ queue: inp.value.trim() }); inp.value = ''; } } }, 'Queue');
  inp.onkeydown = (e) => { if (e.key === 'Enter') playNow.click(); };
  body.append(holder, h('div.yt-bar', null, inp, playNow, addQ), queue);
  let cur = act, offset = Date.now() - act.now, player = null, applying = 0, dead = false;
  const target = () => cur.state.t + (cur.state.playing ? (Date.now() - offset - cur.state.at) / 1000 : 0);
  const apply = () => {
    if (!player || !player.getPlayerState) return;
    const s = cur.state;
    applying = Date.now();
    const data = player.getVideoData ? player.getVideoData() : {};
    if (!data || data.video_id !== s.vid) {
      if (s.playing) player.loadVideoById(s.vid, target()); else player.cueVideoById(s.vid, target());
      return;
    }
    const t = player.getCurrentTime();
    if (Math.abs(t - target()) > 1.5) player.seekTo(target(), true);
    const ps = player.getPlayerState();
    if (s.playing && ps !== 1 && ps !== 3) player.playVideo();
    if (!s.playing && ps === 1) player.pauseVideo();
  };
  const drawQueue = () => {
    clear(queue);
    if (cur.state.queue.length) {
      queue.append(h('span.dim', null, `Up next · ${cur.state.queue.length}`), h('button.btn.small', { onclick: () => actSet({ next: true }) }, 'Skip'));
      for (const v of cur.state.queue.slice(0, 6)) queue.append(h('img', { src: `https://i.ytimg.com/vi/${v}/mqdefault.jpg`, alt: '' }));
    }
  };
  drawQueue();
  if (!cur.state.vid) holder.append(h('div.yt-empty', null, 'Paste a link below to start'));
  ytApi().then((YT) => {
    if (dead) return;
    player = new YT.Player(holder.firstChild, {
      videoId: cur.state.vid || undefined,
      playerVars: { autoplay: cur.state.playing ? 1 : 0, playsinline: 1, rel: 0, modestbranding: 1, start: Math.floor(target()) },
      events: {
        onReady: () => apply(),
        onStateChange: (e) => {
          if (Date.now() - applying < 900) return;
          const t = player.getCurrentTime();
          if (e.data === 1 && (!cur.state.playing || Math.abs(t - target()) > 2)) actSet({ playing: true, t });
          else if (e.data === 2 && cur.state.playing) actSet({ playing: false, t });
          else if (e.data === 0 && cur.state.queue.length) {
            // whoever sorts first in the room advances the queue, so it only skips once
            const first = participants(c.id).map(p => p.uid).sort()[0];
            if (first === S.me.id) actSet({ next: true });
          }
        },
      },
    });
  });
  // drift check
  const iv = setInterval(() => { if (player && cur.state.playing && Date.now() - applying > 3000) { const t = player.getCurrentTime && player.getCurrentTime(); if (t !== undefined && Math.abs(t - target()) > 2.5) apply(); } }, 4000);
  return {
    update(a) { cur = a; offset = Date.now() - a.now; const e = holder.querySelector('.yt-empty'); if (e && a.state.vid) e.remove(); drawQueue(); apply(); },
    destroy() { dead = true; clearInterval(iv); try { player && player.destroy(); } catch {} },
  };
}

// sketch: normalized strokes, chunked so others see lines as they're drawn
const INK = ['#f4f4f5', '#f87171', '#fbbf24', '#4ade80', '#60a5fa', '#c084fc'];
function sketchPanel(body, act, c) {
  const cv = h('canvas.sketch');
  const wrap = h('div.sketch-wrap', null, cv);
  let color = INK[0], width = 4;
  const tools = h('div.sketch-tools');
  const drawTools = () => {
    clear(tools);
    for (const k of INK) tools.append(h('button.ink' + (k === color ? '.on' : ''), { style: { '--c': k }, onclick: () => { color = k; drawTools(); } }));
    tools.append(h('span.sep'));
    for (const w of [3, 8, 18]) tools.append(h('button.nib' + (w === width ? '.on' : ''), { onclick: () => { width = w; drawTools(); } }, h('i', { style: { width: w + 'px', height: w + 'px' } })));
    tools.append(h('span.sep'),
      h('button.icon-btn', { title: 'Undo', onclick: () => actSet({ undo: true }) }, icon('undo', 'sm')),
      h('button.icon-btn', { title: 'Clear', onclick: () => actSet({ clear: true }) }, icon('trash', 'sm')));
  };
  drawTools();
  body.append(wrap, tools);
  let cur = act;
  const ctx = cv.getContext('2d');
  let W = 0, H = 0;
  const stroke = (s) => {
    const p = s.p;
    if (p.length < 2) return;
    ctx.strokeStyle = s.c; ctx.lineWidth = s.w * W / 1000; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(p[0] * W, p[1] * H);
    if (p.length === 2) ctx.lineTo(p[0] * W + 0.01, p[1] * H);
    for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i] * W, p[i + 1] * H);
    ctx.stroke();
  };
  const redraw = () => { ctx.clearRect(0, 0, W, H); for (const s of cur.state.strokes) stroke(s); if (live) stroke(live); };
  const ro = new ResizeObserver(() => {
    const r = wrap.getBoundingClientRect();
    const w = Math.min(r.width, r.height * 16 / 9), dpr = devicePixelRatio || 1;
    cv.style.width = w + 'px'; cv.style.height = w * 9 / 16 + 'px';
    cv.width = Math.round(w * dpr); cv.height = Math.round(w * 9 / 16 * dpr);
    W = cv.width; H = cv.height;
    redraw();
  });
  ro.observe(wrap);
  let live = null;
  const pt = (e) => { const r = cv.getBoundingClientRect(); return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))]; };
  const flush = (end) => {
    if (!live || live.p.length < 2) return;
    const s = { c: live.c, w: live.w, p: live.p.map(n => Math.round(n * 1000) / 1000), u: S.me.id };
    actStroke(s);
    cur.state.strokes.push(s);
    const last = live.p.slice(-2);
    live = end ? null : { ...live, p: last };
  };
  cv.addEventListener('pointerdown', (e) => { cv.setPointerCapture(e.pointerId); live = { c: color, w: width, p: pt(e) }; redraw(); });
  cv.addEventListener('pointermove', (e) => {
    if (!live) return;
    const [x, y] = pt(e);
    const n = live.p.length;
    if (Math.hypot(x - live.p[n - 2], y - live.p[n - 1]) < 0.002) return;
    live.p.push(x, y);
    stroke({ ...live, p: live.p.slice(-4) });
    if (live.p.length >= 120) flush(false);
  });
  const up = () => { if (live) { if (live.p.length === 2) live.p.push(live.p[0] + 0.001, live.p[1]); flush(true); } };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);
  const off = on('act.ev', (m) => { if (m.ch === c.id && m.stroke) stroke(m.stroke); });
  return {
    update(a) { cur = a; redraw(); },
    destroy() { ro.disconnect(); if (typeof off === 'function') off(); },
  };
}

// four in a row
function fourPanel(body, act, c) {
  const board = h('div.four');
  const status = h('div.four-status');
  body.append(status, board);
  let cur = act, lastDrawn = -1;
  const draw = () => {
    const s = cur.state;
    const me = s.players.indexOf(S.me.id) + 1;
    clear(status);
    const nameOf = (i) => s.players[i] ? displayName(s.players[i], c.sid) : 'Open seat';
    status.append(h('span.pl.p1' + (s.turn === 1 && !s.winner ? '.turn' : ''), null, h('i'), nameOf(0)), h('span.dim', null, 'vs'), h('span.pl.p2' + (s.turn === 2 && !s.winner ? '.turn' : ''), null, h('i'), nameOf(1)));
    let msg = '';
    if (!s.players[1]) msg = me ? 'Waiting for a second player' : '';
    else if (s.winner === -1) msg = 'Draw';
    else if (s.winner) msg = `${nameOf(s.winner - 1)} wins`;
    else msg = me === s.turn ? 'Your move' : `${nameOf(s.turn - 1)}'s move`;
    status.append(h('span.spacer'), msg ? h('b', null, msg) : null);
    if (!s.players[1] && !me) status.append(h('button.btn.small.primary', { onclick: () => actSet({ join: true }) }, 'Play'));
    if (s.winner && me) status.append(h('button.btn.small', { onclick: () => actSet({ reset: true }) }, 'Rematch'));
    clear(board);
    const myTurn = me && me === s.turn && !s.winner && s.players[1];
    board.classList.toggle('mine', !!myTurn);
    for (let col = 0; col < 7; col++) {
      const colEl = h('button.col', { disabled: !myTurn, onclick: () => actSet({ col }) });
      for (let row = 0; row < 6; row++) {
        const i = row * 7 + col, v = s.board[i];
        const cell = h('span.cell');
        if (v) {
          const disc = h('i.disc.p' + v + (s.line && s.line.includes(i) ? '.win' : ''));
          if (i === s.last && s.moves !== lastDrawn) { disc.classList.add('drop'); disc.style.setProperty('--r', row + 1); }
          cell.append(disc);
        }
        colEl.append(cell);
      }
      board.append(colEl);
    }
    lastDrawn = s.moves;
  };
  draw();
  return { update(a) { cur = a; draw(); }, destroy() {} };
}
