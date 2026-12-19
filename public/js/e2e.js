// End-to-end encryption.
//
// Each account has two P-256 key pairs that never leave the user's devices
// unencrypted: an ECDH pair for receiving and an ECDSA pair for signing.
// The server only stores the public halves.
//
// A message is sealed with a fresh AES-256-GCM content key (the channel id is
// bound in as associated data). The content key is wrapped for every
// recipient account with a key derived (HKDF-SHA-256) from an ECDH exchange
// between a one-off ephemeral key and the recipient's ECDH key. The sender
// signs version, channel, sender, ephemeral key, IV and ciphertext with their
// ECDSA key. Files are encrypted the same way before upload and their keys
// travel inside the sealed message.
//
// Devices share the account keys through linking (the new device's ephemeral
// key is approved on an old device after both show the same code) or through
// a recovery key (PBKDF2-SHA-256, 600k rounds, then AES-GCM).
import { api, ApiError, setHooks } from './api.js';

const subtle = crypto.subtle;
const te = new TextEncoder(), td = new TextDecoder();
const EC = { name: 'ECDH', namedCurve: 'P-256' };
const ES = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGN = { name: 'ECDSA', hash: 'SHA-256' };
const GIF_OK = /^https:\/\/[a-z0-9.-]+\.(klipy\.com|giphy\.com|klipy\.co)\//i;

export const b64 = (buf) => {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
};
export const unb64 = (s) => { const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const sha = async (data) => new Uint8Array(await subtle.digest('SHA-256', typeof data === 'string' ? te.encode(data) : data));

// ---------- tiny IndexedDB key-value store ----------
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open('suspense-e2e', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function idb(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('kv', mode);
    const req = fn(t.objectStore('kv'));
    t.oncomplete = () => res(req && req.result);
    t.onerror = () => rej(t.error);
  });
}
const kvGet = (k) => idb('readonly', s => s.get(k));
const kvSet = (k, v) => idb('readwrite', s => s.put(v, k));
const kvDel = (k) => idb('readwrite', s => s.delete(k));

// ---------- state ----------
export const E = {
  me: null,
  status: 'off',        // off | ready | locked | stale | unsupported
  keys: null,           // { ecdh: CryptoKey, sig: CryptoKey, pub: { ecdh, sig } }
  peers: new Map(),     // uid -> { ecdh, sigs: [CryptoKey], jwk, fp, at } | null (no keys)
  seen: {},             // uid -> { fp, verified, changed }
  plain: new Map(),     // message id -> decrypted payload
  files: new Map(),     // file id -> { key, iv, name, mime, size, w, h, ... }
  blobs: new Map(),     // file id -> object URL
  listeners: new Set(),
};
export const onChange = (fn) => { E.listeners.add(fn); return () => E.listeners.delete(fn); };
const changed = (what) => { for (const fn of E.listeners) try { fn(what); } catch {} };

const jwkPub = (j) => ({ kty: 'EC', crv: 'P-256', x: j.x, y: j.y });
const sameJwk = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y;
export const supported = () => !!(window.crypto && crypto.subtle && window.indexedDB);

async function importAccount(rec) {
  return {
    ecdh: await subtle.importKey('jwk', rec.ecdh, EC, false, ['deriveBits']),
    sig: await subtle.importKey('jwk', rec.sig, ES, false, ['sign']),
    pub: { ecdh: jwkPub(rec.ecdh), sig: jwkPub(rec.sig) },
  };
}
async function generateAccount() {
  const a = await subtle.generateKey(EC, true, ['deriveBits']);
  const b = await subtle.generateKey(ES, true, ['sign', 'verify']);
  return { ecdh: await subtle.exportKey('jwk', a.privateKey), sig: await subtle.exportKey('jwk', b.privateKey) };
}

// Fingerprint of one account's public keys.
async function fingerprint(uid, pub) {
  return b64(await sha(`${uid}|${pub.ecdh.x}|${pub.ecdh.y}|${pub.sig.x}|${pub.sig.y}`));
}

