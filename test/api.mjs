// End-to-end API + realtime test. Usage: node test/api.mjs [baseUrl]
const BASE = process.argv[2] || 'http://localhost:8794';
const WS = BASE.replace(/^http/, 'ws');
const sfx = Math.random().toString(36).slice(2, 7);
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };

async function call(token, method, path, body, headers = {}) {
  const r = await fetch(BASE + '/api' + path, {
    method,
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body && !(body instanceof Uint8Array) ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body instanceof Uint8Array ? body : body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json().catch(() => null);
  return { status: r.status, ...d };
}

function client(token) {
  const ws = new WebSocket(`${WS}/ws?token=${token}`);
  const inbox = [];
  const waiters = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    inbox.push(m);
    for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.res(m); }
  };
  return {
    ws, inbox,
    open: () => new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; }),
    send: (m) => ws.send(JSON.stringify(m)),
    wait: (pred, ms = 4000) => {
      const hit = inbox.find(pred);
      if (hit) { inbox.splice(inbox.indexOf(hit), 1); return Promise.resolve(hit); }
      return new Promise((res, rej) => {
        const w = { pred, res: (m) => { inbox.splice(inbox.indexOf(m), 1); clearTimeout(t); res(m); } };
        const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error('timeout waiting')); }, ms);
        waiters.push(w);
      });
    },
  };
}

console.log('Suspense API test against', BASE);
const A = await call(null, 'POST', '/register', { name: 'ann' + sfx, password: 'password123', display: 'Ann' });
const B = await call(null, 'POST', '/register', { name: 'ben' + sfx, password: 'password123' });
ok(A.token && B.token, 'register two users');
ok((await call(null, 'POST', '/register', { name: 'ann' + sfx, password: 'password123' })).status === 400, 'duplicate username rejected');
ok((await call(null, 'POST', '/login', { name: 'ann' + sfx, password: 'nope-nope' })).status === 401, 'bad password rejected');
const L = await call(null, 'POST', '/login', { name: 'ANN' + sfx, password: 'password123' });
ok(!!L.token, 'login is case-insensitive on username');

const a = client(A.token), b = client(B.token);
await a.open(); await b.open();
const ra = await a.wait(m => m.t === 'ready');
const rb = await b.wait(m => m.t === 'ready');
ok(ra.me.display === 'Ann' && ra.cid, 'ready payload over websocket');

const srv = await call(A.token, 'POST', '/servers', { name: 'Test place' });
ok(srv.id && srv.channels.length === 2, 'create server with #general + voice');
const general = srv.channels.find(c => c.kind === 'text');
const lounge = srv.channels.find(c => c.kind === 'voice');
const inv = await call(A.token, 'POST', `/servers/${srv.id}/invites`);
ok(inv.code, 'create invite');
const peek = await call(null, 'GET', `/invites/${inv.code}`);
ok(peek.server && peek.server.name === 'Test place' && peek.members === 1, 'peek invite without login');
const joined = await call(B.token, 'POST', `/invites/${inv.code}`);
ok(joined.id === srv.id, 'join via invite');
const srvEv = await b.wait(m => m.t === 'server' && m.server.id === srv.id);
ok(srvEv.users && srvEv.users[ra.me.id], 'joiner gets server + users over ws');
await a.wait(m => m.t === 'member.add');
ok(true, 'owner sees member.add');
const joinMsg = await a.wait(m => m.t === 'msg' && m.msg.kind === 'join');
ok(joinMsg.msg.author === rb.me.id, 'join system message');

