// Voice/video calls: full-mesh WebRTC. Each peer connection has four fixed
// transceivers (mic, camera, screen, screen audio) so toggles never renegotiate.
// The newcomer always makes the offer; signaling rides the main websocket.
import { S, emit, on, user, displayName } from './state.js';
import { toast } from './util.js';
import { signSdp, verifySdp } from './e2e.js';

export const call = {
  ch: null,
  mic: null,          // MediaStream (audio)
  cam: null,          // MediaStreamTrack
  screen: null,       // MediaStreamTrack
  muted: localStorage.getItem('suspense.muted') === '1',
  deaf: localStorage.getItem('suspense.deaf') === '1',
  peers: new Map(),   // cid -> Peer
  speaking: new Set(),// cids ('me' for self)
  camRaw: null,       // the camera before filters
  screenAudio: null,  // MediaStreamTrack
  pttDown: false,
  forced: { smute: false, sdeaf: false, suppress: false, ptt: false },
};
export const pttMode = () => call.forced.ptt || localStorage.getItem('suspense.inputMode') === 'ptt';
export const pttKey = () => localStorage.getItem('suspense.pttKey') || 'Backquote';
let sock = null;
let ice = null;
let actx = null;
const meters = new Map(); // key -> {an, buf, last}
const audioBox = document.createElement('div');
audioBox.style.display = 'none';
document.addEventListener('DOMContentLoaded', () => document.body.append(audioBox));
if (document.body) document.body.append(audioBox);

export function initVoice(socket) {
  sock = socket;
  on('raw:voice.peers', (m) => {
    if (m.ch !== call.ch) return;
    for (const p of m.peers) if (!call.peers.has(p.cid)) new Peer(p.cid, p.uid, true);
    emit('call');
  });
  on('raw:rtc', (m) => {
    if (!call.ch) return;
    let p = call.peers.get(m.from);
    if (!p) p = new Peer(m.from, m.uid, false);
    p.signal(m.data);
  });
  on('raw:voice.moved', (m) => {
    if (m.to) { toast(`${displayName(m.by)} moved you`); setTimeout(() => join(m.to), 50); }
    else toast(`${displayName(m.by)} disconnected you`);
  });
  on('raw:voice.forced', (m) => {
    if (m.smute === true) toast('A moderator muted you');
    if (m.sdeaf === true) toast('A moderator deafened you');
    if (m.suppress === false) toast('You\'re a speaker now');
    if (m.suppress === true) toast('You moved to the audience');
  });
  on('raw:sound', (m) => { if (m.ch === call.ch) { playSoundLocal(m.sound); emit('soundfx', m); } });
  on('voice', (m) => {
    if (!call.ch) return;
    if (m.cid === S.cid && !m.state) { if (m.ch === call.ch && !call.joining) teardown(); return; } // server dropped us (joined elsewhere)
    if (m.cid === S.cid && m.state) {
      const f = { smute: !!m.state.smute, sdeaf: !!m.state.sdeaf, suppress: !!m.state.suppress, ptt: !!m.state.ptt };
      const was = call.forced;
      call.forced = f;
      if (was.sdeaf && !f.sdeaf && call.deaf && localStorage.getItem('suspense.deaf') !== '1') call.deaf = false;
      if (f.sdeaf) call.deaf = true;
      if (f.suppress && !was.suppress) { if (call.cam) toggleCam(); if (call.screen) toggleScreen(); }
      applyMute();
    }
    if (m.ch === call.ch && m.cid !== S.cid) {
      if (!m.state && m.had) { const p = call.peers.get(m.cid); if (p) p.close(); chime('leave'); }
      else if (m.state && !m.had) chime('join');
    }
    emit('call');
  });
  on('ready', () => {
    // reconnected: our old socket's voice state is gone, rejoin cleanly
    if (call.ch) {
      const ch = call.ch;
      for (const p of [...call.peers.values()]) p.close();
      sock.send({ t: 'voice.join', ch, muted: call.muted || call.deaf, deaf: call.deaf, dev: devKind() });
      if (call.cam) sock.send({ t: 'voice.state', video: true });
      if (call.screen) sock.send({ t: 'voice.state', screen: true });
    }
  });
  setInterval(tickMeters, 90);
  // demo people in voice take turns "talking"
  setInterval(() => {
    let changed = false;
    for (const m of S.voice.values()) for (const p of m.values()) {
      if (!p.ghost) continue;
      const can = !p.muted && !p.deaf && !p.suppress && !p.smute && (!(S.users[p.uid] && S.users[p.uid].bot) || !!p.playing);
      const on = can && Math.random() < (call.speaking.has(p.cid) ? 0.7 : 0.35);
      if (on !== call.speaking.has(p.cid)) { on ? call.speaking.add(p.cid) : call.speaking.delete(p.cid); changed = true; }
    }
    if (changed) emit('speaking');
  }, 650);
}