// ---------- boot ----------
let initDone = null;
const settled = () => initDone || Promise.resolve();
export function init(me) {
  initDone = initInner(me);
  return initDone;
}
async function initInner(me) {
  E.me = me.id;
  if (me.bot) { E.status = 'off'; return; }
  if (!supported()) { E.status = 'unsupported'; changed('status'); return; }
  try {
    E.seen = (await kvGet('seen:' + me.id)) || {};
    const local = await kvGet('acct:' + me.id);
    const srv = (await api('GET', `/keys/${me.id}`)).keys[me.id];
    if (local) {
      const pub = { ecdh: jwkPub(local.ecdh), sig: jwkPub(local.sig) };
      if (!srv) { await publish(local); E.keys = await importAccount(local); E.status = 'ready'; }
      else if (sameJwk(srv.ecdh, pub.ecdh) && sameJwk(srv.sig, pub.sig)) { E.keys = await importAccount(local); E.status = 'ready'; }
      else E.status = 'stale';
    } else if (!srv) {
      const rec = await generateAccount();
      try { await publish(rec); } catch (x) { if (x.status === 409) { E.status = 'locked'; changed('status'); return; } throw x; }
      await kvSet('acct:' + me.id, rec);
      E.keys = await importAccount(rec);
      E.status = 'ready';
    } else E.status = 'locked';
  } catch (x) {
    console.warn('e2e init failed', x);
    E.status = 'locked';
  }
  changed('status');
}
async function publish(rec, reset = false) {
  await api('PUT', '/keys/me', { ecdh: jwkPub(rec.ecdh), sig: jwkPub(rec.sig), reset });
}
async function adopt(rec) {
  const pub = { ecdh: jwkPub(rec.ecdh), sig: jwkPub(rec.sig) };
  const srv = (await api('GET', `/keys/${E.me}`)).keys[E.me];
  if (!srv || !sameJwk(srv.ecdh, pub.ecdh) || !sameJwk(srv.sig, pub.sig)) throw new Error('Those keys are out of date. Ask your other device again.');
  await kvSet('acct:' + E.me, rec);
  E.keys = await importAccount(rec);
  E.status = 'ready';
  E.plain.clear();
  changed('status');
}
export const ready = () => E.status === 'ready';

// Start over with new keys. Old encrypted messages stay unreadable.
export async function resetKeys() {
  const rec = await generateAccount();
  await publish(rec, true);
  await kvSet('acct:' + E.me, rec);
  E.keys = await importAccount(rec);
  E.status = 'ready';
  E.plain.clear();
  changed('status');
}
export async function forgetDevice() { if (E.me) await kvDel('acct:' + E.me); }

// ---------- peers ----------
async function loadPeer(uid, k) {
  if (!k) { E.peers.set(uid, null); return null; }
  const p = {
    jwk: { ecdh: k.ecdh, sig: k.sig },
    ecdh: await subtle.importKey('jwk', jwkPub(k.ecdh), EC, false, []),
    sigs: [await subtle.importKey('jwk', jwkPub(k.sig), ES, false, ['verify'])],
    at: k.at,
  };
  for (const o of k.old || []) { try { p.sigs.push(await subtle.importKey('jwk', jwkPub(o), ES, false, ['verify'])); } catch {} }
  p.fp = await fingerprint(uid, p.jwk);
  E.peers.set(uid, p);
  if (uid !== E.me) {
    const s = E.seen[uid];
    if (!s) E.seen[uid] = { fp: p.fp, verified: false };
    else if (s.fp !== p.fp) { E.seen[uid] = { fp: p.fp, verified: false, changed: Date.now() }; changed({ keyChanged: uid }); }
    kvSet('seen:' + E.me, E.seen).catch(() => {});
  }
  return p;
}
const inflight = new Map();
export async function peers(uids, fresh = false) {
  const need = [...new Set(uids)].filter(u => fresh || !E.peers.has(u));
  if (need.length) {
    const key = need.sort().join(',');
    if (!inflight.has(key)) inflight.set(key, (async () => {
      for (let i = 0; i < need.length; i += 200) {
        const chunk = need.slice(i, i + 200);
        const r = await api('GET', `/keys/${chunk.join(',')}`);
        for (const u of chunk) await loadPeer(u, r.keys[u]);
      }
    })().finally(() => inflight.delete(key)));
    await inflight.get(key);
  }
  return uids.map(u => E.peers.get(u));
}
export function forgetPeer(uid) { E.peers.delete(uid); }

