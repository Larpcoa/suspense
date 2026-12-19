// Profiles: cosmetics, pronouns, banner, theme, name style, rich presence,
// connections, notes, friend nicknames, full profile, per-server avatar, TTS.
// Usage: node test/api4.mjs [baseUrl]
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
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));

const A = await reg('pam'), B = await reg('pbo'), C = await reg('pcy');
const ida = (await me(A.token)).me.id, idb = (await me(B.token)).me.id, idc = (await me(C.token)).me.id;
const a = client(A.token), b = client(B.token);
await a.open(); await b.open();
await a.wait(m => m.t === 'ready'); await b.wait(m => m.t === 'ready');

// --- cosmetics + profile fields ---
const up = await call(A.token, 'POST', '/upload', PNG, { 'content-type': 'image/png', 'x-name': 'b.png', 'x-w': '1', 'x-h': '1' });
let r = await call(A.token, 'PATCH', '/me', { pronouns: 'she/her', banner: up.id, theme: ['#112233', '#445566'], deco: 'halo', effect: 'snow', plate: 'dusk', nstyle: { f: 'serif', g: ['#ff0000', '#00ff00'] } });
ok(r.id === ida || !!r.id, 'save profile cosmetics');
let m1 = (await me(A.token)).me;
ok(m1.pronouns === 'she/her' && m1.banner === up.id && m1.deco === 'halo' && m1.effect === 'snow' && m1.plate === 'dusk', 'cosmetics stored');
ok(Array.isArray(m1.theme) && m1.theme[1] === '#445566', 'profile theme stored');
ok(m1.nstyle && m1.nstyle.f === 'serif' && m1.nstyle.g[0] === '#ff0000', 'name style stored');
ok((await call(A.token, 'PATCH', '/me', { deco: 'nope' })).status === 400, 'unknown decoration rejected');
ok((await call(A.token, 'PATCH', '/me', { effect: 'lasers' })).status === 400, 'unknown effect rejected');
ok((await call(A.token, 'PATCH', '/me', { theme: ['red', 'blue'] })).status === 400, 'bad theme colors rejected');
r = await call(A.token, 'PATCH', '/me', { nstyle: { f: 'comic', g: ['bad'] } });
const ns2 = (await me(A.token)).me.nstyle;
ok(!!r.id && (!ns2 || (ns2.f === 'default' && !ns2.g)), 'bad name style falls back');
await call(A.token, 'PATCH', '/me', { nstyle: { f: 'serif', g: null } });
ok((await call(B.token, 'PATCH', '/me', { banner: up.id })).status === 400, 'cannot use someone else\'s file as banner');
ok(!!(await call(A.token, 'PATCH', '/me', { pronouns: 'x'.repeat(80) })).id && (await me(A.token)).me.pronouns.length <= 40, 'pronouns trimmed to 40');
await call(A.token, 'PATCH', '/me', { pronouns: 'she/her' });

// --- friends so B sees A's updates ---
await call(A.token, 'POST', '/friends', { name: 'pbo' + sfx });
await call(B.token, 'POST', '/friends', { name: 'pam' + sfx });
await call(A.token, 'PATCH', '/me', { deco: 'crown' });
const seen = await tryWait(b.wait(m => m.t === 'user' && m.user && m.user.id === ida && m.user.deco === 'crown'));
ok(seen && seen.user.pronouns === 'she/her' && seen.user.plate === 'dusk', 'friends get profile updates live');

// --- rich presence ---
r = await call(A.token, 'PATCH', '/me', { act: { k: 'playing', name: 'Minecraft', details: 'Survival', state: 'day 41', mins: 0 } });
m1 = (await me(A.token)).me;
ok(m1.act && m1.act.k === 'playing' && m1.act.name === 'Minecraft' && m1.act.start > Date.now() - 5000, 'activity set with timer');
ok((await call(A.token, 'PATCH', '/me', { act: { k: 'playing', name: '' } })).status === 400, 'empty activity rejected');
ok((await call(A.token, 'PATCH', '/me', { act: { k: 'streaming', name: 'live', url: 'http://x.com' } })).status === 400, 'stream link must be https');
await call(A.token, 'PATCH', '/me', { act: { k: 'streaming', name: 'live', url: 'https://twitch.tv/pam' } });
ok((await me(A.token)).me.act.url === 'https://twitch.tv/pam', 'streaming link stored');
await call(A.token, 'PATCH', '/me', { act: { k: 'weird', name: 'Thing', mins: 30 } });
m1 = (await me(A.token)).me;
ok(m1.act.k === 'playing' && m1.act.until > Date.now() + 29 * 60000, 'unknown kind becomes playing, expiry set');
await call(A.token, 'PATCH', '/me', { act: null });
ok(!(await me(A.token)).me.act, 'activity cleared');

// --- connections ---
r = await call(A.token, 'PUT', '/links', { t: 'github', v: 'octocat' });
ok(r.status === 200 && r.links.some(l => l.t === 'github' && l.v === 'octocat' && !l.ok && /^suspense-/.test(l.code)), 'add github link with verify code');
r = await call(A.token, 'PUT', '/links', { t: 'website', v: 'javascript:alert(1)' });
ok(r.status === 400, 'non-https website rejected');
r = await call(A.token, 'PUT', '/links', { t: 'website', v: 'https://pam.dev' });
ok(r.status === 200 && r.links.length === 2, 'add website');
ok((await call(A.token, 'PUT', '/links', { t: 'myspace', v: 'x' })).status === 400, 'unknown service rejected');
ok((await call(A.token, 'PUT', '/links', { t: 'x', v: 'bad name!' })).status === 400, 'bad handle rejected');
await call(A.token, 'PUT', '/links', { t: 'x', v: 'pam_x' });
r = await call(A.token, 'PATCH', '/links/x', { hide: true });
ok(r.links.find(l => l.t === 'x').hide === true, 'hide a link');
let fp = await call(B.token, 'GET', `/users/${ida}/profile`);
ok(fp.links.length === 2 && !fp.links.some(l => l.t === 'x') && !fp.links.some(l => 'code' in l), 'others see visible links without codes');
r = await call(A.token, 'POST', '/links/github/verify');
ok(r.status === 400 || r.status === 502, 'github verify fails without code in bio');
r = await call(A.token, 'DELETE', '/links/website');
ok(r.links.length === 2 && !r.links.some(l => l.t === 'website'), 'remove a link');

