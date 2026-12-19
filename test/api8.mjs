// Stories, check-ins, live location, chat themes, message effects, canvases,
// away auto-replies and AI catch-up.
// Usage: node test/api8.mjs [baseUrl]
const BASE = process.argv[2] || 'http://localhost:8794';
const WS = BASE.replace(/^http/, 'ws');
const sfx = Math.random().toString(36).slice(2, 7);
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const nap = (ms) => new Promise(r => setTimeout(r, ms));
console.log('Suspense extras test against ' + BASE + '\n');

async function call(token, method, path, body, headers = {}) {
  const raw = body instanceof Uint8Array;
  const r = await fetch(BASE + '/api' + path, { method, redirect: 'manual', headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...headers }, body: raw ? body : body ? JSON.stringify(body) : undefined });
  const ct = r.headers.get('content-type') || '';
  if (!ct.includes('json')) return { status: r.status, bytes: new Uint8Array(await r.arrayBuffer()) };
  const d = await r.json().catch(() => null);
  return { status: r.status, ...(Array.isArray(d) ? { list: d } : d) };
}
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

const reg = (n) => call(null, 'POST', '/register', { name: n + sfx, password: 'password123', display: n });
const A = await reg('xana'), B = await reg('xben'), C = await reg('xcal');
ok(A.token && B.token && C.token, 'three accounts');
for (const X of [A, B, C]) X.id = (await call(X.token, 'GET', '/me')).me.id;
const wa = client(A.token), wb = client(B.token), wc = client(C.token);
await Promise.all([wa.open(), wb.open(), wc.open()]);
await call(A.token, 'POST', '/friends', { name: 'xben' + sfx });
await call(B.token, 'POST', '/friends', { name: 'xana' + sfx });
const dm = await call(A.token, 'POST', '/dms', { name: 'xben' + sfx });
ok(dm.id, 'dm opened');

// ---------- effects ----------
let r = await call(A.token, 'POST', `/channels/${dm.id}/messages`, { body: 'happy birthday', fx: 'confetti' });
ok(r.fx === 'confetti', 'message keeps its effect');
let ev = await wb.wait(m => m.t === 'msg' && m.msg.id === r.id);
ok(ev.msg.fx === 'confetti', 'effect arrives live');
r = await call(A.token, 'POST', `/channels/${dm.id}/messages`, { body: 'x', fx: 'nuke' });
ok(r.status === 400, 'unknown effect refused');

// ---------- themes ----------
r = await call(B.token, 'PUT', `/channels/${dm.id}/theme`, { theme: 'ocean' });
ok(r.ok && r.theme === 'ocean', 'either person can theme a DM');
ev = await wa.wait(m => m.t === 'msg' && m.msg.kind === 'theme');
ok(ev.msg.body === 'ocean', 'theme change posts a system note');
ev = await wa.wait(m => m.t === 'dm' && m.dm.id === dm.id && m.dm.theme === 'ocean');
ok(!!ev, 'theme pushes to the DM');
r = await call(A.token, 'PUT', `/channels/${dm.id}/theme`, { theme: 'lava' });
ok(r.status === 400, 'unknown theme refused');
const srv = await call(A.token, 'POST', '/servers', { name: 'Xtras ' + sfx });
const gen = (srv.channels || []).find(c => c.kind === 'text');
const inv = await call(A.token, 'POST', `/servers/${srv.id}/invites`, {});
await call(C.token, 'POST', `/invites/${inv.code}`);
r = await call(C.token, 'PUT', `/channels/${gen.id}/theme`, { theme: 'grape' });
ok(r.status === 403, 'members without manage channels can\'t theme a server channel');
r = await call(A.token, 'PUT', `/channels/${gen.id}/theme`, { theme: 'grape' });
ok(r.ok, 'owner themes a server channel');
r = await call(A.token, 'PUT', `/channels/${dm.id}/theme`, { theme: 'default' });
ok(r.ok, 'theme back to default');
r = await call(C.token, 'PUT', `/channels/${dm.id}/theme`, { theme: 'dusk' });
ok(r.status === 404, 'outsiders can\'t theme someone else\'s DM');

