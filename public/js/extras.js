// Things from other apps: stories, check-ins, live location, chat themes,
// message effects, canvases, AI catch-up, quick replies, away replies, labels.
import { h, clear, icon, toast, debounce } from './util.js';
import { api, upload, fileUrl } from './api.js';
import { S, on, emit, user, displayName, pref, can } from './state.js';
import { modal, formModal, popover, menu, avatar, pickFile, closePop } from './ui.js';
import { render } from './markdown.js';
import * as X from './e2e.js';

// ======================================================================
// stories
// ======================================================================
export const ST = { byUser: new Map(), loaded: false };
const BGS = { dusk: ['#f97362', '#7b4bd6'], ocean: ['#1fa2ff', '#12d8fa'], forest: ['#1d976c', '#93f9b9'], ember: ['#f12711', '#f5af19'], grape: ['#8e2de2', '#4a00e0'], mono: ['#2b2b2f', '#4a4a52'] };
const bgCss = (k) => { const g = BGS[k] || BGS.dusk; return `linear-gradient(150deg, ${g[0]}, ${g[1]})`; };
function putStory(s) {
  const list = ST.byUser.get(s.uid) || [];
  const i = list.findIndex(x => x.id === s.id);
  if (i >= 0) list[i] = { ...list[i], ...s }; else list.push(s);
  list.sort((a, b) => a.at - b.at);
  ST.byUser.set(s.uid, list);
}
export async function loadStories() {
  try {
    const r = await api('GET', '/stories');
    ST.byUser.clear();
    for (const [k, v] of Object.entries(r.users || {})) if (!S.users[k]) S.users[k] = v;
    for (const s of r.stories) putStory(s);
    ST.loaded = true;
    emit('stories');
  } catch {}
}
export function onStoryEvent(m) {
  if (m.t === 'story') { putStory(m.story); emit('stories'); }
  else if (m.t === 'story.gone') { const l = (ST.byUser.get(m.uid) || []).filter(s => s.id !== m.id); if (l.length) ST.byUser.set(m.uid, l); else ST.byUser.delete(m.uid); emit('stories'); }
  else if (m.t === 'story.view') { for (const l of ST.byUser.values()) for (const s of l) if (s.id === m.id) { s.views = [{ uid: m.uid, at: Date.now(), react: m.react }, ...(s.views || []).filter(v => v.uid !== m.uid)]; } emit('stories'); }
}
const live = (s) => s.expires > Date.now();
const unseen = (uid) => (ST.byUser.get(uid) || []).some(s => live(s) && !s.seen && uid !== S.me.id);

let stripEl = null;
export function storyStrip() {
  if (stripEl) return stripEl;
  const strip = stripEl = h('div.story-strip');
  const draw = () => {
    clear(strip);
    const mine = (ST.byUser.get(S.me.id) || []).filter(live);
    strip.append(h('button.story-bubble.me' + (mine.length ? '.has' : ''), { title: mine.length ? 'Your story' : 'Add to your story', onclick: () => mine.length ? viewer(S.me.id) : composer() },
      h('span.sb-ring', null, avatar(S.me.id, 40)), mine.length ? null : h('span.add', null, icon('plus', 'sm')), h('span.nm', null, 'You')));
    const others = [...ST.byUser.keys()].filter(u => u !== S.me.id && (ST.byUser.get(u) || []).some(live));
    const lastAt = (u) => Math.max(...(ST.byUser.get(u) || []).map(s => s.at));
    others.sort((a, b) => (unseen(b) - unseen(a)) || (lastAt(b) - lastAt(a)));
    for (const u of others) strip.append(h('button.story-bubble' + (unseen(u) ? '.new' : ''), { title: displayName(u), onclick: () => viewer(u) },
      h('span.sb-ring', null, avatar(u, 40)), h('span.nm', null, displayName(u))));
    strip.style.display = ST.loaded ? '' : 'none';
  };
  draw();
  on('stories', draw);
  on('users', draw);
  return strip;
}
export function newStory() { composer(); }

