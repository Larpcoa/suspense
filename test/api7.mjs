// Privacy + encryption: key directory, sealed DMs and channels (with an
// independent WebCrypto implementation of the client's scheme), downgrade
// protection, encrypted edits/mentions/scheduled sends, device linking,
// recovery backups, disappearing messages, view-once media, sign-in providers.
// Usage: node test/api7.mjs [baseUrl]
const BASE = process.argv[2] || 'http://localhost:8794';
const WS = BASE.replace(/^http/, 'ws');
const sfx = Math.random().toString(36).slice(2, 7);
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const nap = (ms) => new Promise(r => setTimeout(r, ms));
console.log('Suspense privacy + encryption test against ' + BASE + '\n');

async function call(token, method, path, body, headers = {}) {
  const raw = body instanceof Uint8Array;
  const r = await fetch(BASE + '/api' + path, { method, redirect: 'manual', headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...headers }, body: raw ? body : body ? JSON.stringify(body) : undefined });
  const ct = r.headers.get('content-type') || '';
  if (!ct.includes('json')) return { status: r.status, bytes: new Uint8Array(await r.arrayBuffer()) };
  const d = await r.json().catch(() => null);
  return { status: r.status, ...(Array.isArray(d) ? { list: d } : d) };
}
const reg = (n) => call(null, 'POST', '/register', { name: n + sfx, password: 'password123', display: n });
const me = (t) => call(t, 'GET', '/me');
function client(token) {
  const ws = new WebSocket(`${WS}/ws?token=${token}`);
  const inbox = [], waiters = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    inbox.push(m);
    for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.res(m); }
  };
  return {
    open: () => new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; }),
    close: () => ws.close(),
    wait: (pred, ms = 5000) => {
      const hit = inbox.find(pred);
      if (hit) { inbox.splice(inbox.indexOf(hit), 1); return Promise.resolve(hit); }
      return new Promise((res, rej) => {
        const w = { pred, res: (m) => { inbox.splice(inbox.indexOf(m), 1); clearTimeout(t); res(m); } };
        const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error('timeout')); }, ms);
        waiters.push(w);
      });
    },
  };
}
const tryWait = async (p) => { try { return await p; } catch { return null; } };

// ---------- the client's scheme, written again here ----------
const subtle = crypto.subtle;
const te = new TextEncoder(), td = new TextDecoder();
const EC = { name: 'ECDH', namedCurve: 'P-256' }, ES = { name: 'ECDSA', namedCurve: 'P-256' }, SIGN = { name: 'ECDSA', hash: 'SHA-256' };
const b64 = (b) => Buffer.from(b instanceof ArrayBuffer ? new Uint8Array(b) : b).toString('base64');
const unb64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));
const pubOf = (j) => ({ kty: 'EC', crv: 'P-256', x: j.x, y: j.y });
async function account() {
  const a = await subtle.generateKey(EC, true, ['deriveBits']);
  const b = await subtle.generateKey(ES, true, ['sign', 'verify']);
  const ecdh = await subtle.exportKey('jwk', a.privateKey), sig = await subtle.exportKey('jwk', b.privateKey);
  return { ecdh, sig, ecdhPriv: a.privateKey, sigPriv: b.privateKey, pub: { ecdh: pubOf(ecdh), sig: pubOf(sig) } };
}
async function kek(priv, pub, iv, uid, usage) {
  const bits = await subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256);
  const hk = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: iv, info: te.encode('suspense/wrap/' + uid) }, hk, { name: 'AES-GCM', length: 256 }, false, [usage]);
}
async function seal(from, acct, chId, payload, rcpt) {
  const ck = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const raw = await subtle.exportKey('raw', ck);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = b64(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(chId) }, ck, te.encode(JSON.stringify(payload))));
  const eph = await subtle.generateKey(EC, true, ['deriveBits']);
  const ephB = b64(await subtle.exportKey('raw', eph.publicKey));
  const keys = {};
  for (const [uid, pubJwk] of Object.entries(rcpt)) {
    const pk = await subtle.importKey('jwk', pubJwk, EC, false, []);
    keys[uid] = b64(await subtle.encrypt({ name: 'AES-GCM', iv: new Uint8Array(12) }, await kek(eph.privateKey, pk, iv, uid, 'encrypt'), raw));
  }
  const ivB = b64(iv);
  const sig = b64(await subtle.sign(SIGN, acct.sigPriv, te.encode(`1|${chId}|${from}|${ephB}|${ivB}|${ct}`)));
  return { v: 1, from, eph: ephB, iv: ivB, ct, sig, keys };
}
async function open(uid, acct, env, chId, senderSigJwk) {
  const ephPub = await subtle.importKey('raw', unb64(env.eph), EC, false, []);
  const iv = unb64(env.iv);
  const raw = await subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(12) }, await kek(acct.ecdhPriv, ephPub, iv, uid, 'decrypt'), unb64(env.keys[uid]));
  const ck = await subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
  const payload = JSON.parse(td.decode(await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: te.encode(chId) }, ck, unb64(env.ct))));
  const sk = await subtle.importKey('jwk', senderSigJwk, ES, false, ['verify']);
  const verified = await subtle.verify(SIGN, sk, unb64(env.sig), te.encode(`1|${chId}|${env.from}|${env.eph}|${env.iv}|${env.ct}`));
  return { payload, verified };
}

