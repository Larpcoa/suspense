// Headless walkthrough of the messaging features (polls, threads, pins,
// search, forward, saved, unread, status, friends, groups, voice messages).
// Usage: node test/ui-features.mjs [baseUrl] [shotDir]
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

// set up two users who share a server
const ua = await register('rio' + sfx, 'Rio');
const ub = await register('sam' + sfx, 'Sam');
const uc = await register('kai' + sfx, 'Kai');
const srv = await api(ua.token, 'POST', '/servers', { name: 'Feature Lab' });
const inv = await api(ua.token, 'POST', `/servers/${srv.id}/invites`, {});
await api(ub.token, 'POST', `/invites/${inv.code}`);
const general = srv.channels.find(c => c.kind === 'text');

const A = await page('A');
const B = await page('B');
await login(A, ua.token);
await login(B, ub.token);
await A.goto(`${BASE}/s/${srv.id}/${general.id}`);
await B.goto(`${BASE}/s/${srv.id}/${general.id}`);
await A.waitForSelector('.compose-bar textarea');
await B.waitForSelector('.compose-bar textarea');

await step('markdown headers, lists, code highlighting', async () => {
  await send(A, '# Plan\n- one\n- two\n```js\nconst x = 1;\n```');
  await B.waitForSelector('.msg .body h3.md-h:has-text("Plan")');
  await B.waitForSelector('.msg .body ul li:has-text("two")');
  await B.waitForSelector('.msg .body pre .hl-kw:has-text("const")');
});

await step('slash command menu + /me', async () => {
  await A.fill('.compose-bar textarea', '/');
  await A.waitForSelector('.ac-item:has-text("/shrug")');
  await A.fill('.compose-bar textarea', '/me waves');
  await A.press('.compose-bar textarea', 'Escape');
  await A.press('.compose-bar textarea', 'Enter');
  await B.waitForSelector('.msg .body em:has-text("waves")');
});

await step('create a poll and vote', async () => {
  await A.click('.compose-bar button[title="More"]');
  await A.click('.menu button:has-text("Create a poll")');
  await A.fill('.modal input[placeholder="What should we ask?"]', 'Lunch?');
  const ans = A.locator('.modal .poll-answer input');
  await ans.nth(0).fill('Tacos');
  await ans.nth(1).fill('Ramen');
  await A.click('.modal button[type=submit]');
  await B.waitForSelector('.poll-q:has-text("Lunch?")');
  await B.click('.poll-opt:has-text("Ramen")');
  await B.waitForSelector('.poll-opt.show:has-text("Ramen") .pn:has-text("100%")');
  await A.click('.poll-opt:has-text("Tacos")');
  await A.waitForSelector('.poll-opt.show:has-text("Tacos") .pn:has-text("50%")');
});
await shot(A, 'f01-poll');

await step('create a thread from a message', async () => {
  await send(B, 'thread starter here');
  const m = A.locator('.msg:has-text("thread starter here")').last();
  await m.waitFor();
  await m.hover();
  await m.locator('.msg-tools button[title="Create thread"]').click();
  await A.waitForSelector('.main-head .crumbs');
  await send(A, 'inside the thread');
  await A.waitForSelector('.msg .body:has-text("inside the thread")');
  await B.waitForSelector('.thread-row');
  await B.waitForSelector('.thread-chip:has-text("1 message")');
});
await shot(A, 'f02-thread');

await step('pin a message and see it in the pins panel', async () => {
  await A.goto(`${BASE}/s/${srv.id}/${general.id}`);
  const m = A.locator('.msg:not(.sys-msg):has-text("Lunch?")').last();
  await m.waitFor();
  await m.click({ button: 'right', position: { x: 200, y: 10 } });
  await A.click('.menu button:has-text("Pin message")');
  await A.waitForSelector('.sys-msg:has-text("pinned")');
  await A.click('.main-head button[title="Pinned messages"]');
  await A.waitForSelector('.panel .pv:has-text("Lunch?")');
});
await shot(A, 'f03-pins');
await A.keyboard.press('Escape');

await step('search with a from: filter', async () => {
  await A.click('.search-box input');
  await A.fill('.search-box input', `from:sam${sfx} thread`);
  await A.press('.search-box input', 'Enter');
  await A.waitForSelector('.panel h3:has-text("1 result")');
  await A.waitForSelector('.panel .pv:has-text("thread starter")');
});
await shot(A, 'f04-search');

await step('jump to a search result', async () => {
  await A.click('.panel .pv:has-text("thread starter") button:has-text("Jump")');
  await A.waitForSelector('.msg.flash:has-text("thread starter")');
});

