// The guest demo: a lived-in server, DMs, a group, friends and requests, so a
// first-time visitor sees every feature in use. Demo people stay "online" and
// answer when you talk to them.

const F_SILENT = 1, F_VOICE = 8, F_EVERYONE = 16;

const PEOPLE = {
  mila: { display: 'Mila', color: '#be123c', status: 'finals week', semoji: '📚', presence: 'online', bio: 'chem, coffee, chaos' },
  theo: { display: 'Theo', color: '#0f766e', status: 'making coffee', semoji: '☕', presence: 'idle', bio: 'made this server at 2am' },
  jun: { display: 'Jun', color: '#1d4ed8', status: 'in the lab', semoji: '🧪', presence: 'dnd', bio: 'kinetics enjoyer (forced)' },
  nova: { display: 'Nova', color: '#9333ea', status: '', semoji: null, presence: 'online', bio: '' },
  pia: { display: 'Pia', color: '#a16207', status: '', semoji: null, presence: 'online', bio: '' },
  ozzy: { display: 'Ozzy', color: '#0369a1', status: 'listening in', semoji: '🎧', presence: 'online', bio: '' },
  lux: { display: 'Lux', color: '#c2410c', status: '', semoji: null, presence: 'online', bio: 'orgo survivor' },
  ren: { display: 'Ren', color: '#4d7c0f', status: '', semoji: null, presence: 'idle', bio: '' },
  freenitro: { display: 'FREE NITRO', color: '#5865f2', status: '', semoji: null, presence: 'invisible', bio: 'click my link' },
};

// Profile extras for the demo people (batch 4 showcase).
const LOOKS = {
  mila: { pronouns: 'she/her', theme: ['#be123c', '#7c3aed'], deco: 'halo', effect: 'stars', plate: 'dusk', nstyle: { f: 'round', g: null }, banner: [[190, 18, 60], [76, 29, 149]],
    act: { k: 'listening', name: 'lofi for chem finals', details: 'study beats', state: 'on repeat', ago: 23 }, links: [{ t: 'instagram', v: 'mila.studies' }, { t: 'spotify', v: 'milaaa' }, { t: 'github', v: 'mila-codes', ok: true }] },
  theo: { pronouns: 'he/him', theme: ['#0f766e', '#0c4a6e'], deco: 'headphones', effect: null, plate: 'tide', nstyle: { f: 'default', g: ['#2dd4bf', '#38bdf8'] }, banner: [[15, 118, 110], [12, 74, 110]],
    act: { k: 'playing', name: 'Minecraft', details: 'Survival, day 41', state: 'building a castle', ago: 52 }, links: [{ t: 'twitch', v: 'theo_live' }, { t: 'steam', v: 'theo2am' }, { t: 'youtube', v: 'theobuilds' }] },
  jun: { pronouns: 'they/them', theme: null, deco: 'glitch', effect: 'scan', plate: 'static', nstyle: { f: 'mono', g: null }, banner: [[29, 78, 216], [8, 47, 73]],
    act: null, links: [{ t: 'github', v: 'junlab', ok: true }, { t: 'website', v: 'https://jun.dev' }] },
  nova: { pronouns: 'she/they', theme: ['#9333ea', '#db2777'], deco: 'bubbles', effect: 'petals', plate: null, nstyle: { f: 'hand', g: null }, banner: null, act: null, links: [] },
  pia: { pronouns: '', theme: null, deco: 'leaves', effect: 'fireflies', plate: 'moss', nstyle: null, banner: [[161, 98, 7], [63, 98, 18]], act: null, links: [{ t: 'bluesky', v: 'pia.bsky.social' }] },
  ozzy: { pronouns: 'he/him', theme: null, deco: 'flame', effect: null, plate: 'ember', nstyle: { f: 'wide', g: null }, banner: null,
    act: { k: 'competing', name: 'Rocket League', details: 'Ranked 2v2', state: 'Diamond II', ago: 8 }, links: [{ t: 'xbox', v: 'OzzyOnWheels' }, { t: 'psn', v: 'ozzy_rl' }] },
  lux: { pronouns: '', theme: ['#c2410c', '#fbbf24'], deco: 'crown', effect: 'confetti', plate: 'chrome', nstyle: { f: 'serif', g: ['#fb923c', '#fde047'] }, banner: [[194, 65, 12], [250, 204, 21]], act: null, links: [{ t: 'x', v: 'luxposts' }, { t: 'tiktok', v: 'luxorgo' }] },
  ren: { pronouns: 'he/they', theme: null, deco: 'frost', effect: 'snow', plate: 'grid', nstyle: null, banner: null,
    act: { k: 'watching', name: 'Organic Chemistry Tutor', details: 'SN1 vs SN2', state: null, ago: 14 }, links: [] },
};

const REPLIES = {
  mila: ['wait you actually replied', 'ok but have you done ch 11 yet', 'lol', 'say less', 'i\'m going to pretend i understood that', 'brb refilling coffee', 'honestly same', 'we should all just hop in the Lounge'],
  theo: ['real', 'give me 5 min, coffee machine is being dramatic', 'i\'ll put that in the game plan', 'bet', 'that\'s actually smart', 'ok but who\'s quizzing who at 4'],
  jun: ['i\'m in the lab, typing with one hand', 'kinetics has ruined my life', 'yes', 'no thoughts just ch 12', 'lmaooo', 'can someone explain half-life like i\'m five'],
  nova: ['hey!', 'saw you in the night shift server', 'what class are you in'],
  pia: ['oh nice, thanks for answering', 'your notes are at the front desk btw', 'see you in 3rd period'],
};

// ---------- tiny image + audio encoders (shared demo assets) ----------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

async function png(w, h, px) {
  const raw = new Uint8Array((w * 3 + 1) * h);
  let o = 0;
  for (let y = 0; y < h; y++) {
    raw[o++] = 0;
    for (let x = 0; x < w; x++) {
      const [r, g, b] = px(x, y);
      raw[o++] = r < 0 ? 0 : r > 255 ? 255 : r;
      raw[o++] = g < 0 ? 0 : g > 255 ? 255 : g;
      raw[o++] = b < 0 ? 0 : b > 255 ? 255 : b;
    }
  }
  const z = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const chunk = (type, data) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    const td = new Uint8Array(4 + data.length);
    td.set(new TextEncoder().encode(type), 0); td.set(data, 4);
    out.set(td, 4);
    dv.setUint32(8 + data.length, crc32(td));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = 8; ihdr[9] = 2;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', z), chunk('IEND', new Uint8Array(0))];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const file = new Uint8Array(total);
  let p = 0; for (const x of parts) { file.set(x, p); p += x.length; }
  return file;
}

// deterministic noise
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function hash2(x, y) { let h = (x * 374761393 + y * 668265263) >>> 0; h = ((h ^ (h >>> 13)) * 1274126177) >>> 0; return (h & 0xffff) / 65535; }

function notesImage() {
  const W = 560, H = 400, R = rng(7);
  const lines = [];
  for (let i = 0; i < 14; i++) {
    const words = []; let x = 70 + R() * 10; const end = 120 + R() * 400;
    while (x < end) { const len = 18 + R() * 60; words.push([x, x + len, R() * 6]); x += len + 9 + R() * 6; }
    lines.push(words);
  }
  return png(W, H, (x, y) => {
    const cx = (x - W / 2) / W, cy = (y - H / 2) / H;
    const shade = 1 - (cx * cx + cy * cy) * 0.55 + (x / W) * 0.06;
    let r = 247, g = 243, b = 232;
    const li = Math.round((y - 34) / 26);
    if (y > 30 && Math.abs((y - 34) - li * 26) < 0.8) { r = 170; g = 196; b = 226; }
    if (Math.abs(x - 58) < 0.9) { r = 222; g = 120; b = 120; }
    if (li >= 0 && li < lines.length) {
      const base = 34 + li * 26 - 7;
      for (const [a, z, ph] of lines[li]) {
        if (x < a || x > z) continue;
        const yy = base + Math.sin(x * 0.42 + ph) * 3.2 + Math.sin(x * 0.13 + li) * 1.5;
        const d = Math.abs(y - yy);
        if (d < 1.4) { const k = d / 1.4; r = 40 + k * 180; g = 52 + k * 170; b = 92 + k * 120; }
      }
    }
    const n = (hash2(x, y) - 0.5) * 8;
    return [r * shade + n, g * shade + n, b * shade + n];
  });
}

