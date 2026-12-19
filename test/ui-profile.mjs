// Headless walkthrough of profiles + appearance: profile editor, cosmetics,
// card + full profile, notes, activity, connections, themes, app icon,
// density, keybinds, streamer mode, account switching.
// Usage: node test/ui-profile.mjs [baseUrl] [shotDir]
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


const ua = await register('prof' + sfx, 'Prof');
const ub = await register('buddy' + sfx, 'Buddy');
await api(ua.token, 'POST', '/friends', { name: 'buddy' + sfx });
await api(ub.token, 'POST', '/friends', { name: 'prof' + sfx });
const srv = await api(ua.token, 'POST', '/servers', { name: 'Looks ' + sfx });
const inv = await api(ua.token, 'POST', `/servers/${srv.id}/invites`, {});
await api(ub.token, 'POST', `/invites/${inv.code}`);
await api(ub.token, 'PATCH', '/me', { deco: 'orbit', plate: 'tide', pronouns: 'he/him', act: { k: 'playing', name: 'Chess' } });
const A = await page('A');
await login(A, ua.token);
const openServer = async () => { await A.click(`.rail-btn[title="Looks ${sfx}"]`); await A.waitForSelector('.member'); };
const settings = async (tab) => {
  await A.evaluate(() => import('/js/modals.js').then(m => m.userSettings()));
  await A.waitForSelector('.settings');
  if (tab) await A.click(`.settings [data-tab="${tab}"]`);
};
const closeModal = async () => { await A.click('.modal-foot .btn:has-text("Done")'); await A.waitForTimeout(250); };

