// Voice/video calls: full-mesh WebRTC. Each peer connection has three fixed
// transceivers (mic, camera, screen) so toggling video never renegotiates.
// The newcomer always makes the offer; signaling rides the main websocket.
import { S, emit, on, user } from './state.js';
import { toast } from './util.js';

export const call = {
  ch: null,
  mic: null,          // MediaStream (audio)
  cam: null,          // MediaStreamTrack
  screen: null,       // MediaStreamTrack
  muted: localStorage.getItem('suspense.muted') === '1',
  deaf: localStorage.getItem('suspense.deaf') === '1',
  peers: new Map(),   // cid -> Peer
  speaking: new Set(),// cids ('me' for self)
};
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
  on('voice', (m) => {
    if (!call.ch) return;
    if (m.cid === S.cid && !m.state) { teardown(); return; } // server dropped us (joined elsewhere)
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
      sock.send({ t: 'voice.join', ch, muted: call.muted || call.deaf, deaf: call.deaf });
      if (call.cam) sock.send({ t: 'voice.state', video: true });
      if (call.screen) sock.send({ t: 'voice.state', screen: true });
    }
  });
  setInterval(tickMeters, 90);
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
    const muted = key === 'me' ? call.muted || call.deaf : false;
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
      this.attachLocal();
      this.offer();
    }
  }
  send(data) { sock.send({ t: 'rtc', to: this.cid, data }); }
  slots() { return this.pc.getTransceivers(); }
  attachLocal() {
    const [a, c, s] = this.slots();
    const mic = call.mic && call.mic.getAudioTracks()[0];
    if (a) a.sender.replaceTrack(mic || null);
    if (c) c.sender.replaceTrack(call.cam || null);
    if (s) s.sender.replaceTrack(call.screen || null);
  }
  async offer(opts) {
    try {
      const o = await this.pc.createOffer(opts);
      await this.pc.setLocalDescription(o);
      this.send({ sdp: this.pc.localDescription.toJSON() });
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
        await pc.setRemoteDescription(d.sdp);
        if (d.sdp.type === 'offer') {
          for (const t of this.slots()) t.direction = 'sendrecv';
          this.attachLocal();
          const ans = await pc.createAnswer();
          await pc.setLocalDescription(ans);
          this.send({ sdp: pc.localDescription.toJSON() });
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
    const slot = ['audio', 'cam', 'screen'][idx] || (e.track.kind === 'audio' ? 'audio' : 'cam');
    this.tracks[slot] = e.track;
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
    unmeter(this.cid);
    call.peers.delete(this.cid);
  }
}

export function userVolume(uid) {
  const v = parseFloat(localStorage.getItem('suspense.vol.' + uid));
  return isNaN(v) ? 1 : v;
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
  sock.send({ t: 'voice.join', ch, muted: call.muted || call.deaf || !call.mic, deaf: call.deaf });
  call.joining = false;
  chime('join');
  emit('call');
}

function stopLocal() {
  if (call.mic) call.mic.getTracks().forEach(t => t.stop());
  if (call.cam) call.cam.stop();
  if (call.screen) call.screen.stop();
  call.mic = call.cam = call.screen = null;
  unmeter('me');
}
function teardown() {
  for (const p of [...call.peers.values()]) p.close();
  stopLocal();
  call.ch = null;
  call.joining = false;
  call.speaking.clear();
  emit('call');
  emit('speaking');
}
export function leave() {
  if (!call.ch) return;
  sock.send({ t: 'voice.leave' });
  chime('leave');
  teardown();
}

function applyMute() {
  if (call.mic) for (const t of call.mic.getAudioTracks()) t.enabled = !(call.muted || call.deaf);
  for (const p of call.peers.values()) if (p.audioEl) p.audioEl.muted = call.deaf;
}
export function toggleMute() {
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
    call.cam.stop();
    call.cam = null;
    setSlot(1, null);
    sock.send({ t: 'voice.state', video: false });
  } else {
    try {
      const id = localStorage.getItem('suspense.cam');
      const s = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, ...(id ? { deviceId: id } : {}) } });
      call.cam = s.getVideoTracks()[0];
      call.cam.onended = () => { if (call.cam) toggleCam(); };
      setSlot(1, call.cam);
      sock.send({ t: 'voice.state', video: true });
    } catch (e) {
      toast(e.name === 'NotAllowedError' ? 'Camera access is blocked' : 'Couldn\'t start your camera', true);
    }
  }
  emit('call');
}
export async function toggleScreen() {
  if (!call.ch) return;
  if (call.screen) {
    call.screen.stop();
    call.screen = null;
    setSlot(2, null);
    sock.send({ t: 'voice.state', screen: false });
  } else {
    if (!navigator.mediaDevices.getDisplayMedia) { toast('Screen sharing isn\'t supported on this device', true); return; }
    try {
      const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 30 } }, audio: false });
      call.screen = s.getVideoTracks()[0];
      call.screen.contentHint = 'detail';
      call.screen.onended = () => { if (call.screen) toggleScreen(); };
      setSlot(2, call.screen);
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