function composer() {
  let mode = 'text', bg = 'dusk', file = null, fileUrl_ = null;
  modal((close) => {
    const body = h('div.modal-body');
    const foot = h('div.modal-foot');
    const ta = h('textarea.story-text', { maxLength: 300, placeholder: 'Say something' });
    const draw = () => {
      clear(body);
      const tabs = h('div.seg', { style: { '--n': 2, '--i': mode === 'text' ? 0 : 1, marginBottom: '14px' } },
        h('button' + (mode === 'text' ? '.on' : ''), { onclick: () => { mode = 'text'; draw(); } }, 'Text'),
        h('button' + (mode === 'photo' ? '.on' : ''), { onclick: async () => { const [f] = await pickFile('image/*,video/*'); if (!f) return; file = f; fileUrl_ = URL.createObjectURL(f); mode = 'photo'; draw(); } }, 'Photo'));
      body.append(h('h2', null, 'New story'), tabs);
      if (mode === 'text') {
        const card = h('div.story-card', { style: { background: bgCss(bg) } }, ta);
        const sw = h('div.story-swatches', null, Object.keys(BGS).map(k => h('button' + (k === bg ? '.on' : ''), { style: { background: bgCss(k) }, title: k, onclick: () => { bg = k; card.style.background = bgCss(k); sw.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.title === k)); } })));
        body.append(card, sw);
        setTimeout(() => ta.focus(), 30);
      } else {
        body.append(h('div.story-card.photo', null, file && file.type.startsWith('video/') ? h('video', { src: fileUrl_, autoplay: true, muted: true, loop: true, playsInline: true }) : h('img', { src: fileUrl_ })));
      }
      body.append(h('p.dim.story-note', null, 'Friends can see it for 24 hours.'));
    };
    const post = h('button.btn.primary', { onclick: async () => {
      post.disabled = true;
      try {
        if (mode === 'text') {
          if (!ta.value.trim()) throw new Error('Write something first');
          await api('POST', '/stories', { body: ta.value.trim(), bg });
        } else {
          if (!file) throw new Error('Pick a photo');
          const up = await upload(file, null, undefined, (await X.recipientsFor('story')) ? 'story' : undefined);
          await api('POST', '/stories', { file: up.id });
        }
        toast('Posted');
        close();
      } catch (x) { toast(x.message, true); post.disabled = false; }
    } }, 'Share');
    foot.append(h('button.btn.link', { onclick: close }, 'Cancel'), post);
    draw();
    return h('div.modal-col', null, body, foot);
  });
}

function viewer(uid) {
  const order = [uid, ...[...ST.byUser.keys()].filter(u => u !== uid && u !== S.me.id && (ST.byUser.get(u) || []).some(live))];
  let ui = 0, si = 0, timer = null, t0 = 0, dur = 5000, paused = false, pausedAt = 0;
  const bars = h('div.sv-bars');
  const stage = h('div.sv-stage');
  const head = h('div.sv-head');
  const foot = h('div.sv-foot');
  const box = h('div.sv', null, bars, head, stage, foot,
    h('button.sv-nav.prev', { title: 'Previous', onclick: (e) => { e.stopPropagation(); go(-1); } }),
    h('button.sv-nav.next', { title: 'Next', onclick: (e) => { e.stopPropagation(); go(1); } }));
  const shut = () => { cancelAnimationFrame(timer); wrap.classList.add('out'); setTimeout(() => wrap.remove(), 180); document.removeEventListener('keydown', key, true); };
  const wrap = h('div.sv-wrap', { onclick: (e) => { if (e.target === wrap) shut(); } }, box);
  const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); shut(); } else if (e.key === 'ArrowRight') go(1); else if (e.key === 'ArrowLeft') go(-1); };
  document.addEventListener('keydown', key, true);
  box.addEventListener('pointerdown', (e) => { if (e.target.closest('button, input')) return; paused = true; pausedAt = performance.now(); });
  box.addEventListener('pointerup', () => { if (paused) { t0 += performance.now() - pausedAt; paused = false; } });
  const list = () => (ST.byUser.get(order[ui]) || []).filter(live);
  function go(d) {
    si += d;
    if (si >= list().length) { ui++; si = 0; }
    else if (si < 0) { ui--; si = 0; if (ui >= 0) si = 0; }
    if (ui < 0) { ui = 0; si = 0; }
    if (ui >= order.length) { shut(); return; }
    show();
  }
  function show() {
    const l = list();
    const s = l[si];
    if (!s) { go(1); return; }
    clear(bars); clear(stage); clear(head); clear(foot);
    l.forEach((x, i) => bars.append(h('div.sv-bar', null, h('i', { style: { width: i < si ? '100%' : '0%' } }))));
    const ago = Math.max(1, Math.round((Date.now() - s.at) / 60000));
    head.append(...[avatar(s.uid, 32), h('b', null, s.uid === S.me.id ? 'Your story' : displayName(s.uid)), h('span', null, ago < 60 ? `${ago}m` : `${Math.round(ago / 60)}h`),
      s.e2e ? h('span.sv-lock', { title: 'End-to-end encrypted' }, icon('lock', 'sm')) : null,
      h('span.grow'),
      s.uid === S.me.id ? h('button.sv-x', { title: 'Delete', onclick: async (e) => { e.stopPropagation(); await api('DELETE', `/stories/${s.id}`).catch(x => toast(x.message, true)); shut(); } }, icon('trash', 'sm')) : null,
      h('button.sv-x', { title: 'Close', onclick: (e) => { e.stopPropagation(); shut(); } }, icon('x'))].filter(Boolean));
    dur = 5000;
    if (s.e2eErr) stage.append(h('div.sv-text', { style: { background: bgCss('mono') } }, h('span', null, s.e2eErr)));
    else if (s.kind === 'text') stage.append(h('div.sv-text', { style: { background: bgCss(s.bg) } }, h('span', null, s.body)));
    else {
      const url = fileUrl(s.file);
      const isVid = (s.mime || '').startsWith('video/');
      if (isVid) { const v = h('video', { src: url, autoplay: true, playsInline: true }); v.onloadedmetadata = () => { dur = Math.min(30000, (v.duration || 5) * 1000); }; stage.append(v); }
      else stage.append(h('img', { src: url, alt: '' }));
      if (s.body) stage.append(h('div.sv-cap', null, s.body));
    }
    if (s.uid === S.me.id) {
      const views = s.views || [];
      foot.append(h('button.sv-views', { onclick: (e) => { e.stopPropagation(); popover(e.currentTarget, h('div.sv-viewlist', null, views.length ? views.map(v => h('div.sv-viewer', null, avatar(v.uid, 24), h('span', null, displayName(v.uid)), v.react ? h('span.r', null, v.react) : null)) : h('p.dim', null, 'No views yet')), { place: 'top-start' }); } },
        icon('eye', 'sm'), `${views.length} view${views.length === 1 ? '' : 's'}`));
    } else {
      if (!s.seen) { s.seen = true; api('POST', `/stories/${s.id}`, {}).catch(() => {}); emit('stories'); }
      const reacts = ['❤️', '😂', '😮', '🔥', '👏'];
      foot.append(h('div.sv-reacts', null, reacts.map(r => h('button', { onclick: (e) => { e.stopPropagation(); api('POST', `/stories/${s.id}`, { react: r }).catch(() => {}); e.currentTarget.classList.add('pop'); toast('Sent ' + r); } }, r))));
    }
    t0 = performance.now();
    cancelAnimationFrame(timer);
    const fill = bars.children[si] && bars.children[si].firstChild;
    const tick = () => {
      if (!paused) {
        const p = Math.min(1, (performance.now() - t0) / dur);
        if (fill) fill.style.width = (p * 100) + '%';
        if (p >= 1) { go(1); return; }
      }
      timer = requestAnimationFrame(tick);
    };
    timer = requestAnimationFrame(tick);
  }
  document.body.append(wrap);
  show();
}