// 60-digit safety number shared by two accounts (same on both sides).
export async function safetyNumber(uid) {
  await peers([uid, E.me], true);
  const a = E.peers.get(E.me), b = E.peers.get(uid);
  if (!a || !b) return null;
  const parts = [[E.me, a.fp], [uid, b.fp]].sort((x, y) => (x[0] < y[0] ? -1 : 1));
  const h = await sha(parts.map(p => p.join(':')).join('|'));
  const h2 = await sha(h);
  const bytes = new Uint8Array([...h, ...h2]);
  const out = [];
  for (let i = 0; i < 12; i++) {
    const v = ((bytes[i * 5] << 24) | (bytes[i * 5 + 1] << 16) | (bytes[i * 5 + 2] << 8) | bytes[i * 5 + 3]) >>> 0;
    out.push(String((v * 256 + bytes[i * 5 + 4]) % 100000).padStart(5, '0'));
  }
  return out;
}
export function setVerified(uid, v) {
  const s = E.seen[uid] || {};
  E.seen[uid] = { ...s, verified: !!v, changed: v ? null : s.changed };
  kvSet('seen:' + E.me, E.seen).catch(() => {});
  changed({ verified: uid });
}
export const isVerified = (uid) => !!(E.seen[uid] && E.seen[uid].verified);
export const keyChangedAt = (uid) => (E.seen[uid] && E.seen[uid].changed) || null;

// ---------- which chats are encrypted ----------
let stateRef = null;
export function bindState(S) { stateRef = S; }
const chanOf = (chId) => {
  const S = stateRef;
  if (!S) return null;
  if (S.dms.has(chId)) return { dm: S.dms.get(chId) };
  const c = S.channels.get(chId);
  return c ? { ch: c } : null;
};
// Resolves to the list of recipient ids when the chat is encrypted, or null.
export async function recipientsFor(chId) {
  if (chId === 'story') {
    const S = stateRef;
    const friends = Object.entries(S.rel || {}).filter(([, v]) => v === 'friend').map(([k]) => k);
    const ps = await peers([S.me.id, ...friends]);
    const keyed = [S.me.id, ...friends].filter((u, i) => ps[i]);
    // a story is only sealed when every friend can open it
    return keyed.length === friends.length + 1 ? keyed : null;
  }
  const c = chanOf(chId);
  if (c && c.dm) {
    const users = c.dm.users || [];
    let ps = await peers(users);
    if (ps.some(x => !x)) ps = await peers(users, true);
    return ps.every(Boolean) ? users : null;
  }
  if (c && c.ch && !c.ch.e2e && c.ch.kind !== 'thread') return null;
  const r = await api('GET', `/channels/${chId}/recipients`).catch(() => null);
  if (!r || !r.e2e) return null;
  for (const u of r.users) await loadPeer(u, r.keys[u] || null);
  return r.users;
}
export function isEncrypted(chId) {
  const c = chanOf(chId);
  if (!c) return false;
  if (c.dm) return (c.dm.users || []).every(u => E.peers.get(u));
  return !!c.ch.e2e;
}
export async function warmDm(d) {
  const users = d.users || [];
  if (users.every(u => E.peers.has(u))) return;
  try { await peers(users); changed('peers'); } catch {}
}