// ---------- setup ----------
const A = await reg('ealice'), B = await reg('ebob'), C = await reg('ecarol');
const ida = (await me(A.token)).me.id, idb = (await me(B.token)).me.id, idc = (await me(C.token)).me.id;
const ka = await account(), kb = await account();

// ---------- providers ----------
const prov = await call(null, 'GET', '/auth/providers');
ok(prov.status === 200 && prov.google === false && prov.phone === false && prov.email === false, 'sign-in providers report what is configured');
const g = await call(null, 'GET', '/auth/google');
ok(g.status === 503, 'Google sign-in says it is not set up when it has no keys');
const ph = await call(null, 'POST', '/auth/phone', { phone: '+14155550123' });
ok(ph.status === 400, 'phone sign-in refuses when SMS is not set up');
const em = await call(A.token, 'POST', '/me/email', { email: 'a@example.com' });
ok(em.status === 400, 'email confirmation refuses when mail is not set up');
const emg = await call(A.token, 'GET', '/me/email');
ok(emg.status === 200 && emg.email === null && emg.available === false, 'email status reads back');

// ---------- key directory ----------
const bad1 = await call(A.token, 'PUT', '/keys/me', { ecdh: ka.ecdh, sig: ka.pub.sig });
ok(bad1.status === 400, 'a private key is refused by the key directory');
const p1 = await call(A.token, 'PUT', '/keys/me', ka.pub);
ok(p1.status === 200, 'alice publishes her public keys');
const p1b = await call(A.token, 'PUT', '/keys/me', ka.pub);
ok(p1b.status === 200, 'publishing the same keys again is fine');
const other = await account();
const p1c = await call(A.token, 'PUT', '/keys/me', other.pub);
ok(p1c.status === 409 && p1c.code === 'exists', 'a second device can\'t silently replace keys');
await call(B.token, 'PUT', '/keys/me', kb.pub);
const ks = await call(C.token, 'GET', `/keys/${ida},${idb},${idc}`);
ok(ks.keys[ida] && ks.keys[ida].ecdh.x === ka.pub.ecdh.x && ks.keys[idb] && !ks.keys[idc], 'anyone can look up public keys; carol has none yet');
ok(!('d' in ks.keys[ida].ecdh) && !('d' in ks.keys[ida].sig), 'the directory only ever hands out public halves');

const wa = client(A.token), wb = client(B.token), wc = client(C.token);
await Promise.all([wa.open(), wb.open(), wc.open()]);

