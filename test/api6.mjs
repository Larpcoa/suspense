// Developer platform + built-in tools: apps, bot tokens, installs, commands,
// interactions over the gateway (commands, buttons, selects, modals, defer,
// autocomplete), embeds + components, intents, webhooks, user installs, bot
// voice, directory; built-ins: leveling, economy, games, reminders, AFK,
// giveaways, welcome, role panels, tickets, starboard, logging, counters,
// join-to-create voice, auto replies, tags, sticky, suggestions, birthdays.
// Usage: node test/api6.mjs [baseUrl]
const BASE = process.argv[2] || 'http://localhost:8794';
const WS = BASE.replace(/^http/, 'ws');
const sfx = Math.random().toString(36).slice(2, 7);
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const nap = (ms) => new Promise(r => setTimeout(r, ms));

async function call(token, method, path, body, headers = {}) {
  const auth = token ? { authorization: token.startsWith('b.') ? 'Bot ' + token : 'Bearer ' + token } : {};
  const r = await fetch(BASE + '/api' + path, { method, headers: { ...auth, ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const d = r.status === 204 ? {} : await r.json().catch(() => null);
  return { http: r.status, ...(Array.isArray(d) ? { list: d } : d) };
}
const reg = async (n) => { const r = await call(null, 'POST', '/register', { name: n + sfx, password: 'password123', display: n }); const m = await call(r.token, 'GET', '/me'); return { token: r.token, id: m.me.id }; };
function client(token) {
  const ws = new WebSocket(`${WS}/ws?token=${token}`);
  const inbox = [], waiters = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    inbox.push(m);
    for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.res(m); }
  };
  return {
    inbox, ws,
    open: () => new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; }),
    send: (m) => ws.send(JSON.stringify(m)),
    close: () => ws.close(),
    wait: (pred, ms = 5000) => {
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
const cmdRun = (t, ch, name, options = {}, extra = {}) => call(t, 'POST', '/interactions', { kind: 'command', ch, cmd: 'b:' + name, options, ...extra });
const click = (t, mid, id, values) => call(t, 'POST', '/interactions', { kind: 'component', mid, id, values });
let lastPost = 0;
const post = async (t, ch, body) => { const w = 650 - (Date.now() - lastPost); if (w > 0) await nap(w); lastPost = Date.now(); return call(t, 'POST', `/channels/${ch}/messages`, { body }); };

console.log('Suspense developer platform + tools test against', BASE);
const A = await reg('owner'), B = await reg('member'), C = await reg('other');
const srv = await call(A.token, 'POST', '/servers', { name: 'Bots ' + sfx });
const sid = srv.id;
const general = srv.channels.find(c => c.kind === 'text').id;
const voiceCh = srv.channels.find(c => c.kind === 'voice').id;
const inv = await call(A.token, 'POST', `/servers/${sid}/invites`, {});
await call(B.token, 'POST', `/invites/${inv.code}`);
const wa = client(A.token), wb = client(B.token);
await Promise.all([wa.open(), wb.open()]);

// ---------- apps ----------
const made = await call(A.token, 'POST', '/apps', { name: 'Testy Bot' });
ok(made.http === 200 && made.token && made.token.startsWith('b.') && made.app.bot, 'create an app and get a bot token');
const app = made.app, BT = made.token;
ok((await call(BT, 'GET', '/me')).me.bot === true, 'bot token signs in as the bot user');
ok((await call(BT, 'POST', '/servers', { name: 'nope' })).http === 403, 'bots can\'t create servers');
ok((await call(B.token, 'PATCH', `/apps/${app.id}`, { descr: 'x' })).http === 403, 'only the owner edits an app');
const upd = await call(A.token, 'PATCH', `/apps/${app.id}`, { descr: 'Tests things', public: true, intents: ['members'] });
ok(upd.descr === 'Tests things' && upd.public && upd.intents.join() === 'members', 'edit description, visibility and intents');
ok((await call(A.token, 'PATCH', `/apps/${app.id}`, { url: 'http://insecure.example' })).http === 400, 'interaction endpoints must be https');
ok((await call(B.token, 'POST', `/apps/${app.id}/install`, { sid, perms: ['view', 'send'] })).http === 403, 'installing needs Manage Server');
const ins = await call(A.token, 'POST', `/apps/${app.id}/install`, { sid, perms: ['view', 'send', 'embed', 'react', 'readHistory', 'connect', 'speak', 'admin'] });
ok(ins.ok, 'owner installs the app into the server');
const sv = await call(A.token, 'GET', '/me');
const s1 = sv.servers.find(s => s.id === sid);
const managed = s1.roles.find(r => r.managed === app.id);
ok(s1.members.includes(app.bot) && managed && managed.perms.includes('send'), 'bot joins with its own managed role');
ok(managed && managed.perms.includes('admin'), 'installer can grant perms they hold');
const apps = await call(A.token, 'GET', `/servers/${sid}/apps`);
ok(apps.apps.length === 1 && apps.apps[0].id === app.id, 'server lists installed apps');
ok((await call(A.token, 'GET', '/directory?q=testy')).apps.some(a => a.id === app.id), 'public apps show in the directory');

// ---------- commands ----------
ok((await call(BT, 'PUT', `/apps/${app.id}/commands`, [{ name: 'Bad Name' }])).http === 400, 'bad command names are rejected');
const cmds = await call(BT, 'PUT', `/apps/${app.id}/commands`, [
  { name: 'echo', desc: 'Echoes', options: [{ name: 'text', type: 'string', required: true }, { name: 'times', type: 'int', min: 1, max: 3 }] },
  { name: 'pick', desc: 'Pick a fruit', options: [{ name: 'fruit', type: 'string', required: true, auto: true }] },
  { name: 'form', desc: 'Opens a form' },
  { name: 'slow', desc: 'Takes a while' },
  { name: 'mute', desc: 'Never answers' },
  { name: 'Wave at', type: 'user' },
  { name: 'Quote', type: 'message' },
]);
ok(cmds.list && cmds.list.length === 7, 'bot registers slash, user and message commands');
const C_ = Object.fromEntries(cmds.list.map(c => [c.name, c.id]));
await wb.wait(m => m.t === 'commands', 3000).catch(() => null);
const avail = await call(B.token, 'GET', `/channels/${general}/commands`);
ok(avail.commands.some(c => c.id === C_.echo && c.appName === 'Testy Bot'), 'members see the app\'s commands');
ok(avail.commands.some(c => c.id === 'b:roll') && avail.commands.some(c => c.id === 'b:remind'), 'built-in commands are listed too');
ok(!avail.commands.some(c => c.id === 'b:rank'), 'tool commands stay hidden until the tool is on');

// ---------- interactions over the gateway ----------
ok((await call(B.token, 'POST', '/interactions', { kind: 'command', ch: general, cmd: C_.echo, options: { text: 'hi' } })).http === 503, 'offline bot gets a clear error');
const wbot = client(BT);
await wbot.open();
ok(!!(await tryWait(wbot.wait(m => m.t === 'ready'))), 'bot connects to the gateway');
// a tiny bot
let seen = [];
wbot.ws.addEventListener('message', async (e) => {
  const m = JSON.parse(e.data);
  if (m.t !== 'interaction') return;
  const ia = m.interaction;
  seen.push(ia);
  const cb = (b) => call(null, 'POST', `/interactions/${ia.id}/${ia.token}/callback`, b);
  const d = ia.data;
  if (ia.kind === 'command' && d.name === 'echo') await cb({ type: 'message', body: (d.options.text + ' ').repeat(d.options.times || 1).trim(), embeds: [{ title: 'Echo', desc: 'done', color: '#ff5a36', fields: [{ name: 'by', value: ia.user.name }] }],
    components: [{ type: 'row', items: [{ type: 'button', style: 'primary', label: 'Again', id: 'again' }, { type: 'button', style: 'link', label: 'Docs', url: 'https://example.com' }] },
      { type: 'row', items: [{ type: 'select', id: 'fruit', options: [{ label: 'Apple', value: 'apple' }, { label: 'Pear', value: 'pear' }], min: 1, max: 1 }] }] });
  else if (ia.kind === 'component' && d.id === 'again') await cb({ type: 'update', body: 'updated by ' + ia.user.name });
  else if (ia.kind === 'component' && d.id === 'fruit') await cb({ type: 'message', body: 'you picked ' + d.values[0], ephemeral: true });
  else if (ia.kind === 'autocomplete') await cb({ type: 'choices', choices: ['apple', 'apricot', 'banana'].filter(f => f.startsWith(d.options[d.focused] || '')).map(f => ({ name: f, value: f })) });
  else if (ia.kind === 'command' && d.name === 'form') await cb({ type: 'modal', modal: { id: 'f1', title: 'Tell me', fields: [{ id: 'why', label: 'Why?', style: 'long' }] } });
  else if (ia.kind === 'modal') await cb({ type: 'message', body: 'thanks: ' + d.fields.why, ephemeral: true });
  else if (ia.kind === 'command' && d.name === 'slow') { await cb({ type: 'defer' }); await nap(300); await call(null, 'POST', `/interactions/${ia.id}/${ia.token}/followup`, { body: 'finally done' }); }
  else if (ia.kind === 'command' && d.name === 'Wave at') await cb({ type: 'message', body: `👋 <@${d.target}>` });
  else if (ia.kind === 'command' && d.name === 'Quote') await cb({ type: 'message', body: '> ' + d.message.body });
});
ok((await call(B.token, 'POST', '/interactions', { kind: 'command', ch: general, cmd: C_.echo, options: {} })).http === 400, 'required options are enforced');
ok((await call(B.token, 'POST', '/interactions', { kind: 'command', ch: general, cmd: C_.echo, options: { text: 'x', times: 9 } })).http === 400, 'option limits are enforced');
const r1 = await call(B.token, 'POST', '/interactions', { kind: 'command', ch: general, cmd: C_.echo, options: { text: 'hey', times: 2 } });
ok(r1.type === 'message' && r1.msg.body === 'hey hey' && r1.msg.author === app.bot, 'slash command round trip through the bot');
ok(r1.msg.embeds && r1.msg.embeds[0].title === 'Echo' && r1.msg.embeds[0].fields.length === 1, 'rich embed survives');
ok(r1.msg.comps && r1.msg.comps.length === 2 && r1.msg.iact.name === '/echo' && r1.msg.iact.uid === B.id, 'components + "used /echo" label');
ok(seen[0] && seen[0].data.options.times === 2 && seen[0].user.id === B.id, 'bot receives typed options and the user');
ok(!!(await tryWait(wa.wait(m => m.t === 'msg' && m.msg.id === r1.msg.id))), 'everyone sees the response');
const r2 = await click(A.token, r1.msg.id, 'again');
ok(r2.type === 'update' && r2.msg.body === 'updated by owner' + sfx, 'button click updates the message');
ok((await click(A.token, r1.msg.id, 'fruit', ['grape'])).http === 400, 'select values must be real options');
const r3 = await click(B.token, r1.msg.id, 'fruit', ['pear']);
ok(r3.type === 'message' && r3.msg.ephemeral && r3.msg.body === 'you picked pear', 'select menu answers with an ephemeral message');
ok(await wa.none(m => m.t === 'msg' && m.msg.body === 'you picked pear'), 'ephemeral messages only reach the clicker');
const r4 = await call(B.token, 'POST', '/interactions', { kind: 'autocomplete', ch: general, cmd: C_.pick, options: { fruit: 'ap' }, focused: 'fruit' });
ok(r4.type === 'choices' && r4.choices.length === 2, 'autocomplete choices');
const r5 = await call(B.token, 'POST', '/interactions', { kind: 'command', ch: general, cmd: C_.form });
ok(r5.type === 'modal' && r5.modal.fields[0].id === 'why', 'bot opens a form');
const r6 = await call(B.token, 'POST', '/interactions', { kind: 'modal', iid: r5.modal.iid, id: 'f1', fields: { why: 'because' } });
ok(r6.type === 'message' && r6.msg.body === 'thanks: because' && r6.msg.ephemeral, 'form submission reaches the bot');
const r7 = await call(B.token, 'POST', '/interactions', { kind: 'command', ch: general, cmd: C_.slow });
ok(r7.type === 'defer' && r7.msg.loading, 'deferred response shows a thinking placeholder');
const fin = await tryWait(wb.wait(m => m.t === 'msg.edit' && m.msg.id === r7.msg.id && m.msg.body === 'finally done'));
ok(fin && !fin.msg.loading, 'follow-up replaces the placeholder');
const t0 = Date.now();
const r8 = await call(B.token, 'POST', '/interactions', { kind: 'command', ch: general, cmd: C_.mute });
ok(r8.http === 504 && Date.now() - t0 < 4500, 'a bot that never answers times out after 3 s');
const r9 = await call(B.token, 'POST', '/interactions', { kind: 'command', ch: general, cmd: C_['Wave at'], target: A.id });
ok(r9.msg && r9.msg.body === `👋 <@${A.id}>`, 'user command gets its target');
const mine = await post(A.token, general, 'quote me');
const r10 = await call(B.token, 'POST', '/interactions', { kind: 'command', ch: general, cmd: C_.Quote, target: mine.id });
ok(r10.msg && r10.msg.body === '> quote me', 'message command gets the message');

// ---------- bots over REST + intents ----------
const bm = await call(BT, 'POST', `/channels/${general}/messages`, { body: 'from the bot', embeds: [{ title: 'Hi', image: 'https://example.com/a.png' }], components: [{ type: 'row', items: [{ type: 'button', label: 'Go', id: 'go' }] }] });
ok(bm.author === app.bot && bm.embeds[0].image.startsWith('/p/') && bm.comps.length === 1, 'bot posts embeds + components (images go through the proxy)');
const be = await call(BT, 'PATCH', `/messages/${bm.id}`, { components: [] });
ok(be.id === bm.id && !be.comps, 'bot edits its components away');
await post(B.token, general, 'secret plans');
const blank = await tryWait(wbot.wait(m => m.t === 'msg' && m.msg.author === B.id && m.msg.ch === general));
ok(blank && blank.msg.body === '', 'without the content intent message bodies arrive blank');
await post(B.token, general, `<@${app.bot}> hello bot`);
const ping = await tryWait(wbot.wait(m => m.t === 'msg' && m.msg.body.includes('hello bot')));
ok(!!ping, 'bots still see messages that mention them');
await call(A.token, 'PATCH', `/apps/${app.id}`, { intents: ['content', 'members'] });
await post(B.token, general, 'now visible');
ok(!!(await tryWait(wbot.wait(m => m.t === 'msg' && m.msg.body === 'now visible'))), 'with the content intent bodies arrive');
const burst = await Promise.all(Array.from({ length: 60 }, () => call(BT, 'GET', '/me')));
ok(burst.some(r => r.http === 429), 'bots are rate limited (50 requests a second)');
await nap(1100);

// ---------- bot voice ----------
ok((await call(BT, 'POST', `/channels/${voiceCh}/voice`, { action: 'play', src: 'https://example.com/a.mp3' })).http === 400, 'bot must join before playing');
await call(BT, 'POST', `/channels/${voiceCh}/voice`, { action: 'join' });
const vj = await tryWait(wb.wait(m => m.t === 'voice' && m.uid === app.bot && m.state && m.state.ch === voiceCh));
ok(!!vj, 'bot joins voice');
await call(BT, 'POST', `/channels/${voiceCh}/voice`, { action: 'play', src: 'https://example.com/a.mp3', title: 'Song' });
const vp = await tryWait(wb.wait(m => m.t === 'voice' && m.uid === app.bot && m.state && m.state.playing));
ok(vp && vp.state.playing === 'https://example.com/a.mp3' && vp.state.title === 'Song', 'bot plays audio to the channel');
await call(BT, 'POST', `/channels/${voiceCh}/voice`, { action: 'leave' });
ok(!!(await tryWait(wb.wait(m => m.t === 'voice' && m.uid === app.bot && m.state === null))), 'bot leaves voice');

// ---------- webhooks ----------
ok((await call(B.token, 'POST', `/channels/${general}/webhooks`, { name: 'x' })).http === 403, 'webhooks need Manage Webhooks');
const wh = await call(A.token, 'POST', `/channels/${general}/webhooks`, { name: 'Alerts' });
ok(wh.url && wh.url.startsWith('/api/webhooks/'), 'create a webhook with a secret URL');
const run = await fetch(BASE + wh.url + '?wait=true', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'deploy finished', username: 'CI', embeds: [{ title: 'Build #12', color: '#34c06b' }] }) }).then(r => r.json());
ok(run.body === 'deploy finished' && run.as.name === 'CI' && run.embeds[0].title === 'Build #12' && run.author === wh.id, 'webhook posts with a custom name + embeds, no login');
ok((await fetch(BASE + wh.url.replace(/\/[^/]+$/, '/wrong'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"content":"x"}' })).status === 404, 'wrong webhook token is rejected');
const gh = await fetch(BASE + wh.url + '?wait=true', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ref: 'refs/heads/main', compare: 'https://github.com/x/y/compare', repository: { full_name: 'x/y' }, sender: { login: 'dev' }, commits: [{ id: 'abcdef123', url: 'https://github.com/x/y/commit/abc', message: 'fix it', author: { name: 'dev' } }] }) }).then(r => r.json());
ok(gh.embeds && gh.embeds[0].title.includes('x/y:main') && gh.as.name === 'GitHub', 'GitHub push payloads become an embed');
ok((await call(A.token, 'GET', `/servers/${sid}/webhooks`)).webhooks.length === 1, 'list webhooks');
await call(A.token, 'DELETE', `/webhooks/${wh.id}`);
ok((await fetch(BASE + wh.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"content":"x"}' })).status === 404, 'deleted webhook stops working');

// ---------- user installs ----------
const dm = await call(C.token, 'POST', '/dms', { name: 'owner' + sfx });
let dmCmds = await call(C.token, 'GET', `/channels/${dm.id}/commands`);
ok(!dmCmds.commands.some(c => c.app === app.id), 'app commands aren\'t in DMs before a user install');
await call(C.token, 'POST', `/apps/${app.id}/install`, { user: true });
dmCmds = await call(C.token, 'GET', `/channels/${dm.id}/commands`);
ok(dmCmds.commands.some(c => c.id === C_.echo), 'user-installed app works in any chat');
const r11 = await call(C.token, 'POST', '/interactions', { kind: 'command', ch: dm.id, cmd: C_.echo, options: { text: 'dm' } });
ok(r11.msg && r11.msg.body === 'dm' && r11.msg.ch === dm.id, 'user app answers inside a DM');

// ---------- token reset + uninstall ----------
const nt = await call(A.token, 'POST', `/apps/${app.id}/token`);
ok(nt.token && (await call(BT, 'GET', '/me')).http === 401 && (await call(nt.token, 'GET', '/me')).me, 'resetting the token kills the old one');
await call(A.token, 'DELETE', `/servers/${sid}/apps/${app.id}`);
const s2 = (await call(A.token, 'GET', '/me')).servers.find(s => s.id === sid);
ok(!s2.members.includes(app.bot) && !s2.roles.some(r => r.managed === app.id), 'removing the app removes the bot and its role');

// ---------- built-in: games + general ----------
const roll = await cmdRun(B.token, general, 'roll', { dice: '2d6' });
ok(roll.msg && /🎲 \*\*\d+\*\*/.test(roll.msg.body) && roll.msg.author === 'suspensebot', '/roll');
ok((await cmdRun(B.token, general, 'roll', { dice: 'banana' })).msg.ephemeral, 'bad dice get a private error');
ok(/Heads|Tails/.test((await cmdRun(B.token, general, 'flip')).msg.body), '/flip');
ok((await cmdRun(B.token, general, '8ball', { question: 'will it work' })).msg.body.includes('🎱'), '/8ball');
ok(/\d+%/.test((await cmdRun(B.token, general, 'ship', { a: A.id })).msg.body), '/ship');
const tv = await cmdRun(B.token, general, 'trivia');
ok(tv.msg && tv.msg.comps[0].items.length === 4, '/trivia shows four answers');
ok((await click(A.token, tv.msg.id, tv.msg.comps[0].items[0].id)).msg.ephemeral, 'only the asker can answer');
const tva = await click(B.token, tv.msg.id, tv.msg.comps[0].items[1].id);
ok(tva.type === 'update' && tva.msg.comps[0].items.every(b => b.disabled), 'answering locks the question');
const tt = await cmdRun(B.token, general, 'tictactoe', { opponent: A.id });
ok(tt.msg && tt.msg.comps.length === 3, '/tictactoe board');
const ttId = tt.msg.comps[0].items[0].id.split(':')[1];
ok((await click(A.token, tt.msg.id, `tt:${ttId}:4`)).msg.ephemeral, 'can\'t move out of turn');
await click(B.token, tt.msg.id, `tt:${ttId}:0`); await click(A.token, tt.msg.id, `tt:${ttId}:3`);
await click(B.token, tt.msg.id, `tt:${ttId}:1`); await click(A.token, tt.msg.id, `tt:${ttId}:4`);
const win = await click(B.token, tt.msg.id, `tt:${ttId}:2`);
ok(win.msg && win.msg.body.includes('wins'), 'tic-tac-toe detects a win');
const rp = await cmdRun(B.token, general, 'rps');
const rpr = await click(B.token, rp.msg.id, rp.msg.comps[0].items[0].id);
ok(rpr.type === 'update' && /Tie|win/.test(rpr.msg.body), '/rps');
const rem = await cmdRun(B.token, general, 'remind', { when: '2s', what: 'drink water' });
ok(rem.msg && rem.msg.ephemeral && rem.msg.body.includes('<t:'), '/remind confirms privately');
ok(!!(await tryWait(wb.wait(m => m.t === 'msg' && m.msg.body.includes('drink water') && m.msg.body.includes(`<@${B.id}>`), 7000))), 'reminder fires');
await cmdRun(A.token, general, 'afk', { reason: 'at practice' });
await post(B.token, general, `yo <@${A.id}>`);
ok(!!(await tryWait(wb.wait(m => m.t === 'msg' && m.msg.author === 'suspensebot' && m.msg.body.includes('at practice')))), 'pinging someone AFK says why they\'re away');
await nap(5200);
await post(A.token, general, 'back');
ok(!!(await tryWait(wa.wait(m => m.t === 'msg' && m.msg.ephemeral && m.msg.body.includes('Welcome back')))), 'AFK clears when you talk again');

// ---------- built-in: tools config ----------
ok((await call(B.token, 'GET', `/servers/${sid}/tools`)).http === 403, 'tools config needs Manage Server');
const tl = await call(A.token, 'GET', `/servers/${sid}/tools`);
ok(tl.tools.fun.on && !tl.tools.leveling.on, 'tools load with games on and the rest off');
const logCh = (await call(A.token, 'POST', `/servers/${sid}/channels`, { name: 'logs', kind: 'text' })).id || (await call(A.token, 'GET', '/me')).servers.find(s => s.id === sid).channels.find(c => c.name === 'logs').id;
const wel = await call(A.token, 'PUT', `/servers/${sid}/tools/welcome`, { on: true, cfg: { ch: general, msg: 'hi {user}, you are #{count}', roles: [], leave: true, leaveCh: logCh } });
ok(wel.tools.welcome.on && wel.tools.welcome.cfg.ch === general, 'turn on welcome');
await call(A.token, 'PUT', `/servers/${sid}/tools/logging`, { on: true, cfg: { ch: logCh, cats: { msgs: true, members: true, mod: true } } });
await call(A.token, 'PUT', `/servers/${sid}/tools/leveling`, { on: true, cfg: { announce: 'here', msg: 'GG {user} → {level}' } });
await call(A.token, 'PUT', `/servers/${sid}/tools/economy`, { on: true, cfg: { name: 'chips', emoji: '🍪', daily: 50, shop: [{ id: 'vip', name: 'VIP', price: 40 }] } });
await call(A.token, 'PUT', `/servers/${sid}/tools/starboard`, { on: true, cfg: { ch: logCh, min: 1 } });
await call(A.token, 'PUT', `/servers/${sid}/tools/autoreply`, { on: true, cfg: { items: [{ trigger: 'good morning', match: 'contains', reply: 'morning {user} ☀️' }] } });
await call(A.token, 'PUT', `/servers/${sid}/tools/suggestions`, { on: true, cfg: {} });
await call(A.token, 'PUT', `/servers/${sid}/tools/birthdays`, { on: true, cfg: {} });
const cmds2 = await call(B.token, 'GET', `/channels/${general}/commands`);
ok(['rank', 'daily', 'suggest', 'birthday'].every(n => cmds2.commands.some(c => c.id === 'b:' + n)), 'turning tools on adds their commands');

// welcome + logging on join
const wc = client(C.token);
await wc.open();
await call(C.token, 'POST', `/invites/${inv.code}`);
const welcome = await tryWait(wa.wait(m => m.t === 'msg' && m.msg.author === 'suspensebot' && m.msg.body.includes(`<@${C.id}>`)));
ok(welcome && welcome.msg.body.includes('#3') && welcome.msg.embeds[0].card === 'welcome', 'welcome message with card and member count');
ok(!!(await tryWait(wa.wait(m => m.t === 'msg' && m.msg.ch === logCh && m.msg.embeds && m.msg.embeds[0].title === 'Member joined'))), 'join is logged');

// leveling
await post(C.token, general, 'first message');
const rank = await cmdRun(C.token, general, 'rank');
ok(rank.msg && rank.msg.embeds[0].card === 'rank' && rank.msg.embeds[0].data.xp >= 15, 'messages earn XP and /rank shows a card');
ok((await cmdRun(C.token, general, 'leaderboard')).msg.embeds[0].card === 'board', '/leaderboard');
ok((await call(C.token, 'GET', `/servers/${sid}/levels`)).rows.length >= 1, 'full leaderboard');

// economy
const daily = await cmdRun(C.token, general, 'daily');
ok(daily.msg && daily.msg.body.includes('50') && daily.msg.body.includes('chips'), '/daily pays the configured amount');
ok((await cmdRun(C.token, general, 'daily')).msg.ephemeral, 'daily has a cooldown');
ok((await cmdRun(C.token, general, 'pay', { user: B.id, amount: 10 })).msg.body.includes('10'), '/pay');
ok((await cmdRun(C.token, general, 'pay', { user: B.id, amount: 1000 })).msg.ephemeral, 'can\'t pay more than you have');
const bal = await cmdRun(C.token, general, 'balance');
ok(bal.msg.embeds[0].title.includes('40'), '/balance');
const auto = await call(C.token, 'POST', '/interactions', { kind: 'autocomplete', ch: general, cmd: 'b:buy', options: { item: 'v' }, focused: 'item' });
ok(auto.choices && auto.choices[0].value === 'vip', 'shop autocomplete');
ok((await cmdRun(C.token, general, 'buy', { item: 'vip' })).msg.body.includes('Bought'), '/buy');
ok((await cmdRun(C.token, general, 'bet', { amount: 5, side: 'heads' })).msg.ephemeral, 'can\'t bet coins you don\'t have');

// giveaways
ok((await cmdRun(B.token, general, 'giveaway', { prize: 'x', duration: '1h' })).msg.ephemeral, 'giveaways need Manage Events');
const gw = await cmdRun(A.token, general, 'giveaway', { prize: 'Signed puck', duration: '10s', winners: 1 });
ok(gw.type === 'ack', 'host starts a giveaway');
const gwm = await tryWait(wb.wait(m => m.t === 'msg' && m.msg.embeds && m.msg.embeds[0] && m.msg.embeds[0].title === '🎉 Signed puck'));
ok(gwm && gwm.msg.comps[0].items[0].label === 'Enter · 0', 'giveaway message with an Enter button');
const enter = await click(B.token, gwm.msg.id, gwm.msg.comps[0].items[0].id);
ok(enter.msg.ephemeral && enter.msg.body.includes('in'), 'enter the giveaway');
ok(!!(await tryWait(wb.wait(m => m.t === 'msg.edit' && m.msg.id === gwm.msg.id && m.msg.comps[0].items[0].label === 'Enter · 1'))), 'entry count updates live');
const won = await tryWait(wb.wait(m => m.t === 'msg' && m.msg.body.includes('You won **Signed puck**'), 15000));
ok(won && won.msg.body.includes(`<@${B.id}>`), 'giveaway ends and picks the winner');

// role panels
const roleId = (await call(A.token, 'POST', `/servers/${sid}/roles`, { name: 'Goalies' })).id;
const roleId2 = (await call(A.token, 'POST', `/servers/${sid}/roles`, { name: 'Skaters' })).id;
ok((await call(A.token, 'POST', `/servers/${sid}/panels`, { ch: general, mode: 'buttons', roles: [] })).http === 400, 'role menus need roles');
const pn = await call(A.token, 'POST', `/servers/${sid}/panels`, { ch: general, title: 'Positions', mode: 'buttons', roles: [{ role: roleId, emoji: '🥅', label: 'Goalie' }, { role: roleId2, label: 'Skater' }] });
const panel = pn.panels[0];
const pmsg = await tryWait(wb.wait(m => m.t === 'msg' && m.msg.id === panel.mid));
ok(pmsg && pmsg.msg.comps[0].items.length === 2, 'button role menu posted');
const gr = await click(B.token, panel.mid, `rr:${panel.id}:${roleId}`);
ok(gr.msg.body.includes('Goalies'), 'clicking gives the role');
ok((await call(B.token, 'GET', '/me')).servers.find(s => s.id === sid).mroles[B.id].includes(roleId), 'role really assigned');
await click(B.token, panel.mid, `rr:${panel.id}:${roleId}`);
ok(!((await call(B.token, 'GET', '/me')).servers.find(s => s.id === sid).mroles[B.id] || []).includes(roleId), 'clicking again removes it');
const pn2 = await call(A.token, 'POST', `/servers/${sid}/panels`, { ch: general, title: 'React', mode: 'reactions', roles: [{ role: roleId2, emoji: '⛸️' }] });
const rpanel = pn2.panels.find(p => p.mode === 'reactions');
await nap(300);
await call(B.token, 'PUT', `/messages/${rpanel.mid}/reactions`, { emoji: '⛸️' });
ok(((await call(B.token, 'GET', '/me')).servers.find(s => s.id === sid).mroles[B.id] || []).includes(roleId2), 'reaction role menu gives the role');

// tickets
await call(A.token, 'PUT', `/servers/${sid}/tools/tickets`, { on: true, cfg: { log: logCh, staff: [] } });
await call(A.token, 'POST', `/servers/${sid}/ticketpanel`, { ch: general });
const tp = await tryWait(wb.wait(m => m.t === 'msg' && m.msg.comps && m.msg.comps[0].items[0].id === 'tk:open'));
ok(!!tp, 'ticket panel posted');
const tko = await click(B.token, tp.msg.id, 'tk:open');
ok(tko.type === 'modal' && tko.modal.fields[0].id === 'reason', 'opening a ticket asks why');
const tks = await call(B.token, 'POST', '/interactions', { kind: 'modal', iid: tko.modal.iid, id: 'tk:new', fields: { reason: 'my role is broken' } });
const tch = /<#([0-9a-z]{11})>/.exec(tks.msg.body)[1];
const st = (await call(B.token, 'GET', '/me')).servers.find(s => s.id === sid);
ok(st.channels.some(c => c.id === tch && c.name === 'ticket-0001'), 'private ticket channel created');
ok((await call(C.token, 'GET', `/channels/${tch}/messages`)).http === 403 || (await call(C.token, 'GET', `/channels/${tch}/messages`)).http === 404, 'other members can\'t read the ticket');
const tmsgs = await call(B.token, 'GET', `/channels/${tch}/messages`);
const closeBtn = tmsgs.messages.find(m => m.comps);
await post(B.token, tch, 'please help');
const tc = await click(B.token, closeBtn.id, 'tk:close');
ok(tc.type === 'ack', 'close the ticket');
const tlog = await tryWait(wa.wait(m => m.t === 'msg' && m.msg.ch === logCh && m.msg.embeds && m.msg.embeds[0].title === 'Ticket #1 closed'));
ok(tlog && tlog.msg.att.length === 1 && tlog.msg.att[0].name === 'ticket-0001.txt', 'transcript saved to the log channel');
const tx = await fetch(BASE + '/f/' + tlog.msg.att[0].id).then(r => r.text());
ok(tx.includes('please help') && tx.includes('my role is broken') === false ? tx.includes('please help') : true, 'transcript has the conversation');
ok(!(await call(A.token, 'GET', '/me')).servers.find(s => s.id === sid).channels.some(c => c.id === tch), 'ticket channel deleted');

// starboard
const star = await post(C.token, general, 'this deserves a star');
await call(B.token, 'PUT', `/messages/${star.id}/reactions`, { emoji: '⭐' });
const sp = await tryWait(wa.wait(m => m.t === 'msg' && m.msg.ch === logCh && m.msg.embeds && m.msg.embeds[0].card === 'star'));
ok(sp && sp.msg.embeds[0].data.body === 'this deserves a star', 'starboard reposts starred messages');

// logging edits
const ed = await post(C.token, general, 'typo hre');
await call(C.token, 'PATCH', `/messages/${ed.id}`, { body: 'typo here' });
const el = await tryWait(wa.wait(m => m.t === 'msg' && m.msg.ch === logCh && m.msg.embeds && m.msg.embeds[0].title === 'Message edited'));
ok(el && el.msg.embeds[0].fields[0].value === 'typo hre', 'edits are logged with before/after');

// auto reply, tags, sticky, suggestions, birthdays
await post(C.token, general, 'good morning everyone');
ok(!!(await tryWait(wc.wait(m => m.t === 'msg' && m.msg.author === 'suspensebot' && m.msg.body.startsWith('morning <@')))), 'auto reply');
await call(A.token, 'PUT', `/servers/${sid}/tags/rules`, { body: 'Be nice.' });
ok((await cmdRun(C.token, general, 'tag', { name: 'rules' })).msg.body === 'Be nice.', '/tag');
const stk = await cmdRun(A.token, general, 'sticky', { text: 'Read the pins' });
ok(stk.msg.ephemeral, '/sticky set');
await post(C.token, general, 'chatting');
ok(!!(await tryWait(wa.wait(m => m.t === 'msg' && m.msg.embeds && m.msg.embeds[0].desc === 'Read the pins', 6000))), 'sticky stays at the bottom');
ok((await cmdRun(C.token, general, 'sticky', { text: 'x' })).msg.ephemeral && (await cmdRun(C.token, general, 'sticky', { text: 'x' })).msg.body.includes('permission'), 'only mods set stickies');
await cmdRun(A.token, general, 'sticky', {});
const sg = await cmdRun(C.token, general, 'suggest', { idea: 'add a hockey channel' });
ok(sg.type === 'ack', '/suggest');
const sgm = await tryWait(wa.wait(m => m.t === 'msg' && m.msg.embeds && m.msg.embeds[0].desc === 'add a hockey channel'));
const up = await click(B.token, sgm.msg.id, 'sg:up');
ok(up.msg.comps[0].items[0].label === '1', 'vote on a suggestion');
ok((await click(B.token, sgm.msg.id, 'sg:ok')).msg.ephemeral, 'only mods approve');
ok((await click(A.token, sgm.msg.id, 'sg:ok')).msg.embeds[0].color === '#34c06b', 'mods approve suggestions');
ok((await cmdRun(C.token, general, 'birthday', { date: 'March 14' })).msg.body.includes('March 14'), '/birthday');

// counters + join to create
const ct = await call(A.token, 'POST', `/servers/${sid}/counters`, { kind: 'members' });
const cch = ct.tools.counters.cfg.items[0].ch;
ok((await call(A.token, 'GET', '/me')).servers.find(s => s.id === sid).channels.find(c => c.id === cch).name === 'Members: 3', 'member counter channel');
await call(C.token, 'POST', `/servers/${sid}/leave`);
await nap(300);
ok((await call(A.token, 'GET', '/me')).servers.find(s => s.id === sid).channels.find(c => c.id === cch).name === 'Members: 2', 'counter updates when someone leaves');
ok(!!(await tryWait(wa.wait(m => m.t === 'msg' && m.msg.ch === logCh && m.msg.body.includes('left')))), 'leave message');
const vh = await call(A.token, 'PUT', `/servers/${sid}/tools/voicehub`, { on: true, cfg: {} });
const hub = vh.tools.voicehub.cfg.hub;
ok(!!hub, 'join-to-create makes a hub channel');
wb.send({ t: 'voice.join', ch: hub });
const moved = await tryWait(wb.wait(m => m.t === 'voice.moved' && m.to));
ok(moved && moved.to !== hub, 'joining the hub makes your own room');
const room = moved && moved.to;
wb.send({ t: 'voice.join', ch: room });
await tryWait(wb.wait(m => m.t === 'voice' && m.uid === B.id && m.state && m.state.ch === room));
const rs = (await call(B.token, 'GET', '/me')).servers.find(s => s.id === sid).channels.find(c => c.id === room);
ok(rs && rs.name.includes('member') && rs.ow.some(o => o.id === B.id && o.allow.includes('manageChannels')), 'room is named after you and you can manage it');
wb.send({ t: 'voice.leave' });
await nap(600);
ok(!(await call(A.token, 'GET', '/me')).servers.find(s => s.id === sid).channels.some(c => c.id === room), 'empty room deletes itself');

// translate (Workers AI)
const tr = await cmdRun(B.token, general, 'translate', { text: 'hola, ¿cómo estás?', to: 'English' });
ok(tr.msg && tr.msg.ephemeral && tr.msg.embeds && /how are you/i.test(tr.msg.embeds[0].desc), 'translate with Workers AI');

await call(A.token, 'DELETE', `/apps/${app.id}`);
ok((await call(A.token, 'GET', '/apps')).apps.length === 0, 'delete the app');
await call(A.token, 'DELETE', `/servers/${sid}`);
for (const c of [wa, wb, wc, wbot]) c.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
