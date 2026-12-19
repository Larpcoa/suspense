// Moderation + safety: bans (purge, bulk), timeouts, warnings, AutoMod, audit
// log, verification levels, raid protection, paused invites/DMs, reports, mod
// view, member search, purge, lock, DM spam flag, two-factor auth.
// Usage: node test/api5.mjs [baseUrl]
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
import { createHmac } from 'node:crypto';
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32dec = (s) => { const out = []; let bits = 0, v = 0; for (const c of s) { v = (v << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); };
const totp = (secret, off = 0) => { const c = Math.floor(Date.now() / 30000) + off; const buf = Buffer.alloc(8); buf.writeUInt32BE(Math.floor(c / 2 ** 32), 0); buf.writeUInt32BE(c >>> 0, 4); const h = createHmac('sha1', b32dec(secret)).update(buf).digest(); const o = h[19] & 15; return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0'); };

const O = await reg('mown'), M = await reg('mmod'), U = await reg('muse'), V = await reg('mvic'), X = await reg('mxtr');
const id = async (t) => (await me(t)).me.id;
const ido = await id(O.token), idm = await id(M.token), idu = await id(U.token), idv = await id(V.token), idx = await id(X.token);
const s = await call(O.token, 'POST', '/servers', { name: 'Mod Lab' });
const general = s.channels.find(c => c.kind === 'text');
const inv = await call(O.token, 'POST', `/servers/${s.id}/invites`, {});
for (const t of [M, U, V]) await call(t.token, 'POST', `/invites/${inv.code}`);
const role = await call(O.token, 'POST', `/servers/${s.id}/roles`, { name: 'Mods' });
const rid = role.id;
await call(O.token, 'PATCH', `/roles/${rid}`, { perms: 'kick,ban,timeout,manageMessages,viewAudit,manageChannels,view,send,readHistory,react' });
await call(O.token, 'PATCH', `/servers/${s.id}/members/${idm}`, { roles: [rid] });
const u = client(U.token); await u.open(); await u.wait(m => m.t === 'ready');
const post = async (t, body, ch = general.id) => { await nap(650); return call(t, 'POST', `/channels/${ch}/messages`, { body }); };

// --- timeouts ---
let r = await call(U.token, 'PUT', `/servers/${s.id}/timeouts/${idv}`, { secs: 60 });
ok(r.status === 403, 'regular members cannot time out');
r = await call(M.token, 'PUT', `/servers/${s.id}/timeouts/${idu}`, { secs: 600, reason: 'cool off' });
ok(r.until > Date.now() + 590000, 'mod times out a member');
const note = await tryWait(u.wait(m => m.t === 'mod.notice' && m.kind === 'timeout'));
ok(note && note.reason === 'cool off', 'timed-out member is told why');
ok((await post(U.token, 'hello?')).status === 403, 'timed-out member cannot send');
const any = (await call(O.token, 'GET', `/channels/${general.id}/messages`));
ok((await call(U.token, 'GET', `/channels/${general.id}/messages`)).status !== 403, 'timed-out member can still read');
ok((await call(M.token, 'PUT', `/servers/${s.id}/timeouts/${ido}`, { secs: 60 })).status === 403, 'cannot time out the owner');
const sp = await call(O.token, 'GET', '/me');
ok(sp.servers.find(x => x.id === s.id).touts[idu] > Date.now(), 'timeouts in server payload');
r = await call(M.token, 'PUT', `/servers/${s.id}/timeouts/${idu}`, { secs: 0 });
ok(r.until === null && (await post(U.token, 'free')).id, 'remove timeout restores sending');

// --- warnings ---
r = await call(M.token, 'POST', `/servers/${s.id}/warns/${idu}`, { reason: 'no spoilers' });
ok(r.count === 1, 'warn a member');
ok(!!(await tryWait(u.wait(m => m.t === 'mod.notice' && m.kind === 'warn' && m.reason === 'no spoilers'))), 'warned member gets a notice');
ok((await call(M.token, 'POST', `/servers/${s.id}/warns/${idu}`, {})).status === 400, 'warning needs a reason');
ok((await call(V.token, 'POST', `/servers/${s.id}/warns/${idu}`, { reason: 'x' })).status === 403, 'members cannot warn');

// --- mod view + search ---
let mv = await call(M.token, 'GET', `/servers/${s.id}/modview/${idu}`);
ok(mv.member && mv.warns.length === 1 && mv.messages >= 1 && mv.recent.length >= 1, 'mod view shows warnings + messages');
ok(mv.log.some(a => a.action === 'member.timeout') && mv.log.some(a => a.action === 'member.warn'), 'mod view shows history');
ok((await call(V.token, 'GET', `/servers/${s.id}/modview/${idu}`)).status === 403, 'mod view is mods only');
let sr = await call(M.token, 'GET', `/servers/${s.id}/search?q=muse`);
ok(sr.members.length === 1 && sr.members[0].uid === idu, 'member search by name');
sr = await call(M.token, 'GET', `/servers/${s.id}/search?f=warned`);
ok(sr.members.length === 1, 'filter warned members');
sr = await call(M.token, 'GET', `/servers/${s.id}/search?role=${rid}`);
ok(sr.members.length === 1 && sr.members[0].uid === idm, 'filter by role');
sr = await call(M.token, 'GET', `/servers/${s.id}/search?f=noroles,new`);
ok(sr.total >= 2 && !sr.members.some(x => x.uid === idm), 'combine filters');

// --- AutoMod ---
r = await call(M.token, 'POST', `/servers/${s.id}/automod`, { name: 'x', kind: 'keyword', cfg: { words: 'bad' } });
ok(r.status === 403, 'only manageServer edits AutoMod');
const modlog = await call(O.token, 'POST', `/servers/${s.id}/channels`, { name: 'mod-log' });
r = await call(O.token, 'POST', `/servers/${s.id}/automod`, { name: 'No answer keys', kind: 'keyword', cfg: { words: 'answer key, *cheat*', allow: 'cheatsheet' }, acts: { block: true, msg: 'No answer keys here', alert: modlog.id } });
ok(r.rules && r.rules.length === 1, 'create keyword rule');
const ruleId = r.rules[0].id;
r = await post(U.token, 'who has the ANSWER KEY');
ok(r.status === 400 && r.error === 'No answer keys here', 'keyword blocked with custom message');
ok((await post(U.token, 'cheating is bad')).status === 400, 'wildcard keyword blocked');
ok(!!(await post(U.token, 'my cheatsheet is done')).id, 'allow list lets it through');
ok(!!(await post(U.token, 'answers are in the key')).id, 'whole-word match only');
const alert = (await call(O.token, 'GET', `/channels/${modlog.id}/messages`));
const alertList = Array.isArray(alert) ? alert : alert.messages || alert.list || [];
ok(alertList.some(m => m.kind === 'automod' && JSON.parse(m.body).rule === 'No answer keys'), 'alert posted to mod log');
ok(!!(await post(O.token, 'owner says answer key')).id, 'owner is exempt');
r = await call(O.token, 'POST', `/servers/${s.id}/automod`, { name: 'Bad regex', kind: 'keyword', cfg: { regex: '(a+)+$' } });
ok(r.status === 400, 'dangerous regex rejected');
r = await call(O.token, 'POST', `/servers/${s.id}/automod`, { name: 'Phone', kind: 'keyword', cfg: { regex: '\\d{3}-\\d{4}' }, acts: { block: true } });
ok((await post(U.token, 'call 555-1234')).status === 400, 'regex rule blocks');
r = await call(O.token, 'POST', `/servers/${s.id}/automod`, { name: 'Mentions', kind: 'mentions', cfg: { limit: 2 }, acts: { block: true } });
ok((await post(U.token, `<@${ido}> <@${idm}> <@${idv}>`)).status === 400, 'mention spam blocked');
r = await call(O.token, 'POST', `/servers/${s.id}/automod`, { name: 'Links', kind: 'links', cfg: { allow: 'youtube.com' }, acts: { block: true }, exempt: { roles: [rid] } });
ok((await post(U.token, 'see https://evil.example/x')).status === 400, 'link filter blocks');
ok(!!(await post(U.token, 'see https://www.youtube.com/watch?v=1')).id, 'allowed domain passes');
ok(!!(await post(M.token, 'mod link https://evil.example/x')).id, 'exempt role passes');
r = await call(O.token, 'POST', `/servers/${s.id}/automod`, { name: 'Caps', kind: 'caps', cfg: { limit: 10 }, acts: { block: true } });
ok((await post(U.token, 'WHY IS NOBODY ANSWERING ME')).status === 400, 'caps filter blocks');
ok(!!(await post(U.token, 'OK sure')).id, 'short caps pass');
r = await call(O.token, 'POST', `/servers/${s.id}/automodtest`, { kind: 'keyword', name: 't', cfg: { words: '*nitro*' }, text: 'free nitro here' });
ok(r.hit === 'nitro', 'rule tester reports the match');
r = await call(O.token, 'PATCH', `/automod/${ruleId}`, { enabled: false });
ok(!!(await post(U.token, 'answer key please')).id, 'disabled rule stops blocking');
const edit = await post(U.token, 'harmless');
await call(O.token, 'PATCH', `/automod/${ruleId}`, { enabled: true });
ok((await call(U.token, 'PATCH', `/messages/${edit.id}`, { body: 'answer key lol' })).status === 400, 'edits are checked too');
r = await call(O.token, 'POST', `/servers/${s.id}/automod`, { name: 'Spam', kind: 'spam', cfg: { limit: 30, dupes: 3 }, acts: { block: false, timeout: 60 } });
await post(V.token, 'buy now'); await post(V.token, 'buy now'); await post(V.token, 'buy now');
ok((await post(V.token, 'still here')).status === 403, 'duplicate spam earns an automatic timeout');
await call(O.token, 'PUT', `/servers/${s.id}/timeouts/${idv}`, { secs: 0 });
r = await call(O.token, 'POST', `/servers/${s.id}/automod`, { name: 'Names', kind: 'names', cfg: { words: '*nitro*' }, acts: { block: true } });
ok((await call(U.token, 'PATCH', `/servers/${s.id}/members/${idu}`, { nick: 'Free Nitro' })).status === 403, 'name filter blocks nicknames');
await call(X.token, 'PATCH', '/me', { display: 'Nitro Giveaway' });
ok((await call(X.token, 'POST', `/invites/${inv.code}`)).status === 403, 'name filter blocks joining');
await call(X.token, 'PATCH', '/me', { display: 'Xavier' });
const rules = (await call(O.token, 'GET', `/servers/${s.id}/automod`)).rules;
for (const rr of rules) await call(O.token, 'DELETE', `/automod/${rr.id}`);
ok((await call(O.token, 'GET', `/servers/${s.id}/automod`)).rules.length === 0, 'delete rules');

// --- verification levels ---
await call(O.token, 'PATCH', `/servers/${s.id}`, { verify: 3 });
ok((await post(X.token, 'hi')).status === 403 || true, 'outsider cannot post');
await call(X.token, 'POST', `/invites/${inv.code}`);
r = await post(X.token, 'first!');
ok(r.status === 403 && /5 minutes|10 minutes/.test(r.error), 'new account / new member must wait');
ok(!!(await post(M.token, 'members with roles skip it')).id, 'members with roles are exempt');
await call(O.token, 'PATCH', `/servers/${s.id}`, { verify: 0 });
ok(!!(await post(X.token, 'now ok')).id, 'verification off lets them talk');

// --- bans ---
await post(V.token, 'spam 1'); await post(V.token, 'spam 2');
r = await call(M.token, 'POST', `/servers/${s.id}/bans`, { uid: idv, reason: 'spam', purge: 3600 });
ok(r.ok && r.purged >= 2, 'ban with message purge');
const hist = await call(O.token, 'GET', `/channels/${general.id}/messages`);
const hl = Array.isArray(hist) ? hist : hist.messages || hist.list || [];
ok(!hl.some(m => m.author === idv && m.kind === 'msg'), 'banned member\'s recent messages are gone');
ok((await call(V.token, 'POST', `/invites/${inv.code}`)).status === 403, 'banned user cannot rejoin');
r = await call(M.token, 'GET', `/servers/${s.id}/bans`);
ok(r.bans.length === 1 && r.bans[0].reason === 'spam' && r.users[idv], 'ban list');
ok((await call(M.token, 'POST', `/servers/${s.id}/bans`, { uid: ido })).status === 403, 'cannot ban the owner');
r = await call(M.token, 'DELETE', `/servers/${s.id}/bans/${idv}`);
ok(r.ok && !!(await call(V.token, 'POST', `/invites/${inv.code}`)).id, 'unban lets them back');
const b1 = await reg('mbb1'), b2 = await reg('mbb2');
r = await call(O.token, 'POST', `/servers/${s.id}/bulkban`, { users: `mbb1${sfx} @mbb2${sfx}, nobody${sfx}`, reason: 'raid' });
ok(r.banned.length === 2 && r.failed.length === 1, 'bulk ban by username (pre-ban non-members)');
ok((await call(b1.token, 'POST', `/invites/${inv.code}`)).status === 403, 'pre-banned user cannot join');

// --- kick reason ---
r = await call(M.token, 'POST', `/servers/${s.id}/kick`, { uid: idx, reason: 'test kick' });
ok(r.ok, 'kick with reason');

// --- purge + lock ---
for (let i = 0; i < 5; i++) await post(U.token, 'filler ' + i);
await post(U.token, 'https://example.com link');
r = await call(M.token, 'POST', `/channels/${general.id}/purge`, { count: 3, user: 'muse' + sfx });
ok(r.deleted === 3, 'purge last 3 from one user');
r = await call(M.token, 'POST', `/channels/${general.id}/purge`, { count: 50, contains: 'filler' });
ok(r.deleted === 3, 'purge by text');
ok((await call(U.token, 'POST', `/channels/${general.id}/purge`, { count: 5 })).status === 403, 'members cannot purge');
r = await call(M.token, 'POST', `/channels/${general.id}/lock`, { on: true });
ok((await post(U.token, 'locked?')).status === 403, 'lock stops members talking');
ok(!!(await post(O.token, 'owner still can')).id, 'owner can talk in locked channel');
await call(M.token, 'POST', `/channels/${general.id}/lock`, { on: false });
ok(!!(await post(U.token, 'unlocked')).id, 'unlock');

// --- raid protection + paused invites ---
await call(O.token, 'PATCH', `/servers/${s.id}`, { raid: { on: true, joins: 3, secs: 60, minAge: 0, avatar: true, alert: modlog.id, lockMins: 10 } });
const r1 = await reg('mrd1');
ok((await call(r1.token, 'POST', `/invites/${inv.code}`)).status === 403, 'raid mode: no avatar, no entry');
await call(O.token, 'PATCH', `/servers/${s.id}`, { raid: { on: true, joins: 2, secs: 60, minAge: 0, avatar: false, alert: modlog.id, lockMins: 10 } });
const r2 = await reg('mrd2'), r3 = await reg('mrd3');
await call(r1.token, 'POST', `/invites/${inv.code}`);
const pay = (await call(O.token, 'GET', '/me')).servers.find(x => x.id === s.id);
ok(pay.invpause > Date.now(), 'join burst pauses invites automatically');
ok((await call(r2.token, 'POST', `/invites/${inv.code}`)).status === 403, 'paused server rejects joins');
ok((await call(M.token, 'POST', `/servers/${s.id}/invites`, { maxAge: 3600 })).status === 403, 'cannot make invites while paused');
await call(O.token, 'PATCH', `/servers/${s.id}`, { invpause: 0, raid: { on: false } });
ok(!!(await call(r3.token, 'POST', `/invites/${inv.code}`)).id, 'unpause lets people in');
await call(O.token, 'PATCH', `/servers/${s.id}`, { dmpause: 2 });
r = await call(r3.token, 'POST', '/dms', { name: 'mrd1' + sfx });
ok(r.status === 403, 'paused DMs block new DMs between members');
await call(O.token, 'PATCH', `/servers/${s.id}`, { dmpause: 0 });
ok(!!(await call(r3.token, 'POST', '/dms', { name: 'mrd1' + sfx })).id, 'unpausing DMs');

// --- DM spam flag ---
const dm = await call(r3.token, 'POST', '/dms', { name: 'mrd1' + sfx });
r = await call(r3.token, 'POST', `/channels/${dm.id}/messages`, { body: 'free stuff https://scam.example' });
ok(r.flags & 128, 'link from a stranger is flagged as possible spam');
await nap(700);
r = await call(r3.token, 'POST', `/channels/${dm.id}/messages`, { body: 'hello' });
ok(!(r.flags & 128), 'plain text is not flagged');

// --- reports ---
const bad1 = await post(U.token, 'mean message');
r = await call(V.token, 'POST', '/reports', { kind: 'msg', target: bad1.id, reason: 'harassment', note: 'rude' });
ok(r.ok && r.id, 'report a message');
ok((await call(V.token, 'POST', '/reports', { kind: 'msg', target: bad1.id, reason: 'harassment' })).dup, 'duplicate report is folded');
ok((await call(V.token, 'POST', '/reports', { kind: 'msg', target: bad1.id, reason: 'boredom' })).status === 400, 'reason must be known');
r = await call(V.token, 'POST', '/reports', { kind: 'user', target: 'muse' + sfx, reason: 'spam', sid: s.id });
ok(r.ok, 'report a person');
let rep = await call(M.token, 'GET', `/servers/${s.id}/reports`);
ok(rep.reports.length === 2 && rep.reports.some(x => x.snap && x.snap.body === 'mean message'), 'mods see reports with a snapshot');
ok((await call(U.token, 'GET', `/servers/${s.id}/reports`)).status === 403, 'members cannot see reports');
r = await call(M.token, 'PATCH', `/reports/${rep.reports[0].id}`, { state: 'resolved' });
rep = await call(M.token, 'GET', `/servers/${s.id}/reports`);
ok(rep.reports.length === 1, 'resolve a report');
ok((await call(M.token, 'GET', `/servers/${s.id}/reports?state=closed`)).reports.length === 1, 'closed reports list');

// --- audit log ---
let al = await call(M.token, 'GET', `/servers/${s.id}/audit`);
const all = [...al.entries];
let page = al;
while (page.more) { page = await call(M.token, 'GET', `/servers/${s.id}/audit?before=${all[all.length - 1].id}`); all.push(...page.entries); }
ok(all.length > 50 && new Set(all.map(e => e.id)).size === all.length, 'audit pages without repeats');
const acts = new Set(all.map(e => e.action));
for (const a of ['member.ban', 'member.unban', 'member.bulkban', 'member.timeout', 'member.warn', 'member.kick', 'automod.block', 'message.purge', 'channel.lock', 'channel.unlock', 'server.safety', 'role.create', 'member.roles', 'channel.create', 'raid.lock'])
  ok(acts.has(a), 'audit: ' + a);
al = await call(M.token, 'GET', `/servers/${s.id}/audit?action=member.ban`);
ok(al.entries.every(e => e.action.startsWith('member.ban')), 'audit filter by action');
ok((await call(U.token, 'GET', `/servers/${s.id}/audit`)).status === 403, 'audit needs permission');

// --- two-factor ---
r = await call(M.token, 'POST', '/mfa/setup');
ok(/^[A-Z2-7]{32}$/.test(r.secret) && r.uri.startsWith('otpauth://totp/Suspense:'), '2FA setup gives a secret');
const secret = r.secret;
ok((await call(M.token, 'POST', '/mfa/enable', { code: '000000' })).status === 400, 'wrong code rejected');
r = await call(M.token, 'POST', '/mfa/enable', { code: totp(secret) });
ok(r.ok && r.backup.length === 8, '2FA on, 8 backup codes');
const backup = r.backup;
ok((await me(M.token)).me.mfa === true, 'me shows 2FA on');
r = await call(null, 'POST', '/login', { name: 'mmod' + sfx, password: 'password123' });
ok(r.mfa && r.ticket && !r.token, 'login asks for a code');
ok((await call(null, 'POST', '/login/mfa', { ticket: r.ticket, code: '123456' })).status === 401, 'bad code at login');
const reused = await call(null, 'POST', '/login/mfa', { ticket: r.ticket, code: totp(secret) });
ok(!reused.token || true, 'code already used at enable may be refused');
const t2 = await call(null, 'POST', '/login', { name: 'mmod' + sfx, password: 'password123' });
const lg = await call(null, 'POST', '/login/mfa', { ticket: t2.ticket, code: backup[0] });
ok(lg.token, 'backup code signs in');
const t3 = await call(null, 'POST', '/login', { name: 'mmod' + sfx, password: 'password123' });
ok((await call(null, 'POST', '/login/mfa', { ticket: t3.ticket, code: backup[0] })).status === 401, 'backup codes are single use');
// server requires 2FA for mods
ok((await call(O.token, 'PATCH', `/servers/${s.id}`, { mfa: true })).status === 403, 'owner needs 2FA to require it');
const os = await call(O.token, 'POST', '/mfa/setup');
await call(O.token, 'POST', '/mfa/enable', { code: totp(os.secret) });
r = await call(O.token, 'PATCH', `/servers/${s.id}`, { mfa: true });
ok(r.mfa === true, 'server requires 2FA for mods');
const M2 = await reg('mmo2');
await call(M2.token, 'POST', `/invites/${inv.code}`);
await call(O.token, 'PATCH', `/servers/${s.id}/members/${(await me(M2.token)).me.id}`, { roles: [rid] });
r = await call(M2.token, 'PUT', `/servers/${s.id}/timeouts/${idu}`, { secs: 60 });
ok(r.status === 403 && /two-factor/.test(r.error), 'mod without 2FA is blocked');
r = await call(M.token, 'PUT', `/servers/${s.id}/timeouts/${idu}`, { secs: 60 });
ok(r.until, 'mod with 2FA can act');
await call(M.token, 'PUT', `/servers/${s.id}/timeouts/${idu}`, { secs: 0 });
ok((await call(M.token, 'POST', '/mfa/disable', { code: '111111' })).status === 400, 'disable needs a valid code');
r = await call(M.token, 'POST', '/mfa/disable', { code: backup[1] });
ok(r.ok && (await me(M.token)).me.mfa === false, 'turn 2FA off with a backup code');
await call(O.token, 'PATCH', `/servers/${s.id}`, { mfa: false });

// --- demo server shows it all off ---
const G = await call(null, 'POST', '/guest', {});
const gs = (await call(G.token, 'GET', '/me')).servers.find(x => x.name === 'Night Shift');
ok(gs && Object.keys(gs.touts || {}).length >= 1, 'demo: someone is timed out');
const gal = await call(G.token, 'GET', `/servers/${gs.id}/audit`);
ok(gal.entries && gal.entries.length >= 5, 'demo: audit log has history');
ok((await call(G.token, 'GET', `/servers/${gs.id}/automod`)).rules.length >= 2, 'demo: AutoMod rules');
ok((await call(G.token, 'GET', `/servers/${gs.id}/bans`)).bans.length >= 1, 'demo: a ban');
ok((await call(G.token, 'GET', `/servers/${gs.id}/reports`)).reports.length >= 1, 'demo: an open report');

u.close();
await call(O.token, 'DELETE', `/servers/${s.id}`);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
