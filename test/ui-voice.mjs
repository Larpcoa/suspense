// Headless walkthrough of voice: stage channels, moderator controls, channel
// status, soundboard, activities, push-to-talk and the demo voice rooms.
// Usage: node test/ui-voice.mjs [baseUrl] [shotDir]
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


const ua = await register('vox' + sfx, 'Vox');
const ub = await register('pip' + sfx, 'Pip');
const srv = await api(ua.token, 'POST', '/servers', { name: 'Voice ' + sfx });
const inv = await api(ua.token, 'POST', `/servers/${srv.id}/invites`, {});
await api(ub.token, 'POST', `/invites/${inv.code}`);
const lounge = srv.channels.find(c => c.kind === 'voice');
const back = await api(ua.token, 'POST', `/servers/${srv.id}/channels`, { name: 'Back room', kind: 'voice' });
const A = await page('A');
const B = await page('B');
await login(A, ua.token);
await login(B, ub.token);
await A.goto(`${BASE}/s/${srv.id}/${srv.channels.find(c => c.kind === 'text').id}`);
await B.goto(`${BASE}/s/${srv.id}/${srv.channels.find(c => c.kind === 'text').id}`);
await A.waitForSelector('.compose-bar textarea');
await B.waitForSelector('.compose-bar textarea');
const vu = (p, name) => p.locator(`.voice-user:has-text("${name}")`);

await step('create a stage channel from the kind picker', async () => {
  await A.click('.side-head');
  await A.click('.menu button:has-text("Create channel")');
  await A.click('.kind-pick .kind:has-text("Stage")');
  await A.fill('.modal input.input', 'Town hall');
  await A.click('.modal button[type=submit]');
  await A.waitForSelector('.chan:has-text("Town hall")');
  await B.waitForSelector('.chan:has-text("Town hall")');
});

await step('mod joins a stage as speaker, member as audience', async () => {
  await A.click('.chan:has-text("Town hall")');
  await A.waitForSelector('.speaker[data-cid]');
  await B.click('.chan:has-text("Town hall")');
  await B.waitForSelector('.stage-bar button:has-text("Request to speak")');
  await A.waitForSelector('.aud:has-text("Pip")');
});

await step('raise hand, mod invites to speak', async () => {
  await B.click('.stage-bar button:has-text("Request to speak")');
  await A.waitForSelector('.requests .req:has-text("Pip")');
  await A.waitForSelector('.voice-user:has-text("Pip") .handf');
  await A.click('.requests .req:has-text("Pip") button:has-text("Invite")');
  await B.waitForSelector('.stage-bar button:has-text("Move to audience")');
  await A.waitForSelector('.speaker:has-text("Pip")');
});
await shot(A, 'v1-stage');

await step('switching voice channels keeps you connected', async () => {
  await A.click(`.chan[data-ch="${lounge.id}"]`);
  await A.waitForSelector('.call-panel:has-text("Voice connected")');
  await A.waitForTimeout(800);
  await A.click(`.chan[data-ch="${back.id}"]`);
  await A.waitForTimeout(1500);
  await A.waitForSelector('.call-panel:has-text("Back room")');
  await A.waitForSelector('.stage-bar .hang');
  await A.click(`.chan[data-ch="${lounge.id}"]`);
  await A.waitForSelector('.call-panel:has-text("Lounge")');
});

await step('both in a call connect peer to peer', async () => {
  await B.click(`.chan[data-ch="${lounge.id}"]`);
  await A.waitForSelector('.tile[data-kind="cam"]:has-text("Pip")');
  await B.waitForSelector('.call-panel b:has-text("Voice connected")', { timeout: 15000 });
});

await step('server mute from the voice user menu', async () => {
  await vu(A, 'Pip').click();
  await A.click('.vu-menu button:has-text("Server mute")');
  await A.waitForSelector('.voice-user:has-text("Pip") .icon.forced');
  await B.waitForSelector('.stage-bar [data-mic].off');
  await B.click('.stage-bar [data-mic]');
  await B.waitForSelector('.toast:has-text("moderator")');
  await vu(A, 'Pip').click();
  await A.click('.vu-menu button:has-text("Server unmute")');
  await A.waitForFunction(() => !document.querySelector('.voice-user .icon.forced'));
});