function deskImage() {
  const W = 560, H = 400;
  const stars = [];
  const R = rng(21);
  for (let i = 0; i < 70; i++) stars.push([300 + R() * 220, 40 + R() * 170, 0.4 + R() * 1.1]);
  return png(W, H, (x, y) => {
    // room
    let r = 18, g = 16, b = 22;
    // lamp glow bottom-left
    const lx = x - 110, ly = y - 300;
    const glow = Math.exp(-(lx * lx + ly * ly) / 26000);
    r += glow * 210; g += glow * 140; b += glow * 60;
    // window
    if (x > 290 && x < 530 && y > 30 && y < 220) {
      const t = (y - 30) / 190;
      r = 12 + t * 30; g = 18 + t * 26; b = 46 + t * 40;
      for (const [sx, sy, s] of stars) { const d = Math.hypot(x - sx, y - sy); if (d < s) { r = g = b = 230; } }
      const md = Math.hypot(x - 470, y - 75);
      if (md < 18) { r = 240; g = 236; b = 214; }
      else if (md < 40) { const k = 1 - (md - 18) / 22; r += k * 40; g += k * 40; b += k * 36; }
      if (Math.abs(x - 410) < 3 || Math.abs(y - 125) < 3) { r = 34; g = 30; b = 36; }
    }
    if ((x > 284 && x < 290) || (x > 530 && x < 536) || (y > 24 && y < 30 && x > 284 && x < 536) || (y > 220 && y < 226 && x > 284 && x < 536)) { if (y > 24 && y < 226) { r = 44; g = 40; b = 46; } }
    // desk
    if (y > 290) { const k = (y - 290) / 110; r = 70 - k * 30 + glow * 120; g = 46 - k * 20 + glow * 80; b = 30 - k * 12 + glow * 30; }
    // laptop
    if (y > 238 && y < 300 && x > 180 && x < 330) { r = 60; g = 66; b = 80; if (y < 292 && x > 186 && x < 324) { r = 120; g = 170; b = 230; const ln = (y - 246) % 9; if (ln < 2 && x < 186 + ((y * 37) % 110) + 20) { r = 230; g = 240; b = 255; } } }
    if (y >= 300 && y < 306 && x > 160 && x < 350) { r = 90; g = 94; b = 104; }
    // mug
    const mx = x - 400, my = y - 300;
    if (mx > -22 && mx < 22 && my > -20 && my < 26) { r = 210; g = 80; b = 60; if (my < -16) { r = 60; g = 34; b = 24; } }
    if (Math.abs(Math.hypot(mx - 26, my + 2) - 10) < 3 && mx > 20) { r = 200; g = 74; b = 56; }
    const n = (hash2(x, y) - 0.5) * 10;
    return [r + n, g + n, b + n];
  });
}

function scheduleImage() {
  const W = 480, H = 320;
  const bars = [7.5, 4, 3, 5.5, 2, 1.5, 9];
  return png(W, H, (x, y) => {
    let r = 250, g = 248, b = 244;
    const i = Math.floor((x - 40) / 60);
    if (i >= 0 && i < 7 && (x - 40) % 60 < 40) {
      const top = 280 - bars[i] * 26;
      if (y > top && y < 280) { r = i === 4 || i === 5 ? 232 : 60; g = i === 4 || i === 5 ? 71 : 70; b = i === 4 || i === 5 ? 42 : 90; }
    }
    if (Math.abs(y - 280) < 1) { r = g = b = 120; }
    if (Math.abs(y - 280 + 8 * 26) < 0.7 && x > 30) { r = 31; g = 157; b = 85; }
    return [r, g, b];
  });
}

// Short synthesized clips for the demo soundboard (16 kHz mono WAV).
function clip(kind) {
  const SR = 16000;
  const dur = { horn: 1.1, bruh: 0.7, trombone: 1.9 }[kind];
  const N = Math.floor(dur * SR);
  const pcm = new Int16Array(N);
  let ph = [0, 0, 0];
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    let s = 0;
    if (kind === 'horn') {
      const env = Math.min(1, t / 0.02) * (t < 0.3 ? 1 : t < 0.38 ? 0.2 : 1) * Math.min(1, (dur - t) / 0.15);
      [415, 523, 622].forEach((f, k) => { ph[k] += f / SR; s += ((ph[k] % 1) * 2 - 1) * 0.22; });
      s *= env;
    } else if (kind === 'bruh') {
      const f = 150 - t * 70;
      ph[0] += f / SR;
      const env = Math.min(1, t / 0.03) * Math.min(1, (dur - t) / 0.2);
      s = (Math.sin(ph[0] * 2 * Math.PI) * 0.6 + Math.sin(ph[0] * 4 * Math.PI) * 0.3 + Math.sin(ph[0] * 6 * Math.PI) * 0.15) * env * 0.8;
    } else {
      const notes = [[311, 0.35], [294, 0.35], [277, 0.35], [262, 0.85]];
      let acc = 0, f = 262, lt = 0, nd = 0.85;
      for (const [nf, d] of notes) { if (t < acc + d) { f = nf; lt = t - acc; nd = d; break; } acc += d; }
      const wob = nd > 0.5 ? 1 + Math.sin(lt * 2 * Math.PI * 6) * 0.03 * Math.min(1, lt * 3) : 1;
      ph[0] += f * wob / SR;
      const env = Math.min(1, lt / 0.03) * Math.min(1, (nd - lt) / 0.06);
      const x = ph[0] % 1;
      s = ((x < 0.5 ? 4 * x - 1 : 3 - 4 * x) * 0.5 + Math.sin(ph[0] * 2 * Math.PI) * 0.3) * env * 0.7;
    }
    pcm[i] = Math.max(-1, Math.min(1, s)) * 32767;
  }
  const data = new Uint8Array(44 + N * 2);
  const dv = new DataView(data.buffer);
  const w = (o, str) => { for (let j = 0; j < str.length; j++) data[o + j] = str.charCodeAt(j); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + N * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, SR, true); dv.setUint32(28, SR * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  w(36, 'data'); dv.setUint32(40, N * 2, true);
  new Int16Array(data.buffer, 44).set(pcm);
  return { data };
}

// A benzene ring, drawn the way you'd sketch it on a whiteboard.
function benzene() {
  const strokes = [];
  const cx = 0.5, cy = 0.5, r = 0.2, ar = 16 / 9;
  const pt = (k, rr = r) => [cx + Math.cos(Math.PI / 3 * k - Math.PI / 2) * rr / ar, cy + Math.sin(Math.PI / 3 * k - Math.PI / 2) * rr];
  const hex = [];
  for (let k = 0; k <= 6; k++) hex.push(...pt(k));
  strokes.push({ c: '#f4f4f5', w: 5, p: hex, u: 'mila' });
  const ring = [];
  for (let a = 0; a <= 36; a++) { const t = a / 36 * Math.PI * 2; ring.push(cx + Math.cos(t) * r * 0.58 / ar, cy + Math.sin(t) * r * 0.58); }
  strokes.push({ c: '#60a5fa', w: 4, p: ring, u: 'jun' });
  strokes.push({ c: '#fbbf24', w: 4, p: [0.72, 0.28, 0.8, 0.22, 0.86, 0.24], u: 'mila' });
  return strokes.map(s => ({ ...s, p: s.p.map(n => Math.round(n * 1000) / 1000) }));
}

