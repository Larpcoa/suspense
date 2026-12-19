import { channelPerms, basePerms } from './perms.js';
// Client-side state + event application. Views subscribe to change topics.

export const S = {
  me: null,
  cid: null,
  users: {},
  servers: new Map(),     // sid -> {id,name,icon,owner,channels[],members[],emojis[]}
  dms: new Map(),         // ch -> {id,users[],last}
  channels: new Map(),    // ch -> channel (server channels + dm channels)
  reads: {},
  dmUnread: {},
  mentions: {},           // ch -> count since load
  voice: new Map(),       // ch -> Map(cid -> {cid,uid,muted,deaf,video,screen})
  online: new Set(),
  typing: new Map(),      // ch -> Map(uid -> expires)
  msgs: new Map(),        // ch -> {list:[], more:bool, loaded:bool}
  route: { view: 'home' },
  connected: false,
  rel: {},                // uid -> friend | in | out | block
  prefs: {},              // synced settings
  receipts: {},           // ch -> { uid: lastReadId }
  saved: new Set(),       // saved message ids
  due: 0,                 // reminders that fired and haven't been seen
  holdRead: new Set(),    // channels marked unread while open
  acts: new Map(),        // ch -> running activity
  notes: {},              // uid -> { note, nick } (private to me)
};

export const isVoiceKind = (k) => k === 'voice' || k === 'stage';
export const F_TTS = 64;
export const F_SILENT = 1, F_NOPING = 2, F_NOEMBED = 4, F_VOICE = 8, F_EVERYONE = 16;

