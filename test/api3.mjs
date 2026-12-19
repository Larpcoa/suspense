// Voice features: stage channels, moderator voice controls, channel status,
// soundboard, activities, demo voice presence.
// Usage: node test/api3.mjs [baseUrl]
const BASE = process.argv[2] || 'http://localhost:8794';
const WS = BASE.replace(/^http/, 'ws');
const sfx = Math.random().toString(36).slice(2, 7);
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const nap = (ms) => new Promise(r => setTimeout(r, ms));

async function call(token, method, path, body, headers = {}) {
  const raw = body instanceof Uint8Array;
  const r = await fetch(BASE + '/api' + path, { method, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...headers }, body: raw ? body : body ? JSON.stringify(body) : undefined });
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
    inbox,
    open: () => new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; }),
    send: (m) => ws.send(JSON.stringify(m)),
    close: () => ws.close(),
    wait: (pred, ms = 4000) => {
      const hit = inbox.find(pred);
      if (hit) { inbox.splice(inbox.indexOf(hit), 1); return Promise.resolve(hit); }
      return new Promise((res, rej) => {
        const w = { pred, res: (m) => { inbox.splice(inbox.indexOf(m), 1); clearTimeout(t); res(m); } };
        const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error('timeout')); }, ms);
        waiters.push(w);
      });
    },
    none: async (pred, ms = 700) => { await nap(ms); return !inbox.some(pred); },
  };
}
const tryWait = async (p) => { try { return await p; } catch { return null; } };

console.log('Suspense voice test against', BASE);
const A = await reg('host'), B = await reg('mod'), C = await reg('guest');
const ida = (await me(A.token)).me.id, idb = (await me(B.token)).me.id, idc = (await me(C.token)).me.id;
const s = await call(A.token, 'POST', '/servers', { name: 'Voice Lab' });
const inv = await call(A.token, 'POST', `/servers/${s.id}/invites`, {});
await call(B.token, 'POST', `/invites/${inv.code}`);
await call(C.token, 'POST', `/invites/${inv.code}`);
const lounge = s.channels.find(c => c.kind === 'voice');
const lounge2 = await call(A.token, 'POST', `/servers/${s.id}/channels`, { name: 'Back room', kind: 'voice' });
const stage = await call(A.token, 'POST', `/servers/${s.id}/channels`, { name: 'Town hall', kind: 'stage' });
ok(stage.kind === 'stage', 'create a stage channel');
const role = await call(A.token, 'POST', `/servers/${s.id}/roles`, { name: 'voice mods' });
await call(A.token, 'PATCH', `/roles/${role.id}`, { perms: 'muteMembers,deafenMembers,moveMembers' });
await call(A.token, 'PATCH', `/servers/${s.id}/members/${idb}`, { roles: [role.id] });

const a = client(A.token), b = client(B.token), c = client(C.token);
await Promise.all([a.open(), b.open(), c.open()]);
const ra = await a.wait(m => m.t === 'ready'), rb = await b.wait(m => m.t === 'ready'), rc = await c.wait(m => m.t === 'ready');
ok(Array.isArray(ra.acts), 'ready includes activities');

// stage: mods speak, everyone else lands in the audience
c.send({ t: 'voice.join', ch: stage.id });
const cj = await c.wait(m => m.t === 'voice' && m.cid === rc.cid && m.state);
ok(cj.state.suppress === true && cj.state.muted === true, 'non-mod joins a stage as audience, muted');
c.send({ t: 'voice.state', muted: false });
const cm = await c.wait(m => m.t === 'voice' && m.cid === rc.cid && m.state);
ok(cm.state.muted === true, 'audience can\'t unmute themselves');
c.send({ t: 'voice.state', suppress: false });
const cs = await c.wait(m => m.t === 'voice' && m.cid === rc.cid && m.state);
ok(cs.state.suppress === true, 'audience can\'t promote themselves');
c.send({ t: 'voice.state', hand: true });
const ch = await c.wait(m => m.t === 'voice' && m.cid === rc.cid && m.state && m.state.hand);
ok(typeof ch.state.hand === 'number', 'raise hand');
b.send({ t: 'voice.join', ch: stage.id });
const bj = await b.wait(m => m.t === 'voice' && m.cid === rb.cid && m.state);
ok(bj.state.suppress === false, 'moderator joins a stage as a speaker');
ok((await call(C.token, 'PATCH', `/channels/${stage.id}/voice/${idb}`, { suppress: true })).status === 403, 'audience can\'t move a speaker down');
await call(B.token, 'PATCH', `/channels/${stage.id}/voice/${idc}`, { suppress: false });
const promoted = await c.wait(m => m.t === 'voice' && m.cid === rc.cid && m.state && m.state.suppress === false);
ok(promoted.state.hand === null, 'mod invites a raised hand to speak');
ok(!!(await tryWait(c.wait(m => m.t === 'voice.forced' && m.suppress === false))), 'speaker gets told they\'re on stage');
c.send({ t: 'voice.state', muted: false });
const cun = await c.wait(m => m.t === 'voice' && m.cid === rc.cid && m.state && m.state.muted === false);
ok(!!cun, 'new speaker can unmute');
c.send({ t: 'voice.state', suppress: true });
const down = await c.wait(m => m.t === 'voice' && m.cid === rc.cid && m.state && m.state.suppress);
ok(down.state.muted === true, 'speaker can step down to the audience');