// ======================================================================
// check-in
// ======================================================================
export function checkinModal(chId) {
  const sel = h('select.input');
  for (const [v, l] of [[15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [120, '2 hours'], [240, '4 hours'], [480, '8 hours']]) sel.append(h('option', { value: v, selected: v === 30 }, l));
  const note = h('input.input', { maxLength: 120, placeholder: 'Walking home from practice' });
  formModal({
    title: 'Check in',
    lead: 'If you don\'t tap "I\'m safe" in time, they get told you didn\'t check in.',
    fields: [h('label.field', null, h('span', null, 'Time'), sel), h('label.field', null, h('span', null, 'Note'), note)],
    cta: 'Start',
    submit: async (f, close) => { await api('POST', `/channels/${chId}/checkins`, { mins: +sel.value, note: note.value.trim() || undefined }); close(); },
  });
}
export function checkinEl(m, who) {
  let d = {};
  try { d = JSON.parse(m.body); } catch {}
  const mine = m.author === S.me.id;
  const due = new Date(d.due).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const state = d.state || 'active';
  const card = h('div.checkin.' + state, null,
    h('div.ci-ic', null, icon(state === 'missed' ? 'alert' : state === 'done' ? 'check' : 'shield')),
    h('div.ci-body', null,
      h('b', null, state === 'active' ? [who(m.author), ` is checking in by ${due}`] : state === 'done' ? [who(m.author), ' checked in safely'] : state === 'missed' ? [who(m.author), ' didn\'t check in by ' + due] : [who(m.author), ' cancelled the check-in']),
      d.note ? h('span', null, d.note) : null),
    mine && state === 'active' ? h('div.ci-acts', null,
      h('button.btn.small.primary', { onclick: () => api('POST', `/checkins/${d.id}`, { state: 'done' }).catch(x => toast(x.message, true)) }, 'I\'m safe'),
      h('button.btn.small', { onclick: () => api('POST', `/checkins/${d.id}`, { state: 'cancel' }).catch(x => toast(x.message, true)) }, 'Cancel')) : null);
  return h('div.msg.sys-msg.ci-msg', { dataset: { id: m.id } }, h('div.gutter'), card);
}

// ======================================================================
// location
// ======================================================================
const watchers = new Map(); // message id -> watch id
export function locationModal(chId, send) {
  if (!navigator.geolocation) { toast('This browser can\'t share location', true); return; }
  modal((close) => {
    const pick = async (mins) => {
      close();
      let pos;
      try { pos = await new Promise((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, { enableHighAccuracy: true, timeout: 10000 })); }
      catch { toast('Location is blocked', true); return; }
      const loc = { lat: pos.coords.latitude, lng: pos.coords.longitude, acc: pos.coords.accuracy };
      if (mins) loc.until = Date.now() + mins * 60000;
      const m = await send({ loc });
      if (m && mins) startWatch(m, chId);
    };
    return h('div.modal-col', null,
      h('div.modal-body', null, h('h2', null, 'Share location'),
        h('div.choice-list', null,
          h('button.choice', { onclick: () => pick(0) }, icon('mapPin'), h('div', null, h('b', null, 'Send where I am'), h('small', null, 'One pin, right now'))),
          h('button.choice', { onclick: () => pick(15) }, icon('mapLive'), h('div', null, h('b', null, 'Share live for 15 minutes'))),
          h('button.choice', { onclick: () => pick(60) }, icon('mapLive'), h('div', null, h('b', null, 'Share live for 1 hour'))),
          h('button.choice', { onclick: () => pick(480) }, icon('mapLive'), h('div', null, h('b', null, 'Share live for 8 hours'))))),
      h('div.modal-foot', null, h('button.btn.link', { onclick: close }, 'Cancel')));
  });
}
function startWatch(m, chId) {
  if (watchers.has(m.id)) return;
  let last = 0;
  const id = navigator.geolocation.watchPosition((p) => {
    const until = m.loc && m.loc.until;
    if (until && Date.now() > until) { stopWatch(m.id); return; }
    if (Date.now() - last < 10000) return;
    last = Date.now();
    const loc = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, until };
    (m.e2e ? api('PATCH', `/messages/${m.id}`, { loc, _ch: chId }) : api('PATCH', `/messages/${m.id}/loc`, { loc })).catch(() => {});
  }, () => {}, { enableHighAccuracy: true, maximumAge: 5000 });
  watchers.set(m.id, id);
}
function stopWatch(mid) { const id = watchers.get(mid); if (id != null) navigator.geolocation.clearWatch(id); watchers.delete(mid); }
async function stopSharing(m) {
  stopWatch(m.id);
  const loc = { ...m.loc, until: Date.now(), stopped: true };
  try { await (m.e2e ? api('PATCH', `/messages/${m.id}`, { loc, _ch: m.ch }) : api('PATCH', `/messages/${m.id}/loc`, { stop: true })); }
  catch (x) { toast(x.message, true); }
}
const tileXY = (lat, lng, z) => {
  const n = 2 ** z, r = lat * Math.PI / 180;
  return [(lng + 180) / 360 * n, (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n];
};
export function locEl(m) {
  const l = m.loc;
  const W = 320, H = 170, z = 15;
  const [fx, fy] = tileXY(l.lat, l.lng, z);
  const cx = fx * 256, cy = fy * 256;
  const map = h('div.loc-map', { style: { width: W + 'px', height: H + 'px' } });
  for (let tx = Math.floor((cx - W / 2) / 256); tx <= Math.floor((cx + W / 2) / 256); tx++)
    for (let ty = Math.floor((cy - H / 2) / 256); ty <= Math.floor((cy + H / 2) / 256); ty++)
      map.append(h('img', { src: `https://tile.openstreetmap.org/${z}/${tx}/${ty}.png`, alt: '', draggable: false, style: { left: (tx * 256 - (cx - W / 2)) + 'px', top: (ty * 256 - (cy - H / 2)) + 'px' } }));
  const isLive = l.until && !l.stopped && l.until > Date.now();
  map.append(h('span.loc-dot' + (isLive ? '.live' : '')));
  const mine = m.author === S.me.id;
  if (mine && isLive && !watchers.has(m.id) && m.id) startWatch(m, m.ch);
  const until = l.until ? new Date(l.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  return h('div.loc-card', null, map,
    h('div.loc-foot', null,
      h('div.grow', null, h('b', null, l.until ? (isLive ? 'Live location' : 'Live location ended') : 'Location'),
        h('span', null, l.until ? (isLive ? `Until ${until}` : `Last seen ${new Date(m.edited || l.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`) : `Within ${l.acc ? Math.round(l.acc) + ' m' : 'a few metres'}`)),
      mine && isLive ? h('button.btn.small.danger', { onclick: () => stopSharing(m) }, 'Stop') : null,
      h('a.btn.small', { href: `https://www.openstreetmap.org/?mlat=${l.lat}&mlon=${l.lng}#map=17/${l.lat}/${l.lng}`, target: '_blank', rel: 'noopener' }, 'Open map')),
    h('small.loc-credit', null, '© OpenStreetMap'));
}

// ======================================================================
// themes
// ======================================================================
export const THEMES = [['default', 'Default'], ['dusk', 'Dusk'], ['ocean', 'Ocean'], ['forest', 'Forest'], ['ember', 'Ember'], ['grape', 'Grape'], ['sakura', 'Sakura'], ['mono', 'Mono']];
const themeOf = (c) => (c.kind === 'dm' ? (S.dms.get(c.id) || {}).theme : c.theme) || 'default';
export function applyTheme(el, c) {
  const t = themeOf(c);
  if (t === 'default') delete el.dataset.chatTheme; else el.dataset.chatTheme = t;
}
// ======================================================================
// effects
// ======================================================================
export const EFFECTS = [['confetti', 'Confetti', '🎉'], ['balloons', 'Balloons', '🎈'], ['fireworks', 'Fireworks', '🎆'], ['hearts', 'Hearts', '💖'], ['lasers', 'Lasers', '✨'], ['slam', 'Slam', '💥']];
export function playEffect(fx, msgEl) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.classList.contains('reduce-motion')) return;
  if (fx === 'slam') { if (msgEl) { msgEl.classList.remove('fx-slam'); void msgEl.offsetWidth; msgEl.classList.add('fx-slam'); } return; }
  if (fx === 'lasers') {
    const l = h('div.fx-lasers', null, ...Array.from({ length: 6 }, (_, i) => h('i', { style: { '--i': i } })));
    document.body.append(l); setTimeout(() => l.remove(), 2600); return;
  }
  const cv = h('canvas.fx-canvas');
  const dpr = Math.min(2, devicePixelRatio || 1);
  cv.width = innerWidth * dpr; cv.height = innerHeight * dpr;
  document.body.append(cv);
  const ctx = cv.getContext('2d');
  ctx.scale(dpr, dpr);
  const W = innerWidth, H = innerHeight;
  const colors = ['#ff5a5f', '#ffb400', '#00d1b2', '#3b82f6', '#a855f7', '#f472b6', '#facc15'];
  const parts = [];
  const rnd = (a, b) => a + Math.random() * (b - a);
  if (fx === 'confetti') for (let i = 0; i < 160; i++) parts.push({ x: rnd(0, W), y: rnd(-H * 0.6, -10), vx: rnd(-1.5, 1.5), vy: rnd(2, 5), r: rnd(0, 6.28), vr: rnd(-0.2, 0.2), w: rnd(6, 11), h: rnd(3, 6), c: colors[i % colors.length] });
  if (fx === 'balloons') for (let i = 0; i < 22; i++) parts.push({ x: rnd(0, W), y: H + rnd(20, 400), vx: rnd(-0.4, 0.4), vy: -rnd(2.2, 3.6), s: rnd(22, 36), c: colors[i % colors.length], ph: rnd(0, 6) });
  if (fx === 'hearts') for (let i = 0; i < 40; i++) parts.push({ x: rnd(0, W), y: H + rnd(10, 300), vx: rnd(-0.6, 0.6), vy: -rnd(2, 4.5), s: rnd(12, 26), c: ['#ff4d6d', '#ff8fa3', '#f72585'][i % 3], ph: rnd(0, 6) });
  if (fx === 'fireworks') for (let k = 0; k < 5; k++) { const cx = rnd(W * 0.15, W * 0.85), cy = rnd(H * 0.15, H * 0.5), c = colors[k % colors.length], delay = k * 22; for (let i = 0; i < 60; i++) { const a = (i / 60) * 6.28, sp = rnd(1.5, 5); parts.push({ x: cx, y: cy, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, c, life: 70 + rnd(0, 20), delay }); } }
  let f = 0;
  const step = () => {
    f++;
    ctx.clearRect(0, 0, W, H);
    for (const p of parts) {
      if (fx === 'confetti') { p.x += p.vx; p.y += p.vy; p.r += p.vr; p.vx *= 0.995; ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); ctx.restore(); }
      else if (fx === 'balloons') { p.y += p.vy; p.x += Math.sin((f + p.ph * 30) / 30) * 0.6; ctx.fillStyle = p.c; ctx.beginPath(); ctx.ellipse(p.x, p.y, p.s * 0.8, p.s, 0, 0, 6.28); ctx.fill(); ctx.strokeStyle = 'rgba(255,255,255,.5)'; ctx.beginPath(); ctx.moveTo(p.x, p.y + p.s); ctx.quadraticCurveTo(p.x + 6, p.y + p.s + 20, p.x, p.y + p.s + 40); ctx.stroke(); }
      else if (fx === 'hearts') { p.y += p.vy; p.x += Math.sin((f + p.ph * 30) / 20) * 0.8; ctx.fillStyle = p.c; ctx.font = `${p.s}px system-ui`; ctx.fillText('♥', p.x, p.y); }
      else if (fx === 'fireworks') { if (f < p.delay) continue; p.x += p.vx; p.y += p.vy; p.vy += 0.05; p.vx *= 0.98; p.life--; if (p.life <= 0) continue; ctx.globalAlpha = Math.max(0, p.life / 80); ctx.fillStyle = p.c; ctx.beginPath(); ctx.arc(p.x, p.y, 2.2, 0, 6.28); ctx.fill(); ctx.globalAlpha = 1; }
    }
    if (f < 210) requestAnimationFrame(step);
    else { cv.classList.add('out'); setTimeout(() => cv.remove(), 300); }
  };
  requestAnimationFrame(step);
}
export function effectMenu(anchor, set) {
  menu(anchor, EFFECTS.map(([k, l, e]) => ({ label: `${e}  ${l}`, run: () => set(k) })), { place: 'top-start' });
}