await step('move a member to another channel', async () => {
  await vu(A, 'Pip').click();
  await A.click('.vu-menu button:has-text("Move to")');
  await A.click('.menu button:has-text("Back room")');
  await B.waitForSelector('.call-panel:has-text("Back room")', { timeout: 10000 });
  await B.click(`.chan[data-ch="${lounge.id}"]`);
  await B.waitForSelector('.call-panel:has-text("Lounge")');
});

await step('set a channel status', async () => {
  await A.click('.vstatus');
  await A.fill('.vstatus-pop input', 'shipping batch 3');
  await A.press('.vstatus-pop input', 'Enter');
  await B.waitForSelector('.chan small.vst:has-text("shipping batch 3")');
});

await step('soundboard plays for the room', async () => {
  await A.click('.stage-bar button[title="Soundboard"]');
  await A.click('.snd:has-text("tada")');
  await B.waitForSelector('.sfx', { timeout: 5000 });
  await A.keyboard.press('Escape');
});

await step('play Four in a Row to a win', async () => {
  await A.click('.stage-bar button[title="Activities"]');
  await A.click('.act-card:has-text("Four in a Row")');
  await B.waitForSelector('.four-status button:has-text("Play")');
  await B.click('.four-status button:has-text("Play")');
  for (const [p, col] of [[A, 0], [B, 1], [A, 0], [B, 1], [A, 0], [B, 1], [A, 0]]) {
    await p.waitForSelector('.four.mine');
    await p.click(`.four .col >> nth=${col}`);
  }
  await B.waitForSelector('.four-status b:has-text("Vox wins")');
  await A.waitForSelector('.disc.win');
});
await shot(B, 'v2-four');

await step('sketch syncs strokes', async () => {
  await A.click('.act-head button[title="End activity"]');
  await A.click('.stage-bar button[title="Activities"]');
  await A.click('.act-card:has-text("Sketch")');
  await B.waitForSelector('canvas.sketch');
  const bb = await A.locator('canvas.sketch').boundingBox();
  await A.mouse.move(bb.x + 40, bb.y + 40); await A.mouse.down();
  for (let i = 0; i < 15; i++) await A.mouse.move(bb.x + 40 + i * 15, bb.y + 40 + i * 6);
  await A.mouse.up();
  await B.waitForFunction(() => { const c = document.querySelector('canvas.sketch'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4) if (d[i]) return true; return false; });
});

await step('spotlight a tile', async () => {
  await A.click('.act-head button[title="End activity"]');
  await A.waitForSelector('.tile[data-kind="cam"]:has-text("Pip")');
  await A.hover('.tile[data-kind="cam"]:has-text("Pip")');
  await A.click('.tile[data-kind="cam"]:has-text("Pip") .tile-acts button[title="Focus"]');
  await A.waitForSelector('.stage-main .tile:has-text("Pip")');
});

await step('push to talk', async () => {
  await B.click('.me-bar button[title="Settings"], .me button[title="Settings"]').catch(() => B.click('button[title="Settings"]'));
  await B.click('[data-tab="voice"]');
  await B.click('.seg button:has-text("Push to talk")');
  await B.waitForSelector('.ptt-box.open .keycap');
  await B.click('.modal-foot button:has-text("Done")');
  await B.waitForSelector('.ptt-hint');
  await B.keyboard.down('Backquote');
  await B.waitForSelector('.ptt-hint.down');
  await B.keyboard.up('Backquote');
  await B.waitForSelector('.ptt-hint:not(.down)');
});

await step('guest demo: stage audience with raised hands', async () => {
  const G = await page('G');
  await G.goto(BASE);
  await G.waitForSelector('.rail-item[data-sid]');
  await G.click('.rail-item[data-sid] .rail-btn');
  await G.click('.chan:has-text("Town hall")');
  await G.waitForSelector('.requests .req');
  await G.waitForSelector('.aud .hand-badge');
});

await api(ua.token, 'DELETE', `/servers/${srv.id}`).catch(() => {});
ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''));
await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
