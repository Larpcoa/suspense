// Headless walkthrough of encryption in the real client: automatic keys,
// sealed DMs (text, files, edits), safety numbers, disappearing messages,
// view-once photos, linking a new device, recovery keys, verified calls and
// the sign-in options.
// Usage: node test/ui-e2e.mjs [baseUrl] [shotDir]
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
    ok(false, `${name}: ${e.message.split('\n').filter(l => /waiting for|Timeout|Error/.test(l)).slice(0, 2).join(' | ') || e.message.slice(0, 200)}`);
    for (const [i, p] of pages.entries()) await p.screenshot({ path: `${SHOTS}/e2e-fail-${stepN}-${i}.png` }).catch(() => {});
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
  p.setDefaultTimeout(9000);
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
const ta = '.compose-bar textarea';
const send = async (p, text) => { await p.fill(ta, text); await p.press(ta, 'Enter'); };
const nav = (p, path) => p.evaluate((x) => import('/js/app.js').then(m => m.navigate(x)), path);
const keysOf = async (token, id) => (await api(token, 'GET', `/keys/${id}`)).keys[id];

const ua = await register('kit' + sfx, 'Kit');
const ub = await register('rue' + sfx, 'Rue');
const ida = (await api(ua.token, 'GET', '/me')).me.id, idb = (await api(ub.token, 'GET', '/me')).me.id;
await api(ua.token, 'POST', '/friends', { name: 'rue' + sfx });
await api(ub.token, 'POST', '/friends', { name: 'kit' + sfx });
const A = await page('A');
const B = await page('B');

await step('signing in makes and publishes keys on its own', async () => {
  await login(A, ua.token);
  await login(B, ub.token);
  for (let i = 0; i < 40 && !((await keysOf(ua.token, ida)) && (await keysOf(ua.token, idb))); i++) await A.waitForTimeout(250);
  const k = await keysOf(ua.token, ida);
  if (!k || k.ecdh.d || k.sig.d) throw new Error('no public keys');
});

const dm = await api(ua.token, 'POST', '/dms', { name: 'rue' + sfx });
await step('a DM shows it is end-to-end encrypted', async () => {
  await nav(A, '/dm/' + dm.id);
  await nav(B, '/dm/' + dm.id);
  await A.waitForSelector('.main-head .lock-btn.on');
  await B.waitForSelector('.main-head .lock-btn.on');
});

await step('messages arrive readable but the server only has ciphertext', async () => {
  await send(A, 'secret pancakes at **nine**');
  await B.waitForSelector('.msg .body:has-text("secret pancakes at nine")');
  await A.waitForSelector('.msg:not(.pending) .body:has-text("secret pancakes")');
  const h = await api(ub.token, 'GET', `/channels/${dm.id}/messages?limit=5`);
  const m = (h.messages || []).find(x => x.e2e);
  if (!m || m.body !== '' || JSON.stringify(m).includes('pancakes')) throw new Error('server copy is readable');
});
await shot(B, 'e2e-dm');

await step('an encrypted photo is decrypted in the browser', async () => {
  await A.click('.compose-bar button[title="More"]');
  const [fc] = await Promise.all([A.waitForEvent('filechooser'), A.click('.menu button:has-text("Upload a file")')]);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mNk+M9Qz8DAwMDIAAMAG6kCAf4kL0wAAAAASUVORK5CYII=', 'base64');
  await fc.setFiles({ name: 'pancake.png', mimeType: 'image/png', buffer: png });
  await A.waitForSelector('.tray-item');
  await A.waitForFunction(() => !document.querySelector('.tray-item .bar'));
  await A.press(ta, 'Enter');
  await B.waitForSelector('.att-media img[src^="blob:"]');
  const h = await api(ub.token, 'GET', `/channels/${dm.id}/messages?limit=5`);
  const m = (h.messages || []).find(x => x.att && x.att.length);
  const r = await fetch(`${BASE}/f/${m.att[0].id}/x`);
  if (r.headers.get('content-type') !== 'application/octet-stream' || m.att[0].name !== 'encrypted') throw new Error('file stored readable');
});

await step('edits stay encrypted', async () => {
  const msg = A.locator('.msg:has-text("secret pancakes")').last();
  await msg.hover();
  await msg.locator('.msg-tools button[title="Edit"]').click();
  await A.fill('.msg .edit-box textarea, .msg textarea.edit', 'secret waffles at ten');
  await A.keyboard.press('Enter');
  await B.waitForSelector('.msg .body:has-text("secret waffles at ten")');
});