// messages
const sent = await call(A.token, 'POST', `/channels/${general.id}/messages`, { body: `hey <@${rb.me.id}> **bold**`, nonce: 'n1' });
ok(sent.id, 'post message');
const got = await b.wait(m => m.t === 'msg' && m.msg.id === sent.id);
ok(got.msg.body.includes('**bold**') && got.nonce === 'n1', 'other member receives message live with nonce');
const reply = await call(B.token, 'POST', `/channels/${general.id}/messages`, { body: 'yo', reply: sent.id });
ok(reply.reply && reply.reply.id === sent.id, 'reply carries reference');
await call(B.token, 'PUT', `/messages/${sent.id}/reactions`, { emoji: '🔥' });
const re = await a.wait(m => m.t === 'react' && m.mid === sent.id);
ok(re.on && re.e === '🔥', 'reaction broadcast');
ok((await call(B.token, 'PUT', `/messages/${sent.id}/reactions`, { emoji: '<script>' })).status === 400, 'junk reaction rejected');
const ed = await call(A.token, 'PATCH', `/messages/${sent.id}`, { body: 'edited text' });
ok(ed.edited && ed.body === 'edited text', 'edit message');
ok((await call(B.token, 'PATCH', `/messages/${sent.id}`, { body: 'hijack' })).status === 404, 'cannot edit others\' messages');
const hist = await call(B.token, 'GET', `/channels/${general.id}/messages?limit=50`);
ok(hist.messages.length === 3 && hist.messages[1].reactions.length === 1, 'history with reactions');
const del = await call(B.token, 'DELETE', `/messages/${reply.id}`);
ok(del.ok, 'delete own message');
await a.wait(m => m.t === 'msg.gone' && m.id === reply.id);
ok(true, 'delete broadcast');

// typing
b.send({ t: 'typing', ch: general.id });
const ty = await a.wait(m => m.t === 'typing');
ok(ty.uid === rb.me.id, 'typing indicator relayed');

// uploads + emoji
const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
const up = await call(A.token, 'POST', '/upload', png, { 'content-type': 'image/png', 'x-name': 'dot.png', 'x-w': '1', 'x-h': '1' });
ok(up.id && up.size === png.length, 'upload file');
const fr = await fetch(`${BASE}/f/${up.id}/dot.png`);
const fb = new Uint8Array(await fr.arrayBuffer());
ok(fr.headers.get('content-type') === 'image/png' && fb.length === png.length && fb[1] === 0x50, 'download file round-trips');
const big = new Uint8Array(2.5 * 1024 * 1024).map((_, i) => i % 251);
const upBig = await call(A.token, 'POST', '/upload', big, { 'content-type': 'application/octet-stream', 'x-name': 'big.bin' });
const bigBack = new Uint8Array(await (await fetch(`${BASE}/f/${upBig.id}/big.bin`)).arrayBuffer());
ok(bigBack.length === big.length && bigBack[2 * 1024 * 1024 + 7] === big[2 * 1024 * 1024 + 7], 'multi-chunk file (2.5 MB) round-trips');
const att = await call(A.token, 'POST', `/channels/${general.id}/messages`, { body: '', files: [up.id] });
ok(att.att && att.att[0].mime === 'image/png' && att.att[0].w === 1, 'message with attachment');
ok((await call(B.token, 'POST', `/channels/${general.id}/messages`, { files: [up.id] })).status === 400, 'cannot attach someone else\'s upload');
const emo = await call(B.token, 'POST', `/servers/${srv.id}/emojis`, { name: 'dot', file: (await call(B.token, 'POST', '/upload', png, { 'content-type': 'image/png', 'x-name': 'e.png' })).id });
ok(emo.id && emo.name === 'dot', 'member adds custom emoji');
await a.wait(m => m.t === 'emoji' && m.emoji.id === emo.id);
ok(true, 'emoji broadcast');
ok((await fetch(`${BASE}/e/${emo.id}`)).headers.get('content-type') === 'image/png', 'emoji served');
const er = await call(A.token, 'PUT', `/messages/${sent.id}/reactions`, { emoji: `<:dot:${emo.id}>` });
ok(er.ok, 'react with custom emoji');