// --- notes + friend nicknames ---
r = await call(B.token, 'PUT', `/users/${ida}/note`, { note: 'owes me 5 bucks' });
ok(r.note === 'owes me 5 bucks', 'private note saved');
const nev = await tryWait(b.wait(m => m.t === 'note' && m.uid === ida));
ok(nev && nev.note === 'owes me 5 bucks', 'note syncs to own sessions');
ok(await a.none(m => m.t === 'note'), 'note is private to the writer');
r = await call(B.token, 'PUT', `/users/${ida}/note`, { nick: 'Pammy' });
ok(r.nick === 'Pammy' && r.note === 'owes me 5 bucks', 'friend nickname saved, note kept');
ok((await call(B.token, 'PUT', `/users/${idc}/note`, { nick: 'Stranger' })).status === 400, 'nickname needs friendship');
ok((await call(B.token, 'PUT', `/users/${idc}/note`, { note: 'met at lab' })).status === 200, 'notes work on anyone');
fp = await call(B.token, 'GET', `/users/${ida}/profile`);
ok(fp.note === 'owes me 5 bucks' && fp.nick === 'Pammy', 'full profile carries note + nick');
const fpa = await call(A.token, 'GET', `/users/${idb}/profile`);
ok(fpa.note === '' && fpa.nick === '', 'notes are not visible to the subject');
await call(B.token, 'PUT', `/users/${idc}/note`, { note: '' });

// --- full profile: mutuals + badges ---
const s = await call(A.token, 'POST', '/servers', { name: 'Profile Lab' });
const inv = await call(A.token, 'POST', `/servers/${s.id}/invites`, {});
await call(B.token, 'POST', `/invites/${inv.code}`);
await call(C.token, 'POST', `/invites/${inv.code}`);
await call(C.token, 'POST', '/friends', { name: 'pam' + sfx }); await call(A.token, 'POST', '/friends', { name: 'pcy' + sfx });
await call(C.token, 'POST', '/friends', { name: 'pbo' + sfx }); await call(B.token, 'POST', '/friends', { name: 'pcy' + sfx });
fp = await call(B.token, 'GET', `/users/${ida}/profile`);
ok(fp.mutualServers.includes(s.id), 'mutual servers listed');
ok(fp.mutualFriends.includes(idc) && fp.users[idc], 'mutual friends listed with user data');
ok(fp.created > 0 && Array.isArray(fp.badges), 'created date + badges present');
ok(fp.badges.includes('founder'), 'server founder badge with 3 members');
ok(fp.badges.includes('early'), 'early supporter badge');
ok((await call(B.token, 'GET', `/users/nobody${sfx}/profile`)).status === 404, 'unknown profile 404');
ok((await call(B.token, 'GET', `/users/pam${sfx}/profile`)).user.id === ida, 'profile lookup by username');

// --- per-server avatar ---
const upb = await call(B.token, 'POST', '/upload', PNG, { 'content-type': 'image/png', 'x-name': 's.png', 'x-w': '1', 'x-h': '1' });
r = await call(B.token, 'PUT', `/servers/${s.id}/avatar`, { file: upb.id });
ok(r.status === 200, 'set server avatar');
const sv = await tryWait(a.wait(m => m.t === 'server' && m.server && m.server.id === s.id && m.server.savatars && m.server.savatars[idb] === upb.id));
ok(!!sv, 'server avatar pushed to members');
ok((await call(B.token, 'PUT', `/servers/${s.id}/avatar`, { file: up.id })).status === 400, 'server avatar must be your own upload');
ok((await call(B.token, 'PUT', '/servers/zzzzzzzzzzz/avatar', { file: upb.id })).status === 404, 'server avatar needs membership');
await call(B.token, 'PUT', `/servers/${s.id}/avatar`, { file: null });

// --- tts flag ---
const ch = (s.channels || []).find(c => c.kind === 'text');
if (ch) {
  r = await call(A.token, 'POST', `/channels/${ch.id}/messages`, { body: 'read this out', tts: true });
  ok(r.flags & 64, 'tts flag set on message');
  r = await call(A.token, 'POST', `/channels/${ch.id}/messages`, { body: '', tts: true, files: [up.id] });
  ok(!(r.flags & 64), 'tts ignored without text');
} else ok(false, 'found text channel for tts');

// --- demo people show off profiles ---
const G = await call(null, 'POST', '/guest', {});
const gm = await call(G.token, 'GET', '/users/mila/profile');
ok(gm.user && gm.user.deco && gm.user.effect && gm.user.banner && gm.user.pronouns, 'demo Mila has full cosmetics');
ok(gm.user.act && gm.user.act.name, 'demo Mila has an activity');
ok(gm.links.length >= 2 && gm.links.some(l => l.ok), 'demo Mila has verified connections');

a.close(); b.close();
await call(A.token, 'DELETE', `/servers/${s.id}`);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
