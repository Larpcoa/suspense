// Moderation + safety: bans (with message purge, bulk), timeouts, warnings,
// AutoMod, audit log, verification levels, media filter, raid protection,
// paused invites/DMs, reports, mod view, member search, purge/lock, and
// two-factor authentication (TOTP) with an optional mods-need-2FA rule.
// Installed last: installMod(proto) wraps the methods it extends.
import { json, bad, forbid, missing, newId, token, hex, HttpError, timeOf } from './util.js';

const clean = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const MOD_PERMS = new Set(['kick', 'ban', 'timeout', 'manageMessages', 'manageChannels', 'manageRoles', 'manageServer', 'manageNicks', 'manageEmoji',
  'manageThreads', 'muteMembers', 'deafenMembers', 'moveMembers', 'manageWebhooks', 'manageEvents']);
const TIMEOUT_KEEP = new Set(['view', 'readHistory']);
const PURGE = [0, 3600, 21600, 43200, 86400, 259200, 604800];
const RULE_KINDS = ['keyword', 'spam', 'mentions', 'links', 'invites', 'caps', 'emoji', 'zalgo', 'names'];
const REASONS = ['spam', 'harassment', 'hate', 'violence', 'sexual', 'selfharm', 'scam', 'impersonation', 'other'];
export const F_SPAM = 128;