function ctx() {
  if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
  if (actx.state === 'suspended') actx.resume();
  return actx;
}

function meter(key, stream) {
  try {
    const a = ctx();
    const src = a.createMediaStreamSource(stream);
    const an = a.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    meters.set(key, { an, src, buf: new Uint8Array(an.fftSize), last: 0 });
  } catch {}
}
function unmeter(key) {
  const m = meters.get(key);
  if (m) { try { m.src.disconnect(); } catch {} meters.delete(key); }
  if (call.speaking.delete(key)) emit('speaking');
}
let micLevel = 0;
export const getMicLevel = () => micLevel;
function tickMeters() {
  if (!meters.size) return;
  let changed = false;
  const now = performance.now();
  for (const [key, m] of meters) {
    m.an.getByteTimeDomainData(m.buf);
    let sum = 0;
    for (let i = 0; i < m.buf.length; i++) { const v = (m.buf[i] - 128) / 128; sum += v * v; }
    const rms = Math.sqrt(sum / m.buf.length);
    if (key === 'me') micLevel = rms;
    const muted = key === 'me' ? !micLive() : false;
    if (rms > 0.02 && !muted) m.last = now;
    const speaking = now - m.last < 300;
    if (speaking !== call.speaking.has(key)) {
      speaking ? call.speaking.add(key) : call.speaking.delete(key);
      changed = true;
    }
  }
  if (changed) emit('speaking');
}