// ======================================================================
// canvas
// ======================================================================
export function canvasPanel(c) {
  let doc = { body: '', rev: 0 }, editing = false, saving = false, dirty = false;
  modal((close) => {
    const view = h('div.canvas-view.md');
    const ta = h('textarea.canvas-edit', { placeholder: '# Plans\n- [ ] bring snacks\n- [x] book the court' });
    const status = h('span.canvas-status');
    const toggleBtn = h('button.btn.small', { onclick: () => { editing = !editing; draw(); if (editing) ta.focus(); } });
    const draw = () => {
      toggleBtn.textContent = editing ? 'Done' : 'Edit';
      ta.style.display = editing ? '' : 'none';
      view.style.display = editing ? 'none' : '';
      if (!editing) {
        clear(view);
        if (!doc.body.trim()) view.append(h('p.dim', null, 'Empty. Write notes, plans or a checklist everyone here can edit.'));
        else {
          const lines = doc.body.split('\n');
          let buf = [];
          const flush = () => { if (buf.length) { const d = h('div'); d.innerHTML = render(buf.join('\n')); view.append(d); buf = []; } };
          lines.forEach((ln, i) => {
            const mm = /^(\s*)[-*] \[( |x|X)\] (.*)$/.exec(ln);
            if (!mm) { buf.push(ln); return; }
            flush();
            const done = mm[2] !== ' ';
            view.append(h('label.canvas-check' + (done ? '.done' : ''), null, h('input', { type: 'checkbox', checked: done, onchange: (e) => {
              lines[i] = `${mm[1]}- [${e.target.checked ? 'x' : ' '}] ${mm[3]}`;
              doc.body = lines.join('\n'); ta.value = doc.body; save(); draw();
            } }), h('span', null, mm[3])));
          });
          flush();
        }
      }
      status.textContent = saving ? 'Saving…' : doc.by ? `Edited by ${displayName(doc.by)}` : '';
    };
    const save = debounce(async () => {
      saving = true; dirty = false; draw();
      try { const r = await api('PUT', `/channels/${c.id}/canvas`, { body: doc.body, rev: doc.rev }); doc = { ...r, body: r.body }; }
      catch (x) { if (x.status === 409) { toast('Someone else just edited it. Showing theirs.'); await load(); } else toast(x.message, true); }
      saving = false; draw();
    }, 700);
    ta.addEventListener('input', () => { doc.body = ta.value; dirty = true; save(); });
    const load = async () => { try { doc = await api('GET', `/channels/${c.id}/canvas`); ta.value = doc.body || ''; } catch (x) { toast(x.message, true); } draw(); };
    canvasOff = on('raw:canvas', (ev) => { const cv = ev.canvas; if (cv.ch === c.id && cv.rev > doc.rev && !dirty) { doc = cv; ta.value = cv.body || ''; draw(); } });
    load();
    return h('div.modal-col.canvas-modal', null,
      h('div.modal-body', null, h('div.canvas-top', null, h('h2', null, 'Canvas'), X.isEncrypted(c.id) ? h('span.priv-tag.ok', null, icon('lock', 'sm'), 'Encrypted') : null, h('span.grow'), status, toggleBtn), view, ta),
      h('div.modal-foot', null, h('button.btn.link', { onclick: close }, 'Close')));
  }, { wide: true, onClose: () => { if (canvasOff) canvasOff(); canvasOff = null; } });
}
let canvasOff = null;