export function migrateMod(sql, addCol) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS bans (sid TEXT NOT NULL, uid TEXT NOT NULL, by TEXT NOT NULL, reason TEXT, at INTEGER NOT NULL, PRIMARY KEY (sid, uid));
    CREATE TABLE IF NOT EXISTS warns (id TEXT PRIMARY KEY, sid TEXT NOT NULL, uid TEXT NOT NULL, by TEXT NOT NULL, reason TEXT, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS warns_su ON warns(sid, uid);
    CREATE TABLE IF NOT EXISTS audit (id TEXT PRIMARY KEY, sid TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT, extra TEXT);
    CREATE INDEX IF NOT EXISTS audit_sid ON audit(sid, id);
    CREATE TABLE IF NOT EXISTS automod (id TEXT PRIMARY KEY, sid TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, cfg TEXT NOT NULL, acts TEXT NOT NULL, exempt TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1);
    CREATE INDEX IF NOT EXISTS automod_sid ON automod(sid);
    CREATE TABLE IF NOT EXISTS reports (id TEXT PRIMARY KEY, sid TEXT, by TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, ch TEXT, snap TEXT, reason TEXT NOT NULL, note TEXT, state TEXT NOT NULL DEFAULT 'open', handler TEXT, done INTEGER);
    CREATE INDEX IF NOT EXISTS reports_sid ON reports(sid, state);
    CREATE TABLE IF NOT EXISTS mfa_tickets (ticket TEXT PRIMARY KEY, uid TEXT NOT NULL, exp INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0);
  `);
  addCol('members', 'tout INTEGER');
  for (const c of ['verify INTEGER NOT NULL DEFAULT 0', 'mediaf INTEGER NOT NULL DEFAULT 0', 'mfa INTEGER NOT NULL DEFAULT 0', 'raid TEXT', 'invpause INTEGER', 'dmpause INTEGER']) addCol('servers', c);
  for (const c of ['totp TEXT', 'totpon INTEGER NOT NULL DEFAULT 0', 'totplast INTEGER', 'backup TEXT']) addCol('users', c);
}

// ---------- TOTP (RFC 6238, SHA-1, 30 s, 6 digits) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function b32enc(bytes) { let bits = 0, v = 0, out = ''; for (const b of bytes) { v = (v << 8) | b; bits += 8; while (bits >= 5) { out += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } } if (bits) out += B32[(v << (5 - bits)) & 31]; return out; }
function b32dec(s) { const out = []; let bits = 0, v = 0; for (const c of s.replace(/=+$/, '').toUpperCase()) { const i = B32.indexOf(c); if (i < 0) continue; v = (v << 5) | i; bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } } return new Uint8Array(out); }
export async function totpAt(secret, counter) {
  const key = await crypto.subtle.importKey('raw', b32dec(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const msg = new ArrayBuffer(8);
  const dv = new DataView(msg);
  dv.setUint32(0, Math.floor(counter / 2 ** 32)); dv.setUint32(4, counter >>> 0);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const o = sig[19] & 15;
  const n = ((sig[o] & 127) << 24) | (sig[o + 1] << 16) | (sig[o + 2] << 8) | sig[o + 3];
  return String(n % 1e6).padStart(6, '0');
}
const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));

// ---------- AutoMod matching ----------
function wordRx(w) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pre = w.startsWith('*'), post = w.endsWith('*');
  const core = esc(w.replace(/^\*|\*$/g, ''));
  if (!core) return null;
  return new RegExp((pre ? '' : '(?<![\\p{L}\\p{N}])') + core + (post ? '' : '(?![\\p{L}\\p{N}])'), 'iu');
}
function safeRegex(src) {
  if (src.length > 200) bad('Patterns are capped at 200 characters');
  // nested quantifiers like (a+)+ can hang the server
  if (/\([^)]*[+*}]\)[+*{]/.test(src)) bad('That pattern could run forever. Avoid nested repeats like (a+)+');
  try { return new RegExp(src, 'iu'); } catch { bad('That pattern isn\'t valid'); }
}
const EMOJI_RX = /\p{Extended_Pictographic}|<a?:\w+:[0-9a-z]+>/gu;
const URL_RX = /https?:\/\/([^\s/<>]+)/gi;
const INVITE_RX = /(?:suspense\.filip\.fish\/invite\/|(?:^|\s)\/invite\/)([A-Za-z0-9]{6,12})/i;

export function ruleHit(rule, text, ctx = {}) {
  const c = rule.cfg;
  const t = String(text || '');
  switch (rule.kind) {
    case 'keyword':
    case 'names': {
      if ((c.allow || []).some(w => { const r = wordRx(w); return r && r.test(t); })) return null;
      for (const w of c.words || []) { const r = wordRx(w); const m = r && t.match(r); if (m) return m[0]; }
      for (const src of c.regex || []) { try { const m = t.match(new RegExp(src, 'iu')); if (m) return m[0]; } catch { /* skip */ } }
      return null;
    }
    case 'mentions': {
      const ids = new Set(t.match(/<@&?[0-9a-z]{11}>/g) || []);
      const n = ids.size + (/@(everyone|here)\b/.test(t) ? 1 : 0);
      return n > (c.limit || 5) ? `${n} mentions` : null;
    }
    case 'links': {
      const allow = (c.allow || []).map(d => d.toLowerCase().replace(/^\*\./, ''));
      for (const m of t.matchAll(URL_RX)) {
        const host = m[1].toLowerCase().split(':')[0];
        if (!allow.some(d => host === d || host.endsWith('.' + d))) return m[0];
      }
      return null;
    }
    case 'invites': { const m = t.match(INVITE_RX); return m && m[1].toLowerCase() !== (ctx.vanity || '') ? m[0].trim() : null; }
    case 'caps': {
      const letters = t.replace(/<[^>]+>|https?:\/\/\S+/g, '').match(/\p{L}/gu) || [];
      if (letters.length < (c.limit || 12)) return null;
      const up = letters.filter(l => l !== l.toLowerCase()).length;
      return up / letters.length >= 0.7 ? 'too many capitals' : null;
    }
    case 'emoji': { const n = (t.match(EMOJI_RX) || []).length; return n > (c.limit || 10) ? `${n} emoji` : null; }
    case 'zalgo': return /[\u0300-\u036f\u0489]{4,}/.test(t) ? 'glitch text' : null;
    case 'spam': return ctx.spam ? ctx.spam : null;
  }
  return null;
}

// ---------- the mixin ----------
export function installMod(P) {
  const prev = {};
  for (const k of ['permsIn', 'need', 'serverPayload', 'ready', 'postMessage', 'editMessage', 'deleteMessage', 'addMember', 'createInvite', 'openDm', 'updateServer',
    'kick', 'updateMember', 'createRole', 'updateRole', 'deleteRole', 'createChannel', 'updateChannel', 'deleteChannel', 'setOverride', 'deleteInvite',
    'createEmoji', 'deleteEmoji', 'pin', 'modVoice', 'createEvent', 'deleteEvent', 'deleteServer', 'routeServer', 'login', 'joinVoice']) prev[k] = P[k];

  Object.assign(P, {
    // ---------- helpers ----------
    audit(sid, actor, action, target = null, extra = null) {
      const id = newId();
      this.sql.exec('INSERT INTO audit (id,sid,actor,action,target,extra) VALUES (?,?,?,?,?,?)', id, sid, actor, action, target, extra ? JSON.stringify(extra) : null);
      // keep the last 2000 entries per server
      const n = this.one('SELECT COUNT(*) AS n FROM audit WHERE sid=?', sid).n;
      if (n > 2000) this.sql.exec('DELETE FROM audit WHERE id IN (SELECT id FROM audit WHERE sid=? ORDER BY id LIMIT ?)', sid, n - 2000);
      return id;
    },
    toutOf(sid, uid) { const m = this.one('SELECT tout FROM members WHERE sid=? AND uid=?', sid, uid); return m && m.tout > Date.now() ? m.tout : 0; },
    modPermsOf(uid, sid) { const p = this.permsIn(uid, sid); return ['kick', 'ban', 'timeout', 'manageMessages'].some(x => p.has(x)); },
    needMod(uid, sid) { if (!this.server(sid) || !this.isMember(sid, uid)) missing('Server not found'); if (!this.modPermsOf(uid, sid)) forbid('Moderators only'); this.need2fa(uid, sid); },
    need2fa(uid, sid) {
      const s = this.server(sid);
      if (!s || !s.mfa) return;
      const u = this.one('SELECT totpon FROM users WHERE id=?', uid);
      if (!u || !u.totpon) forbid('This server needs moderators to turn on two-factor authentication');
    },
    alertTo(sid, chId, payload) {
      const ch = chId && this.channel(chId);
      if (!ch || ch.sid !== sid) return;
      this.systemMessage(ch.id, payload.uid || this.server(sid).owner, 'automod', JSON.stringify(payload));
    },
    rulesOf(sid) {
      return this.all('SELECT * FROM automod WHERE sid=? ORDER BY rowid', sid).map(r => ({ id: r.id, name: r.name, kind: r.kind, cfg: JSON.parse(r.cfg), acts: JSON.parse(r.acts), exempt: JSON.parse(r.exempt), enabled: !!r.enabled }));
    },

    // ---------- permissions: timeouts + 2FA ----------
    permsIn(uid, sidOrCh, s0) {
      const p = prev.permsIn.call(this, uid, sidOrCh, s0);
      if (!p.size) return p;
      const sid = typeof sidOrCh === 'object' ? sidOrCh.sid : sidOrCh;
      if (p.has('admin')) return p;
      if (this.toutOf(sid, uid)) return new Set([...p].filter(x => TIMEOUT_KEEP.has(x)));
      return p;
    },
    need(uid, sidOrCh, perm, msg) {
      prev.need.call(this, uid, sidOrCh, perm, msg);
      if (MOD_PERMS.has(perm)) this.need2fa(uid, typeof sidOrCh === 'object' ? sidOrCh.sid : sidOrCh);
    },
    joinVoice(ws, a, m) {
      const ch = m && m.ch && this.channel(m.ch);
      if (ch && ch.sid && a && a.uid && this.toutOf(ch.sid, a.uid)) { ws.send(JSON.stringify({ t: 'error', error: 'You\'re timed out in this server' })); return; }
      return prev.joinVoice.apply(this, arguments);
    },

    serverPayload(s, uid) {
      const out = prev.serverPayload.call(this, s, uid);
      const now = Date.now();
      const touts = {};
      for (const r of this.all('SELECT uid, tout FROM members WHERE sid=? AND tout>?', s.id, now)) touts[r.uid] = r.tout;
      out.touts = touts;
      out.verify = s.verify || 0;
      out.mediaf = s.mediaf || 0;
      out.mfa = !!s.mfa;
      out.invpause = s.invpause > now ? s.invpause : null;
      out.dmpause = s.dmpause > now ? s.dmpause : null;
      if (uid && (uid === s.owner || this.modPermsOf(uid, s.id))) {
        out.raid = s.raid ? JSON.parse(s.raid) : { on: false, joins: 10, secs: 10, minAge: 0, avatar: false, alert: null, lockMins: 60 };
        out.openReports = this.one("SELECT COUNT(*) AS n FROM reports WHERE sid=? AND state='open'", s.id).n;
      }
      return out;
    },
    ready(user, cid) {
      const out = prev.ready.call(this, user, cid);
      out.me = { ...out.me, mfa: !!user.totpon };
      return out;
    },

    // ---------- posting: verification, AutoMod, DM spam ----------
    checkVerify(me, ch) {
      const s = this.server(ch.sid);
      if (!s || !s.verify || me.id === s.owner) return;
      if (this.ridsOf(ch.sid, me.id).length) return;
      const u = this.one('SELECT guest, created, totpon FROM users WHERE id=?', me.id);
      const m = this.one('SELECT joined FROM members WHERE sid=? AND uid=?', ch.sid, me.id);
      if (s.verify >= 1 && u.guest) forbid('This server needs a saved account to chat. Save yours in Settings');
      if (s.verify >= 2 && Date.now() - u.created < 5 * 60000) forbid('Your account needs to be at least 5 minutes old to chat here');
      if (s.verify >= 3 && m && Date.now() - m.joined < 10 * 60000) forbid('You need to be a member for 10 minutes before chatting here');
      if (s.verify >= 4 && !u.totpon) forbid('This server needs two-factor authentication on to chat');
    },
    automod(me, ch, text, { edit } = {}) {
      const sid = ch.sid;
      const rules = this.rulesOf(sid).filter(r => r.enabled && r.kind !== 'names');
      if (!rules.length) return;
      const s = this.server(sid);
      if (me.id === s.owner || this.permsIn(me.id, sid).has('manageServer')) return;
      const rids = this.ridsOf(sid, me.id);
      const base = ch.kind === 'thread' ? ch.parent : ch.id;
      let spam = null;
      if (!edit && rules.some(r => r.kind === 'spam')) {
        this.spamT = this.spamT || new Map();
        const k = sid + ':' + me.id, now = Date.now();
        const list = (this.spamT.get(k) || []).filter(x => now - x.t < 60000);
        list.push({ t: now, b: text.trim().toLowerCase() });
        this.spamT.set(k, list);
        const r = rules.find(x => x.kind === 'spam');
        const burst = list.filter(x => now - x.t < 10000).length;
        const dup = text.trim() && list.filter(x => x.b === text.trim().toLowerCase()).length;
        if (burst > (r.cfg.limit || 7)) spam = `${burst} messages in 10s`;
        else if (dup >= (r.cfg.dupes || 3)) spam = 'the same message ' + dup + ' times';
      }
      for (const r of rules) {
        if (r.exempt.roles && r.exempt.roles.some(x => rids.includes(x))) continue;
        if (r.exempt.channels && (r.exempt.channels.includes(base) || r.exempt.channels.includes(ch.cat))) continue;
        const hit = ruleHit(r, text, { vanity: s.vanity, spam });
        if (!hit) continue;
        const a = r.acts;
        if (a.alert) this.alertTo(sid, a.alert, { uid: me.id, rule: r.name, ch: ch.id, hit: String(hit).slice(0, 80), body: text.slice(0, 500), blocked: !!a.block, tout: a.timeout || 0 });
        if (a.timeout) {
          const until = Date.now() + Math.min(a.timeout, 28 * 86400) * 1000;
          this.sql.exec('UPDATE members SET tout=? WHERE sid=? AND uid=?', until, sid, me.id);
          this.audit(sid, me.id, 'automod.timeout', me.id, { rule: r.name, until });
          this.pushServer(sid);
          for (const c of this.all('SELECT id FROM channels WHERE sid=?', sid)) this.kickVoice(c.id, me.id);
        }
        if (a.block) {
          this.audit(sid, me.id, 'automod.block', me.id, { rule: r.name, ch: ch.id, hit: String(hit).slice(0, 80) });
          throw new HttpError(400, a.msg ? clean(a.msg, 150) : `AutoMod blocked this message (${r.name})`);
        }
        if (a.alert) this.audit(sid, me.id, 'automod.flag', me.id, { rule: r.name, ch: ch.id, hit: String(hit).slice(0, 80) });
      }
    },
    postMessage(me, chId, b, opts = {}) {
      const ch = this.channel(chId);
      if (ch && ch.sid && !opts.internal && !opts.system && !opts.fwd) {
        this.checkVerify(me, ch);
        const text = [b.body, b.poll && b.poll.q, ...(b.poll && Array.isArray(b.poll.a) ? b.poll.a.map(x => (x && x.text) || x) : [])].filter(Boolean).join('\n');
        this.automod(me, ch, typeof text === 'string' ? text : '');
      }
      if (ch && !ch.sid && !opts.system && !opts.internal) {
        const others = this.all('SELECT uid FROM dm_members WHERE ch=? AND uid<>?', ch.id, me.id).map(r => r.uid);
        const strangers = others.some(o => this.rel(o, me.id) !== 'friend');
        const body = typeof b.body === 'string' ? b.body : '';
        if (strangers && (/https?:\/\//.test(body) || INVITE_RX.test(body))) opts = { ...opts, extraFlags: (opts.extraFlags || 0) | F_SPAM };
      }
      return prev.postMessage.call(this, me, chId, b, opts);
    },
    editMessage(me, id, b) {
      const m = this.one('SELECT ch FROM messages WHERE id=?', id);
      const ch = m && this.channel(m.ch);
      if (ch && ch.sid && typeof b.body === 'string') { this.checkVerify(me, ch); this.automod(me, ch, b.body, { edit: true }); }
      return prev.editMessage.call(this, me, id, b);
    },
    deleteMessage(me, id) {
      const m = this.one('SELECT author, ch, body FROM messages WHERE id=?', id);
      const r = prev.deleteMessage.call(this, me, id);
      const ch = m && this.channel(m.ch);
      if (m && ch && ch.sid && m.author !== me.id) this.audit(ch.sid, me.id, 'message.delete', m.author, { ch: ch.id, name: ch.name });
      return r;
    },

    // ---------- joining: bans, raid protection, paused invites ----------
    addMember(me, sid) {
      const s = this.server(sid);
      if (s && !this.isMember(sid, me.id) && me.id !== s.owner) {
        if (this.one('SELECT 1 AS x FROM bans WHERE sid=? AND uid=?', sid, me.id)) forbid('You\'re banned from this server');
        if (s.invpause > Date.now()) forbid('This server has paused new members for now');
        const raid = s.raid ? JSON.parse(s.raid) : null;
        if (raid && raid.on) {
          const u = this.one('SELECT created, avatar FROM users WHERE id=?', me.id);
          if (raid.minAge && Date.now() - u.created < raid.minAge * 60000) forbid('Your account is too new to join this server');
          if (raid.avatar && !u.avatar) forbid('Add a profile picture to join this server');
        }
        const names = this.rulesOf(sid).filter(r => r.enabled && r.kind === 'names');
        const u = this.one('SELECT name, display FROM users WHERE id=?', me.id);
        for (const r of names) {
          const hit = ruleHit(r, u.name + '\n' + u.display);
          if (!hit) continue;
          if (r.acts.alert) this.alertTo(sid, r.acts.alert, { uid: me.id, rule: r.name, hit, body: u.display, join: true, blocked: !!r.acts.block });
          if (r.acts.block) { this.audit(sid, me.id, 'automod.block', me.id, { rule: r.name, hit, join: true }); forbid('Your name isn\'t allowed in this server'); }
        }
        const out = prev.addMember.call(this, me, sid);
        if (raid && raid.on) {
          const n = this.one('SELECT COUNT(*) AS n FROM members WHERE sid=? AND joined>?', sid, Date.now() - (raid.secs || 10) * 1000).n;
          if (n >= (raid.joins || 10)) {
            const until = Date.now() + (raid.lockMins || 60) * 60000;
            this.sql.exec('UPDATE servers SET invpause=? WHERE id=?', until, sid);
            this.audit(sid, s.owner, 'raid.lock', null, { joins: n, secs: raid.secs || 10, until });
            if (raid.alert) this.alertTo(sid, raid.alert, { uid: me.id, raid: true, joins: n, secs: raid.secs || 10, until });
            this.pushServer(sid);
          }
        }
        return out;
      }
      return prev.addMember.call(this, me, sid);
    },
    createInvite(me, sid, b) {
      const s = this.server(sid);
      if (s && s.invpause > Date.now()) forbid('Invites are paused right now');
      const r = prev.createInvite.call(this, me, sid, b);
      return r;
    },
    openDm(me, b) {
      const other = this.findUser((Array.isArray(b.names) && b.names.length === 1 && b.names[0]) || b.name || b.uid);
      if (other && other.id !== me.id && this.rel(me.id, other.id) !== 'friend') {
        const existing = this.one(`SELECT a.ch FROM dm_members a JOIN dm_members b ON a.ch=b.ch JOIN channels c ON c.id=a.ch
          WHERE a.uid=? AND b.uid=? AND c.owner IS NULL AND (SELECT COUNT(*) FROM dm_members d WHERE d.ch=a.ch)=2`, me.id, other.id);
        if (!existing) {
          const shared = this.all('SELECT s.dmpause FROM members a JOIN members b ON a.sid=b.sid JOIN servers s ON s.id=a.sid WHERE a.uid=? AND b.uid=?', me.id, other.id);
          if (shared.length && shared.every(x => x.dmpause > Date.now())) forbid('This server has paused DMs between members');
        }
      }
      return prev.openDm.call(this, me, b);
    },

    // ---------- server safety settings ----------
    updateServer(me, sid, b) {
      const s = this.server(sid);
      const mod = {};
      if (b.verify !== undefined) { const v = Math.max(0, Math.min(4, +b.verify | 0)); mod.verify = v; }
      if (b.mediaf !== undefined) mod.mediaf = Math.max(0, Math.min(2, +b.mediaf | 0));
      if (b.mfa !== undefined) {
        if (!s || s.owner !== me.id) forbid('Only the owner can change this');
        if (b.mfa && !me.totpon) forbid('Turn on two-factor authentication for your own account first');
        mod.mfa = b.mfa ? 1 : 0;
      }
      if (b.raid !== undefined) {
        const r = b.raid || {};
        const alert = r.alert && this.channel(String(r.alert));
        mod.raid = JSON.stringify({ on: !!r.on, joins: Math.max(3, Math.min(50, +r.joins || 10)), secs: Math.max(5, Math.min(300, +r.secs || 10)), minAge: Math.max(0, Math.min(43200, +r.minAge || 0)),
          avatar: !!r.avatar, alert: alert && alert.sid === sid ? alert.id : null, lockMins: Math.max(5, Math.min(1440, +r.lockMins || 60)) });
      }
      if (b.invpause !== undefined) mod.invpause = +b.invpause > 0 ? Date.now() + Math.min(+b.invpause, 24) * 3600000 : null;
      if (b.dmpause !== undefined) mod.dmpause = +b.dmpause > 0 ? Date.now() + Math.min(+b.dmpause, 24) * 3600000 : null;
      const rest = { ...b };
      for (const k of ['verify', 'mediaf', 'mfa', 'raid', 'invpause', 'dmpause']) delete rest[k];
      const keys = Object.keys(mod);
      if (keys.length) {
        this.need(me.id, sid, 'manageServer');
        this.sql.exec(`UPDATE servers SET ${keys.map(k => k + '=?').join(', ')} WHERE id=?`, ...keys.map(k => mod[k]), sid);
        this.audit(sid, me.id, 'server.safety', null, { keys });
      }
      if (Object.keys(rest).length) {
        const r = prev.updateServer.call(this, me, sid, rest);
        this.audit(sid, me.id, 'server.update', null, { keys: Object.keys(rest).filter(k => k !== 'nonce') });
        return r;
      }
      this.pushServer(sid);
      return json(this.serverPayload(this.server(sid), me.id));
    },

    // ---------- bans ----------
    purgeUser(sid, uid, secs) {
      if (!secs) return 0;
      const since = Date.now() - secs * 1000;
      const chs = this.all('SELECT id FROM channels WHERE sid=?', sid).map(r => r.id);
      let n = 0;
      for (const ch of chs) {
        const ids = this.all('SELECT id FROM messages WHERE ch=? AND author=?', ch, uid).map(r => r.id).filter(id => timeOf(id) >= since);
        if (!ids.length) continue;
        this.dropMessages(ch, ids);
        n += ids.length;
      }
      return n;
    },
    dropMessages(chId, ids) {
      const ch = this.channel(chId);
      for (const id of ids) {
        for (const t of ['reactions', 'votes', 'saved']) this.sql.exec(`DELETE FROM ${t} WHERE mid=?`, id);
        this.sql.exec('DELETE FROM messages WHERE id=?', id);
      }
      const last = this.one('SELECT id FROM messages WHERE ch=? ORDER BY id DESC LIMIT 1', chId);
      this.sql.exec('UPDATE channels SET last=? WHERE id=?', last ? last.id : null, chId);
      const aud = this.audience(ch);
      for (const id of ids) this.send(aud, { t: 'msg.gone', id, ch: chId });
    },
    banOne(me, sid, uid, reason, purge) {
      const s = this.server(sid);
      if (uid === me.id) bad('You can\'t ban yourself');
      if (uid === s.owner) forbid('You can\'t ban the owner');
      if (!this.one('SELECT id FROM users WHERE id=?', uid)) missing('No one by that id');
      if (this.isMember(sid, uid) && !this.outranks(sid, me.id, uid)) forbid('They have a role as high as yours');
      this.sql.exec('INSERT OR REPLACE INTO bans (sid,uid,by,reason,at) VALUES (?,?,?,?,?)', sid, uid, me.id, clean(reason, 300) || null, Date.now());
      const n = this.purgeUser(sid, uid, PURGE.includes(+purge) ? +purge : 0);
      if (this.isMember(sid, uid)) this.removeMember(sid, uid);
      this.audit(sid, me.id, 'member.ban', uid, { reason: clean(reason, 300) || null, purged: n });
      return n;
    },
    ban(me, sid, b) {
      this.need(me.id, sid, 'ban');
      const u = this.findUser(b.uid || b.name);
      if (!u) missing('No one goes by that username');
      const purged = this.banOne(me, sid, u.id, b.reason, b.purge);
      this.notifyMods(sid);
      return json({ ok: true, purged });
    },
    bulkBan(me, sid, b) {
      this.need(me.id, sid, 'ban');
      const list = (Array.isArray(b.users) ? b.users : String(b.users || '').split(/[\s,]+/)).map(String).filter(Boolean).slice(0, 200);
      if (!list.length) bad('List at least one person');
      const done = [], failed = [];
      for (const v of list) {
        const u = this.findUser(v.replace(/^@/, ''));
        if (!u) { failed.push({ v, error: 'not found' }); continue; }
        try { this.banOne(me, sid, u.id, b.reason, b.purge); done.push(u.id); } catch (e) { failed.push({ v, error: e.message }); }
      }
      if (done.length) this.audit(sid, me.id, 'member.bulkban', null, { n: done.length, reason: clean(b.reason, 300) || null });
      return json({ banned: done, failed });
    },
    unban(me, sid, uid) {
      this.need(me.id, sid, 'ban');
      if (!this.one('SELECT 1 AS x FROM bans WHERE sid=? AND uid=?', sid, uid)) missing('They aren\'t banned');
      this.sql.exec('DELETE FROM bans WHERE sid=? AND uid=?', sid, uid);
      this.audit(sid, me.id, 'member.unban', uid);
      return json({ ok: true });
    },
    listBans(me, sid) {
      this.need(me.id, sid, 'ban');
      const rows = this.all('SELECT * FROM bans WHERE sid=? ORDER BY at DESC', sid);
      return json({ bans: rows.map(r => ({ uid: r.uid, by: r.by, reason: r.reason, at: r.at })), users: this.usersMap(new Set(rows.flatMap(r => [r.uid, r.by]))) });
    },

    // ---------- kick with reason, timeouts, warnings ----------
    kick(me, sid, b) {
      const r = prev.kick.call(this, me, sid, b);
      this.audit(sid, me.id, 'member.kick', b.uid, { reason: clean(b.reason, 300) || null });
      return r;
    },
    timeout(me, sid, uid, b) {
      this.need(me.id, sid, 'timeout');
      if (!this.isMember(sid, uid)) missing('Not a member');
      if (uid === me.id) bad('You can\'t time yourself out');
      if (!this.outranks(sid, me.id, uid)) forbid('They have a role as high as yours');
      if (this.permsIn(uid, sid).has('admin')) forbid('Admins can\'t be timed out');
      const secs = Math.max(0, Math.min(28 * 86400, +b.secs || 0));
      const until = secs ? Date.now() + secs * 1000 : null;
      this.sql.exec('UPDATE members SET tout=? WHERE sid=? AND uid=?', until, sid, uid);
      if (until) for (const c of this.all('SELECT id FROM channels WHERE sid=?', sid)) this.kickVoice(c.id, uid);
      this.audit(sid, me.id, until ? 'member.timeout' : 'member.untimeout', uid, until ? { until, reason: clean(b.reason, 300) || null } : null);
      this.pushServer(sid);
      if (until) this.send([uid], { t: 'mod.notice', sid, kind: 'timeout', until, reason: clean(b.reason, 300) || null });
      return json({ until });
    },
    warn(me, sid, uid, b) {
      this.needMod(me.id, sid);
      if (!this.isMember(sid, uid)) missing('Not a member');
      if (uid === me.id) bad('You can\'t warn yourself');
      const reason = clean(b.reason, 300);
      if (!reason) bad('Say what the warning is for');
      const id = newId();
      this.sql.exec('INSERT INTO warns (id,sid,uid,by,reason,at) VALUES (?,?,?,?,?,?)', id, sid, uid, me.id, reason, Date.now());
      this.audit(sid, me.id, 'member.warn', uid, { reason });
      this.send([uid], { t: 'mod.notice', sid, kind: 'warn', reason });
      const n = this.one('SELECT COUNT(*) AS n FROM warns WHERE sid=? AND uid=?', sid, uid).n;
      return json({ id, count: n });
    },
    unwarn(me, id) {
      const w = this.one('SELECT * FROM warns WHERE id=?', id);
      if (!w) missing('Warning not found');
      this.needMod(me.id, w.sid);
      this.sql.exec('DELETE FROM warns WHERE id=?', id);
      this.audit(w.sid, me.id, 'member.unwarn', w.uid, { reason: w.reason });
      return json({ ok: true });
    },

    // ---------- mod view + member search ----------
    modView(me, sid, uid) {
      this.needMod(me.id, sid);
      const m = this.one('SELECT * FROM members WHERE sid=? AND uid=?', sid, uid);
      const u = this.one('SELECT * FROM users WHERE id=?', uid);
      if (!u) missing('No one by that id');
      const chs = this.all('SELECT id, name FROM channels WHERE sid=?', sid);
      const names = new Map(chs.map(c => [c.id, c.name]));
      const recent = chs.length ? this.all(`SELECT id, ch, body, att, kind FROM messages WHERE author=? AND kind='msg' AND ch IN (${chs.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 15`, uid, ...chs.map(c => c.id))
        .map(r => ({ id: r.id, ch: r.ch, chName: names.get(r.ch), body: r.body.slice(0, 300), files: r.att ? JSON.parse(r.att).length : 0 })) : [];
      const msgs = chs.length ? this.one(`SELECT COUNT(*) AS n FROM messages WHERE author=? AND kind='msg' AND ch IN (${chs.map(() => '?').join(',')})`, uid, ...chs.map(c => c.id)).n : 0;
      const warns = this.all('SELECT * FROM warns WHERE sid=? AND uid=? ORDER BY at DESC', sid, uid);
      const log = this.all('SELECT * FROM audit WHERE sid=? AND target=? ORDER BY id DESC LIMIT 25', sid, uid).map(a => ({ id: a.id, actor: a.actor, action: a.action, target: a.target, extra: a.extra ? JSON.parse(a.extra) : null, at: timeOf(a.id) }));
      const ban = this.one('SELECT * FROM bans WHERE sid=? AND uid=?', sid, uid);
      const ids = new Set([uid, ...warns.map(w => w.by), ...log.map(a => a.actor)]);
      return json({
        uid, member: !!m, joined: m ? m.joined : null, created: u.created, guest: !!u.guest, mfa: !!u.totpon, tout: m && m.tout > Date.now() ? m.tout : null,
        roles: m ? this.ridsOf(sid, uid) : [], nick: m ? m.nick : null, messages: msgs, recent, warns: warns.map(w => ({ id: w.id, by: w.by, reason: w.reason, at: w.at })),
        log, ban: ban ? { by: ban.by, reason: ban.reason, at: ban.at } : null,
        reports: this.one('SELECT COUNT(*) AS n FROM reports WHERE sid=? AND (target=? OR (kind=\'msg\' AND snap LIKE ?))', sid, uid, `%"author":"${uid}"%`).n,
        users: this.usersMap(ids),
      });
    },
    searchMembers(me, sid, url) {
      this.needMod(me.id, sid);
      const q = clean(url.searchParams.get('q'), 40).toLowerCase();
      const role = url.searchParams.get('role');
      const f = new Set(String(url.searchParams.get('f') || '').split(',').filter(Boolean));
      const now = Date.now();
      let rows = this.all('SELECT m.uid, m.joined, m.nick, m.tout, u.name, u.display, u.created, u.avatar, u.guest FROM members m JOIN users u ON u.id=m.uid WHERE m.sid=?', sid);
      if (q) rows = rows.filter(r => r.name.includes(q) || r.display.toLowerCase().includes(q) || (r.nick || '').toLowerCase().includes(q) || r.uid === q);
      if (role) { const has = new Set(this.all('SELECT uid FROM mroles WHERE sid=? AND rid=?', sid, role).map(r => r.uid)); rows = rows.filter(r => has.has(r.uid)); }
      if (f.has('tout')) rows = rows.filter(r => r.tout > now);
      if (f.has('new')) rows = rows.filter(r => now - r.created < 7 * 86400000);
      if (f.has('recent')) rows = rows.filter(r => now - r.joined < 86400000);
      if (f.has('noavatar')) rows = rows.filter(r => !r.avatar);
      if (f.has('guest')) rows = rows.filter(r => r.guest);
      if (f.has('warned')) { const w = new Set(this.all('SELECT DISTINCT uid FROM warns WHERE sid=?', sid).map(r => r.uid)); rows = rows.filter(r => w.has(r.uid)); }
      if (f.has('noroles')) { const has = new Set(this.all('SELECT DISTINCT uid FROM mroles WHERE sid=?', sid).map(r => r.uid)); rows = rows.filter(r => !has.has(r.uid)); }
      const sort = url.searchParams.get('sort') || 'joined';
      rows.sort(sort === 'created' ? (a, b) => b.created - a.created : sort === 'name' ? (a, b) => a.display.localeCompare(b.display) : (a, b) => b.joined - a.joined);
      const total = rows.length;
      rows = rows.slice(0, 200);
      return json({ total, members: rows.map(r => ({ uid: r.uid, joined: r.joined, created: r.created, tout: r.tout > now ? r.tout : null, roles: this.ridsOf(sid, r.uid) })), users: this.usersMap(new Set(rows.map(r => r.uid))) });
    },

    // ---------- purge + lock ----------
    purge(me, chId, b) {
      const ch = this.channel(chId);
      if (!ch || !ch.sid) missing('Channel not found');
      this.need(me.id, ch, 'manageMessages');
      const count = Math.max(1, Math.min(200, +b.count || 0));
      let rows = this.all("SELECT id, author, body, att FROM messages WHERE ch=? AND kind='msg' ORDER BY id DESC LIMIT 500", chId);
      const who = b.user ? this.findUser(String(b.user).replace(/^@/, '')) : null;
      if (b.user && !who) missing('No one goes by that username');
      if (who) rows = rows.filter(r => r.author === who.id);
      if (b.contains) { const c = String(b.contains).toLowerCase(); rows = rows.filter(r => r.body.toLowerCase().includes(c)); }
      if (b.links) rows = rows.filter(r => /https?:\/\//.test(r.body));
      if (b.files) rows = rows.filter(r => r.att);
      if (b.bots) { const bots = new Set(this.all('SELECT id FROM users WHERE demo=1').map(r => r.id)); rows = rows.filter(r => bots.has(r.author)); }
      const ids = rows.slice(0, count).map(r => r.id);
      if (ids.length) this.dropMessages(chId, ids);
      this.audit(ch.sid, me.id, 'message.purge', who ? who.id : null, { ch: chId, name: ch.name, n: ids.length });
      return json({ deleted: ids.length });
    },
    lock(me, chId, b) {
      const ch = this.channel(chId);
      if (!ch || !ch.sid || ch.kind === 'thread') missing('Channel not found');
      this.need(me.id, ch, 'manageChannels');
      let ow;
      if (ch.ow) ow = JSON.parse(ch.ow);
      else if (ch.cat) { const cat = this.channel(ch.cat); ow = cat && cat.ow ? JSON.parse(cat.ow) : []; }
      else ow = [];
      const ev = ow.find(o => o.t === 'role' && o.id === ch.sid) || { t: 'role', id: ch.sid, allow: '', deny: '' };
      ow = ow.filter(o => o !== ev);
      const deny = new Set(String(ev.deny || '').split(',').filter(Boolean));
      const allow = new Set(String(ev.allow || '').split(',').filter(Boolean));
      for (const p of ['send', 'sendThreads', 'createThreads', 'react']) { if (b.on) { deny.add(p); allow.delete(p); } else deny.delete(p); }
      ow.push({ t: 'role', id: ch.sid, allow: [...allow].join(','), deny: [...deny].join(',') });
      this.sql.exec('UPDATE channels SET ow=? WHERE id=?', JSON.stringify(ow), chId);
      this.audit(ch.sid, me.id, b.on ? 'channel.lock' : 'channel.unlock', chId, { name: ch.name });
      this.pushServer(ch.sid);
      return json({ ok: true, locked: !!b.on });
    },

    // ---------- AutoMod rules ----------
    parseRule(sid, b) {
      const kind = RULE_KINDS.includes(b.kind) ? b.kind : bad('Unknown rule type');
      const name = clean(b.name, 60) || bad('Name the rule');
      const cfg = {};
      const c = b.cfg || {};
      if (kind === 'keyword' || kind === 'names') {
        cfg.words = (Array.isArray(c.words) ? c.words : String(c.words || '').split(/[\n,]+/)).map(w => clean(w, 60).toLowerCase()).filter(w => w.replace(/\*/g, '')).slice(0, 1000);
        cfg.regex = (Array.isArray(c.regex) ? c.regex : String(c.regex || '').split('\n')).map(r => clean(r, 200)).filter(Boolean).slice(0, 10);
        for (const r of cfg.regex) safeRegex(r);
        cfg.allow = (Array.isArray(c.allow) ? c.allow : String(c.allow || '').split(/[\n,]+/)).map(w => clean(w, 60).toLowerCase()).filter(Boolean).slice(0, 100);
        if (!cfg.words.length && !cfg.regex.length) bad('Add at least one word or pattern');
      } else if (kind === 'links') {
        cfg.allow = (Array.isArray(c.allow) ? c.allow : String(c.allow || '').split(/[\s,]+/)).map(w => clean(w, 100).toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')).filter(Boolean).slice(0, 100);
      } else if (['mentions', 'caps', 'emoji', 'spam'].includes(kind)) {
        const lim = { mentions: [1, 50, 5], caps: [5, 200, 12], emoji: [1, 100, 10], spam: [3, 30, 7] }[kind];
        cfg.limit = Math.max(lim[0], Math.min(lim[1], +c.limit || lim[2]));
        if (kind === 'spam') cfg.dupes = Math.max(2, Math.min(10, +c.dupes || 3));
      }
      const a = b.acts || {};
      const alert = a.alert && this.channel(String(a.alert));
      const acts = { block: kind === 'names' ? !!a.block : a.block !== false, msg: clean(a.msg, 150) || null, alert: alert && alert.sid === sid ? alert.id : null, timeout: [0, 60, 300, 600, 3600, 86400, 604800].includes(+a.timeout) ? +a.timeout : 0 };
      if (!acts.block && !acts.alert && !acts.timeout) bad('Pick at least one action');
      const ex = b.exempt || {};
      const exempt = { roles: (ex.roles || []).map(String).filter(r => this.one('SELECT id FROM roles WHERE id=? AND sid=?', r, sid)).slice(0, 20), channels: (ex.channels || []).map(String).filter(c2 => { const x = this.channel(c2); return x && x.sid === sid; }).slice(0, 50) };
      return { kind, name, cfg, acts, exempt, enabled: b.enabled !== false };
    },
    createRule(me, sid, b) {
      this.need(me.id, sid, 'manageServer');
      if (this.one('SELECT COUNT(*) AS n FROM automod WHERE sid=?', sid).n >= 20) bad('Servers can have up to 20 rules');
      const r = this.parseRule(sid, b);
      const id = newId();
      this.sql.exec('INSERT INTO automod (id,sid,name,kind,cfg,acts,exempt,enabled) VALUES (?,?,?,?,?,?,?,?)', id, sid, r.name, r.kind, JSON.stringify(r.cfg), JSON.stringify(r.acts), JSON.stringify(r.exempt), r.enabled ? 1 : 0);
      this.audit(sid, me.id, 'automod.create', id, { name: r.name });
      return json({ rules: this.rulesOf(sid) });
    },
    updateRule(me, id, b) {
      const row = this.one('SELECT * FROM automod WHERE id=?', id);
      if (!row) missing('Rule not found');
      this.need(me.id, row.sid, 'manageServer');
      if (Object.keys(b).length === 1 && b.enabled !== undefined) this.sql.exec('UPDATE automod SET enabled=? WHERE id=?', b.enabled ? 1 : 0, id);
      else {
        const r = this.parseRule(row.sid, { kind: row.kind, ...b });
        this.sql.exec('UPDATE automod SET name=?, cfg=?, acts=?, exempt=?, enabled=? WHERE id=?', r.name, JSON.stringify(r.cfg), JSON.stringify(r.acts), JSON.stringify(r.exempt), r.enabled ? 1 : 0, id);
      }
      this.audit(row.sid, me.id, 'automod.update', id, { name: b.name || row.name });
      return json({ rules: this.rulesOf(row.sid) });
    },
    deleteRule(me, id) {
      const row = this.one('SELECT * FROM automod WHERE id=?', id);
      if (!row) missing('Rule not found');
      this.need(me.id, row.sid, 'manageServer');
      this.sql.exec('DELETE FROM automod WHERE id=?', id);
      this.audit(row.sid, me.id, 'automod.delete', id, { name: row.name });
      return json({ rules: this.rulesOf(row.sid) });
    },
    testRule(me, sid, b) {
      this.need(me.id, sid, 'manageServer');
      const r = this.parseRule(sid, { ...b, acts: { block: true } });
      return json({ hit: ruleHit(r, String(b.text || ''), { vanity: this.server(sid).vanity }) || null });
    },

    // ---------- audit log ----------
    auditLog(me, sid, url) {
      this.need(me.id, sid, 'viewAudit');
      const before = url.searchParams.get('before');
      const action = url.searchParams.get('action');
      const actor = url.searchParams.get('user');
      let q = 'SELECT * FROM audit WHERE sid=?';
      const args = [sid];
      if (before) { q += ' AND id<?'; args.push(before); }
      if (action) { q += ' AND action LIKE ?'; args.push(action.replace(/[^a-z.]/g, '') + '%'); }
      if (actor) { q += ' AND actor=?'; args.push(actor); }
      const rows = this.all(q + ' ORDER BY id DESC LIMIT 50', ...args);
      const ids = new Set();
      for (const r of rows) { ids.add(r.actor); if (r.target && /^[0-9a-z]{11}$/.test(r.target)) ids.add(r.target); }
      return json({ entries: rows.map(r => ({ id: r.id, actor: r.actor, action: r.action, target: r.target, extra: r.extra ? JSON.parse(r.extra) : null, at: timeOf(r.id) })), users: this.usersMap(ids), more: rows.length === 50 });
    },

    // ---------- reports ----------
    report(me, b) {
      this.throttle(me.id, 'report', 10, 3600000);
      const kind = ['msg', 'user', 'server'].includes(b.kind) ? b.kind : bad('Report a message, a person or a server');
      const reason = REASONS.includes(b.reason) ? b.reason : bad('Pick a reason');
      let sid = null, target = String(b.target || ''), ch = null, snap = null;
      if (kind === 'msg') {
        const m = this.one('SELECT * FROM messages WHERE id=?', target);
        if (!m) missing('Message not found');
        const c = this.channel(m.ch);
        if (!this.canSee(c, me.id)) missing('Message not found');
        if (m.author === me.id) bad('You can\'t report yourself');
        sid = c.sid || null; ch = c.id;
        snap = JSON.stringify({ author: m.author, body: m.body.slice(0, 2000), att: m.att ? JSON.parse(m.att).map(a => a.name || a.type).slice(0, 10) : [], at: timeOf(m.id) });
      } else if (kind === 'user') {
        const u = this.findUser(target);
        if (!u) missing('No one by that name');
        if (u.id === me.id) bad('You can\'t report yourself');
        target = u.id;
        if (b.sid && this.isMember(String(b.sid), me.id) && this.isMember(String(b.sid), u.id)) sid = String(b.sid);
      } else {
        if (!this.server(target)) missing('Server not found');
      }
      if (this.one("SELECT 1 AS x FROM reports WHERE by=? AND target=? AND state='open'", me.id, target)) return json({ ok: true, dup: true });
      const id = newId();
      this.sql.exec('INSERT INTO reports (id,sid,by,kind,target,ch,snap,reason,note) VALUES (?,?,?,?,?,?,?,?,?)', id, sid, me.id, kind, target, ch, snap, reason, clean(b.note, 500) || null);
      if (sid) this.notifyMods(sid);
      return json({ ok: true, id });
    },
    notifyMods(sid) {
      const s = this.server(sid);
      if (!s) return;
      const n = this.one("SELECT COUNT(*) AS n FROM reports WHERE sid=? AND state='open'", sid).n;
      const mods = this.serverAudience(sid).filter(u => u === s.owner || this.modPermsOf(u, sid));
      this.send(mods, { t: 'reports', sid, open: n });
    },
    reportsOf(me, sid, url) {
      this.needMod(me.id, sid);
      const state = url.searchParams.get('state') === 'closed' ? "state<>'open'" : "state='open'";
      const rows = this.all(`SELECT * FROM reports WHERE sid=? AND ${state} ORDER BY id DESC LIMIT 100`, sid);
      return json(this.reportsOut(rows));
    },
    reportsOut(rows) {
      const ids = new Set();
      const out = rows.map(r => {
        const snap = r.snap ? JSON.parse(r.snap) : null;
        ids.add(r.by); if (r.kind === 'user') ids.add(r.target); if (snap) ids.add(snap.author); if (r.handler) ids.add(r.handler);
        return { id: r.id, sid: r.sid, by: r.by, kind: r.kind, target: r.target, ch: r.ch, snap, reason: r.reason, note: r.note, state: r.state, handler: r.handler, done: r.done, at: timeOf(r.id) };
      });
      return { reports: out, users: this.usersMap(ids) };
    },
    isAdmin(me) { return String(this.env.ADMINS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean).includes(me.name); },
    platformReports(me, url) {
      if (!this.isAdmin(me)) forbid('Admins only');
      const state = url.searchParams.get('state') === 'closed' ? "state<>'open'" : "state='open'";
      return json(this.reportsOut(this.all(`SELECT * FROM reports WHERE sid IS NULL AND ${state} ORDER BY id DESC LIMIT 200`)));
    },
    resolveReport(me, id, b) {
      const r = this.one('SELECT * FROM reports WHERE id=?', id);
      if (!r) missing('Report not found');
      if (r.sid) this.needMod(me.id, r.sid); else if (!this.isAdmin(me)) forbid('Admins only');
      const state = ['resolved', 'dismissed', 'open'].includes(b.state) ? b.state : bad('Bad state');
      this.sql.exec('UPDATE reports SET state=?, handler=?, done=? WHERE id=?', state, state === 'open' ? null : me.id, state === 'open' ? null : Date.now(), id);
      if (r.sid) { this.audit(r.sid, me.id, 'report.' + state, r.kind === 'user' ? r.target : (r.snap ? JSON.parse(r.snap).author : null), { reason: r.reason }); this.notifyMods(r.sid); }
      return json({ ok: true });
    },

    // ---------- two-factor ----------
    async mfaCheck(u, code, { allowBackup = true } = {}) {
      code = String(code || '').replace(/\s|-/g, '');
      if (/^\d{6}$/.test(code) && u.totp) {
        const now = Math.floor(Date.now() / 30000);
        for (const c of [now - 1, now, now + 1]) {
          if (u.totplast && c <= u.totplast) continue;
          if (await totpAt(u.totp, c) === code) { this.sql.exec('UPDATE users SET totplast=? WHERE id=?', c, u.id); return true; }
        }
        return false;
      }
      if (allowBackup && /^[a-z0-9]{8,10}$/i.test(code) && u.backup) {
        const list = JSON.parse(u.backup);
        const h = await sha(code.toLowerCase());
        const i = list.indexOf(h);
        if (i >= 0) { list.splice(i, 1); this.sql.exec('UPDATE users SET backup=? WHERE id=?', JSON.stringify(list), u.id); return true; }
      }
      return false;
    },
    async makeBackup(uid) {
      const codes = Array.from({ length: 8 }, () => token().replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase());
      this.sql.exec('UPDATE users SET backup=? WHERE id=?', JSON.stringify(await Promise.all(codes.map(sha))), uid);
      return codes;
    },
    mfaSetup(me) {
      if (me.guest) bad('Save your account first');
      if (me.totpon) bad('Two-factor is already on');
      const secret = b32enc(crypto.getRandomValues(new Uint8Array(20)));
      this.sql.exec('UPDATE users SET totp=?, totplast=NULL WHERE id=?', secret, me.id);
      return json({ secret, uri: `otpauth://totp/Suspense:${encodeURIComponent(me.name)}?secret=${secret}&issuer=Suspense&digits=6&period=30` });
    },
    async mfaEnable(me, b) {
      if (me.totpon) bad('Two-factor is already on');
      const u = this.one('SELECT * FROM users WHERE id=?', me.id);
      if (!u.totp) bad('Start setup first');
      if (!await this.mfaCheck(u, b.code, { allowBackup: false })) bad('That code didn\'t match. Check your phone\'s clock');
      this.sql.exec('UPDATE users SET totpon=1 WHERE id=?', me.id);
      const backup = await this.makeBackup(me.id);
      return json({ ok: true, backup });
    },
    async mfaDisable(me, b) {
      const u = this.one('SELECT * FROM users WHERE id=?', me.id);
      if (!u.totpon) bad('Two-factor is off');
      this.throttle(me.id, 'mfa', 6, 300000);
      if (!await this.mfaCheck(u, b.code)) bad('That code didn\'t match');
      this.sql.exec('UPDATE users SET totpon=0, totp=NULL, backup=NULL, totplast=NULL WHERE id=?', me.id);
      return json({ ok: true });
    },
    async mfaBackup(me, b) {
      const u = this.one('SELECT * FROM users WHERE id=?', me.id);
      if (!u.totpon) bad('Two-factor is off');
      this.throttle(me.id, 'mfa', 6, 300000);
      if (!await this.mfaCheck(u, b.code, { allowBackup: false })) bad('That code didn\'t match');
      return json({ backup: await this.makeBackup(me.id) });
    },
    async login(b) {
      const res = await prev.login.call(this, b);
      const { token: t } = await res.clone().json();
      const s = this.one('SELECT uid FROM sessions WHERE token=?', t);
      const u = s && this.one('SELECT id, totpon FROM users WHERE id=?', s.uid);
      if (!u || !u.totpon) return res;
      this.sql.exec('DELETE FROM sessions WHERE token=?', t);
      const ticket = token();
      this.sql.exec('DELETE FROM mfa_tickets WHERE exp<?', Date.now());
      this.sql.exec('INSERT INTO mfa_tickets (ticket,uid,exp) VALUES (?,?,?)', ticket, u.id, Date.now() + 5 * 60000);
      return json({ mfa: true, ticket });
    },
    async loginMfa(b) {
      const tk = this.one('SELECT * FROM mfa_tickets WHERE ticket=?', String(b.ticket || ''));
      if (!tk || tk.exp < Date.now()) throw new HttpError(401, 'That sign-in expired. Start again');
      if (tk.tries >= 5) { this.sql.exec('DELETE FROM mfa_tickets WHERE ticket=?', tk.ticket); throw new HttpError(429, 'Too many tries. Start again'); }
      this.sql.exec('UPDATE mfa_tickets SET tries=tries+1 WHERE ticket=?', tk.ticket);
      const u = this.one('SELECT * FROM users WHERE id=?', tk.uid);
      if (!await this.mfaCheck(u, b.code)) throw new HttpError(401, 'That code didn\'t match');
      this.sql.exec('DELETE FROM mfa_tickets WHERE ticket=?', tk.ticket);
      const t = token();
      this.sql.exec('INSERT INTO sessions (token,uid,created) VALUES (?,?,?)', t, u.id, Date.now());
      return json({ token: t });
    },

    // ---------- audit hooks on existing actions ----------
    updateMember(me, sid, uid, b) {
      const before = this.ridsOf(sid, uid);
      const nick0 = (this.one('SELECT nick FROM members WHERE sid=? AND uid=?', sid, uid) || {}).nick || null;
      if (b.nick !== undefined && b.nick) {
        for (const r of this.rulesOf(sid).filter(x => x.enabled && x.kind === 'names')) if (ruleHit(r, String(b.nick)) && r.acts.block && uid === me.id && me.id !== this.server(sid).owner) forbid('That nickname isn\'t allowed here');
      }
      const r = prev.updateMember.call(this, me, sid, uid, b);
      if (b.nick !== undefined && (clean(b.nick, 32) || null) !== nick0) this.audit(sid, me.id, 'member.nick', uid, { from: nick0, to: clean(b.nick, 32) || null });
      if (Array.isArray(b.roles)) {
        const after = this.ridsOf(sid, uid);
        const add = after.filter(x => !before.includes(x)), rem = before.filter(x => !after.includes(x));
        if (add.length || rem.length) this.audit(sid, me.id, 'member.roles', uid, { add: add.map(x => this.roleName(x)), remove: rem.map(x => this.roleName(x)) });
      }
      return r;
    },
    roleName(rid) { const r = this.one('SELECT name FROM roles WHERE id=?', rid); return r ? r.name : 'deleted role'; },
    createRole(me, sid, b) { const r = prev.createRole.call(this, me, sid, b); this.audit(sid, me.id, 'role.create', null, { name: clean(b.name, 40) || 'new role' }); return r; },
    updateRole(me, rid, b) { const row = this.one('SELECT sid, name FROM roles WHERE id=?', rid); const r = prev.updateRole.call(this, me, rid, b); if (row) this.audit(row.sid, me.id, 'role.update', rid, { name: b.name || row.name, keys: Object.keys(b) }); return r; },
    deleteRole(me, rid) { const row = this.one('SELECT sid, name FROM roles WHERE id=?', rid); const r = prev.deleteRole.call(this, me, rid); if (row) this.audit(row.sid, me.id, 'role.delete', rid, { name: row.name }); return r; },
    createChannel(me, sid, b) { const r = prev.createChannel.call(this, me, sid, b); this.audit(sid, me.id, 'channel.create', null, { name: clean(b.name, 100), kind: b.kind || 'text' }); return r; },
    updateChannel(me, id, b) { const ch = this.channel(id); const r = prev.updateChannel.call(this, me, id, b); if (ch && ch.sid && ch.kind !== 'thread') this.audit(ch.sid, me.id, 'channel.update', id, { name: b.name || ch.name, keys: Object.keys(b) }); return r; },
    deleteChannel(me, id) { const ch = this.channel(id); const r = prev.deleteChannel.call(this, me, id); if (ch && ch.sid) this.audit(ch.sid, me.id, 'channel.delete', id, { name: ch.name, kind: ch.kind }); return r; },
    setOverride(me, id, b) { const ch = this.channel(id); const r = prev.setOverride.call(this, me, id, b); if (ch && ch.sid) this.audit(ch.sid, me.id, 'channel.perms', id, { name: ch.name, who: b.t === 'member' ? null : this.roleName(b.id), uid: b.t === 'member' ? b.id : null }); return r; },
    deleteInvite(me, c) { const inv = this.one('SELECT sid FROM invites WHERE code=?', c); const r = prev.deleteInvite.call(this, me, c); if (inv) this.audit(inv.sid, me.id, 'invite.delete', null, { code: c }); return r; },
    createEmoji(me, sid, b) { const r = prev.createEmoji.call(this, me, sid, b); this.audit(sid, me.id, 'emoji.create', null, { name: clean(b.name, 32) }); return r; },
    deleteEmoji(me, id) { const e = this.one('SELECT sid, name FROM emojis WHERE id=?', id); const r = prev.deleteEmoji.call(this, me, id); if (e) this.audit(e.sid, me.id, 'emoji.delete', null, { name: e.name }); return r; },
    pin(me, id, on) {
      const m = this.one('SELECT ch, author FROM messages WHERE id=?', id);
      const r = prev.pin.call(this, me, id, on);
      const ch = m && this.channel(m.ch);
      if (ch && ch.sid) this.audit(ch.sid, me.id, on ? 'message.pin' : 'message.unpin', m.author, { ch: ch.id, name: ch.name });
      return r;
    },
    modVoice(me, chId, uid, b) {
      const r = prev.modVoice.call(this, me, chId, uid, b);
      const ch = this.channel(chId);
      if (ch && ch.sid && !String(uid).startsWith('g')) {
        const what = b.kick ? 'voice.disconnect' : b.move ? 'voice.move' : b.smute !== undefined ? (b.smute ? 'voice.mute' : 'voice.unmute') : b.sdeaf !== undefined ? (b.sdeaf ? 'voice.deafen' : 'voice.undeafen') : null;
        if (what) this.audit(ch.sid, me.id, what, uid, { name: ch.name });
      }
      return r;
    },
    createEvent(me, sid, b) { const r = prev.createEvent.call(this, me, sid, b); this.audit(sid, me.id, 'event.create', null, { name: clean(b.name, 100) }); return r; },
    deleteEvent(me, id) { const e = this.one('SELECT sid, name FROM events WHERE id=?', id); const r = prev.deleteEvent.call(this, me, id); if (e) this.audit(e.sid, me.id, 'event.delete', null, { name: e.name }); return r; },
    deleteServer(me, sid) {
      const r = prev.deleteServer.call(this, me, sid);
      for (const t of ['bans', 'warns', 'audit', 'automod']) this.sql.exec(`DELETE FROM ${t} WHERE sid=?`, sid);
      this.sql.exec('DELETE FROM reports WHERE sid=?', sid);
      return r;
    },

    // ---------- routes ----------
    async routeServer(route, me, p, req, url) {
      const body = async () => { try { return await req.json(); } catch { return {}; } };
      switch (route) {
        case 'POST /servers/:/bans': return this.ban(me, p[1], await body());
        case 'POST /servers/:/bulkban': return this.bulkBan(me, p[1], await body());
        case 'GET /servers/:/bans': return this.listBans(me, p[1]);
        case 'DELETE /servers/:/bans/:': return this.unban(me, p[1], p[3]);
        case 'PUT /servers/:/timeouts/:': return this.timeout(me, p[1], p[3], await body());
        case 'POST /servers/:/warns/:': return this.warn(me, p[1], p[3], await body());
        case 'DELETE /warns/:': return this.unwarn(me, p[1]);
        case 'GET /servers/:/modview/:': return this.modView(me, p[1], p[3]);
        case 'GET /servers/:/search': return this.searchMembers(me, p[1], url);
        case 'GET /servers/:/audit': return this.auditLog(me, p[1], url);
        case 'GET /servers/:/automod': this.need(me.id, p[1], 'manageServer'); return json({ rules: this.rulesOf(p[1]) });
        case 'POST /servers/:/automod': return this.createRule(me, p[1], await body());
        case 'POST /servers/:/automodtest': return this.testRule(me, p[1], await body());
        case 'PATCH /automod/:': return this.updateRule(me, p[1], await body());
        case 'DELETE /automod/:': return this.deleteRule(me, p[1]);
        case 'GET /servers/:/reports': return this.reportsOf(me, p[1], url);
        case 'POST /reports': return this.report(me, await body());
        case 'GET /reports': return this.platformReports(me, url);
        case 'PATCH /reports/:': return this.resolveReport(me, p[1], await body());
        case 'POST /channels/:/purge': return this.purge(me, p[1], await body());
        case 'POST /channels/:/lock': return this.lock(me, p[1], await body());
        case 'POST /mfa/:': {
          if (p[1] === 'setup') return this.mfaSetup(me);
          if (p[1] === 'enable') return this.mfaEnable(me, await body());
          if (p[1] === 'disable') return this.mfaDisable(me, await body());
          if (p[1] === 'backup') return this.mfaBackup(me, await body());
          break;
        }
      }
      return prev.routeServer.call(this, route, me, p, req, url);
    },
  });
}
