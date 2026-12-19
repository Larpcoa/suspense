// Messaging features layered onto Core: messages, threads, polls, pins, search,
// saved items, reminders, scheduled sends, friends, blocks, group DMs, message
// requests, read receipts, presence and per-user preferences.

import { newId, bad, forbid, missing, json, str, idAt, timeOf } from './util.js';

export const F_SILENT = 1, F_NOPING = 2, F_NOEMBED = 4, F_VOICE = 8, F_EVERYONE = 16;
const MAX_GROUP = 10;
const UA = 'Mozilla/5.0 (compatible; SuspenseBot/1.0; +https://suspense.filip.fish)';

const decodeEntities = (s) => String(s || '')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

const privateHost = (h) => /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[|::1)/i.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || h.endsWith('.local') || h.endsWith('.internal');

export async function signUrl(key, url) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key || 'dev-proxy-key'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(url));
  return [...new Uint8Array(sig)].slice(0, 16).map(x => x.toString(16).padStart(2, '0')).join('');
}
export async function proxied(key, url) {
  if (!url) return null;
  return `/p/${await signUrl(key, url)}?u=${encodeURIComponent(url)}`;
}

async function fetchPreview(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || privateHost(u.hostname)) return null;
  const ytm = url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{11})/);
  if (ytm) {
    // YouTube blocks page scrapes from datacenters; oEmbed is the supported route
    let o = null;
    try {
      const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + ytm[1]), { headers: { 'user-agent': UA } });
      if (r.ok) o = await r.json();
    } catch {}
    return { type: 'youtube', url, vid: ytm[1], large: true, site: 'YouTube' + (o && o.author_name ? ' · ' + String(o.author_name).slice(0, 80) : ''), title: o && o.title ? String(o.title).slice(0, 256) : 'YouTube video', desc: '', color: '#ff0033', raw: `https://i.ytimg.com/vi/${ytm[1]}/hqdefault.jpg` };
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 5000);
  let r;
  try {
    r = await fetch(u.href, { headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,image/*;q=0.8,*/*;q=0.5' }, redirect: 'follow', signal: ctl.signal });
  } finally { clearTimeout(timer); }
  if (!r.ok) { try { r.body && r.body.cancel(); } catch {} return null; }
  const type = (r.headers.get('content-type') || '').toLowerCase();
  if (/^image\/(png|jpe?g|gif|webp|avif)/.test(type)) {
    try { r.body && r.body.cancel(); } catch {}
    return { type: 'image', url, raw: url };
  }
  if (!type.includes('html')) { try { r.body && r.body.cancel(); } catch {} return null; }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let html = '', n = 0;
  while (n < 400000) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    html += dec.decode(value, { stream: true });
    if (/<\/head>/i.test(html)) break;
  }
  try { reader.cancel(); } catch {}
  const meta = {};
  for (const tag of html.matchAll(/<meta\b[^>]*>/gi)) {
    const t = tag[0];
    const k = (t.match(/\b(?:property|name|itemprop)\s*=\s*["']([^"']+)["']/i) || [])[1];
    const v = (t.match(/\bcontent\s*=\s*"([^"]*)"/i) || t.match(/\bcontent\s*=\s*'([^']*)'/i) || [])[1];
    if (k && v !== undefined && !(k.toLowerCase() in meta)) meta[k.toLowerCase()] = decodeEntities(v).trim();
  }
  const title = meta['og:title'] || meta['twitter:title'] || decodeEntities((html.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || '').trim();
  const abs = (x) => { try { return x ? new URL(x, r.url).href : null; } catch { return null; } };
  const image = abs(meta['og:image:secure_url'] || meta['og:image'] || meta['twitter:image'] || meta['twitter:image:src']);
  if (!title && !image) return null;
  const out = {
    type: 'link', url,
    title: title.slice(0, 256),
    desc: (meta['og:description'] || meta['twitter:description'] || meta['description'] || '').slice(0, 350),
    site: (meta['og:site_name'] || u.hostname.replace(/^www\./, '')).slice(0, 100),
    raw: image && /^https?:/.test(image) ? image : null,
    color: /^#[0-9a-f]{6}$/i.test(meta['theme-color'] || '') ? meta['theme-color'] : null,
    large: /summary_large_image|player/.test(meta['twitter:card'] || ''),
  };
  const yt = url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{11})/);
  if (yt) { out.type = 'youtube'; out.vid = yt[1]; out.large = true; }
  return out;
}