// ======================================================================
// quick replies, away message, labels (synced settings)
// ======================================================================
const jsonPref = (k, d) => { const v = pref(k); if (v && typeof v === 'object') return v; try { return JSON.parse(v || '') || d; } catch { return d; } };
const savePref = (k, v) => api('PUT', '/prefs', { k, v: v == null ? null : JSON.stringify(v) });
export const quickReplies = () => jsonPref('quick', []);
export function quickItems(q) {
  return quickReplies().filter(r => r.k.startsWith(q)).map(r => ({ glyph: icon('bolt', 'sm'), label: '/' + r.k, dim: r.t.length > 60 ? r.t.slice(0, 60) + '…' : r.t, insert: r.t, quick: true }));
}
export const labels = () => jsonPref('labels', { defs: [], map: {} });
const LABEL_COLORS = ['#ef4444', '#f59e0b', '#22c55e', '#06b6d4', '#3b82f6', '#a855f7', '#ec4899', '#71717a'];
export function labelDots(dmId) {
  const L = labels();
  const ids = L.map[dmId] || [];
  const defs = ids.map(id => L.defs.find(d => d.id === id)).filter(Boolean);
  return defs.length ? h('span.label-dots', null, defs.map(d => h('i', { style: { background: d.color }, title: d.name }))) : null;
}
export function labelMenuItems(d) {
  const L = labels();
  const items = L.defs.map(def => ({ label: ((L.map[d.id] || []).includes(def.id) ? '✓ ' : '') + def.name, run: async () => {
    const cur = new Set(L.map[d.id] || []);
    if (cur.has(def.id)) cur.delete(def.id); else cur.add(def.id);
    L.map[d.id] = [...cur]; if (!L.map[d.id].length) delete L.map[d.id];
    await savePref('labels', L);
  } }));
  items.push({ label: 'New label…', icon: 'plus', run: () => newLabel((def) => { L.map[d.id] = [...(L.map[d.id] || []), def.id]; return L; }) });
  return items;
}
function newLabel(attach) {
  const name = h('input.input', { maxLength: 24, placeholder: 'Work' });
  let color = LABEL_COLORS[0];
  const sw = h('div.label-colors', null, LABEL_COLORS.map(c => h('button' + (c === color ? '.on' : ''), { type: 'button', style: { background: c }, onclick: (e) => { color = c; sw.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === e.currentTarget)); } })));
  formModal({
    title: 'New label', fields: [h('label.field', null, h('span', null, 'Name'), name), sw], cta: 'Create',
    submit: async (f, close) => {
      if (!name.value.trim()) throw new Error('Give it a name');
      let L = labels();
      if (L.defs.length >= 12) throw new Error('Up to 12 labels');
      const def = { id: Math.random().toString(36).slice(2, 8), name: name.value.trim(), color };
      L.defs.push(def);
      if (attach) L = attach(def);
      await savePref('labels', L);
      close();
    },
  });
}
let labelFilter = null;
export const activeLabel = () => labelFilter;
export function labelFilterBar() {
  const L = labels();
  if (!L.defs.length) return null;
  return h('div.label-filter', null,
    h('button' + (!labelFilter ? '.on' : ''), { onclick: () => { labelFilter = null; emit('prefs'); } }, 'All'),
    L.defs.map(d => h('button' + (labelFilter === d.id ? '.on' : ''), { onclick: () => { labelFilter = labelFilter === d.id ? null : d.id; emit('prefs'); } }, h('i', { style: { background: d.color } }), d.name)));
}
export const dmPassesFilter = (dmId) => !labelFilter || (labels().map[dmId] || []).includes(labelFilter);