// gif attach validation
ok((await call(A.token, 'POST', `/channels/${general.id}/messages`, { gif: { url: 'https://evil.example/x.gif' } })).status === 400, 'gif from unknown host rejected');
const gm = await call(A.token, 'POST', `/channels/${general.id}/messages`, { gif: { url: 'https://static.klipy.com/a/b.gif', mp4: 'https://static.klipy.com/a/b.mp4', w: 200, h: 150 } });
ok(gm.att && gm.att[0].type === 'gif', 'gif message');

// channels
const nc = await call(A.token, 'POST', `/servers/${srv.id}/channels`, { name: 'Memes Only', kind: 'text' });
ok(nc.name === 'memes-only', 'create channel (slugged)');
ok((await call(B.token, 'POST', `/servers/${srv.id}/channels`, { name: 'x' })).status === 403, 'non-owner cannot create channel');
await call(A.token, 'PATCH', `/channels/${nc.id}`, { topic: 'only memes' });
const cev = await b.wait(m => m.t === 'channel' && m.channel.id === nc.id && m.channel.topic === 'only memes');
ok(!!cev, 'channel update broadcast');

// DMs
const dm = await call(A.token, 'POST', '/dms', { name: 'ben' + sfx });
ok(dm.id && dm.users.length === 2, 'open DM by username');
const dm2 = await call(B.token, 'POST', '/dms', { uid: ra.me.id });
ok(dm2.id === dm.id, 'DM is reused, not duplicated');
await call(A.token, 'POST', `/channels/${dm.id}/messages`, { body: 'psst' });
const dmMsg = await b.wait(m => m.t === 'msg' && m.msg.ch === dm.id && m.msg.body === 'psst');
ok(!!dmMsg, 'DM delivered live');
const C = await call(null, 'POST', '/register', { name: 'cat' + sfx, password: 'password123' });
ok((await call(C.token, 'GET', `/channels/${dm.id}/messages`)).status === 404, 'outsider cannot read DM');
ok((await call(C.token, 'GET', `/channels/${general.id}/messages`)).status === 404, 'outsider cannot read server channel');

// voice signaling
a.send({ t: 'voice.join', ch: lounge.id, muted: false, deaf: false });
const pa = await a.wait(m => m.t === 'voice.peers');
ok(pa.peers.length === 0, 'first in voice sees no peers');
await b.wait(m => m.t === 'voice' && m.cid === ra.cid && m.state);
b.send({ t: 'voice.join', ch: lounge.id });
const pb = await b.wait(m => m.t === 'voice.peers');
ok(pb.peers.length === 1 && pb.peers[0].cid === ra.cid, 'second joiner gets peer list');
b.send({ t: 'rtc', to: ra.cid, data: { sdp: { type: 'offer', sdp: 'x' } } });
const rtc = await a.wait(m => m.t === 'rtc');
ok(rtc.from === rb.cid && rtc.data.sdp.type === 'offer', 'rtc signal relayed between peers');
a.send({ t: 'voice.state', muted: true });
const vs = await b.wait(m => m.t === 'voice' && m.cid === ra.cid && m.state && m.state.muted);
ok(!!vs, 'mute state broadcast');
// DM ring
a.send({ t: 'voice.join', ch: dm.id });
const ring = await b.wait(m => m.t === 'ring' && m.ch === dm.id);
ok(ring.from === ra.me.id, 'DM call rings the other person');
b.send({ t: 'ring.decline', ch: dm.id });
const dec = await a.wait(m => m.t === 'ring.declined');
ok(!!dec, 'decline reaches caller');
a.send({ t: 'voice.leave' });
await b.wait(m => m.t === 'voice' && m.cid === ra.cid && !m.state && m.ch === dm.id);
ok(true, 'leave broadcast');

// presence
a.ws.close();
const pres = await b.wait(m => m.t === 'presence' && m.uid === ra.me.id && !m.online, 6000).catch(() => null);
ok(!!pres, 'offline presence on disconnect');
b.ws.close();

// gif endpoint shape
const gifs = await (await fetch(`${BASE}/api/gifs?q=cat`)).json();
ok(Array.isArray(gifs.results), `gif endpoint responds (provider: ${gifs.provider})`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
