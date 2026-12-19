// Privacy: end-to-end encryption plumbing (account keys, device linking,
// encrypted key backups), encrypted channels, disappearing messages,
// view-once media, and the optional sign-in providers (Google, phone, email
// codes) that only switch on when their secrets are configured.
// The server never sees plaintext of encrypted messages: it stores and relays
// sealed envelopes and public keys.
import { json, bad, forbid, missing, newId, token } from './util.js';

const B64 = /^[A-Za-z0-9+/=_-]*$/;
const TTLS = [0, 30, 300, 3600, 28800, 86400, 604800, 2419200];
const LINK_TTL = 10 * 60000;

export function migratePrivacy(sql, addCol) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS e2e_keys (uid TEXT PRIMARY KEY, ecdh TEXT NOT NULL, sig TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS e2e_old (uid TEXT NOT NULL, sig TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS e2e_backup (uid TEXT PRIMARY KEY, data TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS e2e_links (id TEXT PRIMARY KEY, uid TEXT NOT NULL, pub TEXT NOT NULL, name TEXT, payload TEXT, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS once_views (mid TEXT NOT NULL, fid TEXT NOT NULL, uid TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (mid, fid, uid));
    CREATE TABLE IF NOT EXISTS codes (k TEXT PRIMARY KEY, code TEXT NOT NULL, at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, data TEXT);
  `);
  addCol('messages', 'e2e TEXT');
  addCol('messages', 'ment TEXT');
  addCol('messages', 'expires INTEGER');
  addCol('channels', 'e2e INTEGER NOT NULL DEFAULT 0');
  addCol('channels', 'ttl INTEGER NOT NULL DEFAULT 0');
  addCol('users', 'google TEXT');
  addCol('users', 'phone TEXT');
  addCol('users', 'email TEXT');
  addCol('users', 'emailok INTEGER NOT NULL DEFAULT 0');
}

// A sealed envelope: AES-GCM ciphertext plus the content key wrapped for each
// recipient account, signed by the sender's account key.
export function checkEnvelope(e, author) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) bad('Bad encrypted message');
  const s = (v, max) => typeof v === 'string' && v.length <= max && B64.test(v);
  if (e.v !== 1 || !s(e.eph, 200) || !s(e.iv, 40) || !s(e.ct, 200000) || !s(e.sig, 200) || e.from !== author) bad('Bad encrypted message');
  if (!e.keys || typeof e.keys !== 'object') bad('Bad encrypted message');
  const ks = Object.entries(e.keys);
  if (!ks.length || ks.length > 250) bad('Bad encrypted message');
  for (const [k, v] of ks) if (!/^[0-9a-z]{11}$/.test(k) || !s(v, 400)) bad('Bad encrypted message');
  if (e.key && !s(e.key, 64)) bad('Bad encrypted message');
  const out = { v: 1, from: e.from, eph: e.eph, iv: e.iv, ct: e.ct, sig: e.sig, keys: e.keys };
  if (e.key) out.key = e.key;
  return JSON.stringify(out);
}
const cleanPub = (j) => {
  if (!j || typeof j !== 'object' || j.kty !== 'EC' || j.crv !== 'P-256' || typeof j.x !== 'string' || typeof j.y !== 'string' || j.d) bad('Bad public key');
  return JSON.stringify({ kty: 'EC', crv: 'P-256', x: j.x.slice(0, 64), y: j.y.slice(0, 64) });
};

export function installPrivacy(P) {
  const prev = {};
  for (const k of ['chanOut', 'dmPayload', 'msgOut', 'routeServer', 'alarm', 'serveFile', 'api', 'deleteMessage', 'search', 'editMessage', 'forward', 'schedule', 'scheduledList']) prev[k] = P[k];

  Object.assign(P, {
    chanOut(c) {
      const o = prev.chanOut.call(this, c);
      if (o && c) {
        if (this.isE2eChannel(c)) o.e2e = true;
        if (c.ttl) o.ttl = c.ttl;
      }
      return o;
    },
    isE2eChannel(c) {
      if (!c || !c.sid) return false;
      if (c.e2e) return true;
      if (c.kind === 'thread' && c.parent) { const p = this.one('SELECT e2e FROM channels WHERE id=?', c.parent); return !!(p && p.e2e); }
      return false;
    },
    // every DM member has published keys: plaintext would be a downgrade
    dmAllKeyed(chId) {
      const r = this.one('SELECT COUNT(*) AS n, SUM(CASE WHEN k.uid IS NULL THEN 0 ELSE 1 END) AS k FROM dm_members d LEFT JOIN e2e_keys k ON k.uid=d.uid WHERE d.ch=?', chId);
      return r && r.n > 0 && r.n === r.k;
    },
    markOnce(fid) {
      const f = this.one('SELECT meta FROM files WHERE id=?', fid);
      const meta = f && f.meta ? JSON.parse(f.meta) : {};
      meta.once = true;
      this.sql.exec('UPDATE files SET meta=? WHERE id=?', JSON.stringify(meta), fid);
    },
    recipients(me, chId) {
      const ch = this.channel(chId);
      if (!ch || !this.canSee(ch, me.id)) missing('Channel not found');
      const base = ch.kind === 'thread' && ch.parent ? this.channel(ch.parent) : ch;
      const uids = this.audience(base);
      const e2e = ch.sid ? this.isE2eChannel(ch) : this.dmAllKeyed(ch.id);
      if (!e2e) return json({ e2e: false, users: [] });
      return json({ e2e: true, users: uids, ...JSON.parse(this.getKeys(me, uids.slice(0, 250).join(','), true)) });
    },
    dmPayload(chId) {
      const d = prev.dmPayload.call(this, chId);
      const c = this.channel(chId);
      if (c && c.ttl) d.ttl = c.ttl;
      return d;
    },
    msgOut(m) {
      const o = prev.msgOut.call(this, m);
      if (m.e2e) o.e2e = JSON.parse(m.e2e);
      if (m.expires) o.expires = m.expires;
      if (o.reply && !o.reply.gone) { const r = this.one('SELECT e2e FROM messages WHERE id=?', o.reply.id); if (r && r.e2e) o.reply.e2e = true; }
      if (o.att && o.att.some(a => a.once)) {
        const seen = new Set(this.all('SELECT fid || \':\' || uid AS k FROM once_views WHERE mid=?', m.id).map(r => r.k));
        o.att = o.att.map(a => a.once ? { ...a, viewed: [...seen].filter(k => k.startsWith(a.id + ':')).map(k => k.split(':')[1]) } : a);
      }
      return o;
    },
    // envelope + disappearing timer for a new message (called from postMessage)
    sealFor(me, ch, b) {
      const out = { e2e: null, ment: null, expires: null };
      if (b.e2e != null) {
        out.e2e = checkEnvelope(b.e2e, me.id);
        if (Array.isArray(b.ment)) out.ment = [...new Set(b.ment.map(String).filter(x => /^[0-9a-z]{11}$|^&[0-9a-z]{11}$/.test(x)))].slice(0, 50).map(x => `<@${x}>`).join(' ') || null;
      } else if (!me.bot && !me.demo && (this.isE2eChannel(ch) || (!ch.sid && ch.kind === 'dm' && this.dmAllKeyed(ch.id)))) {
        if (b.body || (Array.isArray(b.files) && b.files.length) || b.gif) bad('This chat is end-to-end encrypted. Refresh the app.');
      }
      if (ch.ttl) out.expires = Date.now() + ch.ttl * 1000;
      return out;
    },
    search(me, url) {
      return prev.search.call(this, me, url);
    },
    editMessage(me, id, b) {
      const m = this.one('SELECT * FROM messages WHERE id=?', id);
      if (!m || !m.e2e) {
        if (m && m.author === me.id && b.e2e) bad('That message isn\'t encrypted');
        return prev.editMessage.call(this, me, id, b);
      }
      if (m.author !== me.id) missing('Message not found');
      const e2e = checkEnvelope(b.e2e, me.id);
      const ment = Array.isArray(b.ment) ? (b.ment.map(String).filter(x => /^[0-9a-z]{11}$|^&[0-9a-z]{11}$/.test(x)).slice(0, 50).map(x => `<@${x}>`).join(' ') || null) : m.ment;
      this.sql.exec('UPDATE messages SET e2e=?, ment=?, edited=? WHERE id=?', e2e, ment, Date.now(), id);
      const out = this.msgOut(this.one('SELECT * FROM messages WHERE id=?', id));
      this.send(this.audience(this.channel(m.ch)), { t: 'msg.edit', msg: out });
      return json(out);
    },
    schedule(me, chId, b) {
      if (!b || !b.e2e) {
        const ch = this.channel(chId);
        if (ch && !me.bot && (this.isE2eChannel(ch) || (!ch.sid && this.dmAllKeyed(ch.id)))) bad('This chat is end-to-end encrypted. Refresh the app.');
        return prev.schedule.call(this, me, chId, b);
      }
      const ch = this.channel(chId);
      if (!ch || !this.canSee(ch, me.id) || ch.kind === 'voice' || ch.kind === 'stage') missing('Channel not found');
      const at = +b.at;
      if (!(at > Date.now() + 20000 && at < Date.now() + 30 * 864e5)) bad('Pick a time between a minute and 30 days from now');
      if (this.one('SELECT COUNT(*) AS n FROM scheduled WHERE uid=?', me.id).n >= 100) bad('You have 100 scheduled messages already');
      const e2e = JSON.parse(checkEnvelope(b.e2e, me.id));
      const ment = Array.isArray(b.ment) ? b.ment.map(String).filter(x => /^&?[0-9a-z]{11}$/.test(x)).slice(0, 50) : [];
      const id = newId();
      this.sql.exec('INSERT INTO scheduled (id,uid,ch,body,at,opts) VALUES (?,?,?,?,?,?)', id, me.id, chId, '', at, JSON.stringify({ silent: !!b.silent, reply: b.reply || null, e2e, ment }));
      this.armAlarm();
      const row = { id, ch: chId, body: '', at, e2e };
      this.send([me.id], { t: 'scheduled', item: row });
      return json(row);
    },
    scheduledList(me) {
      const items = this.all('SELECT id, ch, body, at, opts FROM scheduled WHERE uid=? ORDER BY at', me.id).map(r => {
        const o = r.opts ? JSON.parse(r.opts) : {};
        const { opts, ...rest } = r;
        return o.e2e ? { ...rest, e2e: o.e2e } : rest;
      });
      return json({ items });
    },
    forward(me, id, b) {
      const m = this.one('SELECT e2e FROM messages WHERE id=?', id);
      if (m && m.e2e) bad('Encrypted messages are forwarded from your device');
      return prev.forward.call(this, me, id, b);
    },
    deleteMessage(me, id) {
      const r = prev.deleteMessage.call(this, me, id);
      this.sql.exec('DELETE FROM once_views WHERE mid=?', id);
      return r;
    },

    // ---------- disappearing messages ----------
    purgeExpired() {
      const now = Date.now();
      const rows = this.all('SELECT id, ch, att FROM messages WHERE expires IS NOT NULL AND expires<=? LIMIT 500', now);
      for (const m of rows) {
        this.sql.exec('DELETE FROM reactions WHERE mid=?', m.id);
        this.sql.exec('DELETE FROM votes WHERE mid=?', m.id);
        this.sql.exec('DELETE FROM saved WHERE mid=?', m.id);
        this.sql.exec('DELETE FROM once_views WHERE mid=?', m.id);
        this.sql.exec('DELETE FROM messages WHERE id=?', m.id);
        if (m.att) for (const a of JSON.parse(m.att)) if (a.id && !this.one('SELECT 1 AS x FROM messages WHERE att LIKE ? LIMIT 1', `%"${a.id}"%`)) { this.sql.exec('DELETE FROM chunks WHERE fid=?', a.id); this.sql.exec('DELETE FROM files WHERE id=?', a.id); }
        const ch = this.channel(m.ch);
        if (ch) {
          if (ch.last === m.id) { const p = this.one('SELECT id FROM messages WHERE ch=? ORDER BY id DESC LIMIT 1', ch.id); this.sql.exec('UPDATE channels SET last=? WHERE id=?', p ? p.id : null, ch.id); }
          this.send(this.audience(ch), { t: 'msg.gone', id: m.id, ch: m.ch, expired: true });
        }
      }
    },
    async alarm() {
      try { this.purgeExpired(); } catch (e) { console.error('purge', e && e.message); }
      return prev.alarm.call(this);
    },
    setPrivacy(me, chId, b) {
      const ch = this.channel(chId);
      if (!ch || !this.canSee(ch, me.id)) missing('Channel not found');
      if (ch.sid) this.need(me.id, ch.sid, 'manageChannels');
      else if (ch.kind !== 'dm') bad('Not supported here');
      const sets = [];
      if (b.ttl !== undefined) {
        const ttl = +b.ttl;
        if (!TTLS.includes(ttl)) bad('Pick one of the timer options');
        if (ttl !== (ch.ttl || 0)) {
          this.sql.exec('UPDATE channels SET ttl=? WHERE id=?', ttl, chId);
          sets.push('ttl');
          this.systemMessage(chId, me.id, 'ttl', String(ttl));
        }
      }
      if (b.e2e !== undefined) {
        if (!ch.sid) bad('DMs are always encrypted when everyone has keys');
        if (!['text', 'news'].includes(ch.kind)) bad('Only text channels can be encrypted');
        const on = !!b.e2e;
        if (on !== !!ch.e2e) {
          this.sql.exec('UPDATE channels SET e2e=? WHERE id=?', on ? 1 : 0, chId);
          sets.push('e2e');
          this.systemMessage(chId, me.id, 'e2e', on ? '1' : '0');
          if (this.audit) this.audit(ch.sid, me.id, 'channel.update', chId, { name: ch.name, keys: ['e2e'] });
        }
      }
      if (sets.length) { if (ch.sid) this.pushServer(ch.sid); else this.sendDm(chId); }
      return json({ ok: true, ttl: this.channel(chId).ttl, e2e: !!this.channel(chId).e2e });
    },

    // ---------- view once ----------
    openOnce(me, mid, fid) {
      const m = this.one('SELECT * FROM messages WHERE id=?', mid);
      if (!m) missing('That photo is gone');
      const ch = this.channel(m.ch);
      if (!this.canSee(ch, me.id)) missing('That photo is gone');
      const a = (m.att ? JSON.parse(m.att) : []).find(x => x.id === fid && x.once);
      if (!a) missing('That photo is gone');
      if (m.author === me.id) forbid('View-once photos can\'t be reopened, even by you');
      if (this.one('SELECT 1 AS x FROM once_views WHERE mid=? AND fid=? AND uid=?', mid, fid, me.id)) forbid('You already opened this');
      this.sql.exec('INSERT INTO once_views (mid,fid,uid,at) VALUES (?,?,?,?)', mid, fid, me.id, Date.now());
      const f = this.one('SELECT * FROM files WHERE id=?', fid);
      if (!f) missing('That photo is gone');
      const parts = this.all('SELECT data FROM chunks WHERE fid=? ORDER BY idx', fid).map(r => new Uint8Array(r.data));
      const body = new Uint8Array(f.size);
      let o = 0;
      for (const p of parts) { body.set(p, o); o += p.length; }
      // everyone who can see it has opened it: drop the bytes
      const aud = this.audience(ch).filter(u => u !== m.author);
      const seen = this.one('SELECT COUNT(*) AS n FROM once_views WHERE mid=? AND fid=?', mid, fid).n;
      if (aud.length && seen >= aud.length) { this.sql.exec('DELETE FROM chunks WHERE fid=?', fid); this.sql.exec('UPDATE files SET size=0 WHERE id=?', fid); }
      this.send(this.audience(ch), { t: 'msg.edit', msg: this.msgOut(m) });
      return new Response(body, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
    },
    serveFile(id, req) {
      // view-once files are only handed out through openOnce
      const f = this.one('SELECT meta FROM files WHERE id=?', id || '');
      if (f && f.meta && JSON.parse(f.meta).once) return new Response('not found', { status: 404 });
      return prev.serveFile.call(this, id, req);
    },

    // ---------- keys ----------
    putKey(me, b) {
      if (me.bot) forbid();
      const ecdh = cleanPub(b.ecdh), sig = cleanPub(b.sig);
      const cur = this.one('SELECT * FROM e2e_keys WHERE uid=?', me.id);
      if (cur && !b.reset) {
        if (cur.ecdh === ecdh && cur.sig === sig) return json({ ok: true, at: cur.at });
        return json({ error: 'You already have keys on another device', code: 'exists' }, 409);
      }
      if (cur) {
        this.sql.exec('INSERT INTO e2e_old (uid,sig,at) VALUES (?,?,?)', me.id, cur.sig, cur.at);
        this.sql.exec('DELETE FROM e2e_old WHERE uid=? AND at NOT IN (SELECT at FROM e2e_old WHERE uid=? ORDER BY at DESC LIMIT 5)', me.id, me.id);
        this.sql.exec('DELETE FROM e2e_backup WHERE uid=?', me.id);
      }
      this.sql.exec('INSERT OR REPLACE INTO e2e_keys (uid,ecdh,sig,at) VALUES (?,?,?,?)', me.id, ecdh, sig, Date.now());
      // people who talk to this account should re-check it
      const peers = new Set([me.id]);
      for (const r of this.all('SELECT d2.uid FROM dm_members d1 JOIN dm_members d2 ON d1.ch=d2.ch WHERE d1.uid=?', me.id)) peers.add(r.uid);
      for (const r of this.all('SELECT m2.uid FROM members m1 JOIN members m2 ON m1.sid=m2.sid WHERE m1.uid=? LIMIT 5000', me.id)) peers.add(r.uid);
      this.send([...peers], { t: 'e2e.key', uid: me.id, reset: !!cur });
      return json({ ok: true, at: Date.now() });
    },
    getKeys(me, csv, raw) {
      const ids = String(csv || '').split(',').filter(x => /^[0-9a-z]{11}$/.test(x)).slice(0, 250);
      const keys = {};
      for (const id of ids) {
        const k = this.one('SELECT * FROM e2e_keys WHERE uid=?', id);
        if (k) keys[id] = { ecdh: JSON.parse(k.ecdh), sig: JSON.parse(k.sig), at: k.at, old: this.all('SELECT sig FROM e2e_old WHERE uid=? ORDER BY at DESC', id).map(r => JSON.parse(r.sig)) };
      }
      return raw ? JSON.stringify({ keys }) : json({ keys });
    },
    // a new device asks an existing one for the account key
    linkStart(me, b, req) {
      if (!this.one('SELECT 1 AS x FROM e2e_keys WHERE uid=?', me.id)) bad('This account has no keys yet');
      this.throttle(me.id, 'link', 6, 600000);
      const pub = cleanPub(b.pub);
      const id = newId();
      const ua = String(req.headers.get('user-agent') || '');
      const name = /iPhone|iPad/.test(ua) ? 'iPhone or iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'A browser';
      this.sql.exec('DELETE FROM e2e_links WHERE at<?', Date.now() - LINK_TTL);
      this.sql.exec('INSERT INTO e2e_links (id,uid,pub,name,at) VALUES (?,?,?,?,?)', id, me.id, pub, name, Date.now());
      this.send([me.id], { t: 'e2e.link', id, pub: JSON.parse(pub), name, at: Date.now() });
      return json({ id });
    },
    linkFinish(me, id, b) {
      const l = this.one('SELECT * FROM e2e_links WHERE id=? AND uid=?', id, me.id);
      if (!l || Date.now() - l.at > LINK_TTL) missing('That request expired');
      if (b.deny) { this.sql.exec('DELETE FROM e2e_links WHERE id=?', id); this.send([me.id], { t: 'e2e.linked', id, denied: true }); return json({ ok: true }); }
      const p = b.payload;
      if (!p || typeof p !== 'object' || typeof p.ct !== 'string' || p.ct.length > 20000 || typeof p.iv !== 'string' || !p.eph) bad('Bad payload');
      this.sql.exec('UPDATE e2e_links SET payload=? WHERE id=?', JSON.stringify({ ct: p.ct, iv: p.iv, eph: p.eph }), id);
      this.send([me.id], { t: 'e2e.linked', id });
      return json({ ok: true });
    },
    linkGet(me, id) {
      const l = this.one('SELECT * FROM e2e_links WHERE id=? AND uid=?', id, me.id);
      if (!l || Date.now() - l.at > LINK_TTL) missing('That request expired');
      if (!l.payload) return json({ waiting: true });
      this.sql.exec('DELETE FROM e2e_links WHERE id=?', id);
      return json({ payload: JSON.parse(l.payload) });
    },
    putBackup(me, b) {
      const d = b && b.data;
      if (!d || typeof d !== 'object' || typeof d.ct !== 'string' || d.ct.length > 20000 || typeof d.salt !== 'string' || typeof d.iv !== 'string' || !(+d.iter >= 100000)) bad('Bad backup');
      this.sql.exec('INSERT OR REPLACE INTO e2e_backup (uid,data,at) VALUES (?,?,?)', me.id, JSON.stringify({ ct: d.ct, salt: d.salt, iv: d.iv, iter: +d.iter }), Date.now());
      return json({ ok: true });
    },
    getBackup(me) {
      this.throttle(me.id, 'backup', 10, 3600000);
      const r = this.one('SELECT * FROM e2e_backup WHERE uid=?', me.id);
      return json(r ? { data: JSON.parse(r.data), at: r.at } : { data: null });
    },

    // ---------- sign-in providers ----------
    providers() {
      const e = this.env || {};
      return { google: !!(e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET), phone: !!(e.TWILIO_SID && e.TWILIO_TOKEN && e.TWILIO_VERIFY), email: !!(e.RESEND_KEY && e.MAIL_FROM) };
    },
    session(uid) {
      const t = token();
      this.sql.exec('INSERT INTO sessions (token,uid,created) VALUES (?,?,?)', t, uid, Date.now());
      return t;
    },
    async providerUser({ kind, id, display, email }) {
      const col = kind === 'google' ? 'google' : 'phone';
      const u = this.one(`SELECT * FROM users WHERE ${col}=?`, id);
      if (u) return u.id;
      const uid = newId();
      let name = String(display || email || 'user').toLowerCase().replace(/@.*/, '').replace(/[^a-z0-9_.]/g, '').slice(0, 20) || 'user';
      while (this.one('SELECT 1 AS x FROM users WHERE name=?', name)) name = name.slice(0, 16) + Math.floor(Math.random() * 9000 + 1000);
      const colors = ['#e5484d', '#f76b15', '#ffc53d', '#46a758', '#12a594', '#0090ff', '#8e4ec6', '#d6409f'];
      this.sql.exec(`INSERT INTO users (id,name,display,pass,salt,color,created,${col},email,emailok) VALUES (?,?,?,'','',?,?,?,?,?)`, uid, name, String(display || name).slice(0, 32), colors[Math.floor(Math.random() * colors.length)], Date.now(), id, email || null, email ? 1 : 0);
      return uid;
    },
    async googleStart(url) {
      if (!this.providers().google) return new Response('Google sign-in isn\'t set up', { status: 503 });
      const state = token();
      this.sql.exec('INSERT INTO codes (k,code,at) VALUES (?,?,?)', 'g:' + state, '1', Date.now());
      const q = new URLSearchParams({ client_id: this.env.GOOGLE_CLIENT_ID, redirect_uri: url.origin + '/api/auth/google/callback', response_type: 'code', scope: 'openid email profile', state, prompt: 'select_account' });
      return Response.redirect('https://accounts.google.com/o/oauth2/v2/auth?' + q, 302);
    },
    async googleCallback(url) {
      const state = url.searchParams.get('state') || '';
      const ok = this.one('SELECT * FROM codes WHERE k=?', 'g:' + state);
      this.sql.exec('DELETE FROM codes WHERE k=?', 'g:' + state);
      const fail = (m) => Response.redirect(url.origin + '/login#error=' + encodeURIComponent(m), 302);
      if (!ok || Date.now() - ok.at > 600000) return fail('That sign-in expired. Try again.');
      const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code: url.searchParams.get('code') || '', client_id: this.env.GOOGLE_CLIENT_ID, client_secret: this.env.GOOGLE_CLIENT_SECRET, redirect_uri: url.origin + '/api/auth/google/callback', grant_type: 'authorization_code' }) });
      if (!r.ok) return fail('Google said no. Try again.');
      const t = await r.json();
      const info = await (await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: 'Bearer ' + t.access_token } })).json().catch(() => null);
      if (!info || !info.sub) return fail('Couldn\'t read your Google account');
      const uid = await this.providerUser({ kind: 'google', id: info.sub, display: info.given_name || info.name, email: info.email_verified ? info.email : null });
      return Response.redirect(url.origin + '/login#token=' + this.session(uid), 302);
    },
    async twilio(path, form) {
      const r = await fetch(`https://verify.twilio.com/v2/Services/${this.env.TWILIO_VERIFY}/${path}`, { method: 'POST', headers: { authorization: 'Basic ' + btoa(this.env.TWILIO_SID + ':' + this.env.TWILIO_TOKEN), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
      return r.json().catch(() => ({}));
    },
    async phoneStart(b, req) {
      if (!this.providers().phone) bad('Phone sign-in isn\'t set up');
      const phone = String(b.phone || '').replace(/[^\d+]/g, '');
      if (!/^\+\d{8,15}$/.test(phone)) bad('Use the full number with country code, like +14155550123');
      this.throttle('ip:' + (req.headers.get('cf-connecting-ip') || ''), 'sms', 5, 3600000);
      this.throttle('ph:' + phone, 'sms', 3, 3600000);
      const r = await this.twilio('Verifications', { To: phone, Channel: 'sms' });
      if (r.status !== 'pending') bad('Couldn\'t send a code to that number');
      return json({ ok: true });
    },
    async phoneCheck(b) {
      if (!this.providers().phone) bad('Phone sign-in isn\'t set up');
      const phone = String(b.phone || '').replace(/[^\d+]/g, '');
      this.throttle('ph:' + phone, 'smscheck', 8, 3600000);
      const r = await this.twilio('VerificationCheck', { To: phone, Code: String(b.code || '').slice(0, 10) });
      if (r.status !== 'approved') bad('That code didn\'t work');
      const uid = await this.providerUser({ kind: 'phone', id: phone, display: b.display || 'user' });
      return json({ token: this.session(uid) });
    },
    async emailStart(me, b) {
      if (!this.providers().email) bad('Email isn\'t set up yet');
      const email = String(b.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 200) bad('That doesn\'t look like an email');
      this.throttle(me.id, 'email', 5, 3600000);
      const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
      this.sql.exec('INSERT OR REPLACE INTO codes (k,code,at,tries,data) VALUES (?,?,?,0,?)', 'e:' + me.id, code, Date.now(), email);
      const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { authorization: 'Bearer ' + this.env.RESEND_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ from: this.env.MAIL_FROM, to: email, subject: `${code} is your Suspense code`, text: `Your Suspense confirmation code is ${code}. It expires in 15 minutes.\n\nIf you didn't ask for this, ignore it.` }) });
      if (!r.ok) bad('Couldn\'t send the email');
      return json({ ok: true });
    },
    emailVerify(me, b) {
      const c = this.one('SELECT * FROM codes WHERE k=?', 'e:' + me.id);
      if (!c || Date.now() - c.at > 15 * 60000) bad('That code expired. Send a new one.');
      if (c.tries >= 5) bad('Too many tries. Send a new code.');
      if (String(b.code || '').trim() !== c.code) { this.sql.exec('UPDATE codes SET tries=tries+1 WHERE k=?', 'e:' + me.id); bad('That code didn\'t work'); }
      this.sql.exec('DELETE FROM codes WHERE k=?', 'e:' + me.id);
      this.sql.exec('UPDATE users SET email=?, emailok=1 WHERE id=?', c.data, me.id);
      return json({ ok: true, email: c.data });
    },

    async api(req, url) {
      const parts = url.pathname.replace(/^\/api/, '').split('/').filter(Boolean);
      if (parts[0] === 'auth') {
        const k = req.method + ' ' + parts.slice(1).join('/');
        if (k === 'GET providers') return json(this.providers());
        if (k === 'GET google') return this.googleStart(url);
        if (k === 'GET google/callback') return this.googleCallback(url);
        if (k === 'POST phone') { const b = await req.json().catch(() => ({})); return b.code ? this.phoneCheck(b) : this.phoneStart(b, req); }
      }
      return prev.api.call(this, req, url);
    },
    async routeServer(route, me, p, req, url) {
      const body = () => this.body(req);
      switch (route) {
        case 'PUT /keys/:': if (p[1] === 'me') return this.putKey(me, await body()); break;
        case 'GET /keys/:': return this.getKeys(me, p[1]);
        case 'POST /links/:': return p[1] === 'new' ? this.linkStart(me, await body(), req) : this.linkFinish(me, p[1], await body());
        case 'GET /links/:': return this.linkGet(me, p[1]);
        case 'PUT /backup/:': if (p[1] === 'me') return this.putBackup(me, await body()); break;
        case 'GET /backup/:': if (p[1] === 'me') return this.getBackup(me); break;
        case 'PUT /channels/:/privacy': return this.setPrivacy(me, p[1], await body());
        case 'GET /messages/:/once/:': return this.openOnce(me, p[1], p[3]);
        case 'GET /channels/:/recipients': return this.recipients(me, p[1]);
        case 'POST /me/:': if (p[1] === 'email') return this.emailStart(me, await body()); break;
        case 'GET /me/:': if (p[1] === 'email') return json({ email: me.email || null, ok: !!me.emailok, available: this.providers().email }); break;
        case 'POST /me/:/verify': if (p[1] === 'email') return this.emailVerify(me, await body()); break;
      }
      return prev.routeServer.call(this, route, me, p, req, url);
    },
  });
}