// Soft synthesized UI sounds (no audio files).
export function chime(kind) {
  if (localStorage.getItem('suspense.sounds') === 'off') return;
  try {
    const a = ctx();
    const notes = { join: [523, 784], leave: [659, 440], mute: [440], unmute: [587], msg: [880, 1175] }[kind] || [600];
    notes.forEach((f, i) => {
      const o = a.createOscillator(), g = a.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      const t = a.currentTime + i * 0.09;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(kind === 'msg' ? 0.05 : 0.08, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      o.connect(g).connect(a.destination);
      o.start(t);
      o.stop(t + 0.25);
    });
  } catch {}
}

let ringT = null;
export function ringtone(on) {
  clearInterval(ringT);
  ringT = null;
  if (!on) return;
  const play = () => {
    try {
      const a = ctx();
      [[0, 784], [0.18, 659], [0.6, 784], [0.78, 659]].forEach(([dt, f]) => {
        const o = a.createOscillator(), g = a.createGain();
        o.type = 'triangle';
        o.frequency.value = f;
        const t = a.currentTime + dt;
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(0.09, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
        o.connect(g).connect(a.destination);
        o.start(t); o.stop(t + 0.32);
      });
    } catch {}
  };
  play();
  ringT = setInterval(play, 2400);
}

class Peer {
  constructor(cid, uid, initiator) {
    this.cid = cid;
    this.uid = uid;
    this.initiator = initiator;
    this.queue = [];
    this.tracks = { audio: null, cam: null, screen: null };
    this.state = 'new';
    call.peers.set(cid, this);
    const pc = this.pc = new RTCPeerConnection({ iceServers: ice || [] });
    pc.onicecandidate = (e) => { if (e.candidate) this.send({ ice: e.candidate.toJSON() }); };
    pc.ontrack = (e) => this.onTrack(e);
    pc.onconnectionstatechange = () => {
      this.state = pc.connectionState;
      if (pc.connectionState === 'failed' && this.initiator) this.restart();
      emit('call');
    };
    if (initiator) {
      pc.addTransceiver('audio', { direction: 'sendrecv' });
      pc.addTransceiver('video', { direction: 'sendrecv' });
      pc.addTransceiver('video', { direction: 'sendrecv' });
      pc.addTransceiver('audio', { direction: 'sendrecv' });
      this.attachLocal();
      this.offer();
    }
  }
  send(data) { sock.send({ t: 'rtc', to: this.cid, data }); }
  slots() { return this.pc.getTransceivers(); }
  attachLocal() {
    const [a, c, s, sa] = this.slots();
    const mic = call.mic && call.mic.getAudioTracks()[0];
    if (a) a.sender.replaceTrack(mic || null);
    if (c) c.sender.replaceTrack(call.cam || null);
    if (s) { s.sender.replaceTrack(call.screen || null); if (call.screen) tuneScreen(s.sender); }
    if (sa) sa.sender.replaceTrack(call.screenAudio || null);
  }
  async offer(opts) {
    try {
      const o = await this.pc.createOffer(opts);
      await this.pc.setLocalDescription(o);
      const sdp = this.pc.localDescription.toJSON();
      this.send({ sdp, vsig: await signSdp(sdp.sdp, this.cid).catch(() => null) });
    } catch (e) { console.warn('offer failed', e); }
  }
  restart() {
    if (this.restarted && Date.now() - this.restarted < 5000) return;
    this.restarted = Date.now();
    this.offer({ iceRestart: true });
  }
  async signal(d) {
    const pc = this.pc;
    try {
      if (d.sdp) {
        // the DTLS fingerprints are signed by the other account's key: media can't be relayed through someone in the middle
        verifySdp(d.sdp.sdp, d.vsig, this.uid, S.cid).then(ok => { if (this.verified !== ok) { this.verified = ok; emit('call'); } }).catch(() => {});
        await pc.setRemoteDescription(d.sdp);
        if (d.sdp.type === 'offer') {
          for (const t of this.slots()) t.direction = 'sendrecv';
          this.attachLocal();
          const ans = await pc.createAnswer();
          await pc.setLocalDescription(ans);
          const sdp = pc.localDescription.toJSON();
          this.send({ sdp, vsig: await signSdp(sdp.sdp, this.cid).catch(() => null) });
        }
        for (const c of this.queue.splice(0)) await pc.addIceCandidate(c).catch(() => {});
      } else if (d.ice) {
        if (pc.remoteDescription) await pc.addIceCandidate(d.ice).catch(() => {});
        else this.queue.push(d.ice);
      }
    } catch (e) { console.warn('signal failed', e); }
  }
  onTrack(e) {
    const idx = this.slots().indexOf(e.transceiver);
    const slot = ['audio', 'cam', 'screen', 'screenAudio'][idx] || (e.track.kind === 'audio' ? 'audio' : 'cam');
    this.tracks[slot] = e.track;
    if (slot === 'screenAudio') {
      if (!this.streamEl) { this.streamEl = document.createElement('audio'); this.streamEl.autoplay = true; audioBox.append(this.streamEl); }
      this.streamEl.srcObject = new MediaStream([e.track]);
      this.streamEl.muted = call.deaf;
      this.streamEl.volume = streamVolume(this.uid);
      const out = localStorage.getItem('suspense.speaker');
      if (out && this.streamEl.setSinkId) this.streamEl.setSinkId(out).catch(() => {});
      this.streamEl.play().catch(() => {});
      emit('call');
      return;
    }
    if (slot === 'audio') {
      const stream = new MediaStream([e.track]);
      if (!this.audioEl) {
        this.audioEl = document.createElement('audio');
        this.audioEl.autoplay = true;
        audioBox.append(this.audioEl);
      }
      this.audioEl.srcObject = stream;
      this.audioEl.muted = call.deaf;
      this.audioEl.volume = userVolume(this.uid);
      const out = localStorage.getItem('suspense.speaker');
      if (out && this.audioEl.setSinkId) this.audioEl.setSinkId(out).catch(() => {});
      this.audioEl.play().catch(() => {});
      unmeter(this.cid);
      meter(this.cid, stream);
    }
    emit('call');
  }
  close() {
    try { this.pc.close(); } catch {}
    if (this.audioEl) { this.audioEl.srcObject = null; this.audioEl.remove(); }
    if (this.streamEl) { this.streamEl.srcObject = null; this.streamEl.remove(); }
    unmeter(this.cid);
    call.peers.delete(this.cid);
  }
}

export function userVolume(uid) {
  const v = parseFloat(localStorage.getItem('suspense.vol.' + uid));
  return isNaN(v) ? 1 : v;
}
export function streamVolume(uid) {
  const v = parseFloat(localStorage.getItem('suspense.svol.' + uid));
  return isNaN(v) ? 1 : v;
}
export function setStreamVolume(uid, v) {
  localStorage.setItem('suspense.svol.' + uid, v);
  for (const p of call.peers.values()) if (p.uid === uid && p.streamEl) p.streamEl.volume = v;
}
export function setUserVolume(uid, v) {
  localStorage.setItem('suspense.vol.' + uid, v);
  for (const p of call.peers.values()) if (p.uid === uid && p.audioEl) p.audioEl.volume = v;
}

async function getMic() {
  const id = localStorage.getItem('suspense.mic');
  const base = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: id ? { ...base, deviceId: { exact: id } } : base });
  } catch (e) {
    if (id) { try { return await navigator.mediaDevices.getUserMedia({ audio: base }); } catch {} }
    throw e;
  }
}