// ---------- location ----------
r = await call(A.token, 'POST', `/channels/${dm.id}/messages`, { loc: { lat: 37.33, lng: -121.89, acc: 12 } });
ok(r.loc && r.loc.lat === 37.33 && !r.loc.until, 'one-off pin with no text');
r = await call(A.token, 'POST', `/channels/${gen.id}/messages`, { body: 'here', loc: { lat: 1, lng: 1 } });
ok(r.status === 400, 'location refused in server channels');
r = await call(A.token, 'POST', `/channels/${dm.id}/messages`, { loc: { lat: 200, lng: 1 } });
ok(r.status === 400, 'impossible coordinates refused');
r = await call(A.token, 'POST', `/channels/${dm.id}/messages`, { loc: { lat: 1, lng: 1, until: Date.now() + 9 * 3600000 } });
ok(r.status === 400, 'live sharing capped at 8 hours');
const live = await call(A.token, 'POST', `/channels/${dm.id}/messages`, { loc: { lat: 37.33, lng: -121.89, acc: 10, until: Date.now() + 15 * 60000 } });
ok(live.loc && live.loc.until, 'live location starts');
r = await call(B.token, 'PATCH', `/messages/${live.id}/loc`, { loc: { lat: 1, lng: 1 } });
ok(r.status === 404, 'only the sharer can move the pin');
r = await call(A.token, 'PATCH', `/messages/${live.id}/loc`, { loc: { lat: 37.3401, lng: -121.8811, acc: 8 } });
ok(r.loc && r.loc.lat === 37.3401 && r.loc.until === live.loc.until, 'pin moves, end time stays');
ev = await wb.wait(m => m.t === 'msg.edit' && m.msg.id === live.id && m.msg.loc.lat === 37.3401);
ok(!!ev, 'friend sees the pin move live');
r = await call(A.token, 'PATCH', `/messages/${live.id}/loc`, { stop: true });
ok(r.loc && r.loc.stopped, 'stop sharing');
r = await call(A.token, 'PATCH', `/messages/${live.id}/loc`, { loc: { lat: 2, lng: 2 } });
ok(r.status === 400, 'can\'t move a pin after stopping');

// ---------- check-ins ----------
r = await call(A.token, 'POST', `/channels/${gen.id}/checkins`, { mins: 30 });
ok(r.status === 400, 'check-ins are DM only');
r = await call(A.token, 'POST', `/channels/${dm.id}/checkins`, { mins: 7 });
ok(r.status === 400, 'odd durations refused');
const ci = await call(A.token, 'POST', `/channels/${dm.id}/checkins`, { mins: 30, note: 'walking home' });
ok(ci.id && ci.mid, 'check-in starts');
ev = await wb.wait(m => m.t === 'msg' && m.msg.kind === 'checkin');
ok(JSON.parse(ev.msg.body).note === 'walking home', 'friend gets the check-in card');
r = await call(A.token, 'POST', `/channels/${dm.id}/checkins`, { mins: 30 });
ok(r.status === 400, 'one running check-in per chat');
r = await call(B.token, 'POST', `/checkins/${ci.id}`, { state: 'done' });
ok(r.status === 404, 'only the person checking in can end it');
r = await call(A.token, 'POST', `/checkins/${ci.id}`, { state: 'done' });
ok(r.ok, 'mark safe');
ev = await wb.wait(m => m.t === 'msg.edit' && m.msg.id === ci.mid);
ok(JSON.parse(ev.msg.body).state === 'done', 'card flips to safe live');
r = await call(A.token, 'POST', `/checkins/${ci.id}`, { state: 'done' });
ok(r.status === 400, 'can\'t end twice');
const ci2 = await call(A.token, 'POST', `/channels/${dm.id}/checkins`, { mins: 1 });
ok(ci2.id, 'short check-in for the miss path');
const miss = await wb.wait(m => m.t === 'msg' && m.msg.kind === 'checkin.miss', 100000).catch(() => null);
ok(miss && miss.msg.author === A.id, 'missed check-in alerts the other person');
const flip = await wb.wait(m => m.t === 'msg.edit' && m.msg.id === ci2.mid, 5000).catch(() => null);
ok(flip && JSON.parse(flip.msg.body).state === 'missed', 'card shows missed');

