// Headless UI walkthrough with two users. Usage: node test/ui.mjs [baseUrl] [shotDir]
// Uses chromium headless shell only (never opens a window).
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

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});
const errors = [];
async function page(name, viewport = { width: 1440, height: 900 }) {
  const ctx = await browser.newContext({ viewport, permissions: ['microphone', 'camera'], colorScheme: 'dark' });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push(`${name} console: ${m.text()}`); });
  return p;
}
const shot = async (p, n) => { await p.waitForTimeout(450); return p.screenshot({ path: `${SHOTS}/${n}.png` }); };

// a fresh visitor lands straight in the app as a guest, with a demo server
const G = await page('G');
await G.goto(BASE);
await G.waitForSelector('.app');
await G.waitForSelector('.rail-item[data-sid]');
await G.click('.rail-item[data-sid] .rail-btn');
await G.waitForSelector('.msg .body:has-text("chem final")');
ok(true, 'visitor skips sign-in and sees the demo server');
await shot(G, '00-guest');
await G.close();

const A = await page('A');
await A.goto(BASE + '/login');
await A.waitForSelector('.auth form');
await shot(A, '01-signup');
await A.fill('input[autocomplete=username]', 'maya' + sfx);
await A.fill('input[autocomplete=nickname]', 'Maya');
await A.fill('input[type=password]', 'password123');
await A.click('button[type=submit]');
await A.waitForSelector('.app');
await A.goto(BASE + '/');
await A.waitForSelector('.friends');
ok(true, 'A signs up and lands in app');
await shot(A, '02-home');

// create server
await A.click('.rail-btn.ghost');
await A.click('.menu button:has-text("Create a server")');
await A.fill('.modal input[name=name]', 'Night Shift');
await A.click('.modal button[type=submit]');
await A.waitForSelector('.side-head:has-text("Night Shift")');
ok(true, 'A creates a server');
await A.waitForSelector('.chat-start');
// invite link
await A.click('.side-head');
await A.click('.menu button:has-text("Invite people")');
const link = await A.inputValue('.modal .invite-row input');
ok(/\/invite\/[A-Za-z0-9]{8}$/.test(link), 'invite link generated');
await A.keyboard.press('Escape');

// B opens the invite link with no account: becomes a guest, accepts, then saves the account
const B = await page('B');
await B.goto(link.replace(/^https?:\/\/[^/]+/, BASE));
await B.waitForSelector('.invite-card');
await shot(B, '03-invite');
await B.click('.invite-card .btn.primary');
await B.waitForSelector('.side-head:has-text("Night Shift")');
ok(true, 'B (guest) accepts invite and lands in server');
await B.click('.me-panel button[title=Settings]');
await B.waitForSelector('.settings h2:has-text("Profile")');
await B.click('.settings nav button:has-text("Account")');
await B.fill('.settings input[autocomplete=username]', 'jonah' + sfx);
await B.fill('.settings .pane input:not([type=password]):not([autocomplete])', 'Jonah');
await B.fill('.settings input[type=password]', 'password123');
await B.click('.settings .btn.primary:has-text("Save")');
await B.waitForSelector('.settings h2:has-text("Account")');
ok(true, 'guest saves a real account');
await B.keyboard.press('Escape');
await B.waitForSelector('.me-card b:has-text("Jonah")');

// messaging
await A.waitForSelector('.sys:has-text("Jonah")');
ok(true, 'A sees B join message');
const ta = '.compose-bar textarea';
await A.fill(ta, 'yo **welcome** :fire: check `npm run dev` and ||spoiler||');
await A.press(ta, 'Enter');
await B.waitForSelector('.msg .body:has-text("welcome")');
const html = await B.innerHTML('.msg:has-text("welcome") .body');
ok(html.includes('<strong>welcome</strong>') && html.includes('🔥') && html.includes('<code>') && html.includes('spoiler'), 'markdown + :shortcode: render for B');
await B.fill(ta, '@maya' + sfx);
await B.waitForSelector('.ac-item');
ok(true, 'mention autocomplete pops up');
await B.press(ta, 'Tab');
await B.type(ta, 'hey');
await B.press(ta, 'Enter');
await A.waitForSelector('.msg.mention');
ok(true, 'A sees highlighted mention');
for (const t of ['two', 'three', 'four']) { await B.fill(ta, t); await B.press(ta, 'Enter'); }
await A.waitForSelector('.msg .body:has-text("four")');
const heads = await A.$$eval('.msg.head', (n) => n.length);
ok(heads <= 3, `consecutive messages are grouped (${heads} headers)`);

// typing indicator
await B.type(ta, 'typing something', { delay: 20 });
await A.waitForSelector('.typing:has-text("Jonah")', { timeout: 5000 }).then(() => ok(true, 'typing indicator shows'), () => ok(false, 'typing indicator shows'));
await B.fill(ta, '');

// reactions
await A.hover('.msg:has-text("four")');
await A.click('.msg:has-text("four") .msg-tools button.quick >> nth=0');
await B.waitForSelector('.msg:has-text("four") .react');
ok(true, 'quick reaction shows for B');

// reply
await B.hover('.msg:has-text("welcome")');
await B.click('.msg:has-text("welcome") .msg-tools button[title=Reply]');
await B.fill(ta, 'replying');
await B.press(ta, 'Enter');
await A.waitForSelector('.msg:has-text("replying") .reply-ref');
ok(true, 'reply reference renders');