export function chatsSettings() {
  const wrap = h('div', null, h('h2', null, 'Chats'));
  const draw = () => {
    while (wrap.children.length > 1) wrap.lastChild.remove();
    // quick replies
    const qr = quickReplies();
    const list = h('div.qr-list', null, qr.length ? qr.map((r, i) => h('div.qr-row', null, h('code', null, '/' + r.k), h('span.grow', null, r.t),
      h('button.icon-btn', { title: 'Delete', onclick: async () => { qr.splice(i, 1); await savePref('quick', qr.length ? qr : null); draw(); } }, icon('trash', 'sm')))) : h('p.dim', null, 'Type / then the shortcut to drop in a saved reply.'));
    const k = h('input.input', { placeholder: 'omw', maxLength: 20 });
    const t = h('input.input.grow', { placeholder: 'On my way, 10 minutes', maxLength: 1000 });
    k.addEventListener('input', () => { k.value = k.value.toLowerCase().replace(/[^a-z0-9]/g, ''); });
    wrap.append(h('h3', null, 'Quick replies'), list,
      h('div.qr-add', null, k, t, h('button.btn.small', { onclick: async () => {
        if (!k.value || !t.value.trim()) { toast('Add a shortcut and the text', true); return; }
        if (qr.length >= 30) { toast('Up to 30 quick replies', true); return; }
        await savePref('quick', [...qr.filter(x => x.k !== k.value), { k: k.value, t: t.value.trim() }]); draw();
      } }, 'Add')));
    // away
    const away = jsonPref('away', { on: false, text: '', when: 'always' });
    const txt = h('textarea.input', { rows: 2, maxLength: 500, placeholder: 'Away for the weekend. I\'ll reply Monday.' });
    txt.value = away.text || '';
    const when = h('select.input.sel');
    for (const [v, l] of [['always', 'Always'], ['dnd', 'When on Do Not Disturb'], ['offline', 'When offline']]) when.append(h('option', { value: v, selected: v === away.when }, l));
    const saveAway = debounce(() => savePref('away', { on: sw.classList.contains('on'), text: txt.value.trim(), when: when.value }), 500);
    const sw = h('button.switch' + (away.on ? '.on' : ''), { role: 'switch', onclick: () => { sw.classList.toggle('on'); if (sw.classList.contains('on') && !txt.value.trim()) txt.focus(); saveAway(); } });
    txt.addEventListener('input', saveAway); when.addEventListener('change', saveAway);
    wrap.append(h('h3', null, 'Away message'),
      h('div.row-set', null, h('span', null, 'Reply automatically to DMs', h('small.dim', null, 'Once every 6 hours per person. Sent as a normal message.')), sw),
      h('label.field', null, h('span', null, 'Message'), txt), h('div.row-set', null, h('span', null, 'When'), when));
    // labels
    const L = labels();
    wrap.append(h('h3', null, 'Labels'),
      h('div.label-manage', null, L.defs.map((d, i) => h('span.label-chip', null, h('i', { style: { background: d.color } }), d.name,
        h('button', { title: 'Delete', onclick: async () => { L.defs.splice(i, 1); for (const k2 of Object.keys(L.map)) { L.map[k2] = L.map[k2].filter(x => x !== d.id); if (!L.map[k2].length) delete L.map[k2]; } await savePref('labels', L); draw(); } }, icon('x', 'sm')))),
        h('button.btn.small', { onclick: () => newLabel() }, icon('plus', 'sm'), 'New label')));
    // install
    wrap.append(h('h3', null, 'App'), installRow());
  };
  draw();
  const off = on('prefs', draw);
  wrap._off = off;
  return wrap;
}

