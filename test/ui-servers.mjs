// Headless walkthrough of the server features (categories, channel kinds,
// roles, permissions, forums, events, invites, rules, discovery, folders).
// Usage: node test/ui-servers.mjs [baseUrl] [shotDir]
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const BASE = process.argv[2] || 'http://localhost:8794';
const SHOTS = process.argv[3] || './shots';
mkdirSync(SHOTS, { recursive: true });
const sfx = Math.random().toString(36).slice(2, 6);
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
let stepN = 0;
const pages = [];
const step = async (name, fn) => {
  stepN++;
  try { await fn(); ok(true, name); }
  catch (e) {
    ok(false, `${name}: ${e.message.split('\n').filter(l => /waiting for|Timeout/.test(l)).slice(0, 2).join(' | ')}`);
    for (const [i, p] of pages.entries()) await p.screenshot({ path: `${SHOTS}/fail-${stepN}-${i}.png` }).catch(() => {});
    for (const p of pages) { await p.keyboard.press('Escape').catch(() => {}); await p.keyboard.press('Escape').catch(() => {}); await p.waitForTimeout(250); }
  }
};

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});
const errors = [];
async function page(name) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone', 'camera', 'clipboard-read', 'clipboard-write'], colorScheme: 'dark' });
  const p = await ctx.newPage();
  pages.push(p);
  p.setDefaultTimeout(8000);
  p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push(`${name} console: ${m.text()}`); });
  return p;
}
const shot = async (p, n) => { await p.waitForTimeout(500); return p.screenshot({ path: `${SHOTS}/${n}.png` }); };
const api = async (token, method, path, body) => {
  const r = await fetch(BASE + '/api' + path, { method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return r.json();
};
const register = async (name, display) => (await fetch(BASE + '/api/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, display, password: 'password123' }) })).json();
async function login(p, token) {
  await p.goto(BASE + '/login');
  await p.evaluate((t) => localStorage.setItem('suspense.token', t), token);
  await p.goto(BASE + '/');
  await p.waitForSelector('.app');
}
const send = async (p, text) => {
  await p.fill('.compose-bar textarea', text);
  await p.press('.compose-bar textarea', 'Enter');
};


const ua = await register('ada' + sfx, 'Ada');
const ub = await register('ben' + sfx, 'Ben');
const srv = await api(ua.token, 'POST', '/servers', { name: 'Guild ' + sfx });
const general = srv.channels.find(c => c.kind === 'text');
const A = await page('A');
const B = await page('B');
await login(A, ua.token);
await A.goto(`${BASE}/s/${srv.id}/${general.id}`);
await A.waitForSelector('.compose-bar textarea');
const menuItem = async (p, label) => { await p.click(`.menu button:has-text("${label}")`); };
const serverMenu = async (p, label) => { await p.click('.side-head'); await menuItem(p, label); };

await step('default server has categories', async () => {
  await A.waitForSelector('.cat-label:has-text("Text channels")');
  await A.waitForSelector('.cat-label:has-text("Voice channels")');
});

await step('create a category and a forum inside it', async () => {
  await serverMenu(A, 'Create category');
  await A.fill('.modal input.input', 'Projects');
  await A.click('.modal button[type=submit]');
  await A.waitForSelector('.cat-label:has-text("Projects")');
  await A.click('.cat-label:has-text("Projects") button');
  await A.click('.kind:has-text("Forum")');
  await A.fill('.modal label.field input.input', 'ideas');
  await A.click('.modal button[type=submit]');
  await A.waitForSelector('.forum-bar');
  await A.waitForSelector('.cat-group:has(.cat-label:has-text("Projects")) .chan:has-text("ideas")');
});

await step('forum tags + new post', async () => {
  await A.click('.chan:has-text("ideas")', { button: 'right' });
  await menuItem(A, 'Edit channel');
  await A.click('.settings nav button:has-text("Tags")');
  await A.click('button:has-text("Add tag")');
  await A.fill('.tag-edit input.input', 'bug');
  await A.click('button:has-text("Save tags")');
  await A.keyboard.press('Escape');
  await A.waitForTimeout(300);
  await A.click('.forum-bar button:has-text("New post")');
  await A.fill('.modal input[placeholder="Title"]', 'Make the logo bigger');
  await A.fill('.modal textarea', 'it is tiny on phones');
  await A.click('.modal .chip:has-text("bug")');
  await A.click('.modal button[type=submit]');
  await A.waitForSelector('.main-head .crumbs:has-text("Make the logo bigger")');
  await A.click('.main-head .crumbs a');
  await A.waitForSelector('.post-card:has-text("Make the logo bigger") .ptag:has-text("bug")');
});
await shot(A, 's1-forum');

await step('collapse and expand a category', async () => {
  await A.click('.cat-label:has-text("Projects")');
  await A.waitForSelector('.cat-group.closed:has(.cat-label:has-text("Projects"))');
  await A.click('.cat-label:has-text("Projects")');
  await A.waitForSelector('.cat-group:not(.closed):has(.cat-label:has-text("Projects"))');
});

await step('move a channel to another category', async () => {
  await A.click('.chan:has-text("general")', { button: 'right' });
  await menuItem(A, 'Move to');
  await A.click('.menu button:has-text("Projects")');
  await A.waitForSelector('.cat-group:has(.cat-label:has-text("Projects")) .chan:has-text("general")');
});

await step('announcement channel + slowmode + age gate settings', async () => {
  await serverMenu(A, 'Create channel');
  await A.click('.kind:has-text("Announce")');
  await A.fill('.modal label.field input.input', 'news');
  await A.click('.modal button[type=submit]');
  await A.waitForSelector('.main-head .follow-btn');
  await A.click('.chan:has-text("news")', { button: 'right' });
  await menuItem(A, 'Edit channel');
  await A.selectOption('.modal .row-set select', '30');
  await A.waitForTimeout(400);
  await A.keyboard.press('Escape');
  await A.waitForSelector('.main-head .slow-chip');
});

let roleId;
await step('create a colored, hoisted role', async () => {
  await serverMenu(A, 'Server settings');
  await A.click('.settings nav button:has-text("Roles")');
  await A.click('button:has-text("Create role")');
  await A.waitForSelector('.role-ed');
  await A.fill('.role-ed label.field input.input', 'crew');
  await A.press('.role-ed label.field input.input', 'Tab');
  await A.click('.role-ed .swatches button >> nth=6');
  await A.click('.role-ed .row-set:has-text("Show separately") .switch');
  await A.waitForTimeout(400);
  await A.keyboard.press('Escape');
  const s = await api(ua.token, 'GET', `/servers/${srv.id}/invites`);
  ok(Array.isArray(s.invites), 'invites list reachable');
});

let code;
await step('invite with max uses, second user joins and sees the rules gate', async () => {
  await api(ua.token, 'PATCH', `/servers/${srv.id}`, { rules: '1. be nice' });
  await serverMenu(A, 'Invite people');
  await A.click('button:has-text("Edit link")');
  await A.selectOption('.invite-opts label:has-text("Max uses") select', '5');
  await A.waitForTimeout(500);
  const link = await A.inputValue('.invite-row input');
  code = link.split('/').pop();
  ok(/^[A-Za-z0-9]{6,12}$/.test(code), 'invite code looks right');
  await A.keyboard.press('Escape');
  await api(ub.token, 'POST', `/invites/${code}`);
  await login(B, ub.token);
  await B.goto(`${BASE}/s/${srv.id}/${general.id}`);
  await B.waitForSelector('.modal h2:has-text("rules")');
  await B.click('.modal button:has-text("I agree")');
  await B.waitForSelector('.compose-bar textarea');
});

await step('role color shows on author name and member list group', async () => {
  await A.click('.chan:has-text("general")');
  await A.waitForSelector('.compose-bar textarea');
  // give Ben the role through the members pane
  await serverMenu(A, 'Server settings');
  await A.click('.settings nav button:has-text("Members")');
  await A.click('.mem-row:has-text("Ben") .role-chip.add');
  await menuItem(A, 'crew');
  await A.waitForSelector('.mem-row:has-text("Ben") .role-chip:has-text("crew")');
  await A.keyboard.press('Escape');
  await send(B, 'colored now?');
  await A.waitForSelector('.msg:has-text("colored now?") .author[style*="color"]');
  await A.waitForSelector('.members h4:has-text("crew")');
});
await shot(A, 's2-roles');

await step('role mention pings the role', async () => {
  await A.fill('.compose-bar textarea', '@cre');
  await A.waitForSelector('.ac-item:has-text("@crew")');
  await A.press('.compose-bar textarea', 'Tab');
  await A.type('.compose-bar textarea', 'standup in 5');
  await A.press('.compose-bar textarea', 'Enter');
  await B.waitForSelector('.msg.mention:has-text("standup in 5") .role-ment');
});

await step('private channel hides from members without the role', async () => {
  await serverMenu(A, 'Create channel');
  await A.fill('.modal label.field input.input', 'secret');
  await A.click('.modal .row-set:has-text("Private") .switch');
  await A.click('.modal button[type=submit]');
  await A.waitForSelector('.chan:has-text("secret") .lockb');
  await B.waitForTimeout(800);
  ok(!(await B.$('.chan:has-text("secret")')), 'Ben cannot see #secret');
});

await step('channel override lets a role in', async () => {
  await A.click('.chan:has-text("secret")', { button: 'right' });
  await menuItem(A, 'Edit channel');
  await A.click('.settings nav button:has-text("Permissions")');
  await A.click('button:has-text("Add role or member")');
  await menuItem(A, 'crew');
  await A.click('.perm-row:has-text("View channels") .tri .yes');
  await A.waitForSelector('.perm-row:has-text("View channels") .tri[data-s="1"]');
  await A.keyboard.press('Escape');
  await B.waitForSelector('.chan:has-text("secret")');
});
await shot(A, 's3-perms');

await step('events: create, RSVP from another user', async () => {
  await A.click('.side-top .chan:has-text("Event")');
  await A.click('.modal button:has-text("Create event")');
  await A.click('.modal .seg button:has-text("Somewhere else")');
  await A.fill('.modal input[placeholder="Room 204"]', 'the roof');
  await A.fill('.modal input[placeholder="Movie night"]', 'Launch party');
  await A.click('.modal button[type=submit]');
  await A.waitForSelector('.event-card:has-text("Launch party")');
  await A.keyboard.press('Escape');
  await B.click('.side-top .chan:has-text("event")');
  await B.click('.event-card:has-text("Launch party") button:has-text("Interested")');
  await B.waitForSelector('.event-card:has-text("Launch party") .btn.on-ok');
  await B.keyboard.press('Escape');
});
await shot(B, 's4-events');

await step('nickname shows instead of display name', async () => {
  await B.click('.side-head');
  await menuItem(B, 'Edit server profile');
  await B.waitForSelector('.modal .sp-pic');
  await B.fill('.modal label.field input.input', 'Benny');
  await B.click('.modal button[type=submit]');
  await A.click('.chan:has-text("general")');
  await A.waitForSelector('.compose-bar textarea');
  await send(B, 'call me benny');
  await A.waitForSelector('.msg:has-text("call me benny") .author:has-text("Benny")');
});

await step('server overview: tag + discoverable, appears in Explore', async () => {
  await serverMenu(A, 'Server settings');
  await A.fill('.tag-in', 'gld');
  await A.click('.row-set:has-text("Explore") .switch');
  await A.click('.pane button:has-text("Save changes")');
  await A.waitForTimeout(400);
  await A.keyboard.press('Escape');
  await A.waitForSelector('.side-head .stag:has-text("GLD")');
  await B.click('[data-explore] .rail-btn');
  await B.fill('.big-search', 'Guild ' + sfx);
  await B.waitForSelector('.disc-card:has-text("Guild ' + sfx + '") button:has-text("Open")');
});

await step('insights load', async () => {
  await serverMenu(A, 'Server settings');
  await A.click('.settings nav button:has-text("Insights")');
  await A.waitForSelector('.stat');
  await A.waitForSelector('.bars .bar');
  await A.keyboard.press('Escape');
});

await step('template link creates a copy of the server', async () => {
  const t = await api(ua.token, 'POST', `/servers/${srv.id}/template`, { name: 'Guild kit' });
  await B.goto(`${BASE}/template/${t.code}`);
  await B.waitForSelector('.tpl-card .tpl-ch:has-text("ideas")');
  await B.fill('.tpl-card input.input', 'Ben guild');
  await B.click('.tpl-card button:has-text("Create server")');
  await B.waitForSelector('.side-head:has-text("Ben guild")');
  await B.waitForSelector('.chan:has-text("ideas")');
});

await step('server folders on the rail (synced pref)', async () => {
  const all = await B.$$eval('.rail-item[data-sid]', els => els.map(e => e.dataset.sid));
  await api(ub.token, 'PUT', '/prefs', { k: 'rail', v: [{ f: 'testfold', n: 'mine', c: '#ec4899', s: all.slice(0, 2) }] });
  await B.waitForSelector('.rail-folder[data-folder="testfold"]');
  await B.click('.rail-folder .folder-btn');
  await B.waitForSelector('.rail-folder.open .folder-inner .rail-item[data-sid]');
});
await shot(B, 's5-folder');

// clean up so test servers don't linger in Explore
await api(ua.token, 'DELETE', `/servers/${srv.id}`).catch(() => {});
for (const id of await B.$$eval('.rail-item[data-sid]', els => els.map(e => e.dataset.sid)).catch(() => [])) await api(ub.token, 'DELETE', `/servers/${id}`).catch(() => {});
ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''));
await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