export async function join(ch) {
  if (call.ch === ch) return;
  if (call.ch) leave();
  ctx();
  call.ch = ch;
  call.joining = true;
  emit('call');
  try {
    if (!ice) ice = (await fetch('/api/ice').then(r => r.json())).iceServers;
  } catch { ice = [{ urls: 'stun:stun.cloudflare.com:3478' }]; }
  try {
    call.mic = await getMic();
  } catch (e) {
    call.mic = null;
    toast(e.name === 'NotAllowedError' ? 'Mic blocked' : 'No microphone', true);
  }
  if (call.ch !== ch) { stopLocal(); return; } // left while waiting for permission
  applyMute();
  if (call.mic) meter('me', call.mic);
  sock.send({ t: 'voice.join', ch, muted: call.muted || call.deaf || !call.mic, deaf: call.deaf, dev: devKind() });
  call.joining = false;
  chime('join');
  emit('call');
}

function stopLocal() {
  if (call.mic) call.mic.getTracks().forEach(t => t.stop());
  stopCamFx();
  if (call.cam) call.cam.stop();
  if (call.camRaw) call.camRaw.stop();
  if (call.screen) call.screen.stop();
  if (call.screenAudio) call.screenAudio.stop();
  call.mic = call.cam = call.camRaw = call.screen = call.screenAudio = null;
  unmeter('me');
}
function teardown() {
  for (const p of [...call.peers.values()]) p.close();
  stopLocal();
  call.ch = null;
  call.joining = false;
  call.speaking.clear();
  call.forced = { smute: false, sdeaf: false, suppress: false, ptt: false };
  call.deaf = localStorage.getItem('suspense.deaf') === '1';
  emit('call');
  emit('speaking');
}
export function leave() {
  if (!call.ch) return;
  sock.send({ t: 'voice.leave' });
  chime('leave');
  teardown();
}

// The mic is live only when nothing (self mute, moderator, stage, push-to-talk) holds it.
export function micLive() {
  if (call.muted || call.deaf || call.forced.smute || call.forced.suppress || call.forced.sdeaf) return false;
  if (pttMode() && !call.pttDown) return false;
  return true;
}
function applyMute() {
  if (call.mic) for (const t of call.mic.getAudioTracks()) t.enabled = micLive();
  for (const p of call.peers.values()) { if (p.audioEl) p.audioEl.muted = call.deaf; if (p.streamEl) p.streamEl.muted = call.deaf; }
}
export function toggleMute() {
  if (call.forced.suppress) { toast('You\'re in the audience. Raise your hand to speak.'); return; }
  if (call.forced.smute) { toast('A moderator muted you'); return; }
  if (call.deaf && call.forced.sdeaf) { toast('A moderator deafened you'); return; }
  if (call.deaf) { call.deaf = false; call.muted = false; }
  else call.muted = !call.muted;
  localStorage.setItem('suspense.muted', call.muted ? '1' : '0');
  localStorage.setItem('suspense.deaf', call.deaf ? '1' : '0');
  applyMute();
  chime(call.muted ? 'mute' : 'unmute');
  if (call.ch) sock.send({ t: 'voice.state', muted: call.muted || !call.mic, deaf: call.deaf });
  emit('call');
}
export function toggleDeaf() {
  if (call.forced.sdeaf) { toast('A moderator deafened you'); return; }
  call.deaf = !call.deaf;
  localStorage.setItem('suspense.deaf', call.deaf ? '1' : '0');
  applyMute();
  chime(call.deaf ? 'mute' : 'unmute');
  if (call.ch) sock.send({ t: 'voice.state', muted: call.muted || call.deaf || !call.mic, deaf: call.deaf });
  emit('call');
}