// server mute / deafen / move / disconnect in a normal voice channel
c.send({ t: 'voice.join', ch: lounge.id });
await c.wait(m => m.t === 'voice' && m.cid === rc.cid && m.state && m.state.ch === lounge.id);
ok((await call(C.token, 'PATCH', `/channels/${lounge.id}/voice/${idb}`, { smute: true })).status === 403, 'members without Mute members can\'t server mute');
ok((await call(B.token, 'PATCH', `/channels/${lounge.id}/voice/${ida}`, { smute: true })).status === 403, 'can\'t server mute the owner');
await call(B.token, 'PATCH', `/channels/${lounge.id}/voice/${idc}`, { smute: true });
const sm = await c.wait(m => m.t === 'voice' && m.cid === rc.cid && m.state && m.state.smute);
ok(sm.state.muted === true, 'server mute forces mute');
c.send({ t: 'voice.state', muted: false });
const still = await c.wait(m => m.t === 'voice' && m.cid === rc.cid && m.state);
ok(still.state.muted === true, 'server-muted user can\'t unmute');
const sC = (await me(C.token)).servers.find(x => x.id === s.id);
ok(sC.forced && sC.forced[idc] && sC.forced[idc].m, 'server mute sticks to the member');
c.send({ t: 'voice.leave' });
await c.wait(m => m.t === 'voice' && m.cid === rc.cid && !m.state);
c.send({ t: 'voice.join', ch: lounge.id });
const rejoin = await c.wait(m => m.t === 'voice' && m.cid === rc.cid && m.state);
ok(rejoin.state.smute === true && rejoin.state.muted === true, 'server mute survives leaving and rejoining');
await call(B.token, 'PATCH', `/channels/${lounge.id}/voice/${idc}`, { smute: false });
const unm = await c.wait(m => m.t === 'voice' && m.cid === rc.cid && m.state && !m.state.smute);
ok(!!unm, 'server unmute');
await call(B.token, 'PATCH', `/channels/${lounge.id}/voice/${idc}`, { sdeaf: true });
const sd = await c.wait(m => m.t === 'voice' && m.cid === rc.cid && m.state && m.state.sdeaf);
ok(sd.state.deaf === true, 'server deafen');
await call(B.token, 'PATCH', `/channels/${lounge.id}/voice/${idc}`, { sdeaf: false });
await c.wait(m => m.t === 'voice' && m.cid === rc.cid && m.state && !m.state.sdeaf);
await call(B.token, 'PATCH', `/channels/${lounge.id}/voice/${idc}`, { move: lounge2.id });
const mv = await c.wait(m => m.t === 'voice.moved');
ok(mv.to === lounge2.id && mv.by === idb, 'move member tells them where to go');
c.send({ t: 'voice.join', ch: mv.to });
await c.wait(m => m.t === 'voice' && m.cid === rc.cid && m.state && m.state.ch === lounge2.id);
await call(B.token, 'PATCH', `/channels/${lounge2.id}/voice/${idc}`, { kick: true });
const kk = await c.wait(m => m.t === 'voice.moved');
const gone = await c.wait(m => m.t === 'voice' && m.cid === rc.cid && !m.state);
ok(kk.to === null && !!gone, 'disconnect member');

// speak permission + push-to-talk requirement
await call(A.token, 'PUT', `/channels/${lounge.id}/overrides`, { t: 'role', id: s.id, allow: '', deny: 'speak,vad' });
c.send({ t: 'voice.join', ch: lounge.id });
const ns = await c.wait(m => m.t === 'voice' && m.cid === rc.cid && m.state);
ok(ns.state.smute === true, 'no Speak permission joins muted');
ok(ns.state.ptt === true, 'no Voice activity permission forces push-to-talk');
await call(A.token, 'PUT', `/channels/${lounge.id}/overrides`, { t: 'role', id: s.id, allow: '', deny: '' });