// ---------- encrypted DM ----------
const dm = await call(A.token, 'POST', '/dms', { name: 'ebob' + sfx });
const plain = await call(A.token, 'POST', `/channels/${dm.id}/messages`, { body: 'hello in the clear' });
ok(plain.status === 400 && /encrypted/.test(plain.error), 'plaintext is refused once both people have keys');
const rc = await call(A.token, 'GET', `/channels/${dm.id}/recipients`);
ok(rc.e2e === true && rc.users.includes(idb) && rc.keys[idb], 'recipients come back with their keys');
const rcpt = { [ida]: ka.pub.ecdh, [idb]: kb.pub.ecdh };
const env = await seal(ida, ka, dm.id, { body: 'meet at <@' + idb + '> 9', ts: Date.now() }, rcpt);
const sent = await call(A.token, 'POST', `/channels/${dm.id}/messages`, { e2e: env, ment: [idb], nonce: 'n1' });
ok(sent.status === 200 && sent.body === '' && sent.e2e && sent.e2e.ct === env.ct, 'a sealed message is stored with no readable body');
const got = await wb.wait(m => m.t === 'msg' && m.msg.id === sent.id);
const opened = await open(idb, kb, got.msg.e2e, dm.id, ka.pub.sig);
ok(opened.payload.body.startsWith('meet at') && opened.verified, 'bob decrypts it and the signature checks out');
const mine = await open(ida, ka, sent.e2e, dm.id, ka.pub.sig);
ok(mine.payload.body.startsWith('meet at'), 'alice can read her own message on her other devices');
let tamper = false;
try { const t = { ...got.msg.e2e, ct: got.msg.e2e.ct.slice(0, -6) + 'AAAAAA' }; await open(idb, kb, t, dm.id, ka.pub.sig); } catch { tamper = true; }
ok(tamper, 'changing the ciphertext breaks decryption');
let moved = false;
try { await open(idb, kb, got.msg.e2e, 'otherchannel', ka.pub.sig); } catch { moved = true; }
ok(moved, 'a sealed message can\'t be replayed into another chat');
const forged = await call(B.token, 'POST', `/channels/${dm.id}/messages`, { e2e: { ...env, from: ida } });
ok(forged.status === 400, 'you can\'t post an envelope claiming to be someone else');
const hist = await call(B.token, 'GET', `/channels/${dm.id}/messages?limit=5`);
const hm = (hist.messages || hist.list || []).find(m => m.id === sent.id);
ok(hm && hm.body === '' && hm.e2e, 'history only holds the sealed copy');
const ment = await call(B.token, 'GET', '/mentions');
ok((ment.messages || []).some(m => m.id === sent.id), 'mentions still reach bob\'s inbox without the server reading the text');
const srch = await call(B.token, 'GET', `/search?q=meet`);
ok(!((srch.messages || []).some(m => m.id === sent.id)), 'server search can\'t find words inside encrypted messages');

// edit
const env2 = await seal(ida, ka, dm.id, { body: 'meet at 10 instead' }, rcpt);
const ed = await call(A.token, 'PATCH', `/messages/${sent.id}`, { e2e: env2, ment: [] });
ok(ed.status === 200 && ed.edited && ed.e2e.ct === env2.ct, 'edits are sealed too');
const edEv = await wb.wait(m => m.t === 'msg.edit' && m.msg.id === sent.id);
ok((await open(idb, kb, edEv.msg.e2e, dm.id, ka.pub.sig)).payload.body === 'meet at 10 instead', 'bob decrypts the edit');
const edPlain = await call(A.token, 'PATCH', `/messages/${sent.id}`, { body: 'oops plaintext' });
ok(edPlain.status === 400, 'an encrypted message can\'t be edited into plaintext');
const fw = await call(A.token, 'POST', `/messages/${sent.id}/forward`, { to: [dm.id] });
ok(fw.status === 400, 'the server won\'t forward a message it can\'t read');
const tr = await call(B.token, 'POST', '/translate', { mid: sent.id });
ok(tr.status === 400, 'encrypted messages are never sent to the translator');
// reply to an encrypted message
const env3 = await seal(idb, kb, dm.id, { body: 'ok' }, rcpt);
const rep = await call(B.token, 'POST', `/channels/${dm.id}/messages`, { e2e: env3, reply: sent.id });
ok(rep.status === 200 && rep.reply && rep.reply.e2e === true && rep.reply.body === '', 'replies point at the sealed message without leaking it');

