// Built-in tools, run by the system app "Suspense": join-to-create voice,
// leveling, welcome cards + auto roles, role panels (buttons, menus,
// reactions), tickets, giveaways, starboard, reminders, birthdays, logging,
// counter channels, AFK, tags, auto-replies, sticky messages, suggestions,
// feeds (RSS/Atom), economy, games and translation.
// installTools(proto) wraps the methods it hooks into.
import { json, bad, forbid, missing, newId, timeOf } from './util.js';
import { SYS_APP, SYS_BOT } from './bots.js';

const clean = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const pick = (a) => a[Math.floor(Math.random() * a.length)];
export const TOOLS = ['welcome', 'leveling', 'voicehub', 'tickets', 'starboard', 'logging', 'counters', 'birthdays', 'economy', 'autoreply', 'feeds', 'suggestions', 'fun'];
const ON_BY_DEFAULT = new Set(['fun']);
const xpNeed = (l) => 5 * l * l + 50 * l + 100;
const fmt = (t, vars) => String(t || '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m));
const MODEL_TEXT = '@cf/mistralai/mistral-small-3.1-24b-instruct';

export function parseSpan(t) {
  const s = String(t || '').toLowerCase().replace(/\s+/g, '').replace(/^in/, '');
  const unit = (u) => u.startsWith('w') ? 604800 : u.startsWith('d') ? 86400 : u.startsWith('h') ? 3600 : u.startsWith('mi') || u === 'm' ? 60 : u.startsWith('s') ? 1 : 0;
  let total = 0, any = false;
  for (const x of s.matchAll(/(\d+(?:\.\d+)?)(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|wks?|w)/g)) { total += +x[1] * unit(x[2]); any = true; }
  return any && total > 0 ? Math.round(total) : null;
}

export function migrateTools(sql) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS tools (sid TEXT NOT NULL, k TEXT NOT NULL, cfg TEXT NOT NULL DEFAULT '{}', on_ INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (sid, k));
    CREATE TABLE IF NOT EXISTS xp (sid TEXT NOT NULL, uid TEXT NOT NULL, xp INTEGER NOT NULL DEFAULT 0, lvl INTEGER NOT NULL DEFAULT 0, last INTEGER NOT NULL DEFAULT 0, msgs INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (sid, uid));
    CREATE TABLE IF NOT EXISTS wallet (sid TEXT NOT NULL, uid TEXT NOT NULL, bal INTEGER NOT NULL DEFAULT 0, daily INTEGER NOT NULL DEFAULT 0, work INTEGER NOT NULL DEFAULT 0, streak INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (sid, uid));
    CREATE TABLE IF NOT EXISTS reminders (id TEXT PRIMARY KEY, uid TEXT NOT NULL, ch TEXT NOT NULL, at INTEGER NOT NULL, text TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS afk (uid TEXT PRIMARY KEY, reason TEXT, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS giveaways (id TEXT PRIMARY KEY, sid TEXT NOT NULL, ch TEXT NOT NULL, mid TEXT, prize TEXT NOT NULL, winners INTEGER NOT NULL, ends INTEGER NOT NULL, host TEXT NOT NULL, role TEXT, done INTEGER NOT NULL DEFAULT 0, won TEXT);
    CREATE TABLE IF NOT EXISTS gentries (gid TEXT NOT NULL, uid TEXT NOT NULL, PRIMARY KEY (gid, uid));
    CREATE TABLE IF NOT EXISTS stars (mid TEXT PRIMARY KEY, sid TEXT NOT NULL, post TEXT, n INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS panels (id TEXT PRIMARY KEY, sid TEXT NOT NULL, ch TEXT NOT NULL, mid TEXT, mode TEXT NOT NULL, title TEXT NOT NULL, descr TEXT, roles TEXT NOT NULL, single INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS tickets (ch TEXT PRIMARY KEY, sid TEXT NOT NULL, uid TEXT NOT NULL, n INTEGER NOT NULL, at INTEGER NOT NULL, reason TEXT);
    CREATE TABLE IF NOT EXISTS tempvc (ch TEXT PRIMARY KEY, sid TEXT NOT NULL, owner TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS bdays (uid TEXT PRIMARY KEY, md TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS tags (sid TEXT NOT NULL, name TEXT NOT NULL, body TEXT NOT NULL, by TEXT NOT NULL, uses INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (sid, name));
    CREATE TABLE IF NOT EXISTS stickies (ch TEXT PRIMARY KEY, body TEXT NOT NULL, mid TEXT, by TEXT NOT NULL, at INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS tstate (id TEXT PRIMARY KEY, kind TEXT NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL);
  `);
}

// ---------- command catalog ----------
const O = (name, type, desc, extra = {}) => ({ name, type, desc, required: false, ...extra });
const R = (name, type, desc, extra = {}) => ({ name, type, desc, required: true, ...extra });
const LANGS = ['English', 'Spanish', 'French', 'German', 'Portuguese', 'Italian', 'Dutch', 'Polish', 'Russian', 'Ukrainian', 'Turkish', 'Arabic', 'Hindi', 'Japanese', 'Korean', 'Chinese', 'Vietnamese', 'Indonesian', 'Tagalog', 'Swedish'];
const CATALOG = [
  // always on
  { tool: null, name: 'remind', desc: 'Reminds you later', opts: [R('when', 'string', 'like 10m, 2h, 1d'), R('what', 'string', 'what to remind you about')] },
  { tool: null, name: 'afk', desc: 'Lets people know you\'re away', opts: [O('reason', 'string', 'why you\'re away')] },
  { tool: null, name: 'translate', desc: 'Translates text', opts: [R('text', 'string', 'what to translate'), O('to', 'string', 'language', { choices: LANGS.map(l => ({ name: l, value: l })) })] },
  { tool: null, type: 3, name: 'Translate' },
  // fun
  { tool: 'fun', name: 'trivia', desc: 'A trivia question' },
  { tool: 'fun', name: 'tictactoe', desc: 'Tic-tac-toe against someone', opts: [R('opponent', 'user', 'who to play')], server: true },
  { tool: 'fun', name: 'rps', desc: 'Rock, paper, scissors against Suspense' },
  { tool: 'fun', name: '8ball', desc: 'Asks the magic 8-ball', opts: [R('question', 'string', 'your question')] },
  { tool: 'fun', name: 'roll', desc: 'Rolls dice', opts: [O('dice', 'string', 'like 2d6 or d20')] },
  { tool: 'fun', name: 'flip', desc: 'Flips a coin' },
  { tool: 'fun', name: 'ship', desc: 'How compatible are two people', opts: [R('a', 'user', 'first person'), O('b', 'user', 'second person')], server: true },
  // server tools
  { tool: 'leveling', name: 'rank', desc: 'Shows a rank card', opts: [O('user', 'user', 'whose rank')] },
  { tool: 'leveling', name: 'leaderboard', desc: 'Top members by level' },
  { tool: 'leveling', type: 2, name: 'View rank' },
  { tool: 'economy', name: 'balance', desc: 'Shows a wallet', opts: [O('user', 'user', 'whose wallet')] },
  { tool: 'economy', name: 'daily', desc: 'Collects your daily coins' },
  { tool: 'economy', name: 'work', desc: 'Works a shift for coins' },
  { tool: 'economy', name: 'pay', desc: 'Sends coins to someone', opts: [R('user', 'user', 'who gets them'), R('amount', 'int', 'how many', { min: 1 })] },
  { tool: 'economy', name: 'bet', desc: 'Bets coins on a coin flip', opts: [R('amount', 'int', 'how many', { min: 1 }), R('side', 'string', 'heads or tails', { choices: [{ name: 'Heads', value: 'heads' }, { name: 'Tails', value: 'tails' }] })] },
  { tool: 'economy', name: 'slots', desc: 'Spins the slot machine', opts: [R('amount', 'int', 'how many', { min: 1 })] },
  { tool: 'economy', name: 'shop', desc: 'Shows the server shop' },
  { tool: 'economy', name: 'buy', desc: 'Buys something from the shop', opts: [R('item', 'string', 'what to buy', { auto: true })] },
  { tool: 'economy', name: 'richest', desc: 'Richest members' },
  { tool: 'giveaways', name: 'giveaway', desc: 'Starts a giveaway', opts: [R('prize', 'string', 'what they win'), R('duration', 'string', 'like 1h or 2d'), O('winners', 'int', 'how many winners', { min: 1, max: 20 }), O('role', 'role', 'only people with this role can enter')], perm: 'manageEvents', always: true },
  { tool: 'birthdays', name: 'birthday', desc: 'Sets your birthday', opts: [R('date', 'string', 'month and day, like 03-14')] },
  { tool: 'suggestions', name: 'suggest', desc: 'Posts a suggestion', opts: [R('idea', 'string', 'your idea')] },
  { tool: 'autoreply', name: 'tag', desc: 'Posts a saved tag', opts: [R('name', 'string', 'which tag', { auto: true })] },
  { tool: null, name: 'sticky', desc: 'Keeps a message at the bottom of this channel', opts: [O('text', 'string', 'leave empty to remove')], perm: 'manageMessages', server: true },
];

const TRIVIA = [
  ['What is the chemical symbol for gold?', ['Au', 'Ag', 'Gd', 'Go'], 0], ['Which planet has the most moons?', ['Saturn', 'Jupiter', 'Uranus', 'Neptune'], 0],
  ['How many bones are in the adult human body?', ['206', '198', '212', '230'], 0], ['What gas do plants take in?', ['Carbon dioxide', 'Oxygen', 'Nitrogen', 'Helium'], 0],
  ['Which ocean is the largest?', ['Pacific', 'Atlantic', 'Indian', 'Arctic'], 0], ['What is the pH of pure water?', ['7', '0', '14', '5'], 0],
  ['Who painted the Mona Lisa?', ['Leonardo da Vinci', 'Michelangelo', 'Raphael', 'Donatello'], 0], ['What is the fastest land animal?', ['Cheetah', 'Pronghorn', 'Lion', 'Greyhound'], 0],
  ['How many sides does a hexagon have?', ['6', '5', '7', '8'], 0], ['Which element has atomic number 1?', ['Hydrogen', 'Helium', 'Lithium', 'Carbon'], 0],
  ['What is the capital of Canada?', ['Ottawa', 'Toronto', 'Vancouver', 'Montreal'], 0], ['What is the hardest natural substance?', ['Diamond', 'Quartz', 'Granite', 'Iron'], 0],
  ['How many players are on the ice per team in hockey?', ['6', '5', '7', '11'], 0], ['What does DNA stand for?', ['Deoxyribonucleic acid', 'Dinitrogen acid', 'Dual nucleic acid', 'Deoxyribose amine'], 0],
  ['Which planet is closest to the sun?', ['Mercury', 'Venus', 'Mars', 'Earth'], 0], ['What is the square root of 144?', ['12', '14', '11', '16'], 0],
  ['Which language has the most native speakers?', ['Mandarin', 'English', 'Spanish', 'Hindi'], 0], ['What year did the first person walk on the moon?', ['1969', '1965', '1972', '1959'], 0],
  ['What is the largest organ of the human body?', ['Skin', 'Liver', 'Lungs', 'Brain'], 0], ['What is Avogadro\'s number, roughly?', ['6.02 × 10²³', '3.14 × 10⁸', '9.81 × 10²', '1.6 × 10⁻¹⁹'], 0],
  ['What is the most abundant gas in Earth\'s air?', ['Nitrogen', 'Oxygen', 'Argon', 'Carbon dioxide'], 0], ['Which country has the most time zones?', ['France', 'Russia', 'USA', 'China'], 0],
  ['What is the longest river in Africa?', ['Nile', 'Congo', 'Niger', 'Zambezi'], 0], ['How many minutes are in a day?', ['1440', '1240', '1600', '1080'], 0],
  ['What is a group of crows called?', ['A murder', 'A flock', 'A parliament', 'A pride'], 0], ['Which metal is liquid at room temperature?', ['Mercury', 'Gallium', 'Sodium', 'Lead'], 0],
  ['What does a seismograph measure?', ['Earthquakes', 'Wind speed', 'Rainfall', 'Temperature'], 0], ['Which blood type is the universal donor?', ['O negative', 'AB positive', 'A positive', 'B negative'], 0],
  ['What is the smallest prime number?', ['2', '1', '3', '0'], 0], ['Which instrument has 88 keys?', ['Piano', 'Organ', 'Accordion', 'Harpsichord'], 0],
];
const EIGHT = ['It is certain.', 'Without a doubt.', 'Yes, definitely.', 'You can count on it.', 'Most likely.', 'Looks good.', 'Yes.', 'Signs point to yes.',
  'Ask again later.', 'Can\'t say right now.', 'Better not tell you now.', 'Concentrate and ask again.', 'Don\'t count on it.', 'No.', 'My sources say no.', 'Very doubtful.'];
const JOBS = ['walked six dogs at once', 'fixed the school Wi-Fi', 'tutored a freshman in chem', 'flipped burgers for a double shift', 'refereed a peewee hockey game', 'sold lemonade in December', 'debugged someone\'s bot', 'shoveled three driveways'];
const SLOTS = ['🍒', '🍋', '🔔', '⭐', '💎', '7️⃣'];

// ---------- the mixin ----------
export function installTools(P) {
  const prev = {};
  for (const k of ['postMessage', 'editMessage', 'deleteMessage', 'react', 'addMember', 'removeMember', 'joinVoice', 'leaveVoice', 'audit', 'armAlarm', 'alarm', 'routeServer', 'serverPayload'])
    prev[k] = P[k];

  Object.assign(P, {
    // ---------- config ----------
    tool(sid, k) {
      const r = sid && this.one('SELECT * FROM tools WHERE sid=? AND k=?', sid, k);
      if (!r) return ON_BY_DEFAULT.has(k) ? { on: true, cfg: {} } : null;
      return r.on_ ? { on: true, cfg: JSON.parse(r.cfg) } : null;
    },
    toolCfg(sid, k) { const r = this.one('SELECT cfg FROM tools WHERE sid=? AND k=?', sid, k); return r ? JSON.parse(r.cfg) : {}; },
    saveCfg(sid, k, cfg) { this.sql.exec('INSERT INTO tools (sid,k,cfg,on_) VALUES (?,?,?,1) ON CONFLICT(sid,k) DO UPDATE SET cfg=excluded.cfg', sid, k, JSON.stringify(cfg)); },
    toolCommands(ch, me) {
      this.ensureSystemApp();
      const sid = ch.sid;
      const pm = sid ? this.permsIn(me.id, ch) : null;
      const out = [];
      for (const c of CATALOG) {
        if (c.server && !sid) continue;
        if (c.tool && c.tool !== 'giveaways' && (!sid ? c.tool !== 'fun' : !this.tool(sid, c.tool))) continue;
        if (c.tool === 'giveaways' && !sid) continue;
        if (c.perm && pm && !pm.has(c.perm) && !pm.has('admin')) continue;
        if (c.tool === 'autoreply' && !this.one('SELECT 1 AS x FROM tags WHERE sid=?', sid)) continue;
        out.push({ id: 'b:' + c.name, type: c.type || 1, name: c.name, desc: c.desc || '', opts: c.opts || [], system: true });
      }
      return out;
    },

    // ---------- helpers ----------
    sys(chId, p, meta = {}) { this.ensureSystemApp(); return this.appMessage(chId, SYS_BOT, p, { app: SYS_APP, ...meta }); },
    name(uid, sid) { const n = sid && this.one('SELECT nick FROM members WHERE sid=? AND uid=?', sid, uid); const u = this.one('SELECT display FROM users WHERE id=?', uid); return (n && n.nick) || (u ? u.display : 'Someone'); },
    giveRole(sid, uid, rid, on) {
      if (on) this.sql.exec('INSERT OR IGNORE INTO mroles (sid,uid,rid) VALUES (?,?,?)', sid, uid, rid);
      else this.sql.exec('DELETE FROM mroles WHERE sid=? AND uid=? AND rid=?', sid, uid, rid);
    },
    sysChannel(sid, { kind = 'text', name, cat = null, ow = null, topic = '', after = null }) {
      const id = newId();
      let pos;
      if (after) { const a = this.channel(after); pos = a ? a.pos + 1 : 0; this.sql.exec('UPDATE channels SET pos=pos+1 WHERE sid=? AND pos>=?', sid, pos); }
      else pos = (this.one('SELECT MAX(pos) AS p FROM channels WHERE sid=?', sid).p ?? -1) + 1;
      this.sql.exec('INSERT INTO channels (id,sid,kind,name,pos,cat,ow,topic) VALUES (?,?,?,?,?,?,?,?)', id, sid, kind, name, pos, cat, ow ? JSON.stringify(ow) : null, topic);
      return id;
    },
    dropChannel(id) { const c = this.channel(id); if (!c) return; this.wipeChannel(id); this.pushServer(c.sid); },
    toolCtx(ia, me) {
      const ch = this.channel(ia.ch);
      return { ia, me, ch, sid: ch && ch.sid, data: ia.data, opt: (k) => (ia.data.options || {})[k] };
    },
    eph(body, extra = {}) { return { type: 'message', body, ephemeral: true, ...extra }; },
    msg(body, extra = {}) { return { type: 'message', body, ...extra }; },
    async ai(system, user, max = 600) {
      if (!this.env.AI) throw new Error('AI isn\'t connected');
      const r = await this.env.AI.run(MODEL_TEXT, { messages: [{ role: 'system', content: system }, { role: 'user', content: user }], max_tokens: max });
      return String((r && (r.response || (r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content))) || '').trim();
    },
    async translateText(text, to) {
      return this.ai(`Translate the user's message into ${to}. Reply with only the translation, nothing else. Keep emoji, names, mentions like <@id>, and formatting as they are. If it is already ${to}, return it unchanged.`, text.slice(0, 2000), 900);
    },

    // ---------- interactions for the built-in app ----------
    async toolInteraction(ia, me) {
      const c = this.toolCtx(ia, me);
      try {
        if (ia.kind === 'command') return await this.toolCommand(c);
        if (ia.kind === 'autocomplete') return this.toolAuto(c);
        if (ia.kind === 'component') return await this.toolComponent(c);
        if (ia.kind === 'modal') return await this.toolModal(c);
      } catch (e) {
        if (e && e.status) return this.eph(e.message);
        throw e;
      }
      return this.eph('Unknown action');
    },
    toolAuto(c) {
      const name = c.data.name;
      const q = String((c.data.options || {})[c.data.focused] || '').toLowerCase();
      if (name === 'tag') return { type: 'choices', choices: this.all('SELECT name FROM tags WHERE sid=? ORDER BY uses DESC', c.sid || '').filter(t => t.name.includes(q)).slice(0, 25).map(t => ({ name: t.name, value: t.name })) };
      if (name === 'buy') return { type: 'choices', choices: (this.toolCfg(c.sid, 'economy').shop || []).filter(i => i.name.toLowerCase().includes(q)).map(i => ({ name: `${i.name} · ${i.price}`, value: i.id })) };
      return { type: 'choices', choices: [] };
    },
    async toolCommand(c) {
      const { me, ch, sid, opt } = c;
      const n = c.data.name;
      const def = CATALOG.find(x => x.name === n);
      if (!def) bad('Unknown command');
      if (def.tool && def.tool !== 'giveaways' && def.tool !== 'fun' && !this.tool(sid, def.tool)) bad('That tool is off in this server');
      if (def.tool === 'fun' && sid && !this.tool(sid, 'fun')) bad('Games are off in this server');
      if (def.perm && sid && !this.can(me.id, ch, def.perm)) forbid('You don\'t have permission to use that');
      const opts = c.data.options || {};
      for (const o of def.opts || []) if (o.required && (opts[o.name] == null || opts[o.name] === '')) bad(`Fill in ${o.name}`);
      const user = (k) => { const v = opts[k]; if (!v) return null; const u = this.one('SELECT * FROM users WHERE id=? OR name=?', String(v), String(v).replace(/^@/, '').toLowerCase()); if (!u) bad('No one called ' + v); return u; };
      switch (n) {
        case 'remind': {
          const secs = parseSpan(opts.when);
          if (!secs) bad('Try something like 10m, 2h or 1d');
          if (secs > 366 * 86400) bad('Up to a year ahead');
          const id = newId(), at = Date.now() + secs * 1000;
          this.sql.exec('INSERT INTO reminders (id,uid,ch,at,text) VALUES (?,?,?,?,?)', id, me.id, ch.id, at, clean(opts.what, 500));
          this.armAlarm();
          return this.eph(`Got it. I'll remind you <t:${Math.floor(at / 1000)}:R>.`, { comps: [{ type: 'row', items: [{ type: 'button', style: 'secondary', label: 'Cancel', id: 'rm:cancel:' + id }] }] });
        }
        case 'afk': {
          this.sql.exec('INSERT OR REPLACE INTO afk (uid,reason,at) VALUES (?,?,?)', me.id, clean(opts.reason, 200) || null, Date.now());
          return this.msg(`${this.name(me.id, sid)} is away${opts.reason ? `: ${clean(opts.reason, 200)}` : ''}`, { silent: true });
        }
        case 'translate': {
          const to = LANGS.includes(opts.to) ? opts.to : 'English';
          const out = await this.translateText(clean(opts.text, 2000), to).catch(() => null);
          if (!out) bad('Translation isn\'t working right now');
          return this.eph('', { embeds: [{ type: 'rich', author: { name: `Translated to ${to}` }, desc: out, color: '#5b8def' }] });
        }
        case 'Translate': {
          const m = c.data.message || this.msgOut(this.one('SELECT * FROM messages WHERE id=?', c.data.target || ''));
          if (m && m.e2e) bad('Encrypted messages stay on your device, so they can\'t be translated');
          if (!m || !m.body) bad('Nothing to translate');
          const to = 'English';
          const out = await this.translateText(m.body, to).catch(() => null);
          if (!out) bad('Translation isn\'t working right now');
          return this.eph('', { embeds: [{ type: 'rich', author: { name: `${this.name(m.author, sid)} · translated to ${to}` }, desc: out, color: '#5b8def' }] });
        }
        case 'trivia': {
          const [q, ans, right] = pick(TRIVIA);
          const order = ans.map((a, i) => i).sort(() => Math.random() - 0.5);
          const id = newId();
          this.sql.exec('INSERT INTO tstate (id,kind,data,at) VALUES (?,?,?,?)', id, 'trivia', JSON.stringify({ q, ans: order.map(i => ans[i]), right: order.indexOf(right), uid: me.id }), Date.now());
          return this.msg('', { embeds: [{ type: 'rich', title: q, color: '#a855f7', footer: { text: `For ${this.name(me.id, sid)} · 20 seconds` } }],
            comps: [{ type: 'row', items: order.map((i, k) => ({ type: 'button', style: 'secondary', label: ans[i], id: `tv:${id}:${k}` })) }] });
        }
        case 'tictactoe': {
          const o = user('opponent');
          if (o.id === me.id) bad('Find someone else to play');
          if (o.bot) bad('Bots don\'t play tic-tac-toe');
          const id = newId();
          const st = { x: me.id, o: o.id, b: Array(9).fill(0), turn: 1 };
          this.sql.exec('INSERT INTO tstate (id,kind,data,at) VALUES (?,?,?,?)', id, 'ttt', JSON.stringify(st), Date.now());
          return this.msg(`<@${o.id}>, ${this.name(me.id, sid)} wants to play. ❌ goes first.`, { comps: this.tttRows(id, st) });
        }
        case 'rps': {
          const id = newId();
          this.sql.exec('INSERT INTO tstate (id,kind,data,at) VALUES (?,?,?,?)', id, 'rps', JSON.stringify({ uid: me.id }), Date.now());
          return this.msg('Rock, paper or scissors?', { comps: [{ type: 'row', items: [['rock', '🪨'], ['paper', '📄'], ['scissors', '✂️']].map(([k, e]) => ({ type: 'button', style: 'secondary', label: k[0].toUpperCase() + k.slice(1), emoji: e, id: `rp:${id}:${k}` })) }] });
        }
        case '8ball': return this.msg(`> ${clean(opts.question, 200)}\n🎱 ${pick(EIGHT)}`);
        case 'roll': {
          const m = /^(\d{0,2})d(\d{1,4})([+-]\d{1,4})?$/i.exec(String(opts.dice || 'd6').replace(/\s/g, ''));
          if (!m) bad('Try 2d6, d20 or 3d8+2');
          const count = Math.min(+m[1] || 1, 20), sides = Math.max(2, Math.min(+m[2], 1000)), mod = +(m[3] || 0);
          const rolls = Array.from({ length: count }, () => rnd(1, sides));
          const total = rolls.reduce((a, b) => a + b, 0) + mod;
          return this.msg(`🎲 **${total}**${count > 1 || mod ? `  (${rolls.join(' + ')}${mod ? (mod > 0 ? ' + ' : ' - ') + Math.abs(mod) : ''})` : ''}`);
        }
        case 'flip': return this.msg(Math.random() < 0.5 ? '🪙 **Heads**' : '🪙 **Tails**');
        case 'ship': {
          const a = user('a'), b = user('b') || me;
          const seed = [a.id, b.id].sort().join('');
          let hsh = 0; for (const ch_ of seed) hsh = (hsh * 31 + ch_.charCodeAt(0)) >>> 0;
          const pct = hsh % 101;
          const bar = '█'.repeat(Math.round(pct / 10)) + '░'.repeat(10 - Math.round(pct / 10));
          return this.msg(`**${this.name(a.id, sid)}** + **${this.name(b.id, sid)}**\n\`${bar}\` **${pct}%** ${pct > 85 ? '💞' : pct > 60 ? '💗' : pct > 35 ? '🙂' : '🧊'}`);
        }
        case 'rank': case 'View rank': {
          const u = n === 'View rank' ? this.one('SELECT * FROM users WHERE id=?', c.data.target || '') : (user('user') || me);
          if (!u) bad('No one by that id');
          return this.msg('', { embeds: [this.rankCard(sid, u.id)] });
        }
        case 'leaderboard': {
          const rows = this.all('SELECT uid, xp, lvl FROM xp WHERE sid=? ORDER BY lvl DESC, xp DESC LIMIT 10', sid);
          if (!rows.length) return this.eph('Nobody has XP yet. Start talking.');
          return this.msg('', { embeds: [{ type: 'rich', card: 'board', data: { title: 'Leaderboard', unit: 'level', rows: rows.map(r => ({ uid: r.uid, v: r.lvl, sub: `${r.xp} xp` })) } }],
            comps: [{ type: 'row', items: [{ type: 'button', style: 'secondary', label: 'Full leaderboard', id: 'lv:all' }] }] });
        }
        case 'balance': { const u = user('user') || me; const w = this.wallet(sid, u.id); const e = this.econ(sid); return this.msg('', { embeds: [{ type: 'rich', author: { name: this.name(u.id, sid) }, title: `${e.emoji} ${w.bal.toLocaleString()} ${e.name}`, color: '#f5a524' }] }); }
        case 'daily': {
          const w = this.wallet(sid, me.id), e = this.econ(sid), now = Date.now();
          if (now - w.daily < 20 * 3600000) bad(`Come back <t:${Math.floor((w.daily + 20 * 3600000) / 1000)}:R>`);
          const streak = now - w.daily < 48 * 3600000 ? w.streak + 1 : 1;
          const amt = (e.daily || 100) + Math.min(streak - 1, 10) * 10;
          this.sql.exec('UPDATE wallet SET bal=bal+?, daily=?, streak=? WHERE sid=? AND uid=?', amt, now, streak, sid, me.id);
          return this.msg(`${e.emoji} +**${amt}** ${e.name}${streak > 1 ? ` · ${streak} day streak 🔥` : ''}`);
        }
        case 'work': {
          const w = this.wallet(sid, me.id), e = this.econ(sid), now = Date.now();
          if (now - w.work < 3600000) bad(`You're tired. Work again <t:${Math.floor((w.work + 3600000) / 1000)}:R>`);
          const amt = rnd(20, 80);
          this.sql.exec('UPDATE wallet SET bal=bal+?, work=? WHERE sid=? AND uid=?', amt, now, sid, me.id);
          return this.msg(`You ${pick(JOBS)} and made ${e.emoji} **${amt}** ${e.name}.`);
        }
        case 'pay': {
          const u = user('user'), amt = Math.floor(+opts.amount), e = this.econ(sid);
          if (u.id === me.id) bad('Paying yourself? Bold.');
          if (!this.isMember(sid, u.id)) bad('They aren\'t in this server');
          const w = this.wallet(sid, me.id);
          if (w.bal < amt) bad(`You only have ${w.bal} ${e.name}`);
          this.wallet(sid, u.id);
          this.sql.exec('UPDATE wallet SET bal=bal-? WHERE sid=? AND uid=?', amt, sid, me.id);
          this.sql.exec('UPDATE wallet SET bal=bal+? WHERE sid=? AND uid=?', amt, sid, u.id);
          return this.msg(`${this.name(me.id, sid)} sent <@${u.id}> ${e.emoji} **${amt}** ${e.name}`);
        }
        case 'bet': {
          const amt = Math.floor(+opts.amount), e = this.econ(sid), w = this.wallet(sid, me.id);
          if (w.bal < amt) bad(`You only have ${w.bal} ${e.name}`);
          const side = Math.random() < 0.5 ? 'heads' : 'tails';
          const win = side === opts.side;
          this.sql.exec('UPDATE wallet SET bal=bal+? WHERE sid=? AND uid=?', win ? amt : -amt, sid, me.id);
          return this.msg(`🪙 **${side[0].toUpperCase() + side.slice(1)}**. ${win ? `You won ${e.emoji} **${amt}**` : `You lost ${e.emoji} **${amt}**`}`);
        }
        case 'slots': {
          const amt = Math.floor(+opts.amount), e = this.econ(sid), w = this.wallet(sid, me.id);
          if (w.bal < amt) bad(`You only have ${w.bal} ${e.name}`);
          const r = [pick(SLOTS), pick(SLOTS), pick(SLOTS)];
          const mult = r[0] === r[1] && r[1] === r[2] ? (r[0] === '💎' || r[0] === '7️⃣' ? 10 : 5) : (r[0] === r[1] || r[1] === r[2] || r[0] === r[2]) ? 1.5 : 0;
          const delta = Math.floor(amt * mult) - amt;
          this.sql.exec('UPDATE wallet SET bal=bal+? WHERE sid=? AND uid=?', delta, sid, me.id);
          return this.msg(`**[ ${r.join(' ')} ]**\n${delta > 0 ? `Won ${e.emoji} **${delta}**` : delta === 0 ? 'Broke even' : `Lost ${e.emoji} **${-delta}**`}`);
        }
        case 'shop': {
          const e = this.econ(sid), items = e.shop || [];
          if (!items.length) return this.eph('The shop is empty. Mods can stock it in Server settings → Tools → Economy.');
          return this.msg('', { embeds: [{ type: 'rich', title: 'Shop', color: '#f5a524', fields: items.map(i => ({ name: `${i.name} · ${e.emoji} ${i.price}`, value: i.descr || (i.role ? 'Gives a role' : '\u200b') })) }],
            comps: [{ type: 'row', items: [{ type: 'select', kind: 'string', id: 'ec:buy', placeholder: 'Buy something', min: 1, max: 1, options: items.slice(0, 25).map(i => ({ label: i.name, value: i.id, desc: `${i.price} ${e.name}` })) }] }] });
        }
        case 'buy': return this.buy(sid, me, String(opts.item || ''));
        case 'richest': {
          const e = this.econ(sid);
          const rows = this.all('SELECT uid, bal FROM wallet WHERE sid=? AND bal>0 ORDER BY bal DESC LIMIT 10', sid);
          if (!rows.length) return this.eph('Everyone is broke.');
          return this.msg('', { embeds: [{ type: 'rich', card: 'board', data: { title: 'Richest', unit: e.emoji, rows: rows.map(r => ({ uid: r.uid, v: r.bal.toLocaleString(), sub: e.name })) } }] });
        }
        case 'giveaway': {
          const secs = parseSpan(opts.duration);
          if (!secs || secs < 10 || secs > 30 * 86400) bad('Pick a duration between 10s and 30 days');
          const winners = Math.max(1, Math.min(20, +opts.winners || 1));
          const role = opts.role && this.one('SELECT * FROM roles WHERE id=? AND sid=?', String(opts.role), sid);
          const id = newId(), ends = Date.now() + secs * 1000;
          this.sql.exec('INSERT INTO giveaways (id,sid,ch,prize,winners,ends,host,role) VALUES (?,?,?,?,?,?,?,?)', id, sid, ch.id, clean(opts.prize, 200), winners, ends, me.id, role ? role.id : null);
          const m = this.sys(ch.id, this.gwView(id), { iact: { name: '/giveaway', uid: me.id } });
          this.sql.exec('UPDATE giveaways SET mid=? WHERE id=?', m.id, id);
          this.armAlarm();
          return { type: 'ack' };
        }
        case 'birthday': {
          const md = parseDay(opts.date);
          if (!md) bad('Use month-day, like 03-14');
          this.sql.exec('INSERT OR REPLACE INTO bdays (uid, md) VALUES (?,?)', me.id, md);
          return this.eph(`Saved: ${new Date(`2000-${md}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })} 🎂`);
        }
        case 'suggest': {
          const cfg = this.toolCfg(sid, 'suggestions');
          const dest = cfg.ch && this.channel(cfg.ch) ? cfg.ch : ch.id;
          const m = this.sys(dest, this.suggestView({ uid: me.id, text: clean(opts.idea, 1000), up: [], down: [], state: null }));
          this.sql.exec('INSERT INTO tstate (id,kind,data,at) VALUES (?,?,?,?)', m.id, 'sugg', JSON.stringify({ uid: me.id, text: clean(opts.idea, 1000), up: [], down: [], state: null }), Date.now());
          return dest === ch.id ? { type: 'ack' } : this.eph(`Posted in <#${dest}>`);
        }
        case 'tag': {
          const t = this.one('SELECT * FROM tags WHERE sid=? AND name=?', sid, String(opts.name || '').toLowerCase());
          if (!t) bad('No tag called ' + opts.name);
          this.sql.exec('UPDATE tags SET uses=uses+1 WHERE sid=? AND name=?', sid, t.name);
          return this.msg(t.body);
        }
        case 'sticky': {
          const text = clean(opts.text, 1500);
          const old = this.one('SELECT * FROM stickies WHERE ch=?', ch.id);
          if (old && old.mid) this.dropMsg(old.mid);
          if (!text) { this.sql.exec('DELETE FROM stickies WHERE ch=?', ch.id); return this.eph('Sticky removed'); }
          this.sql.exec('INSERT OR REPLACE INTO stickies (ch, body, mid, by, at) VALUES (?,?,?,?,?)', ch.id, text, null, me.id, 0);
          this.repostSticky(ch.id);
          return this.eph('Sticky set');
        }
      }
      bad('Unknown command');
    },
    async toolComponent(c) {
      const { me, ch, sid } = c;
      const [k, a, b] = String(c.data.id).split(':');
      const msgId = c.ia.mid;
      switch (k) {
        case 'rm': {
          const r = this.one('SELECT * FROM reminders WHERE id=? AND uid=?', b, me.id);
          if (r) this.sql.exec('DELETE FROM reminders WHERE id=?', b);
          return { type: 'update', body: r ? 'Reminder cancelled.' : 'That reminder already went off.', comps: null };
        }
        case 'tv': {
          const s = this.one("SELECT * FROM tstate WHERE id=? AND kind='trivia'", a);
          if (!s) return this.eph('That question expired');
          const st = JSON.parse(s.data);
          if (st.uid !== me.id) return this.eph('Not your question. Run /trivia for your own.');
          if (st.done != null) return this.eph('Already answered');
          const late = Date.now() - s.at > 20000;
          st.done = +b;
          this.sql.exec('UPDATE tstate SET data=? WHERE id=?', JSON.stringify(st), a);
          const ok = !late && +b === st.right;
          let bonus = '';
          if (ok && sid && this.tool(sid, 'economy')) { this.wallet(sid, me.id); this.sql.exec('UPDATE wallet SET bal=bal+25 WHERE sid=? AND uid=?', sid, me.id); bonus = ` · ${this.econ(sid).emoji} +25`; }
          return { type: 'update', embeds: [{ type: 'rich', title: st.q, color: ok ? '#34c06b' : '#f04438', desc: late ? `Too slow. It was **${st.ans[st.right]}**.` : ok ? `Correct${bonus}` : `Nope. It was **${st.ans[st.right]}**.` }],
            comps: [{ type: 'row', items: st.ans.map((t, i) => ({ type: 'button', style: i === st.right ? 'success' : i === +b ? 'danger' : 'secondary', label: t, id: `tv:${a}:${i}`, disabled: true })) }] };
        }
        case 'tt': {
          const s = this.one("SELECT * FROM tstate WHERE id=? AND kind='ttt'", a);
          if (!s) return this.eph('That game expired');
          const st = JSON.parse(s.data);
          if (st.win !== undefined) return this.eph('That game is over');
          const mark = me.id === st.x ? 1 : me.id === st.o ? 2 : 0;
          if (!mark) return this.eph('You\'re not in this game');
          if (mark !== st.turn) return this.eph('Not your turn');
          const i = +b;
          if (st.b[i]) return this.eph('Taken');
          st.b[i] = mark;
          const w = tttWinner(st.b);
          if (w) st.win = w; else st.turn = 3 - st.turn;
          this.sql.exec('UPDATE tstate SET data=? WHERE id=?', JSON.stringify(st), a);
          const who = (m) => this.name(m === 1 ? st.x : st.o, sid);
          const body = st.win === 3 ? 'Draw.' : st.win ? `**${who(st.win)}** wins ${st.win === 1 ? '❌' : '⭕'}` : `${who(st.turn)}'s turn ${st.turn === 1 ? '❌' : '⭕'}`;
          return { type: 'update', body, comps: this.tttRows(a, st) };
        }
        case 'rp': {
          const s = this.one("SELECT * FROM tstate WHERE id=? AND kind='rps'", a);
          if (!s) return this.eph('That game expired');
          const st = JSON.parse(s.data);
          if (st.uid !== me.id) return this.eph('Run /rps for your own game');
          const bot = pick(['rock', 'paper', 'scissors']);
          const beats = { rock: 'scissors', paper: 'rock', scissors: 'paper' };
          const res = bot === b ? 'Tie.' : beats[b] === bot ? 'You win.' : 'I win.';
          const E = { rock: '🪨', paper: '📄', scissors: '✂️' };
          this.sql.exec('DELETE FROM tstate WHERE id=?', a);
          return { type: 'update', body: `${E[b]} vs ${E[bot]}  **${res}**`, comps: null };
        }
        case 'lv': return this.eph('', { embeds: [{ type: 'rich', card: 'board', data: { title: 'Leaderboard', unit: 'level', rows: this.all('SELECT uid, xp, lvl FROM xp WHERE sid=? ORDER BY lvl DESC, xp DESC LIMIT 50', sid).map(r => ({ uid: r.uid, v: r.lvl, sub: `${r.xp} xp` })) } }] });
        case 'ec': return this.buy(sid, me, (c.data.values || [])[0]);
        case 'gw': {
          const g = this.one('SELECT * FROM giveaways WHERE id=?', b || a);
          if (!g) return this.eph('That giveaway is gone');
          if (a === 'reroll') {
            if (me.id !== g.host && !this.can(me.id, ch, 'manageEvents')) return this.eph('Only the host can reroll');
            const pool = this.all('SELECT uid FROM gentries WHERE gid=?', g.id).map(r => r.uid).filter(u => this.isMember(g.sid, u));
            if (!pool.length) return this.eph('Nobody to pick');
            const w = pick(pool);
            this.sys(g.ch, { body: `🎉 New winner: <@${w}> for **${g.prize}**!` });
            return { type: 'ack' };
          }
          if (g.done) return this.eph('This giveaway ended');
          if (g.role && !this.ridsOf(g.sid, me.id).includes(g.role)) return this.eph('You need the required role to enter');
          const has = this.one('SELECT 1 AS x FROM gentries WHERE gid=? AND uid=?', g.id, me.id);
          if (has) this.sql.exec('DELETE FROM gentries WHERE gid=? AND uid=?', g.id, me.id);
          else this.sql.exec('INSERT INTO gentries (gid, uid) VALUES (?,?)', g.id, me.id);
          this.appEdit(g.mid, { ...this.gwView(g.id), quiet: true });
          return this.eph(has ? 'You left the giveaway' : 'You\'re in. Good luck 🍀');
        }
        case 'sg': {
          const s = this.one("SELECT * FROM tstate WHERE id=? AND kind='sugg'", msgId);
          if (!s) return this.eph('That suggestion is gone');
          const st = JSON.parse(s.data);
          if (a === 'up' || a === 'down') {
            if (st.state) return this.eph('Voting is closed');
            const other = a === 'up' ? 'down' : 'up';
            st[other] = st[other].filter(u => u !== me.id);
            st[a] = st[a].includes(me.id) ? st[a].filter(u => u !== me.id) : [...st[a], me.id];
          } else {
            if (!this.can(me.id, ch, 'manageMessages')) return this.eph('Mods only');
            st.state = a === 'ok' ? 'approved' : 'denied';
            st.by = me.id;
          }
          this.sql.exec('UPDATE tstate SET data=? WHERE id=?', JSON.stringify(st), msgId);
          return { type: 'update', ...this.suggestView(st) };
        }
        case 'rr': {
          const p = this.one('SELECT * FROM panels WHERE id=?', a);
          if (!p) return this.eph('This role menu was removed');
          const roles = JSON.parse(p.roles);
          if (!roles.some(r => r.role === b) || !this.one('SELECT 1 AS x FROM roles WHERE id=?', b)) return this.eph('That role is gone');
          const has = this.ridsOf(p.sid, me.id).includes(b);
          if (p.single && !has) for (const r of roles) this.giveRole(p.sid, me.id, r.role, false);
          this.giveRole(p.sid, me.id, b, !has);
          this.pushServer(p.sid);
          const rn = this.one('SELECT name FROM roles WHERE id=?', b).name;
          return this.eph(has ? `Removed **${rn}**` : `You got **${rn}**`);
        }
        case 'rrs': {
          const p = this.one('SELECT * FROM panels WHERE id=?', a);
          if (!p) return this.eph('This role menu was removed');
          const roles = JSON.parse(p.roles).filter(r => this.one('SELECT 1 AS x FROM roles WHERE id=?', r.role));
          const want = new Set(c.data.values || []);
          for (const r of roles) this.giveRole(p.sid, me.id, r.role, want.has(r.role));
          this.pushServer(p.sid);
          return this.eph(want.size ? 'Roles updated' : 'Roles removed');
        }
        case 'tk': {
          if (a === 'open') {
            const open = this.one('SELECT ch FROM tickets WHERE sid=? AND uid=?', sid, me.id);
            if (open && this.channel(open.ch)) return this.eph(`You already have a ticket: <#${open.ch}>`);
            return { type: 'modal', modal: { id: 'tk:new', title: 'Open a ticket', fields: [{ id: 'reason', label: 'What do you need help with?', style: 'long', required: true, max: 1000 }] } };
          }
          if (a === 'close') {
            const t = this.one('SELECT * FROM tickets WHERE ch=?', ch.id);
            if (!t) return this.eph('Not a ticket');
            const cfg = this.toolCfg(t.sid, 'tickets');
            const staff = me.id === t.uid || this.can(me.id, ch, 'manageChannels') || (cfg.staff || []).some(r => this.ridsOf(t.sid, me.id).includes(r));
            if (!staff) return this.eph('Only staff or the opener can close this');
            await this.closeTicket(t, me);
            return { type: 'ack' };
          }
        }
      }
      return this.eph('That button doesn\'t do anything anymore');
    },
    async toolModal(c) {
      const { me, sid } = c;
      if (c.data.id === 'tk:new') {
        const cfg = this.toolCfg(sid, 'tickets');
        if (!this.tool(sid, 'tickets')) bad('Tickets are off');
        const n = (cfg.n || 0) + 1;
        cfg.n = n;
        this.saveCfg(sid, 'tickets', cfg);
        const ow = [{ t: 'role', id: sid, allow: '', deny: 'view' }, { t: 'member', id: me.id, allow: 'view,send,attach,readHistory', deny: '' }, { t: 'member', id: SYS_BOT, allow: 'view,send', deny: '' },
          ...(cfg.staff || []).map(r => ({ t: 'role', id: r, allow: 'view,send,attach,readHistory', deny: '' }))];
        const cat = cfg.cat && this.channel(cfg.cat) ? cfg.cat : null;
        const id = this.sysChannel(sid, { kind: 'text', name: `ticket-${String(n).padStart(4, '0')}`, cat, ow, topic: `Opened by ${this.name(me.id, sid)}` });
        const reason = clean(c.data.fields.reason, 1000);
        this.sql.exec('INSERT INTO tickets (ch,sid,uid,n,at,reason) VALUES (?,?,?,?,?,?)', id, sid, me.id, n, Date.now(), reason);
        this.pushServer(sid);
        this.sys(id, { body: `<@${me.id}> ${(cfg.staff || []).map(r => `<@&${r}>`).join(' ')}`.trim(), embeds: [{ type: 'rich', title: `Ticket #${n}`, desc: reason, color: '#5b8def', footer: { text: 'Staff will be with you soon' } }],
          comps: [{ type: 'row', items: [{ type: 'button', style: 'danger', label: 'Close ticket', emoji: '🔒', id: 'tk:close' }] }] });
        if (this.logEvent) this.logEvent(sid, 'mod', { title: 'Ticket opened', desc: `<@${me.id}> opened <#${id}>`, color: '#5b8def' });
        return this.eph(`Your ticket is open: <#${id}>`);
      }
      return this.eph('That form expired');
    },

    // ---------- tool views ----------
    rankCard(sid, uid) {
      const r = this.one('SELECT * FROM xp WHERE sid=? AND uid=?', sid, uid) || { xp: 0, lvl: 0, msgs: 0 };
      const rank = r.msgs ? this.one('SELECT COUNT(*) AS n FROM xp WHERE sid=? AND (lvl>? OR (lvl=? AND xp>?))', sid, r.lvl, r.lvl, r.xp).n + 1 : null;
      return { type: 'rich', card: 'rank', data: { uid, level: r.lvl, xp: r.xp, need: xpNeed(r.lvl), rank, msgs: r.msgs } };
    },
    tttRows(id, st) {
      const E = ['', '❌', '⭕'];
      const over = st.win !== undefined;
      return [0, 1, 2].map(row => ({ type: 'row', items: [0, 1, 2].map(col => { const i = row * 3 + col; return { type: 'button', style: st.b[i] === 1 ? 'danger' : st.b[i] === 2 ? 'primary' : 'secondary', label: st.b[i] ? '' : '·', emoji: E[st.b[i]] || null, id: `tt:${id}:${i}`, disabled: over || !!st.b[i] }; }) }));
    },
    gwView(id) {
      const g = this.one('SELECT * FROM giveaways WHERE id=?', id);
      const n = this.one('SELECT COUNT(*) AS n FROM gentries WHERE gid=?', id).n;
      const won = g.won ? JSON.parse(g.won) : null;
      const desc = g.done
        ? (won && won.length ? `Winner${won.length > 1 ? 's' : ''}: ${won.map(u => `<@${u}>`).join(', ')}` : 'No one entered.') + `\nHosted by <@${g.host}>`
        : `Ends <t:${Math.floor(g.ends / 1000)}:R>\nHosted by <@${g.host}> · ${g.winners} winner${g.winners > 1 ? 's' : ''}${g.role ? `\nOnly <@&${g.role}> can enter` : ''}`;
      return {
        body: '', embeds: [{ type: 'rich', title: `🎉 ${g.prize}`, desc, color: g.done ? '#6b7280' : '#ff5a36', footer: { text: `${n} ${n === 1 ? 'entry' : 'entries'}${g.done ? ' · ended' : ''}` } }],
        comps: g.done ? [{ type: 'row', items: [{ type: 'button', style: 'secondary', label: 'Reroll', id: 'gw:reroll:' + id }] }]
          : [{ type: 'row', items: [{ type: 'button', style: 'primary', label: `Enter · ${n}`, emoji: '🎉', id: 'gw:enter:' + id }] }],
      };
    },
    suggestView(st) {
      const color = st.state === 'approved' ? '#34c06b' : st.state === 'denied' ? '#f04438' : '#5b8def';
      return {
        body: '', embeds: [{ type: 'rich', author: { name: `Suggestion from ${this.name(st.uid)}` }, desc: st.text, color, footer: { text: st.state ? `${st.state === 'approved' ? 'Approved' : 'Denied'} by ${this.name(st.by)}` : `👍 ${st.up.length}   👎 ${st.down.length}` } }],
        comps: st.state ? null : [{ type: 'row', items: [
          { type: 'button', style: 'secondary', label: String(st.up.length), emoji: '👍', id: 'sg:up' }, { type: 'button', style: 'secondary', label: String(st.down.length), emoji: '👎', id: 'sg:down' },
          { type: 'button', style: 'success', label: 'Approve', id: 'sg:ok' }, { type: 'button', style: 'danger', label: 'Deny', id: 'sg:no' }] }],
      };
    },
    econ(sid) { const c = this.toolCfg(sid, 'economy'); return { name: c.name || 'coins', emoji: c.emoji || '🪙', daily: c.daily || 100, shop: c.shop || [] }; },
    wallet(sid, uid) {
      this.sql.exec('INSERT OR IGNORE INTO wallet (sid, uid) VALUES (?,?)', sid, uid);
      return this.one('SELECT * FROM wallet WHERE sid=? AND uid=?', sid, uid);
    },
    buy(sid, me, itemId) {
      const e = this.econ(sid);
      const it = e.shop.find(i => i.id === itemId || i.name.toLowerCase() === String(itemId).toLowerCase());
      if (!it) bad('No such item');
      const w = this.wallet(sid, me.id);
      if (w.bal < it.price) bad(`That costs ${it.price} ${e.name}. You have ${w.bal}.`);
      if (it.role && this.ridsOf(sid, me.id).includes(it.role)) bad('You already have that');
      this.sql.exec('UPDATE wallet SET bal=bal-? WHERE sid=? AND uid=?', it.price, sid, me.id);
      if (it.role && this.one('SELECT 1 AS x FROM roles WHERE id=? AND sid=?', it.role, sid)) { this.giveRole(sid, me.id, it.role, true); this.pushServer(sid); }
      return this.eph(`Bought **${it.name}** for ${e.emoji} ${it.price}`);
    },
    async closeTicket(t, me) {
      const cfg = this.toolCfg(t.sid, 'tickets');
      const rows = this.all('SELECT author, body, id, att FROM messages WHERE ch=? ORDER BY id', t.ch);
      const lines = rows.map(m => `[${new Date(timeOf(m.id)).toISOString().replace('T', ' ').slice(0, 16)}] ${this.name(m.author, t.sid)}: ${m.body}${m.att ? ' [attachment]' : ''}`);
      const text = `Ticket #${t.n} · opened by ${this.name(t.uid, t.sid)} · closed by ${this.name(me.id, t.sid)}\n\n` + lines.join('\n');
      if (cfg.log && this.channel(cfg.log)) {
        const fid = this.storeText(`ticket-${String(t.n).padStart(4, '0')}.txt`, text);
        const meta = this.one('SELECT * FROM files WHERE id=?', fid);
        this.sys(cfg.log, { body: '', embeds: [{ type: 'rich', title: `Ticket #${t.n} closed`, desc: `Opened by <@${t.uid}> · closed by <@${me.id}>${t.reason ? `\n> ${t.reason.slice(0, 300)}` : ''}`, color: '#6b7280', footer: { text: `${rows.length} messages` } }],
          att: [{ type: 'file', id: fid, name: meta.name, mime: meta.mime, size: meta.size }] });
      }
      this.sql.exec('DELETE FROM tickets WHERE ch=?', t.ch);
      this.dropChannel(t.ch);
    },
    storeText(name, text) {
      const buf = new TextEncoder().encode(text);
      const id = newId();
      const CH = 1024 * 1024;
      const n = Math.max(1, Math.ceil(buf.length / CH));
      for (let i = 0; i < n; i++) this.sql.exec('INSERT INTO chunks (fid,idx,data) VALUES (?,?,?)', id, i, buf.subarray(i * CH, (i + 1) * CH));
      this.sql.exec('INSERT INTO files (id,owner,mime,name,size,chunks,created) VALUES (?,?,?,?,?,?,?)', id, SYS_BOT, 'text/plain', name, buf.length, n, Date.now());
      return id;
    },
    dropMsg(id) {
      const m = this.one('SELECT ch FROM messages WHERE id=?', id);
      if (!m) return;
      this.sql.exec('DELETE FROM reactions WHERE mid=?', id);
      this.sql.exec('DELETE FROM messages WHERE id=?', id);
      const ch = this.channel(m.ch);
      if (ch) this.send(this.audience(ch), { t: 'msg.gone', id, ch: ch.id });
    },
    repostSticky(chId) {
      const s = this.one('SELECT * FROM stickies WHERE ch=?', chId);
      if (!s) return;
      if (s.mid) this.dropMsg(s.mid);
      const m = this.sys(chId, { body: '', embeds: [{ type: 'rich', author: { name: '📌 Sticky' }, desc: s.body, color: '#f5a524' }], silent: true });
      this.sql.exec('UPDATE stickies SET mid=?, at=? WHERE ch=?', m.id, Date.now(), chId);
    },

    // ---------- hooks: messages ----------
    postMessage(me, chId, b, opts = {}) {
      const r = prev.postMessage.call(this, me, chId, b, opts);
      const after = (res) => { try { if (res && res.status === 200 && !me.bot && !opts.system) this.afterPost(me, chId, b); } catch (e) { console.error('tools', e && e.stack); } return res; };
      return r && typeof r.then === 'function' ? r.then(after) : after(r);
    },
    afterPost(me, chId, b) {
      const ch = this.channel(chId);
      if (!ch) return;
      const body = String(b.body || '');
      const sid = ch.sid;
      // AFK: coming back, and pings to people who are away
      const away = this.one('SELECT * FROM afk WHERE uid=?', me.id);
      if (away && Date.now() - away.at > 5000) {
        this.sql.exec('DELETE FROM afk WHERE uid=?', me.id);
        this.sys(chId, { body: `Welcome back, ${this.name(me.id, sid)}. I removed your AFK.`, ephemeral: me.id });
      }
      const pinged = [...new Set([...body.matchAll(/<@([0-9a-z]{11})>/g)].map(x => x[1]))].filter(u => u !== me.id).slice(0, 3);
      for (const u of pinged) {
        const a = this.one('SELECT * FROM afk WHERE uid=?', u);
        if (!a) continue;
        const k = 'afk:' + u + ':' + chId;
        try { this.throttle(SYS_BOT, k, 1, 120000); } catch { continue; }
        this.sys(chId, { body: `${this.name(u, sid)} is away${a.reason ? `: ${a.reason}` : ''} · <t:${Math.floor(a.at / 1000)}:R>`, silent: true });
      }
      if (!sid) return;
      // leveling
      const lv = this.tool(sid, 'leveling');
      if (lv && !(lv.cfg.noxp || []).includes(chId)) this.addXp(sid, me.id, ch, lv.cfg);
      // auto replies
      const ar = this.tool(sid, 'autoreply');
      if (ar && body) {
        const low = body.toLowerCase();
        for (const it of (ar.cfg.items || []).slice(0, 50)) {
          const t = String(it.trigger || '').toLowerCase();
          if (!t) continue;
          const hit = it.match === 'exact' ? low.trim() === t : it.match === 'starts' ? low.startsWith(t) : low.includes(t);
          if (!hit) continue;
          try { this.throttle(SYS_BOT, 'ar:' + chId, 4, 10000); } catch { break; }
          const last = this.one('SELECT id FROM messages WHERE ch=? AND author=? ORDER BY id DESC LIMIT 1', chId, me.id);
          if (it.react && last) this.sysReact(last.id, it.react);
          if (it.reply) this.sys(chId, { body: fmt(it.reply, { user: `<@${me.id}>`, server: this.server(sid).name }), reply: last ? last.id : null, silent: true });
          break;
        }
      }
      // sticky message stays at the bottom
      const st = this.one('SELECT * FROM stickies WHERE ch=?', chId);
      if (st && Date.now() - st.at > 4000) this.repostSticky(chId);
    },
    openDmBetween(a, b) {
      const r = this.one("SELECT c.id FROM channels c WHERE c.kind='dm' AND (SELECT COUNT(*) FROM dm_members d WHERE d.ch=c.id)=2 AND EXISTS (SELECT 1 FROM dm_members WHERE ch=c.id AND uid=?) AND EXISTS (SELECT 1 FROM dm_members WHERE ch=c.id AND uid=?)", a, b);
      if (r) return r.id;
      const id = newId();
      this.sql.exec("INSERT INTO channels (id,sid,kind) VALUES (?,NULL,'dm')", id);
      this.sql.exec('INSERT INTO dm_members (ch,uid,accepted) VALUES (?,?,1)', id, a);
      this.sql.exec('INSERT INTO dm_members (ch,uid,accepted) VALUES (?,?,1)', id, b);
      this.sendDm(id);
      return id;
    },
    sysReact(mid, emoji) {
      const m = this.one('SELECT ch FROM messages WHERE id=?', mid);
      if (!m) return;
      this.sql.exec('INSERT OR IGNORE INTO reactions (mid,emoji,uid,super) VALUES (?,?,?,0)', mid, emoji, SYS_BOT);
      const rows = this.all('SELECT uid, super FROM reactions WHERE mid=? AND emoji=? ORDER BY rowid', mid, emoji);
      this.send(this.audience(this.channel(m.ch)), { t: 'react', mid, ch: m.ch, e: emoji, uid: SYS_BOT, on: true, super: false, users: rows.map(r => r.uid), supers: [] });
    },
    addXp(sid, uid, ch, cfg) {
      this.sql.exec('INSERT OR IGNORE INTO xp (sid, uid) VALUES (?,?)', sid, uid);
      const r = this.one('SELECT * FROM xp WHERE sid=? AND uid=?', sid, uid);
      const now = Date.now();
      this.sql.exec('UPDATE xp SET msgs=msgs+1 WHERE sid=? AND uid=?', sid, uid);
      if (now - r.last < 60000) return;
      let xp = r.xp + rnd(15, 25), lvl = r.lvl;
      let up = false;
      while (xp >= xpNeed(lvl)) { xp -= xpNeed(lvl); lvl++; up = true; }
      this.sql.exec('UPDATE xp SET xp=?, lvl=?, last=? WHERE sid=? AND uid=?', xp, lvl, now, sid, uid);
      if (!up) return;
      let gave = false;
      for (const rw of cfg.rewards || []) if (+rw.level <= lvl && rw.role && this.one('SELECT 1 AS x FROM roles WHERE id=? AND sid=?', rw.role, sid) && !this.ridsOf(sid, uid).includes(rw.role)) { this.giveRole(sid, uid, rw.role, true); gave = true; }
      if (gave) this.pushServer(sid);
      if (cfg.announce === 'off') return;
      const dest = cfg.announce && cfg.announce !== 'here' && this.channel(cfg.announce) ? cfg.announce : ch.id;
      this.sys(dest, { body: fmt(cfg.msg || 'GG {user}, you reached level {level}!', { user: `<@${uid}>`, level: lvl, server: this.server(sid).name }) });
    },
    editMessage(me, id, b) {
      const before = this.one('SELECT * FROM messages WHERE id=?', id);
      const r = prev.editMessage.call(this, me, id, b);
      const after = (res) => {
        if (res && res.status === 200 && before && before.kind === 'msg') {
          const ch = this.channel(before.ch);
          const now = this.one('SELECT body FROM messages WHERE id=?', id);
          if (ch && ch.sid && now && now.body !== before.body) this.logEvent(ch.sid, 'msgs', { title: 'Message edited', desc: `<@${me.id}> in <#${ch.id}>`, color: '#5b8def', fields: [{ name: 'Before', value: before.body.slice(0, 1000) || '​' }, { name: 'After', value: now.body.slice(0, 1000) || '​' }], skipCh: ch.id });
        }
        return res;
      };
      return r && typeof r.then === 'function' ? r.then(after) : after(r);
    },
    deleteMessage(me, id) {
      const before = this.one('SELECT * FROM messages WHERE id=?', id);
      const r = prev.deleteMessage.call(this, me, id);
      if (before && r && r.status === 200) {
        const ch = this.channel(before.ch);
        if (ch && ch.sid && before.kind === 'msg' && before.author !== SYS_BOT) this.logEvent(ch.sid, 'msgs', { title: 'Message deleted', desc: `From <@${before.author}> in <#${ch.id}>${me.id !== before.author ? ` · by <@${me.id}>` : ''}`, color: '#f04438', fields: before.body ? [{ name: 'Content', value: before.body.slice(0, 1000) }] : undefined, skipCh: ch.id });
        this.sql.exec('DELETE FROM stars WHERE mid=?', id);
        this.sql.exec('DELETE FROM tstate WHERE id=?', id);
      }
      return r;
    },
    // ---------- hooks: reactions (starboard + reaction roles) ----------
    react(me, id, b) {
      const r = prev.react.call(this, me, id, b);
      try {
        const m = this.one('SELECT * FROM messages WHERE id=?', id);
        const ch = m && this.channel(m.ch);
        if (ch && ch.sid && !me.bot) {
          const e = String(b.emoji || '');
          const p = this.one("SELECT * FROM panels WHERE mid=? AND mode='reactions'", id);
          if (p) {
            const hit = JSON.parse(p.roles).find(x => x.emoji === e);
            if (hit && this.one('SELECT 1 AS x FROM roles WHERE id=?', hit.role)) {
              const on = !!this.one('SELECT 1 AS x FROM reactions WHERE mid=? AND emoji=? AND uid=?', id, e, me.id);
              this.giveRole(p.sid, me.id, hit.role, on);
              this.pushServer(p.sid);
            }
          }
          const sb = this.tool(ch.sid, 'starboard');
          if (sb && sb.cfg.ch && sb.cfg.ch !== ch.id && e === (sb.cfg.emoji || '⭐')) this.starCheck(m, ch, sb.cfg);
        }
      } catch (x) { console.error('react hook', x && x.stack); }
      return r;
    },
    starCheck(m, ch, cfg) {
      const emoji = cfg.emoji || '⭐';
      let n = this.one('SELECT COUNT(*) AS n FROM reactions WHERE mid=? AND emoji=?', m.id, emoji).n;
      if (!cfg.self && this.one('SELECT 1 AS x FROM reactions WHERE mid=? AND emoji=? AND uid=?', m.id, emoji, m.author)) n--;
      const s = this.one('SELECT * FROM stars WHERE mid=?', m.id);
      const min = Math.max(1, +cfg.min || 3);
      const att = m.att ? JSON.parse(m.att) : [];
      const img = att.find(a => a.mime && a.mime.startsWith('image/'));
      const view = { body: `${emoji} **${n}** <#${ch.id}>`, embeds: [{ type: 'rich', card: 'star', data: { uid: m.author, body: m.body.slice(0, 1500), image: img ? '/f/' + img.id : null, ch: ch.id, sid: ch.sid, mid: m.id, at: timeOf(m.id) } }] };
      if (s && s.post && this.one('SELECT 1 AS x FROM messages WHERE id=?', s.post)) {
        if (n < min) { this.dropMsg(s.post); this.sql.exec('UPDATE stars SET post=NULL, n=? WHERE mid=?', n, m.id); }
        else { this.appEdit(s.post, { ...view, quiet: true }); this.sql.exec('UPDATE stars SET n=? WHERE mid=?', n, m.id); }
      } else if (n >= min) {
        const post = this.sys(cfg.ch, view);
        this.sql.exec('INSERT OR REPLACE INTO stars (mid, sid, post, n) VALUES (?,?,?,?)', m.id, ch.sid, post.id, n);
      }
    },

    // ---------- hooks: members ----------
    addMember(me, sid) {
      const r = prev.addMember.call(this, me, sid);
      try { if (this.isMember(sid, me.id) && !me.bot) this.onJoin(sid, me); } catch (e) { console.error('join hook', e && e.stack); }
      return r;
    },
    onJoin(sid, me) {
      const wel = this.tool(sid, 'welcome');
      if (wel) {
        const c = wel.cfg;
        let gave = false;
        for (const rid of c.roles || []) if (this.one('SELECT 1 AS x FROM roles WHERE id=? AND sid=?', rid, sid)) { this.giveRole(sid, me.id, rid, true); gave = true; }
        if (gave) this.pushServer(sid);
        const s = this.server(sid);
        const count = this.one('SELECT COUNT(*) AS n FROM members m JOIN users u ON u.id=m.uid WHERE m.sid=? AND u.bot=0', sid).n;
        if (c.ch && this.channel(c.ch)) {
          const body = fmt(c.msg || 'Welcome {user} to **{server}**!', { user: `<@${me.id}>`, server: s.name, count });
          this.sys(c.ch, { body, embeds: c.card === false ? null : [{ type: 'rich', card: 'welcome', data: { uid: me.id, n: count, sid } }] });
        }
        if (c.dm) {
          const dm = this.openDmBetween ? this.openDmBetween(SYS_BOT, me.id) : null;
          if (dm) this.sys(dm, { body: fmt(c.dm, { user: me.display, server: s.name, count }) });
        }
      }
      this.logEvent(sid, 'members', { title: 'Member joined', desc: `<@${me.id}> · account made <t:${Math.floor(me.created / 1000)}:R>`, color: '#34c06b' });
      this.refreshCounters(sid);
    },
    removeMember(sid, uid) {
      const u = this.one('SELECT * FROM users WHERE id=?', uid);
      const r = prev.removeMember.call(this, sid, uid);
      try {
        if (u && !u.bot) {
          const wel = this.tool(sid, 'welcome');
          if (wel && wel.cfg.leave && wel.cfg.leaveCh && this.channel(wel.cfg.leaveCh)) this.sys(wel.cfg.leaveCh, { body: fmt(wel.cfg.leaveMsg || '**{name}** left.', { name: u.display, user: `<@${uid}>`, server: this.server(sid).name }) });
          this.logEvent(sid, 'members', { title: 'Member left', desc: `${u.display} (@${u.name})`, color: '#f5a524' });
          const t = this.one('SELECT ch FROM tickets WHERE sid=? AND uid=?', sid, uid);
          if (t) this.sys(t.ch, { body: `${u.display} left the server.` });
        }
        this.refreshCounters(sid);
      } catch (e) { console.error('leave hook', e && e.stack); }
      return r;
    },

    // ---------- hooks: voice (join-to-create + logging) ----------
    joinVoice(ws, a, m) {
      const ch = this.channel(m.ch);
      if (ch && ch.sid) {
        const hub = this.tool(ch.sid, 'voicehub');
        if (hub && hub.cfg.hub === ch.id && this.can(a.uid, ch, 'connect')) {
          const name = fmt(hub.cfg.name || '{user}\'s room', { user: this.name(a.uid, ch.sid) }).slice(0, 40);
          const ow = [{ t: 'member', id: a.uid, allow: 'view,connect,speak,manageChannels,moveMembers,muteMembers', deny: '' }];
          const id = this.sysChannel(ch.sid, { kind: 'voice', name, cat: ch.cat, ow: ch.ow ? [...JSON.parse(ch.ow), ...ow] : ow, after: ch.id });
          this.sql.exec('INSERT INTO tempvc (ch, sid, owner) VALUES (?,?,?)', id, ch.sid, a.uid);
          this.pushServer(ch.sid);
          ws.send(JSON.stringify({ t: 'voice.moved', to: id, by: SYS_BOT }));
          return;
        }
      }
      const was = a.voice && a.voice.ch;
      const r = prev.joinVoice.call(this, ws, a, m);
      try {
        if (ch && ch.sid && a.voice && a.voice.ch === ch.id && was !== ch.id) this.logEvent(ch.sid, 'voice', { title: was ? 'Moved voice channel' : 'Joined voice', desc: `<@${a.uid}> → <#${ch.id}>`, color: '#14b8a6', quiet: true });
      } catch {}
      return r;
    },
    leaveVoice(ws, a) {
      const chId = a.voice && a.voice.ch;
      const r = prev.leaveVoice.call(this, ws, a);
      if (!chId) return r;
      try {
        const ch = this.channel(chId);
        const tmp = this.one('SELECT * FROM tempvc WHERE ch=?', chId);
        if (tmp && !this.voiceStates(chId).some(v => v.ch === chId)) { this.sql.exec('DELETE FROM tempvc WHERE ch=?', chId); this.dropChannel(chId); }
        else if (tmp && tmp.owner === a.uid) {
          const next = this.voiceStates(chId).find(v => v.ch === chId && !v.ghost);
          if (next) this.sql.exec('UPDATE tempvc SET owner=? WHERE ch=?', next.uid, chId);
        }
        if (ch && ch.sid && !tmp) this.logEvent(ch.sid, 'voice', { title: 'Left voice', desc: `<@${a.uid}> left <#${chId}>`, color: '#6b7280', quiet: true });
      } catch (e) { console.error('leave voice hook', e && e.stack); }
      return r;
    },

    // ---------- logging ----------
    audit(sid, actor, action, target, extra) {
      const id = prev.audit.call(this, sid, actor, action, target, extra);
      try {
        const cat = action.startsWith('role') || action === 'member.roles' ? 'roles' : action.startsWith('channel') ? 'channels' : action.startsWith('server') || action.startsWith('emoji') || action.startsWith('invite') || action.startsWith('webhook') || action.startsWith('app') ? 'server' : action.startsWith('voice') ? 'voice' : 'mod';
        const x = extra || {};
        const words = action.replace('.', ' · ');
        this.logEvent(sid, cat, { title: words[0].toUpperCase() + words.slice(1), desc: `${actor === SYS_BOT ? 'Suspense' : `<@${actor}>`}${target && /^[0-9a-z]{11}$/.test(target) && this.one('SELECT 1 AS x FROM users WHERE id=?', target) ? ` → <@${target}>` : ''}${x.reason ? `\n> ${String(x.reason).slice(0, 300)}` : ''}${x.name ? `\n**${String(x.name).slice(0, 80)}**` : ''}`, color: /ban|kick|timeout|delete|block|purge/.test(action) ? '#f04438' : '#a855f7' });
      } catch {}
      return id;
    },
    logEvent(sid, cat, e) {
      const t = this.tool(sid, 'logging');
      if (!t || !t.cfg.ch || t.cfg.ch === e.skipCh) return;
      const on = t.cfg.cats || { msgs: true, members: true, roles: true, channels: true, server: true, mod: true, voice: false };
      if (!on[cat]) return;
      if (!this.channel(t.cfg.ch)) return;
      this.sys(t.cfg.ch, { body: '', silent: true, embeds: [{ type: 'rich', title: e.title, desc: e.desc, color: e.color, fields: e.fields, ts: Date.now() }] });
    },

    // ---------- counters ----------
    refreshCounters(sid, force) {
      const t = this.tool(sid, 'counters');
      if (!t || !Array.isArray(t.cfg.items)) return;
      let changed = false;
      for (const it of t.cfg.items) {
        const ch = this.channel(it.ch);
        if (!ch) continue;
        if (it.kind === 'online' && !force) continue;
        const n = this.counterValue(sid, it.kind);
        const name = fmt(it.fmt || '{n}', { n: n.toLocaleString() }).slice(0, 40);
        if (name !== ch.name) { this.sql.exec('UPDATE channels SET name=? WHERE id=?', name, ch.id); changed = true; }
      }
      if (changed) this.pushServer(sid);
    },
    counterValue(sid, kind) {
      if (kind === 'humans') return this.one('SELECT COUNT(*) AS n FROM members m JOIN users u ON u.id=m.uid WHERE m.sid=? AND u.bot=0', sid).n;
      if (kind === 'bots') return this.one('SELECT COUNT(*) AS n FROM members m JOIN users u ON u.id=m.uid WHERE m.sid=? AND u.bot<>0', sid).n;
      if (kind === 'online') return this.serverAudience(sid).filter(u => this.visibleOnline(u)).length;
      if (kind === 'channels') return this.one("SELECT COUNT(*) AS n FROM channels WHERE sid=? AND kind NOT IN ('category','thread')", sid).n;
      if (kind === 'roles') return this.one('SELECT COUNT(*) AS n FROM roles WHERE sid=?', sid).n - 1;
      return this.one('SELECT COUNT(*) AS n FROM members WHERE sid=?', sid).n;
    },

    // ---------- timers ----------
    armAlarm() {
      const ts = [];
      const q = (sql) => { const r = this.one(sql); if (r && r.t != null) ts.push(r.t); };
      q('SELECT MIN(at) AS t FROM scheduled');
      q('SELECT MIN(remind) AS t FROM saved WHERE remind IS NOT NULL AND fired=0');
      q('SELECT MIN(start) AS t FROM events WHERE notified=0');
      q('SELECT MIN(at) AS t FROM reminders');
      q('SELECT MIN(ends) AS t FROM giveaways WHERE done=0');
      q('SELECT MIN(expires) AS t FROM messages WHERE expires IS NOT NULL');
      if (this.extraAlarmTimes) for (const t of this.extraAlarmTimes()) if (t != null) ts.push(t);
      // periodic work (birthdays, online counters, feeds) every 10 minutes
      if (this.one("SELECT 1 AS x FROM tools WHERE on_=1 AND k IN ('birthdays','counters','feeds') LIMIT 1")) ts.push(Math.max(this._nextTick || 0, Date.now() + 1000) );
      if (!ts.length) return;
      this.ctx.storage.setAlarm(Math.max(Math.min(...ts), Date.now() + 500));
    },
    async alarm() {
      await prev.alarm.call(this);
      const now = Date.now();
      for (const r of this.all('SELECT * FROM reminders WHERE at<=?', now)) {
        this.sql.exec('DELETE FROM reminders WHERE id=?', r.id);
        const ch = this.channel(r.ch);
        if (ch && this.canSee(ch, r.uid)) this.sys(r.ch, { body: `⏰ <@${r.uid}> ${r.text}` });
      }
      for (const g of this.all('SELECT * FROM giveaways WHERE done=0 AND ends<=?', now)) this.endGiveaway(g);
      if (!this._nextTick || now >= this._nextTick) {
        this._nextTick = now + 10 * 60000;
        for (const t of this.all("SELECT sid, k FROM tools WHERE on_=1 AND k IN ('birthdays','counters','feeds')")) {
          try {
            if (t.k === 'counters') this.refreshCounters(t.sid, true);
            if (t.k === 'birthdays') this.birthdayTick(t.sid);
            if (t.k === 'feeds') await this.feedTick(t.sid);
          } catch (e) { console.error('tick', t.k, e && e.message); }
        }
      }
      this.armAlarm();
    },
    endGiveaway(g) {
      const pool = this.all('SELECT uid FROM gentries WHERE gid=?', g.id).map(r => r.uid).filter(u => this.isMember(g.sid, u));
      const won = [];
      while (won.length < g.winners && pool.length) won.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
      this.sql.exec('UPDATE giveaways SET done=1, won=? WHERE id=?', JSON.stringify(won), g.id);
      if (g.mid && this.one('SELECT 1 AS x FROM messages WHERE id=?', g.mid)) this.appEdit(g.mid, { ...this.gwView(g.id), quiet: true });
      if (this.channel(g.ch)) this.sys(g.ch, { body: won.length ? `🎉 Congrats ${won.map(u => `<@${u}>`).join(', ')}! You won **${g.prize}**.` : `No one entered the **${g.prize}** giveaway.`, reply: g.mid });
    },
    birthdayTick(sid) {
      const cfg = this.toolCfg(sid, 'birthdays');
      const d = new Date();
      const md = String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
      const day = d.toISOString().slice(0, 10);
      if (cfg.last === day) return;
      cfg.last = day;
      const role = cfg.role && this.one('SELECT 1 AS x FROM roles WHERE id=? AND sid=?', cfg.role, sid) ? cfg.role : null;
      if (role) this.sql.exec('DELETE FROM mroles WHERE sid=? AND rid=?', sid, role);
      const today = this.all('SELECT b.uid FROM bdays b JOIN members m ON m.uid=b.uid AND m.sid=? WHERE b.md=?', sid, md).map(r => r.uid);
      for (const u of today) {
        if (role) this.giveRole(sid, u, role, true);
        if (cfg.ch && this.channel(cfg.ch)) this.sys(cfg.ch, { body: fmt(cfg.msg || 'Happy birthday {user}! 🎂', { user: `<@${u}>` }) });
      }
      if (role) this.pushServer(sid);
      this.saveCfg(sid, 'birthdays', cfg);
    },
    async feedTick(sid) {
      const cfg = this.toolCfg(sid, 'feeds');
      let dirty = false;
      for (const f of (cfg.items || []).slice(0, 10)) {
        if (!f.url || !this.channel(f.ch)) continue;
        let xml;
        try {
          const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 5000);
          const r = await fetch(f.url, { signal: ctl.signal, headers: { 'user-agent': 'Suspense-Feeds/1', accept: 'application/rss+xml, application/atom+xml, text/xml' } });
          clearTimeout(tm);
          if (!r.ok) continue;
          xml = (await r.text()).slice(0, 500000);
        } catch { continue; }
        const items = parseFeed(xml).slice(0, 15);
        const seen = new Set(f.seen || []);
        const fresh = f.seen ? items.filter(i => !seen.has(i.id)).slice(0, 3).reverse() : [];
        for (const it of fresh) this.sys(f.ch, { body: '', embeds: [{ type: 'rich', author: { name: f.label || hostOf(f.url) }, title: it.title.slice(0, 256), url: it.link, desc: it.summary ? it.summary.slice(0, 300) : undefined, color: '#f97316', ts: it.ts || undefined }] });
        f.seen = items.map(i => i.id).slice(0, 50);
        dirty = true;
      }
      if (dirty) this.saveCfg(sid, 'feeds', cfg);
    },

    // ---------- config routes ----------
    toolsState(me, sid) {
      if (!this.isMember(sid, me.id)) missing('Server not found');
      this.need(me.id, sid, 'manageServer');
      const tools = {};
      for (const k of TOOLS) {
        const r = this.one('SELECT * FROM tools WHERE sid=? AND k=?', sid, k);
        tools[k] = { on: r ? !!r.on_ : ON_BY_DEFAULT.has(k), cfg: r ? JSON.parse(r.cfg) : {} };
        if (k === 'feeds') for (const f of tools[k].cfg.items || []) delete f.seen;
      }
      return json({ tools, panels: this.all('SELECT * FROM panels WHERE sid=?', sid).map(p => ({ ...p, roles: JSON.parse(p.roles), single: !!p.single })),
        tags: this.all('SELECT name, body, uses FROM tags WHERE sid=? ORDER BY name', sid) });
    },
    async setTool(me, sid, k, b) {
      this.need(me.id, sid, 'manageServer');
      if (!TOOLS.includes(k)) missing('Unknown tool');
      const cur = this.toolCfg(sid, k);
      const ch = (v) => { const c = v && this.channel(String(v)); return c && c.sid === sid ? c.id : null; };
      const role = (v) => { const r = v && this.one('SELECT id FROM roles WHERE id=? AND sid=?', String(v), sid); return r && r.id !== sid ? r.id : null; };
      const c = b.cfg && typeof b.cfg === 'object' ? b.cfg : null;
      let cfg = cur;
      if (c) {
        switch (k) {
          case 'welcome': cfg = { ch: ch(c.ch), msg: clean(c.msg, 500), card: c.card !== false, roles: (c.roles || []).map(role).filter(Boolean).slice(0, 10), dm: clean(c.dm, 1000) || null, leave: !!c.leave, leaveCh: ch(c.leaveCh), leaveMsg: clean(c.leaveMsg, 300) }; break;
          case 'leveling': cfg = { announce: c.announce === 'off' ? 'off' : ch(c.announce) || 'here', msg: clean(c.msg, 300), noxp: (c.noxp || []).map(ch).filter(Boolean), rewards: (c.rewards || []).slice(0, 25).map(r => ({ level: Math.max(1, Math.min(500, +r.level | 0)), role: role(r.role) })).filter(r => r.role) }; break;
          case 'voicehub': cfg = { hub: ch(c.hub) || cur.hub || null, name: clean(c.name, 40) || '{user}\'s room' }; break;
          case 'tickets': cfg = { ...cur, cat: ch(c.cat), staff: (c.staff || []).map(role).filter(Boolean).slice(0, 10), log: ch(c.log), msg: clean(c.msg, 500) }; break;
          case 'starboard': cfg = { ch: ch(c.ch), emoji: clean(c.emoji, 16) || '⭐', min: Math.max(1, Math.min(50, +c.min || 3)), self: !!c.self }; break;
          case 'logging': cfg = { ch: ch(c.ch), cats: Object.fromEntries(['msgs', 'members', 'roles', 'channels', 'server', 'mod', 'voice'].map(x => [x, !!(c.cats || {})[x]])) }; break;
          case 'counters': cfg = { items: (Array.isArray(c.items) ? c.items : cur.items || []).filter(i => ch(i.ch)).map(i => ({ ch: i.ch, kind: ['members', 'humans', 'bots', 'online', 'channels', 'roles'].includes(i.kind) ? i.kind : 'members', fmt: clean(i.fmt, 40) || 'Members: {n}' })) }; break;
          case 'birthdays': cfg = { ...cur, ch: ch(c.ch), role: role(c.role), msg: clean(c.msg, 300) }; break;
          case 'economy': cfg = { name: clean(c.name, 20) || 'coins', emoji: clean(c.emoji, 16) || '🪙', daily: Math.max(1, Math.min(100000, +c.daily || 100)),
            shop: (c.shop || []).slice(0, 25).map(i => ({ id: clean(i.id, 20) || newId(), name: clean(i.name, 60), price: Math.max(0, Math.min(1e9, +i.price | 0)), role: role(i.role), descr: clean(i.descr, 100) })).filter(i => i.name) }; break;
          case 'autoreply': cfg = { items: (c.items || []).slice(0, 50).map(i => ({ trigger: clean(i.trigger, 100), match: ['exact', 'starts', 'contains'].includes(i.match) ? i.match : 'contains', reply: clean(i.reply, 1000), react: clean(i.react, 16) || null })).filter(i => i.trigger && (i.reply || i.react)) }; break;
          case 'feeds': {
            const old = new Map((cur.items || []).map(f => [f.url + f.ch, f.seen]));
            cfg = { items: (c.items || []).slice(0, 10).map(f => ({ url: clean(f.url, 500), ch: ch(f.ch), label: clean(f.label, 40), seen: old.get(clean(f.url, 500) + ch(f.ch)) })).filter(f => /^https:\/\//.test(f.url) && f.ch) };
            break;
          }
          case 'suggestions': cfg = { ch: ch(c.ch) }; break;
          case 'fun': cfg = {}; break;
        }
      }
      const on = b.on === undefined ? !!(this.one('SELECT on_ FROM tools WHERE sid=? AND k=?', sid, k) || { on_: ON_BY_DEFAULT.has(k) ? 1 : 0 }).on_ : !!b.on;
      // join-to-create needs a hub channel
      if (k === 'voicehub' && on && !cfg.hub) {
        const cat = this.one("SELECT id FROM channels WHERE sid=? AND kind='category' AND id IN (SELECT cat FROM channels WHERE sid=? AND kind='voice') LIMIT 1", sid, sid);
        cfg.hub = this.sysChannel(sid, { kind: 'voice', name: '➕ Join to create', cat: cat ? cat.id : null });
        this.pushServer(sid);
      }
      this.sql.exec('INSERT INTO tools (sid,k,cfg,on_) VALUES (?,?,?,?) ON CONFLICT(sid,k) DO UPDATE SET cfg=excluded.cfg, on_=excluded.on_', sid, k, JSON.stringify(cfg), on ? 1 : 0);
      if (k === 'counters') this.refreshCounters(sid, true);
      if (['birthdays', 'counters', 'feeds'].includes(k)) this.armAlarm();
      if (this.audit) this.audit(sid, me.id, 'server.tools', null, { name: k });
      this.commandsChanged(SYS_APP, sid);
      return this.toolsState(me, sid);
    },
    addCounter(me, sid, b) {
      this.need(me.id, sid, 'manageServer');
      const kind = ['members', 'humans', 'bots', 'online', 'channels', 'roles'].includes(b.kind) ? b.kind : 'members';
      const label = { members: 'Members', humans: 'Humans', bots: 'Bots', online: 'Online', channels: 'Channels', roles: 'Roles' }[kind];
      const fmtS = clean(b.fmt, 40) || `${label}: {n}`;
      const id = this.sysChannel(sid, { kind: 'voice', name: fmt(fmtS, { n: this.counterValue(sid, kind) }), ow: [{ t: 'role', id: sid, allow: 'view', deny: 'connect' }], after: null });
      const cfg = this.toolCfg(sid, 'counters');
      cfg.items = [...(cfg.items || []), { ch: id, kind, fmt: fmtS }];
      this.sql.exec('INSERT INTO tools (sid,k,cfg,on_) VALUES (?,?,?,1) ON CONFLICT(sid,k) DO UPDATE SET cfg=excluded.cfg, on_=1', sid, 'counters', JSON.stringify(cfg));
      // counters live at the top
      this.sql.exec('UPDATE channels SET pos=-1 WHERE id=?', id);
      this.pushServer(sid);
      this.armAlarm();
      return this.toolsState(me, sid);
    },
    createPanel(me, sid, b) {
      this.need(me.id, sid, 'manageRoles');
      const ch = this.channel(String(b.ch || ''));
      if (!ch || ch.sid !== sid) bad('Pick a channel');
      const mode = ['buttons', 'select', 'reactions'].includes(b.mode) ? b.mode : 'buttons';
      const s = this.srv(sid);
      const myTop = this.ridsOf(sid, me.id).reduce((m, r) => Math.max(m, (s.roles.find(x => x.id === r) || { pos: 0 }).pos), 0);
      const owner = this.server(sid).owner === me.id;
      const roles = (Array.isArray(b.roles) ? b.roles : []).slice(0, 20).map(r => {
        const role = this.one('SELECT * FROM roles WHERE id=? AND sid=?', String(r.role || ''), sid);
        if (!role || role.id === sid || role.managed) bad('Pick real roles');
        if (!owner && role.pos >= myTop) forbid(`${role.name} is above your highest role`);
        if (/(^|,)(admin|manageServer|manageRoles|ban|kick)(,|$)/.test(role.perms)) bad(`${role.name} has moderator powers. Hand that one out by hand.`);
        return { role: role.id, emoji: clean(r.emoji, 64) || null, label: clean(r.label, 80) || role.name };
      });
      if (!roles.length) bad('Add at least one role');
      if (mode === 'reactions' && roles.some(r => !r.emoji)) bad('Reaction menus need an emoji for every role');
      const id = newId();
      const title = clean(b.title, 100) || 'Pick your roles';
      this.sql.exec('INSERT INTO panels (id,sid,ch,mode,title,descr,roles,single) VALUES (?,?,?,?,?,?,?,?)', id, sid, ch.id, mode, title, clean(b.descr, 500) || null, JSON.stringify(roles), b.single ? 1 : 0);
      const view = this.panelView(this.one('SELECT * FROM panels WHERE id=?', id));
      const m = this.sys(ch.id, view);
      this.sql.exec('UPDATE panels SET mid=? WHERE id=?', m.id, id);
      if (mode === 'reactions') for (const r of roles) this.sysReact(m.id, r.emoji);
      return this.toolsState(me, sid);
    },
    panelView(p) {
      const roles = JSON.parse(p.roles);
      const embed = { type: 'rich', title: p.title, desc: (p.descr ? p.descr + '\n\n' : '') + (p.mode === 'reactions' ? roles.map(r => `${r.emoji} ${r.label}`).join('\n') : ''), color: '#ff5a36' };
      if (!embed.desc) delete embed.desc;
      if (p.mode === 'reactions') return { body: '', embeds: [embed] };
      if (p.mode === 'select') return { body: '', embeds: [embed], comps: [{ type: 'row', items: [{ type: 'select', kind: 'string', id: 'rrs:' + p.id, placeholder: 'Pick roles', min: 0, max: p.single ? 1 : roles.length, options: roles.map(r => ({ label: r.label, value: r.role, emoji: r.emoji })) }] }] };
      const rows = [];
      for (let i = 0; i < roles.length; i += 5) rows.push({ type: 'row', items: roles.slice(i, i + 5).map(r => ({ type: 'button', style: 'secondary', label: r.label, emoji: r.emoji, id: `rr:${p.id}:${r.role}` })) });
      return { body: '', embeds: [embed], comps: rows };
    },
    deletePanel(me, id) {
      const p = this.one('SELECT * FROM panels WHERE id=?', id);
      if (!p) missing('Not found');
      this.need(me.id, p.sid, 'manageRoles');
      if (p.mid) this.dropMsg(p.mid);
      this.sql.exec('DELETE FROM panels WHERE id=?', id);
      return this.toolsState(me, p.sid);
    },
    postTicketPanel(me, sid, b) {
      this.need(me.id, sid, 'manageServer');
      const ch = this.channel(String(b.ch || ''));
      if (!ch || ch.sid !== sid) bad('Pick a channel');
      const cfg = this.toolCfg(sid, 'tickets');
      this.sys(ch.id, { body: '', embeds: [{ type: 'rich', title: 'Need help?', desc: cfg.msg || 'Open a ticket and the staff will get back to you privately.', color: '#5b8def' }],
        comps: [{ type: 'row', items: [{ type: 'button', style: 'primary', label: 'Open a ticket', emoji: '🎫', id: 'tk:open' }] }] });
      return json({ ok: true });
    },
    setTag(me, sid, name, b) {
      this.need(me.id, sid, 'manageMessages');
      const n = clean(name, 32).toLowerCase();
      if (!/^[a-z0-9_-]{1,32}$/.test(n)) bad('Tag names use letters, numbers, - and _');
      const body = clean(b.body, 2000);
      if (!body) bad('Write something');
      this.sql.exec('INSERT INTO tags (sid,name,body,by) VALUES (?,?,?,?) ON CONFLICT(sid,name) DO UPDATE SET body=excluded.body', sid, n, body, me.id);
      this.commandsChanged(SYS_APP, sid);
      return json({ ok: true });
    },
    levels(me, sid, url) {
      if (!this.isMember(sid, me.id)) missing('Server not found');
      const rows = this.all('SELECT uid, xp, lvl, msgs FROM xp WHERE sid=? ORDER BY lvl DESC, xp DESC LIMIT 100', sid);
      return json({ rows, users: this.usersMap(new Set(rows.map(r => r.uid))) });
    },

    async routeServer(route, me, p, req, url) {
      const body = () => this.body(req);
      switch (route) {
        case 'GET /servers/:/tools': return this.toolsState(me, p[1]);
        case 'PUT /servers/:/tools/:': return this.setTool(me, p[1], p[3], await body());
        case 'POST /servers/:/counters': return this.addCounter(me, p[1], await body());
        case 'POST /servers/:/panels': return this.createPanel(me, p[1], await body());
        case 'DELETE /panels/:': return this.deletePanel(me, p[1]);
        case 'POST /servers/:/ticketpanel': return this.postTicketPanel(me, p[1], await body());
        case 'PUT /servers/:/tags/:': return this.setTag(me, p[1], p[3], await body());
        case 'DELETE /servers/:/tags/:': this.need(me.id, p[1], 'manageMessages'); this.sql.exec('DELETE FROM tags WHERE sid=? AND name=?', p[1], p[3]); return json({ ok: true });
        case 'GET /servers/:/levels': return this.levels(me, p[1], url);
        case 'POST /translate': {
          const b = await body();
          this.throttle(me.id, 'tr', 10, 60000);
          const m = b.mid ? this.one('SELECT * FROM messages WHERE id=?', String(b.mid)) : null;
          if (m && !this.canSee(this.channel(m.ch), me.id)) missing('Message not found');
          if (m && m.e2e) bad('Encrypted messages stay on your device, so they can\'t be translated');
          const text = m ? m.body : clean(b.text, 2000);
          if (!text) bad('Nothing to translate');
          const out = await this.translateText(text, clean(b.to, 30) || 'English').catch(() => null);
          if (!out) bad('Translation isn\'t working right now');
          return json({ text: out });
        }
      }
      return prev.routeServer.call(this, route, me, p, req, url);
    },
  });
}

function tttWinner(b) {
  const L = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
  for (const [a, c, d] of L) if (b[a] && b[a] === b[c] && b[a] === b[d]) return b[a];
  return b.every(Boolean) ? 3 : 0;
}
function parseDay(s) {
  const t = String(s || '').trim().toLowerCase();
  let m = /^(\d{1,2})[-/.](\d{1,2})$/.exec(t);
  let mo, d;
  if (m) { mo = +m[1]; d = +m[2]; }
  else {
    const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    m = /^([a-z]+)\s*(\d{1,2})$/.exec(t) || /^(\d{1,2})\s*([a-z]+)$/.exec(t);
    if (!m) return null;
    const [w, n] = isNaN(+m[1]) ? [m[1], +m[2]] : [m[2], +m[1]];
    mo = months.indexOf(w.slice(0, 3)) + 1; d = n;
  }
  if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1])) return null;
  return String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return 'Feed'; } };
const dec = (s) => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, '\'').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
export function parseFeed(xml) {
  const out = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/g) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/g) || [];
  for (const b of blocks) {
    const tag = (n) => { const m = new RegExp(`<${n}[^>]*>([\\s\\S]*?)</${n}>`).exec(b); return m ? m[1] : ''; };
    const title = dec(tag('title'));
    let link = dec(tag('link'));
    if (!link) { const m = /<link[^>]*href="([^"]+)"/.exec(b); if (m) link = m[1]; }
    const id = dec(tag('guid')) || dec(tag('id')) || link || title;
    const date = Date.parse(dec(tag('pubDate')) || dec(tag('published')) || dec(tag('updated'))) || null;
    const summary = dec(tag('description')) || dec(tag('summary')) || dec(tag('media:description'));
    if (title) out.push({ id, title, link: /^https?:\/\//.test(link) ? link : null, ts: date, summary });
  }
  return out;
}