// channel status
a.send({ t: 'voice.join', ch: lounge.id });
await a.wait(m => m.t === 'voice' && m.cid === ra.cid && m.state);
await call(A.token, 'PUT', `/channels/${lounge.id}/vstatus`, { status: 'grinding ch. 9' });
const vs = await b.wait(m => m.t === 'channel' && m.channel.id === lounge.id && m.channel.vstatus);
ok(vs.channel.vstatus === 'grinding ch. 9', 'set a voice channel status');
ok((await call(B.token, 'PUT', `/channels/${lounge2.id}/vstatus`, { status: 'x' })).status === 403, 'can\'t set the status of a channel you\'re not in');

// soundboard
const wav = new Uint8Array(1044);
wav.set([82, 73, 70, 70], 0);
const up = await call(A.token, 'POST', '/upload', wav, { 'content-type': 'audio/wav', 'x-name': 'boom.wav' });
const sound = await call(A.token, 'POST', `/servers/${s.id}/sounds`, { name: 'boom', emoji: '💥', file: up.id, vol: 0.5 });
ok(!!sound.id, 'upload a soundboard sound');
ok((await call(C.token, 'POST', `/servers/${s.id}/sounds`, { name: 'nope', file: up.id })).status === 403, 'members without Manage emoji can\'t add sounds');
const png = await call(A.token, 'POST', '/upload', new Uint8Array([137, 80, 78, 71]), { 'content-type': 'image/png', 'x-name': 'x.png' });
ok((await call(A.token, 'POST', `/servers/${s.id}/sounds`, { name: 'img', file: png.id })).status === 400, 'sounds must be audio');
const sA = (await me(A.token)).servers.find(x => x.id === s.id);
ok(sA.sounds.some(x => x.id === sound.id && x.vol === 0.5), 'sounds are in the server payload');
a.send({ t: 'voice.state', muted: false });
await a.wait(m => m.t === 'voice' && m.cid === ra.cid && m.state && !m.state.muted);
a.send({ t: 'voice.sound', id: sound.id });
const heard = await c.wait(m => m.t === 'sound' && m.sound.id === sound.id);
ok(heard.uid === ida && heard.sound.file === up.id, 'play a sound to the room');
a.send({ t: 'voice.sound', id: sound.id });
ok(await c.none(m => m.t === 'sound'), 'soundboard has a cooldown');
await nap(1600);
a.send({ t: 'voice.sound', id: 'd:tada' });
ok(!!(await tryWait(c.wait(m => m.t === 'sound' && m.sound.id === 'd:tada'))), 'default sounds play');
a.send({ t: 'voice.state', muted: true });
await a.wait(m => m.t === 'voice' && m.cid === ra.cid && m.state && m.state.muted);
await nap(1600);
a.send({ t: 'voice.sound', id: 'd:ding' });
ok(await c.none(m => m.t === 'sound'), 'muted people can\'t use the soundboard');
await call(A.token, 'DELETE', `/sounds/${sound.id}`);
ok(!(await me(A.token)).servers.find(x => x.id === s.id).sounds.length, 'delete a sound');