// ---------- sealing ----------
async function wrapKeyFor(ephPriv, peer, uid, iv, raw) {
  const bits = await subtle.deriveBits({ name: 'ECDH', public: peer.ecdh }, ephPriv, 256);
  const hk = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  const kek = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: iv, info: te.encode('suspense/wrap/' + uid) }, hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  return b64(await subtle.encrypt({ name: 'AES-GCM', iv: new Uint8Array(12) }, kek, raw));
}
async function unwrapKey(ephPub, iv, wrapped) {
  const bits = await subtle.deriveBits({ name: 'ECDH', public: ephPub }, E.keys.ecdh, 256);
  const hk = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  const kek = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: iv, info: te.encode('suspense/wrap/' + E.me) }, hk, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  return subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(12) }, kek, wrapped);
}
export async function seal(chId, payload, recipients) {
  if (!ready()) throw new ApiError(0, 'Set up encryption on this device first');
  const list = [...new Set([...recipients, E.me])];
  await peers(list);
  const ck = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const raw = await subtle.exportKey('raw', ck);
  const iv = rand(12);
  const ct = b64(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(chId) }, ck, te.encode(JSON.stringify({ ...payload, ts: Date.now() }))));
  const eph = await subtle.generateKey(EC, true, ['deriveBits']);
  const ephB = b64(await subtle.exportKey('raw', eph.publicKey));
  const keys = {};
  for (const uid of list) {
    const p = uid === E.me ? { ecdh: await subtle.importKey('jwk', E.keys.pub.ecdh, EC, false, []) } : E.peers.get(uid);
    if (!p) continue;
    keys[uid] = await wrapKeyFor(eph.privateKey, p, uid, iv, raw);
  }
  const ivB = b64(iv);
  const sig = b64(await subtle.sign(SIGN, E.keys.sig, te.encode(`1|${chId}|${E.me}|${ephB}|${ivB}|${ct}`)));
  return { v: 1, from: E.me, eph: ephB, iv: ivB, ct, sig, keys };
}

export async function open(env, chId) {
  if (!ready()) return { err: 'locked' };
  const w = env.keys && env.keys[E.me];
  if (!w) return { err: 'nokey' };
  try {
    const ephPub = await subtle.importKey('raw', unb64(env.eph), EC, false, []);
    const iv = unb64(env.iv);
    const raw = await unwrapKey(ephPub, iv, unb64(w));
    const ck = await subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: te.encode(chId) }, ck, unb64(env.ct));
    const payload = JSON.parse(td.decode(pt));
    let ok = false;
    const [p] = await peers([env.from]);
    if (p) {
      const data = te.encode(`1|${chId}|${env.from}|${env.eph}|${env.iv}|${env.ct}`);
      for (const k of p.sigs) { if (await subtle.verify(SIGN, k, unb64(env.sig), data)) { ok = true; break; } }
      if (!ok) { await peers([env.from], true); const q = E.peers.get(env.from); if (q) for (const k of q.sigs) { if (await subtle.verify(SIGN, k, unb64(env.sig), data)) { ok = true; break; } } }
    }
    return { payload, verified: ok };
  } catch (x) {
    return { err: 'bad' };
  }
}

// ---------- files ----------
export async function encryptFile(file) {
  const key = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = rand(12);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, await file.arrayBuffer());
  return { blob: new Blob([ct], { type: 'application/octet-stream' }), key: b64(await subtle.exportKey('raw', key)), iv: b64(iv) };
}
export async function decryptBytes(buf, f) {
  const key = await subtle.importKey('raw', unb64(f.key), 'AES-GCM', false, ['decrypt']);
  return subtle.decrypt({ name: 'AES-GCM', iv: unb64(f.iv) }, key, buf);
}
const fetching = new Map();
async function fetchFile(f) {
  if (E.blobs.has(f.id)) return E.blobs.get(f.id);
  if (!fetching.has(f.id)) fetching.set(f.id, (async () => {
    const r = await fetch(`/f/${f.id}/x`);
    if (!r.ok) throw new Error('gone');
    const pt = await decryptBytes(await r.arrayBuffer(), f);
    const url = URL.createObjectURL(new Blob([pt], { type: f.mime || 'application/octet-stream' }));
    E.blobs.set(f.id, url);
    return url;
  })().finally(() => fetching.delete(f.id)));
  return fetching.get(f.id);
}
export const blobUrl = (id) => E.blobs.get(id) || null;

