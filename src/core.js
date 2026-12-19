// Core Durable Object: the whole app state lives here (single instance).
// SQLite for durable data, hibernatable WebSockets for realtime, voice state
// lives in each socket's attachment so it survives hibernation.

const MAX_FILE = 8 * 1024 * 1024;
const CHUNK = 1024 * 1024;
const MAX_VOICE = 10;
const NAME_RE = /^[a-z0-9_.]{2,24}$/;
const COLORS = ['#c2410c', '#0f766e', '#4d7c0f', '#1d4ed8', '#9333ea', '#be123c', '#a16207', '#0e7490', '#7c2d12', '#15803d', '#6d28d9', '#b45309'];

let lastT = 0, seq = 0;
export function newId() {
  const t = Date.now();
  if (t === lastT) seq++; else { lastT = t; seq = 0; }
  return (t * 1024 + (seq % 1024)).toString(36).padStart(11, '0');
}
function code(n = 8) {
  const a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = crypto.getRandomValues(new Uint8Array(n));
  return [...r].map(x => a[x % a.length]).join('');
}
function token() {
  const r = crypto.getRandomValues(new Uint8Array(32));
  return [...r].map(x => x.toString(16).padStart(2, '0')).join('');
}
function hex(buf) { return [...new Uint8Array(buf)].map(x => x.toString(16).padStart(2, '0')).join(''); }
async function hashPw(pw, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: 100000 }, key, 256);
  return hex(bits);
}
function safeEq(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (m) => { throw new HttpError(400, m); };
const forbid = (m = 'Not allowed') => { throw new HttpError(403, m); };
const missing = (m = 'Not found') => { throw new HttpError(404, m); };
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });
const str = (v, max, field) => {
  if (typeof v !== 'string') bad(`${field} is required`);
  v = v.trim();
  if (!v) bad(`${field} is required`);
  if (v.length > max) bad(`${field} is too long (max ${max})`);
  return v;
};

