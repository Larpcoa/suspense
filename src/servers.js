// Batch 2: roles + permissions, categories and layout, announcement/forum/media
// channels, slowmode, age gates, invites with limits, vanity links, rules,
// onboarding, welcome screen, discovery, server tags, events, follows,
// templates and insights. Mixed into Core after features.js, overriding the
// simpler owner-only versions of the same methods.

import { newId, code, bad, forbid, missing, json, str, timeOf } from './util.js';
import { features } from './features.js';
import { ALL, DEFAULT, CHANNEL_PERMS, parse, fmt, basePerms, channelPerms, topPos } from '../public/js/perms.js';

const KINDS = ['text', 'voice', 'stage', 'news', 'forum', 'media', 'category'];
const TEXTY = ['text', 'news', 'thread'];
const COLOR = /^#[0-9a-f]{6}$/i;
const clean = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const chanName = (kind, v) => {
  const n = str(v, 60, 'Name');
  if (kind === 'voice' || kind === 'stage' || kind === 'category') return n.slice(0, 40);
  return n.toLowerCase().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}\-_]/gu, '').slice(0, 40) || 'channel';
};

export function migrateServers(sql, addCol) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS roles (id TEXT PRIMARY KEY, sid TEXT NOT NULL, name TEXT NOT NULL, color TEXT, color2 TEXT, icon TEXT,
      pos INTEGER NOT NULL DEFAULT 0, perms TEXT NOT NULL DEFAULT '', hoist INTEGER NOT NULL DEFAULT 0, ment INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS roles_sid ON roles(sid);
    CREATE TABLE IF NOT EXISTS mroles (sid TEXT NOT NULL, uid TEXT NOT NULL, rid TEXT NOT NULL, PRIMARY KEY (sid, uid, rid));
    CREATE INDEX IF NOT EXISTS mroles_rid ON mroles(rid);
    CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, sid TEXT NOT NULL, ch TEXT, name TEXT NOT NULL, descr TEXT NOT NULL DEFAULT '', loc TEXT,
      start INTEGER NOT NULL, end INTEGER, creator TEXT NOT NULL, cover TEXT, notified INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS events_sid ON events(sid);
    CREATE TABLE IF NOT EXISTS rsvp (eid TEXT NOT NULL, uid TEXT NOT NULL, PRIMARY KEY (eid, uid));
    CREATE TABLE IF NOT EXISTS follows (src TEXT NOT NULL, dst TEXT NOT NULL, by TEXT NOT NULL, PRIMARY KEY (src, dst));
    CREATE TABLE IF NOT EXISTS templates (code TEXT PRIMARY KEY, sid TEXT NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL, creator TEXT NOT NULL, created INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0);
  `);
  for (const c of ['banner TEXT', 'descr TEXT', 'splash TEXT', 'vanity TEXT', 'rules TEXT', 'onboarding TEXT', 'welcome TEXT',
    'discover INTEGER NOT NULL DEFAULT 0', 'tag TEXT', 'tagcolor TEXT', 'layoutv INTEGER NOT NULL DEFAULT 0']) addCol('servers', c);
  for (const c of ['nick TEXT', 'pending INTEGER NOT NULL DEFAULT 0', 'onboarded INTEGER NOT NULL DEFAULT 0']) addCol('members', c);
  for (const c of ['cat TEXT', 'slow INTEGER NOT NULL DEFAULT 0', 'nsfw INTEGER NOT NULL DEFAULT 0', 'ow TEXT', 'tags TEXT', 'ptags TEXT', 'archived INTEGER NOT NULL DEFAULT 0']) addCol('channels', c);
  for (const c of ['expires INTEGER', 'maxuses INTEGER']) addCol('invites', c);
  addCol('users', 'wtag TEXT');
  // every server gets an @everyone role with the server's id
  for (const s of sql.exec("SELECT id FROM servers WHERE id NOT IN (SELECT id FROM roles)").toArray()) {
    sql.exec("INSERT INTO roles (id,sid,name,pos,perms) VALUES (?,?,'@everyone',0,?)", s.id, s.id, DEFAULT.join(','));
  }
}

export const servers = {
  // ---------- permission plumbing ----------
  srv(sid) {
    const s = this.server(sid);
    if (!s) return null;
    return { ...s, roles: this.all('SELECT id, perms, pos FROM roles WHERE sid=?', sid) };
  },
  ridsOf(sid, uid) { return this.all('SELECT rid FROM mroles WHERE sid=? AND uid=?', sid, uid).map(r => r.rid); },
  chanLookup() { const cache = new Map(); return (id) => { if (!cache.has(id)) cache.set(id, this.channel(id)); return cache.get(id); }; },
  permsIn(uid, sidOrCh, s0) {
    const ch = typeof sidOrCh === 'object' ? sidOrCh : null;
    const sid = ch ? ch.sid : sidOrCh;
    const s = s0 || this.srv(sid);
    if (!s || !this.isMember(sid, uid)) return new Set();
    const rids = this.ridsOf(sid, uid);
    return ch ? channelPerms(s, uid, rids, ch, this.chanLookup()) : basePerms(s, uid, rids);
  },
  can(uid, sidOrCh, perm) { return this.permsIn(uid, sidOrCh).has(perm); },
  need(uid, sidOrCh, perm, msg) {
    const sid = typeof sidOrCh === 'object' ? sidOrCh.sid : sidOrCh;
    if (!this.server(sid) || !this.isMember(sid, uid)) missing('Server not found');
    if (!this.can(uid, sidOrCh, perm)) forbid(msg || 'You don\'t have permission to do that');
  },
  // can `uid` act on `target` (role hierarchy)?
  outranks(sid, uid, target) {
    const s = this.srv(sid);
    if (target === s.owner) return false;
    return topPos(s, uid, this.ridsOf(sid, uid)) > topPos(s, target, this.ridsOf(sid, target));
  },

  canSee(ch, uid) {
    if (!ch) return false;
    if (!ch.sid) return !!this.one('SELECT 1 AS x FROM dm_members WHERE ch=? AND uid=?', ch.id, uid);
    if (!this.isMember(ch.sid, uid)) return false;
    return this.can(uid, ch, 'view');
  },

  audience(ch) {
    if (!ch.sid) return this.all('SELECT uid FROM dm_members WHERE ch=?', ch.id).map(r => r.uid);
    const members = this.all('SELECT uid FROM members WHERE sid=?', ch.sid).map(r => r.uid);
    const s = this.srv(ch.sid);
    if (!s) return [];
    const look = this.chanLookup();
    const base = look(ch.kind === 'thread' ? ch.parent : ch.id) || ch;
    const hasOw = base.ow ? JSON.parse(base.ow).length : base.cat && look(base.cat) && look(base.cat).ow ? JSON.parse(look(base.cat).ow).length : 0;
    const ev = s.roles.find(r => r.id === s.id);
    if (!hasOw && ev && parse(ev.perms).has('view')) return members;
    const mr = new Map();
    for (const r of this.all('SELECT uid, rid FROM mroles WHERE sid=?', ch.sid)) { if (!mr.has(r.uid)) mr.set(r.uid, []); mr.get(r.uid).push(r.rid); }
    return members.filter(u => channelPerms(s, u, mr.get(u) || [], ch, look).has('view'));
  },

  canManage(uid, ch) { return !ch.sid || this.can(uid, ch, 'manageMessages'); },
  canMentionEveryone(uid, ch) { return !!ch.sid && this.can(uid, ch, 'mentionEveryone'); },

  checkCanPost(me, ch) {
    if (!ch.sid) return features.checkCanPost.call(this, me, ch);
    const m = this.one('SELECT pending FROM members WHERE sid=? AND uid=?', ch.sid, me.id);
    if (!m) missing('Channel not found');
    if (m.pending) forbid('Accept the server rules first');
    const p = this.permsIn(me.id, ch);
    if (ch.kind === 'thread') {
      if (!p.has('sendThreads')) forbid('You can\'t send messages in threads here');
      if (ch.archived) bad('This thread is closed');
    } else if (!p.has('send')) forbid('You don\'t have permission to send messages here');
    const base = ch.kind === 'thread' ? this.channel(ch.parent) : ch;
    if (base && base.slow && !p.has('manageMessages') && !p.has('manageChannels')) {
      this.slowT = this.slowT || new Map();
      const k = me.id + ':' + ch.id, last = this.slowT.get(k) || 0, wait = last + base.slow * 1000 - Date.now();
      if (wait > 0) bad(`Slowmode is on. Wait ${Math.ceil(wait / 1000)}s`);
      this.slowT.set(k, Date.now());
    }
  },

  postMessage(me, chId, b, opts = {}) {
    const ch = this.channel(chId);
    if (ch && ch.sid && !opts.internal) {
      if (ch.kind === 'forum' || ch.kind === 'media' || ch.kind === 'category') bad('Start a post instead');
      const p = this.permsIn(me.id, ch);
      if (Array.isArray(b.files) && b.files.length && !p.has('attach')) forbid('You can\'t attach files here');
      if (b.poll && !p.has('polls')) forbid('You can\'t create polls here');
      if (b.voice && !p.has('voiceMsgs')) forbid('You can\'t send voice messages here');
      if (!p.has('embed')) b.noembed = true;
      if (typeof b.body === 'string' && b.body.includes('<@&')) {
        const all = p.has('mentionEveryone');
        b.body = b.body.replace(/<@&([0-9a-z]{11})>/g, (m, rid) => {
          const r = this.one('SELECT name, ment FROM roles WHERE id=? AND sid=?', rid, ch.sid);
          if (!r) return '@deleted-role';
          return (r.ment || all) ? m : '@' + r.name;
        });
      }
    }
    return features.postMessage.call(this, me, chId, b, opts);
  },

  createThread(me, id, b) {
    const m = this.one('SELECT ch FROM messages WHERE id=?', id);
    if (m) { const ch = this.channel(m.ch); if (ch && ch.sid) { if (!['text', 'news'].includes(ch.kind)) bad('Threads live in text channels'); this.need(me.id, ch, 'createThreads'); } }
    return features.createThread.call(this, me, id, b);
  },

  react(me, id, b) {
    const m = this.one('SELECT ch FROM messages WHERE id=?', id);
    if (m && b && b.on !== false) { const ch = this.channel(m.ch); if (ch && ch.sid && !this.can(me.id, ch, 'react')) forbid('You can\'t react here'); }
    return features.react.call(this, me, id, b);
  },

  // ---------- payloads ----------
  chanOut(c) {
    if (!c) return null;
    const o = features.chanOut.call(this, c);
    o.cat = c.cat || null; o.slow = c.slow || 0; o.nsfw = !!c.nsfw; o.ow = c.ow ? JSON.parse(c.ow) : null;
    if (c.kind === 'forum' || c.kind === 'media') o.tags = c.tags ? JSON.parse(c.tags) : [];
    if (c.kind === 'thread') { o.ptags = c.ptags ? JSON.parse(c.ptags) : []; o.archived = !!c.archived; }
    return o;
  },

  serverPayload(s, uid) {
    const S = this.srv(s.id);
    const look = this.chanLookup();
    const rids = this.ridsOf(s.id, uid);
    const all = this.all('SELECT * FROM channels WHERE sid=? ORDER BY pos, id', s.id);
    for (const c of all) look(c.id);
    const visible = all.filter(c => c.kind === 'category' || channelPerms(S, uid, rids, c, look).has('view'));
    // hide empty categories the member can't see into
    const cats = new Set(visible.filter(c => c.kind !== 'category').map(c => c.cat));
    const mine = basePerms(S, uid, rids);
    const channels = visible.filter(c => c.kind !== 'category' || cats.has(c.id) || mine.has('manageChannels')).map(c => this.chanOut(c));
    const mrows = this.all('SELECT uid, nick, pending, onboarded FROM members WHERE sid=? ORDER BY joined', s.id);
    const mroles = {};
    for (const r of this.all('SELECT uid, rid FROM mroles WHERE sid=?', s.id)) (mroles[r.uid] = mroles[r.uid] || []).push(r.rid);
    const nicks = {};
    for (const m of mrows) if (m.nick) nicks[m.uid] = m.nick;
    const me = mrows.find(m => m.uid === uid) || {};
    const roles = this.all('SELECT * FROM roles WHERE sid=? ORDER BY pos DESC', s.id).map(r => ({ id: r.id, name: r.name, color: r.color, color2: r.color2, icon: r.icon, pos: r.pos, perms: r.perms, hoist: !!r.hoist, ment: !!r.ment }));
    const emojis = this.all('SELECT id, sid, name, animated, creator FROM emojis WHERE sid=? ORDER BY name', s.id);
    const events = this.all('SELECT * FROM events WHERE sid=? AND (end IS NULL OR end>?) AND start>? ORDER BY start', s.id, Date.now(), Date.now() - 12 * 3600000).map(e => this.eventOut(e, uid));
    return {
      id: s.id, name: s.name, icon: s.icon, owner: s.owner, channels, members: mrows.map(m => m.uid), emojis,
      banner: s.banner || null, descr: s.descr || '', splash: s.splash || null, vanity: s.vanity || null, rules: s.rules || '',
      onboarding: s.onboarding ? JSON.parse(s.onboarding) : [], welcome: s.welcome ? JSON.parse(s.welcome) : null,
      discover: !!s.discover, tag: s.tag || null, tagcolor: s.tagcolor || null,
      roles, mroles, nicks, pending: !!me.pending, onboarded: !!me.onboarded, events,
    };
  },

  pushServer(sid) {
    const s = this.server(sid);
    if (!s) return;
    for (const uid of this.serverAudience(sid)) this.send([uid], { t: 'server', server: this.serverPayload(s, uid) });
  },

  // ---------- servers ----------
  createServer(me, b) {
    this.throttle(me.id, 'srv', 5, 60000);
    const name = str(b.name, 40, 'Server name');
    const icon = b.icon ? this.fileMeta(b.icon, me.id).id : null;
    let tpl = null;
    if (b.template) {
      const t = this.one('SELECT * FROM templates WHERE code=?', String(b.template));
      if (!t) missing('That template doesn\'t exist');
      tpl = JSON.parse(t.data);
      this.sql.exec('UPDATE templates SET uses=uses+1 WHERE code=?', t.code);
    }
    const sid = newId(), now = Date.now();
    this.sql.exec('INSERT INTO servers (id,name,icon,owner,created) VALUES (?,?,?,?,?)', sid, name, icon, me.id, now);
    this.sql.exec('INSERT INTO members (sid,uid,joined,onboarded) VALUES (?,?,?,1)', sid, me.id, now);
    if (tpl) this.applyTemplate(sid, tpl);
    else {
      this.sql.exec("INSERT INTO roles (id,sid,name,pos,perms) VALUES (?,?,'@everyone',0,?)", sid, sid, DEFAULT.join(','));
      const tc = newId(), vc = newId();
      this.sql.exec("INSERT INTO channels (id,sid,kind,name,pos) VALUES (?,?,'category','Text channels',0)", tc, sid);
      this.sql.exec("INSERT INTO channels (id,sid,kind,name,pos) VALUES (?,?,'category','Voice channels',1)", vc, sid);
      this.sql.exec("INSERT INTO channels (id,sid,kind,name,pos,cat) VALUES (?,?,'text','general',0,?)", newId(), sid, tc);
      this.sql.exec("INSERT INTO channels (id,sid,kind,name,pos,cat) VALUES (?,?,'voice','Lounge',1,?)", newId(), sid, vc);
    }
    const s = this.serverPayload(this.server(sid), me.id);
    this.send([me.id], { t: 'server', server: s });
    return json(s);
  },

  updateServer(me, sid, b) {
    this.need(me.id, sid, 'manageServer');
    const s = this.server(sid);
    const set = {};
    if (b.name !== undefined) set.name = str(b.name, 40, 'Server name');
    for (const k of ['icon', 'banner', 'splash']) if (b[k] !== undefined) set[k] = b[k] ? this.fileMeta(b[k], me.id).id : null;
    if (b.descr !== undefined) set.descr = clean(b.descr, 300);
    if (b.rules !== undefined) set.rules = clean(b.rules, 4000) || null;
    if (b.discover !== undefined) {
      if (b.discover && this.one('SELECT COUNT(*) AS n FROM members WHERE sid=?', sid).n < 1) bad('Too small for discovery');
      set.discover = b.discover ? 1 : 0;
    }
    if (b.tag !== undefined) {
      const t = clean(b.tag, 4).toUpperCase().replace(/[^\p{L}\p{N}!?]/gu, '');
      if (b.tag && t.length < 2) bad('Tags are 2 to 4 letters or numbers');
      set.tag = t || null;
    }
    if (b.tagcolor !== undefined) set.tagcolor = COLOR.test(b.tagcolor || '') ? b.tagcolor : null;
    if (b.vanity !== undefined) {
      const v = clean(b.vanity, 32).toLowerCase();
      if (v && !/^[a-z0-9-]{3,32}$/.test(v)) bad('Vanity links are 3-32 letters, numbers or dashes');
      if (v && (this.one('SELECT 1 AS x FROM servers WHERE vanity=? AND id<>?', v, sid) || this.one('SELECT 1 AS x FROM invites WHERE code=?', v))) bad('That link is taken');
      set.vanity = v || null;
    }
    if (b.onboarding !== undefined) {
      const roles = new Set(this.all('SELECT id FROM roles WHERE sid=? AND id<>?', sid, sid).map(r => r.id));
      const qs = (Array.isArray(b.onboarding) ? b.onboarding : []).slice(0, 8).map(q => ({
        q: clean(q && q.q, 100), multi: !!(q && q.multi), required: !!(q && q.required),
        options: (Array.isArray(q && q.options) ? q.options : []).slice(0, 12).map(o => ({ label: clean(o && o.label, 50), emoji: o && o.emoji ? clean(o.emoji, 64) : null, roles: (Array.isArray(o && o.roles) ? o.roles : []).filter(r => roles.has(r)).slice(0, 5) })).filter(o => o.label),
      })).filter(q => q.q && q.options.length);
      set.onboarding = qs.length ? JSON.stringify(qs) : null;
    }
    if (b.welcome !== undefined) {
      const chans = new Set(this.all('SELECT id FROM channels WHERE sid=?', sid).map(c => c.id));
      const w = b.welcome && typeof b.welcome === 'object' ? { descr: clean(b.welcome.descr, 200), items: (Array.isArray(b.welcome.items) ? b.welcome.items : []).filter(i => i && chans.has(i.ch)).slice(0, 5).map(i => ({ ch: i.ch, text: clean(i.text, 60), emoji: i.emoji ? clean(i.emoji, 64) : null })) } : null;
      set.welcome = w && (w.descr || w.items.length) ? JSON.stringify(w) : null;
    }
    const keys = Object.keys(set);
    if (keys.length) this.sql.exec(`UPDATE servers SET ${keys.map(k => k + '=?').join(', ')} WHERE id=?`, ...keys.map(k => set[k]), sid);
    if (set.rules === null && s.rules) this.sql.exec('UPDATE members SET pending=0 WHERE sid=?', sid);
    this.pushServer(sid);
    return json(this.serverPayload(this.server(sid), me.id));
  },

  deleteServer(me, sid) {
    this.requireOwner(sid, me.id);
    const aud = this.serverAudience(sid);
    for (const ch of this.all('SELECT id FROM channels WHERE sid=?', sid)) this.wipeChannel(ch.id);
    for (const t of ['members', 'emojis', 'invites', 'roles', 'mroles', 'templates']) this.sql.exec(`DELETE FROM ${t} WHERE sid=?`, sid);
    this.sql.exec('DELETE FROM rsvp WHERE eid IN (SELECT id FROM events WHERE sid=?)', sid);
    this.sql.exec('DELETE FROM events WHERE sid=?', sid);
    this.sql.exec('UPDATE users SET wtag=NULL WHERE wtag=?', sid);
    this.sql.exec('DELETE FROM servers WHERE id=?', sid);
    this.send(aud, { t: 'server.gone', id: sid });
    return json({ ok: true });
  },

  removeMember(sid, uid) {
    for (const c of this.all('SELECT id FROM channels WHERE sid=?', sid)) this.kickVoice(c.id, uid);
    this.sql.exec('DELETE FROM members WHERE sid=? AND uid=?', sid, uid);
    this.sql.exec('DELETE FROM mroles WHERE sid=? AND uid=?', sid, uid);
    this.sql.exec('UPDATE users SET wtag=NULL WHERE id=? AND wtag=?', uid, sid);
    this.send([uid], { t: 'server.gone', id: sid });
    this.send(this.serverAudience(sid), { t: 'member.remove', sid, uid });
  },

  kick(me, sid, b) {
    this.need(me.id, sid, 'kick');
    if (b.uid === me.id) bad('You can\'t kick yourself');
    if (!this.isMember(sid, b.uid)) missing('Not a member');
    if (!this.outranks(sid, me.id, b.uid)) forbid('They have a role as high as yours');
    this.removeMember(sid, b.uid);
    return json({ ok: true });
  },

  // ---------- members ----------
  updateMember(me, sid, uid, b) {
    if (!this.isMember(sid, uid)) missing('Not a member');
    if (b.nick !== undefined) {
      if (uid === me.id) this.need(me.id, sid, 'changeNick');
      else { this.need(me.id, sid, 'manageNicks'); if (!this.outranks(sid, me.id, uid)) forbid('They have a role as high as yours'); }
      this.sql.exec('UPDATE members SET nick=? WHERE sid=? AND uid=?', clean(b.nick, 32) || null, sid, uid);
    }
    if (Array.isArray(b.roles)) {
      this.need(me.id, sid, 'manageRoles');
      const s = this.srv(sid);
      const myTop = topPos(s, me.id, this.ridsOf(sid, me.id));
      const cur = new Set(this.ridsOf(sid, uid));
      const want = new Set(b.roles.map(String));
      const byId = new Map(s.roles.map(r => [r.id, r]));
      for (const rid of new Set([...cur, ...want])) {
        if (rid === sid || !byId.has(rid) || cur.has(rid) === want.has(rid)) continue;
        if (byId.get(rid).pos >= myTop) forbid('You can only manage roles below your highest role');
        if (want.has(rid)) this.sql.exec('INSERT OR IGNORE INTO mroles (sid,uid,rid) VALUES (?,?,?)', sid, uid, rid);
        else this.sql.exec('DELETE FROM mroles WHERE sid=? AND uid=? AND rid=?', sid, uid, rid);
      }
    }
    this.pushServer(sid);
    return json({ ok: true });
  },

  acceptRules(me, sid) {
    if (!this.isMember(sid, me.id)) missing('Server not found');
    this.sql.exec('UPDATE members SET pending=0 WHERE sid=? AND uid=?', sid, me.id);
    this.send([me.id], { t: 'server', server: this.serverPayload(this.server(sid), me.id) });
    return json({ ok: true });
  },

  onboard(me, sid, b) {
    const s = this.server(sid);
    if (!s || !this.isMember(sid, me.id)) missing('Server not found');
    const qs = s.onboarding ? JSON.parse(s.onboarding) : [];
    const picks = Array.isArray(b.answers) ? b.answers : [];
    const give = new Set();
    qs.forEach((q, i) => {
      const chosen = (Array.isArray(picks[i]) ? picks[i] : []).map(Number).filter(n => n >= 0 && n < q.options.length);
      if (q.required && !chosen.length) bad(`Answer "${q.q}"`);
      for (const n of (q.multi ? chosen : chosen.slice(0, 1))) for (const r of q.options[n].roles) give.add(r);
    });
    const valid = new Set(this.all('SELECT id FROM roles WHERE sid=?', sid).map(r => r.id));
    for (const r of give) if (valid.has(r) && r !== sid) this.sql.exec('INSERT OR IGNORE INTO mroles (sid,uid,rid) VALUES (?,?,?)', sid, me.id, r);
    this.sql.exec('UPDATE members SET onboarded=1 WHERE sid=? AND uid=?', sid, me.id);
    this.pushServer(sid);
    return json({ ok: true });
  },

  // ---------- roles ----------
  createRole(me, sid, b) {
    this.need(me.id, sid, 'manageRoles');
    if (this.one('SELECT COUNT(*) AS n FROM roles WHERE sid=?', sid).n >= 250) bad('This server is at the 250 role limit');
    const id = newId();
    const top = this.one('SELECT MAX(pos) AS p FROM roles WHERE sid=?', sid).p || 0;
    const s = this.srv(sid);
    const myTop = topPos(s, me.id, this.ridsOf(sid, me.id));
    const pos = Math.min(top + 1, myTop === Infinity ? top + 1 : myTop);
    this.sql.exec('UPDATE roles SET pos=pos+1 WHERE sid=? AND pos>=? AND id<>?', sid, pos, sid);
    this.sql.exec('INSERT INTO roles (id,sid,name,color,pos,perms) VALUES (?,?,?,?,?,?)', id, sid, clean(b.name, 40) || 'new role', COLOR.test(b.color || '') ? b.color : null, pos, '');
    this.pushServer(sid);
    return json({ id });
  },

  roleOf(me, rid) {
    const r = this.one('SELECT * FROM roles WHERE id=?', rid);
    if (!r) missing('Role not found');
    this.need(me.id, r.sid, 'manageRoles');
    const s = this.srv(r.sid);
    if (r.id !== r.sid && r.pos >= topPos(s, me.id, this.ridsOf(r.sid, me.id))) forbid('You can only edit roles below your highest role');
    return r;
  },

  updateRole(me, rid, b) {
    const r = this.roleOf(me, rid);
    const set = {};
    if (b.name !== undefined && r.id !== r.sid) set.name = str(b.name, 40, 'Role name');
    if (b.color !== undefined) set.color = COLOR.test(b.color || '') ? b.color : null;
    if (b.color2 !== undefined) set.color2 = COLOR.test(b.color2 || '') ? b.color2 : null;
    if (b.icon !== undefined) set.icon = b.icon ? clean(b.icon, 64) : null;
    if (b.hoist !== undefined) set.hoist = b.hoist ? 1 : 0;
    if (b.ment !== undefined) set.ment = b.ment ? 1 : 0;
    if (b.perms !== undefined) {
      const mine = this.permsIn(me.id, r.sid);
      const want = parse(b.perms), cur = parse(r.perms);
      for (const p of ALL) if (want.has(p) !== cur.has(p) && !mine.has(p)) forbid(`You can't grant ${p} without having it`);
      set.perms = fmt(want);
    }
    const keys = Object.keys(set);
    if (keys.length) this.sql.exec(`UPDATE roles SET ${keys.map(k => k + '=?').join(', ')} WHERE id=?`, ...keys.map(k => set[k]), rid);
    this.pushServer(r.sid);
    return json({ ok: true });
  },

  deleteRole(me, rid) {
    const r = this.roleOf(me, rid);
    if (r.id === r.sid) bad('@everyone can\'t be deleted');
    this.sql.exec('DELETE FROM mroles WHERE rid=?', rid);
    this.sql.exec('DELETE FROM roles WHERE id=?', rid);
    for (const c of this.all('SELECT id, ow FROM channels WHERE sid=? AND ow IS NOT NULL', r.sid)) {
      const ow = JSON.parse(c.ow).filter(o => o.id !== rid);
      this.sql.exec('UPDATE channels SET ow=? WHERE id=?', JSON.stringify(ow), c.id);
    }
    this.pushServer(r.sid);
    return json({ ok: true });
  },

  orderRoles(me, sid, b) {
    this.need(me.id, sid, 'manageRoles');
    const s = this.srv(sid);
    const myTop = topPos(s, me.id, this.ridsOf(sid, me.id));
    const ids = (Array.isArray(b.ids) ? b.ids : []).map(String);
    const byId = new Map(s.roles.map(r => [r.id, r]));
    const list = ids.filter(id => byId.has(id) && id !== sid);
    if (list.length !== s.roles.length - 1) bad('Send every role once');
    // ids come highest first
    const n = list.length;
    list.forEach((id, i) => {
      const pos = n - i;
      if (byId.get(id).pos !== pos && (byId.get(id).pos >= myTop || pos >= myTop)) forbid('You can only move roles below your highest role');
    });
    list.forEach((id, i) => this.sql.exec('UPDATE roles SET pos=? WHERE id=?', n - i, id));
    this.pushServer(sid);
    return json({ ok: true });
  },

  // ---------- channels ----------
  createChannel(me, sid, b) {
    this.need(me.id, sid, 'manageChannels');
    const kind = KINDS.includes(b.kind) ? b.kind : 'text';
    const name = chanName(kind, b.name);
    if (this.one('SELECT COUNT(*) AS n FROM channels WHERE sid=? AND kind<>?', sid, 'thread').n >= 500) bad('This server is at the 500 channel limit');
    let cat = null;
    if (b.cat && kind !== 'category') { const c = this.channel(b.cat); if (c && c.sid === sid && c.kind === 'category') cat = c.id; }
    const max = this.one('SELECT MAX(pos) AS p FROM channels WHERE sid=? AND kind<>?', sid, 'thread').p;
    const id = newId();
    let ow = null;
    if (b.private) ow = JSON.stringify([{ t: 'role', id: sid, allow: '', deny: 'view' }, { t: 'member', id: me.id, allow: 'view', deny: '' }]);
    this.sql.exec('INSERT INTO channels (id,sid,kind,name,pos,cat,ow,topic) VALUES (?,?,?,?,?,?,?,?)', id, sid, kind, name, (max ?? -1) + 1, cat, ow, clean(b.topic, 1024));
    this.pushServer(sid);
    return json(this.chanOut(this.channel(id)));
  },

  updateChannel(me, id, b) {
    const ch = this.channel(id);
    if (!ch || !ch.sid) missing('Channel not found');
    const own = ch.kind === 'thread' && ch.owner === me.id;
    if (!own) this.need(me.id, ch, ch.kind === 'thread' ? 'manageThreads' : 'manageChannels');
    const set = {};
    if (b.name !== undefined) set.name = chanName(ch.kind === 'thread' ? 'voice' : ch.kind, b.name);
    if (b.topic !== undefined) set.topic = clean(b.topic, ch.kind === 'forum' || ch.kind === 'media' ? 4000 : 1024);
    if (b.slow !== undefined) { const v = Math.max(0, Math.min(21600, Math.floor(+b.slow || 0))); set.slow = v; }
    if (b.nsfw !== undefined) set.nsfw = b.nsfw ? 1 : 0;
    if (b.kind !== undefined && ['text', 'news'].includes(ch.kind) && ['text', 'news'].includes(b.kind)) set.kind = b.kind;
    if (b.tags !== undefined && (ch.kind === 'forum' || ch.kind === 'media')) {
      const tags = (Array.isArray(b.tags) ? b.tags : []).slice(0, 20).map(t => ({ id: (t && t.id) || code(6), name: clean(t && t.name, 20), emoji: t && t.emoji ? clean(t.emoji, 64) : null, mod: !!(t && t.mod) })).filter(t => t.name);
      set.tags = JSON.stringify(tags);
    }
    if (b.ptags !== undefined && ch.kind === 'thread') {
      const parent = this.channel(ch.parent);
      const allowed = new Set(parent && parent.tags ? JSON.parse(parent.tags).map(t => t.id) : []);
      set.ptags = JSON.stringify((Array.isArray(b.ptags) ? b.ptags : []).filter(t => allowed.has(t)).slice(0, 5));
    }
    if (b.archived !== undefined && ch.kind === 'thread') set.archived = b.archived ? 1 : 0;
    const keys = Object.keys(set);
    if (keys.length) this.sql.exec(`UPDATE channels SET ${keys.map(k => k + '=?').join(', ')} WHERE id=?`, ...keys.map(k => set[k]), id);
    this.pushServer(ch.sid);
    return json(this.chanOut(this.channel(id)));
  },

  deleteChannel(me, id) {
    const ch = this.channel(id);
    if (!ch || !ch.sid) missing('Channel not found');
    if (!(ch.kind === 'thread' && ch.owner === me.id)) this.need(me.id, ch, ch.kind === 'thread' ? 'manageThreads' : 'manageChannels');
    if (TEXTY.includes(ch.kind) && ch.kind !== 'thread' && this.one("SELECT COUNT(*) AS n FROM channels WHERE sid=? AND kind IN ('text','news')", ch.sid).n <= 1) bad('A server needs at least one text channel');
    if (ch.kind === 'category') this.sql.exec('UPDATE channels SET cat=NULL WHERE cat=?', id);
    if (ch.pmid) this.sql.exec('UPDATE messages SET thread=NULL WHERE id=?', ch.pmid);
    const aud = this.serverAudience(ch.sid);
    const gone = [id, ...this.all('SELECT id FROM channels WHERE parent=?', id).map(r => r.id)];
    this.wipeChannel(id);
    for (const g of gone) this.send(aud, { t: 'channel.gone', id: g, sid: ch.sid });
    if (ch.pmid) { const pm = this.one('SELECT * FROM messages WHERE id=?', ch.pmid); if (pm) this.send(this.audience(this.channel(pm.ch)), { t: 'msg.edit', msg: this.msgOut(pm) }); }
    this.pushServer(ch.sid);
    return json({ ok: true });
  },

  // drag and drop: items in display order, each { id, cat }
  layout(me, sid, b) {
    this.need(me.id, sid, 'manageChannels');
    const chans = new Map(this.all("SELECT id, kind FROM channels WHERE sid=? AND kind<>'thread'", sid).map(c => [c.id, c]));
    const items = (Array.isArray(b.items) ? b.items : []).filter(i => i && chans.has(i.id));
    items.forEach((it, i) => {
      const c = chans.get(it.id);
      const cat = c.kind !== 'category' && it.cat && chans.has(it.cat) && chans.get(it.cat).kind === 'category' ? it.cat : null;
      this.sql.exec('UPDATE channels SET pos=?, cat=? WHERE id=?', i, c.kind === 'category' ? null : cat, it.id);
      if (it.sync && c.kind !== 'category') this.sql.exec('UPDATE channels SET ow=NULL WHERE id=?', it.id);
    });
    this.pushServer(sid);
    return json({ ok: true });
  },

  setOverride(me, id, b) {
    const ch = this.channel(id);
    if (!ch || !ch.sid || ch.kind === 'thread') missing('Channel not found');
    this.need(me.id, ch, 'manageRoles');
    const t = b.t === 'member' ? 'member' : 'role';
    const target = String(b.id || '');
    if (t === 'role' ? !this.one('SELECT 1 AS x FROM roles WHERE id=? AND sid=?', target, ch.sid) : !this.isMember(ch.sid, target)) missing('Role or member not found');
    const mine = this.permsIn(me.id, ch);
    const allow = [...parse(b.allow)].filter(p => CHANNEL_PERMS.includes(p));
    const deny = [...parse(b.deny)].filter(p => CHANNEL_PERMS.includes(p) && !allow.includes(p));
    for (const p of [...allow, ...deny]) if (!mine.has(p) && !mine.has('admin')) forbid(`You can't change ${p} without having it`);
    // editing a synced channel copies the category's overrides first
    let ow;
    if (ch.ow) ow = JSON.parse(ch.ow);
    else if (ch.cat) { const cat = this.channel(ch.cat); ow = cat && cat.ow ? JSON.parse(cat.ow) : []; }
    else ow = [];
    ow = ow.filter(o => !(o.t === t && o.id === target));
    if (!b.remove && (allow.length || deny.length || t === 'member' || target === ch.sid)) ow.push({ t, id: target, allow: allow.join(','), deny: deny.join(',') });
    this.sql.exec('UPDATE channels SET ow=? WHERE id=?', JSON.stringify(ow), id);
    // channels synced to this category follow automatically since they read the category
    this.pushServer(ch.sid);
    return json({ ok: true });
  },

  syncChannel(me, id) {
    const ch = this.channel(id);
    if (!ch || !ch.sid || !ch.cat) bad('This channel isn\'t in a category');
    this.need(me.id, ch, 'manageRoles');
    this.sql.exec('UPDATE channels SET ow=NULL WHERE id=?', id);
    this.pushServer(ch.sid);
    return json({ ok: true });
  },

  // ---------- forum posts ----------
  createPost(me, id, b) {
    const ch = this.channel(id);
    if (!ch || !this.canSee(ch, me.id) || !['forum', 'media'].includes(ch.kind)) missing('Channel not found');
    const p = this.permsIn(me.id, ch);
    if (!p.has('send')) forbid('You can\'t post here');
    const m = this.one('SELECT pending FROM members WHERE sid=? AND uid=?', ch.sid, me.id);
    if (m && m.pending) forbid('Accept the server rules first');
    this.throttle(me.id, 'post', 6, 60000);
    const title = str(b.title, 100, 'Title');
    const files = Array.isArray(b.files) ? b.files : [];
    if (ch.kind === 'media' && !files.length) bad('Media posts need an image or video');
    const tags = ch.tags ? JSON.parse(ch.tags) : [];
    const ptags = (Array.isArray(b.tags) ? b.tags : []).filter(t => tags.some(x => x.id === t && (!x.mod || p.has('manageThreads')))).slice(0, 5);
    const tid = newId();
    this.sql.exec("INSERT INTO channels (id,sid,kind,name,parent,owner,pos,ptags) VALUES (?,?,'thread',?,?,?,0,?)", tid, ch.sid, title, ch.id, me.id, JSON.stringify(ptags));
    try { features.postMessage.call(this, me, tid, { body: typeof b.body === 'string' ? b.body : '', files }, { internal: true }); }
    catch (e) { this.wipeChannel(tid); throw e; }
    this.sql.exec('UPDATE channels SET last=? WHERE id=?', this.one('SELECT last FROM channels WHERE id=?', tid).last, ch.id);
    this.pushServer(ch.sid);
    return json(this.chanOut(this.channel(tid)));
  },

  forumPosts(me, id, url) {
    const ch = this.channel(id);
    if (!ch || !this.canSee(ch, me.id)) missing('Channel not found');
    const sort = url.searchParams.get('sort') === 'new' ? 'c.id DESC' : 'COALESCE(c.last, c.id) DESC';
    const rows = this.all(`SELECT c.* FROM channels c WHERE c.parent=? AND c.kind='thread' ORDER BY ${sort} LIMIT 100`, id);
    const users = new Set();
    const posts = rows.map(t => {
      const first = this.one('SELECT * FROM messages WHERE ch=? ORDER BY id LIMIT 1', t.id);
      const n = this.one("SELECT COUNT(*) AS n FROM messages WHERE ch=? AND kind='msg'", t.id).n;
      users.add(t.owner);
      if (first) users.add(first.author);
      const react = first ? this.one('SELECT emoji, COUNT(*) AS n FROM reactions WHERE mid=? GROUP BY emoji ORDER BY n DESC LIMIT 1', first.id) : null;
      return { ...this.chanOut(t), first: first ? this.msgOut(first) : null, replies: Math.max(0, n - 1), react };
    });
    const umap = {};
    for (const u of users) if (u) umap[u] = this.getUser(u);
    return json({ posts, users: umap });
  },

  // ---------- invites ----------
  createInvite(me, sid, b = {}) {
    this.need(me.id, sid, 'createInvite');
    const ages = [1800, 3600, 21600, 43200, 86400, 604800, 0];
    const age = ages.includes(+b.maxAge) ? +b.maxAge : (b.maxAge === undefined ? 604800 : 604800);
    const uses = [0, 1, 5, 10, 25, 50, 100].includes(+b.maxUses) ? +b.maxUses : 0;
    if (b.maxAge === undefined && b.maxUses === undefined) {
      const existing = this.one('SELECT code FROM invites WHERE sid=? AND creator=? AND maxuses IS NULL AND (expires IS NULL OR expires>?) ORDER BY created DESC', sid, me.id, Date.now() + 86400000);
      if (existing) return json({ code: existing.code });
    }
    const c = code(8);
    this.sql.exec('INSERT INTO invites (code,sid,creator,created,expires,maxuses) VALUES (?,?,?,?,?,?)', c, sid, me.id, Date.now(), age ? Date.now() + age * 1000 : null, uses || null);
    return json({ code: c, expires: age ? Date.now() + age * 1000 : null, maxUses: uses || null });
  },

  listInvites(me, sid) {
    this.need(me.id, sid, 'manageServer');
    const rows = this.all('SELECT * FROM invites WHERE sid=? ORDER BY created DESC', sid).filter(i => !this.inviteDead(i));
    const users = {};
    for (const r of rows) users[r.creator] = this.getUser(r.creator);
    return json({ invites: rows.map(i => ({ code: i.code, creator: i.creator, created: i.created, uses: i.uses, maxUses: i.maxuses, expires: i.expires })), users });
  },

  deleteInvite(me, c) {
    const inv = this.one('SELECT * FROM invites WHERE code=?', c);
    if (!inv) missing('Invite not found');
    if (inv.creator !== me.id) this.need(me.id, inv.sid, 'manageServer');
    this.sql.exec('DELETE FROM invites WHERE code=?', c);
    return json({ ok: true });
  },

  inviteDead(i) { return (i.expires && i.expires < Date.now()) || (i.maxuses && i.uses >= i.maxuses); },

  findInvite(c) {
    c = String(c || '');
    const inv = this.one('SELECT * FROM invites WHERE code=?', c);
    if (inv) return this.inviteDead(inv) ? null : inv;
    const s = this.one('SELECT id, owner FROM servers WHERE vanity=?', c.toLowerCase());
    return s ? { code: c, sid: s.id, creator: s.owner, vanity: true } : null;
  },

  peekInvite(me, c) {
    const inv = this.findInvite(c);
    if (!inv) missing('That invite is invalid or expired');
    const s = this.server(inv.sid);
    const n = this.one('SELECT COUNT(*) AS n FROM members WHERE sid=?', s.id).n;
    const online = this.serverAudience(s.id).filter(u => this.visibleOnline(u)).length;
    return json({ server: { id: s.id, name: s.name, icon: s.icon, banner: s.banner, splash: s.splash, descr: s.descr || '' }, members: n, online, joined: !!me && this.isMember(s.id, me.id), inviter: inv.vanity ? null : this.getUser(inv.creator) });
  },

  useInvite(me, c) {
    const inv = this.findInvite(c);
    if (!inv) missing('That invite is invalid or expired');
    if (!this.isMember(inv.sid, me.id) && !inv.vanity) this.sql.exec('UPDATE invites SET uses=uses+1 WHERE code=?', inv.code);
    return this.addMember(me, inv.sid);
  },

  addMember(me, sid) {
    const s = this.server(sid);
    if (!this.isMember(sid, me.id)) {
      const onboarding = s.onboarding ? JSON.parse(s.onboarding) : [];
      this.sql.exec('INSERT INTO members (sid,uid,joined,pending,onboarded) VALUES (?,?,?,?,?)', sid, me.id, Date.now(), s.rules ? 1 : 0, onboarding.length ? 0 : 1);
      const aud = this.serverAudience(sid);
      const users = {};
      for (const u of aud) users[u] = this.getUser(u);
      this.send(aud.filter(u => u !== me.id), { t: 'member.add', sid, user: this.getUser(me.id), online: true });
      const out = this.serverPayload(s, me.id);
      const visible = new Set(out.channels.map(c => c.id));
      const general = this.all("SELECT * FROM channels WHERE sid=? AND kind IN ('text','news') ORDER BY pos", sid).find(c => this.canSee(c, me.id));
      if (general) this.systemMessage(general.id, me.id, 'join');
      this.send([me.id], { t: 'server', server: out, users, voice: this.voiceStates(visible).filter(v => visible.has(v.ch)), online: aud.filter(u => this.visibleOnline(u)) });
      return json(out);
    }
    return json(this.serverPayload(s, me.id));
  },

  // ---------- discovery ----------
  discover(me, url) {
    const q = clean(url.searchParams.get('q'), 60).toLowerCase();
    const rows = this.all('SELECT s.*, (SELECT COUNT(*) FROM members m WHERE m.sid=s.id) AS n FROM servers s WHERE s.discover=1 ORDER BY n DESC LIMIT 200')
      .filter(s => !q || s.name.toLowerCase().includes(q) || (s.descr || '').toLowerCase().includes(q)).slice(0, 48);
    return json({ servers: rows.map(s => ({ id: s.id, name: s.name, icon: s.icon, banner: s.banner, splash: s.splash, descr: s.descr || '', members: s.n, online: this.all('SELECT uid FROM members WHERE sid=?', s.id).filter(r => this.visibleOnline(r.uid)).length, joined: this.isMember(s.id, me.id), tag: s.tag })) });
  },

  joinDiscoverable(me, sid) {
    const s = this.server(sid);
    if (!s || !s.discover) missing('Server not found');
    return this.addMember(me, sid);
  },

  // ---------- server tags ----------
  wearTag(me, b) {
    const sid = b.sid ? String(b.sid) : null;
    if (sid) { const s = this.server(sid); if (!s || !s.tag || !this.isMember(sid, me.id)) bad('That server has no tag'); }
    this.sql.exec('UPDATE users SET wtag=? WHERE id=?', sid, me.id);
    const pub = this.getUser(me.id);
    this.send([me.id, ...this.contacts(me.id)], { t: 'user', user: pub });
    return json(pub);
  },

  userPublic(u) {
    const out = features.userPublic.call(this, u);
    if (out && u.wtag) { const s = this.server(u.wtag); if (s && s.tag) out.stag = { sid: s.id, tag: s.tag, color: s.tagcolor || null, icon: s.icon || null, name: s.name }; }
    return out;
  },

  // ---------- events ----------
  eventOut(e, uid) {
    const n = this.one('SELECT COUNT(*) AS n FROM rsvp WHERE eid=?', e.id).n;
    const going = !!this.one('SELECT 1 AS x FROM rsvp WHERE eid=? AND uid=?', e.id, uid);
    return { id: e.id, sid: e.sid, ch: e.ch, name: e.name, descr: e.descr, loc: e.loc, start: e.start, end: e.end, creator: e.creator, cover: e.cover, interested: n, going, live: e.start <= Date.now() && (!e.end || e.end > Date.now()) };
  },

  createEvent(me, sid, b) {
    this.need(me.id, sid, 'createEvents');
    const start = +b.start;
    if (!start || start < Date.now() - 60000 || start > Date.now() + 365 * 86400000) bad('Pick a start time in the future');
    const end = b.end ? +b.end : null;
    if (end && end <= start) bad('The end has to be after the start');
    let ch = null, loc = null;
    if (b.ch) { const c = this.channel(b.ch); if (!c || c.sid !== sid || (c.kind !== 'voice' && c.kind !== 'stage')) bad('Pick a voice channel'); ch = c.id; }
    else loc = str(b.loc, 100, 'Location');
    const id = newId();
    this.sql.exec('INSERT INTO events (id,sid,ch,name,descr,loc,start,end,creator,cover) VALUES (?,?,?,?,?,?,?,?,?,?)', id, sid, ch, str(b.name, 100, 'Event name'), clean(b.descr, 1000), loc, start, end, me.id, b.cover ? this.fileMeta(b.cover, me.id).id : null);
    this.sql.exec('INSERT OR IGNORE INTO rsvp (eid,uid) VALUES (?,?)', id, me.id);
    this.armAlarm();
    this.pushServer(sid);
    return json({ id });
  },

  eventOf(me, id, edit) {
    const e = this.one('SELECT * FROM events WHERE id=?', id);
    if (!e || !this.isMember(e.sid, me.id)) missing('Event not found');
    if (edit && e.creator !== me.id) this.need(me.id, e.sid, 'manageEvents');
    return e;
  },

  updateEvent(me, id, b) {
    const e = this.eventOf(me, id, true);
    const set = {};
    if (b.name !== undefined) set.name = str(b.name, 100, 'Event name');
    if (b.descr !== undefined) set.descr = clean(b.descr, 1000);
    if (b.start !== undefined) { set.start = +b.start; set.notified = 0; }
    if (b.end !== undefined) set.end = b.end ? +b.end : null;
    if (b.loc !== undefined) set.loc = clean(b.loc, 100) || null;
    if (b.endNow) set.end = Date.now();
    const keys = Object.keys(set);
    if (keys.length) this.sql.exec(`UPDATE events SET ${keys.map(k => k + '=?').join(', ')} WHERE id=?`, ...keys.map(k => set[k]), id);
    this.armAlarm();
    this.pushServer(e.sid);
    return json({ ok: true });
  },

  deleteEvent(me, id) {
    const e = this.eventOf(me, id, true);
    this.sql.exec('DELETE FROM rsvp WHERE eid=?', id);
    this.sql.exec('DELETE FROM events WHERE id=?', id);
    this.pushServer(e.sid);
    return json({ ok: true });
  },

  rsvp(me, id, b) {
    const e = this.eventOf(me, id, false);
    if (b.on === false) this.sql.exec('DELETE FROM rsvp WHERE eid=? AND uid=?', id, me.id);
    else this.sql.exec('INSERT OR IGNORE INTO rsvp (eid,uid) VALUES (?,?)', id, me.id);
    this.pushServer(e.sid);
    return json(this.eventOut(this.one('SELECT * FROM events WHERE id=?', id), me.id));
  },

  // called from the alarm: tell interested people an event is starting
  fireEvents() {
    const now = Date.now();
    for (const e of this.all('SELECT * FROM events WHERE notified=0 AND start<=?', now + 1000)) {
      this.sql.exec('UPDATE events SET notified=1 WHERE id=?', e.id);
      const s = this.server(e.sid);
      const uids = this.all('SELECT uid FROM rsvp WHERE eid=?', e.id).map(r => r.uid);
      this.send(uids, { t: 'event.start', event: this.eventOut(e, null), server: s ? s.name : '' });
    }
    const next = this.one('SELECT MIN(start) AS t FROM events WHERE notified=0');
    return next && next.t ? next.t : null;
  },

  // ---------- announcement follows ----------
  follow(me, id, b) {
    const src = this.channel(id);
    if (!src || src.kind !== 'news' || !this.canSee(src, me.id)) missing('Announcement channel not found');
    const dst = this.channel(b.dst);
    if (!dst || !dst.sid || !['text', 'news'].includes(dst.kind)) bad('Pick a text channel');
    this.need(me.id, dst, 'manageWebhooks', 'You need Manage webhooks in that channel');
    if (this.one('SELECT COUNT(*) AS n FROM follows WHERE dst=?', dst.id).n >= 10) bad('That channel follows 10 channels already');
    this.sql.exec('INSERT OR IGNORE INTO follows (src,dst,by) VALUES (?,?,?)', src.id, dst.id, me.id);
    const s = this.server(src.sid);
    features.postMessage.call(this, this.one('SELECT * FROM users WHERE id=?', me.id), dst.id, { body: `Now following **${s.name} #${src.name}**. Published posts show up here.` }, { internal: true });
    return json({ ok: true });
  },

  unfollow(me, id, dstId) {
    const dst = this.channel(dstId);
    if (!dst) missing('Channel not found');
    this.need(me.id, dst, 'manageWebhooks');
    this.sql.exec('DELETE FROM follows WHERE src=? AND dst=?', id, dstId);
    return json({ ok: true });
  },

  publish(me, mid) {
    const m = this.one('SELECT * FROM messages WHERE id=?', mid);
    if (!m) missing('Message not found');
    const ch = this.channel(m.ch);
    if (!ch || ch.kind !== 'news') bad('Only announcement posts can be published');
    if (m.author !== me.id) this.need(me.id, ch, 'manageMessages');
    if ((m.flags || 0) & 32) bad('Already published');
    this.sql.exec('UPDATE messages SET flags=flags|32 WHERE id=?', mid);
    const s = this.server(ch.sid);
    const author = this.one('SELECT * FROM users WHERE id=?', m.author);
    const fwd = { ch: ch.id, sid: ch.sid, id: m.id, author: m.author, body: m.body, att: m.att ? JSON.parse(m.att) : [], at: timeOf(m.id), flags: 0, xpost: { server: s.name, icon: s.icon, channel: ch.name } };
    let n = 0;
    for (const f of this.all('SELECT dst FROM follows WHERE src=?', ch.id)) {
      if (!this.channel(f.dst)) continue;
      try { features.postMessage.call(this, author, f.dst, { body: '' }, { internal: true, system: true, fwd }); n++; } catch (e) { console.error('publish', e && e.message); }
    }
    this.send(this.audience(ch), { t: 'msg.edit', msg: this.msgOut(this.one('SELECT * FROM messages WHERE id=?', mid)) });
    return json({ ok: true, sent: n });
  },

  // ---------- templates ----------
  makeTemplate(me, sid, b) {
    this.need(me.id, sid, 'manageServer');
    const s = this.server(sid);
    const roles = this.all('SELECT * FROM roles WHERE sid=? ORDER BY pos', sid);
    const rmap = new Map(roles.map((r, i) => [r.id, r.id === sid ? 'everyone' : 'r' + i]));
    const chans = this.all("SELECT * FROM channels WHERE sid=? AND kind<>'thread' ORDER BY pos", sid);
    const cmap = new Map(chans.map((c, i) => [c.id, 'c' + i]));
    const mapOw = (ow) => ow ? JSON.parse(ow).filter(o => o.t === 'role' && rmap.has(o.id)).map(o => ({ ...o, id: rmap.get(o.id) })) : null;
    const data = {
      roles: roles.map(r => ({ key: rmap.get(r.id), name: r.name, color: r.color, color2: r.color2, icon: r.icon, pos: r.pos, perms: r.perms, hoist: r.hoist, ment: r.ment })),
      channels: chans.map(c => ({ key: cmap.get(c.id), kind: c.kind, name: c.name, topic: c.topic, cat: c.cat ? cmap.get(c.cat) : null, slow: c.slow, nsfw: c.nsfw, ow: mapOw(c.ow), tags: c.tags ? JSON.parse(c.tags) : null })),
      rules: s.rules || null,
    };
    const existing = this.one('SELECT code FROM templates WHERE sid=?', sid);
    const c = existing ? existing.code : code(10);
    if (existing) this.sql.exec('UPDATE templates SET data=?, name=? WHERE code=?', JSON.stringify(data), clean(b.name, 60) || s.name, c);
    else this.sql.exec('INSERT INTO templates (code,sid,name,data,creator,created) VALUES (?,?,?,?,?,?)', c, sid, clean(b.name, 60) || s.name, JSON.stringify(data), me.id, Date.now());
    return json({ code: c });
  },

  getTemplate(me, c) {
    const t = this.one('SELECT * FROM templates WHERE code=?', c);
    if (!t) missing('That template doesn\'t exist');
    const d = JSON.parse(t.data);
    return json({ code: t.code, name: t.name, uses: t.uses, creator: this.getUser(t.creator), channels: d.channels.map(c => ({ kind: c.kind, name: c.name, cat: c.cat, key: c.key })), roles: d.roles.filter(r => r.key !== 'everyone').map(r => ({ name: r.name, color: r.color })) });
  },

  applyTemplate(sid, d) {
    const rmap = new Map();
    for (const r of d.roles) {
      const id = r.key === 'everyone' ? sid : newId();
      rmap.set(r.key, id);
      this.sql.exec('INSERT INTO roles (id,sid,name,color,color2,icon,pos,perms,hoist,ment) VALUES (?,?,?,?,?,?,?,?,?,?)', id, sid, r.key === 'everyone' ? '@everyone' : r.name, r.color, r.color2, r.icon, r.key === 'everyone' ? 0 : r.pos, r.perms || '', r.hoist ? 1 : 0, r.ment ? 1 : 0);
    }
    if (!rmap.has('everyone')) this.sql.exec("INSERT INTO roles (id,sid,name,pos,perms) VALUES (?,?,'@everyone',0,?)", sid, sid, DEFAULT.join(','));
    const cmap = new Map();
    d.channels.forEach(c => cmap.set(c.key, newId()));
    d.channels.forEach((c, i) => {
      const ow = c.ow ? JSON.stringify(c.ow.map(o => ({ ...o, id: rmap.get(o.id) })).filter(o => o.id)) : null;
      this.sql.exec('INSERT INTO channels (id,sid,kind,name,topic,pos,cat,slow,nsfw,ow,tags) VALUES (?,?,?,?,?,?,?,?,?,?,?)', cmap.get(c.key), sid, KINDS.includes(c.kind) ? c.kind : 'text', c.name, c.topic || '', i, c.cat ? cmap.get(c.cat) || null : null, c.slow || 0, c.nsfw ? 1 : 0, ow, c.tags ? JSON.stringify(c.tags) : null);
    });
    if (!d.channels.some(c => c.kind === 'text' || c.kind === 'news')) this.sql.exec("INSERT INTO channels (id,sid,kind,name,pos) VALUES (?,?,'text','general',0)", newId(), sid);
    if (d.rules) this.sql.exec('UPDATE servers SET rules=? WHERE id=?', d.rules, sid);
  },

  // ---------- insights ----------
  insights(me, sid) {
    this.need(me.id, sid, 'viewInsights');
    const day = 86400000, now = Date.now(), since = now - 14 * day;
    const sinceId = (since * 1024).toString(36).padStart(11, '0');
    const chans = this.all("SELECT id, name, kind FROM channels WHERE sid=? AND kind<>'category'", sid);
    const chIds = chans.map(c => c.id);
    const days = Array.from({ length: 14 }, () => 0);
    const perCh = new Map(), perUser = new Map();
    if (chIds.length) {
      for (const m of this.all(`SELECT id, ch, author FROM messages WHERE kind='msg' AND id>? AND ch IN (${chIds.map(() => '?').join(',')})`, sinceId, ...chIds)) {
        const t = timeOf(m.id);
        const d = Math.floor((t - since) / day);
        if (d >= 0 && d < 14) days[d]++;
        const top = chans.find(c => c.id === m.ch);
        const key = top && top.kind === 'thread' ? m.ch : m.ch;
        perCh.set(key, (perCh.get(key) || 0) + 1);
        perUser.set(m.author, (perUser.get(m.author) || 0) + 1);
      }
    }
    const joins = Array.from({ length: 14 }, () => 0);
    for (const m of this.all('SELECT joined FROM members WHERE sid=? AND joined>?', sid, since)) { const d = Math.floor((m.joined - since) / day); if (d >= 0 && d < 14) joins[d]++; }
    const members = this.one('SELECT COUNT(*) AS n FROM members WHERE sid=?', sid).n;
    const online = this.serverAudience(sid).filter(u => this.visibleOnline(u)).length;
    const top = [...perCh.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id, n]) => ({ id, name: (this.channel(id) || {}).name || 'deleted', n }));
    const people = [...perUser.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([uid, n]) => ({ uid, n, user: this.getUser(uid) }));
    return json({ since, days, joins, members, online, messages: days.reduce((a, b) => a + b, 0), active: perUser.size, top, people });
  },

  async routeServer(route, me, p, req, url) {
    const body = async () => { try { return await req.json(); } catch { return {}; } };
    switch (route) {
      case 'POST /servers/:/roles': return this.createRole(me, p[1], await body());
      case 'PUT /servers/:/roles': return this.orderRoles(me, p[1], await body());
      case 'PATCH /roles/:': return this.updateRole(me, p[1], await body());
      case 'DELETE /roles/:': return this.deleteRole(me, p[1]);
      case 'PATCH /servers/:/members/:': return this.updateMember(me, p[1], p[3], await body());
      case 'POST /servers/:/rules': return this.acceptRules(me, p[1]);
      case 'POST /servers/:/onboarding': return this.onboard(me, p[1], await body());
      case 'PUT /servers/:/layout': return this.layout(me, p[1], await body());
      case 'PUT /channels/:/overrides': return this.setOverride(me, p[1], await body());
      case 'POST /channels/:/sync': return this.syncChannel(me, p[1]);
      case 'POST /channels/:/posts': return this.createPost(me, p[1], await body());
      case 'GET /channels/:/posts': return this.forumPosts(me, p[1], url);
      case 'POST /channels/:/follow': return this.follow(me, p[1], await body());
      case 'DELETE /channels/:/follow/:': return this.unfollow(me, p[1], p[3]);
      case 'POST /messages/:/publish': return this.publish(me, p[1]);
      case 'GET /servers/:/invites': return this.listInvites(me, p[1]);
      case 'DELETE /invites/:': return this.deleteInvite(me, p[1]);
      case 'GET /discover': return this.discover(me, url);
      case 'POST /servers/:/join': return this.joinDiscoverable(me, p[1]);
      case 'PUT /me/:': if (p[1] === 'tag') return this.wearTag(me, await body()); break;
      case 'POST /servers/:/events': return this.createEvent(me, p[1], await body());
      case 'PATCH /events/:': return this.updateEvent(me, p[1], await body());
      case 'DELETE /events/:': return this.deleteEvent(me, p[1]);
      case 'PUT /events/:/rsvp': return this.rsvp(me, p[1], await body());
      case 'POST /servers/:/template': return this.makeTemplate(me, p[1], await body());
      case 'GET /templates/:': return this.getTemplate(me, p[1]);
      case 'GET /servers/:/insights': return this.insights(me, p[1]);
    }
    return null;
  },
};