// ---------- applying decrypted content to messages ----------
const DECRYPT_FAIL = {
  locked: 'Encrypted. Set up encryption on this device to read it.',
  nokey: 'Encrypted before this device or account could read it.',
  bad: 'This message couldn\'t be decrypted.',
};
async function applyTo(m) {
  const cacheKey = m.id ? m.id + ':' + m.e2e.sig : m.e2e.sig;
  let r = E.plain.get(cacheKey);
  if (!r) {
    r = await open(m.e2e, m.ch);
    if (!r.err || r.err !== 'locked') E.plain.set(cacheKey, r);
  }
  if (m.id) E.plain.set(m.id, r);
  if (r.err) { m.body = ''; m.e2eErr = DECRYPT_FAIL[r.err] || DECRYPT_FAIL.bad; m.att = (m.att || []).filter(a => a.once); return; }
  const p = r.payload || {};
  m.body = typeof p.body === 'string' ? p.body : '';
  m.e2eOk = true;
  if (!r.verified) m.e2eUnverified = true;
  const att = [];
  const serverAtt = new Map((m.att || []).filter(a => a.id).map(a => [a.id, a]));
  for (const f of Array.isArray(p.files) ? p.files.slice(0, 10) : []) {
    if (!f || typeof f.id !== 'string') continue;
    const sv = serverAtt.get(f.id) || {};
    const entry = { type: 'file', id: f.id, name: String(f.name || 'file').slice(0, 200), mime: String(f.mime || 'application/octet-stream'), size: +f.size || 0, w: +f.w || 0, h: +f.h || 0, spoiler: !!f.spoiler, alt: f.alt ? String(f.alt).slice(0, 1000) : undefined, enc: { key: f.key, iv: f.iv }, once: !!sv.once, viewed: sv.viewed };
    if (f.wave) entry.wave = f.wave; if (f.dur) entry.dur = f.dur;
    E.files.set(f.id, { ...entry.enc, id: f.id, mime: entry.mime });
    att.push(entry);
  }
  if (typeof p.fx === 'string' && /^(confetti|balloons|fireworks|hearts|lasers|slam)$/.test(p.fx)) m.fx = p.fx;
  if (p.loc && typeof p.loc === 'object' && Math.abs(+p.loc.lat) <= 90 && Math.abs(+p.loc.lng) <= 180) m.loc = { lat: +p.loc.lat, lng: +p.loc.lng, acc: +p.loc.acc || 0, until: +p.loc.until || 0, stopped: !!p.loc.stopped, name: p.loc.name ? String(p.loc.name).slice(0, 80) : undefined };
  if (p.gif && typeof p.gif === 'object' && GIF_OK.test(String(p.gif.url || '')) && (!p.gif.mp4 || GIF_OK.test(String(p.gif.mp4)))) {
    const g = p.gif;
    att.push({ type: 'gif', url: g.url, mp4: g.mp4 || null, w: +g.w || 0, h: +g.h || 0, title: String(g.title || '').slice(0, 100), src: String(g.src || ''), spoiler: !!g.spoiler });
  }
  // fetch and decrypt file bytes so the normal renderer can use them
  await Promise.all(att.filter(a => a.type === 'file' && !a.once).map(a => fetchFile({ id: a.id, ...a.enc, mime: a.mime }).catch(() => {})));
  m.att = att;
  if (m.ch === 'story') {
    m.kind = p.kind === 'photo' ? 'photo' : 'text';
    m.bg = typeof p.bg === 'string' ? p.bg : null;
    if (p.file && p.file.id) {
      const f = { id: p.file.id, key: p.file.key, iv: p.file.iv, mime: String(p.file.mime || 'image/jpeg') };
      m.file = f.id; m.mime = f.mime;
      await fetchFile(f).catch(() => {});
    }
  }
}
function fillReply(m) {
  if (!m.reply || !m.reply.e2e) return;
  const r = E.plain.get(m.reply.id);
  if (r && r.payload) { m.reply.body = String(r.payload.body || '').slice(0, 200); m.reply.att = !!(r.payload.files && r.payload.files.length); }
  else m.reply.body = 'Encrypted message';
}
// Walk any API or socket payload and decrypt every sealed message in it.
export async function decryptAll(obj) {
  if (!obj || typeof obj !== 'object') return;
  if (obj.t === 'ready') return;
  const found = [];
  const seen = new Set();
  const visit = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 6 || seen.has(o)) return;
    seen.add(o);
    if (Array.isArray(o)) { for (const x of o) visit(x, depth + 1); return; }
    if (o.e2e && typeof o.e2e === 'object' && typeof o.e2e.ct === 'string' && o.ch) found.push(o);
    for (const k in o) { const v = o[k]; if (v && typeof v === 'object' && k !== 'e2e') visit(v, depth + 1); }
  };
  visit(obj, 0);
  if (!found.length) return;
  await settled();
  await Promise.all(found.map(m => applyTo(m).catch(() => { m.e2eErr = DECRYPT_FAIL.bad; })));
  for (const m of found) fillReply(m);
}
// Messages that mention a reply target which was decrypted just now.
export function decryptedBody(id) { const r = E.plain.get(id); return r && r.payload ? r.payload.body : null; }