function setSlot(i, track) {
  for (const p of call.peers.values()) {
    const t = p.slots()[i];
    if (t) t.sender.replaceTrack(track).catch(() => {});
  }
}
export async function toggleCam() {
  if (!call.ch) return;
  if (call.cam) {
    stopCamFx();
    call.cam.stop();
    if (call.camRaw) call.camRaw.stop();
    call.cam = call.camRaw = null;
    setSlot(1, null);
    sock.send({ t: 'voice.state', video: false });
  } else {
    if (call.forced.suppress) { toast('Audience members can\'t turn on video'); return; }
    try {
      const id = localStorage.getItem('suspense.cam');
      const s = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, ...(id ? { deviceId: id } : {}) } });
      call.camRaw = s.getVideoTracks()[0];
      call.camRaw.onended = () => { if (call.cam) toggleCam(); };
      call.cam = await camFx(call.camRaw);
      setSlot(1, call.cam);
      sock.send({ t: 'voice.state', video: true });
    } catch (e) {
      toast(e.name === 'NotAllowedError' ? 'Camera access is blocked' : 'Couldn\'t start your camera', true);
    }
  }
  emit('call');
}

// ---------- camera effects: color filters + background blur ----------
export const CAM_FILTERS = {
  none: '', warm: 'sepia(.28) saturate(1.25) hue-rotate(-8deg) brightness(1.03)', cool: 'saturate(1.1) hue-rotate(12deg) brightness(1.02) contrast(1.04)',
  vivid: 'saturate(1.6) contrast(1.08)', mono: 'grayscale(1) contrast(1.12)', noir: 'grayscale(1) contrast(1.5) brightness(.9)', soft: 'contrast(.9) brightness(1.08) saturate(.9) blur(.4px)',
};
export const camFxPref = () => { try { return { filter: 'none', blur: false, ...JSON.parse(localStorage.getItem('suspense.camFx') || '{}') }; } catch { return { filter: 'none', blur: false }; } };
let fx = null;
function stopCamFx() { if (fx) { fx.stop(); fx = null; } }
let segmenter = null, segLoading = null;
async function loadSegmenter() {
  if (segmenter) return segmenter;
  if (!segLoading) segLoading = (async () => {
    const v = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs');
    const files = await v.FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm');
    segmenter = await v.ImageSegmenter.createFromOptions(files, {
      baseOptions: { modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite', delegate: 'GPU' },
      runningMode: 'VIDEO', outputCategoryMask: false, outputConfidenceMasks: true,
    });
    return segmenter;
  })().catch((e) => { segLoading = null; throw e; });
  return segLoading;
}
// Returns the track to send: the raw camera when no effect is on, otherwise a canvas stream.
export async function camFx(raw, pref = camFxPref()) {
  stopCamFx();
  const filter = CAM_FILTERS[pref.filter] || '';
  if (!filter && !pref.blur) return raw;
  if (pref.blur && !filter) {
    // some browsers blur natively
    try {
      const caps = raw.getCapabilities ? raw.getCapabilities() : {};
      if (caps.backgroundBlur && caps.backgroundBlur.includes(true)) { await raw.applyConstraints({ backgroundBlur: true }); return raw; }
    } catch {}
  }
  let seg = null;
  if (pref.blur) { try { seg = await loadSegmenter(); } catch { toast('Background blur couldn\'t load', true); } }
  const st = raw.getSettings();
  const W = st.width || 1280, H = st.height || 720;
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true;
  video.srcObject = new MediaStream([raw]);
  await video.play().catch(() => {});
  const out = document.createElement('canvas'); out.width = W; out.height = H;
  const o = out.getContext('2d');
  const person = document.createElement('canvas'); person.width = W; person.height = H;
  const p = person.getContext('2d');
  const mask = document.createElement('canvas');
  const m = mask.getContext('2d');
  let stopped = false, last = -1;
  const frame = () => {
    if (stopped) return;
    if (video.readyState >= 2 && video.currentTime !== last) {
      last = video.currentTime;
      if (seg) {
        let res;
        try { res = seg.segmentForVideo(video, performance.now()); } catch {}
        const cm = res && res.confidenceMasks && res.confidenceMasks[0];
        if (cm) {
          const mw = cm.width, mh = cm.height, data = cm.getAsFloat32Array();
          if (mask.width !== mw) { mask.width = mw; mask.height = mh; }
          const img = m.createImageData(mw, mh);
          for (let i = 0; i < data.length; i++) { const a = Math.max(0, Math.min(1, (data[i] - 0.25) / 0.5)); img.data[i * 4 + 3] = a * 255; }
          m.putImageData(img, 0, 0);
          cm.close && cm.close();
          o.filter = `blur(14px) ${filter}`;
          o.drawImage(video, 0, 0, W, H);
          p.globalCompositeOperation = 'source-over';
          p.clearRect(0, 0, W, H);
          p.filter = 'blur(2px)';
          p.drawImage(mask, 0, 0, W, H);
          p.filter = 'none';
          p.globalCompositeOperation = 'source-in';
          p.filter = filter || 'none';
          p.drawImage(video, 0, 0, W, H);
          p.filter = 'none';
          o.filter = 'none';
          o.drawImage(person, 0, 0);
        }
      } else {
        o.filter = filter || 'none';
        o.drawImage(video, 0, 0, W, H);
      }
    }
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(frame); else setTimeout(frame, 33);
  };
  frame();
  const track = out.captureStream(30).getVideoTracks()[0];
  fx = { stop() { stopped = true; track.stop(); video.srcObject = null; } };
  return track;
}
export async function setCamFx(pref) {
  localStorage.setItem('suspense.camFx', JSON.stringify(pref));
  if (!call.camRaw) return;
  const old = call.cam;
  call.cam = await camFx(call.camRaw, pref);
  setSlot(1, call.cam);
  if (old && old !== call.camRaw && old !== call.cam) old.stop();
  emit('call');
}

// ---------- screen share ----------
export const goLivePref = () => { try { return { res: 1080, fps: 30, audio: true, ...JSON.parse(localStorage.getItem('suspense.goLive') || '{}') }; } catch { return { res: 1080, fps: 30, audio: true }; } };
function tuneScreen(sender) {
  const g = goLivePref();
  const rate = { 720: 2500, 1080: 5000, 1440: 8000, 0: 8000 }[g.res] * (g.fps >= 60 ? 1.5 : g.fps <= 15 ? 0.6 : 1) * 1000;
  try {
    const p = sender.getParameters();
    if (!p.encodings || !p.encodings.length) p.encodings = [{}];
    p.encodings[0].maxBitrate = Math.round(rate);
    p.encodings[0].maxFramerate = g.fps;
    p.degradationPreference = g.fps >= 60 ? 'maintain-framerate' : 'maintain-resolution';
    sender.setParameters(p).catch(() => {});
  } catch {}
}
export async function setGoLive(pref) {
  localStorage.setItem('suspense.goLive', JSON.stringify(pref));
  if (!call.screen) return;
  const g = goLivePref();
  try { await call.screen.applyConstraints({ frameRate: { ideal: g.fps }, ...(g.res ? { height: { ideal: g.res } } : {}) }); } catch {}
  for (const p of call.peers.values()) { const t = p.slots()[2]; if (t) tuneScreen(t.sender); }
}
export async function toggleScreen() {
  if (!call.ch) return;
  if (call.screen) {
    call.screen.stop();
    call.screen = null;
    if (call.screenAudio) { call.screenAudio.stop(); call.screenAudio = null; setSlot(3, null); }
    setSlot(2, null);
    sock.send({ t: 'voice.state', screen: false });
  } else {
    if (!navigator.mediaDevices.getDisplayMedia) { toast('Screen sharing isn\'t supported on this device', true); return; }
    if (call.forced.suppress) { toast('Audience members can\'t share their screen'); return; }
    try {
      const g = goLivePref();
      const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: g.fps }, ...(g.res ? { height: { ideal: g.res } } : {}) }, audio: g.audio ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false } : false, systemAudio: 'include' });
      call.screen = s.getVideoTracks()[0];
      call.screen.contentHint = g.fps >= 60 ? 'motion' : 'detail';
      call.screen.onended = () => { if (call.screen) toggleScreen(); };
      call.screenAudio = s.getAudioTracks()[0] || null;
      setSlot(2, call.screen);
      if (call.screenAudio) setSlot(3, call.screenAudio);
      for (const p of call.peers.values()) { const t = p.slots()[2]; if (t) tuneScreen(t.sender); }
      sock.send({ t: 'voice.state', screen: true });
    } catch (e) {
      if (e.name !== 'NotAllowedError') toast('Couldn\'t share your screen', true);
    }
  }
  emit('call');
}

