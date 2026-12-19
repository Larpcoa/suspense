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
};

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
export const displayName = (id) => user(id).display || user(id).name;

function putServer(s) {
  const old = S.servers.get(s.id);
  if (old) for (const c of old.channels) S.channels.delete(c.id);
  S.servers.set(s.id, s);
  for (const c of s.channels) S.channels.set(c.id, c);
}
function putDm(d) {
  S.dms.set(d.id, d);
  S.channels.set(d.id, { id: d.id, kind: 'dm', sid: null, last: d.last });
}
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
      S.online = new Set(m.online);
      for (const v of m.voice) setVoice(v.ch, v.cid, v);
      // keep message caches but mark stale so open channel refetches
      for (const c of S.msgs.values()) c.stale = true;
      emit('ready');
      emit('nav');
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
      break;
    }
    case 'msg': {
      const msg = m.msg;
      const c = S.channels.get(msg.ch);
      if (c) c.last = msg.id;
      const d = S.dms.get(msg.ch);
      if (d) d.last = msg.id;
      const cache = S.msgs.get(msg.ch);
      if (cache && cache.loaded) {
        const pend = m.nonce ? cache.list.findIndex(x => x.nonce === m.nonce) : -1;
        if (pend >= 0) cache.list[pend] = msg;
        else if (!cache.list.find(x => x.id === msg.id)) cache.list.push(msg);
      }
      if (msg.author === S.me.id) S.reads[msg.ch] = msg.id;
      else {
        if (d) S.dmUnread[msg.ch] = (S.dmUnread[msg.ch] || 0) + 1;
        if (msg.body && msg.body.includes(`<@${S.me.id}>`)) S.mentions[msg.ch] = (S.mentions[msg.ch] || 0) + 1;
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
        if (m.on) {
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
      if ((S.reads[m.ch] || '') < m.id) S.reads[m.ch] = m.id;
      delete S.dmUnread[m.ch];
      delete S.mentions[m.ch];
      emit('unread');
      break;
    }
    case 'typing': {
      if (!S.typing.has(m.ch)) S.typing.set(m.ch, new Map());
      S.typing.get(m.ch).set(m.uid, Date.now() + 8000);
      emit('typing', m.ch);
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