// group with someone who has no keys: allowed, not encrypted
for (const [x, y] of [[A, 'ebob'], [A, 'ecarol']]) await call(x.token, 'POST', '/friends', { name: y + sfx });
await call(B.token, 'POST', '/friends', { name: 'ealice' + sfx });
await call(C.token, 'POST', '/friends', { name: 'ealice' + sfx });
const grp = await call(A.token, 'POST', '/dms', { names: ['ebob' + sfx, 'ecarol' + sfx] });
const gp = await call(A.token, 'POST', `/channels/${grp.id}/messages`, { body: 'carol has no keys yet' });
const grpPlainOk = gp.status === 200;
ok(gp.status === 200 && gp.body === 'carol has no keys yet', 'a group with someone who has no keys falls back to plaintext');
const grc = await call(A.token, 'GET', `/channels/${grp.id}/recipients`);
ok(grc.e2e === false, 'and says so');

// ---------- encrypted server channel ----------
const s = await call(A.token, 'POST', '/servers', { name: 'Vault ' + sfx });
const gen = s.channels.find(c => c.kind === 'text');
const inv = await call(A.token, 'POST', `/servers/${s.id}/invites`, {});
await call(B.token, 'POST', `/invites/${inv.code}`);
const notMod = await call(B.token, 'PUT', `/channels/${gen.id}/privacy`, { e2e: true });
ok(notMod.status === 403, 'only people who manage channels can turn on encryption');
const on1 = await call(A.token, 'PUT', `/channels/${gen.id}/privacy`, { e2e: true });
ok(on1.status === 200 && on1.e2e === true, 'alice encrypts #general');
const sysE = await wb.wait(m => m.t === 'msg' && m.msg.ch === gen.id && m.msg.kind === 'e2e');
ok(sysE && sysE.msg.body === '1', 'everyone sees that encryption was turned on');
const srvEv = await tryWait(wb.wait(m => m.t === 'server' && m.server && m.server.id === s.id && m.server.channels.some(c => c.id === gen.id && c.e2e)));
ok(!!srvEv, 'the channel is marked encrypted for clients');
const cp = await call(B.token, 'POST', `/channels/${gen.id}/messages`, { body: 'plain' });
ok(cp.status === 400, 'plaintext is refused in an encrypted channel');
const crc = await call(B.token, 'GET', `/channels/${gen.id}/recipients`);
ok(crc.e2e && crc.users.length === 2 && crc.keys[ida] && crc.keys[idb], 'channel recipients are its members with keys');
const cenv = await seal(idb, kb, gen.id, { body: 'channel secret' }, { [ida]: ka.pub.ecdh, [idb]: kb.pub.ecdh });
const cs = await call(B.token, 'POST', `/channels/${gen.id}/messages`, { e2e: cenv });
ok(cs.status === 200 && cs.body === '', 'sealed channel message posts');
const ce = await wa.wait(m => m.t === 'msg' && m.msg.id === cs.id);
ok((await open(ida, ka, ce.msg.e2e, gen.id, kb.pub.sig)).payload.body === 'channel secret', 'alice reads it');
const vc = s.channels.find(c => c.kind === 'voice');
if (vc) { const r = await call(A.token, 'PUT', `/channels/${vc.id}/privacy`, { e2e: true }); ok(r.status === 400, 'voice channels can\'t be switched to encrypted text'); }