export function pref(k, fallback = null) {
  const v = S.prefs[k];
  if (v === undefined || v === null) return fallback;
  if (typeof v === 'string' && /^[{\[]/.test(v)) { try { return JSON.parse(v); } catch {} }
  return v;
}
// Notification level for a channel: all | mentions | none, after mutes.
export function notifyLevel(chId) {
  const c = S.channels.get(chId);
  const now = Date.now();
  const look = (id) => { const p = pref('n:' + id); return p && typeof p === 'object' ? p : null; };
  const isMuted = (p) => p && p.mute && (p.mute === -1 || p.mute > now);
  const chP = look(chId), parentP = c && c.parent ? look(c.parent) : null, sP = c && c.sid ? look(c.sid) : null;
  if (isMuted(chP) || isMuted(parentP) || isMuted(sP)) return 'none';
  const lvl = (chP && chP.level) || (parentP && parentP.level) || (sP && sP.level);
  if (lvl) return lvl;
  return c && c.sid ? 'mentions' : 'all';
}
export function isMuted(id) {
  const p = pref('n:' + id);
  return !!(p && typeof p === 'object' && p.mute && (p.mute === -1 || p.mute > Date.now()));
}
export function mentionsMe(msg) {
  if (!msg || msg.author === S.me.id) return false;
  if (msg.body && msg.body.includes(`<@${S.me.id}>`)) return true;
  if (msg.flags & F_EVERYONE) return true;
  if (msg.body && msg.body.includes('<@&')) {
    const c = S.channels.get(msg.ch);
    const s = c && c.sid && S.servers.get(c.sid);
    if (s && myRids(s).some(r => msg.body.includes(`<@&${r}>`))) return true;
  }
  if (msg.reply && msg.reply.author === S.me.id && !(msg.flags & F_NOPING)) return true;
  return false;
}
export function dmTitle(d) {
  if (!d) return '';
  if (d.name) return d.name;
  const others = d.users.filter(u => u !== S.me.id);
  if (!others.length) return displayName(S.me.id);
  return others.map(displayName).join(', ');
}

const subs = new Map();
export function on(topic, fn) {
  if (!subs.has(topic)) subs.set(topic, new Set());
  subs.get(topic).add(fn);
  return () => subs.get(topic).delete(fn);
}
export function emit(topic, data) {
  for (const fn of subs.get(topic) || []) {
    try { fn(data); } catch (e) { console.error(e); }
  }
}

export const user = (id) => S.users[id] || { id, name: 'unknown', display: 'Unknown user', color: '#6b645c' };
export const displayName = (id, sid) => {
  const s = S.servers.get(sid === undefined ? (S.route && S.route.sid) : sid);
  return (s && s.nicks && s.nicks[id]) || (S.notes[id] && S.notes[id].nick) || user(id).display || user(id).name;
};
// per-server avatar for the server in view, else the global one
export const avatarOf = (id, sid) => {
  const s = S.servers.get(sid === undefined ? (S.route && S.route.sid) : sid);
  return (s && s.savatars && s.savatars[id]) || user(id).avatar;
};

// ---------- roles + permissions ----------
export const myRids = (s, uid = S.me.id) => (s && s.mroles && s.mroles[uid]) || [];
const srvShape = (s) => ({ id: s.id, owner: s.owner, roles: s.roles || [] });
export function permsOf(sid, chId, uid = S.me.id) {
  const s = S.servers.get(sid);
  if (!s) return new Set();
  const ch = chId ? S.channels.get(chId) : null;
  const p = ch ? channelPerms(srvShape(s), uid, myRids(s, uid), ch, (id) => S.channels.get(id)) : basePerms(srvShape(s), uid, myRids(s, uid));
  // timed out: read-only until it ends
  if (s.touts && s.touts[uid] > Date.now() && !p.has('admin')) return new Set([...p].filter(x => x === 'view' || x === 'readHistory'));
  return p;
}
export const can = (sid, perm, chId) => permsOf(sid, chId).has(perm);
export function rolesOf(s, uid) {
  const mine = new Set(myRids(s, uid));
  return (s.roles || []).filter(r => mine.has(r.id)).sort((a, b) => b.pos - a.pos);
}
export function roleColor(sid, uid) {
  const s = S.servers.get(sid);
  if (!s) return null;
  const r = rolesOf(s, uid).find(r => r.color);
  return r ? { color: r.color, color2: r.color2 } : null;
}
export const FONT_STYLE = {
  serif: { fontFamily: 'ui-serif, "New York", Georgia, "Times New Roman", serif', letterSpacing: '0' },
  mono: { fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace', letterSpacing: '-.01em' },
  round: { fontFamily: 'ui-rounded, "SF Pro Rounded", "Nunito", "Varela Round", system-ui, sans-serif' },
  wide: { letterSpacing: '.07em', fontWeight: '800', textTransform: 'uppercase', fontSize: '.92em' },
  hand: { fontFamily: '"Bradley Hand", "Segoe Print", "Chalkboard SE", cursive', letterSpacing: '0' },
};
const grad = (a, b) => ({ backgroundImage: `linear-gradient(90deg, ${a}, ${b})`, WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' });
// Name color + font: a colored role wins on color; the person's own style fills in otherwise.
export function nameStyle(sid, uid, opts = {}) {
  const u = user(uid);
  const ns = u.nstyle;
  const font = ns && FONT_STYLE[ns.f] ? FONT_STYLE[ns.f] : {};
  const c = sid ? roleColor(sid, uid) : null;
  if (c) return { ...font, ...(c.color2 ? grad(c.color, c.color2) : { color: c.color }) };
  if (ns && ns.g) return { ...font, ...grad(ns.g[0], ns.g[1]) };
  return { ...font, ...(sid || opts.color ? { color: u.color } : {}) };
}

function putServer(s) {
  const old = S.servers.get(s.id);
  if (old) for (const c of old.channels) S.channels.delete(c.id);
  S.servers.set(s.id, s);
  for (const c of s.channels) S.channels.set(c.id, c);
}
export function putDm(d) {
  if (!d || !d.id) return;
  const { user: u, ...rest } = d;
  if (u) S.users[u.id] = u;
  d = rest;
  S.dms.set(d.id, d);
  S.channels.set(d.id, { id: d.id, kind: 'dm', sid: null, last: d.last, group: d.group });
}
export const isRequest = (d) => !!(d && d.req && d.req.includes(S.me.id));
export const isIgnored = (d) => !!(d && d.ign && d.ign.includes(S.me.id));
function setVoice(ch, cid, state) {
  if (!S.voice.has(ch)) S.voice.set(ch, new Map());
  const m = S.voice.get(ch);
  if (state) m.set(cid, state); else m.delete(cid);
  if (!m.size) S.voice.delete(ch);
}

export function serverOf(chId) {
  const c = S.channels.get(chId);
  return c && c.sid ? S.servers.get(c.sid) : null;
}
export function dmOther(d) {
  return d.users.find(u => u !== S.me.id) || S.me.id;
}
export function isUnread(chId) {
  const c = S.channels.get(chId);
  if (!c || !c.last) return false;
  return c.last > (S.reads[chId] || '');
}
export function allEmojis() {
  const out = [];
  for (const s of S.servers.values()) for (const e of s.emojis) out.push({ ...e, server: s });
  return out;
}
export function findEmoji(id) {
  for (const s of S.servers.values()) for (const e of s.emojis) if (e.id === id) return e;
  return null;
}
export function voiceOf(uid) {
  for (const [ch, m] of S.voice) for (const v of m.values()) if (v.uid === uid) return { ch, ...v };
  return null;
}

// Apply a realtime event; returns nothing, emits topics.
export function apply(m) {
  switch (m.t) {
    case 'ready': {
      S.me = m.me; S.cid = m.cid;
      S.users = m.users; S.users[m.me.id] = m.me;
      S.servers.clear(); S.dms.clear(); S.channels.clear(); S.voice.clear();
      for (const s of m.servers) putServer(s);
      for (const d of m.dms) putDm(d);
      S.reads = m.reads;
      S.dmUnread = m.dmUnread || {};
      S.mentions = m.mentions || {};
      S.rel = m.rel || {};
      S.acts = new Map((m.acts || []).map(a => [a.ch, a]));
      S.notes = m.notes || {};
      S.prefs = m.prefs || {};
      S.receipts = m.receipts || {};
      S.saved = new Set(m.saved || []);
      S.due = m.due || 0;
      S.online = new Set(m.online);
      for (const v of m.voice) setVoice(v.ch, v.cid, v);
      // keep message caches but mark stale so open channel refetches
      for (const c of S.msgs.values()) c.stale = true;
      emit('ready');
      emit('nav');
      break;
    }
    case 'note': {
      if (m.note || m.nick) S.notes[m.uid] = { note: m.note, nick: m.nick }; else delete S.notes[m.uid];
      emit('users', m.uid);
      break;
    }
    case 'user': {
      S.users[m.user.id] = m.user;
      if (m.user.id === S.me.id) Object.assign(S.me, m.user);
      emit('users', m.user.id);
      break;
    }
    case 'presence': {
      if (m.online) S.online.add(m.uid); else S.online.delete(m.uid);
      emit('presence', m.uid);
      break;
    }
    case 'server': {
      if (m.users) Object.assign(S.users, m.users);
      if (m.online) for (const u of m.online) S.online.add(u);
      if (m.voice) for (const v of m.voice) setVoice(v.ch, v.cid, v);
      putServer(m.server);
      emit('nav');
      emit('members');
      emit('server', m.server.id);
      break;
    }
    case 'server.gone': {
      const s = S.servers.get(m.id);
      if (s) for (const c of s.channels) { S.channels.delete(c.id); S.voice.delete(c.id); }
      S.servers.delete(m.id);
      emit('server.gone', m.id);
      emit('nav');
      break;
    }
    case 'event.start': emit('event.start', m); break;
    case 'member.add': {
      S.users[m.user.id] = m.user;
      if (m.online) S.online.add(m.user.id);
      const s = S.servers.get(m.sid);
      if (s && !s.members.includes(m.user.id)) s.members.push(m.user.id);
      emit('members');
      break;
    }
    case 'member.remove': {
      const s = S.servers.get(m.sid);
      if (s) s.members = s.members.filter(u => u !== m.uid);
      emit('members');
      break;
    }
    case 'channel': {
      const s = S.servers.get(m.channel.sid);
      if (!s) return;
      const i = s.channels.findIndex(c => c.id === m.channel.id);
      if (i >= 0) s.channels[i] = { ...s.channels[i], ...m.channel }; else s.channels.push(m.channel);
      s.channels.sort((a, b) => a.pos - b.pos || (a.id < b.id ? -1 : 1));
      S.channels.set(m.channel.id, s.channels.find(c => c.id === m.channel.id));
      emit('nav');
      emit('channel', m.channel.id);
      break;
    }
    case 'channel.gone': {
      const s = S.servers.get(m.sid);
      if (s) s.channels = s.channels.filter(c => c.id !== m.id);
      S.channels.delete(m.id);
      S.msgs.delete(m.id);
      emit('channel.gone', m.id);
      emit('nav');
      break;
    }
    case 'emoji': {
      const s = S.servers.get(m.emoji.sid);
      if (s && !s.emojis.find(e => e.id === m.emoji.id)) { s.emojis.push(m.emoji); s.emojis.sort((a, b) => a.name.localeCompare(b.name)); }
      emit('emojis');
      break;
    }
    case 'emoji.gone': {
      const s = S.servers.get(m.sid);
      if (s) s.emojis = s.emojis.filter(e => e.id !== m.id);
      emit('emojis');
      break;
    }
    case 'dm': {
      Object.assign(S.users, m.users || {});
      for (const u of m.online || []) S.online.add(u);
      putDm(m.dm);
      emit('nav');
      emit('dm', m.dm.id);
      break;
    }
    case 'dm.gone': {
      S.dms.delete(m.id); S.channels.delete(m.id); S.msgs.delete(m.id);
      emit('channel.gone', m.id);
      emit('nav');
      break;
    }
    case 'rel': {
      if (m.user) S.users[m.user.id] = m.user;
      if (m.online) S.online.add(m.uid);
      if (m.state) S.rel[m.uid] = m.state; else delete S.rel[m.uid];
      emit('rel', m);
      break;
    }
    case 'pref': {
      if (m.v === null || m.v === undefined) delete S.prefs[m.k]; else S.prefs[m.k] = m.v;
      emit('prefs', m.k);
      emit('unread');
      break;
    }
    case 'receipt': {
      (S.receipts[m.ch] ||= {})[m.uid] = m.id;
      emit('receipt', m.ch);
      break;
    }
    case 'saved': {
      if (m.on) S.saved.add(m.mid); else S.saved.delete(m.mid);
      emit('saved', m.mid);
      break;
    }
    case 'due': { S.due = m.n; emit('saved'); break; }
    case 'remind': {
      Object.assign(S.users, Object.fromEntries(Object.entries(m.users || {}).filter(([k]) => !S.users[k])));
      S.due = m.due || S.due + 1;
      emit('remind', m);
      emit('saved');
      break;
    }
    case 'poll': {
      const cache = S.msgs.get(m.ch);
      const msg = cache && cache.list.find(x => x.id === m.mid);
      if (msg) { msg.poll = m.poll; emit('msg.edit', msg); }
      break;
    }
    case 'thread': {
      const cache = S.msgs.get(m.ch);
      const msg = cache && cache.list.find(x => x.id === m.mid);
      if (msg) { msg.thread = m.thread; emit('msg.edit', msg); }
      const t = m.thread && S.channels.get(m.thread.id);
      if (t) { t.last = m.thread.last; emit('nav'); }
      break;
    }
    case 'msg': {
      const msg = m.msg;
      const c = S.channels.get(msg.ch);
      if (c) c.last = msg.id;
      const d = S.dms.get(msg.ch);
      if (d) d.last = msg.id;
      const cache = S.msgs.get(msg.ch);
      if (m.users) for (const [k, v] of Object.entries(m.users)) if (!S.users[k]) S.users[k] = v;
      if (cache && cache.loaded && !cache.detached) {
        const pend = m.nonce ? cache.list.findIndex(x => x.nonce === m.nonce) : -1;
        if (pend >= 0) cache.list[pend] = msg;
        else if (!cache.list.find(x => x.id === msg.id)) cache.list.push(msg);
      }
      if (msg.author === S.me.id) S.reads[msg.ch] = msg.id;
      else if (msg.kind === 'msg' || msg.kind === 'call') {
        if (d) S.dmUnread[msg.ch] = (S.dmUnread[msg.ch] || 0) + 1;
        else if (mentionsMe(msg)) S.mentions[msg.ch] = (S.mentions[msg.ch] || 0) + 1;
      }
      // a message ends that person's typing indicator
      const tm = S.typing.get(msg.ch);
      if (tm && tm.delete(msg.author)) emit('typing', msg.ch);
      emit('msg', { msg, nonce: m.nonce });
      emit('unread');
      break;
    }
    case 'msg.edit': {
      const cache = S.msgs.get(m.msg.ch);
      if (cache) { const i = cache.list.findIndex(x => x.id === m.msg.id); if (i >= 0) cache.list[i] = m.msg; }
      emit('msg.edit', m.msg);
      break;
    }
    case 'msg.gone': {
      const cache = S.msgs.get(m.ch);
      if (cache) cache.list = cache.list.filter(x => x.id !== m.id);
      emit('msg.gone', m);
      break;
    }
    case 'react': {
      const cache = S.msgs.get(m.ch);
      const msg = cache && cache.list.find(x => x.id === m.mid);
      if (msg) {
        let r = msg.reactions.find(x => x.e === m.e);
        if (m.users) {
          if (!m.users.length) msg.reactions = msg.reactions.filter(x => x !== r);
          else if (r) { r.users = m.users; r.supers = m.supers || []; }
          else msg.reactions.push({ e: m.e, users: m.users, supers: m.supers || [] });
        } else if (m.on) {
          if (!r) { r = { e: m.e, users: [] }; msg.reactions.push(r); }
          if (!r.users.includes(m.uid)) r.users.push(m.uid);
        } else if (r) {
          r.users = r.users.filter(u => u !== m.uid);
          if (!r.users.length) msg.reactions = msg.reactions.filter(x => x !== r);
        }
        emit('msg.edit', msg);
      }
      break;
    }
    case 'read': {
      if (m.unread !== undefined) {
        S.reads[m.ch] = m.id;
        if (S.dms.has(m.ch)) S.dmUnread[m.ch] = m.unread;
        S.holdRead.add(m.ch);
        emit('marked', m.ch);
      } else {
        if ((S.reads[m.ch] || '') < m.id) S.reads[m.ch] = m.id;
        delete S.dmUnread[m.ch];
        delete S.mentions[m.ch];
      }
      emit('unread');
      break;
    }
    case 'typing': {
      if (!S.typing.has(m.ch)) S.typing.set(m.ch, new Map());
      S.typing.get(m.ch).set(m.uid, Date.now() + 8000);
      emit('typing', m.ch);
      break;
    }
    case 'act': {
      if (m.act) S.acts.set(m.ch, m.act); else S.acts.delete(m.ch);
      emit('act', m.ch);
      break;
    }
    case 'act.ev': {
      const a = S.acts.get(m.ch);
      if (a && a.kind === 'sketch') a.state.strokes.push(m.stroke);
      emit('act.ev', m);
      break;
    }
    case 'voice': {
      m.had = !!(S.voice.get(m.ch) && S.voice.get(m.ch).has(m.cid));
      setVoice(m.ch, m.cid, m.state ? { cid: m.cid, uid: m.uid, ...m.state } : null);
      emit('voice', m);
      break;
    }
    default:
      emit('raw:' + m.t, m);
  }
}

// typing expiry sweep
setInterval(() => {
  const now = Date.now();
  for (const [ch, m] of S.typing) {
    let changed = false;
    for (const [u, exp] of m) if (exp < now) { m.delete(u); changed = true; }
    if (changed) emit('typing', ch);
  }
}, 1000);