// ======================================================================
// install as an app
// ======================================================================
let installEvt = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; });
function installRow() {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const ios = /iPhone|iPad/.test(navigator.userAgent);
  return h('div.row-set', null,
    h('span', null, 'Install Suspense', h('small.dim', null, standalone ? 'You\'re using the installed app.' : ios ? 'In Safari, tap Share, then Add to Home Screen.' : 'Its own window, dock icon and notifications.')),
    standalone || ios ? null : h('button.btn.small', { onclick: async () => {
      if (!installEvt) { toast('Use your browser\'s menu: Install Suspense'); return; }
      installEvt.prompt();
      await installEvt.userChoice.catch(() => {});
      installEvt = null;
    } }, 'Install'));
}

// one button in the chat header for the less common things
export function chatMenuButton(c) {
  const b = h('button.icon-btn', { title: 'More', onclick: () => menu(b, [
    { label: 'Canvas', icon: 'doc', run: () => canvasPanel(c) },
    (!c.sid || can(c.sid, 'manageChannels', c.id)) ? { label: 'Chat theme', icon: 'palette', run: () => themePicker(b, c) } : null,
    X.isEncrypted(c.id) ? null : { label: 'Catch up', icon: 'sparkle', run: () => recap(b, c) },
  ], { place: 'bottom-end' }) }, icon('dots'));
  return b;
}
function themePicker(anchor, c) {
  const cur = themeOf(c);
  popover(anchor, h('div.theme-pop', null, h('b', null, 'Chat theme'), h('div.theme-grid', null, THEMES.map(([k, l]) => h('button.theme-sw' + (k === cur ? '.on' : ''), { dataset: { t: k }, title: l, onclick: async () => {
    closePop();
    try { await api('PUT', `/channels/${c.id}/theme`, { theme: k }); } catch (x) { toast(x.message, true); }
  } }, h('i'), h('span', null, l))))), { place: 'bottom-end' });
}
async function recap(anchor, c) {
  const box = h('div.recap', null, h('div.recap-head', null, icon('sparkle', 'sm'), h('b', null, 'Catch up')), h('div.recap-body', null, h('div.spin')));
  popover(anchor, box, { place: 'bottom-end' });
  const body = box.querySelector('.recap-body');
  try {
    const r = await api('POST', `/channels/${c.id}/recap`, { after: S.reads[c.id] || '' });
    clear(body);
    const items = r.text.split('\n').map(s => s.replace(/^[-*•]\s*/, '').trim()).filter(Boolean);
    body.append(h('ul', null, items.map(t => h('li', null, t))), h('small.dim', null, `From the last ${r.count} messages`));
  } catch (x) { clear(body); body.append(h('p.dim', null, x.message)); }
}