// ---------- key reset ----------
await call(C.token, 'PUT', '/keys/me', (await account()).pub);
const kc2 = await account();
const reset = await call(C.token, 'PUT', '/keys/me', { ...kc2.pub, reset: true });
ok(reset.status === 200, 'carol resets her keys');
const kev = await tryWait(wa.wait(m => m.t === 'e2e.key' && m.uid === idc && m.reset));
ok(kev && kev.reset === true, 'people who share chats with her are told her keys changed');
const kc = await call(A.token, 'GET', `/keys/${idc}`);
ok(kc.keys[idc].ecdh.x === kc2.pub.ecdh.x && kc.keys[idc].old.length === 1, 'old signing keys stay listed so old messages still verify');

// ---------- linking ----------
const tmp = await subtle.generateKey(EC, true, ['deriveBits']);
const tpub = pubOf(await subtle.exportKey('jwk', tmp.publicKey));
const ls = await call(A.token, 'POST', '/links/new', { pub: tpub });
ok(ls.status === 200 && ls.id, 'a new device asks to be linked');
const lev = await wa.wait(m => m.t === 'e2e.link' && m.id === ls.id);
ok(lev && lev.pub.x === tpub.x && lev.name, 'her signed-in devices get the request with the new device\'s key');
const lw = await call(A.token, 'GET', `/links/${ls.id}`);
ok(lw.waiting === true, 'it waits for approval');
const lx = await call(B.token, 'GET', `/links/${ls.id}`);
ok(lx.status === 404, 'nobody else can read a link request');
const blob = { ct: 'Y2lwaGVy', iv: 'aXZpdml2aXZpdml2', eph: tpub };
await call(A.token, 'POST', `/links/${ls.id}`, { payload: blob });
const lg = await call(A.token, 'GET', `/links/${ls.id}`);
ok(lg.payload && lg.payload.ct === blob.ct, 'the approved, encrypted keys reach the new device');
const lg2 = await call(A.token, 'GET', `/links/${ls.id}`);
ok(lg2.status === 404, 'and are deleted after one read');
const ld = await call(A.token, 'POST', '/links/new', { pub: tpub });
await call(A.token, 'POST', `/links/${ld.id}`, { deny: true });
ok((await call(A.token, 'GET', `/links/${ld.id}`)).status === 404, 'a denied request is gone');
const noKeys = await reg('enokeys');
ok((await call(noKeys.token, 'POST', '/links/new', { pub: tpub })).status === 400, 'linking needs an account that has keys');

// ---------- backup ----------
const bk0 = await call(A.token, 'PUT', '/backup/me', { data: { ct: 'x', salt: 's', iv: 'i', iter: 1000 } });
ok(bk0.status === 400, 'a weak recovery backup is refused');
await call(A.token, 'PUT', '/backup/me', { data: { ct: 'Y2lwaGVy', salt: 'c2FsdA==', iv: 'aXY=', iter: 600000 } });
const bk = await call(A.token, 'GET', '/backup/me');
ok(bk.data && bk.data.iter === 600000 && bk.data.ct === 'Y2lwaGVy', 'the encrypted backup reads back');
ok((await call(B.token, 'GET', '/backup/me')).data === null, 'backups are per account');

