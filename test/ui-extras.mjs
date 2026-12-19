// Headless walkthrough of the extras: stories, chat themes, live location,
// check-ins, effects, canvases, quick replies, labels and away replies.
// Usage: node test/ui-extras.mjs [baseUrl] [shotDir]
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
    for (const [i, p] of pages.entries()) await p.screenshot({ path: `${SHOTS}/extras-fail-${stepN}-${i}.png` }).catch(() => {});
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


const G = await page('G');
await step('guest sees friends\' stories in the DM sidebar', async () => {
  await G.goto(BASE);
  await G.waitForSelector('.app');
  await G.waitForSelector('.story-strip .story-bubble.new', { timeout: 15000 });
  const n = await G.locator('.story-strip .story-bubble').count();
  if (n < 4) throw new Error('only ' + n + ' bubbles');
  await shot(G, 'x01-stories');
});
await step('story viewer plays, reacts, moves on', async () => {
  await G.click('.story-bubble.new >> nth=0');
  await G.waitForSelector('.sv .sv-bar');
  await G.waitForSelector('.sv-text, .sv-stage img');
  await shot(G, 'x02-viewer');
  await G.click('.sv-reacts button >> nth=0');
  await G.waitForSelector('.toast:has-text("Sent")');
  await G.keyboard.press('ArrowRight');
  await G.waitForTimeout(300);
  await G.keyboard.press('Escape');
  await G.waitForSelector('.sv-wrap', { state: 'detached' });
});
await step('post a text story', async () => {
  await G.click('.story-bubble.me');
  await G.waitForSelector('.story-text');
  await G.fill('.story-text', 'testing my story');
  await G.click('.story-swatches button[title=ocean]');
  await shot(G, 'x03-compose');
  await G.click('.modal-foot .btn.primary:has-text("Share")');
  await G.waitForSelector('.story-bubble.me.has');
  await G.click('.story-bubble.me');
  await G.waitForSelector('.sv-text:has-text("testing my story")');
  await G.waitForSelector('.sv-views');
  await G.keyboard.press('Escape');
});
await step('Mila DM shows theme, live location and a check-in', async () => {
  await G.click('.dm-row:has-text("Mila")');
  await G.waitForSelector('.chat[data-chat-theme="dusk"]');
  await G.waitForSelector('.loc-card .loc-dot.live');
  await G.waitForSelector('.checkin.done');
  await G.waitForSelector('.label-dots i');
  await shot(G, 'x04-mila');
});
await step('slash effect sends with confetti', async () => {
  await G.fill(ta, '/conf');
  await G.waitForSelector('.ac :text("/confetti")');
  await G.fill(ta, '/confetti we did it');
  await G.press(ta, 'Enter');
  await G.waitForSelector('.msg .body:has-text("we did it")');
  await G.waitForSelector('canvas.fx-canvas', { timeout: 3000 });
  await shot(G, 'x05-confetti');
});
await step('effect from the + menu shows a chip', async () => {
  await G.click('.compose-bar > .icon-btn[title=More]');
  await G.click('.menu :text("Send with effect")');
  await G.click('.menu :text("Slam")');
  await G.waitForSelector('.fx-chip:has-text("Slam")');
  await send(G, 'boom');
  await G.waitForSelector('.msg.fx-slam');
  if (await G.locator('.fx-chip').isVisible()) throw new Error('chip stayed');
});
await step('change the chat theme', async () => {
  await G.click('.main-head .icon-btn[title=More]');
  await G.click('.menu :text("Chat theme")');
  await G.click('.theme-sw[data-t="ocean"]');
  await G.waitForSelector('.chat[data-chat-theme="ocean"]');
  await G.waitForSelector('.msg:has-text("changed the chat theme to") b:has-text("Ocean")');
});
await step('start and finish a check-in', async () => {
  await G.click('.compose-bar > .icon-btn[title=More]');
  await G.click('.menu :text("Check in")');
  await G.fill('.modal input[placeholder="Walking home from practice"]', 'bus home');
  await G.click('.modal .btn.primary:has-text("Start")');
  await G.waitForSelector('.checkin.active:has-text("bus home")');
  await shot(G, 'x06-checkin');
  await G.click('.checkin.active button:has-text("I\'m safe")');
  await G.waitForSelector('.checkin.done:has-text("checked in safely")');
});
await step('share location (one pin)', async () => {
  await G.context().grantPermissions(['geolocation']);
  await G.context().setGeolocation({ latitude: 37.3318, longitude: -121.8916 });
  await G.click('.compose-bar > .icon-btn[title=More]');
  await G.click('.menu :text("Share location")');
  await G.click('.choice:has-text("Send where I am")');
  await G.waitForFunction(() => document.querySelectorAll('.loc-card').length >= 2);
});
await step('quick reply from slash autocomplete', async () => {
  await G.fill(ta, '/om');
  await G.waitForSelector('.ac :text("/omw")');
  await G.press(ta, 'Tab');
  const v = await G.inputValue(ta);
  if (v !== 'on my way, 10 min') throw new Error('got ' + v);
  await G.fill(ta, '');
});
await step('group canvas with checklist', async () => {
  await G.click('.dm-row:has-text("night owls")');
  await G.waitForSelector('.chat[data-chat-theme="grape"]');
  await G.click('.main-head .icon-btn[title=More]');
  await G.click('.menu :text("Canvas")');
  await G.waitForSelector('.canvas-view .md-h:has-text("4am quiz plan")');
  await shot(G, 'x07-canvas');
  await G.click('.canvas-check:has-text("mila") input');
  await G.waitForSelector('.canvas-status:has-text("Edited by")', { timeout: 6000 });
  await G.click('.canvas-top .btn:has-text("Edit")');
  await G.fill('.canvas-edit', '# 4am quiz plan\n- [x] done');
  await G.waitForTimeout(1500);
  await G.click('.canvas-top .btn:has-text("Done")');
  await G.waitForSelector('.canvas-check.done:has-text("done")');
  await G.keyboard.press('Escape');
});
await step('labels filter the DM list', async () => {
  await G.waitForSelector('.label-filter button:has-text("Study")');
  await G.click('.label-filter button:has-text("Study")');
  await G.waitForFunction(() => document.querySelectorAll('.dm-row').length === 1);
  await G.click('.label-filter button:has-text("All")');
  await G.waitForFunction(() => document.querySelectorAll('.dm-row').length > 1);
});
await step('Chats settings: quick replies, away message, labels', async () => {
  await G.evaluate(() => import('/js/modals.js').then(m => m.userSettings('chats')));
  await G.waitForSelector('.qr-row code:has-text("/omw")');
  await G.fill('.qr-add input >> nth=0', 'gn');
  await G.fill('.qr-add input >> nth=1', 'good night');
  await G.click('.qr-add .btn');
  await G.waitForSelector('.qr-row code:has-text("/gn")');
  await G.click('.row-set:has-text("Reply automatically") .switch');
  await G.fill('textarea[placeholder^="Away for the weekend"]', 'asleep');
  await G.waitForTimeout(900);
  await shot(G, 'x08-chats-settings');
  const p = await G.evaluate(() => fetch('/api/me', { headers: { authorization: 'Bearer ' + localStorage.getItem('suspense.token') } }).then(r => r.json()).then(d => d.prefs || d.me.prefs));
  const away = JSON.parse((p && p.away) || '{}');
  if (!away.on || away.text !== 'asleep') throw new Error('away not saved: ' + JSON.stringify(p && p.away));
  await G.keyboard.press('Escape');
});
await step('catch up in a server channel', async () => {
  await G.click('.rail-item[data-sid] .rail-btn');
  await G.waitForSelector('.msg');
  await G.click('.main-head .icon-btn[title=More]');
  await G.click('.menu :text("Catch up")');
  await G.waitForSelector('.recap-body ul li, .recap-body p', { timeout: 30000 });
  await shot(G, 'x09-recap');
  await G.keyboard.press('Escape');
});

ok(!errors.length, 'no page errors' + (errors.length ? ': ' + errors.slice(0, 4).join(' || ') : ''));
await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
