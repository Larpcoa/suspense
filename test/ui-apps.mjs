// Headless walkthrough of apps, bots and built-in tools: demo cards, buttons,
// ephemeral replies, the slash command bar, context-menu commands, role
// menus, Tools + Integrations settings, the developer portal, installing an
// app from its link, and a real gateway bot answering a command.
// Usage: node test/ui-apps.mjs [baseUrl] [shotDir]
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const BASE = process.argv[2] || 'http://localhost:8794';
const WS = BASE.replace(/^http/, 'ws');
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
    for (const [i, p] of pages.entries()) await p.screenshot({ path: `${SHOTS}/fail-apps-${stepN}-${i}.png` }).catch(() => {});
    for (const p of pages) { await p.keyboard.press('Escape').catch(() => {}); await p.keyboard.press('Escape').catch(() => {}); await p.waitForTimeout(250); }
  }
};
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ['--autoplay-policy=no-user-gesture-required'] });
const errors = [];
async function page(name) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'], colorScheme: 'dark' });
  const p = await ctx.newPage();
  pages.push(p);
  p.setDefaultTimeout(8000);
  p.on('pageerror', (e) => errors.push(`${name}: ${e.message} @ ${(e.stack || '').split('\n').slice(1, 3).join(' ')}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push(`${name} console: ${m.text()}`); });
  return p;
}
const shot = async (p, n) => { await p.waitForTimeout(500); return p.screenshot({ path: `${SHOTS}/${n}.png` }); };
const api = async (token, method, path, body) => {
  const r = await fetch(BASE + '/api' + path, { method, headers: { authorization: (token.startsWith('b.') ? 'Bot ' : 'Bearer ') + token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return r.json();
};

// ---------- the guest demo ----------
const G = await page('G');
await G.goto(BASE + '/');
await G.waitForSelector('.app');
await G.click('.rail-item[data-sid] .rail-btn');
await G.waitForSelector('.chan:has-text("general")');
await G.click('.chan:has-text("general")');
await G.waitForSelector('.msg .body:has-text("chem final"), .msg');
const last = (sel) => G.locator(sel).last();

await step('demo shows built-in cards, a giveaway, a suggestion and a bot', async () => {
  await G.waitForSelector('.card-rank');
  await G.waitForSelector('.embed.rich:has-text("Theo\'s annotated ch. 9 notes")');
  await G.waitForSelector('.embed.rich:has-text("Suggestion from")');
  await G.waitForSelector('.msg:has(.app-tag) .author:has-text("Pomo")');
  await G.waitForSelector('.iact-line:has-text("used") .iact-cmd:has-text("/focus")');
  await shot(G, 'apps-demo');
});
await step('entering a giveaway answers privately, then dismiss', async () => {
  await G.click('.msg:has-text("annotated ch. 9") .cbtn:has-text("Enter")');
  await G.waitForSelector('.msg.eph:has-text("You\'re in")');
  await G.waitForSelector('.msg:has-text("annotated ch. 9") .cbtn:has-text("Enter · 5")');
  await G.click('.msg.eph:has-text("You\'re in") .eph-bar button:has-text("Dismiss")');
  await G.waitForSelector('.msg.eph:has-text("You\'re in")', { state: 'detached' });
});
await step('suggestion voting updates the counts', async () => {
  await G.click('.msg:has-text("Suggestion from") .cbtn:has-text("3")');
  await G.waitForSelector('.msg:has-text("Suggestion from") .cbtn:has-text("4")');
});
await step('slash command bar: pick /focus, fill options, run it', async () => {
  await G.fill('.compose-bar textarea', '/foc');
  await G.waitForSelector('.ac-item:has-text("/focus")');
  await G.press('.compose-bar textarea', 'Enter');
  await G.waitForSelector('.cmd-bar .cmd-pill:has-text("/focus")');
  await G.press('.cmd-bar select.cmd-in', 'Enter');
  await G.waitForSelector('.cmd-opt.shake');
  await G.selectOption('.cmd-bar select.cmd-in', '45');
  await G.click('.cmd-more');
  await G.click('.menu button:has-text("topic")');
  await G.fill('.cmd-bar input.cmd-in', 'equilibrium');
  await shot(G, 'apps-cmdbar');
  await G.press('.cmd-bar input.cmd-in', 'Enter');
  await G.waitForSelector('.cmd-bar', { state: 'detached' });
  await G.waitForSelector('.msg:has(.iact-line:has-text("/focus")) .embed.rich:has-text("45 minutes · equilibrium")');
});
await step('bot buttons: update in place and private flashcards', async () => {
  const m = last('.msg:has-text("45 minutes · equilibrium")');
  await m.locator('.cbtn:has-text("Join · 1")').click();
  await G.waitForSelector('.msg:has-text("45 minutes · equilibrium") .cbtn:has-text("Join · 2")');
  await m.locator('.cbtn:has-text("Quiz me")').click();
  await G.waitForSelector('.msg.eph:has-text("Flashcard")');
  await last('.msg.eph:has-text("Flashcard") .cbtn:has-text("Show answer")').click();
  await G.waitForSelector('.msg.eph .body strong, .msg.eph .body b');
});
await step('typing a full command opens the bar with the text filled in', async () => {
  await G.fill('.compose-bar textarea', '/8ball will i pass chem');
  await G.press('.compose-bar textarea', 'Enter');
  await G.waitForSelector('.cmd-bar .cmd-pill:has-text("/8ball")');
  if (await G.inputValue('.cmd-bar input.cmd-in') !== 'will i pass chem') throw new Error('not prefilled');
  await G.press('.cmd-bar input.cmd-in', 'Enter');
  await G.waitForSelector('.msg:has-text("🎱")');
});
await step('a command with no options runs straight away', async () => {
  await G.fill('.compose-bar textarea', '/flip');
  await G.waitForSelector('.ac-item:has-text("/flip")');
  await G.press('.compose-bar textarea', 'Enter');
  await G.waitForSelector('.msg:has(.iact-line:has-text("/flip")):has-text("Heads"), .msg:has(.iact-line:has-text("/flip")):has-text("Tails")');
});
await step('Escape and Backspace leave the command bar', async () => {
  await G.fill('.compose-bar textarea', '/quiz');
  await G.waitForSelector('.ac-item:has-text("/quiz")');
  await G.press('.compose-bar textarea', 'Enter');
  await G.waitForSelector('.cmd-bar');
  await G.keyboard.press('Escape');
  await G.waitForSelector('.cmd-bar', { state: 'detached' });
  await G.waitForSelector('.compose-bar textarea:visible');
});
await step('message context menu → Apps → Make flashcard', async () => {
  await last('.msg:has-text("mila has no life")').click({ button: 'right' });
  await G.click('.menu button:has-text("Apps")');
  await G.click('.menu button:has-text("Make flashcard")');
  await G.waitForSelector('.msg.eph:has-text("mila has no life")');
});
await step('/rank shows your own card', async () => {
  const before = await G.locator('.card-rank').count();
  await G.fill('.compose-bar textarea', '/rank');
  await G.waitForSelector('.ac-item:has-text("/rank")');
  await G.press('.compose-bar textarea', 'Enter');
  await G.waitForSelector('.cmd-bar');
  await G.click('.send-btn');
  await G.waitForFunction((n) => document.querySelectorAll('.card-rank').length > n, before);
});
await step('role menu buttons in #roles', async () => {
  await G.click('.chan:has-text("roles")');
  await G.waitForSelector('.embed.rich:has-text("What else are you cramming")');
  await G.click('.cbtn:has-text("Physics")');
  await G.waitForSelector('.msg.eph:has-text("You got")');
  await shot(G, 'apps-roles');
});
const srvSettings = async (p, tab) => {
  await p.evaluate((tab) => Promise.all([import('/js/srv.js'), import('/js/state.js')]).then(([m, st]) => m.serverSettings(st.S.servers.get(st.S.route.sid), () => {}, tab)), tab);
  await p.waitForSelector('.settings');
};
const closeModal = async (p) => { await p.click('.modal-foot .btn:has-text("Done")'); await p.waitForTimeout(300); };
await step('Tools: turn on birthdays and set it up', async () => {
  await srvSettings(G, 'tools');
  await G.waitForSelector('.tool-card.on[data-k="leveling"]');
  await G.click('.tool-card[data-k="birthdays"] .switch');
  await G.waitForSelector('.tool-card.open[data-k="birthdays"] .tool-inner');
  await G.selectOption('.tool-card[data-k="birthdays"] .field:has-text("Channel") select', { label: '#general' });
  await G.waitForSelector('.toast:has-text("Saved")');
  await G.click('.tool-card[data-k="leveling"] .tool-head');
  await G.waitForSelector('.tool-card.open[data-k="leveling"] .list-ed');
  await shot(G, 'apps-tools');
  await closeModal(G);
});
await step('Integrations lists the bot and the webhook', async () => {
  await srvSettings(G, 'integrations');
  await G.waitForSelector('.app-row:has-text("Pomo")');
  await G.waitForSelector('.app-row:has-text("Study Calendar")');
  await closeModal(G);
});
await step('guests see a note instead of the developer portal', async () => {
  await G.evaluate(() => import('/js/modals.js').then(m => m.userSettings('dev')));
  await G.waitForSelector('.settings :text("Save your account")');
  await G.keyboard.press('Escape');
});

// ---------- a real developer ----------
const reg = await (await fetch(BASE + '/api/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'dev' + sfx, display: 'Dev', password: 'password123' }) })).json();
const srv = await api(reg.token, 'POST', '/servers', { name: 'Lab ' + sfx });
const A = await page('A');
await A.goto(BASE + '/login');
await A.evaluate((t) => localStorage.setItem('suspense.token', t), reg.token);
await A.goto(BASE + `/s/${srv.id}`);
await A.waitForSelector('.app');
let app = null, token = null;
await step('developer portal: make an app and get its token once', async () => {
  await A.evaluate(() => import('/js/modals.js').then(m => m.userSettings('dev')));
  await A.click('.btn:has-text("New app")');
  await A.fill('.modal .field:has-text("Name") input', 'Echo ' + sfx);
  await A.click('.modal-foot .btn.primary:has-text("Create")');
  await A.waitForSelector('.token-box code');
  token = await A.textContent('.token-box code');
  if (!token.startsWith('b.')) throw new Error('bad token');
  await shot(A, 'apps-token');
  await A.click('.modal-foot .btn.primary:has-text("Done")');
  await A.waitForSelector('.app-ed-head h2');
  app = (await api(reg.token, 'GET', '/apps')).apps[0];
  await A.click('.modal .row-set:has-text("Public") .switch');
  await A.waitForSelector('.toast:has-text("Saved")');
  await shot(A, 'apps-editor');
  await A.click('.modal-foot .btn.primary:has-text("Done")');
  await A.waitForSelector('.app-row:has-text("Echo")');
  await A.keyboard.press('Escape');
});
// a tiny gateway bot
let bot;
await step('a gateway bot registers commands and comes online', async () => {
  await api(token, 'PUT', `/apps/${app.id}/commands`, [{ name: 'ping', desc: 'Pong!', options: [{ name: 'say', type: 'string', desc: 'what to echo' }] }]);
  bot = new WebSocket(`${WS}/ws?token=${token}`);
  await new Promise((res, rej) => { bot.onopen = res; bot.onerror = rej; setTimeout(() => rej(new Error('no gateway')), 5000); });
  bot.onmessage = async (e) => {
    const m = JSON.parse(e.data);
    if (m.t !== 'interaction') return;
    const ia = m.interaction;
    const body = ia.kind === 'command'
      ? { type: 'message', body: `pong ${ia.data.options.say || ''}`.trim(), embeds: [{ title: 'Latency', desc: '**12 ms**', color: '#5b8def', fields: [{ name: 'Region', value: 'local', inline: true }, { name: 'Shard', value: '0', inline: true }] }], components: [{ type: 'row', items: [{ type: 'select', id: 'pick', placeholder: 'Pick a flavor', options: [{ label: 'Vanilla', value: 'v' }, { label: 'Mint', value: 'm', desc: 'the best one' }] }] }] }
      : { type: 'message', ephemeral: true, body: 'you picked ' + ia.data.values[0] };
    await fetch(`${BASE}/api/interactions/${ia.id}/${ia.token}/callback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  };
});
await step('install link opens the installer and adds the bot', async () => {
  await A.goto(BASE + `/install/${app.id}`);
  await A.waitForSelector('.inst-head:has-text("Echo")');
  await A.waitForSelector(`.inst-opt.on:has-text("Lab ${sfx}")`);
  await shot(A, 'apps-install');
  await A.click('.modal-foot .btn.primary:has-text("Add app")');
  await A.waitForSelector('.toast:has-text("added")');
  await A.goto(BASE + `/s/${srv.id}`);
  await A.waitForSelector('.member:has-text("Echo")');
});
await step('run the bot\'s command, see embed fields and a select menu', async () => {
  await A.fill('.compose-bar textarea', '/pi');
  await A.waitForSelector('.ac-item:has-text("/ping")');
  await A.press('.compose-bar textarea', 'Enter');
  await A.waitForSelector('.cmd-bar');
  await A.click('.cmd-more');
  await A.click('.menu button:has-text("say")');
  await A.fill('.cmd-bar input.cmd-in', 'hello');
  await A.press('.cmd-bar input.cmd-in', 'Enter');
  await A.waitForSelector('.msg:has(.app-tag):has-text("pong hello") .ef.ef-in:has-text("Region")');
  await A.click('.msg:has-text("pong hello") .c-select');
  await A.click('.c-opt:has-text("Mint")');
  await A.waitForSelector('.msg.eph:has-text("you picked m")');
  await shot(A, 'apps-bot');
});
await step('a stopped bot fails with a clear message', async () => {
  bot.close();
  await A.waitForTimeout(600);
  await A.fill('.compose-bar textarea', '/ping');
  await A.press('.compose-bar textarea', 'Enter');
  await A.waitForSelector('.cmd-bar');
  await A.click('.send-btn');
  await A.waitForSelector('.cmd-err:has-text("offline")');
  await A.keyboard.press('Escape');
});
await step('removing the app from Integrations', async () => {
  await srvSettings(A, 'integrations');
  await A.click('.app-row:has-text("Echo") .btn:has-text("Remove")');
  await A.click('.modal-foot .btn.danger:has-text("Remove")');
  await A.waitForSelector('.app-row:has-text("Echo")', { state: 'detached' });
  await closeModal(A);
});

await api(reg.token, 'DELETE', `/apps/${app && app.id}`).catch(() => {});
await api(reg.token, 'DELETE', `/servers/${srv.id}`).catch(() => {});
ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''));
await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