// edit via up arrow
await B.click(ta);
await B.press(ta, 'ArrowUp');
await B.waitForSelector('.edit-box textarea');
await B.fill('.edit-box textarea', 'replying (fixed)');
await B.press('.edit-box textarea', 'Enter');
await A.waitForSelector('.msg:has-text("replying (fixed)") .edited');
ok(true, 'edit with up-arrow shows (edited)');

// emoji picker + gif picker
await A.click('.compose-bar button[title=Emoji]');
await A.waitForSelector('.picker .e-grid button');
await shot(A, '04-emoji-picker');
await A.fill('.picker input', 'taco');
await A.click('.picker .e-grid button >> nth=0');
ok((await A.inputValue(ta)).includes('🌮'), 'emoji picker inserts emoji');
await A.fill(ta, '');
await A.click('.compose-bar .gif-btn');
await A.waitForSelector('.picker .gif-cats');
await A.click('.gif-cat:has-text("Trending")');
await A.waitForTimeout(1200);
await shot(A, '05-gif-picker');
await A.keyboard.press('Escape');

// custom emoji
await A.click('.side-head');
await A.click('.menu button:has-text("Custom emoji")');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAOklEQVR42mNgGAWjYBSMglEwCkbBKBgFo2AUjIJRMApGwSgYBaNgFIyCUTAKRsEoGAWjYBSMglEw8AAA3ycQAfqGnF8AAAAASUVORK5CYII=', 'base64');
const [chooser] = await Promise.all([A.waitForEvent('filechooser'), A.click('.emoji-add .prev')]);
await chooser.setFiles({ name: 'party_blob.png', mimeType: 'image/png', buffer: png });
await A.waitForFunction(() => document.querySelector('.emoji-add input').value === 'party_blob');
await A.click('.emoji-add .btn.primary');
await A.waitForSelector('.emoji-admin .e:has-text("party_blob")');
ok(true, 'custom emoji uploaded');
await shot(A, '06-emoji-manager');
await A.keyboard.press('Escape');
await A.fill(ta, 'look :party_blob:');
await A.press(ta, 'Enter');
await B.waitForSelector('.msg .body img.cemoji[alt=":party_blob:"]');
ok(true, 'custom emoji renders for B');
await shot(B, '07-chat');

// file upload via paste-less path (file chooser)
await A.click('.compose-bar button[title="More"]');
const [fc] = await Promise.all([A.waitForEvent('filechooser'), A.click('.menu button:has-text("Upload a file")')]);
await fc.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello from suspense') });
await A.waitForSelector('.tray-item');
await A.waitForFunction(() => !document.querySelector('.tray-item .bar'));
await A.press(ta, 'Enter');
await B.waitForSelector('.att-file a:has-text("notes.txt")');
ok(true, 'file attachment delivered');

// voice
await A.click('.chan:has-text("Lounge")');
await A.waitForSelector('.call-panel');
await B.click('.chan:has-text("Lounge")');
await B.waitForSelector('.call-panel');
const connected = async (p) => p.waitForSelector('.call-panel b:has-text("Voice connected")', { timeout: 15000 }).then(() => true, () => false);
ok(await connected(A) && await connected(B), 'both connect to voice (WebRTC)');
await A.click('.stage-bar button[title="Turn on camera"]');
await B.waitForFunction(() => document.querySelectorAll('.tile video').length >= 1, null, { timeout: 15000 }).then(() => ok(true, 'B receives A\'s camera'), () => ok(false, 'B receives A\'s camera'));
await B.waitForTimeout(1500);
await shot(B, '08-voice');
const speaking = await B.waitForSelector('.tile.speaking', { timeout: 8000 }).then(() => true, () => false);
ok(speaking, 'speaking indicator lights up (fake mic tone)');
await A.click('.stage-bar .hang');
await B.click('.stage-bar .hang');

// DM + ring
await A.click('.chan:has-text("general")');
await A.click('.members .member:has-text("Jonah")');
await A.click('.pop-profile .btn.primary');
await A.waitForURL(/\/dm\//);
await A.fill(ta, 'hey, call?');
await A.press(ta, 'Enter');
await B.waitForSelector('.rail-badge');
ok(true, 'B gets DM badge on the rail');
await A.click('.main-head button[title="Start voice call"]');
await B.waitForSelector('.ring', { timeout: 6000 });
await shot(B, '09-ring');
ok(true, 'B gets ringing call');
await B.click('.ring .round.join');
ok(await connected(B), 'B accepts and connects to DM call');
await B.waitForTimeout(800);
await shot(B, '10-dm-call');
await B.click('.stage-bar .hang');
await A.click('.stage-bar .hang').catch(() => {});

// light theme + mobile
await A.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
await A.click('.rail-item:not(:first-child) .rail-btn:not(.ghost) >> nth=-1');
await A.waitForTimeout(500);
await shot(A, '11-light');
const M = await page('M', { width: 390, height: 844 });
await M.goto(BASE + '/login');
await M.evaluate(() => localStorage.setItem('suspense.hasAccount', '1'));
await M.reload();
await M.fill('input[autocomplete=username]', 'maya' + sfx);
await M.fill('input[type=password]', 'password123');
await M.click('button[type=submit]');
await M.waitForSelector('.app');
await M.goto(BASE + '/');
await M.waitForSelector('.main-head');
await M.waitForTimeout(600);
await shot(M, '12-mobile');
await M.click('.menu-toggle');
await M.waitForTimeout(400);
await shot(M, '13-mobile-drawer');

ok(errors.length === 0, 'no page errors' + (errors.length ? ':\n    ' + errors.slice(0, 8).join('\n    ') : ''));
await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