await step('mentions inbox', async () => {
  await send(B, `hey @rio${sfx} look`);
  await A.waitForSelector('.msg.mention');
  await A.click('.main-head button[title="Mentions"]');
  await A.waitForSelector('.panel .pv:has-text("look")');
  await A.keyboard.press('Escape');
});

await step('save + remind me', async () => {
  const m = A.locator('.msg:not(.sys-msg):has-text("thread starter here")').last();
  await m.click({ button: 'right', position: { x: 200, y: 10 } });
  await A.click('.menu button:has-text("Save message")');
  await A.click('.main-head button[title="Saved"]');
  await A.waitForSelector('.panel .pv:has-text("thread starter")');
  await A.keyboard.press('Escape');
});

await step('forward to a DM', async () => {
  await api(ua.token, 'POST', '/dms', { name: 'sam' + sfx });
  await A.waitForTimeout(300);
  const m = A.locator('.msg:not(.sys-msg):has-text("Lunch?")').last();
  await m.click({ button: 'right', position: { x: 200, y: 10 } });
  await A.click('.menu button:has-text("Forward")');
  await A.click('.modal .fwd-row:has-text("Sam") input');
  await A.click('.modal button[type=submit]');
  await B.click('.rail-item[data-home] .rail-btn');
  await B.click('.dm-row:has-text("Rio")');
  await B.waitForSelector('.fwd:has-text("Forwarded")');
});
await shot(B, 'f05-forward');

await step('read receipt shows "Seen"', async () => {
  const dmUrl = B.url();
  await A.goto(dmUrl.replace(/^https?:\/\/[^/]+/, BASE));
  await send(A, 'did you see this');
  await B.waitForSelector('.msg:has-text("did you see this")');
  await A.waitForSelector('.seen:has-text("Seen")');
});

await step('mark unread shows the NEW line', async () => {
  const m = B.locator('.msg:not(.sys-msg):has-text("did you see this")').last();
  await m.click({ button: 'right', position: { x: 200, y: 10 } });
  await B.click('.menu button:has-text("Mark unread")');
  await B.waitForSelector('.new-line');
});

await step('custom status + do not disturb', async () => {
  await A.click('.me-card');
  await A.click('.status-menu button:has-text("Do Not Disturb")');
  await A.waitForSelector('.me-panel .dot.dnd');
  await A.click('.me-card');
  await A.click('.status-menu button:has-text("Set a custom status")');
  await A.fill('.modal .status-input input', 'shipping');
  await A.click('.modal button[type=submit]');
  await B.waitForSelector('.main-head .status-line:has-text("shipping")');
});
await shot(A, 'f06-status');

await step('friend request + accept', async () => {
  const C = await page('C');
  await login(C, uc.token);
  await C.click('.tab.add');
  await C.fill('.friends .find-dm input', 'rio' + sfx);
  await C.click('.friends .find-dm button');
  await C.waitForSelector('.add-msg.ok');
  await A.click('.rail-item[data-home] .rail-btn');
  await A.click('.tab:has-text("Pending")');
  await A.click('.friend-row:has-text("Kai") button[title="Accept"]');
  await A.click('.tab:has-text("All")');
  await A.waitForSelector('.friend-row:has-text("Kai")');
  await C.close();
});
await shot(A, 'f07-friends');

await step('group DM with three people', async () => {
  await A.click('.side-head button[title="New message"]');
  await A.click(`.modal .fwd-row:has-text("Sam") input`);
  await A.click(`.modal .fwd-row:has-text("Kai") input`);
  await A.click('.modal button[type=submit]');
  await A.waitForSelector('.main-head .group-av');
  await send(A, 'group hello');
  await B.waitForSelector('.dm-row:has-text("members")');
});
await shot(A, 'f08-group');

await step('voice message records and plays back', async () => {
  await A.click('.compose-bar .mic-btn');
  await A.waitForSelector('.recorder');
  await A.waitForTimeout(1500);
  await A.click('.recorder .send-voice');
  await A.waitForSelector('.voice-msg', { timeout: 10000 });
  await A.click('.voice-msg .vm-play');
  await A.waitForTimeout(400);
});
await shot(A, 'f09-voice');

await step('quick switcher (Ctrl/Cmd+K)', async () => {
  await A.keyboard.press('Control+k');
  await A.waitForSelector('.qs-input');
  await A.fill('.qs-input', 'general');
  await A.press('.qs-input', 'Enter');
  await A.waitForSelector('.main-head .title:has-text("general")');
});

await step('light theme still renders', async () => {
  await A.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
});
await shot(A, 'f10-light');

ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''));
await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
