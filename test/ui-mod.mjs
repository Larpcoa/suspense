// Headless walkthrough of moderation: timeouts, warnings, reports, AutoMod,
// audit log, lockdown, bans, slash commands and two-factor sign-in.
// Usage: node test/ui-mod.mjs [baseUrl] [shotDir]
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { createHmac } from 'node:crypto';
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
    ok(false, `${name}: ${e.message.split('\n').filter(l => /waiting for|Timeout/.test(l)).slice(0, 2).join(' | ') || e.message.slice(0, 160)}`);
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



const b32d = (s) => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, val = 0; const out = []; for (const c of s.replace(/[\s=]/g, '').toUpperCase()) { val = (val << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); };
const totp = (secret, t = Date.now()) => { const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(Math.floor(t / 30000))); const hm = createHmac('sha1', b32d(secret)).update(c).digest(); const o = hm[19] & 15; return String((hm.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0'); };

const ua = await register('boss' + sfx, 'Boss');
const ub = await register('pest' + sfx, 'Pest');
const srv = await api(ua.token, 'POST', '/servers', { name: 'Modz ' + sfx });
const general = srv.channels.find(c => c.kind === 'text').id;
const inv = await api(ua.token, 'POST', `/servers/${srv.id}/invites`, {});
await api(ub.token, 'POST', `/invites/${inv.code}`);
const A = await page('A');
const B = await page('B');
await login(A, ua.token);
await login(B, ub.token);
const go = async (p) => { await p.click(`.rail-btn[title="Modz ${sfx}"]`); await p.waitForSelector('.member'); };
await go(A); await go(B);
const srvSettings = async (tab) => {
  await A.evaluate(([id, tab]) => Promise.all([import('/js/srv.js'), import('/js/state.js')]).then(([m, st]) => m.serverSettings(st.S.servers.get(id), () => {}, tab)), [srv.id, tab]);
  await A.waitForSelector('.settings');
};
const closeModal = async (p = A) => { await p.click('.modal-foot .btn:has-text("Done")'); await p.waitForTimeout(300); };
const memberMenu = async (name) => {
  await A.click(`.member:has-text("${name}")`);
  await A.waitForSelector('.pop-profile');
  await A.click('.pop-profile button[title="More"]');
  await A.waitForSelector('.menu');
};

await step('time out a member from their profile', async () => {
  await memberMenu('Pest');
  await A.click('.menu button:has-text("Time out")');
  await A.selectOption('.modal select', '300');
  await A.fill('.modal .field:has-text("Reason") input', 'calm down');
  await A.click('.modal-foot .btn.danger');
  await A.waitForSelector('.toast:has-text("Timed out")');
});
await step('timed-out member gets a notice and a locked composer', async () => {
  await B.waitForSelector('.modal-body.notice:has-text("timed out")');
  await B.waitForSelector('.notice-why:has-text("calm down")');
  await shot(B, 'mod-notice');
  await B.click('.modal-foot .btn.primary:has-text("Got it")');
  await B.waitForSelector('.tout-gate');
  await B.waitForSelector('.lock-pill:has-text("Timed out")');
  await shot(B, 'mod-timeout-gate');
});
await step('member list shows the timeout, then remove it', async () => {
  await srvSettings('members');
  await A.waitForSelector('.mem-row:has-text("Pest") .tout-chip');
  await A.selectOption('.mem-search select', 'tout');
  await A.waitForTimeout(500);
  if (await A.$('.mem-row:has-text("Boss")')) throw new Error('filter kept Boss');
  await A.waitForSelector('.mem-row:has-text("Pest")');
  await closeModal();
  await memberMenu('Pest');
  await A.click('.menu button:has-text("Remove timeout")');
  await B.waitForSelector('.compose-bar textarea');
  if (await B.$('.tout-gate')) throw new Error('still gated');
});
await step('/warn sends a warning', async () => {
  await send(A, `/warn @pest${sfx} no spam pls`);
  await A.waitForSelector('.toast:has-text("Warning sent")');
  await B.waitForSelector('.modal-body.notice:has-text("warning")');
  await B.click('.modal-foot .btn.primary:has-text("Got it")');
});
await step('report a message', async () => {
  await send(A, 'totally normal message ' + sfx);
  const m = B.locator(`.msg:has-text("totally normal message ${sfx}")`).last();
  await m.waitFor();
  await m.click({ button: 'right' });
  await B.click('.menu button:has-text("Report message")');
  await B.waitForSelector('.rep-preview');
  await B.click('.rep-r:has-text("Spam")');
  await B.waitForSelector('.rep-r.on');
  await B.fill('.modal textarea', 'test report');
  await shot(B, 'mod-report');
  await B.click('.modal-foot .btn.primary:has-text("Send report")');
  await B.waitForSelector('.toast:has-text("Report sent")');
});
await step('reports queue shows it and resolves', async () => {
  await A.waitForSelector('.side-head .rep-count');
  await srvSettings('reports');
  await A.waitForSelector('.rep-card:has-text("test report")');
  await shot(A, 'mod-reports');
  await A.click('.rep-card .btn:has-text("Resolve")');
  await A.waitForSelector('.empty-note:has-text("All clear")');
  await closeModal();
});
await step('make an AutoMod rule with the live tester', async () => {
  await srvSettings('automod');
  await A.click('.pane-head .btn:has-text("New rule")');
  await A.click('.am-kind:has-text("Blocked words")');
  await A.waitForSelector('.modal .field:has-text("Words and phrases") textarea');
  await A.fill('.modal .field:has-text("Words and phrases") textarea', 'bananaphone, *zorp*');
  await A.fill('.am-try input', 'hello zorpity');
  await A.waitForSelector('.am-test.hit');
  await A.fill('.am-try input', 'hello there');
  await A.waitForSelector('.am-test.ok');
  await A.selectOption('.modal .field:has-text("Alert channel") select', general);
  await shot(A, 'mod-automod-edit');
  await A.click('.modal-foot .btn.primary:has-text("Create rule")');
  await A.waitForSelector('.am-rule:has-text("Blocked words")');
  await shot(A, 'mod-automod');
  await closeModal();
});
await step('AutoMod blocks the message and posts an alert card', async () => {
  await send(B, 'call me on the bananaphone');
  await B.waitForSelector('.toast');
  await A.waitForSelector('.am-card:has-text("bananaphone")');
  await A.waitForSelector('.am-card .am-hit');
  const leaked = await A.$(`.msg:not(.am-alert):has-text("call me on the bananaphone")`);
  if (leaked) throw new Error('message posted anyway');
  await shot(A, 'mod-alert');
});
await step('slash commands: lock and unlock', async () => {
  await send(A, '/lock');
  await A.waitForSelector('.toast:has-text("Locked")');
  await B.waitForSelector('.compose-gate:has-text("can\'t send")');
  await send(A, '/unlock');
  await B.waitForSelector('.compose-bar textarea');
});
await step('pause invites shows a pill', async () => {
  await srvSettings('safety');
  await A.click('.row-set:has-text("Pause invites") .btn.danger');
  await A.waitForSelector('.row-set:has-text("Pause invites") .btn:has-text("Resume")');
  await shot(A, 'mod-safety');
  await closeModal();
  await A.waitForSelector('.lock-pill:has-text("Invites paused")');
});
await step('audit log lists what happened', async () => {
  await srvSettings('audit');
  await A.waitForSelector('.au-row:has-text("timed out")');
  await A.waitForSelector('.au-row:has-text("warned")');
  await A.waitForSelector('.au-row:has-text("blocked a message")');
  await A.selectOption('.pane-head select >> nth=1', 'member.warn');
  await A.waitForTimeout(500);
  if (await A.$('.au-row:has-text("timed out")')) throw new Error('filter ignored');
  await shot(A, 'mod-audit');
  await closeModal();
});
await step('ban with purge, then unban from the Bans tab', async () => {
  await A.click('.side-head');
  await A.waitForSelector('.menu');
  await A.keyboard.press('Escape');
  await memberMenu('Pest');
  await A.click('.menu button:has-text("Ban")');
  await A.fill('.modal .field:has-text("Reason") input', 'bye');
  await A.click('.modal-foot .btn.danger:has-text("Ban")');
  await A.waitForSelector('.toast:has-text("Banned")');
  await B.waitForFunction((id) => import('/js/state.js').then(m => !m.S.servers.has(id)), srv.id);
  await srvSettings('bans');
  await A.waitForSelector('.ban-list .mem-row:has-text("Pest")');
  await A.click('.ban-list .btn:has-text("Unban")');
  await A.waitForSelector('.ban-list:has-text("Nobody is banned")');
  await closeModal();
});
await step('mod view shows a member\'s record', async () => {
  const uc = await register('kid' + sfx, 'Kid');
  await api(ua.token, 'PATCH', `/servers/${srv.id}`, { invpause: 0 });
  const i2 = await api(ua.token, 'POST', `/servers/${srv.id}/invites`, {});
  await api(uc.token, 'POST', `/invites/${i2.code}`);
  await A.waitForSelector('.member:has-text("Kid")');
  const kid = await A.evaluate((n) => import('/js/state.js').then(m => Object.values(m.S.users).find(u => u.name === n).id), 'kid' + sfx);
  await api(ua.token, 'POST', `/servers/${srv.id}/warns/${kid}`, { reason: 'first strike' });
  await memberMenu('Kid');
  await A.click('.menu button:has-text("Mod view")');
  await A.waitForSelector('.modview .mv-item:has-text("first strike")');
  await shot(A, 'mod-view');
  await A.keyboard.press('Escape');
});
let secret = '';
await step('turn on two-factor', async () => {
  await A.evaluate(() => import('/js/modals.js').then(m => m.userSettings()));
  await A.click('.settings [data-tab="privacy"]');
  await A.click('.mfa-box .btn:has-text("Set up")');
  await A.waitForSelector('.mfa-qr svg');
  secret = (await A.textContent('.mfa-key')).replace(/\s/g, '');
  await shot(A, 'mod-2fa-setup');
  await A.fill('.modal .field:has-text("Code from the app") input', totp(secret));
  await A.click('.modal-foot .btn.primary:has-text("Turn on")');
  await A.waitForSelector('.backup-grid code');
  await A.click('.modal-foot .btn.primary:has-text("Done")');
  await A.waitForSelector('.mfa-on');
});
await step('sign in asks for the code', async () => {
  const C = await page('C');
  await C.goto(BASE + '/login');
  await C.evaluate(() => localStorage.setItem('suspense.hasAccount', '1'));
  await C.goto(BASE + '/login');
  await C.fill('.auth-form .field:has-text("Username") input', 'boss' + sfx);
  await C.fill('.auth-form .field:has-text("Password") input', 'password123');
  await C.click('.auth-form .btn.primary');
  await C.waitForSelector('.auth-form h1:has-text("Two-factor code")');
  await C.fill('.auth-form .code-in', '000000');
  await C.click('.auth-form .btn.primary');
  await C.waitForSelector('.auth-form .err:visible');
  await C.fill('.auth-form .code-in', totp(secret, Date.now() + 30000));
  await C.click('.auth-form .btn.primary');
  await C.waitForSelector('.app');
});

await api(ua.token, 'DELETE', `/servers/${srv.id}`).catch(() => {});
ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''));
await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