export async function switchMic(deviceId) {
  localStorage.setItem('suspense.mic', deviceId || '');
  if (!call.ch) return;
  try {
    const s = await getMic();
    if (call.mic) call.mic.getTracks().forEach(t => t.stop());
    call.mic = s;
    applyMute();
    unmeter('me');
    meter('me', s);
    setSlot(0, s.getAudioTracks()[0]);
  } catch { toast('Couldn\'t switch microphone', true); }
}
export function switchSpeaker(id) {
  localStorage.setItem('suspense.speaker', id || '');
  for (const p of call.peers.values()) if (p.audioEl && p.audioEl.setSinkId) p.audioEl.setSinkId(id || '').catch(() => {});
}

export function participants(ch) {
  const m = S.voice.get(ch);
  return m ? [...m.values()] : [];
}
export function isSpeaking(cid) {
  return call.speaking.has(cid === S.cid ? 'me' : cid);
}
export function remoteTrack(cid, slot) {
  const p = call.peers.get(cid);
  return p ? p.tracks[slot] : null;
}


// ---------- push-to-talk ----------
const typingTarget = (t) => t && (/INPUT|TEXTAREA|SELECT/.test(t.tagName) || t.isContentEditable);
function pttSet(down) {
  if (call.pttDown === down) return;
  call.pttDown = down;
  applyMute();
  if (localStorage.getItem('suspense.pttSound') !== 'off' && call.ch) blip(down);
  emit('ptt', down);
}
let pttRelease = null;
function pttPress(code, e) {
  if (!call.ch || !pttMode() || code !== pttKey()) return;
  if (e && typingTarget(e.target) && /^(Key|Digit|Backquote|Space|Minus|Equal|Bracket|Semicolon|Quote|Comma|Period|Slash|Backslash)/.test(code)) return;
  if (e) e.preventDefault();
  clearTimeout(pttRelease);
  pttSet(true);
}
function pttUp(code) {
  if (code !== pttKey() || !call.pttDown) return;
  clearTimeout(pttRelease);
  pttRelease = setTimeout(() => pttSet(false), +(localStorage.getItem('suspense.pttDelay') || 120));
}
addEventListener('keydown', (e) => { if (!e.repeat) pttPress(e.code, e); });
addEventListener('keyup', (e) => pttUp(e.code));
addEventListener('mousedown', (e) => { if (e.button > 2) pttPress('Mouse' + (e.button + 1), e); });
addEventListener('mouseup', (e) => { if (e.button > 2) pttUp('Mouse' + (e.button + 1)); });
addEventListener('blur', () => { if (call.pttDown) pttSet(false); });
export function refreshInputMode() { call.pttDown = false; applyMute(); emit('call'); }
function blip(up) {
  try {
    const a = ctx(), o = a.createOscillator(), g = a.createGain();
    o.frequency.value = up ? 660 : 440;
    const t = a.currentTime;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.025, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
    o.connect(g).connect(a.destination); o.start(t); o.stop(t + 0.08);
  } catch {}
}
export const keyLabel = (code) => code.replace(/^Key/, '').replace(/^Digit/, '').replace('Backquote', '`').replace(/^Mouse(\d)$/, 'Mouse $1').replace('ControlLeft', 'Left Ctrl').replace('ControlRight', 'Right Ctrl').replace('ShiftLeft', 'Left Shift').replace('AltLeft', 'Left Alt').replace('AltRight', 'Right Alt').replace('CapsLock', 'Caps Lock');

