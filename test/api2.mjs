// Server features: roles, permissions, categories, invites, rules, onboarding,
// forums, announcements, events, templates, discovery, tags, insights.
// Usage: node test/api2.mjs [baseUrl]
const BASE = process.argv[2] || 'http://localhost:8794';
const sfx = Math.random().toString(36).slice(2, 7);
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const nap = (ms) => new Promise(r => setTimeout(r, ms));

async function call(token, method, path, body) {
  const r = await fetch(BASE + '/api' + path, { method, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => null);
  return { status: r.status, ...(Array.isArray(d) ? { list: d } : d) };
}
const reg = (n) => call(null, 'POST', '/register', { name: n + sfx, password: 'password123', display: n });
const me = async (t) => call(t, 'GET', '/me');
const srvOf = async (t, sid) => (await me(t)).servers.find(s => s.id === sid);

console.log('Suspense server features test against', BASE);
const A = await reg('own'), B = await reg('mem'), C = await reg('new'), D = await reg('late');
const s = await call(A.token, 'POST', '/servers', { name: 'Perm Lab' });
ok(s.roles && s.roles.some(r => r.id === s.id), 'server has an @everyone role');
ok(s.channels.filter(c => c.kind === 'category').length === 2, 'new servers come with categories');
const general = s.channels.find(c => c.kind === 'text');
const inv = await call(A.token, 'POST', `/servers/${s.id}/invites`, {});
await call(B.token, 'POST', `/invites/${inv.code}`);

// roles + permissions
ok((await call(B.token, 'POST', `/servers/${s.id}/channels`, { name: 'nope' })).status === 403, 'member without the permission can\'t create channels');
const role = await call(A.token, 'POST', `/servers/${s.id}/roles`, { name: 'builders', color: '#ff5a36' });
ok(!!role.id, 'create a role');
await call(A.token, 'PATCH', `/roles/${role.id}`, { perms: 'manageChannels', hoist: true, color2: '#22d3ee' });
await call(A.token, 'PATCH', `/servers/${s.id}/members/${(await me(B.token)).me.id}`, { roles: [role.id] });
const made = await call(B.token, 'POST', `/servers/${s.id}/channels`, { name: 'Built By Ben' });
ok(made.id && made.name === 'built-by-ben', 'role grants Manage channels');
ok((await call(B.token, 'PATCH', `/roles/${role.id}`, { perms: 'admin' })).status === 403, 'can\'t edit a role without Manage roles');
const sB = await srvOf(B.token, s.id);
const bid = (await me(B.token)).me.id;
ok(sB.mroles[bid] && sB.mroles[bid].includes(role.id), 'member roles are in the payload');
ok(sB.roles.find(r => r.id === role.id).hoist && sB.roles.find(r => r.id === role.id).color2 === '#22d3ee', 'hoist + gradient color saved');

// private channel + overrides
const secret = await call(A.token, 'POST', `/servers/${s.id}/channels`, { name: 'secret', private: true });
ok(!(await srvOf(B.token, s.id)).channels.some(c => c.id === secret.id), 'private channel hidden from members');
ok((await call(B.token, 'GET', `/channels/${secret.id}/messages`)).status === 404, 'can\'t read a hidden channel');
await call(A.token, 'PUT', `/channels/${secret.id}/overrides`, { t: 'role', id: role.id, allow: 'view', deny: '' });
ok((await srvOf(B.token, s.id)).channels.some(c => c.id === secret.id), 'role override makes it visible');
await call(A.token, 'PUT', `/channels/${general.id}/overrides`, { t: 'member', id: bid, allow: '', deny: 'send' });
ok((await call(B.token, 'POST', `/channels/${general.id}/messages`, { body: 'hi' })).status === 403, 'member override can deny Send messages');
await call(A.token, 'PUT', `/channels/${general.id}/overrides`, { t: 'member', id: bid, remove: true });
ok((await call(B.token, 'POST', `/channels/${general.id}/messages`, { body: 'hi' })).id, 'removing the override restores sending');

// categories + layout
const cat = await call(A.token, 'POST', `/servers/${s.id}/channels`, { name: 'Projects', kind: 'category' });
ok(cat.kind === 'category', 'create a category');
const all = (await srvOf(A.token, s.id)).channels.filter(c => c.kind !== 'thread');
const order = [cat, ...all.filter(c => c.id !== cat.id)].map(c => ({ id: c.id, cat: c.id === made.id ? cat.id : c.cat }));
await call(A.token, 'PUT', `/servers/${s.id}/layout`, { items: order });
const after = (await srvOf(A.token, s.id)).channels;
ok(after[0].id === cat.id && after.find(c => c.id === made.id).cat === cat.id, 'drag-and-drop layout saves order and category');

// slowmode
await call(A.token, 'PATCH', `/channels/${made.id}`, { slow: 30 });
await call(B.token, 'PATCH', `/roles/${role.id}`, {});
await call(A.token, 'PATCH', `/roles/${role.id}`, { perms: '' });
ok((await call(B.token, 'POST', `/channels/${made.id}/messages`, { body: 'one' })).id, 'first message in slowmode goes through');
const slow = await call(B.token, 'POST', `/channels/${made.id}/messages`, { body: 'two' });
ok(slow.status === 400 && /Slowmode/.test(slow.error), 'second message is held by slowmode');
ok((await call(A.token, 'POST', `/channels/${made.id}/messages`, { body: 'owner' })).id && (await call(A.token, 'POST', `/channels/${made.id}/messages`, { body: 'owner again' })).id, 'owner skips slowmode');

// invites with limits + vanity
const one = await call(A.token, 'POST', `/servers/${s.id}/invites`, { maxUses: 1, maxAge: 3600 });
ok(one.code && one.expires, 'invite with expiry and one use');
ok((await call(C.token, 'POST', `/invites/${one.code}`)).id === s.id, 'first person uses it');
ok((await call(D.token, 'POST', `/invites/${one.code}`)).status === 404, 'used-up invite is dead');
ok((await call(A.token, 'PATCH', `/servers/${s.id}`, { vanity: 'permlab' + sfx })).id, 'set a vanity link');
ok((await call(D.token, 'GET', `/invites/permlab${sfx}`)).server.id === s.id, 'vanity link resolves');
const list = await call(A.token, 'GET', `/servers/${s.id}/invites`);
ok(Array.isArray(list.invites) && list.invites.length >= 1, 'list invites');

// rules screening + onboarding
await call(A.token, 'PATCH', `/servers/${s.id}`, { rules: '1. be nice\n2. no spoilers' });
const r2 = await call(A.token, 'POST', `/servers/${s.id}/roles`, { name: 'artists' });
await call(A.token, 'PATCH', `/servers/${s.id}`, { onboarding: [{ q: 'What do you do?', options: [{ label: 'Art', roles: [r2.id] }, { label: 'Code', roles: [] }] }] });
await call(D.token, 'POST', `/invites/permlab${sfx}`);
const sD = await srvOf(D.token, s.id);
ok(sD.pending && !sD.onboarded, 'new member is pending rules and onboarding');
ok((await call(D.token, 'POST', `/channels/${general.id}/messages`, { body: 'hi' })).status === 403, 'pending member can\'t post');
await call(D.token, 'POST', `/servers/${s.id}/rules`);
ok((await call(D.token, 'POST', `/channels/${general.id}/messages`, { body: 'hi' })).id, 'accepting rules unlocks chat');
await call(D.token, 'POST', `/servers/${s.id}/onboarding`, { answers: [[0]] });
const did = (await me(D.token)).me.id;
ok((await srvOf(D.token, s.id)).mroles[did].includes(r2.id), 'onboarding answer gives the role');

// forum
const forum = await call(A.token, 'POST', `/servers/${s.id}/channels`, { name: 'help', kind: 'forum' });
await call(A.token, 'PATCH', `/channels/${forum.id}`, { tags: [{ name: 'bug' }, { name: 'idea' }] });
const ftags = (await srvOf(A.token, s.id)).channels.find(c => c.id === forum.id).tags;
ok(ftags.length === 2, 'forum tags saved');
ok((await call(B.token, 'POST', `/channels/${forum.id}/messages`, { body: 'x' })).status === 400, 'can\'t chat directly in a forum');
const post = await call(B.token, 'POST', `/channels/${forum.id}/posts`, { title: 'it crashed', body: 'when I click the thing', tags: [ftags[0].id] });
ok(post.kind === 'thread' && post.ptags[0] === ftags[0].id, 'create a tagged forum post');
await call(A.token, 'POST', `/channels/${post.id}/messages`, { body: 'fixed it' });
const posts = await call(A.token, 'GET', `/channels/${forum.id}/posts`);
ok(posts.posts.length === 1 && posts.posts[0].replies === 1 && posts.posts[0].first.body === 'when I click the thing', 'list forum posts with replies');

// announcements + follow + publish
const news = await call(A.token, 'POST', `/servers/${s.id}/channels`, { name: 'news', kind: 'news' });
const other = await call(C.token, 'POST', '/servers', { name: 'Follower' });
const oc = other.channels.find(c => c.kind === 'text');
await call(C.token, 'POST', `/channels/${news.id}/follow`, { dst: oc.id });
const ann = await call(A.token, 'POST', `/channels/${news.id}/messages`, { body: 'v2 is out' });
const pub = await call(A.token, 'POST', `/messages/${ann.id}/publish`);
ok(pub.sent === 1, 'publish reaches followers');
const hist = await call(C.token, 'GET', `/channels/${oc.id}/messages`);
const msgs = hist.messages || hist.list || [];
ok(msgs.some(m => m.fwd && m.fwd.xpost && m.fwd.body === 'v2 is out'), 'published post shows up in the follower channel');

// events
const start = Date.now() + 3600000;
const ev = await call(B.token, 'POST', `/servers/${s.id}/events`, { name: 'Game night', start, loc: 'The Lounge' });
ok(!!ev.id, 'member creates an event');
await call(C.token, 'PUT', `/events/${ev.id}/rsvp`, { on: true });
const evs = (await srvOf(C.token, s.id)).events;
ok(evs.length === 1 && evs[0].interested === 2 && evs[0].going, 'RSVP counts');

// templates
const tpl = await call(A.token, 'POST', `/servers/${s.id}/template`, { name: 'Perm Lab template' });
ok(!!tpl.code, 'make a template');
const peek = await call(D.token, 'GET', `/templates/${tpl.code}`);
ok(peek.channels.length > 3 && peek.roles.some(r => r.name === 'builders'), 'template preview');
const copy = await call(D.token, 'POST', '/servers', { name: 'Copy', template: tpl.code });
ok(copy.roles.some(r => r.name === 'builders') && copy.channels.some(c => c.name === 'secret'), 'server from template keeps roles and channels');

// discovery + tags
await call(A.token, 'PATCH', `/servers/${s.id}`, { discover: true, descr: 'a lab for perms', tag: 'perm' });
const found = await call(D.token, 'GET', `/discover?q=lab`);
ok(found.servers.some(x => x.id === s.id), 'discoverable server shows up in search');
const E = await reg('disc');
ok((await call(E.token, 'POST', `/servers/${s.id}/join`)).id === s.id, 'join from discovery');
const worn = await call(B.token, 'PUT', '/me/tag', { sid: s.id });
ok(worn.stag && worn.stag.tag === 'PERM', 'wear a server tag');

// hierarchy + insights
await call(A.token, 'PATCH', `/roles/${role.id}`, { perms: 'kick' });
ok((await call(B.token, 'POST', `/servers/${s.id}/kick`, { uid: (await me(A.token)).me.id })).status === 403, 'can\'t kick the owner');
ok((await call(B.token, 'POST', `/servers/${s.id}/kick`, { uid: did })).status === 403, 'can\'t kick someone with a higher role');
ok((await call(B.token, 'POST', `/servers/${s.id}/kick`, { uid: (await me(E.token)).me.id })).ok, 'kick someone below you');
const ins = await call(A.token, 'GET', `/servers/${s.id}/insights`);
ok(ins.days && ins.days.length === 14 && ins.messages > 3, 'insights');
ok((await call(B.token, 'GET', `/servers/${s.id}/insights`)).status === 403, 'insights need the permission');

for (const x of [s.id, other.id, copy.id]) await call(x === s.id ? A.token : x === other.id ? C.token : D.token, 'DELETE', `/servers/${x}`);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