// ---------- outgoing hooks ----------
const pendingFiles = new Map(); // file id -> { key, iv, name, mime, size, w, h, wave, dur }
export function rememberUpload(id, info) { pendingFiles.set(id, info); }
const mentionIds = (text) => {
  const out = new Set();
  for (const m of String(text || '').matchAll(/<@(&?[0-9a-z]{11})>/g)) out.add(m[1]);
  return [...out];
};
async function sealMessage(chId, b, rcpt) {
  const files = (Array.isArray(b.files) ? b.files : []).map(f => (typeof f === 'string' ? { id: f } : f)).filter(f => f && f.id);
  const payload = { body: b.body || '' };
  if (files.length) payload.files = files.map(f => { const k = pendingFiles.get(f.id) || E.files.get(f.id); if (!k) throw new ApiError(0, 'That file wasn\'t encrypted. Attach it again.'); return { ...k, id: f.id, spoiler: !!f.spoiler, alt: f.alt || undefined }; });
  if (b.gif) payload.gif = b.gif;
  if (b.fx) payload.fx = b.fx;
  if (b.loc) payload.loc = b.loc;
  const env = await seal(chId, payload, rcpt);
  const out = { e2e: env, ment: mentionIds(b.body), files: files.map(f => ({ id: f.id, once: !!f.once })), everyone: /@(everyone|here)\b/.test(b.body || '') || undefined };
  for (const k of ['reply', 'noping', 'silent', 'nonce', 'voice', 'tts', 'poll', 'noembed', 'at']) if (b[k] !== undefined) out[k] = b[k];
  return out;
}
async function outgoing(method, path, body) {
  if (!body) return body;
  await settled();
  if (!E.me) return body;
  let m;
  if (method === 'POST' && (m = /^\/channels\/([0-9a-z]+)\/(messages|scheduled)$/.exec(path))) {
    if (!body.body && !(body.files && body.files.length) && !body.gif && !body.loc) return body;
    const rcpt = await recipientsFor(m[1]);
    if (!rcpt) return body;
    return sealMessage(m[1], body, rcpt);
  }
  if (method === 'PATCH' && (m = /^\/messages\/([0-9a-z]+)$/.exec(path)) && (typeof body.body === 'string' || body.loc)) {
    const prev = E.plain.get(m[1]);
    if (!prev) return body;
    const ch = body._ch;
    if (!ch) return body;
    const rcpt = await recipientsFor(ch);
    if (!rcpt) throw new ApiError(0, 'Can\'t edit this encrypted message right now');
    const payload = { ...(prev.payload || {}) };
    if (typeof body.body === 'string') payload.body = body.body;
    if (body.loc) payload.loc = body.loc;
    delete payload.ts;
    return { e2e: await seal(ch, payload, rcpt), ment: mentionIds(payload.body) };
  }
  if (method === 'PUT' && (m = /^\/channels\/([0-9a-z]+)\/canvas$/.exec(path)) && typeof body.body === 'string') {
    const rcpt = await recipientsFor(m[1]);
    if (!rcpt) return body;
    return { rev: body.rev, e2e: await seal(m[1], { body: body.body }, rcpt) };
  }
  if (method === 'POST' && path === '/stories') {
    const rcpt = await recipientsFor('story');
    if (!rcpt) return body;
    const payload = { kind: body.file ? 'photo' : 'text', body: body.body || '', bg: body.bg || null };
    if (body.file) { const k = pendingFiles.get(body.file); if (!k) throw new ApiError(0, 'That photo wasn\'t encrypted. Pick it again.'); payload.file = { ...k, id: body.file }; }
    return { e2e: await seal('story', payload, rcpt), file: body.file || undefined };
  }
  return body;
}
async function encryptUpload(file, chId) {
  if (!chId) return null;
  await settled();
  const rcpt = await recipientsFor(chId);
  if (!rcpt) return null;
  if (!ready()) throw new ApiError(0, 'Set up encryption on this device first');
  const e = await encryptFile(file);
  return { blob: e.blob, info: { key: e.key, iv: e.iv, name: file.name || 'file', mime: file.type || 'application/octet-stream', size: file.size } };
}
setHooks({ outgoing, incoming: decryptAll, encryptUpload, remember: rememberUpload, blobUrl });