export const features = {
  // ---------- users, presence, prefs ----------
  userPublic(u) {
    if (!u) return null;
    const live = !(u.suntil && u.suntil < Date.now());
    return {
      id: u.id, name: u.name, display: u.display, avatar: u.avatar, color: u.color, bio: u.bio, guest: !!u.guest,
      status: live ? u.status : '', semoji: live ? u.semoji : null, suntil: live ? u.suntil : null,
      presence: u.presence === 'invisible' ? 'online' : (u.presence || 'online'),
    };
  },

  visibleOnline(uid) {
    if (this.isDemo && this.isDemo(uid)) return true;
    if (!this.online(uid)) return false;
    const u = this.one('SELECT presence FROM users WHERE id=?', uid);
    return !!u && u.presence !== 'invisible';
  },

  contacts(uid) {
    return this.all(`SELECT DISTINCT uid FROM members WHERE sid IN (SELECT sid FROM members WHERE uid=?)
      UNION SELECT DISTINCT uid FROM dm_members WHERE ch IN (SELECT ch FROM dm_members WHERE uid=?)
      UNION SELECT b AS uid FROM relations WHERE a=?`, uid, uid, uid).map(r => r.uid);
  },

  pref(uid, k) { const r = this.one('SELECT v FROM prefs WHERE uid=? AND k=?', uid, k); return r ? r.v : null; },

  setPref(me, b) {
    const k = String(b.k || '');
    if (!/^[a-z]{1,16}(:[0-9a-z]{1,24})?$/.test(k)) bad('Bad setting');
    if (b.v === null || b.v === undefined || b.v === '') this.sql.exec('DELETE FROM prefs WHERE uid=? AND k=?', me.id, k);
    else {
      const v = typeof b.v === 'string' ? b.v : JSON.stringify(b.v);
      if (v.length > 4000) bad('Setting is too large');
      if (this.one('SELECT COUNT(*) AS n FROM prefs WHERE uid=?', me.id).n >= 2000) bad('Too many settings');
      this.sql.exec('INSERT INTO prefs (uid,k,v) VALUES (?,?,?) ON CONFLICT(uid,k) DO UPDATE SET v=excluded.v', me.id, k, v);
    }
    const v = this.pref(me.id, k);
    this.send([me.id], { t: 'pref', k, v });
    return json({ k, v });
  },

  // ---------- channels ----------
  chanOut(c) {
    if (!c) return null;
    return { id: c.id, sid: c.sid, kind: c.kind, name: c.name, topic: c.topic, pos: c.pos, last: c.last, parent: c.parent || null, pmid: c.pmid || null, owner: c.owner || null };
  },

  canManage(uid, ch) {
    if (!ch.sid) return true;
    const s = this.server(ch.sid);
    return !!s && s.owner === uid;
  },
  canMentionEveryone(uid, ch) { return !!ch.sid && this.canManage(uid, ch); },

  // ---------- DMs ----------
  dmPayload(chId) {
    const ch = this.channel(chId);
    const rows = this.all('SELECT uid, accepted FROM dm_members WHERE ch=?', chId);
    return {
      id: ch.id, kind: 'dm', users: rows.map(r => r.uid), last: ch.last,
      req: rows.filter(r => r.accepted === 0).map(r => r.uid), ign: rows.filter(r => r.accepted < 0).map(r => r.uid),
      name: ch.name || '', icon: ch.icon || null, owner: ch.owner || null, group: !!ch.owner,
    };
  },

  usersMap(ids) {
    const out = {};
    for (const id of ids) if (id && !out[id]) { const u = this.getUser(id); if (u) out[id] = u; }
    return out;
  },

  sendDm(chId, extra = {}) {
    const d = this.dmPayload(chId);
    this.send(d.users, { t: 'dm', dm: d, users: this.usersMap(d.users), online: d.users.filter(u => this.visibleOnline(u)), ...extra });
    return d;
  },

  findUser(v) {
    const s = String(v || '').trim().replace(/^@/, '');
    if (!s) return null;
    return this.one('SELECT * FROM users WHERE name=? OR id=?', s.toLowerCase(), s);
  },

  sharesServer(a, b) { return !!this.one('SELECT 1 AS x FROM members x JOIN members y ON x.sid=y.sid WHERE x.uid=? AND y.uid=?', a, b); },

  openDm(me, b) {
    const names = Array.isArray(b.names) ? b.names.map(String).filter(Boolean) : null;
    if (names && names.length > 1) return this.createGroup(me, names);
    const other = this.findUser((names && names[0]) || b.name || b.uid);
    if (!other) missing('No one goes by that username');
    if (other.id === me.id) bad('That\'s you');
    if (this.rel(other.id, me.id) === 'block') forbid('You can\'t message this person');
    const existing = this.one(`SELECT a.ch FROM dm_members a JOIN dm_members b ON a.ch=b.ch JOIN channels c ON c.id=a.ch
      WHERE a.uid=? AND b.uid=? AND c.owner IS NULL AND (SELECT COUNT(*) FROM dm_members d WHERE d.ch=a.ch)=2`, me.id, other.id);
    if (existing) {
      this.sql.exec('UPDATE dm_members SET accepted=1 WHERE ch=? AND uid=? AND accepted<0', existing.ch, me.id);
      return json({ ...this.dmPayload(existing.ch), user: this.userPublic(other) });
    }
    const friends = this.rel(me.id, other.id) === 'friend';
    if (this.pref(other.id, 'dmfrom') === 'friends' && !friends) forbid('They only take messages from friends');
    const accepted = friends || this.sharesServer(me.id, other.id) ? 1 : 0;
    const id = newId();
    this.sql.exec("INSERT INTO channels (id,sid,kind) VALUES (?,NULL,'dm')", id);
    this.sql.exec('INSERT INTO dm_members (ch,uid,accepted) VALUES (?,?,1)', id, me.id);
    this.sql.exec('INSERT INTO dm_members (ch,uid,accepted) VALUES (?,?,?)', id, other.id, accepted);
    const d = this.sendDm(id);
    return json({ ...d, user: this.userPublic(other) });
  },

  createGroup(me, names) {
    this.throttle(me.id, 'grp', 10, 3600000);
    const users = [];
    for (const n of names) {
      const u = this.findUser(n);
      if (!u) missing(`No one goes by ${n}`);
      if (u.id === me.id || users.some(x => x.id === u.id)) continue;
      if (this.rel(u.id, me.id) === 'block') forbid(`You can't add ${u.display}`);
      if (this.rel(me.id, u.id) !== 'friend' && !this.sharesServer(me.id, u.id)) bad(`Add ${u.display} as a friend first`);
      users.push(u);
    }
    if (users.length + 1 > MAX_GROUP) bad(`Groups hold up to ${MAX_GROUP} people`);
    if (!users.length) bad('Pick at least one person');
    const id = newId();
    this.sql.exec("INSERT INTO channels (id,sid,kind,owner,name) VALUES (?,NULL,'dm',?,'')", id, me.id);
    for (const u of [me, ...users]) this.sql.exec('INSERT INTO dm_members (ch,uid,accepted) VALUES (?,?,1)', id, u.id);
    return json(this.sendDm(id));
  },

  groupOf(me, chId) {
    const ch = this.channel(chId);
    if (!ch || ch.sid || !this.canSee(ch, me.id)) missing('Conversation not found');
    if (!ch.owner) bad('That\'s a one-on-one conversation');
    return ch;
  },

  groupAdd(me, chId, b) {
    const ch = this.groupOf(me, chId);
    const u = this.findUser(b.name || b.uid);
    if (!u) missing('No one goes by that username');
    if (this.one('SELECT 1 AS x FROM dm_members WHERE ch=? AND uid=?', ch.id, u.id)) bad('Already in the group');
    if (this.rel(u.id, me.id) === 'block') forbid(`You can't add ${u.display}`);
    if (this.rel(me.id, u.id) !== 'friend' && !this.sharesServer(me.id, u.id)) bad(`Add ${u.display} as a friend first`);
    if (this.one('SELECT COUNT(*) AS n FROM dm_members WHERE ch=?', ch.id).n >= MAX_GROUP) bad(`Groups hold up to ${MAX_GROUP} people`);
    this.sql.exec('INSERT INTO dm_members (ch,uid,accepted) VALUES (?,?,1)', ch.id, u.id);
    this.sendDm(ch.id);
    this.systemMessage(ch.id, me.id, 'add', u.id);
    return json({ ok: true });
  },

  groupRemove(me, chId, uid) {
    const ch = this.groupOf(me, chId);
    if (uid !== me.id && ch.owner !== me.id) forbid('Only the group owner can remove people');
    if (!this.one('SELECT 1 AS x FROM dm_members WHERE ch=? AND uid=?', ch.id, uid)) missing('Not in the group');
    this.kickVoice(ch.id, uid);
    this.sql.exec('DELETE FROM dm_members WHERE ch=? AND uid=?', ch.id, uid);
    this.send([uid], { t: 'dm.gone', id: ch.id });
    const left = this.all('SELECT uid FROM dm_members WHERE ch=?', ch.id).map(r => r.uid);
    if (!left.length) { this.wipeChannel(ch.id); return json({ ok: true }); }
    if (ch.owner === uid) this.sql.exec('UPDATE channels SET owner=? WHERE id=?', left[0], ch.id);
    this.systemMessage(ch.id, me.id, uid === me.id ? 'leave' : 'remove', uid);
    this.sendDm(ch.id);
    return json({ ok: true });
  },

  groupUpdate(me, chId, b) {
    const ch = this.groupOf(me, chId);
    let name = ch.name, icon = ch.icon;
    if (b.name !== undefined) name = String(b.name || '').trim().slice(0, 100);
    if (b.icon !== undefined) icon = b.icon ? this.fileMeta(b.icon, me.id).id : null;
    this.sql.exec('UPDATE channels SET name=?, icon=? WHERE id=?', name, icon, ch.id);
    if (b.name !== undefined && name !== ch.name) this.systemMessage(ch.id, me.id, 'rename', name);
    return json(this.sendDm(ch.id));
  },

  dmRespond(me, chId, accept) {
    const ch = this.channel(chId);
    if (!ch || ch.sid || !this.canSee(ch, me.id)) missing('Conversation not found');
    this.sql.exec('UPDATE dm_members SET accepted=? WHERE ch=? AND uid=?', accept ? 1 : -1, ch.id, me.id);
    const d = this.dmPayload(ch.id);
    this.send([me.id], { t: 'dm', dm: d, users: this.usersMap(d.users), online: d.users.filter(u => this.visibleOnline(u)) });
    return json(d);
  },

  checkCanPost(me, ch) {
    if (ch.sid) return;
    const others = this.all('SELECT uid FROM dm_members WHERE ch=? AND uid<>?', ch.id, me.id).map(r => r.uid);
    if (!ch.owner && others.length === 1) {
      if (this.rel(others[0], me.id) === 'block') forbid('Your message couldn\'t be delivered');
      if (this.rel(me.id, others[0]) === 'block') bad('Unblock them to send a message');
    }
    this.sql.exec('UPDATE dm_members SET accepted=1 WHERE ch=? AND uid=? AND accepted<>1', ch.id, me.id);
  },

  // ---------- friends + blocks ----------
  rel(a, b) { const r = this.one('SELECT state FROM relations WHERE a=? AND b=?', a, b); return r ? r.state : null; },

  setRel(a, b, state) {
    if (state) this.sql.exec('INSERT INTO relations (a,b,state,at) VALUES (?,?,?,?) ON CONFLICT(a,b) DO UPDATE SET state=excluded.state, at=excluded.at', a, b, state, Date.now());
    else this.sql.exec('DELETE FROM relations WHERE a=? AND b=?', a, b);
    this.send([a], { t: 'rel', uid: b, state: state || null, user: this.getUser(b), online: this.visibleOnline(b) });
  },

  addFriend(me, b) {
    const other = this.findUser(b.name || b.uid);
    if (!other) missing('No one goes by that username');
    if (other.id === me.id) bad('You can\'t friend yourself');
    const mine = this.rel(me.id, other.id), theirs = this.rel(other.id, me.id);
    if (mine === 'friend') bad('You\'re already friends');
    if (mine === 'block') bad('Unblock them first');
    if (theirs === 'block') bad('That request didn\'t go through');
    if (mine === 'out') return json({ state: 'out' });
    if (mine === 'in') { this.setRel(me.id, other.id, 'friend'); this.setRel(other.id, me.id, 'friend'); }
    else {
      this.throttle(me.id, 'friend', 30, 3600000);
      this.setRel(me.id, other.id, 'out');
      this.setRel(other.id, me.id, 'in');
    }
    return json({ state: this.rel(me.id, other.id) });
  },

  removeFriend(me, uid) {
    const mine = this.rel(me.id, uid);
    if (mine && mine !== 'block') this.setRel(me.id, uid, null);
    const theirs = this.rel(uid, me.id);
    if (theirs && theirs !== 'block') this.setRel(uid, me.id, null);
    return json({ ok: true });
  },

  block(me, uid) {
    if (uid === me.id || !this.getUser(uid)) missing('User not found');
    this.setRel(me.id, uid, 'block');
    const theirs = this.rel(uid, me.id);
    if (theirs && theirs !== 'block') this.setRel(uid, me.id, null);
    return json({ ok: true });
  },

  unblock(me, uid) {
    if (this.rel(me.id, uid) === 'block') this.setRel(me.id, uid, null);
    return json({ ok: true });
  },

  // ---------- ready ----------
  ready(user, cid) {
    const uid = user.id;
    const servers = this.all('SELECT s.* FROM servers s JOIN members m ON m.sid=s.id WHERE m.uid=? ORDER BY m.joined', uid).map(s => this.serverPayload(s, uid));
    const dms = this.all('SELECT ch FROM dm_members WHERE uid=?', uid).map(r => this.dmPayload(r.ch));
    const uids = new Set([uid, ...this.contacts(uid)]);
    const users = this.usersMap(uids);
    const reads = {};
    for (const r of this.all('SELECT ch, last FROM reads WHERE uid=?', uid)) reads[r.ch] = r.last;
    const visible = new Set([...servers.flatMap(s => s.channels.map(c => c.id)), ...dms.map(d => d.id)]);
    const voice = this.voiceStates(visible).filter(v => visible.has(v.ch));
    const online = [...uids].filter(id => id === uid || this.visibleOnline(id));
    const dmUnread = {};
    for (const d of dms) {
      const c = this.one('SELECT COUNT(*) AS n FROM messages WHERE ch=? AND id>? AND author<>?', d.id, reads[d.id] || '', uid);
      if (c && c.n) dmUnread[d.id] = c.n;
    }
    // mention counts for server channels
    const mentions = {};
    const tag = `%<@${uid}>%`;
    for (const s of servers) {
      const rtags = (this.ridsOf ? this.ridsOf(s.id, uid) : []).filter(r => r !== s.id).map(r => `%<@&${r}>%`);
      const rq = rtags.map(() => ' OR body LIKE ?').join('');
      for (const c of s.channels) {
      if (c.kind === 'voice' || c.kind === 'stage' || c.kind === 'category' || !c.last || (reads[c.id] && reads[c.id] >= c.last)) continue;
      const rq2 = rtags.map(() => " OR (body || ' ' || IFNULL(ment,'')) LIKE ?").join('');
      const n = this.one(`SELECT COUNT(*) AS n FROM messages WHERE ch=? AND id>? AND author<>? AND ((body || ' ' || IFNULL(ment,'')) LIKE ?${rq2} OR (flags & ${F_EVERYONE})<>0)`, c.id, reads[c.id] || '', uid, tag, ...rtags).n;
      if (n) mentions[c.id] = n;
      }
    }
    const rel = {};
    for (const r of this.all('SELECT b, state FROM relations WHERE a=?', uid)) rel[r.b] = r.state;
    const prefs = {};
    for (const r of this.all('SELECT k, v FROM prefs WHERE uid=?', uid)) prefs[r.k] = r.v;
    const receipts = {};
    if (prefs.receipts !== 'off') {
      for (const d of dms) {
        for (const r of this.all('SELECT r.uid, r.last FROM reads r WHERE r.ch=? AND r.uid<>?', d.id, uid)) {
          if (this.pref(r.uid, 'receipts') === 'off') continue;
          (receipts[d.id] ||= {})[r.uid] = r.last;
        }
      }
    }
    const saved = this.all('SELECT mid FROM saved WHERE uid=?', uid).map(r => r.mid);
    const due = this.one('SELECT COUNT(*) AS n FROM saved WHERE uid=? AND fired=1', uid).n;
    return { t: 'ready', cid, me: { ...this.userPublic(user), presence: user.presence || 'online' }, users, servers, dms, reads, voice, online, dmUnread, mentions, rel, prefs, receipts, saved, due };
  },

  // ---------- messages ----------
  msgOut(m) {
    const map = new Map();
    for (const r of this.all('SELECT emoji, uid, super FROM reactions WHERE mid=? ORDER BY rowid', m.id)) {
      let o = map.get(r.emoji);
      if (!o) map.set(r.emoji, o = { e: r.emoji, users: [], supers: [] });
      o.users.push(r.uid);
      if (r.super) o.supers.push(r.uid);
    }
    let reply = null;
    if (m.reply) {
      const r = this.one('SELECT id, author, body, att, kind, flags, poll FROM messages WHERE id=?', m.reply);
      reply = r ? { id: r.id, author: r.author, body: r.body.slice(0, 200), att: !!(r.att && r.att !== '[]'), flags: r.flags || 0, poll: r.poll ? { q: JSON.parse(r.poll).q } : null } : { id: m.reply, gone: true };
    }
    const out = {
      id: m.id, ch: m.ch, author: m.author, body: m.body, kind: m.kind, edited: m.edited, flags: m.flags || 0,
      att: m.att ? JSON.parse(m.att) : [], reply, reactions: [...map.values()],
    };
    if (m.embeds) out.embeds = JSON.parse(m.embeds);
    if (m.fwd) out.fwd = JSON.parse(m.fwd);
    if (m.pinned) out.pinned = m.pinned;
    if (m.poll) out.poll = this.pollOut(m);
    if (m.thread) out.thread = this.threadInfo(m.thread);
    return out;
  },

  pollOut(m) {
    const p = JSON.parse(m.poll);
    const votes = {};
    for (const v of this.all('SELECT aid, uid FROM votes WHERE mid=?', m.id)) (votes[v.aid] ||= []).push(v.uid);
    return { ...p, votes };
  },

  threadInfo(id) {
    const t = this.channel(id);
    if (!t) return null;
    const n = this.one("SELECT COUNT(*) AS n FROM messages WHERE ch=? AND kind='msg'", id).n;
    return { id: t.id, name: t.name, count: n, last: t.last };
  },

  usersFor(messages) {
    const ids = new Set();
    for (const m of messages) {
      ids.add(m.author);
      if (m.reply && m.reply.author) ids.add(m.reply.author);
      if (m.fwd) ids.add(m.fwd.author);
      if ((m.kind === 'add' || m.kind === 'remove') && m.body) ids.add(m.body);
      for (const x of (m.body || '').matchAll(/<@([0-9a-z]{11})>/g)) ids.add(x[1]);
    }
    return this.usersMap(ids);
  },

  history(me, chId, url) {
    const ch = this.channel(chId);
    if (!this.canSee(ch, me.id)) missing('Channel not found');
    if (ch.kind === 'voice' || ch.kind === 'stage') return json({ messages: [], users: {} });
    const sp = url.searchParams;
    const limit = Math.min(100, parseInt(sp.get('limit')) || 50);
    let rows, more = false, newer = false;
    if (sp.get('around')) {
      const at = sp.get('around');
      const half = Math.floor(limit / 2);
      const older = this.all('SELECT * FROM messages WHERE ch=? AND id<? ORDER BY id DESC LIMIT ?', chId, at, half).reverse();
      const after = this.all('SELECT * FROM messages WHERE ch=? AND id>=? ORDER BY id ASC LIMIT ?', chId, at, half + 1);
      newer = after.length > half;
      rows = [...older, ...after.slice(0, half)];
      more = older.length === half;
    } else if (sp.get('after')) {
      const after = this.all('SELECT * FROM messages WHERE ch=? AND id>? ORDER BY id ASC LIMIT ?', chId, sp.get('after'), limit + 1);
      newer = after.length > limit;
      rows = after.slice(0, limit);
    } else {
      const before = sp.get('before') || 'zzzzzzzzzzzz';
      rows = this.all('SELECT * FROM messages WHERE ch=? AND id<? ORDER BY id DESC LIMIT ?', chId, before, limit).reverse();
      more = rows.length === limit;
    }
    const messages = rows.map(m => this.msgOut(m));
    return json({ messages, users: this.usersFor(messages), more, newer });
  },

  systemMessage(chId, uid, kind, body = '') {
    const id = newId();
    this.sql.exec('INSERT INTO messages (id,ch,author,body,kind) VALUES (?,?,?,?,?)', id, chId, uid, String(body || ''), kind);
    this.sql.exec('UPDATE channels SET last=? WHERE id=?', id, chId);
    const ch = this.channel(chId);
    const msg = this.msgOut(this.one('SELECT * FROM messages WHERE id=?', id));
    this.send(this.audience(ch), { t: 'msg', msg, users: this.usersFor([msg]) });
    return id;
  },

  postMessage(me, chId, b, opts = {}) {
    const ch = this.channel(chId);
    if (!ch || (!opts.system && !this.canSee(ch, me.id)) || ch.kind === 'voice' || ch.kind === 'stage') missing('Channel not found');
    if (!opts.internal) this.throttle(me.id, 'msg', 8, 5000);
    if (!opts.system) this.checkCanPost(me, ch);
    let body = typeof b.body === 'string' ? b.body.replace(/\s+$/, '').replace(/^\n+/, '') : '';
    let flags = 0;
    if (/^@silent(\s|$)/.test(body)) { flags |= F_SILENT; body = body.replace(/^@silent\s*/, ''); }
    if (body.length > 4000) bad('Messages are capped at 4000 characters');
    const att = [];
    for (const f of (Array.isArray(b.files) ? b.files.slice(0, 10) : [])) {
      const fid = typeof f === 'string' ? f : f && f.id;
      const meta = this.fileMeta(String(fid || ''), me.id);
      if (f && typeof f === 'object') {
        if (f.spoiler) meta.spoiler = true;
        if (f.alt) meta.alt = String(f.alt).slice(0, 1000);
        if (f.once && this.markOnce) { meta.once = true; this.markOnce(meta.id); }
      }
      att.push({ type: 'file', ...meta });
    }
    if (b.gif && typeof b.gif === 'object') {
      const g = b.gif;
      const ok = (u) => typeof u === 'string' && /^https:\/\/[a-z0-9.-]+\.(klipy\.com|giphy\.com|klipy\.co)\//i.test(u);
      if (!ok(g.url) || (g.mp4 && !ok(g.mp4))) bad('That GIF link isn\'t from a supported source');
      att.push({ type: 'gif', url: g.url, mp4: g.mp4 || null, w: +g.w || 0, h: +g.h || 0, title: String(g.title || '').slice(0, 100), src: String(g.src || ''), spoiler: !!g.spoiler });
    }
    let poll = null;
    if (b.poll && typeof b.poll === 'object') {
      const q = str(b.poll.q, 300, 'Question');
      const a = (Array.isArray(b.poll.a) ? b.poll.a : []).map(x => ({ text: String((x && x.text) || x || '').trim().slice(0, 55), emoji: x && x.emoji ? String(x.emoji).slice(0, 64) : null })).filter(x => x.text);
      if (a.length < 2) bad('A poll needs at least 2 answers');
      if (a.length > 10) bad('Polls take up to 10 answers');
      const hours = [1, 4, 8, 24, 72, 168, 336].includes(+b.poll.hours) ? +b.poll.hours : 24;
      poll = { q, a, end: Date.now() + hours * 3600000, multi: !!b.poll.multi };
    }
    const sealed = this.sealFor && !opts.system && (!opts.internal || b.e2e) ? this.sealFor(me, ch, b) : { e2e: null, ment: null, expires: ch.ttl ? Date.now() + ch.ttl * 1000 : null };
    if (sealed.e2e) { body = ''; }
    const ext = this.extFor && !opts.system ? this.extFor(me, ch, b) : { fx: null, loc: null };
    if (!body && !att.length && !poll && !opts.fwd && !sealed.e2e && !ext.loc) bad('Message is empty');
    if (b.silent) flags |= F_SILENT;
    if (b.noping) flags |= F_NOPING;
    if (b.noembed) flags |= F_NOEMBED;
    if (b.tts && body.trim()) flags |= 64;
    if (opts.extraFlags) flags |= opts.extraFlags;
    if (b.voice && att.length === 1 && att[0].mime && (att[0].mime.startsWith('audio/') || sealed.e2e)) flags |= F_VOICE;
    if ((/@(everyone|here)\b/.test(body) || (sealed.e2e && b.everyone)) && this.canMentionEveryone(me.id, ch)) flags |= F_EVERYONE;
    let reply = null;
    if (b.reply) {
      const r = this.one('SELECT id FROM messages WHERE id=? AND ch=?', String(b.reply), chId);
      if (r) reply = r.id;
    }
    const id = newId();
    this.sql.exec('INSERT INTO messages (id,ch,author,body,reply,att,flags,poll,fwd,e2e,ment,expires,fx,loc) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, chId, me.id, body, reply, att.length ? JSON.stringify(att) : null, flags, poll ? JSON.stringify(poll) : null, opts.fwd ? JSON.stringify(opts.fwd) : null, sealed.e2e, sealed.ment, sealed.expires, ext.fx, ext.loc);
    if (sealed.expires && this.armAlarm) this.armAlarm();
    this.sql.exec('UPDATE channels SET last=? WHERE id=?', id, chId);
    this.sql.exec('INSERT INTO reads (uid,ch,last) VALUES (?,?,?) ON CONFLICT(uid,ch) DO UPDATE SET last=excluded.last', me.id, chId, id);
    const out = this.msgOut(this.one('SELECT * FROM messages WHERE id=?', id));
    const aud = this.audience(ch);
    this.send(aud, { t: 'msg', msg: out, nonce: b.nonce || null, users: opts.fwd ? this.usersFor([out]) : undefined });
    if (ch.kind === 'thread' && ch.pmid) {
      const info = this.threadInfo(ch.id);
      this.send(aud, { t: 'thread', ch: ch.parent, mid: ch.pmid, thread: info });
    }
    if (!(flags & F_NOEMBED) && /https?:\/\//.test(body)) this.unfurl(id).catch(e => console.error('unfurl', e && e.message));
    if (!opts.internal && this.demoReply) this.demoReply(me, ch, out);
    return json(out);
  },

  editMessage(me, id, b) {
    const m = this.one('SELECT * FROM messages WHERE id=?', id);
    if (!m || m.author !== me.id || m.kind !== 'msg') missing('Message not found');
    const body = typeof b.body === 'string' ? b.body.trim() : m.body;
    if (!body && !m.att && !m.poll && !m.fwd) bad('Message is empty');
    if (body.length > 4000) bad('Messages are capped at 4000 characters');
    let flags = m.flags || 0;
    if (b.noembed === true) flags |= F_NOEMBED;
    const changed = body !== m.body;
    this.sql.exec('UPDATE messages SET body=?, edited=?, flags=?, embeds=? WHERE id=?', body, changed ? Date.now() : m.edited, flags, (flags & F_NOEMBED) ? null : (changed ? null : m.embeds), id);
    const out = this.msgOut(this.one('SELECT * FROM messages WHERE id=?', id));
    this.send(this.audience(this.channel(m.ch)), { t: 'msg.edit', msg: out });
    if (changed && !(flags & F_NOEMBED) && /https?:\/\//.test(body)) this.unfurl(id).catch(() => {});
    return json(out);
  },

  deleteMessage(me, id) {
    const m = this.one('SELECT * FROM messages WHERE id=?', id);
    if (!m) missing('Message not found');
    const ch = this.channel(m.ch);
    if (m.author !== me.id && !(ch.sid && this.canManage(me.id, ch))) forbid();
    this.sql.exec('DELETE FROM reactions WHERE mid=?', id);
    this.sql.exec('DELETE FROM votes WHERE mid=?', id);
    this.sql.exec('DELETE FROM saved WHERE mid=?', id);
    this.sql.exec('DELETE FROM messages WHERE id=?', id);
    if (ch.last === id) {
      const prev = this.one('SELECT id FROM messages WHERE ch=? ORDER BY id DESC LIMIT 1', ch.id);
      this.sql.exec('UPDATE channels SET last=? WHERE id=?', prev ? prev.id : null, ch.id);
    }
    this.send(this.audience(ch), { t: 'msg.gone', id, ch: ch.id });
    if (ch.kind === 'thread' && ch.pmid) this.send(this.audience(ch), { t: 'thread', ch: ch.parent, mid: ch.pmid, thread: this.threadInfo(ch.id) });
    return json({ ok: true });
  },

  // ---------- link previews ----------
  async unfurl(id) {
    const m = this.one('SELECT body FROM messages WHERE id=?', id);
    if (!m) return;
    const text = m.body.replace(/```[\s\S]*?```|`[^`\n]*`/g, '').replace(/\|\|[\s\S]*?\|\|/g, '');
    const urls = [];
    for (const x of text.matchAll(/(<)?(https?:\/\/[^\s<>]*[^\s<>.,!?;:'")\]])(>)?/g)) {
      if (x[1] && x[3]) continue;
      if (!urls.includes(x[2])) urls.push(x[2]);
      if (urls.length >= 3) break;
    }
    if (!urls.length) return;
    const embeds = [];
    for (const u of urls) {
      const e = await this.preview(u);
      if (e) embeds.push(e);
    }
    const cur = this.one('SELECT * FROM messages WHERE id=?', id);
    if (!cur || !embeds.length || (cur.flags & F_NOEMBED)) return;
    this.sql.exec('UPDATE messages SET embeds=? WHERE id=?', JSON.stringify(embeds), id);
    const out = this.msgOut({ ...cur, embeds: JSON.stringify(embeds) });
    this.send(this.audience(this.channel(cur.ch)), { t: 'msg.edit', msg: out });
  },

  async preview(url) {
    const c = this.one('SELECT data, at FROM previews WHERE url=?', url);
    if (c && Date.now() - c.at < (c.data ? 6 * 3600000 : 5 * 60000)) return c.data ? JSON.parse(c.data) : null;
    let data = null;
    try { data = await fetchPreview(url); } catch {}
    if (data && data.raw) { data.image = await proxied(this.env.PROXY_KEY, data.raw); }
    if (data) delete data.raw;
    this.sql.exec('INSERT INTO previews (url,data,at) VALUES (?,?,?) ON CONFLICT(url) DO UPDATE SET data=excluded.data, at=excluded.at', url, data ? JSON.stringify(data) : null, Date.now());
    return data;
  },

  removeEmbeds(me, id) {
    const m = this.one('SELECT * FROM messages WHERE id=?', id);
    if (!m) missing('Message not found');
    const ch = this.channel(m.ch);
    if (m.author !== me.id && !this.canManage(me.id, ch)) forbid();
    this.sql.exec('UPDATE messages SET embeds=NULL, flags=flags|? WHERE id=?', F_NOEMBED, id);
    const out = this.msgOut(this.one('SELECT * FROM messages WHERE id=?', id));
    this.send(this.audience(ch), { t: 'msg.edit', msg: out });
    return json(out);
  },

  // ---------- reactions + polls ----------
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
    const sup = b.super ? 1 : 0;
    const has = this.one('SELECT super FROM reactions WHERE mid=? AND emoji=? AND uid=?', id, e, me.id);
    let on;
    if (has && (b.on === undefined || b.on === false) && (has.super === sup || b.on === false)) {
      this.sql.exec('DELETE FROM reactions WHERE mid=? AND emoji=? AND uid=?', id, e, me.id);
      on = false;
    } else if (has) {
      this.sql.exec('UPDATE reactions SET super=? WHERE mid=? AND emoji=? AND uid=?', sup, id, e, me.id);
      on = true;
    } else {
      if (b.on === false) return json({ ok: true });
      const n = this.one('SELECT COUNT(DISTINCT emoji) AS n FROM reactions WHERE mid=?', id).n;
      if (n >= 20) bad('That message has too many reactions');
      this.sql.exec('INSERT INTO reactions (mid,emoji,uid,super) VALUES (?,?,?,?)', id, e, me.id, sup);
      on = true;
    }
    const rows = this.all('SELECT uid, super FROM reactions WHERE mid=? AND emoji=? ORDER BY rowid', id, e);
    this.send(this.audience(ch), { t: 'react', mid: id, ch: ch.id, e, uid: me.id, on, super: !!sup, users: rows.map(r => r.uid), supers: rows.filter(r => r.super).map(r => r.uid) });
    return json({ ok: true });
  },

  clearReactions(me, id, emoji) {
    const m = this.one('SELECT * FROM messages WHERE id=?', id);
    if (!m) missing('Message not found');
    const ch = this.channel(m.ch);
    if (!this.canManage(me.id, ch) || !ch.sid) forbid();
    if (emoji) this.sql.exec('DELETE FROM reactions WHERE mid=? AND emoji=?', id, emoji);
    else this.sql.exec('DELETE FROM reactions WHERE mid=?', id);
    this.send(this.audience(ch), { t: 'msg.edit', msg: this.msgOut(m) });
    return json({ ok: true });
  },

  vote(me, id, b) {
    const m = this.one('SELECT * FROM messages WHERE id=?', id);
    if (!m || !m.poll) missing('Poll not found');
    const ch = this.channel(m.ch);
    if (!this.canSee(ch, me.id)) missing('Poll not found');
    const p = JSON.parse(m.poll);
    if (Date.now() > p.end) bad('This poll has ended');
    let aids = [...new Set((Array.isArray(b.a) ? b.a : []).map(Number))].filter(i => Number.isInteger(i) && i >= 0 && i < p.a.length);
    if (!p.multi) aids = aids.slice(0, 1);
    this.sql.exec('DELETE FROM votes WHERE mid=? AND uid=?', id, me.id);
    for (const a of aids) this.sql.exec('INSERT INTO votes (mid,aid,uid) VALUES (?,?,?)', id, a, me.id);
    this.send(this.audience(ch), { t: 'poll', mid: id, ch: ch.id, poll: this.pollOut(m) });
    return json({ ok: true });
  },

  endPoll(me, id) {
    const m = this.one('SELECT * FROM messages WHERE id=?', id);
    if (!m || !m.poll) missing('Poll not found');
    if (m.author !== me.id) forbid('Only whoever made the poll can end it');
    const p = JSON.parse(m.poll);
    p.end = Math.min(p.end, Date.now());
    this.sql.exec('UPDATE messages SET poll=? WHERE id=?', JSON.stringify(p), id);
    const ch = this.channel(m.ch);
    this.send(this.audience(ch), { t: 'poll', mid: id, ch: ch.id, poll: this.pollOut({ ...m, poll: JSON.stringify(p) }) });
    return json({ ok: true });
  },

  // ---------- threads ----------
  createThread(me, id, b) {
    const m = this.one('SELECT * FROM messages WHERE id=?', id);
    if (!m) missing('Message not found');
    const ch = this.channel(m.ch);
    if (!this.canSee(ch, me.id)) missing('Message not found');
    if (!ch.sid || ch.kind !== 'text') bad('Threads live in server text channels');
    if (m.thread && this.channel(m.thread)) return json(this.chanOut(this.channel(m.thread)));
    this.throttle(me.id, 'thread', 10, 60000);
    const fallback = (m.body || '').replace(/<[^>]+>/g, '').replace(/[*_~`|>#]/g, '').trim().slice(0, 40) || 'Thread';
    const name = b.name ? str(b.name, 100, 'Thread name') : fallback;
    const tid = newId();
    this.sql.exec("INSERT INTO channels (id,sid,kind,name,parent,pmid,owner,pos) VALUES (?,?,'thread',?,?,?,?,0)", tid, ch.sid, name, ch.id, m.id, me.id);
    this.sql.exec('UPDATE messages SET thread=? WHERE id=?', tid, m.id);
    const t = this.chanOut(this.channel(tid));
    const aud = this.audience(ch);
    this.send(aud, { t: 'channel', channel: t });
    this.send(aud, { t: 'thread', ch: ch.id, mid: m.id, thread: this.threadInfo(tid) });
    this.systemMessage(ch.id, me.id, 'thread', tid);
    return json(t);
  },

  // ---------- forward ----------
  forward(me, id, b) {
    const m = this.one('SELECT * FROM messages WHERE id=?', id);
    if (!m || m.kind !== 'msg') missing('Message not found');
    const src = this.channel(m.ch);
    if (!this.canSee(src, me.id)) missing('Message not found');
    const fwd = { ch: m.ch, sid: src.sid || null, id: m.id, author: m.author, body: m.body, att: m.att ? JSON.parse(m.att) : [], at: timeOf(m.id), flags: (m.flags || 0) & 8 };
    if (m.poll) { const p = JSON.parse(m.poll); fwd.poll = { q: p.q, a: p.a }; }
    const to = (Array.isArray(b.to) ? b.to : [b.to]).map(String).filter(Boolean).slice(0, 5);
    if (!to.length) bad('Pick where to send it');
    this.throttle(me.id, 'msg', 8, 5000);
    for (const t of to) this.postMessage(me, t, { body: typeof b.body === 'string' ? b.body : '' }, { internal: true, fwd });
    return json({ ok: true });
  },

  // ---------- pins ----------
  pin(me, id, on) {
    const m = this.one('SELECT * FROM messages WHERE id=?', id);
    if (!m || m.kind !== 'msg') missing('Message not found');
    const ch = this.channel(m.ch);
    if (!this.canSee(ch, me.id)) missing('Message not found');
    if (!this.canManage(me.id, ch)) forbid('Only moderators can pin here');
    if (on && !m.pinned && this.one('SELECT COUNT(*) AS n FROM messages WHERE ch=? AND pinned IS NOT NULL', ch.id).n >= 250) bad('This channel is at the 250 pin limit');
    if (!!m.pinned === on) return json({ ok: true });
    this.sql.exec('UPDATE messages SET pinned=? WHERE id=?', on ? Date.now() : null, id);
    this.send(this.audience(ch), { t: 'msg.edit', msg: this.msgOut(this.one('SELECT * FROM messages WHERE id=?', id)) });
    if (on) this.systemMessage(ch.id, me.id, 'pin', id);
    return json({ ok: true });
  },

  pins(me, chId) {
    const ch = this.channel(chId);
    if (!this.canSee(ch, me.id)) missing('Channel not found');
    const messages = this.all('SELECT * FROM messages WHERE ch=? AND pinned IS NOT NULL ORDER BY pinned DESC', chId).map(m => this.msgOut(m));
    return json({ messages, users: this.usersFor(messages) });
  },

  // ---------- search + mentions ----------
  myChannels(uid, sid) {
    if (sid) {
      if (!this.isMember(sid, uid)) missing('Server not found');
      return this.all("SELECT id FROM channels WHERE sid=? AND kind NOT IN ('voice','stage')", sid).map(r => r.id);
    }
    return this.all('SELECT ch AS id FROM dm_members WHERE uid=? AND accepted>=0', uid).map(r => r.id);
  },

  search(me, url) {
    const sp = url.searchParams;
    let chans = this.myChannels(me.id, sp.get('sid'));
    if (sp.get('ch')) chans = chans.filter(c => c === sp.get('ch'));
    if (!chans.length) return json({ messages: [], users: {}, total: 0 });
    const where = [`ch IN (${chans.map(() => '?').join(',')})`, "kind='msg'"];
    const args = [...chans];
    const words = (sp.get('q') || '').trim().split(/\s+/).filter(Boolean).slice(0, 8);
    for (const w of words) { where.push("body LIKE ? ESCAPE '\\'"); args.push('%' + w.replace(/[\\%_]/g, c => '\\' + c) + '%'); }
    const userArg = (k) => { const u = this.findUser(sp.get(k)); if (!u) bad(`No one goes by ${sp.get(k)}`); return u.id; };
    if (sp.get('from')) { where.push('author=?'); args.push(userArg('from')); }
    if (sp.get('mentions')) { where.push('body LIKE ?'); args.push(`%<@${userArg('mentions')}>%`); }
    const has = {
      link: "body LIKE '%http%'", file: "att LIKE '%\"type\":\"file\"%'", image: "att LIKE '%\"mime\":\"image/%'",
      video: "att LIKE '%\"mime\":\"video/%'", sound: "att LIKE '%\"mime\":\"audio/%'", gif: "att LIKE '%\"type\":\"gif\"%'",
      embed: 'embeds IS NOT NULL', poll: 'poll IS NOT NULL', forward: 'fwd IS NOT NULL',
    };
    for (const h of (sp.get('has') || '').split(',').filter(Boolean)) { if (!has[h]) bad(`Unknown filter has:${h}`); where.push(has[h]); }
    if (sp.get('before')) { where.push('id<?'); args.push(idAt(+sp.get('before'))); }
    if (sp.get('after')) { where.push('id>=?'); args.push(idAt(+sp.get('after'))); }
    if (sp.get('pinned') === '1') where.push('pinned IS NOT NULL');
    const offset = Math.max(0, Math.min(5000, parseInt(sp.get('offset')) || 0));
    const total = this.one(`SELECT COUNT(*) AS n FROM messages WHERE ${where.join(' AND ')}`, ...args).n;
    const rows = this.all(`SELECT * FROM messages WHERE ${where.join(' AND ')} ORDER BY id ${sp.get('sort') === 'old' ? 'ASC' : 'DESC'} LIMIT 25 OFFSET ?`, ...args, offset);
    const messages = rows.map(m => this.msgOut(m));
    return json({ messages, users: this.usersFor(messages), total });
  },

  mentionsInbox(me, url) {
    const chans = [...this.all("SELECT c.id FROM channels c JOIN members m ON m.sid=c.sid WHERE m.uid=? AND c.kind NOT IN ('voice','stage')", me.id).map(r => r.id), ...this.myChannels(me.id)];
    if (!chans.length) return json({ messages: [], users: {} });
    const before = url.searchParams.get('before') || 'zzzzzzzzzzzz';
    const rtags = this.one("SELECT name FROM sqlite_master WHERE name='mroles'") ? this.all('SELECT rid FROM mroles WHERE uid=?', me.id).map(r => `%<@&${r.rid}>%`) : [];
    const rows = this.all(`SELECT * FROM messages WHERE ch IN (${chans.map(() => '?').join(',')}) AND id<? AND author<>? AND kind='msg'
      AND ((body || ' ' || IFNULL(ment,'')) LIKE ?${rtags.map(() => " OR (body || ' ' || IFNULL(ment,'')) LIKE ?").join('')} OR (flags & ${F_EVERYONE})<>0 OR ((flags & ${F_NOPING})=0 AND reply IN (SELECT id FROM messages WHERE author=?)))
      ORDER BY id DESC LIMIT 30`, ...chans, before, me.id, `%<@${me.id}>%`, ...rtags, me.id);
    const messages = rows.map(m => this.msgOut(m));
    return json({ messages, users: this.usersFor(messages), more: rows.length === 30 });
  },

  // ---------- reads ----------
  markRead(me, chId, b) {
    const ch = this.channel(chId);
    if (!this.canSee(ch, me.id)) missing('Channel not found');
    const last = String(b.id || ch.last || '');
    if (!last) return json({ ok: true });
    this.sql.exec('INSERT INTO reads (uid,ch,last) VALUES (?,?,?) ON CONFLICT(uid,ch) DO UPDATE SET last=MAX(last, excluded.last)', me.id, chId, last);
    const now = this.one('SELECT last FROM reads WHERE uid=? AND ch=?', me.id, chId).last;
    this.send([me.id], { t: 'read', ch: chId, id: now });
    if (!ch.sid && this.pref(me.id, 'receipts') !== 'off') {
      const others = this.audience(ch).filter(u => u !== me.id && this.pref(u, 'receipts') !== 'off');
      this.send(others, { t: 'receipt', ch: chId, uid: me.id, id: now });
    }
    return json({ ok: true });
  },

  markUnread(me, id) {
    const m = this.one('SELECT * FROM messages WHERE id=?', id);
    if (!m) missing('Message not found');
    const ch = this.channel(m.ch);
    if (!this.canSee(ch, me.id)) missing('Message not found');
    const prev = this.one('SELECT id FROM messages WHERE ch=? AND id<? ORDER BY id DESC LIMIT 1', ch.id, id);
    const last = prev ? prev.id : '0';
    this.sql.exec('INSERT INTO reads (uid,ch,last) VALUES (?,?,?) ON CONFLICT(uid,ch) DO UPDATE SET last=excluded.last', me.id, ch.id, last);
    const n = this.one('SELECT COUNT(*) AS n FROM messages WHERE ch=? AND id>? AND author<>?', ch.id, last, me.id).n;
    this.send([me.id], { t: 'read', ch: ch.id, id: last, unread: n });
    return json({ ok: true });
  },

  // ---------- saved + reminders ----------
  save(me, id, b) {
    const m = this.one('SELECT * FROM messages WHERE id=?', id);
    if (!m) missing('Message not found');
    if (!this.canSee(this.channel(m.ch), me.id)) missing('Message not found');
    let remind = null;
    if (b.remind) {
      remind = +b.remind;
      if (!(remind > Date.now() + 10000 && remind < Date.now() + 366 * 864e5)) bad('Pick a time in the next year');
    }
    if (this.one('SELECT COUNT(*) AS n FROM saved WHERE uid=?', me.id).n >= 1000) bad('You have 1000 saved messages already');
    this.sql.exec('INSERT INTO saved (uid,mid,at,remind,fired) VALUES (?,?,?,?,0) ON CONFLICT(uid,mid) DO UPDATE SET remind=excluded.remind, fired=0', me.id, id, Date.now(), remind);
    this.armAlarm();
    this.send([me.id], { t: 'saved', mid: id, on: true, remind });
    return json({ ok: true });
  },

  unsave(me, id) {
    this.sql.exec('DELETE FROM saved WHERE uid=? AND mid=?', me.id, id);
    this.send([me.id], { t: 'saved', mid: id, on: false });
    return json({ ok: true });
  },

  savedList(me) {
    const rows = this.all('SELECT s.at AS saved_at, s.remind, s.fired, m.* FROM saved s JOIN messages m ON m.id=s.mid WHERE s.uid=? ORDER BY COALESCE(s.remind, s.at) DESC', me.id);
    const items = rows.filter(r => this.canSee(this.channel(r.ch), me.id)).map(r => ({ at: r.saved_at, remind: r.remind, fired: r.fired, msg: this.msgOut(r) }));
    this.sql.exec('UPDATE saved SET fired=2 WHERE uid=? AND fired=1', me.id);
    this.send([me.id], { t: 'due', n: 0 });
    return json({ items, users: this.usersFor(items.map(i => i.msg)) });
  },

  // ---------- scheduled messages ----------
  schedule(me, chId, b) {
    const ch = this.channel(chId);
    if (!this.canSee(ch, me.id) || ch.kind === 'voice' || ch.kind === 'stage') missing('Channel not found');
    const at = +b.at;
    if (!(at > Date.now() + 20000 && at < Date.now() + 30 * 864e5)) bad('Pick a time between a minute and 30 days from now');
    const body = str(b.body, 4000, 'Message');
    if (this.one('SELECT COUNT(*) AS n FROM scheduled WHERE uid=?', me.id).n >= 100) bad('You have 100 scheduled messages already');
    const id = newId();
    const opts = JSON.stringify({ silent: !!b.silent, reply: b.reply || null });
    this.sql.exec('INSERT INTO scheduled (id,uid,ch,body,at,opts) VALUES (?,?,?,?,?,?)', id, me.id, chId, body, at, opts);
    this.armAlarm();
    const row = { id, ch: chId, body, at };
    this.send([me.id], { t: 'scheduled', item: row });
    return json(row);
  },

  scheduledList(me) {
    return json({ items: this.all('SELECT id, ch, body, at FROM scheduled WHERE uid=? ORDER BY at', me.id) });
  },

  unschedule(me, id) {
    this.sql.exec('DELETE FROM scheduled WHERE id=? AND uid=?', id, me.id);
    this.send([me.id], { t: 'scheduled.gone', id });
    return json({ ok: true });
  },

  armAlarm() {
    const a = this.one('SELECT MIN(at) AS t FROM scheduled');
    const b = this.one('SELECT MIN(remind) AS t FROM saved WHERE remind IS NOT NULL AND fired=0');
    const e = this.one('SELECT MIN(start) AS t FROM events WHERE notified=0');
    const ts = [a && a.t, b && b.t, e && e.t].filter(x => x != null);
    if (!ts.length) return;
    this.ctx.storage.setAlarm(Math.max(Math.min(...ts), Date.now() + 500));
  },

  async alarm() {
    const now = Date.now();
    if (this.fireEvents) this.fireEvents();
    for (const s of this.all('SELECT * FROM scheduled WHERE at<=?', now)) {
      this.sql.exec('DELETE FROM scheduled WHERE id=?', s.id);
      this.send([s.uid], { t: 'scheduled.gone', id: s.id });
      const u = this.one('SELECT * FROM users WHERE id=?', s.uid);
      if (!u) continue;
      try { this.postMessage(u, s.ch, { body: s.body, ...(s.opts ? JSON.parse(s.opts) : {}) }, { internal: true }); }
      catch (e) { this.send([s.uid], { t: 'notice', text: 'A scheduled message couldn\'t be sent' }); }
    }
    for (const r of this.all('SELECT * FROM saved WHERE remind IS NOT NULL AND remind<=? AND fired=0', now)) {
      this.sql.exec('UPDATE saved SET fired=1 WHERE uid=? AND mid=?', r.uid, r.mid);
      const m = this.one('SELECT * FROM messages WHERE id=?', r.mid);
      if (!m) continue;
      const msg = this.msgOut(m);
      this.send([r.uid], { t: 'remind', msg, users: this.usersFor([msg]), due: this.one('SELECT COUNT(*) AS n FROM saved WHERE uid=? AND fired=1', r.uid).n });
    }
    this.armAlarm();
  },

  // ---------- routing ----------
  async routeFeature(route, me, p, req, url) {
    const body = () => this.body(req);
    switch (route) {
      case 'PUT /prefs': return this.setPref(me, await body());
      case 'GET /channels/:/pins': return this.pins(me, p[1]);
      case 'POST /channels/:/scheduled': return this.schedule(me, p[1], await body());
      case 'GET /scheduled': return this.scheduledList(me);
      case 'DELETE /scheduled/:': return this.unschedule(me, p[1]);
      case 'PUT /messages/:/pin': return this.pin(me, p[1], true);
      case 'DELETE /messages/:/pin': return this.pin(me, p[1], false);
      case 'POST /messages/:/thread': return this.createThread(me, p[1], await body());
      case 'POST /messages/:/forward': return this.forward(me, p[1], await body());
      case 'PUT /messages/:/votes': return this.vote(me, p[1], await body());
      case 'POST /messages/:/endpoll': return this.endPoll(me, p[1]);
      case 'POST /messages/:/unread': return this.markUnread(me, p[1]);
      case 'PUT /messages/:/save': return this.save(me, p[1], await body());
      case 'DELETE /messages/:/save': return this.unsave(me, p[1]);
      case 'DELETE /messages/:/embeds': return this.removeEmbeds(me, p[1]);
      case 'DELETE /messages/:/reactions': return this.clearReactions(me, p[1], url.searchParams.get('e'));
      case 'GET /saved': return this.savedList(me);
      case 'GET /search': return this.search(me, url);
      case 'GET /mentions': return this.mentionsInbox(me, url);
      case 'POST /friends': return this.addFriend(me, await body());
      case 'DELETE /friends/:': return this.removeFriend(me, p[1]);
      case 'PUT /blocks/:': return this.block(me, p[1]);
      case 'DELETE /blocks/:': return this.unblock(me, p[1]);
      case 'PATCH /dms/:': return this.groupUpdate(me, p[1], await body());
      case 'POST /dms/:/members': return this.groupAdd(me, p[1], await body());
      case 'DELETE /dms/:/members/:': return this.groupRemove(me, p[1], p[3]);
      case 'POST /dms/:/accept': return this.dmRespond(me, p[1], true);
      case 'POST /dms/:/ignore': return this.dmRespond(me, p[1], false);
    }
    return null;
  },
};