await step('profile editor shows live preview', async () => {
  await settings('profile');
  await A.waitForSelector('.pe-prev .profile2');
  await A.fill('.pe-form .field:has-text("Pronouns") input', 'they/them');
  await A.waitForSelector('.pe-prev .pron:has-text("they/them")');
});
await step('pick decoration, effect, nameplate, font', async () => {
  await A.click('.pe-form .cos-grid >> nth=0 >> .cos:has-text("Halo")');
  await A.waitForSelector('.pe-prev .av .deco');
  await A.click('.pe-form .cos-grid >> nth=1 >> .cos:has-text("Snowfall")');
  await A.waitForSelector('.pe-prev .pfx-snow');
  await A.click('.pe-form .cos-grid >> nth=2 >> .cos:has-text("Ember")');
  await A.waitForSelector('.pe-prev .plate-ember');
  await A.click('.font-pick button:has-text("Serif")');
  await A.click('.pe-theme .swatches >> nth=0 >> button >> nth=4');
  await A.waitForSelector('.pe-prev .profile2.themed');
  await shot(A, 'p1-editor');
});
await step('save profile', async () => {
  await A.click('.pe-save .btn.primary');
  await A.waitForSelector('.toast:has-text("Profile saved")');
  const me = await api(ua.token, 'GET', '/me');
  if (me.me.deco !== 'halo' || me.me.effect !== 'snow' || me.me.plate !== 'ember' || me.me.pronouns !== 'they/them' || me.me.nstyle.f !== 'serif' || !me.me.theme) throw new Error('not saved: ' + JSON.stringify(me.me));
  await closeModal();
});
await step('own decoration shows in member list', async () => {
  await openServer();
  await A.waitForSelector(`.member:has-text("Prof") .deco`);
  await A.waitForSelector(`.member.plate-ember:has-text("Prof")`);
});
await step('friend shows activity + nameplate in list', async () => {
  await A.waitForSelector('.member.plate-tide:has-text("Buddy") .act-line:has-text("Chess")');
});
await step('profile card: pronouns, activity, badges, note', async () => {
  await A.click('.member:has-text("Buddy")');
  await A.waitForSelector('.pop-profile .profile2');
  await A.waitForSelector('.pop-profile .pron:has-text("he/him")');
  await A.waitForSelector('.pop-profile .act-card-p:has-text("Chess")');
  await A.waitForSelector('.pop-profile .p-mutual');
  await A.fill('.pop-profile .p-note', 'plays the sicilian');
  await A.click('.pop-profile h3');
  await A.waitForTimeout(500);
  const r = await api(ua.token, 'GET', `/users/${ub.me ? ub.me.id : (await api(ub.token, 'GET', '/me')).me.id}/profile`);
  if (r.note !== 'plays the sicilian') throw new Error('note not saved');
  await shot(A, 'p2-card');
});
await step('full profile + friend nickname', async () => {
  await A.click('.pop-profile .p-full');
  await A.waitForSelector('.full-profile');
  await A.fill('.full-profile .p-sec:has-text("Friend nickname") input', 'Buds');
  await A.press('.full-profile .p-sec:has-text("Friend nickname") input', 'Tab');
  await A.waitForSelector('.toast:has-text("Nickname saved")');
  await A.click('.p-tabs button:has-text("Mutual servers")');
  await A.waitForSelector(`.p-li:has-text("Looks ${sfx}")`);
  await shot(A, 'p3-full');
  await A.click('.p-close');
  await A.waitForSelector(`.member .nm:has-text("Buds")`);
});
await step('set an activity from the status menu', async () => {
  await A.click('.me-card');
  await A.click('.status-menu button:has-text("Set an activity")');
  await A.fill('.modal .field:has-text("What") input', 'Stardew Valley');
  await A.click('.modal .btn.primary');
  await A.waitForSelector('.member:has-text("Prof") .act-line:has-text("Stardew")');
});
await step('add a connection', async () => {
  await settings('connections');
  await A.selectOption('.conn-add select', 'twitch');
  await A.fill('.conn-add input', 'proflive');
  await A.click('.conn-add .btn');
  await A.waitForSelector('.conn:has-text("proflive")');
  await closeModal();
});
await step('switch theme to Black and back', async () => {
  await settings('look');
  await A.click('.theme-card:has-text("Black")');
  await A.waitForTimeout(600);
  const bg = await A.evaluate(() => getComputedStyle(document.querySelector('.side, aside.side')).backgroundColor);
  if (bg !== 'rgb(0, 0, 0)') throw new Error('amoled bg ' + bg);
  await A.click('.theme-card:has-text("Paper")');
  const t = await A.evaluate(() => document.documentElement.dataset.theme);
  if (t !== 'light') throw new Error('paper should be a light base');
  await A.click('.theme-card:has-text("Dark")');
});
await step('accent color applies', async () => {
  await A.click('.swatches button[style*="rgb(59, 130, 246)"]');
  const a = await A.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
  if (a !== '#3b82f6') throw new Error('accent ' + a);
});
await step('compact mode + text size', async () => {
  await A.click('.row-set:has-text("Display") .seg button:has-text("Compact")');
  if (!(await A.evaluate(() => document.documentElement.classList.contains('compact')))) throw new Error('no compact');
  await A.$eval('.row-set:has-text("Text size") input[type=range]', (el) => { el.value = 18; el.dispatchEvent(new Event('input')); });
  const fs = await A.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--chat-size').trim());
  if (fs !== '18px') throw new Error('size ' + fs);
});
await step('custom app icon changes favicon', async () => {
  await A.click('.ib-p >> nth=2');
  const href = await A.evaluate(() => document.querySelector('link[rel="icon"]').href);
  if (!href.startsWith('data:image/png')) throw new Error('favicon ' + href.slice(0, 40));
  await shot(A, 'p4-look');
});
await step('custom CSS applies', async () => {
  await A.fill('.css-box', '.rail { outline: 3px solid rgb(1, 2, 3); }');
  await A.waitForTimeout(400);
  const o = await A.evaluate(() => getComputedStyle(document.querySelector('.rail')).outlineColor);
  if (o !== 'rgb(1, 2, 3)') throw new Error('outline ' + o);
  await A.click('.css-acts .btn:has-text("Clear")');
  await closeModal();
});
await step('reduce motion + saturation', async () => {
  await settings('a11y');
  await A.click('.row-set:has-text("Reduce motion") button:has-text("On")');
  if (!(await A.evaluate(() => document.documentElement.classList.contains('reduce-motion')))) throw new Error('no reduce');
  await A.$eval('.row-set:has-text("Saturation") input', (el) => { el.value = 40; el.dispatchEvent(new Event('input')); });
  if (!(await A.evaluate(() => document.body.style.filter.includes('saturate(40%)')))) throw new Error('no saturate');
  await A.click('.row-set:has-text("Reduce motion") button:has-text("System")');
  await A.$eval('.row-set:has-text("Saturation") input', (el) => { el.value = 100; el.dispatchEvent(new Event('input')); });
  await closeModal();
});
await step('rebind quick switcher and use it', async () => {
  await settings('keys');
  await A.click('.row-set:has-text("Quick switcher") .keycap');
  await A.keyboard.press('Alt+KeyJ');
  await A.waitForSelector('.row-set:has-text("Quick switcher") .keycap:not(.rec)');
  await closeModal();
  await A.keyboard.press('Alt+KeyJ');
  await A.waitForSelector('.qs-input');
  await A.keyboard.press('Escape');
});
await step('streamer mode toggles by shortcut and blurs handles', async () => {
  await A.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+KeyS' : 'Control+Shift+KeyS');
  await A.waitForSelector('.toast:has-text("Streamer mode on")');
  if (!(await A.evaluate(() => document.documentElement.classList.contains('streamer')))) throw new Error('not on');
  await A.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+KeyS' : 'Control+Shift+KeyS');
});
await step('/tts sends a text-to-speech message', async () => {
  const ch = srv.channels.find(c => c.kind === 'text');
  await A.goto(`${BASE}/s/${srv.id}/${ch.id}`);
  await A.waitForSelector('.compose-bar textarea');
  await send(A, '/tts hello there');
  await A.waitForTimeout(700);
  const r = await api(ua.token, 'GET', `/channels/${ch.id}/messages`);
  const list = Array.isArray(r) ? r : r.messages || r.list || [];
  if (!list.some(m => m.body === 'hello there' && (m.flags & 64))) throw new Error('no tts flag');
});
await step('settings persist across reload', async () => {
  await A.reload();
  await A.waitForSelector('.app');
  const st = await A.evaluate(() => ({ c: document.documentElement.classList.contains('compact'), a: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(), i: document.querySelector('link[rel="icon"]').href.slice(0, 14) }));
  if (!st.c || st.a !== '#3b82f6' || st.i !== 'data:image/png') throw new Error(JSON.stringify(st));
});
await step('account switcher: add + switch', async () => {
  await A.click('.me-card');
  await A.click('.status-menu button:has-text("Switch accounts")');
  await A.click('.acct-menu button:has-text("Add an account")');
  await A.waitForSelector('form input[autocomplete="username"]');
  await A.fill('input[autocomplete="username"]', 'buddy' + sfx);
  await A.fill('input[type="password"]', 'password123');
  await A.click('form .btn.primary, form button[type=submit]');
  await A.waitForSelector('.app');
  await A.waitForTimeout(600);
  const n = await A.evaluate(() => JSON.parse(localStorage.getItem('suspense.accounts') || '[]').length);
  if (n < 2) throw new Error('accounts saved: ' + n);
  await A.click('.me-card');
  await A.click('.status-menu button:has-text("Switch accounts")');
  await A.click('.acct-menu button:has-text("Prof")');
  await A.waitForSelector('.app');
  await A.waitForTimeout(600);
  const who = await A.evaluate(() => import('/js/state.js').then(m => m.S.me.name));
  if (who !== 'prof' + sfx) throw new Error('now ' + who);
});

await api(ua.token, 'DELETE', `/servers/${srv.id}`).catch(() => {});
ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''));
await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