// ---------- view once ----------
export async function openOnce(mid, att) {
  const r = await fetch(`/api/messages/${mid}/once/${att.id}`, { headers: { authorization: 'Bearer ' + localStorage.getItem('suspense.token') } });
  if (!r.ok) { let e = 'That photo is gone'; try { e = (await r.json()).error || e; } catch {} throw new Error(e); }
  let buf = await r.arrayBuffer();
  if (att.enc) buf = await decryptBytes(buf, att.enc);
  return URL.createObjectURL(new Blob([buf], { type: att.mime || 'application/octet-stream' }));
}

// ---------- linking a new device ----------
const linkCode = async (pubJwk) => {
  const h = await sha(`${pubJwk.x}|${pubJwk.y}`);
  const n = ((h[0] << 16) | (h[1] << 8) | h[2]) % 1000000;
  return String(n).padStart(6, '0').replace(/(\d{3})(\d{3})/, '$1 $2');
};
// New device: ask. Resolves when an old device approves.
export async function requestLink(onCode, signal) {
  const kp = await subtle.generateKey(EC, true, ['deriveBits']);
  const pub = jwkPub(await subtle.exportKey('jwk', kp.publicKey));
  const { id } = await api('POST', '/links/new', { pub });
  onCode(await linkCode(pub));
  const t0 = Date.now();
  while (Date.now() - t0 < 10 * 60000) {
    if (signal && signal.aborted) throw new Error('Cancelled');
    await new Promise(r => setTimeout(r, 1500));
    let r;
    try { r = await api('GET', `/links/${id}`); } catch (x) { if (x.status === 404) throw new Error('The other device said no, or it timed out'); continue; }
    if (r.waiting) continue;
    const p = r.payload;
    const ephPub = await subtle.importKey('jwk', p.eph, EC, false, []);
    const bits = await subtle.deriveBits({ name: 'ECDH', public: ephPub }, kp.privateKey, 256);
    const hk = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    const k = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: te.encode('suspense/link') }, hk, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const rec = JSON.parse(td.decode(await subtle.decrypt({ name: 'AES-GCM', iv: unb64(p.iv) }, k, unb64(p.ct))));
    await adopt(rec);
    return true;
  }
  throw new Error('Timed out');
}
export const codeFor = linkCode;
// Old device: approve.
export async function approveLink(id, pubJwk) {
  const rec = await kvGet('acct:' + E.me);
  if (!rec) throw new Error('This device doesn\'t have your keys');
  const peer = await subtle.importKey('jwk', jwkPub(pubJwk), EC, false, []);
  const eph = await subtle.generateKey(EC, true, ['deriveBits']);
  const bits = await subtle.deriveBits({ name: 'ECDH', public: peer }, eph.privateKey, 256);
  const hk = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  const k = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: te.encode('suspense/link') }, hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = rand(12);
  const ct = b64(await subtle.encrypt({ name: 'AES-GCM', iv }, k, te.encode(JSON.stringify(rec))));
  await api('POST', `/links/${id}`, { payload: { ct, iv: b64(iv), eph: jwkPub(await subtle.exportKey('jwk', eph.publicKey)) } });
}
export const denyLink = (id) => api('POST', `/links/${id}`, { deny: true });