// ---------- stories ----------
r = await call(A.token, 'POST', '/stories', { body: 'first story', bg: 'ocean' });
ok(r.id && r.kind === 'text' && r.bg === 'ocean', 'text story posted');
const st = r;
ev = await wb.wait(m => m.t === 'story' && m.story.id === st.id);
ok(!!ev, 'friend gets it live');
const notFriend = await wc.wait(m => m.t === 'story' && m.story.id === st.id, 1500).catch(() => null);
ok(!notFriend, 'non-friend doesn\'t');
let list = await call(B.token, 'GET', '/stories');
ok(list.stories.some(s => s.id === st.id && !s.seen), 'friend lists it, unseen');
list = await call(C.token, 'GET', '/stories');
ok(!list.stories.some(s => s.id === st.id), 'non-friend can\'t list it');
r = await call(C.token, 'POST', `/stories/${st.id}`, {});
ok(r.status === 404, 'non-friend can\'t view it');
r = await call(B.token, 'POST', `/stories/${st.id}`, { react: '🔥' });
ok(r.ok, 'friend views and reacts');
ev = await wa.wait(m => m.t === 'story.view' && m.id === st.id);
ok(ev.react === '🔥' && ev.uid === B.id, 'poster sees the view live');
list = await call(A.token, 'GET', '/stories');
const mine = list.stories.find(s => s.id === st.id);
ok(mine && mine.views.length === 1 && mine.views[0].react === '🔥', 'poster sees who viewed');
list = await call(B.token, 'GET', '/stories');
ok(list.stories.find(s => s.id === st.id).seen && !list.stories.find(s => s.id === st.id).views, 'viewer sees it as seen, no view list');
r = await call(A.token, 'POST', '/stories', { body: '' });
ok(r.status === 400, 'empty story refused');
r = await call(B.token, 'DELETE', `/stories/${st.id}`);
ok(r.status === 404, 'can\'t delete someone else\'s story');
r = await call(A.token, 'DELETE', `/stories/${st.id}`);
ok(r.ok, 'delete own story');
ev = await wb.wait(m => m.t === 'story.gone' && m.id === st.id);
ok(!!ev, 'friend sees it disappear');

// ---------- canvas ----------
r = await call(A.token, 'GET', `/channels/${dm.id}/canvas`);
ok(r.rev === 0 && r.body === '', 'empty canvas');
r = await call(A.token, 'PUT', `/channels/${dm.id}/canvas`, { body: '# Trip\n- [ ] snacks', rev: 0 });
ok(r.rev === 1, 'save canvas');
ev = await wb.wait(m => m.t === 'canvas' && m.canvas.ch === dm.id);
ok(ev.canvas.body.includes('snacks'), 'other person gets the edit live');
r = await call(B.token, 'PUT', `/channels/${dm.id}/canvas`, { body: 'stale', rev: 0 });
ok(r.status === 409 && r.canvas.rev === 1, 'stale save is a conflict, returns latest');
r = await call(B.token, 'PUT', `/channels/${dm.id}/canvas`, { body: '# Trip\n- [x] snacks', rev: 1 });
ok(r.rev === 2 && r.by === B.id, 'second person saves');
r = await call(C.token, 'GET', `/channels/${dm.id}/canvas`);
ok(r.status === 404, 'outsiders can\'t read it');
r = await call(A.token, 'PUT', `/channels/${dm.id}/canvas`, { body: 'x'.repeat(20001), rev: 2 });
ok(r.status === 400, 'size cap');

// ---------- away auto-reply ----------
await call(B.token, 'PUT', '/prefs', { k: 'away', v: JSON.stringify({ on: true, text: 'On vacation till Monday', when: 'always' }) });
const before = await call(A.token, 'GET', `/channels/${dm.id}/messages`);
await call(A.token, 'POST', `/channels/${dm.id}/messages`, { body: 'you around?' });
ev = await wa.wait(m => m.t === 'msg' && m.msg.author === B.id && m.msg.body === 'On vacation till Monday');
ok(ev && (ev.msg.flags & 256), 'away message auto-replies, flagged');
await call(A.token, 'POST', `/channels/${dm.id}/messages`, { body: 'hello??' });
const again = await wa.wait(m => m.t === 'msg' && m.msg.author === B.id && m.msg.body === 'On vacation till Monday', 1500).catch(() => null);
ok(!again, 'only once per few hours');
await call(B.token, 'PUT', '/prefs', { k: 'away', v: null });

// ---------- recap ----------
r = await call(C.token, 'POST', `/channels/${dm.id}/recap`, {});
ok(r.status === 404, 'outsiders can\'t recap');
for (const t of ['who is bringing the speaker?', 'I can bring it', 'cool, game starts at 7']) await call(A.token, 'POST', `/channels/${gen.id}/messages`, { body: t });
r = await call(C.token, 'POST', `/channels/${gen.id}/recap`, {});
ok((r.text && r.count >= 3) || r.status === 400, 'catch up answers (or says AI is unavailable)');
if (r.text) console.log('    recap:', r.text.replace(/\n/g, ' | ').slice(0, 160));

wa.close(); wb.close(); wc.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