// activities
a.send({ t: 'act.start', kind: 'four' });
const four = await c.wait(m => m.t === 'act' && m.ch === lounge.id && m.act);
ok(four.act.kind === 'four' && four.act.host === ida, 'start Four in a Row');
c.send({ t: 'act.set', data: { join: true } });
const joined = await a.wait(m => m.t === 'act' && m.act && m.act.state.players[1] === idc);
ok(!!joined, 'second player takes the open seat');
c.send({ t: 'act.set', data: { col: 0 } });
ok(await a.none(m => m.t === 'act' && m.act && m.act.kind === 'four' && m.act.state.moves === 1), 'can\'t move out of turn');
const moves = [[a, 3], [c, 4], [a, 3], [c, 4], [a, 3], [c, 4], [a, 3]];
let last, n = 0;
for (const [who, col] of moves) { who.send({ t: 'act.set', data: { col } }); n++; const want = n; last = await b.wait(m => m.t === 'act' && m.act && m.act.kind === 'four' && m.act.state.moves === want); }
ok(last.act.state.winner === 1 && last.act.state.line.length === 4, 'four in a column wins');
a.send({ t: 'act.start', kind: 'watch', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
const w = await c.wait(m => m.t === 'act' && m.act && m.act.kind === 'watch');
ok(w.act.state.vid === 'dQw4w9WgXcQ' && w.act.state.playing === false, 'start Watch Together from a link');
c.send({ t: 'act.set', data: { playing: true, t: 12 } });
const pl = await a.wait(m => m.t === 'act' && m.act && m.act.kind === 'watch' && m.act.state.playing);
ok(pl.act.state.t === 12 && pl.act.state.by === idc && typeof pl.act.now === 'number', 'play/seek syncs to everyone');
c.send({ t: 'act.set', data: { queue: 'https://youtu.be/9bZkp7q19f0' } });
const q = await a.wait(m => m.t === 'act' && m.act && m.act.kind === 'watch' && m.act.state.queue.length);
ok(q.act.state.queue[0] === '9bZkp7q19f0', 'queue a video');
a.send({ t: 'act.start', kind: 'sketch' });
await c.wait(m => m.t === 'act' && m.act && m.act.kind === 'sketch');
a.send({ t: 'act.ev', stroke: { c: '#ff0000', w: 4, p: [0.1, 0.1, 0.5, 0.5] } });
const strokeEv = await c.wait(m => m.t === 'act.ev');
ok(strokeEv.stroke.p.length === 4 && strokeEv.stroke.u === ida, 'sketch strokes reach the room');
const late = client(B.token);
await late.open();
const rl = await late.wait(m => m.t === 'ready');
const sk = rl.acts.find(x => x.ch === lounge.id);
ok(sk && sk.state.strokes.length === 1, 'late joiners get the drawing so far');
late.close();
a.inbox.splice(0); c.inbox.splice(0);
c.send({ t: 'act.set', data: { undo: true } });
ok(await a.none(m => m.t === 'act' && m.act && m.act.kind === 'sketch' && m.act.state.strokes.length === 0), 'you can only undo your own strokes');
a.send({ t: 'act.set', data: { undo: true } });
ok(!!(await tryWait(c.wait(m => m.t === 'act' && m.act && m.act.kind === 'sketch' && m.act.state.strokes.length === 0))), 'undo your own stroke');
c.send({ t: 'act.stop' });
ok(await c.none(m => m.t === 'act' && m.act === null), 'only the host ends an activity while they\'re here');
a.send({ t: 'voice.leave' });
c.send({ t: 'voice.leave' });
const ended = await b.wait(m => m.t === 'act' && m.ch === lounge.id && m.act === null);
const cleared = await b.wait(m => m.t === 'channel' && m.channel.id === lounge.id && !m.channel.vstatus);
ok(!!ended && !!cleared, 'empty room ends its activity and clears its status');

// group DM calls ring everyone who isn't already in
const grp = await call(A.token, 'POST', '/dms', { names: ['mod' + sfx, 'guest' + sfx] });
ok(!!grp.id, 'make a group DM');
a.send({ t: 'voice.join', ch: grp.id });
const r1 = await tryWait(b.wait(m => m.t === 'ring' && m.ch === grp.id));
const r2 = await tryWait(c.wait(m => m.t === 'ring' && m.ch === grp.id));
ok(r1 && r2 && r1.from === ida, 'group call rings every member');
b.send({ t: 'voice.join', ch: grp.id });
const gpb = await b.wait(m => m.t === 'voice.peers' && m.ch === grp.id);
ok(gpb.peers.length === 1, 'second person in a group call gets the first as a peer');
a.send({ t: 'voice.leave' }); b.send({ t: 'voice.leave' });
await nap(300);

// demo: guests see people already in voice
const g = await call(null, 'POST', '/guest');
const gc = client(g.token);
await gc.open();
const gr = await gc.wait(m => m.t === 'ready', 8000);
const ns2 = gr.servers.find(x => x.name === 'Night Shift');
const th = ns2 && ns2.channels.find(x => x.kind === 'stage');
const ghosts = gr.voice.filter(v => v.ghost);
ok(!!th && ghosts.some(v => v.ch === th.id && v.suppress && v.hand), 'demo stage has an audience with raised hands');
ok(ghosts.some(v => v.ch !== (th && th.id)) && ns2.channels.some(x => x.vstatus), 'demo voice channel has people and a status');
ok(ns2.sounds.length >= 3 && gr.acts.some(x => x.kind === 'sketch'), 'demo has sounds and a sketch running');
const study = ns2.channels.find(x => x.kind === 'voice' && ghosts.some(v => v.ch === x.id));
gc.send({ t: 'voice.join', ch: study.id });
const gp = await gc.wait(m => m.t === 'voice.peers');
ok(gp.peers.length === 0, 'demo people are never offered as call peers');
const nova = ghosts.find(v => v.ch === th.id && v.hand);
await call(g.token, 'PATCH', `/channels/${th.id}/voice/${nova.uid}`, { suppress: false });
const np = await gc.wait(m => m.t === 'voice' && m.uid === nova.uid && m.state && m.state.suppress === false);
ok(!!np, 'invite a demo audience member to speak');
gc.close();

a.close(); b.close(); c.close();
await call(A.token, 'DELETE', `/servers/${s.id}`);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