// ---------- recovery key ----------
const B32 = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newRecoveryKey() {
  const r = rand(25);
  let s = '';
  for (const b of r) s += B32[b & 31];
  return s.match(/.{5}/g).join('-');
}
const normRecovery = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
async function recoveryKey(code, salt, iter, usage) {
  const base = await subtle.importKey('raw', te.encode(normRecovery(code)), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, [usage]);
}
export async function saveBackup(code) {
  const rec = await kvGet('acct:' + E.me);
  if (!rec) throw new Error('This device doesn\'t have your keys');
  const salt = rand(16), iv = rand(12), iter = 600000;
  const k = await recoveryKey(code, salt, iter, 'encrypt');
  const ct = b64(await subtle.encrypt({ name: 'AES-GCM', iv }, k, te.encode(JSON.stringify(rec))));
  await api('PUT', '/backup/me', { data: { ct, salt: b64(salt), iv: b64(iv), iter } });
}
export async function restoreBackup(code) {
  const r = await api('GET', '/backup/me');
  if (!r.data) throw new Error('There\'s no recovery key saved for this account');
  const d = r.data;
  let rec;
  try {
    const k = await recoveryKey(code, unb64(d.salt), d.iter, 'decrypt');
    rec = JSON.parse(td.decode(await subtle.decrypt({ name: 'AES-GCM', iv: unb64(d.iv) }, k, unb64(d.ct))));
  } catch { throw new Error('That recovery key didn\'t work'); }
  await adopt(rec);
}
export const hasBackup = async () => !!(await api('GET', '/backup/me')).data;

// ---------- calls ----------
// Sign the DTLS fingerprints in an SDP so the other side knows the media
// session ends at this account, not at a relay in the middle.
const fps = (sdp) => [...String(sdp || '').matchAll(/^a=fingerprint:(.+)$/gm)].map(m => m[1].trim()).sort().join(',');
export async function signSdp(sdp, toCid) {
  if (!ready()) return null;
  return b64(await subtle.sign(SIGN, E.keys.sig, te.encode(`call|${toCid}|${fps(sdp)}`)));
}
export async function verifySdp(sdp, sig, uid, myCid) {
  if (!sig) return false;
  const [p] = await peers([uid]);
  if (!p) return false;
  const data = te.encode(`call|${myCid}|${fps(sdp)}`);
  try { return await subtle.verify(SIGN, p.sigs[0], unb64(sig), data); } catch { return false; }
}