await step('safety numbers match on both sides and can be verified', async () => {
  await A.click('.main-head .lock-btn');
  await A.click('.priv-person');
  await A.waitForSelector('.safety span');
  const na = await A.$$eval('.safety span', els => els.map(e => e.textContent).join(' '));
  await B.click('.main-head .lock-btn');
  await B.click('.priv-person');
  await B.waitForSelector('.safety span');
  const nb = await B.$$eval('.safety span', els => els.map(e => e.textContent).join(' '));
  if (na !== nb || na.split(' ').length !== 12) throw new Error(`${na} vs ${nb}`);
  await shot(A, 'e2e-safety');
  await A.click('.modal button:has-text("Mark as verified")');
  await A.waitForSelector('.main-head .lock-btn.ok');
  await B.keyboard.press('Escape');
});

await step('turning on disappearing messages', async () => {
  await A.click('.main-head .lock-btn');
  await A.selectOption('.priv-pop select', '30');
  await A.keyboard.press('Escape');
  await B.waitForSelector('.sys-msg:has-text("disappear after 30 seconds")');
  await B.waitForSelector('.main-head .ttl-chip:has-text("30s")');
});

await step('view-once photo opens once then is gone', async () => {
  await A.click('.compose-bar button[title="More"]');
  const [fc] = await Promise.all([A.waitForEvent('filechooser'), A.click('.menu button:has-text("Upload a file")')]);
  await fc.setFiles({ name: 'once.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') });
  await A.waitForSelector('.tray-item');
  await A.click('.tray-item button[title="Options"]');
  await A.click('.modal label.check:has-text("View once") input');
  await A.click('.modal button:has-text("Save")');
  await A.waitForSelector('.tray-flags span:has-text("ONCE")');
  await A.waitForFunction(() => !document.querySelector('.tray-item .bar'));
  await A.press(ta, 'Enter');
  await A.waitForSelector('.once.mine:has-text("Not opened yet")');
  await B.click('button.once');
  await B.waitForSelector('.lightbox.once-view img[src^="blob:"]');
  await shot(B, 'e2e-once');
  await B.click('.lightbox.once-view');
  await B.waitForSelector('.once.done:has-text("Opened")');
  await A.waitForSelector('.once.mine:has-text("Opened")');
});

await step('a disappearing message vanishes when its timer ends', async () => {
  await send(A, 'self destructing note');
  await B.waitForSelector('.msg .body:has-text("self destructing note")');
  await B.waitForSelector('.msg:has-text("self destructing note") .flag-ic');
  await B.waitForFunction(() => ![...document.querySelectorAll('.msg .body')].some(e => e.textContent.includes('self destructing note')), null, { timeout: 45000 });
  await A.click('.main-head .lock-btn');
  await A.selectOption('.priv-pop select', '0');
  await A.keyboard.press('Escape');
  await B.waitForSelector('.sys-msg:has-text("turned off disappearing")');
});

await step('a new device is locked until it is linked', async () => {
  const C = await page('C');
  await login(C, ua.token);
  await C.waitForSelector('.e2e-banner');
  await nav(C, '/dm/' + dm.id);
  await C.waitForSelector('.msg .e2e-err');
  await shot(C, 'e2e-locked');
  await C.click('.e2e-banner button');
  await C.click('.choice:has-text("Link from another device")');
  await C.waitForFunction(() => /\d{3} \d{3}/.test(document.querySelector('.link-code')?.textContent || ''));
  const code = (await C.textContent('.link-code')).trim();
  await A.waitForSelector('.modal:has-text("Link a new device?")');
  const shown = (await A.textContent('.modal .link-code')).trim();
  if (code !== shown) throw new Error(`codes differ ${code} ${shown}`);
  await shot(A, 'e2e-link');
  await A.click('.modal button:has-text("Approve")');
  await C.waitForSelector('.e2e-banner', { state: 'detached', timeout: 15000 });
  await C.reload();
  await C.waitForSelector('.app');
  await nav(C, '/dm/' + dm.id);
  await C.waitForSelector('.msg .body:has-text("secret waffles at ten")');
  await C.context().close();
  pages.splice(pages.indexOf(C), 1);
});

