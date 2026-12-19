// Permissions, shared by the server and the app so both compute the same thing.
// A server's @everyone role has the server's id. Channel overrides live on the
// channel as [{ t: 'role' | 'member', id, allow, deny }]; a channel with no
// overrides of its own (ow === null) follows its category.

export const PERMS = [
  ['General', [
    ['view', 'View channels'],
    ['manageChannels', 'Manage channels'],
    ['manageRoles', 'Manage roles'],
    ['manageEmoji', 'Manage emoji'],
    ['viewAudit', 'View audit log'],
    ['viewInsights', 'View server insights'],
    ['manageWebhooks', 'Manage webhooks'],
    ['manageServer', 'Manage server'],
  ]],
  ['Membership', [
    ['createInvite', 'Create invites'],
    ['changeNick', 'Change nickname'],
    ['manageNicks', 'Manage nicknames'],
    ['kick', 'Kick members'],
    ['ban', 'Ban members'],
    ['timeout', 'Time out members'],
  ]],
  ['Text', [
    ['send', 'Send messages'],
    ['sendThreads', 'Send messages in threads'],
    ['createThreads', 'Create threads'],
    ['embed', 'Embed links'],
    ['attach', 'Attach files'],
    ['react', 'Add reactions'],
    ['externalEmoji', 'Use emoji from other servers'],
    ['mentionEveryone', 'Mention @everyone, @here and all roles'],
    ['manageMessages', 'Manage messages'],
    ['manageThreads', 'Manage threads'],
    ['readHistory', 'Read message history'],
    ['polls', 'Create polls'],
    ['voiceMsgs', 'Send voice messages'],
    ['commands', 'Use commands'],
  ]],
  ['Voice', [
    ['connect', 'Connect'],
    ['speak', 'Speak'],
    ['video', 'Video and screen share'],
    ['vad', 'Use voice activity'],
    ['priority', 'Priority speaker'],
    ['muteMembers', 'Mute members'],
    ['deafenMembers', 'Deafen members'],
    ['moveMembers', 'Move members'],
    ['soundboard', 'Use soundboard'],
  ]],
  ['Events', [
    ['createEvents', 'Create events'],
    ['manageEvents', 'Manage events'],
  ]],
  ['Advanced', [
    ['admin', 'Administrator'],
  ]],
];

export const ALL = PERMS.flatMap(([, list]) => list.map(([k]) => k));
export const LABEL = Object.fromEntries(PERMS.flatMap(([, list]) => list));
export const DEFAULT = ['view', 'createInvite', 'changeNick', 'send', 'sendThreads', 'createThreads', 'embed', 'attach', 'react', 'externalEmoji',
  'readHistory', 'polls', 'voiceMsgs', 'commands', 'connect', 'speak', 'video', 'vad', 'soundboard', 'createEvents'];
// permissions that make sense on a single channel
export const CHANNEL_PERMS = ['view', 'manageChannels', 'manageRoles', 'manageWebhooks', 'createInvite', 'send', 'sendThreads', 'createThreads', 'embed', 'attach',
  'react', 'externalEmoji', 'mentionEveryone', 'manageMessages', 'manageThreads', 'readHistory', 'polls', 'voiceMsgs', 'commands',
  'connect', 'speak', 'video', 'vad', 'priority', 'muteMembers', 'deafenMembers', 'moveMembers', 'soundboard', 'createEvents', 'manageEvents'];

export const parse = (s) => new Set(Array.isArray(s) ? s : String(s || '').split(',').filter(Boolean));
export const fmt = (set) => [...set].filter(k => ALL.includes(k)).join(',');

// s: { id, owner, roles: [{ id, perms, pos }] }, rids: the member's role ids
export function basePerms(s, uid, rids) {
  if (uid === s.owner) return new Set(ALL);
  const out = new Set();
  const mine = new Set([s.id, ...(rids || [])]);
  for (const r of s.roles) if (mine.has(r.id)) for (const p of parse(r.perms)) out.add(p);
  if (out.has('admin')) return new Set(ALL);
  return out;
}

// resolve the overrides that apply to a channel (threads use their parent,
// unsynced channels their own list, synced ones their category's)
export function overridesFor(ch, chans) {
  let c = ch;
  if (c && c.kind === 'thread' && c.parent) c = chans(c.parent) || c;
  if (!c) return [];
  if (c.ow) return typeof c.ow === 'string' ? JSON.parse(c.ow) : c.ow;
  if (c.cat) { const cat = chans(c.cat); if (cat && cat.ow) return typeof cat.ow === 'string' ? JSON.parse(cat.ow) : cat.ow; }
  return [];
}

export function channelPerms(s, uid, rids, ch, chans) {
  const base = basePerms(s, uid, rids);
  if (base.has('admin') || uid === s.owner) return base;
  const ow = overridesFor(ch, chans);
  if (!ow.length) return base;
  const apply = (allow, deny) => { for (const p of parse(deny)) base.delete(p); for (const p of parse(allow)) base.add(p); };
  const ev = ow.find(o => o.t === 'role' && o.id === s.id);
  if (ev) apply(ev.allow, ev.deny);
  const mine = new Set(rids || []);
  const allow = new Set(), deny = new Set();
  for (const o of ow) if (o.t === 'role' && o.id !== s.id && mine.has(o.id)) { for (const p of parse(o.deny)) deny.add(p); for (const p of parse(o.allow)) allow.add(p); }
  apply([...allow], [...deny]);
  const me = ow.find(o => o.t === 'member' && o.id === uid);
  if (me) apply(me.allow, me.deny);
  if (!base.has('view')) return new Set();
  return base;
}

// the highest position among a member's roles (owner beats everything)
export function topPos(s, uid, rids) {
  if (uid === s.owner) return Infinity;
  let top = 0;
  const mine = new Set(rids || []);
  for (const r of s.roles) if (mine.has(r.id) && r.pos > top) top = r.pos;
  return top;
}