// ---------- soundboard ----------
export const DEFAULT_SOUNDS = [
  { id: 'd:ding', name: 'ding', emoji: '🔔' }, { id: 'd:clap', name: 'clap', emoji: '👏' }, { id: 'd:drums', name: 'drumroll', emoji: '🥁' },
  { id: 'd:boing', name: 'boing', emoji: '🦘' }, { id: 'd:tada', name: 'tada', emoji: '🎉' }, { id: 'd:crickets', name: 'crickets', emoji: '🦗' },
  { id: 'd:whoosh', name: 'whoosh', emoji: '💨' }, { id: 'd:laser', name: 'laser', emoji: '🔫' },
];
export function playSound(id) {
  if (!call.ch) return;
  sock.send({ t: 'voice.sound', id });
}
const soundCache = new Map();
export async function playSoundLocal(sound, preview) {
  if (call.deaf && !preview) return;
  const vol = (preview ? 1 : +(localStorage.getItem('suspense.sbVol') || 0.8)) * (sound.vol || 1);
  if (vol <= 0) return;
  const a = ctx();
  const out = a.createGain();
  out.gain.value = vol;
  out.connect(a.destination);
  if (sound.id && sound.id.startsWith('d:')) return synth(a, out, sound.id.slice(2));
  try {
    let buf = soundCache.get(sound.file);
    if (!buf) { buf = await a.decodeAudioData(await (await fetch('/f/' + sound.file)).arrayBuffer()); soundCache.set(sound.file, buf); }
    const src = a.createBufferSource();
    src.buffer = buf;
    src.connect(out);
    src.start();
    src.stop(a.currentTime + 6);
  } catch {}
}
function synth(a, out, name) {
  const t0 = a.currentTime;
  const tone = (f, t, d, type = 'sine', v = 0.3, f2) => {
    const o = a.createOscillator(), g = a.createGain();
    o.type = type; o.frequency.setValueAtTime(f, t0 + t);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t0 + t + d);
    g.gain.setValueAtTime(0.0001, t0 + t); g.gain.exponentialRampToValueAtTime(v, t0 + t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t0 + t + d);
    o.connect(g).connect(out); o.start(t0 + t); o.stop(t0 + t + d + 0.02);
  };
  const noise = (t, d, v = 0.3, hp = 1000) => {
    const len = Math.floor(a.sampleRate * d), b = a.createBuffer(1, len, a.sampleRate), x = b.getChannelData(0);
    for (let i = 0; i < len; i++) x[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    const s = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain();
    s.buffer = b; f.type = 'highpass'; f.frequency.value = hp; g.gain.value = v;
    s.connect(f).connect(g).connect(out); s.start(t0 + t);
  };
  switch (name) {
    case 'ding': tone(1318, 0, 1.2, 'sine', 0.35); tone(2637, 0, 0.6, 'sine', 0.08); break;
    case 'clap': for (let i = 0; i < 7; i++) noise(i * 0.09 + Math.random() * 0.03, 0.12, 0.5, 1200); break;
    case 'drums': for (let i = 0; i < 22; i++) noise(i * 0.045, 0.06, 0.15 + i * 0.012, 300); noise(1.05, 0.5, 0.7, 150); tone(80, 1.05, 0.5, 'sine', 0.6, 50); break;
    case 'boing': tone(160, 0, 0.55, 'triangle', 0.45, 520); tone(520, 0.12, 0.4, 'sine', 0.1, 180); break;
    case 'tada': [523, 659, 784].forEach((f, i) => tone(f, i * 0.09, 0.3, 'triangle', 0.25)); [523, 659, 784, 1046].forEach(f => tone(f, 0.32, 1, 'triangle', 0.18)); break;
    case 'crickets': for (let k = 0; k < 3; k++) for (let i = 0; i < 4; i++) tone(4300, k * 0.55 + i * 0.05, 0.035, 'sine', 0.12); break;
    case 'whoosh': noise(0, 0.6, 0.6, 400); break;
    case 'laser': tone(1800, 0, 0.35, 'sawtooth', 0.15, 120); break;
  }
}

export function devKind() { return matchMedia('(pointer: coarse)').matches && innerWidth < 900 ? 'mobile' : 'desktop'; }
export function sendVoiceState(patch) { if (call.ch) sock.send({ t: 'voice.state', ...patch }); }
export function startActivity(kind, extra = {}) { if (call.ch) sock.send({ t: 'act.start', kind, ...extra }); }
export function actSet(data) { if (call.ch) sock.send({ t: 'act.set', data }); }
export function actStroke(stroke) { if (call.ch) sock.send({ t: 'act.ev', stroke }); }
export function stopActivity() { if (call.ch) sock.send({ t: 'act.stop' }); }
export function myVoice() { return call.ch ? participants(call.ch).find(p => p.cid === S.cid) : null; }