function hum() {
  const SR = 8000;
  // an original little tune, hummed
  const notes = [[64, .45], [67, .45], [69, .3], [67, .3], [64, .6], [62, .3], [60, .3], [62, .45], [64, .9], [0, .25], [67, .3], [69, .3], [72, .6], [69, .45], [67, .9]];
  const total = notes.reduce((n, [, d]) => n + d, 0);
  const N = Math.floor(total * SR);
  const pcm = new Int16Array(N);
  const R = rng(5);
  let i = 0, phase = 0;
  for (const [midi, dur] of notes) {
    const n = Math.floor(dur * SR);
    const f0 = midi ? 440 * Math.pow(2, (midi - 69) / 12) / 2 : 0;
    for (let k = 0; k < n && i < N; k++, i++) {
      const t = k / SR;
      const env = Math.min(1, t / 0.04) * Math.min(1, (dur - t) / 0.08);
      let s = 0;
      if (f0) {
        const vib = 1 + Math.sin(i / SR * 2 * Math.PI * 5.2) * 0.012;
        phase += 2 * Math.PI * f0 * vib / SR;
        s = Math.sin(phase) * 0.55 + Math.sin(phase * 2) * 0.28 + Math.sin(phase * 3) * 0.12 + Math.sin(phase * 4) * 0.05;
      }
      s = s * env * 0.42 + (R() - 0.5) * 0.012;
      pcm[i] = Math.max(-1, Math.min(1, s)) * 32767;
    }
  }
  const data = new Uint8Array(44 + N * 2);
  const dv = new DataView(data.buffer);
  const w = (o, s) => { for (let j = 0; j < s.length; j++) data[o + j] = s.charCodeAt(j); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + N * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, SR, true); dv.setUint32(28, SR * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  w(36, 'data'); dv.setUint32(40, N * 2, true);
  new Int16Array(data.buffer, 44).set(pcm);
  const bars = 48, per = Math.floor(N / bars), wave = [];
  let peak = 0;
  const rms = [];
  for (let b = 0; b < bars; b++) { let s = 0; for (let j = b * per; j < (b + 1) * per; j++) s += (pcm[j] / 32767) ** 2; const v = Math.sqrt(s / per); rms.push(v); peak = Math.max(peak, v); }
  for (const v of rms) wave.push(Math.round(Math.max(0.06, v / peak) * 255));
  return { data, wave, dur: Math.round(total * 10) / 10 };
}

export const demo = {
  demoUser(name) {
    const p = PEOPLE[name];
    const u = this.one('SELECT id FROM users WHERE name=?', name);
    if (u) {
      this.sql.exec('UPDATE users SET demo=1, presence=?, status=?, semoji=?, bio=?, suntil=NULL WHERE id=?', p.presence, p.status, p.semoji, p.bio, u.id);
      return u.id;
    }
    const id = crypto.randomUUID().replace(/-/g, '').slice(0, 11);
    this.sql.exec('INSERT INTO users (id,name,display,pass,salt,color,status,semoji,presence,bio,created,demo) VALUES (?,?,?,?,?,?,?,?,?,?,?,1)', id, name, p.display, 'x', 'x', p.color, p.status, p.semoji, p.presence, p.bio, Date.now());
    return id;
  },

  async demoLook(name, id) {
    const L = LOOKS[name];
    if (!L) return;
    let banner = null;
    if (L.banner) {
      const [a, b] = L.banner;
      const f = await this.demoAsset('demobn' + name.slice(0, 5).padEnd(5, '0'), id, 'image/png', 'banner.png', async () => ({
        data: await png(600, 210, (x, y) => {
          const t = x / 600 * 0.75 + y / 210 * 0.25;
          const n = (Math.sin(x * 0.045 + y * 0.03) + Math.sin(x * 0.011 - y * 0.06)) * 7 + ((x * 7 + y * 13) % 5) - 2;
          return [a[0] + (b[0] - a[0]) * t + n, a[1] + (b[1] - a[1]) * t + n, a[2] + (b[2] - a[2]) * t + n];
        }), w: 600, h: 210,
      }));
      banner = f.id;
    }
    const act = L.act ? JSON.stringify({ k: L.act.k, name: L.act.name, details: L.act.details, state: L.act.state, start: Date.now() - L.act.ago * 60000 }) : null;
    this.sql.exec('UPDATE users SET pronouns=?, theme=?, deco=?, effect=?, plate=?, nstyle=?, banner=?, act=?, links=? WHERE id=?',
      L.pronouns, L.theme ? JSON.stringify(L.theme) : null, L.deco, L.effect, L.plate, L.nstyle ? JSON.stringify(L.nstyle) : null, banner, act,
      JSON.stringify(L.links.map(l => ({ t: l.t, v: l.v, ok: !!l.ok }))), id);
  },

  async demoAsset(id, owner, mime, name, make) {
    const f = this.one('SELECT id, mime, name, size, w, h, meta FROM files WHERE id=?', id);
    if (f) { const { meta, ...rest } = f; return { type: 'file', ...rest, ...(meta ? JSON.parse(meta) : {}) }; }
    const out = await make();
    const bytes = out.data || out;
    const meta = out.wave ? { wave: out.wave, dur: out.dur } : null;
    this.sql.exec('INSERT INTO files (id,owner,mime,name,size,w,h,chunks,created,meta) VALUES (?,?,?,?,?,?,?,?,?,?)', id, owner, mime, name, bytes.length, out.w || null, out.h || null, 1, Date.now(), meta ? JSON.stringify(meta) : null);
    this.sql.exec('INSERT INTO chunks (fid,idx,data) VALUES (?,?,?)', id, 0, bytes);
    return { type: 'file', id, mime, name, size: bytes.length, w: out.w || null, h: out.h || null, ...(meta || {}) };
  },

  async seedDemo(uid) {
    const P = {};
    for (const n of Object.keys(PEOPLE)) P[n] = this.demoUser(n);
    for (const n of Object.keys(PEOPLE)) await this.demoLook(n, P[n]);
    const { mila, theo, jun, nova, pia } = P;
    const now = Date.now();
    let seq = 0;
    const at = (t) => (Math.floor(t) * 1024 + (seq++ % 1024)).toString(36).padStart(11, '0');
    const H = 3600000, M = 60000;

    const notes = await this.demoAsset('demonotes01', mila, 'image/png', 'notes.png', async () => ({ data: await notesImage(), w: 560, h: 400 }));
    const desk = await this.demoAsset('demodesk001', mila, 'image/png', 'desk.png', async () => ({ data: await deskImage(), w: 560, h: 400 }));
    const sched = await this.demoAsset('demosched01', theo, 'image/png', 'sleep-schedule.png', async () => ({ data: await scheduleImage(), w: 480, h: 320 }));
    const voice = await this.demoAsset('demohum0001', theo, 'audio/wav', 'voice-message.wav', async () => hum());

    const sid = at(now - 30 * H);
    this.sql.exec('INSERT INTO servers (id,name,icon,owner,created) VALUES (?,?,?,?,?)', sid, 'Night Shift', null, uid, now - 30 * H);
    for (const m of [uid, mila, theo, jun]) this.sql.exec('INSERT INTO members (sid,uid,joined) VALUES (?,?,?)', sid, m, now - 30 * H);
    const DEF = 'view,createInvite,changeNick,send,sendThreads,createThreads,embed,attach,react,externalEmoji,readHistory,polls,voiceMsgs,commands,connect,speak,video,vad,soundboard,createEvents';
    this.sql.exec("INSERT INTO roles (id,sid,name,pos,perms) VALUES (?,?,'@everyone',0,?)", sid, sid, DEF);
    const role = (name, pos, color, color2, perms, hoist, who) => {
      const id = at(now - 30 * H);
      this.sql.exec('INSERT INTO roles (id,sid,name,color,color2,pos,perms,hoist,ment) VALUES (?,?,?,?,?,?,?,?,1)', id, sid, name, color, color2, pos, perms, hoist ? 1 : 0);
      for (const u of who) this.sql.exec('INSERT INTO mroles (sid,uid,rid) VALUES (?,?,?)', sid, u, id);
      return id;
    };
    const modsRole = role('mods', 3, '#34c06b', null, 'manageMessages,manageThreads,kick,ban,timeout,manageNicks,mentionEveryone,manageEvents,viewAudit', true, [theo]);
    role('night owls', 2, '#ff5a36', '#f59e0b', '', true, [mila, theo, uid]);
    role('lab rats', 1, '#3b82f6', '#22d3ee', '', false, [jun]);
    this.sql.exec("UPDATE servers SET descr=?, tag='NITE', tagcolor='#ff5a36', welcome=? WHERE id=?", 'chem final survival club. 4am quizzes, bad coffee, good notes.',
      JSON.stringify({ descr: 'Where the 4am quiz happens.', items: [] }), sid);
    const chan = (kind, name, pos, topic = '', cat = null) => { const id = at(now - 30 * H); this.sql.exec('INSERT INTO channels (id,sid,kind,name,topic,pos,cat) VALUES (?,?,?,?,?,?,?)', id, sid, kind, name, topic, pos, cat); return id; };
    const catInfo = chan('category', 'Info', 0);
    const announce = chan('news', 'announcements', 1, 'Important stuff only', catInfo);
    const catStudy = chan('category', 'Study', 2);
    const general = chan('text', 'general', 3, 'chem final survival', catStudy);
    const help = chan('text', 'homework-help', 4, 'Ask anything. Show your work.', catStudy);
    const forum = chan('forum', 'questions', 5, 'One question per post. Tag the chapter. Mark it solved when it is.', catStudy);
    const clips = chan('text', 'clips', 6, '', catStudy);
    const catVoice = chan('category', 'Voice', 7);
    chan('voice', 'Lounge', 8, '', catVoice);
    const studyRoom = chan('voice', 'Study room', 9, '', catVoice);
    const townHall = chan('stage', 'Town hall', 10, 'Finals AMA: ask Theo anything', catVoice);
    for (const m of [P.nova, P.pia, P.ozzy, P.lux, P.ren]) this.sql.exec('INSERT OR IGNORE INTO members (sid,uid,joined) VALUES (?,?,?)', sid, m, now - 20 * H);
    // people already hanging out in voice (shown, never connected to)
    const ghost = (ch, u, st) => this.sql.exec('INSERT OR REPLACE INTO ghosts (ch,uid,state) VALUES (?,?,?)', ch, u, JSON.stringify({ muted: false, deaf: false, video: false, screen: false, since: now - 40 * M, smute: false, sdeaf: false, suppress: false, hand: null, dev: 'desktop', ptt: false, ...st }));
    ghost(studyRoom, mila, {});
    ghost(studyRoom, jun, { muted: true, dev: 'mobile' });
    this.sql.exec('UPDATE channels SET vstatus=? WHERE id=?', 'ch. 9 kinetics, no talking about ch. 10', studyRoom);
    ghost(townHall, theo, {});
    ghost(townHall, P.pia, {});
    ghost(townHall, P.nova, { suppress: true, muted: true, hand: now - 3 * M });
    ghost(townHall, P.ozzy, { suppress: true, muted: true, dev: 'mobile' });
    ghost(townHall, P.lux, { suppress: true, muted: true });
    ghost(townHall, P.ren, { suppress: true, muted: true, hand: now - M });
    this.sql.exec('INSERT OR REPLACE INTO acts (ch,kind,host,state,started) VALUES (?,?,?,?,?)', studyRoom, 'sketch', mila,
      JSON.stringify({ strokes: benzene().map(st => ({ ...st, u: st.u === 'jun' ? jun : mila })), bg: '#151517' }), now - 20 * M);
    // soundboard
    const snd = async (id, name, emoji, by, kind) => {
      const f = await this.demoAsset(id, by, 'audio/wav', name + '.wav', async () => clip(kind));
      this.sql.exec('INSERT OR IGNORE INTO sounds (id,sid,name,emoji,file,vol,creator) VALUES (?,?,?,?,?,?,?)', at(now - 10 * H), sid, name, emoji, f.id, 0.8, by);
    };
    await snd('demohorn001', 'airhorn', '📯', theo, 'horn');
    await snd('demobruh001', 'bruh', '😐', jun, 'bruh');
    await snd('demotromb01', 'sad trombone', '🎺', mila, 'trombone');
    const tags = [{ id: 'kin', name: 'kinetics', emoji: '⏱️' }, { id: 'gas', name: 'gases', emoji: '🎈' }, { id: 'eq', name: 'equilibrium', emoji: '⚖️' }, { id: 'ok', name: 'solved', emoji: '✅', mod: false }];
    this.sql.exec('UPDATE channels SET tags=? WHERE id=?', JSON.stringify(tags), forum);
    this.sql.exec('UPDATE servers SET welcome=? WHERE id=?', JSON.stringify({ descr: 'Where the 4am quiz happens.', items: [
      { ch: general, text: 'Say hi and complain about chem', emoji: '👋' }, { ch: forum, text: 'Stuck on something? Post it', emoji: '❓' }, { ch: announce, text: 'Test dates and room numbers', emoji: '📣' }] }), sid);
    // events
    const ev = (name, descr, start, end, ch, loc, who) => {
      const id = at(now - 5 * H);
      this.sql.exec('INSERT INTO events (id,sid,ch,name,descr,loc,start,end,creator) VALUES (?,?,?,?,?,?,?,?,?)', id, sid, ch, name, descr, loc, start, end, theo);
      for (const u of who) this.sql.exec('INSERT INTO rsvp (eid,uid) VALUES (?,?)', id, u);
    };
    ev('4am quiz', 'Everyone brings 10 questions from their chapter. Loser buys breakfast.', now + 2 * H, now + 3 * H, studyRoom, null, [theo, mila, jun]);
    ev('Chem final', 'Bring a calculator that isn\'t your phone.', now + 9 * H, now + 11 * H, null, 'Room 204', [theo, mila, jun, uid]);
    const say = (ch, who, t, body, extra = {}) => {
      const id = at(t);
      this.sql.exec('INSERT INTO messages (id,ch,author,body,reply,att,edited,kind,flags,embeds,poll,fwd,thread,pinned) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        id, ch, who, body, extra.reply || null, extra.att ? JSON.stringify(extra.att) : null, extra.edited || null, extra.kind || 'msg', extra.flags || 0,
        null, extra.poll ? JSON.stringify(extra.poll) : null, extra.fwd ? JSON.stringify(extra.fwd) : null, null, extra.pinned || null);
      this.sql.exec('UPDATE channels SET last=? WHERE id=? AND (last IS NULL OR last<?)', id, ch, id);
      return id;
    };
    const react = (mid, e, who, sup = 0) => { for (const w of who) this.sql.exec('INSERT OR IGNORE INTO reactions (mid,emoji,uid,super) VALUES (?,?,?,?)', mid, e, w, sup); };
    const toUnfurl = [];

    // #announcements
    const ann = say(announce, theo, now - 4 * H, '@everyone final is **tomorrow 8am**, room 204.\nbring a calculator that isn\'t your phone', { flags: F_EVERYONE });
    react(ann, '🫡', [mila, jun]);

    // #general, yesterday
    let t = now - 26 * H;
    say(general, theo, t, '', { kind: 'join' });
    say(general, jun, t += 4 * M, '', { kind: 'join' });
    say(general, mila, t += 2 * M, 'ok who made a server at 2am');
    say(general, theo, t += M, 'me. we needed somewhere that isn\'t the class gc');
    react(say(general, jun, t += M, 'the class gc has the teacher in it lol'), '😭', [mila, theo]);

    // #general, tonight
    t = now - 3 * H;
    say(general, mila, t, 'who is awake');
    say(general, theo, t += M, 'unfortunately');
    const a = say(general, jun, t += 2 * M, 'chem final is in **9 hours** and i just found out it covers ch 12');
    react(a, '💀', [mila], 1); react(a, '💀', [theo]);
    say(general, mila, t += M, 'ch 12 was literally on the review sheet jun');
    say(general, mila, t += 20000, '||i also did not read the review sheet||');
    const plan = say(general, theo, t += 3 * M, '## game plan\n1. split ch 10–13 four ways\n2. everyone writes a one-page summary\n3. quiz each other at 4\n-# if you fall asleep you\'re buying breakfast', { pinned: now - 2.5 * H });
    react(plan, '🔥', [mila, jun]);
    say(general, theo, t += 20000, plan, { kind: 'pin' });
    const poll = say(general, mila, t += 4 * M, '', { poll: { q: 'when are we actually sleeping', a: [{ text: 'after the summaries', emoji: '😴' }, { text: '4am', emoji: '🌙' }, { text: '6am', emoji: '☀️' }, { text: 'sleep is a myth', emoji: '💀' }], end: now + 5 * H, multi: false } });
    for (const [aid, who] of [[0, theo], [3, jun], [3, mila]]) this.sql.exec('INSERT INTO votes (mid,aid,uid) VALUES (?,?,?)', poll, aid, who);
    toUnfurl.push(say(general, jun, t += 6 * M, 'this got me through midterms https://www.youtube.com/watch?v=jfKfPfyJRdk'));
    const split = say(general, theo, t += 5 * M, 'voice in 10? we can split the chapters');
    react(split, '👍', [mila, jun]);
    // thread off that message
    const th = at(t + 30000);
    this.sql.exec("INSERT INTO channels (id,sid,kind,name,parent,pmid,owner,pos) VALUES (?,?,'thread',?,?,?,?,0)", th, sid, 'chapter split', general, split, theo);
    this.sql.exec('UPDATE messages SET thread=? WHERE id=?', th, split);
    say(general, theo, t += 30000, th, { kind: 'thread' });
    let tt = t;
    say(th, theo, tt += 20000, 'mila: ch 10 (gases)\ntheo: ch 11 (solutions)\njun: ch 12 (kinetics) since you\'re so excited about it');
    say(th, jun, tt += M, 'fair');
    say(th, mila, tt += M, 'i\'ll take 13 too, equilibrium is easy');
    react(say(th, theo, tt += M, `<@${uid}> want to take ch 11 with me?`), '👀', [mila]);
    say(general, mila, t += 8 * M, 'my notes so far + the view from my desk', { att: [{ ...notes, alt: 'Handwritten notes on lined paper' }, { ...desk, alt: 'A laptop and a mug on a desk at night' }] });
    const final = Math.floor((now + 9 * H) / 1000);
    say(general, jun, t += 3 * M, `final starts <t:${final}:R>, <t:${final}:t> sharp`);
    const hummed = say(general, theo, t += 6 * M, '', { att: [voice], flags: F_VOICE });
    react(hummed, '🎵', [mila]);
    react(say(general, jun, t += M, 'theo humming at 2am should be illegal', { reply: hummed }), '😭', [mila, theo]);
    say(general, mila, t += 2 * M, 'ok focusing now. phones down', { edited: t + 40000 });

    // #homework-help
    let th2 = now - 5 * H;
    const code = say(help, mila, th2, 'activation energy from two rate constants:\n```py\nimport math\nk1, k2 = 0.012, 0.048   # 1/s\nT1, T2 = 298, 318       # K\nEa = 8.314 * math.log(k2 / k1) / (1/T1 - 1/T2)\nprint(f"Ea = {Ea / 1000:.1f} kJ/mol")\n```');
    react(code, '🧠', [jun, theo]);
    say(help, jun, th2 += 3 * M, 'wait why is it `1/T1 - 1/T2` and not the other way');
    say(help, theo, th2 += 2 * M, 'k2 > k1 so the log is positive, and 1/T1 > 1/T2 so that\'s positive too. flip both and you get the same answer');
    toUnfurl.push(say(help, jun, th2 += 2 * M, 'found the page for it https://en.wikipedia.org/wiki/Arrhenius_equation'));
    say(help, mila, th2 += 4 * M, '> rate roughly doubles every 10 °C\nthat\'s the rule of thumb they always put on the test');
    say(help, uid === mila ? theo : mila, th2 += M, '- **zero order**: [A] vs t is linear\n- **first order**: ln[A] vs t is linear\n- **second order**: 1/[A] vs t is linear');

    // forum posts
    const post = (title, who, t0, body, ptags, replies) => {
      const tid = at(t0);
      this.sql.exec("INSERT INTO channels (id,sid,kind,name,parent,owner,pos,ptags) VALUES (?,?,'thread',?,?,?,0,?)", tid, sid, title, forum, who, JSON.stringify(ptags));
      let tt0 = t0;
      const first = say(tid, who, tt0, body);
      for (const [rw, rb] of replies) say(tid, rw, tt0 += 4 * M, rb);
      this.sql.exec('UPDATE channels SET last=(SELECT MAX(id) FROM messages WHERE ch=?) WHERE id=?', tid, tid);
      return first;
    };
    react(post('why does a catalyst not change K?', jun, now - 4 * H, 'it speeds up the reaction but the equilibrium constant stays the same?? how', ['eq', 'ok'],
      [[mila, 'it lowers the barrier for the forward AND reverse reaction by the same amount, so both rates speed up equally'], [theo, 'yeah, same end point, you just get there faster'], [jun, 'ohhh ok that makes sense. marking solved']]), '✅', [mila]);
    post('half-life of a second order reaction?', mila, now - 90 * M, 'is it 1/(k[A]0)? it depends on concentration right', ['kin'],
      [[theo, 'yep. first order is the only one where it doesn\'t depend on [A]0']]);
    post('ideal gas law with units that aren\'t evil', theo, now - 26 * H, 'R = 0.08206 L·atm/(mol·K) if you keep everything in atm and liters. 8.314 is for joules', ['gas'], []);
    this.sql.exec('UPDATE channels SET last=(SELECT MAX(last) FROM channels WHERE parent=?) WHERE id=?', forum, forum);

    // forward + silent + ping back in #general
    const fwdSrc = this.one('SELECT * FROM messages WHERE id=?', code);
    say(general, jun, t += 3 * M, 'putting this here so i stop losing it', { fwd: { ch: help, sid, id: code, author: mila, body: fwdSrc.body, att: [], at: now - 5 * H, flags: 0 } });
    say(general, theo, t += 2 * M, 'going quiet for a bit, ping me if the quiz starts', { flags: F_SILENT });
    say(general, theo, t += 4 * M, `<@${uid}> you in? we saved you ch 11`);

    // #clips
    say(clips, theo, now - 22 * H, 'saved this for the group chat archive');
    react(say(clips, theo, now - 2 * H, 'my sleep schedule this week. do not look', { att: [{ ...sched, spoiler: true, alt: 'Bar chart of hours slept per night' }] }), '💀', [mila, jun]);

    // reads: announcements + help are read, the rest is new
    for (const ch of [help]) { const l = this.one('SELECT last FROM channels WHERE id=?', ch).last; this.sql.exec('INSERT OR REPLACE INTO reads (uid,ch,last) VALUES (?,?,?)', uid, ch, l); }

    // DM with Mila
    const dm = at(now - 3.5 * H);
    this.sql.exec("INSERT INTO channels (id,sid,kind) VALUES (?,NULL,'dm')", dm);
    this.sql.exec('INSERT INTO dm_members (ch,uid,accepted) VALUES (?,?,1)', dm, uid);
    this.sql.exec('INSERT INTO dm_members (ch,uid,accepted) VALUES (?,?,1)', dm, mila);
    let td = now - 40 * M;
    say(dm, mila, td, 'hey! welcome to Suspense');
    say(dm, mila, td += 20000, 'this is a dm. reply and i\'ll answer, or call me from the top right');
    say(dm, mila, td += 20000, 'right-click any message to see everything you can do with it');
    // things from other apps: a chat theme, an effect, live location, a check-in
    this.sql.exec("UPDATE channels SET theme='dusk' WHERE id=?", dm);
    say(dm, mila, td += 30000, 'dusk', { kind: 'theme' });
    const fx = say(dm, mila, td += 20000, 'WE GOT A 94 ON THE LAB');
    this.sql.exec("UPDATE messages SET fx='confetti' WHERE id=?", fx);
    const loc = say(dm, mila, td += 4 * M, '');
    this.sql.exec('UPDATE messages SET loc=? WHERE id=?', JSON.stringify({ lat: 37.33548, lng: -121.88514, acc: 14, until: now + 50 * M }), loc);
    say(dm, mila, td += 20000, 'walking to the library, sharing my location till i get there');
    const ciId = at(td);
    const ciMid = say(dm, mila, td += 20000, JSON.stringify({ id: ciId, state: 'done', due: td + 30 * M, note: 'walking home after practice' }), { kind: 'checkin' });
    this.sql.exec("INSERT INTO checkins (id,uid,ch,mid,due,note,state) VALUES (?,?,?,?,?,?,'done')", ciId, mila, dm, ciMid, td + 30 * M, 'walking home after practice');

    // group
    const grp = at(now - 6 * H);
    this.sql.exec("INSERT INTO channels (id,sid,kind,owner,name) VALUES (?,NULL,'dm',?,?)", grp, theo, 'night owls');
    for (const m of [theo, uid, mila, jun]) this.sql.exec('INSERT INTO dm_members (ch,uid,accepted) VALUES (?,?,1)', grp, m);
    let tg = now - 6 * H;
    say(grp, theo, tg, 'night owls', { kind: 'rename' });
    // disappearing messages in the group chat (only new messages vanish)
    this.sql.exec('UPDATE channels SET ttl=86400 WHERE id=?', grp);
    say(grp, theo, tg += M, 'made a group for the 4am quiz');
    say(grp, jun, tg += 2 * M, 'why does the group not have a picture');
    react(say(grp, mila, tg += M, 'because theo has no taste'), '💀', [jun], 1);
    say(grp, theo, tg += 30 * M, 'quiz questions are in #general, go vote on the poll');
    say(grp, mila, tg += 5 * M, '86400', { kind: 'ttl' });
    say(grp, mila, tg += M, 'turned on disappearing messages so theo stops screenshotting my wrong answers');
    this.sql.exec("UPDATE channels SET theme='grape' WHERE id=?", grp);
    this.sql.exec('INSERT INTO canvases (ch,body,rev,by,at) VALUES (?,?,?,?,?)', grp,
      '# 4am quiz plan\n\nEveryone brings 10 questions from their chapter.\n\n- [x] book room 204\n- [x] theo: ch 9 kinetics\n- [ ] mila: ch 10 equilibrium\n- [ ] jun: ch 11 acids and bases\n- [ ] someone bring snacks (not theo)\n\n**Loser buys breakfast.**', 4, mila, now - 2 * H);
    say(grp, jun, tg += 3 * M, 'put the plan in the canvas, top right');

    // stories from friends (24 h)
    const story = (who, ago, kind, body, bg, file) => this.sql.exec('INSERT INTO stories (id,uid,kind,file,body,bg,at,expires) VALUES (?,?,?,?,?,?,?,?)', at(now - ago), who, kind, file || null, body, bg || null, now - ago, now - ago + 24 * H);
    story(mila, 5 * H, 'text', 'library closes at 11. we are NOT leaving', 'dusk');
    story(mila, 2 * H, 'text', 'update: they kicked us out', 'ember');
    story(theo, 3 * H, 'photo', 'proof i slept 4 hours all week', null, sched);
    story(jun, 70 * M, 'text', 'if anyone has a TI-84 i will pay you in snacks', 'ocean');

    // the guest's own quick replies and labels, so the settings aren't empty
    const setP = (k, v) => this.sql.exec('INSERT OR REPLACE INTO prefs (uid,k,v) VALUES (?,?,?)', uid, k, JSON.stringify(v));
    setP('quick', [{ k: 'omw', t: 'on my way, 10 min' }, { k: 'brb', t: 'brb, studying' }]);
    setP('labels', { defs: [{ id: 'study', name: 'Study', color: '#3b82f6' }, { id: 'close', name: 'Close friends', color: '#ec4899' }], map: { [grp]: ['study'], [dm]: ['close'] } });

    // a message request from a stranger
    const req = at(now - 25 * M);
    this.sql.exec("INSERT INTO channels (id,sid,kind) VALUES (?,NULL,'dm')", req);
    this.sql.exec('INSERT INTO dm_members (ch,uid,accepted) VALUES (?,?,1)', req, pia);
    this.sql.exec('INSERT INTO dm_members (ch,uid,accepted) VALUES (?,?,0)', req, uid);
    say(req, pia, now - 25 * M, 'hey, are you in 3rd period chem? i think i found your notes in the library');

    // friends + a pending request
    for (const f of [mila, theo, jun]) {
      this.sql.exec("INSERT OR REPLACE INTO relations (a,b,state,at) VALUES (?,?,'friend',?)", uid, f, now);
      this.sql.exec("INSERT OR REPLACE INTO relations (a,b,state,at) VALUES (?,?,'friend',?)", f, uid, now);
    }
    this.sql.exec("INSERT OR REPLACE INTO relations (a,b,state,at) VALUES (?,?,'in',?)", uid, nova, now);
    this.sql.exec("INSERT OR REPLACE INTO relations (a,b,state,at) VALUES (?,?,'out',?)", nova, uid, now);

    // ---------- moderation showcase ----------
    const modlog = chan('text', 'mod-log', 9, 'AutoMod alerts and reports land here', catInfo);
    this.sql.exec('UPDATE channels SET ow=? WHERE id=?', JSON.stringify([{ t: 'role', id: sid, allow: '', deny: 'view' }, { t: 'role', id: modsRole, allow: 'view', deny: '' }]), modlog);
    const nitro = P.freenitro;
    const audit = (tm, actor, action, target, extra) => this.sql.exec('INSERT INTO audit (id,sid,actor,action,target,extra) VALUES (?,?,?,?,?,?)', at(tm), sid, actor, action, target, extra ? JSON.stringify(extra) : null);
    const rule = (tm, name, kind, cfg, acts, enabled = 1) => { this.sql.exec('INSERT INTO automod (id,sid,name,kind,cfg,acts,exempt,enabled) VALUES (?,?,?,?,?,?,?,?)', at(tm), sid, name, kind, JSON.stringify(cfg), JSON.stringify(acts), JSON.stringify({ roles: [modsRole], channels: [] }), enabled); audit(tm, uid, 'automod.create', null, { name }); };
    rule(now - 29 * H, 'No answer keys', 'keyword', { words: ['answer key', '*answerkey*', 'leaked final'], regex: [], allow: [] }, { block: true, msg: 'Answer keys get you banned. Study instead.', alert: modlog, timeout: 0 });
    rule(now - 29 * H, 'Scam links', 'keyword', { words: ['*free nitro*', '*nitro giveaway*', '*steamcommunity.ru*'], regex: [], allow: [] }, { block: true, msg: null, alert: modlog, timeout: 86400 });
    rule(now - 29 * H, 'Mention spam', 'mentions', { limit: 5 }, { block: true, msg: null, alert: modlog, timeout: 600 });
    rule(now - 29 * H, 'Caps lock', 'caps', { limit: 15 }, { block: false, msg: null, alert: modlog, timeout: 0 });
    rule(now - 29 * H, 'Name filter', 'names', { words: ['*nitro*', '*giveaway*'], regex: [], allow: [] }, { block: true, msg: null, alert: modlog, timeout: 0 });
    this.sql.exec('UPDATE servers SET verify=2, raid=? WHERE id=?', JSON.stringify({ on: true, joins: 10, secs: 10, minAge: 0, avatar: false, alert: modlog, lockMins: 30 }), sid);
    audit(now - 29 * H, uid, 'server.safety', null, { keys: ['verify', 'raid'] });
    audit(now - 28 * H, theo, 'channel.create', modlog, { name: 'mod-log', kind: 'text' });
    // the scam bot: blocked, then banned
    say(modlog, nitro, now - 20 * H, JSON.stringify({ uid: nitro, rule: 'Scam links', ch: general, hit: 'free nitro', body: 'FREE NITRO for everyone who joins in the next hour 🎁 steamcommunity.ru/gift', blocked: true, tout: 86400 }), { kind: 'automod' });
    audit(now - 20 * H, nitro, 'automod.block', nitro, { rule: 'Scam links', ch: general, hit: 'free nitro' });
    audit(now - 20 * H + 2 * M, theo, 'member.ban', nitro, { reason: 'scam links in #general', purged: 3 });
    this.sql.exec('INSERT OR REPLACE INTO bans (sid,uid,by,reason,at) VALUES (?,?,?,?,?)', sid, nitro, theo, 'scam links in #general', now - 20 * H + 2 * M);
    // a warning, a timeout, a flagged caps rant
    this.sql.exec('INSERT INTO warns (id,sid,uid,by,reason,at) VALUES (?,?,?,?,?,?)', at(now - 2 * H), sid, P.ozzy, theo, 'airhorn during the AMA', now - 2 * H);
    audit(now - 2 * H, theo, 'member.warn', P.ozzy, { reason: 'airhorn during the AMA' });
    say(modlog, P.lux, now - 95 * M, JSON.stringify({ uid: P.lux, rule: 'Caps lock', ch: general, hit: 'too many capitals', body: 'WHY DOES CH 12 EXIST WHO ASKED FOR THIS', blocked: false, tout: 0 }), { kind: 'automod' });
    audit(now - 95 * M, P.lux, 'automod.flag', P.lux, { rule: 'Caps lock', ch: general, hit: 'too many capitals' });
    const tout = now + 47 * M;
    this.sql.exec('UPDATE members SET tout=? WHERE sid=? AND uid=?', tout, sid, P.ren);
    audit(now - 13 * M, theo, 'member.timeout', P.ren, { until: tout, reason: 'soundboard spam in Town hall' });
    audit(now - 3 * H + 5 * M, mila, 'message.pin', theo, { ch: general, name: 'general' });
    audit(now - 6 * H, theo, 'role.update', modsRole, { name: 'mods', keys: ['perms'] });
    // an open report on a sketchy message, and one already handled
    const leak = say(general, P.lux, now - 50 * M, 'q14 on the final is C. trust me, my cousin took it last year');
    this.sql.exec('INSERT INTO reports (id,sid,by,kind,target,ch,snap,reason,note) VALUES (?,?,?,?,?,?,?,?,?)', at(now - 40 * M), sid, P.pia, 'msg', leak, general,
      JSON.stringify({ author: P.lux, body: 'q14 on the final is C. trust me, my cousin took it last year', att: [], at: now - 50 * M }), 'other', 'pretty sure this counts as a leaked answer');
    this.sql.exec("INSERT INTO reports (id,sid,by,kind,target,ch,snap,reason,note,state,handler,done) VALUES (?,?,?,?,?,?,?,?,?,'resolved',?,?)", at(now - 21 * H), sid, mila, 'user', nitro, null, null, 'scam', 'sent me a "gift" link in DMs', theo, now - 20 * H);

    // ---------- apps, bots, webhooks and built-in tools ----------
    this.ensureSystemApp();
    const BOT = this.ensureDemoBot();
    const sayApp = (ch, who, t, body, x = {}) => {
      const id = at(t);
      this.sql.exec('INSERT INTO messages (id,ch,author,body,kind,flags,embeds,comps,meta) VALUES (?,?,?,?,?,?,?,?,?)', id, ch, who, body, 'msg', x.flags || 0,
        x.embeds ? JSON.stringify(x.embeds) : null, x.comps ? JSON.stringify(x.comps) : null, x.meta ? JSON.stringify(x.meta) : null);
      this.sql.exec('UPDATE channels SET last=? WHERE id=? AND (last IS NULL OR last<?)', id, ch, id);
      return id;
    };
    // Pomo, a study timer bot Theo added
    this.sql.exec('INSERT INTO members (sid,uid,joined,onboarded) VALUES (?,?,?,1)', sid, BOT.bot, now - 26 * H);
    const pomoRole = at(now - 26 * H);
    this.sql.exec('INSERT INTO roles (id,sid,name,color,pos,perms,managed) VALUES (?,?,?,?,?,?,?)', pomoRole, sid, 'Pomo', '#e8556d', 1, 'view,send,embed,react,readHistory,connect,speak', BOT.id);
    this.sql.exec('INSERT INTO mroles (sid,uid,rid) VALUES (?,?,?)', sid, BOT.bot, pomoRole);
    this.sql.exec("INSERT OR REPLACE INTO installs (app,sid,uid,by,role,at) VALUES (?,?,'',?,?,?)", BOT.id, sid, theo, pomoRole, now - 26 * H);
    audit(now - 26 * H, theo, 'app.add', BOT.bot, { name: 'Pomo', perms: ['view', 'send', 'embed'] });
    // channels the tools use
    const roles = chan('text', 'roles', 3.5, 'Grab your roles', catInfo);
    const starboard = chan('text', 'starboard', 9.5, 'The best of Night Shift', catStudy);
    // an end-to-end encrypted channel: only members' devices can read new messages
    const vault = chan('text', 'vault', 9.7, 'Answer keys go here. Encrypted, so not even the server can peek.', catStudy);
    this.sql.exec('UPDATE channels SET e2e=1 WHERE id=?', vault);
    say(vault, theo, now - 20 * H, '1', { kind: 'e2e' });
    const hub = chan('voice', '➕ Join to create', 11, '', catVoice);
    const members = chan('voice', 'Members: 9', -1, '');
    this.sql.exec('UPDATE channels SET ow=? WHERE id=?', JSON.stringify([{ t: 'role', id: sid, allow: 'view', deny: 'connect' }]), members);
    const tool = (k, cfg) => this.sql.exec('INSERT OR REPLACE INTO tools (sid,k,cfg,on_) VALUES (?,?,?,1)', sid, k, JSON.stringify(cfg));
    const owls = this.one("SELECT id FROM roles WHERE sid=? AND name='night owls'", sid).id;
    const rats = this.one("SELECT id FROM roles WHERE sid=? AND name='lab rats'", sid).id;
    const bio = role('bio', 0.5, '#22c55e', null, '', false, [P.nova]);
    const phys = role('physics', 0.4, '#a855f7', null, '', false, [jun]);
    const regular = role('regular', 0.6, '#f5a524', null, '', false, [mila, theo]);
    tool('welcome', { ch: general, msg: 'Welcome {user}! Grab roles in <#' + roles + '> and say hi 👋', card: true, roles: [], dm: null, leave: false });
    tool('leveling', { announce: 'here', msg: 'GG {user}, you reached level {level}!', noxp: [modlog], rewards: [{ level: 5, role: regular }] });
    tool('starboard', { ch: starboard, emoji: '⭐', min: 3, self: false });
    tool('logging', { ch: modlog, cats: { msgs: true, members: true, roles: true, channels: true, server: true, mod: true, voice: false } });
    tool('economy', { name: 'beans', emoji: '☕', daily: 100, shop: [{ id: 'owl', name: 'night owls role', price: 500, role: owls, descr: 'Show off your 4am energy' }, { id: 'rat', name: 'lab rats role', price: 300, role: rats, descr: '' }, { id: 'coffee', name: 'Virtual coffee', price: 25, role: null, descr: 'Does nothing. Feels good.' }] });
    tool('autoreply', { items: [{ trigger: 'good morning', match: 'contains', reply: 'morning {user} ☀️ final is tomorrow, don\'t panic', react: null }, { trigger: 'is the final', match: 'starts', reply: 'Room 204, 8am. Bring a real calculator.', react: '📍' }] });
    tool('suggestions', { ch: null });
    tool('voicehub', { hub, name: '{user}\'s room' });
    tool('counters', { items: [{ ch: members, kind: 'humans', fmt: 'Members: {n}' }] });
    tool('fun', {});
    this.sql.exec("INSERT OR REPLACE INTO tags (sid,name,body,by,uses) VALUES (?,?,?,?,?), (?,?,?,?,?)", sid, 'rules', '1. No leaked answers\n2. Show your work\n3. Be nice at 4am', theo, 12, sid, 'formulas', '**PV = nRT** · **ΔG = ΔH − TΔS** · **k = Ae^(−Ea/RT)**', mila, 31);
    for (const [u, lvl, xp, msgs] of [[mila, 9, 340, 812], [theo, 8, 120, 744], [jun, 6, 410, 506], [P.nova, 4, 90, 233], [uid, 1, 60, 14], [P.pia, 3, 210, 150], [P.ozzy, 2, 40, 77]])
      this.sql.exec('INSERT OR REPLACE INTO xp (sid,uid,xp,lvl,last,msgs) VALUES (?,?,?,?,0,?)', sid, u, xp, lvl, msgs);
    for (const [u, bal] of [[mila, 2140], [theo, 1310], [jun, 880], [P.nova, 420], [uid, 150]]) this.sql.exec('INSERT OR REPLACE INTO wallet (sid,uid,bal) VALUES (?,?,?)', sid, u, bal);
    // #roles: a button role menu and the ticket button
    const panelId = at(now - 25 * H);
    const prole = [{ role: bio, emoji: '🧬', label: 'Bio' }, { role: phys, emoji: '🧲', label: 'Physics' }, { role: rats, emoji: '🧪', label: 'Lab rats' }];
    const pview = this.panelView({ id: panelId, mode: 'buttons', title: 'What else are you cramming?', descr: 'Click to add or remove. You\'ll get pinged for study sessions in that subject.', roles: JSON.stringify(prole), single: 0 });
    const pmid = sayApp(roles, 'suspensebot', now - 25 * H, '', { embeds: pview.embeds, comps: pview.comps, meta: { app: 'suspense' } });
    this.sql.exec('INSERT INTO panels (id,sid,ch,mid,mode,title,descr,roles,single) VALUES (?,?,?,?,?,?,?,?,0)', panelId, sid, roles, pmid, 'buttons', 'What else are you cramming?', 'Click to add or remove.', JSON.stringify(prole));
    tool('tickets', { cat: null, staff: [modsRole], log: modlog, msg: 'Something wrong? Open a ticket and the mods will help you privately.', n: 3 });
    sayApp(roles, 'suspensebot', now - 25 * H + 1000, '', { meta: { app: 'suspense' }, embeds: [{ type: 'rich', title: 'Need a mod?', desc: 'Something wrong? Open a ticket and the mods will help you privately.', color: '#5b8def' }],
      comps: [{ type: 'row', items: [{ type: 'button', style: 'primary', label: 'Open a ticket', emoji: '🎫', id: 'tk:open' }] }] });
    // a webhook that posts the study calendar
    const hookId = 'w' + at(now - 24 * H).slice(1);
    this.sql.exec('INSERT INTO webhooks (id,sid,ch,name,avatar,token,by,created) VALUES (?,?,?,?,?,?,?,?)', hookId, sid, announce, 'Study Calendar', null, crypto.randomUUID().replace(/-/g, ''), theo, now - 24 * H);
    sayApp(announce, hookId, now - 3 * H, '', { meta: { as: { name: 'Study Calendar', avatar: null, hook: true } }, embeds: [{ type: 'rich', title: '📅 Tomorrow', color: '#34c06b', fields: [{ name: 'Chem final', value: '8:00 am · Room 204', inline: true }, { name: '4am quiz', value: 'Study room · voice', inline: true }], footer: { text: 'Posted automatically' } }] });
    // #general: the tools in action
    const welcomeNova = sayApp(general, 'suspensebot', now - 20 * H, `Welcome <@${P.nova}>! Grab roles in <#${roles}> and say hi 👋`, { meta: { app: 'suspense' }, embeds: [{ type: 'rich', card: 'welcome', data: { uid: P.nova, n: 5, sid } }] });
    react(welcomeNova, '👋', [mila, theo]);
    sayApp(general, 'suspensebot', now - 44 * M, '', { meta: { app: 'suspense', iact: { name: '/rank', uid: mila } }, embeds: [{ type: 'rich', card: 'rank', data: { uid: mila, level: 9, xp: 340, need: 5 * 81 + 450 + 100, rank: 1, msgs: 812 } }] });
    say(general, jun, now - 43 * M, 'mila has no life confirmed');
    sayApp(general, 'suspensebot', now - 42 * M, `GG <@${jun}>, you reached level 6!`, { meta: { app: 'suspense' } });
    const tv = sayApp(general, 'suspensebot', now - 38 * M, '', { meta: { app: 'suspense', iact: { name: '/trivia', uid: theo } }, embeds: [{ type: 'rich', title: 'What is the pH of pure water?', color: '#34c06b', desc: 'Correct · ☕ +25' }],
      comps: [{ type: 'row', items: ['7', '0', '14', '5'].map((t, i) => ({ type: 'button', style: i === 0 ? 'success' : 'secondary', label: t, id: 'tv:x:' + i, disabled: true })) }] });
    react(tv, '🧠', [mila]);
    const gid = at(now - 36 * M);
    this.sql.exec('INSERT INTO giveaways (id,sid,ch,prize,winners,ends,host,role) VALUES (?,?,?,?,?,?,?,NULL)', gid, sid, general, 'Theo\'s annotated ch. 9 notes', 1, now + 20 * H, theo);
    for (const u of [mila, jun, P.nova, P.pia]) this.sql.exec('INSERT INTO gentries (gid,uid) VALUES (?,?)', gid, u);
    const gv = this.gwView(gid);
    const gmid = sayApp(general, 'suspensebot', now - 36 * M, '', { meta: { app: 'suspense', iact: { name: '/giveaway', uid: theo } }, embeds: gv.embeds, comps: gv.comps });
    this.sql.exec('UPDATE giveaways SET mid=? WHERE id=?', gmid, gid);
    this.armAlarm();
    const sg = { uid: jun, text: 'Can we get a #memes channel so general stops being 60% memes', up: [mila, P.nova, P.ozzy], down: [theo], state: null };
    const sgid = sayApp(general, 'suspensebot', now - 30 * M, '', { meta: { app: 'suspense', iact: { name: '/suggest', uid: jun } }, ...this.suggestView(sg) });
    this.sql.exec('INSERT INTO tstate (id,kind,data,at) VALUES (?,?,?,?)', sgid, 'sugg', JSON.stringify(sg), now - 30 * M);
    const focusEnds = now + 14 * M;
    sayApp(general, BOT.bot, now - 11 * M, '', { meta: { app: BOT.id, iact: { name: '/focus', uid: theo } }, embeds: [{ type: 'rich', author: { name: 'Focus session' }, title: '25 minutes · kinetics', desc: `Ends <t:${Math.floor(focusEnds / 1000)}:R>. Phones face down.`, color: '#e8556d', footer: { text: '3 people focusing' } }],
      comps: [{ type: 'row', items: [{ type: 'button', style: 'primary', label: 'Join · 3', emoji: '🍅', id: 'pomo:join' }, { type: 'button', style: 'secondary', label: 'Quiz me', id: 'pomo:quiz' }] }] });
    // #starboard
    const starred = say(general, P.ozzy, now - 7 * H, 'my calculator just said "MATH ERROR" which honestly is the most relatable thing it\'s ever done');
    react(starred, '⭐', [mila, theo, jun, P.nova]);
    react(starred, '😂', [mila, P.pia]);
    const sp = sayApp(starboard, 'suspensebot', now - 6 * H, `⭐ **4** <#${general}>`, { meta: { app: 'suspense' }, embeds: [{ type: 'rich', card: 'star', data: { uid: P.ozzy, body: 'my calculator just said "MATH ERROR" which honestly is the most relatable thing it\'s ever done', image: null, ch: general, sid, mid: starred, at: now - 7 * H } }] });
    this.sql.exec('INSERT OR REPLACE INTO stars (mid,sid,post,n) VALUES (?,?,?,4)', starred, sid, sp);
    // a log entry
    sayApp(modlog, 'suspensebot', now - 2 * H, '', { flags: F_SILENT, meta: { app: 'suspense' }, embeds: [{ type: 'rich', title: 'Message edited', desc: `<@${jun}> in <#${general}>`, color: '#5b8def', fields: [{ name: 'Before', value: 'the rate constant has units of M/s always' }, { name: 'After', value: 'the rate constant\'s units depend on the order' }], ts: now - 2 * H }] });

    // a saved message whose reminder pops 90 seconds in
    this.sql.exec('INSERT OR REPLACE INTO saved (uid,mid,at,remind,fired) VALUES (?,?,?,?,0)', uid, plan, now, now + 90000);
    this.armAlarm();

    for (const id of toUnfurl) this.ctx.waitUntil(this.unfurl(id).catch(() => {}));
    this.seedPublic(P, { notes, desk, sched });
  },

  // A few shared, discoverable servers so Explore has something in it. Made once.
  seedPublic(P, img) {
    const { mila, theo, jun, nova, pia } = P;
    const now = Date.now(), H = 3600000;
    let seq = 0;
    const at = (t) => (Math.floor(t) * 1024 + (seq++ % 1024)).toString(36).padStart(11, '0');
    const DEF = 'view,createInvite,changeNick,send,sendThreads,createThreads,embed,attach,react,externalEmoji,readHistory,polls,voiceMsgs,commands,connect,speak,video,vad,soundboard,createEvents';
    const defs = [
      { id: 'publounge01', name: 'Suspense Lounge', descr: 'The front porch of the whole app. Say hi, find people, break things.', tag: 'LNGE', color: '#6366f1', banner: img.desk, owner: nova, people: [nova, mila, theo, jun, pia],
        chat: [[nova, 'welcome in. this is where everyone lands first'], [pia, 'is there a dark mode'], [theo, 'it is literally dark right now'], [pia, 'oh'], [mila, 'roles have gradients btw. go look at the member list']] },
      { id: 'pubhotline1', name: 'Homework Hotline', descr: 'Stuck at 1am? Post the problem, someone is awake.', tag: 'HW', color: '#34c06b', banner: img.notes, owner: theo, people: [theo, jun, mila],
        chat: [[jun, 'anyone know how to balance redox in basic solution'], [theo, 'do it in acid first, then add OH- to both sides to cancel the H+'], [jun, 'that is so much easier wow']] },
      { id: 'pubpixelpit', name: 'Pixel Pit', descr: 'Screenshots, clips, and builds. Show what you made.', tag: 'PXL', color: '#ec4899', banner: img.sched, owner: pia, people: [pia, nova, jun],
        chat: [[pia, 'post your setups'], [nova, 'mine is a laptop on a pizza box. it works'], [jun, 'respect']] },
    ];
    for (const d of defs) {
      if (this.one('SELECT id FROM servers WHERE id=?', d.id)) { this.sql.exec('UPDATE servers SET banner=? WHERE id=? AND (banner IS NULL OR length(banner)<>11)', (d.banner && d.banner.id) || null, d.id); continue; }
      const t0 = now - 50 * H;
      this.sql.exec('INSERT INTO servers (id,name,icon,owner,created) VALUES (?,?,?,?,?)', d.id, d.name, null, d.owner, t0);
      this.sql.exec('UPDATE servers SET descr=?, tag=?, tagcolor=?, banner=?, discover=1 WHERE id=?', d.descr, d.tag, d.color, (d.banner && d.banner.id) || null, d.id);
      this.sql.exec("INSERT INTO roles (id,sid,name,pos,perms) VALUES (?,?,'@everyone',0,?)", d.id, d.id, DEF);
      for (const u of d.people) this.sql.exec('INSERT OR IGNORE INTO members (sid,uid,joined) VALUES (?,?,?)', d.id, u, t0);
      const cat = at(t0); this.sql.exec("INSERT INTO channels (id,sid,kind,name,topic,pos,cat) VALUES (?,?,'category','Chat',?,0,NULL)", cat, d.id, '');
      const gen = at(t0); this.sql.exec("INSERT INTO channels (id,sid,kind,name,topic,pos,cat) VALUES (?,?,'text','general',?,1,?)", gen, d.id, '', cat);
      const vc = at(t0); this.sql.exec("INSERT INTO channels (id,sid,kind,name,topic,pos,cat) VALUES (?,?,'voice','Hangout',?,2,?)", vc, d.id, '', cat);
      let last = null, t = now - 6 * H;
      for (const [who, body] of d.chat) { last = at(t); t += 4 * 60000; this.sql.exec('INSERT INTO messages (id,ch,author,body,flags) VALUES (?,?,?,?,0)', last, gen, who, body); }
      this.sql.exec('UPDATE channels SET last=? WHERE id=?', last, gen);
    }
  },

  // Pomo: a demo app whose interactions are answered here instead of over the gateway
  ensureDemoBot() {
    const id = 'demoapppomo', bot = 'demobotpomo';
    if (!this.one('SELECT 1 AS x FROM users WHERE id=?', bot)) {
      let name = 'pomo';
      if (this.one('SELECT 1 AS x FROM users WHERE name=?', name)) name = 'pomo_' + Math.floor(Math.random() * 9000 + 1000);
      this.sql.exec("INSERT INTO users (id,name,display,pass,salt,color,created,bot,demo,presence,bio) VALUES (?,?,?,'','',?,?,1,1,'online',?)", bot, name, 'Pomo', '#e8556d', Date.now(), 'Focus timer and flashcards. /focus, /quiz');
    }
    if (!this.one('SELECT 1 AS x FROM apps WHERE id=?', id)) {
      this.sql.exec("INSERT INTO apps (id,owner,name,descr,bot,secret,public,intents,created,tags) VALUES (?,?,?,?,?,?,1,'',?,?)", id, bot, 'Pomo', 'Focus sessions with friends, chemistry flashcards and quick quizzes.', bot, crypto.randomUUID(), Date.now(), JSON.stringify(['study', 'timer']));
      const cmd = (n, type, desc, opts) => this.sql.exec('INSERT INTO commands (id,app,sid,type,name,descr,opts,perm,dm) VALUES (?,?,NULL,?,?,?,?,NULL,1)', id + n.replace(/\W/g, '').slice(0, 6), id, type, n, desc, JSON.stringify(opts || []));
      cmd('focus', 1, 'Starts a focus session', [{ name: 'minutes', desc: 'how long', type: 'int', required: true, choices: [15, 25, 45, 60].map(v => ({ name: v + ' min', value: v })) }, { name: 'topic', desc: 'what you\'re studying', type: 'string', required: false }]);
      cmd('quiz', 1, 'A quick chem flashcard', [{ name: 'chapter', desc: 'which chapter', type: 'string', required: false, choices: [{ name: 'Kinetics', value: 'kin' }, { name: 'Equilibrium', value: 'eq' }, { name: 'Gases', value: 'gas' }] }]);
      cmd('Study buddy', 2, '', []);
      cmd('Make flashcard', 3, '', []);
    }
    return { id, bot };
  },
  demoBotInteraction(ia, me) {
    const CARDS = { kin: [['Units of k for a 2nd-order reaction?', 'M⁻¹·s⁻¹'], ['What does a catalyst lower?', 'Activation energy']], eq: [['Adding product shifts equilibrium which way?', 'Left, toward reactants'], ['K > 1 means?', 'Products are favored']], gas: [['Volume of 1 mol of ideal gas at STP?', '22.4 L'], ['Which law is P₁V₁ = P₂V₂?', 'Boyle\'s law']] };
    const d = ia.data;
    const deck = (k) => { const all = k ? CARDS[k] : Object.values(CARDS).flat(); return all[Math.floor(Math.random() * all.length)]; };
    const card = (q, a, eph) => ({ type: 'message', ephemeral: eph, embeds: [{ type: 'rich', author: { name: 'Flashcard' }, title: q, color: '#e8556d' }], components: [{ type: 'row', items: [{ type: 'button', style: 'secondary', label: 'Show answer', id: 'pomo:ans:' + encodeURIComponent(a).slice(0, 80) }] }] });
    if (ia.kind === 'command') {
      if (d.name === 'focus') {
        const mins = +d.options.minutes || 25, ends = Date.now() + mins * 60000;
        return { type: 'message', embeds: [{ type: 'rich', author: { name: 'Focus session' }, title: `${mins} minutes${d.options.topic ? ' · ' + String(d.options.topic).slice(0, 60) : ''}`, desc: `Ends <t:${Math.floor(ends / 1000)}:R>. Phones face down.`, color: '#e8556d', footer: { text: '1 person focusing' } }],
          components: [{ type: 'row', items: [{ type: 'button', style: 'primary', label: 'Join · 1', emoji: '🍅', id: 'pomo:join' }, { type: 'button', style: 'secondary', label: 'Quiz me', id: 'pomo:quiz' }] }] };
      }
      if (d.name === 'quiz') { const [q, a] = deck(d.options.chapter); return card(q, a, false); }
      if (d.name === 'Study buddy') return { type: 'message', body: `📚 <@${ia.user.id}> and <@${d.target}> are study buddies now. Hold each other accountable.` };
      if (d.name === 'Make flashcard') { const t = String((d.message && d.message.body) || '').slice(0, 200); return t ? card(t, 'Write the answer on a real card. That\'s the trick.', true) : { type: 'message', ephemeral: true, body: 'Nothing to turn into a card.' }; }
    }
    if (ia.kind === 'component') {
      if (d.id === 'pomo:quiz') { const [q, a] = deck(); return card(q, a, true); }
      if (d.id.startsWith('pomo:ans:')) return { type: 'message', ephemeral: true, body: '**' + decodeURIComponent(d.id.slice(9)) + '**' };
      if (d.id === 'pomo:join') {
        const m = ia.message;
        const e = m && m.embeds && m.embeds[0];
        const n = e ? parseInt((((e.footer || {}).text || '').match(/\d+/) || ['0'])[0], 10) + 1 : 1;
        if (!e) return { type: 'message', ephemeral: true, body: 'You\'re in 🍅' };
        return { type: 'update', embeds: [{ ...e, footer: { text: `${n} people focusing` } }], components: [{ type: 'row', items: [{ type: 'button', style: 'primary', label: `Join · ${n}`, emoji: '🍅', id: 'pomo:join' }, { type: 'button', style: 'secondary', label: 'Quiz me', id: 'pomo:quiz' }] }] };
      }
    }
    return { type: 'message', ephemeral: true, body: 'Pomo is focusing. Try /focus or /quiz.' };
  },

  isDemo(uid) {
    if (!this._demo) this._demo = new Set(this.all('SELECT id FROM users WHERE demo=1').map(r => r.id));
    return this._demo.has(uid);
  },

  // demo people answer DMs, groups and @mentions
  demoReply(me, ch, msg) {
    if (me.demo || !msg || msg.kind !== 'msg') return;
    let who = [];
    if (!ch.sid) who = this.all('SELECT uid FROM dm_members WHERE ch=? AND uid<>?', ch.id, me.id).map(r => r.uid).filter(u => this.isDemo(u));
    else who = [...(msg.body || '').matchAll(/<@([a-z0-9]+)>/g)].map(x => x[1]).filter(u => this.isDemo(u));
    if (!who.length) return;
    const uid = who[Math.floor(Math.random() * who.length)];
    const u = this.one('SELECT * FROM users WHERE id=?', uid);
    const lines = REPLIES[u.name] || ['hey'];
    this._demoN = (this._demoN || 0) + 1;
    const body = lines[(this._demoN + u.name.length) % lines.length];
    const aud = this.audience(ch);
    setTimeout(() => this.send(aud, { t: 'typing', ch: ch.id, uid }), 700);
    setTimeout(() => {
      try { this.postMessage(u, ch.id, { body: ch.sid ? `<@${me.id}> ${body}` : body }, { internal: true }); } catch {}
    }, 1600 + body.length * 45);
  },
};