let recovery = '';
await step('a recovery key unlocks a device when the others are gone', async () => {
  await A.evaluate(() => import('/js/modals.js').then(m => m.userSettings('privacy')));
  await A.waitForSelector('.settings h3:has-text("Encryption")');
  await A.click('.settings .row-set:has-text("Recovery key") button');
  await A.waitForSelector('.recovery');
  recovery = (await A.textContent('.recovery')).trim();
  await A.click('.modal:has(.recovery) label.check input');
  await A.click('.modal:has(.recovery) button:has-text("Done")');
  await A.waitForSelector('.settings .row-set:has-text("Saved.")');
  await A.keyboard.press('Escape');
  const D = await page('D');
  await login(D, ua.token);
  await D.waitForSelector('.e2e-banner');
  await D.click('.e2e-banner button');
  await D.click('.choice:has-text("recovery key")');
  await D.fill('.modal input.mono', recovery.toLowerCase().replace(/-/g, ' '));
  await D.click('.modal button:has-text("Unlock")');
  await D.waitForSelector('.e2e-banner', { state: 'detached', timeout: 20000 });
  await nav(D, '/dm/' + dm.id);
  await D.waitForSelector('.msg .body:has-text("secret waffles at ten")');
  await D.context().close();
  pages.splice(pages.indexOf(D), 1);
});

await step('a wrong recovery key is refused', async () => {
  const E2 = await page('E');
  await login(E2, ua.token);
  await E2.click('.e2e-banner button');
  await E2.click('.choice:has-text("recovery key")');
  await E2.fill('.modal input.mono', 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE');
  await E2.click('.modal button:has-text("Unlock")');
  await E2.waitForSelector('.modal .err:has-text("didn\'t work")', { timeout: 20000 });
  await E2.context().close();
  pages.splice(pages.indexOf(E2), 1);
});

await step('a call between verified keys shows the lock', async () => {
  const s = await api(ua.token, 'POST', '/servers', { name: 'Calls ' + sfx });
  const inv = await api(ua.token, 'POST', `/servers/${s.id}/invites`, {});
  await api(ub.token, 'POST', `/invites/${inv.code}`);
  const vc = s.channels.find(c => c.kind === 'voice');
  await A.waitForTimeout(600);
  await nav(A, `/s/${s.id}`); await nav(B, `/s/${s.id}`);
  await A.click(`.chan[data-ch="${vc.id}"]`);
  await A.waitForSelector('.call-panel');
  await B.click(`.chan[data-ch="${vc.id}"]`);
  await B.waitForSelector('.call-panel b:has-text("Voice connected")', { timeout: 15000 });
  await A.waitForSelector('.call-panel .call-lock', { timeout: 15000 });
  await B.waitForSelector('.call-panel .call-lock', { timeout: 15000 });
  await shot(A, 'e2e-call');
  await A.click('.call-panel button[title="Disconnect"]');
  await B.click('.call-panel button[title="Disconnect"]');
});

await step('encrypting a server channel', async () => {
  const s = await api(ua.token, 'POST', '/servers', { name: 'Vault ' + sfx });
  const inv = await api(ua.token, 'POST', `/servers/${s.id}/invites`, {});
  await api(ub.token, 'POST', `/invites/${inv.code}`);
  const gen = s.channels.find(c => c.kind === 'text');
  await A.waitForTimeout(600);
  await nav(A, `/s/${s.id}/${gen.id}`); await nav(B, `/s/${s.id}/${gen.id}`);
  await A.click('.main-head .lock-btn');
  await A.click('.priv-pop .switch');
  await A.keyboard.press('Escape');
  await B.waitForSelector('.sys-msg:has-text("turned on end-to-end encryption")');
  await B.waitForSelector('.main-head .lock-btn.on');
  await send(B, 'vault contents');
  await A.waitForSelector('.msg .body:has-text("vault contents")');
  const h = await api(ua.token, 'GET', `/channels/${gen.id}/messages?limit=5`);
  if ((h.messages || []).some(m => m.body.includes('vault'))) throw new Error('readable on server');
});

await step('sign-in screen offers Google and phone', async () => {
  const L = await page('L');
  await L.goto(BASE + '/login');
  await L.waitForSelector('.auth-provider:has-text("Google")');
  await L.waitForSelector('.auth-provider:has-text("phone")');
  await shot(L, 'e2e-login');
  await L.click('.auth-provider:has-text("Google")');
  await L.waitForSelector('.toast:has-text("coming soon")');
  await L.context().close();
  pages.splice(pages.indexOf(L), 1);
});

ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''));
await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