// ---------- view once ----------
const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
const up = await call(A.token, 'POST', '/upload', png, { 'content-type': 'image/png', 'x-name': 'snap.png' });
const s2 = await call(A.token, 'POST', '/servers', { name: 'Snaps ' + sfx });
const snaps = s2.channels.find(c => c.kind === 'text');
const inv2 = await call(A.token, 'POST', `/servers/${s2.id}/invites`, {});
await call(B.token, 'POST', `/invites/${inv2.code}`);
await call(C.token, 'POST', `/invites/${inv2.code}`);
const vo = await call(A.token, 'POST', `/channels/${snaps.id}/messages`, { files: [{ id: up.id, once: true }] });
ok(vo.status === 200 && vo.att[0].once === true, 'a view-once photo posts');
const direct = await fetch(`${BASE}/f/${up.id}/snap.png`);
ok(direct.status === 404, 'its normal link doesn\'t work');
const self = await call(A.token, 'GET', `/messages/${vo.id}/once/${up.id}`);
ok(self.status === 403, 'not even the sender can reopen it');
const ob = await call(B.token, 'GET', `/messages/${vo.id}/once/${up.id}`);
ok(ob.status === 200 && ob.bytes && ob.bytes.length === png.length, 'bob opens it once');
const ob2 = await call(B.token, 'GET', `/messages/${vo.id}/once/${up.id}`);
ok(ob2.status === 403, 'a second open is refused');
const vev = await tryWait(wa.wait(m => m.t === 'msg.edit' && m.msg.id === vo.id && (m.msg.att[0].viewed || []).includes(idb)));
ok(!!vev, 'alice sees bob opened it');
const oc = await call(C.token, 'GET', `/messages/${vo.id}/once/${up.id}`);
ok(oc.status === 200, 'carol opens it too');
const oc2 = await call(B.token, 'GET', `/messages/${vo.id}/once/${up.id}`);
ok(oc2.status === 403 || oc2.status === 404, 'after everyone opened it the bytes are gone');

// ---------- disappearing messages + scheduled sealed send ----------
const bt = await call(A.token, 'PUT', `/channels/${dm.id}/privacy`, { ttl: 17 });
ok(bt.status === 400, 'only the listed timers are allowed');
const st = await call(B.token, 'PUT', `/channels/${dm.id}/privacy`, { ttl: 30 });
ok(st.status === 200 && st.ttl === 30, 'either person in a DM can set a timer');
const tsys = await wa.wait(m => m.t === 'msg' && m.msg.ch === dm.id && m.msg.kind === 'ttl');
ok(tsys.msg.body === '30', 'the chat says who set it');
const dmEv = await tryWait(wa.wait(m => m.t === 'dm' && m.dm.id === dm.id && m.dm.ttl === 30));
ok(!!dmEv, 'the DM carries its timer');
const envT = await seal(ida, ka, dm.id, { body: 'this will vanish' }, rcpt);
const vanish = await call(A.token, 'POST', `/channels/${dm.id}/messages`, { e2e: envT });
ok(vanish.expires && Math.abs(vanish.expires - Date.now() - 30000) < 5000, 'new messages get an expiry');
const envS = await seal(ida, ka, dm.id, { body: 'scheduled and sealed' }, rcpt);
const sch = await call(A.token, 'POST', `/channels/${dm.id}/scheduled`, { e2e: envS, at: Date.now() + 22000 });
ok(sch.status === 200 && sch.body === '' && sch.e2e, 'a sealed message can be scheduled');
const schPlain = await call(A.token, 'POST', `/channels/${dm.id}/scheduled`, { body: 'plain later', at: Date.now() + 60000 });
ok(schPlain.status === 400, 'plaintext can\'t be scheduled into an encrypted chat');
const lst = await call(A.token, 'GET', '/scheduled');
ok((lst.items || []).some(i => i.id === sch.id && i.e2e), 'the scheduled list keeps it sealed');
const fired = await tryWait(wb.wait(m => m.t === 'msg' && m.msg.ch === dm.id && m.msg.e2e && m.msg.e2e.ct === envS.ct, 30000));
ok(!!fired && (await open(idb, kb, fired.msg.e2e, dm.id, ka.pub.sig)).payload.body === 'scheduled and sealed', 'it fires on time and bob can read it');
const gone = await tryWait(wb.wait(m => m.t === 'msg.gone' && m.id === vanish.id, 20000));
ok(gone && gone.expired === true, 'the disappearing message is deleted when its timer runs out');
const after = await call(B.token, 'GET', `/channels/${dm.id}/messages?limit=20`);
ok(!((after.messages || after.list || []).some(m => m.id === vanish.id)), 'and it\'s gone from history');

wa.close(); wb.close(); wc.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