export class Core {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    this.rate = new Map();
    this.migrate();
  }

  migrate() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, display TEXT NOT NULL, pass TEXT NOT NULL, salt TEXT NOT NULL,
        avatar TEXT, color TEXT NOT NULL, status TEXT NOT NULL DEFAULT '', bio TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, uid TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS servers (id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT, owner TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS members (sid TEXT NOT NULL, uid TEXT NOT NULL, joined INTEGER NOT NULL, PRIMARY KEY (sid, uid));
      CREATE INDEX IF NOT EXISTS members_uid ON members(uid);
      CREATE TABLE IF NOT EXISTS channels (id TEXT PRIMARY KEY, sid TEXT, kind TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', topic TEXT NOT NULL DEFAULT '',
        pos INTEGER NOT NULL DEFAULT 0, last TEXT);
      CREATE INDEX IF NOT EXISTS channels_sid ON channels(sid);
      CREATE TABLE IF NOT EXISTS dm_members (ch TEXT NOT NULL, uid TEXT NOT NULL, PRIMARY KEY (ch, uid));
      CREATE INDEX IF NOT EXISTS dm_uid ON dm_members(uid);
      CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, ch TEXT NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL, reply TEXT,
        att TEXT, edited INTEGER, kind TEXT NOT NULL DEFAULT 'msg');
      CREATE INDEX IF NOT EXISTS messages_ch ON messages(ch, id);
      CREATE TABLE IF NOT EXISTS reactions (mid TEXT NOT NULL, emoji TEXT NOT NULL, uid TEXT NOT NULL, PRIMARY KEY (mid, emoji, uid));
      CREATE TABLE IF NOT EXISTS emojis (id TEXT PRIMARY KEY, sid TEXT NOT NULL, name TEXT NOT NULL, file TEXT NOT NULL, animated INTEGER NOT NULL DEFAULT 0, creator TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS emojis_sid ON emojis(sid);
      CREATE TABLE IF NOT EXISTS invites (code TEXT PRIMARY KEY, sid TEXT NOT NULL, creator TEXT NOT NULL, created INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS reads (uid TEXT NOT NULL, ch TEXT NOT NULL, last TEXT NOT NULL, PRIMARY KEY (uid, ch));
      CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, owner TEXT NOT NULL, mime TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL,
        w INTEGER, h INTEGER, chunks INTEGER NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS chunks (fid TEXT NOT NULL, idx INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (fid, idx));
    `);
    try { this.sql.exec('ALTER TABLE users ADD COLUMN guest INTEGER NOT NULL DEFAULT 0'); } catch {}
  }

  // ---------- helpers ----------
  one(q, ...a) { return this.sql.exec(q, ...a).toArray()[0] || null; }
  all(q, ...a) { return this.sql.exec(q, ...a).toArray(); }

  userPublic(u) {
    if (!u) return null;
    return { id: u.id, name: u.name, display: u.display, avatar: u.avatar, color: u.color, status: u.status, bio: u.bio, guest: !!u.guest };
  }
  getUser(id) { return this.userPublic(this.one('SELECT * FROM users WHERE id=?', id)); }

  auth(req) {
    const h = req.headers.get('authorization') || '';
    const t = h.startsWith('Bearer ') ? h.slice(7) : new URL(req.url).searchParams.get('token');
    if (!t) return null;
    const s = this.one('SELECT uid FROM sessions WHERE token=?', t);
    if (!s) return null;
    return this.one('SELECT * FROM users WHERE id=?', s.uid);
  }

  channel(id) { return this.one('SELECT * FROM channels WHERE id=?', id); }
  isMember(sid, uid) { return !!this.one('SELECT 1 AS x FROM members WHERE sid=? AND uid=?', sid, uid); }
  canSee(ch, uid) {
    if (!ch) return false;
    if (ch.sid) return this.isMember(ch.sid, uid);
    return !!this.one('SELECT 1 AS x FROM dm_members WHERE ch=? AND uid=?', ch.id, uid);
  }
  audience(ch) {
    if (ch.sid) return this.all('SELECT uid FROM members WHERE sid=?', ch.sid).map(r => r.uid);
    return this.all('SELECT uid FROM dm_members WHERE ch=?', ch.id).map(r => r.uid);
  }
  serverAudience(sid) { return this.all('SELECT uid FROM members WHERE sid=?', sid).map(r => r.uid); }
  contacts(uid) {
    return this.all(`SELECT DISTINCT uid FROM members WHERE sid IN (SELECT sid FROM members WHERE uid=?)
      UNION SELECT DISTINCT uid FROM dm_members WHERE ch IN (SELECT ch FROM dm_members WHERE uid=?)`, uid, uid).map(r => r.uid);
  }
  server(sid) { return this.one('SELECT * FROM servers WHERE id=?', sid); }
  requireOwner(sid, uid) {
    const s = this.server(sid);
    if (!s) missing('Server not found');
    if (s.owner !== uid) forbid('Only the server owner can do that');
    return s;
  }

  send(uids, msg) {
    const data = JSON.stringify(msg);
    for (const uid of new Set(uids)) {
      for (const ws of this.ctx.getWebSockets(uid)) {
        try { ws.send(data); } catch {}
      }
    }
  }
  sendCid(cid, msg) {
    const data = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets('c:' + cid)) { try { ws.send(data); } catch {} }
  }
  online(uid) { return this.ctx.getWebSockets(uid).some(w => w.readyState === 1); }

  throttle(uid, key, n, ms) {
    const k = uid + key, now = Date.now();
    const arr = (this.rate.get(k) || []).filter(t => now - t < ms);
    if (arr.length >= n) throw new HttpError(429, 'Slow down a little');
    arr.push(now);
    this.rate.set(k, arr);
  }

  serverPayload(s, uid) {
    const channels = this.all('SELECT id, sid, kind, name, topic, pos, last FROM channels WHERE sid=? ORDER BY pos, id', s.id);
    const members = this.all('SELECT uid FROM members WHERE sid=? ORDER BY joined', s.id).map(r => r.uid);
    const emojis = this.all('SELECT id, sid, name, animated, creator FROM emojis WHERE sid=? ORDER BY name', s.id);
    return { id: s.id, name: s.name, icon: s.icon, owner: s.owner, channels, members, emojis };
  }
  dmPayload(chId) {
    const ch = this.channel(chId);
    const users = this.all('SELECT uid FROM dm_members WHERE ch=?', chId).map(r => r.uid);
    return { id: ch.id, kind: 'dm', users, last: ch.last };
  }

  voiceStates() {
    const out = [];
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment();
      if (a && a.voice) out.push({ cid: a.cid, uid: a.uid, ...a.voice });
    }
    return out;
  }

  ready(user, cid) {
    const uid = user.id;
    const servers = this.all('SELECT s.* FROM servers s JOIN members m ON m.sid=s.id WHERE m.uid=? ORDER BY m.joined', uid).map(s => this.serverPayload(s, uid));
    const dms = this.all('SELECT ch FROM dm_members WHERE uid=?', uid).map(r => this.dmPayload(r.ch));
    const uids = new Set([uid, ...this.contacts(uid)]);
    const users = {};
    for (const id of uids) users[id] = this.getUser(id);
    const reads = {};
    for (const r of this.all('SELECT ch, last FROM reads WHERE uid=?', uid)) reads[r.ch] = r.last;
    const visible = new Set([...servers.flatMap(s => s.channels.map(c => c.id)), ...dms.map(d => d.id)]);
    const voice = this.voiceStates().filter(v => visible.has(v.ch));
    const online = [...uids].filter(id => this.online(id));
    // DM unread counts
    const dmUnread = {};
    for (const d of dms) {
      const r = reads[d.id] || '';
      const c = this.one('SELECT COUNT(*) AS n FROM messages WHERE ch=? AND id>? AND author<>?', d.id, r, uid);
      if (c && c.n) dmUnread[d.id] = c.n;
    }
    return { t: 'ready', cid, me: { ...this.userPublic(user) }, users, servers, dms, reads, voice, online, dmUnread };
  }

  // ---------- HTTP ----------
  async fetch(req) {
    const url = new URL(req.url);
    try {
      if (url.pathname === '/ws') return this.openSocket(req);
      if (url.pathname.startsWith('/f/')) return this.serveFile(url.pathname.split('/')[2], req);
      if (url.pathname.startsWith('/e/')) {
        const e = this.one('SELECT file FROM emojis WHERE id=?', url.pathname.split('/')[2]);
        if (!e) return new Response('no emoji', { status: 404 });
        return this.serveFile(e.file, req);
      }
      return await this.api(req, url);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e.stack || e);
      return json({ error: 'Something broke on our end' }, 500);
    }
  }

  async body(req) {
    try { return await req.json(); } catch { bad('Bad JSON'); }
  }

  async api(req, url) {
    const p = url.pathname.replace(/^\/api/, '').split('/').filter(Boolean);
    const m = req.method;
    const route = `${m} /${p.map((x, i) => (i % 2 === 1 ? ':' : x)).join('/')}`;

    if (route === 'POST /register') return this.register(await this.body(req));
    if (route === 'POST /login') return this.login(await this.body(req));
    if (route === 'POST /guest') return this.guest(req);

    const me = this.auth(req);
    if (route === 'GET /invites/:') return this.peekInvite(me, p[1]);
    if (!me) throw new HttpError(401, 'Not signed in');

    switch (route) {
      case 'POST /logout': {
        const t = (req.headers.get('authorization') || '').slice(7);
        this.sql.exec('DELETE FROM sessions WHERE token=?', t);
        return json({ ok: true });
      }
      case 'GET /me': return json(this.ready(me, null));
      case 'POST /claim': return this.claim(me, await this.body(req));
      case 'PATCH /me': return this.updateMe(me, await this.body(req));
      case 'POST /upload': return this.upload(me, req);
      case 'POST /servers': return this.createServer(me, await this.body(req));
      case 'PATCH /servers/:': return this.updateServer(me, p[1], await this.body(req));
      case 'DELETE /servers/:': return this.deleteServer(me, p[1]);
      case 'POST /servers/:/leave': return this.leaveServer(me, p[1]);
      case 'POST /servers/:/invites': return this.createInvite(me, p[1]);
      case 'POST /servers/:/channels': return this.createChannel(me, p[1], await this.body(req));
      case 'POST /servers/:/emojis': return this.createEmoji(me, p[1], await this.body(req));
      case 'POST /servers/:/kick': return this.kick(me, p[1], await this.body(req));
      case 'DELETE /emojis/:': return this.deleteEmoji(me, p[1]);
      case 'GET /invites/:': return this.peekInvite(me, p[1]);
      case 'POST /invites/:': return this.useInvite(me, p[1]);
      case 'PATCH /channels/:': return this.updateChannel(me, p[1], await this.body(req));
      case 'DELETE /channels/:': return this.deleteChannel(me, p[1]);
      case 'GET /channels/:/messages': return this.history(me, p[1], url);
      case 'POST /channels/:/messages': return this.postMessage(me, p[1], await this.body(req));
      case 'POST /channels/:/read': return this.markRead(me, p[1], await this.body(req));
      case 'PATCH /messages/:': return this.editMessage(me, p[1], await this.body(req));
      case 'DELETE /messages/:': return this.deleteMessage(me, p[1]);
      case 'PUT /messages/:/reactions': return this.react(me, p[1], await this.body(req));
      case 'POST /dms': return this.openDm(me, await this.body(req));
      case 'GET /users/:': {
        const u = this.one('SELECT * FROM users WHERE id=? OR name=?', p[1], p[1].toLowerCase());
        if (!u) missing('No one by that name');
        return json(this.userPublic(u));
      }
    }
    missing('Unknown endpoint');
  }

  // ---------- accounts ----------
  async register(b) {
    const name = str(b.name, 24, 'Username').toLowerCase();
    if (!NAME_RE.test(name)) bad('Usernames are 2-24 characters: letters, numbers, _ and .');
    const pw = typeof b.password === 'string' ? b.password : '';
    if (pw.length < 8) bad('Password needs at least 8 characters');
    if (pw.length > 200) bad('Password is too long');
    if (this.one('SELECT 1 AS x FROM users WHERE name=?', name)) bad('That username is taken');
    const display = (typeof b.display === 'string' && b.display.trim()) ? str(b.display, 32, 'Display name') : name;
    const id = newId(), salt = code(16);
    const pass = await hashPw(pw, salt);
    const color = COLORS[Math.floor(Math.random() * COLORS.length)];
    this.sql.exec('INSERT INTO users (id,name,display,pass,salt,color,created) VALUES (?,?,?,?,?,?,?)', id, name, display, pass, salt, color, Date.now());
    const t = token();
    this.sql.exec('INSERT INTO sessions VALUES (?,?,?)', t, id, Date.now());
    return json({ token: t });
  }

  // ---------- guests ----------
  async guest(req) {
    const ip = req.headers.get('cf-connecting-ip') || 'local';
    this.throttle('ip:' + ip, 'guest', 10, 3600000);
    const id = newId();
    const n = Math.floor(1000 + Math.random() * 9000);
    const name = 'guest' + code(6).toLowerCase().replace(/[^a-z0-9]/g, 'x');
    const salt = code(16);
    const pass = await hashPw(token(), salt);
    const color = COLORS[Math.floor(Math.random() * COLORS.length)];
    this.sql.exec('INSERT INTO users (id,name,display,pass,salt,color,created,guest) VALUES (?,?,?,?,?,?,?,1)', id, name, `Guest ${n}`, pass, salt, color, Date.now());
    const t = token();
    this.sql.exec('INSERT INTO sessions VALUES (?,?,?)', t, id, Date.now());
    this.seedDemo(id);
    return json({ token: t });
  }

  demoUser(name, display, color, status) {
    const u = this.one('SELECT id FROM users WHERE name=?', name);
    if (u) return u.id;
    const id = newId();
    this.sql.exec('INSERT INTO users (id,name,display,pass,salt,color,status,created) VALUES (?,?,?,?,?,?,?,?)', id, name, display, 'x', 'x', color, status, Date.now());
    return id;
  }

  seedDemo(uid) {
    const mila = this.demoUser('mila', 'Mila', '#be123c', 'finals week');
    const theo = this.demoUser('theo', 'Theo', '#0f766e', '');
    const jun = this.demoUser('jun', 'Jun', '#1d4ed8', 'in the lab');
    const now = Date.now();
    const sid = newId();
    this.sql.exec('INSERT INTO servers VALUES (?,?,?,?,?)', sid, 'Night Shift', null, uid, now);
    for (const m of [uid, mila, theo, jun]) this.sql.exec('INSERT INTO members VALUES (?,?,?)', sid, m, now);
    const general = newId(), clips = newId();
    this.sql.exec('INSERT INTO channels (id,sid,kind,name,topic,pos) VALUES (?,?,?,?,?,?)', general, sid, 'text', 'general', '', 0);
    this.sql.exec('INSERT INTO channels (id,sid,kind,name,pos) VALUES (?,?,?,?,?)', clips, sid, 'text', 'clips', 1);
    this.sql.exec('INSERT INTO channels (id,sid,kind,name,pos) VALUES (?,?,?,?,?)', newId(), sid, 'voice', 'Lounge', 100);
    this.sql.exec('INSERT INTO channels (id,sid,kind,name,pos) VALUES (?,?,?,?,?)', newId(), sid, 'voice', 'Study room', 101);
    const say = (ch, who, body, reply) => {
      const id = newId();
      this.sql.exec('INSERT INTO messages (id,ch,author,body,reply) VALUES (?,?,?,?,?)', id, ch, who, body, reply || null);
      this.sql.exec('UPDATE channels SET last=? WHERE id=?', id, ch);
      return id;
    };
    const react = (mid, e, ...who) => { for (const w of who) this.sql.exec('INSERT INTO reactions VALUES (?,?,?)', mid, e, w); };
    say(general, mila, 'who is awake');
    say(general, theo, 'unfortunately');
    const a = say(general, jun, 'chem final is in **9 hours** and i just found out it covers ch 12');
    react(a, '💀', mila, theo);
    say(general, mila, 'ch 12 was literally on the review sheet jun');
    say(general, mila, '||i also did not read the review sheet||');
    const b = say(general, theo, 'voice in 10? we can split the chapters');
    react(b, '👍', mila, jun);
    say(general, jun, 'yes please', b);
    say(general, theo, `<@${uid}> you in?`);
    say(clips, theo, 'saved this for the group chat archive');
    say(clips, mila, '```\nprint("hello from the night shift")\n```');
    // a DM
    const dm = newId();
    this.sql.exec("INSERT INTO channels (id,sid,kind) VALUES (?,NULL,'dm')", dm);
    this.sql.exec('INSERT INTO dm_members VALUES (?,?)', dm, uid);
    this.sql.exec('INSERT INTO dm_members VALUES (?,?)', dm, mila);
    say(dm, mila, 'hey! welcome to Suspense');
    say(dm, mila, 'try the emoji picker, or hop in the Lounge');
  }

  async claim(me, b) {
    if (!me.guest) bad('Already a full account');
    const name = str(b.name, 24, 'Username').toLowerCase();
    if (!NAME_RE.test(name)) bad('Usernames are 2-24 characters: letters, numbers, _ and .');
    if (this.one('SELECT 1 AS x FROM users WHERE name=? AND id<>?', name, me.id)) bad('That username is taken');
    const pw = typeof b.password === 'string' ? b.password : '';
    if (pw.length < 8) bad('Password needs at least 8 characters');
    const salt = code(16), pass = await hashPw(pw, salt);
    const display = me.display.startsWith('Guest ') ? (typeof b.display === 'string' && b.display.trim() ? b.display.trim().slice(0, 32) : name) : me.display;
    this.sql.exec('UPDATE users SET name=?, pass=?, salt=?, guest=0, display=? WHERE id=?', name, pass, salt, display, me.id);
    const pub = this.getUser(me.id);
    this.send([me.id, ...this.contacts(me.id)], { t: 'user', user: pub });
    return json(pub);
  }

  async login(b) {
    const name = (typeof b.name === 'string' ? b.name : '').trim().toLowerCase();
    const u = this.one('SELECT * FROM users WHERE name=?', name);
    const pw = typeof b.password === 'string' ? b.password : '';
    // hash anyway so timing doesn't reveal which usernames exist
    const h = await hashPw(pw, u ? u.salt : 'nosaltnosalt');
    if (!u || !safeEq(h, u.pass)) throw new HttpError(401, 'Wrong username or password');
    const t = token();
    this.sql.exec('INSERT INTO sessions VALUES (?,?,?)', t, u.id, Date.now());
    return json({ token: t });
  }

  async updateMe(me, b) {
    const u = { ...me };
    if (b.display !== undefined) u.display = str(b.display, 32, 'Display name');
    if (b.status !== undefined) u.status = typeof b.status === 'string' ? b.status.trim().slice(0, 80) : '';
    if (b.bio !== undefined) u.bio = typeof b.bio === 'string' ? b.bio.trim().slice(0, 300) : '';
    if (b.color !== undefined) { if (!/^#[0-9a-f]{6}$/i.test(b.color)) bad('Bad color'); u.color = b.color; }
    if (b.avatar !== undefined) {
      if (b.avatar === null) u.avatar = null;
      else { const f = this.one('SELECT * FROM files WHERE id=? AND owner=?', b.avatar, me.id); if (!f || !f.mime.startsWith('image/')) bad('Avatar must be an image you uploaded'); u.avatar = f.id; }
    }
    if (b.newPassword !== undefined) {
      const h = await hashPw(String(b.password || ''), me.salt);
      if (!safeEq(h, me.pass)) bad('Current password is wrong');
      if (String(b.newPassword).length < 8) bad('Password needs at least 8 characters');
      u.salt = code(16); u.pass = await hashPw(String(b.newPassword), u.salt);
    }
    this.sql.exec('UPDATE users SET display=?, status=?, bio=?, color=?, avatar=?, pass=?, salt=? WHERE id=?', u.display, u.status, u.bio, u.color, u.avatar, u.pass, u.salt, me.id);
    const pub = this.getUser(me.id);
    this.send([me.id, ...this.contacts(me.id)], { t: 'user', user: pub });
    return json(pub);
  }

  // ---------- files ----------
  async upload(me, req) {
    this.throttle(me.id, 'up', 20, 60000);
    const mime = (req.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim().toLowerCase();
    const name = decodeURIComponent(req.headers.get('x-name') || 'file').replace(/[\/\\]/g, '_').slice(0, 120) || 'file';
    const buf = new Uint8Array(await req.arrayBuffer());
    if (!buf.length) bad('Empty file');
    if (buf.length > MAX_FILE) bad('Files are capped at 8 MB for now');
    const w = parseInt(req.headers.get('x-w')) || null, h = parseInt(req.headers.get('x-h')) || null;
    const id = newId();
    const n = Math.ceil(buf.length / CHUNK);
    for (let i = 0; i < n; i++) this.sql.exec('INSERT INTO chunks VALUES (?,?,?)', id, i, buf.subarray(i * CHUNK, (i + 1) * CHUNK));
    this.sql.exec('INSERT INTO files VALUES (?,?,?,?,?,?,?,?,?)', id, me.id, mime, name, buf.length, w, h, n, Date.now());
    return json({ id, mime, name, size: buf.length, w, h });
  }

  serveFile(id, req) {
    const f = this.one('SELECT * FROM files WHERE id=?', id || '');
    if (!f) return new Response('not found', { status: 404 });
    const parts = this.all('SELECT data FROM chunks WHERE fid=? ORDER BY idx', id).map(r => new Uint8Array(r.data));
    const body = new Uint8Array(f.size);
    let o = 0;
    for (const p of parts) { body.set(p, o); o += p.length; }
    const inline = /^(image|video|audio)\//.test(f.mime) && f.mime !== 'image/svg+xml';
    return new Response(body, {
      headers: {
        'content-type': inline ? f.mime : 'application/octet-stream',
        'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${f.name.replace(/"/g, '')}"`,
        'cache-control': 'public, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
      },
    });
  }

  fileMeta(id, uid) {
    const f = this.one('SELECT id, mime, name, size, w, h, owner FROM files WHERE id=?', id);
    if (!f || f.owner !== uid) bad('Attachment not found');
    const { owner, ...rest } = f;
    return rest;
  }

  // ---------- servers ----------
  createServer(me, b) {
    this.throttle(me.id, 'srv', 5, 60000);
    const name = str(b.name, 40, 'Server name');
    const icon = b.icon ? this.fileMeta(b.icon, me.id).id : null;
    const sid = newId(), now = Date.now();
    this.sql.exec('INSERT INTO servers VALUES (?,?,?,?,?)', sid, name, icon, me.id, now);
    this.sql.exec('INSERT INTO members VALUES (?,?,?)', sid, me.id, now);
    this.sql.exec('INSERT INTO channels (id,sid,kind,name,pos) VALUES (?,?,?,?,?)', newId(), sid, 'text', 'general', 0);
    this.sql.exec('INSERT INTO channels (id,sid,kind,name,pos) VALUES (?,?,?,?,?)', newId(), sid, 'voice', 'Lounge', 100);
    const s = this.serverPayload(this.server(sid), me.id);
    this.send([me.id], { t: 'server', server: s });
    return json(s);
  }

  updateServer(me, sid, b) {
    const s = this.requireOwner(sid, me.id);
    const name = b.name !== undefined ? str(b.name, 40, 'Server name') : s.name;
    let icon = s.icon;
    if (b.icon !== undefined) icon = b.icon ? this.fileMeta(b.icon, me.id).id : null;
    this.sql.exec('UPDATE servers SET name=?, icon=? WHERE id=?', name, icon, sid);
    const out = this.serverPayload(this.server(sid), me.id);
    this.send(this.serverAudience(sid), { t: 'server', server: out });
    return json(out);
  }

  deleteServer(me, sid) {
    this.requireOwner(sid, me.id);
    const aud = this.serverAudience(sid);
    const chs = this.all('SELECT id FROM channels WHERE sid=?', sid).map(c => c.id);
    for (const ch of chs) this.wipeChannel(ch);
    this.sql.exec('DELETE FROM members WHERE sid=?', sid);
    this.sql.exec('DELETE FROM emojis WHERE sid=?', sid);
    this.sql.exec('DELETE FROM invites WHERE sid=?', sid);
    this.sql.exec('DELETE FROM servers WHERE id=?', sid);
    this.send(aud, { t: 'server.gone', id: sid });
    return json({ ok: true });
  }

  wipeChannel(ch) {
    this.kickVoice(ch);
    this.sql.exec('DELETE FROM reactions WHERE mid IN (SELECT id FROM messages WHERE ch=?)', ch);
    this.sql.exec('DELETE FROM messages WHERE ch=?', ch);
    this.sql.exec('DELETE FROM reads WHERE ch=?', ch);
    this.sql.exec('DELETE FROM channels WHERE id=?', ch);
  }

  kickVoice(ch, uid) {
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment();
      if (a && a.voice && a.voice.ch === ch && (!uid || a.uid === uid)) this.leaveVoice(ws, a);
    }
  }

  leaveServer(me, sid) {
    const s = this.server(sid);
    if (!s || !this.isMember(sid, me.id)) missing('Server not found');
    if (s.owner === me.id) bad('Owners can\'t leave their own server. Delete it instead.');
    this.removeMember(sid, me.id);
    return json({ ok: true });
  }

  removeMember(sid, uid) {
    for (const c of this.all('SELECT id FROM channels WHERE sid=?', sid)) this.kickVoice(c.id, uid);
    this.sql.exec('DELETE FROM members WHERE sid=? AND uid=?', sid, uid);
    this.send([uid], { t: 'server.gone', id: sid });
    this.send(this.serverAudience(sid), { t: 'member.remove', sid, uid });
  }

  kick(me, sid, b) {
    this.requireOwner(sid, me.id);
    if (b.uid === me.id) bad('You can\'t kick yourself');
    if (!this.isMember(sid, b.uid)) missing('Not a member');
    this.removeMember(sid, b.uid);
    return json({ ok: true });
  }

  createInvite(me, sid) {
    if (!this.isMember(sid, me.id)) missing('Server not found');
    const existing = this.one('SELECT code FROM invites WHERE sid=? AND creator=?', sid, me.id);
    if (existing) return json({ code: existing.code });
    const c = code(8);
    this.sql.exec('INSERT INTO invites (code,sid,creator,created) VALUES (?,?,?,?)', c, sid, me.id, Date.now());
    return json({ code: c });
  }

  peekInvite(me, c) {
    const inv = this.one('SELECT * FROM invites WHERE code=?', c);
    if (!inv) missing('That invite is invalid or expired');
    const s = this.server(inv.sid);
    const n = this.one('SELECT COUNT(*) AS n FROM members WHERE sid=?', s.id).n;
    const online = this.serverAudience(s.id).filter(u => this.online(u)).length;
    return json({ server: { id: s.id, name: s.name, icon: s.icon }, members: n, online, joined: !!me && this.isMember(s.id, me.id), inviter: this.getUser(inv.creator) });
  }

  useInvite(me, c) {
    const inv = this.one('SELECT * FROM invites WHERE code=?', c);
    if (!inv) missing('That invite is invalid or expired');
    const sid = inv.sid;
    if (!this.isMember(sid, me.id)) {
      this.sql.exec('INSERT INTO members VALUES (?,?,?)', sid, me.id, Date.now());
      this.sql.exec('UPDATE invites SET uses=uses+1 WHERE code=?', c);
      const aud = this.serverAudience(sid);
      const users = {};
      for (const u of aud) users[u] = this.getUser(u);
      this.send(aud.filter(u => u !== me.id), { t: 'member.add', sid, user: this.getUser(me.id), online: true });
      const s = this.serverPayload(this.server(sid), me.id);
      const visible = new Set(s.channels.map(c => c.id));
      const general = s.channels.find(c => c.kind === 'text');
      if (general) this.systemMessage(general.id, me.id, 'join');
      this.send([me.id], { t: 'server', server: s, users, voice: this.voiceStates().filter(v => visible.has(v.ch)), online: aud.filter(u => this.online(u)) });
      return json(s);
    }
    return json(this.serverPayload(this.server(sid), me.id));
  }

  // ---------- channels ----------
  createChannel(me, sid, b) {
    this.requireOwner(sid, me.id);
    const kind = b.kind === 'voice' ? 'voice' : 'text';
    let name = str(b.name, 40, 'Channel name');
    if (kind === 'text') name = name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9\-_]/g, '') || 'channel';
    const max = this.one('SELECT MAX(pos) AS p FROM channels WHERE sid=? AND kind=?', sid, kind);
    const pos = (max && max.p !== null) ? max.p + 1 : (kind === 'voice' ? 100 : 0);
    const id = newId();
    this.sql.exec('INSERT INTO channels (id,sid,kind,name,pos) VALUES (?,?,?,?,?)', id, sid, kind, name, pos);
    const ch = this.channel(id);
    this.send(this.serverAudience(sid), { t: 'channel', channel: ch });
    return json(ch);
  }

  updateChannel(me, id, b) {
    const ch = this.channel(id);
    if (!ch || !ch.sid) missing('Channel not found');
    this.requireOwner(ch.sid, me.id);
    let name = b.name !== undefined ? str(b.name, 40, 'Channel name') : ch.name;
    if (ch.kind === 'text') name = name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9\-_]/g, '') || ch.name;
    const topic = b.topic !== undefined ? String(b.topic).trim().slice(0, 200) : ch.topic;
    this.sql.exec('UPDATE channels SET name=?, topic=? WHERE id=?', name, topic, id);
    const out = this.channel(id);
    this.send(this.serverAudience(ch.sid), { t: 'channel', channel: out });
    return json(out);
  }

  deleteChannel(me, id) {
    const ch = this.channel(id);
    if (!ch || !ch.sid) missing('Channel not found');
    this.requireOwner(ch.sid, me.id);
    if (ch.kind === 'text' && this.one("SELECT COUNT(*) AS n FROM channels WHERE sid=? AND kind='text'", ch.sid).n <= 1) bad('A server needs at least one text channel');
    const aud = this.serverAudience(ch.sid);
    this.wipeChannel(id);
    this.send(aud, { t: 'channel.gone', id, sid: ch.sid });
    return json({ ok: true });
  }

  // ---------- emojis ----------
  createEmoji(me, sid, b) {
    if (!this.isMember(sid, me.id)) missing('Server not found');
    this.throttle(me.id, 'emo', 20, 60000);
    const name = str(b.name, 32, 'Emoji name').replace(/[^a-zA-Z0-9_]/g, '_');
    if (name.length < 2) bad('Emoji names need at least 2 characters');
    if (this.one('SELECT 1 AS x FROM emojis WHERE sid=? AND name=?', sid, name)) bad(`:${name}: already exists here`);
    if (this.one('SELECT COUNT(*) AS n FROM emojis WHERE sid=?', sid).n >= 200) bad('This server is at the 200 emoji limit');
    const f = this.fileMeta(b.file, me.id);
    if (!/^image\/(png|gif|webp|jpeg)$/.test(f.mime)) bad('Emoji must be a PNG, GIF, WEBP or JPEG');
    if (f.size > 512 * 1024) bad('Emoji images are capped at 512 KB');
    const id = newId();
    this.sql.exec('INSERT INTO emojis VALUES (?,?,?,?,?,?)', id, sid, name, f.id, f.mime === 'image/gif' ? 1 : 0, me.id);
    const e = this.one('SELECT id, sid, name, animated, creator FROM emojis WHERE id=?', id);
    this.send(this.serverAudience(sid), { t: 'emoji', emoji: e });
    return json(e);
  }

  deleteEmoji(me, id) {
    const e = this.one('SELECT * FROM emojis WHERE id=?', id);
    if (!e) missing('Emoji not found');
    const s = this.server(e.sid);
    if (e.creator !== me.id && s.owner !== me.id) forbid();
    this.sql.exec('DELETE FROM emojis WHERE id=?', id);
    this.send(this.serverAudience(e.sid), { t: 'emoji.gone', id, sid: e.sid });
    return json({ ok: true });
  }

  // ---------- DMs ----------
  openDm(me, b) {
    const name = String(b.name || '').trim().toLowerCase().replace(/^@/, '');
    const other = this.one('SELECT * FROM users WHERE name=? OR id=?', name, String(b.uid || ''));
    if (!other) missing('No one goes by that username');
    if (other.id === me.id) bad('That\'s you');
    const existing = this.one(`SELECT a.ch FROM dm_members a JOIN dm_members b ON a.ch=b.ch WHERE a.uid=? AND b.uid=?
      AND (SELECT COUNT(*) FROM dm_members c WHERE c.ch=a.ch)=2`, me.id, other.id);
    if (existing) return json({ ...this.dmPayload(existing.ch), user: this.userPublic(other) });
    const id = newId();
    this.sql.exec("INSERT INTO channels (id,sid,kind) VALUES (?,NULL,'dm')", id);
    this.sql.exec('INSERT INTO dm_members VALUES (?,?)', id, me.id);
    this.sql.exec('INSERT INTO dm_members VALUES (?,?)', id, other.id);
    const d = this.dmPayload(id);
    this.send([me.id, other.id], { t: 'dm', dm: d, users: { [me.id]: this.getUser(me.id), [other.id]: this.userPublic(other) }, online: [me.id, other.id].filter(u => this.online(u)) });
    return json({ ...d, user: this.userPublic(other) });
  }

  // ---------- messages ----------
  msgOut(m) {
    const reacts = {};
    for (const r of this.all('SELECT emoji, uid FROM reactions WHERE mid=?', m.id)) (reacts[r.emoji] ||= []).push(r.uid);
    let reply = null;
    if (m.reply) {
      const r = this.one('SELECT id, author, body, att FROM messages WHERE id=?', m.reply);
      reply = r ? { id: r.id, author: r.author, body: r.body.slice(0, 200), att: !!(r.att && r.att !== '[]') } : { id: m.reply, gone: true };
    }
    return { id: m.id, ch: m.ch, author: m.author, body: m.body, kind: m.kind, edited: m.edited, att: m.att ? JSON.parse(m.att) : [], reply, reactions: Object.entries(reacts).map(([e, users]) => ({ e, users })) };
  }

  history(me, chId, url) {
    const ch = this.channel(chId);
    if (!this.canSee(ch, me.id)) missing('Channel not found');
    if (ch.kind === 'voice') return json({ messages: [], users: {} });
    const before = url.searchParams.get('before') || 'zzzzzzzzzzzz';
    const limit = Math.min(100, parseInt(url.searchParams.get('limit')) || 50);
    const rows = this.all('SELECT * FROM messages WHERE ch=? AND id<? ORDER BY id DESC LIMIT ?', chId, before, limit).reverse();
    const messages = rows.map(m => this.msgOut(m));
    const users = {};
    for (const m of messages) {
      for (const id of [m.author, m.reply && m.reply.author]) if (id && !users[id]) users[id] = this.getUser(id);
    }
    return json({ messages, users, more: rows.length === limit });
  }

  systemMessage(chId, uid, kind) {
    const id = newId();
    this.sql.exec('INSERT INTO messages (id,ch,author,body,kind) VALUES (?,?,?,?,?)', id, chId, uid, '', kind);
    this.sql.exec('UPDATE channels SET last=? WHERE id=?', id, chId);
    const ch = this.channel(chId);
    this.send(this.audience(ch), { t: 'msg', msg: this.msgOut(this.one('SELECT * FROM messages WHERE id=?', id)) });
  }

  postMessage(me, chId, b) {
    const ch = this.channel(chId);
    if (!this.canSee(ch, me.id) || ch.kind === 'voice') missing('Channel not found');
    this.throttle(me.id, 'msg', 8, 5000);
    const body = typeof b.body === 'string' ? b.body.replace(/\s+$/, '').replace(/^\n+/, '') : '';
    if (body.length > 4000) bad('Messages are capped at 4000 characters');
    const att = [];
    for (const fid of (Array.isArray(b.files) ? b.files.slice(0, 10) : [])) att.push({ type: 'file', ...this.fileMeta(fid, me.id) });
    if (b.gif && typeof b.gif === 'object') {
      const g = b.gif;
      const ok = (u) => typeof u === 'string' && /^https:\/\/[a-z0-9.-]+\.(klipy\.com|giphy\.com|klipy\.co)\//i.test(u);
      if (!ok(g.url) || (g.mp4 && !ok(g.mp4))) bad('That GIF link isn\'t from a supported source');
      att.push({ type: 'gif', url: g.url, mp4: g.mp4 || null, w: +g.w || 0, h: +g.h || 0, title: String(g.title || '').slice(0, 100), src: String(g.src || '') });
    }
    if (!body && !att.length) bad('Message is empty');
    let reply = null;
    if (b.reply) {
      const r = this.one('SELECT id FROM messages WHERE id=? AND ch=?', String(b.reply), chId);
      if (r) reply = r.id;
    }
    const id = newId();
    this.sql.exec('INSERT INTO messages (id,ch,author,body,reply,att) VALUES (?,?,?,?,?,?)', id, chId, me.id, body, reply, att.length ? JSON.stringify(att) : null);
    this.sql.exec('UPDATE channels SET last=? WHERE id=?', id, chId);
    this.sql.exec('INSERT INTO reads VALUES (?,?,?) ON CONFLICT(uid,ch) DO UPDATE SET last=excluded.last', me.id, chId, id);
    const out = this.msgOut(this.one('SELECT * FROM messages WHERE id=?', id));
    this.send(this.audience(ch), { t: 'msg', msg: out, nonce: b.nonce || null });
    return json(out);
  }

  editMessage(me, id, b) {
    const m = this.one('SELECT * FROM messages WHERE id=?', id);
    if (!m || m.author !== me.id || m.kind !== 'msg') missing('Message not found');
    const body = typeof b.body === 'string' ? b.body.trim() : '';
    if (!body && !m.att) bad('Message is empty');
    if (body.length > 4000) bad('Messages are capped at 4000 characters');
    this.sql.exec('UPDATE messages SET body=?, edited=? WHERE id=?', body, Date.now(), id);
    const out = this.msgOut(this.one('SELECT * FROM messages WHERE id=?', id));
    this.send(this.audience(this.channel(m.ch)), { t: 'msg.edit', msg: out });
    return json(out);
  }

  deleteMessage(me, id) {
    const m = this.one('SELECT * FROM messages WHERE id=?', id);
    if (!m) missing('Message not found');
    const ch = this.channel(m.ch);
    const owner = ch.sid && this.server(ch.sid).owner === me.id;
    if (m.author !== me.id && !owner) forbid();
    this.sql.exec('DELETE FROM reactions WHERE mid=?', id);
    this.sql.exec('DELETE FROM messages WHERE id=?', id);
    if (ch.last === id) {
      const prev = this.one('SELECT id FROM messages WHERE ch=? ORDER BY id DESC LIMIT 1', ch.id);
      this.sql.exec('UPDATE channels SET last=? WHERE id=?', prev ? prev.id : null, ch.id);
    }
    this.send(this.audience(ch), { t: 'msg.gone', id, ch: ch.id });
    return json({ ok: true });
  }

  react(me, id, b) {
    const m = this.one('SELECT * FROM messages WHERE id=?', id);
    if (!m) missing('Message not found');
    const ch = this.channel(m.ch);
    if (!this.canSee(ch, me.id)) missing('Message not found');
    this.throttle(me.id, 'react', 20, 5000);
    const e = String(b.emoji || '');
    if (!e || e.length > 64) bad('Bad emoji');
    if (e.startsWith('<')) {
      if (!/^<a?:[A-Za-z0-9_]{2,32}:[0-9a-z]{11}>$/.test(e)) bad('Bad emoji');
    } else if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}#*0-9]\uFE0F?\u20E3/u.test(e) || e.length > 16) bad('Bad emoji');
    const has = this.one('SELECT 1 AS x FROM reactions WHERE mid=? AND emoji=? AND uid=?', id, e, me.id);
    if (has) this.sql.exec('DELETE FROM reactions WHERE mid=? AND emoji=? AND uid=?', id, e, me.id);
    else {
      const n = this.one('SELECT COUNT(DISTINCT emoji) AS n FROM reactions WHERE mid=?', id).n;
      if (n >= 20 && !this.one('SELECT 1 AS x FROM reactions WHERE mid=? AND emoji=?', id, e)) bad('That message has too many reactions');
      this.sql.exec('INSERT INTO reactions VALUES (?,?,?)', id, e, me.id);
    }
    this.send(this.audience(ch), { t: 'react', mid: id, ch: ch.id, e, uid: me.id, on: !has });
    return json({ ok: true });
  }

  markRead(me, chId, b) {
    const ch = this.channel(chId);
    if (!this.canSee(ch, me.id)) missing('Channel not found');
    const last = String(b.id || ch.last || '');
    if (!last) return json({ ok: true });
    this.sql.exec('INSERT INTO reads VALUES (?,?,?) ON CONFLICT(uid,ch) DO UPDATE SET last=MAX(last, excluded.last)', me.id, chId, last);
    this.send([me.id], { t: 'read', ch: chId, id: last });
    return json({ ok: true });
  }

  // ---------- realtime ----------
  openSocket(req) {
    if (req.headers.get('upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
    const me = this.auth(req);
    if (!me) return new Response('unauthorized', { status: 401 });
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const cid = code(10);
    const wasOnline = this.online(me.id);
    this.ctx.acceptWebSocket(server, [me.id, 'c:' + cid]);
    server.serializeAttachment({ uid: me.id, cid, voice: null });
    server.send(JSON.stringify(this.ready(me, cid)));
    if (!wasOnline) this.send(this.contacts(me.id).filter(u => u !== me.id), { t: 'presence', uid: me.id, online: true });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    const a = ws.deserializeAttachment();
    if (!a) return;
    try {
      switch (m.t) {
        case 'ping': ws.send('{"t":"pong"}'); break;
        case 'typing': {
          const ch = this.channel(m.ch);
          if (!this.canSee(ch, a.uid)) return;
          this.send(this.audience(ch).filter(u => u !== a.uid), { t: 'typing', ch: ch.id, uid: a.uid });
          break;
        }
        case 'voice.join': this.joinVoice(ws, a, m); break;
        case 'voice.leave': this.leaveVoice(ws, a); break;
        case 'voice.state': {
          if (!a.voice) return;
          for (const k of ['muted', 'deaf', 'video', 'screen']) if (typeof m[k] === 'boolean') a.voice[k] = m[k];
          ws.serializeAttachment(a);
          this.send(this.audience(this.channel(a.voice.ch)), { t: 'voice', ch: a.voice.ch, cid: a.cid, uid: a.uid, state: a.voice });
          break;
        }
        case 'rtc': {
          if (!a.voice || typeof m.to !== 'string') return;
          // only relay between peers in the same voice channel
          const peers = this.ctx.getWebSockets('c:' + m.to);
          const pa = peers[0] && peers[0].deserializeAttachment();
          if (!pa || !pa.voice || pa.voice.ch !== a.voice.ch) return;
          this.sendCid(m.to, { t: 'rtc', from: a.cid, uid: a.uid, data: m.data });
          break;
        }
        case 'ring.decline': {
          const ch = this.channel(m.ch);
          if (!ch || ch.kind !== 'dm' || !this.canSee(ch, a.uid)) return;
          this.send(this.audience(ch).filter(u => u !== a.uid), { t: 'ring.declined', ch: ch.id, uid: a.uid });
          this.send([a.uid], { t: 'ring.stop', ch: ch.id });
          break;
        }
      }
    } catch (e) {
      ws.send(JSON.stringify({ t: 'error', error: e.message }));
    }
  }

  joinVoice(ws, a, m) {
    const ch = this.channel(m.ch);
    if (!this.canSee(ch, a.uid) || (ch.kind !== 'voice' && ch.kind !== 'dm')) return ws.send(JSON.stringify({ t: 'error', error: 'Can\'t join that call' }));
    const inRoom = this.voiceStates().filter(v => v.ch === ch.id);
    if (inRoom.length >= MAX_VOICE) return ws.send(JSON.stringify({ t: 'error', error: 'That call is full' }));
    // one call per user at a time: boot their other sockets out of calls
    for (const other of this.ctx.getWebSockets(a.uid)) {
      const oa = other.deserializeAttachment();
      if (oa && oa.voice && oa.cid !== a.cid) this.leaveVoice(other, oa);
    }
    if (a.voice) this.leaveVoice(ws, a);
    a.voice = { ch: ch.id, muted: !!m.muted, deaf: !!m.deaf, video: false, screen: false, since: Date.now() };
    ws.serializeAttachment(a);
    const aud = this.audience(ch);
    this.send(aud, { t: 'voice', ch: ch.id, cid: a.cid, uid: a.uid, state: a.voice });
    ws.send(JSON.stringify({ t: 'voice.peers', ch: ch.id, peers: inRoom.map(v => ({ cid: v.cid, uid: v.uid })) }));
    if (ch.kind === 'dm') {
      const here = new Set(inRoom.map(v => v.uid));
      const others = aud.filter(u => u !== a.uid && !here.has(u));
      if (others.length) this.send(others, { t: 'ring', ch: ch.id, from: a.uid });
      if (!inRoom.length) this.systemMessage(ch.id, a.uid, 'call');
    }
  }

  leaveVoice(ws, a) {
    if (!a.voice) return;
    const chId = a.voice.ch;
    a.voice = null;
    try { ws.serializeAttachment(a); } catch {}
    const ch = this.channel(chId);
    if (!ch) return;
    this.send(this.audience(ch), { t: 'voice', ch: chId, cid: a.cid, uid: a.uid, state: null });
    if (ch.kind === 'dm' && !this.voiceStates().some(v => v.ch === chId)) {
      this.send(this.audience(ch), { t: 'ring.stop', ch: chId });
    }
  }

  async webSocketClose(ws) { this.cleanup(ws); }
  async webSocketError(ws) { this.cleanup(ws); }
  cleanup(ws) {
    const a = ws.deserializeAttachment();
    if (!a) return;
    if (a.voice) this.leaveVoice(ws, a);
    ws.serializeAttachment(null);
    const still = this.ctx.getWebSockets(a.uid).filter(w => w !== ws && w.readyState === 1);
    if (!still.length) this.send(this.contacts(a.uid).filter(u => u !== a.uid), { t: 'presence', uid: a.uid, online: false });
  }
}
