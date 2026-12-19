// Developer platform: apps with bot accounts, install links with permissions,
// slash / user / message commands with typed options and autocomplete,
// interactions (commands, buttons, select menus, modals) delivered over the
// gateway or an HTTP endpoint, rich embeds, message components, webhooks,
// gateway intents, per-bot rate limits, bot voice and the app directory.
// installBots(proto) wraps the methods it extends; the built-in Suspense app
// (tools.js) answers its interactions in-process through toolInteraction().
import { json, bad, forbid, missing, newId, token, hex, HttpError, timeOf } from './util.js';
import { proxied } from './features.js';
import { ALL } from '../public/js/perms.js';

export const SYS_APP = 'suspense';
export const SYS_BOT = 'suspensebot';
const clean = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const NAME_RX = /^[a-z0-9_-]{1,32}$/;
const OPT_TYPES = ['string', 'int', 'number', 'bool', 'user', 'channel', 'role'];
const BTN = ['primary', 'secondary', 'success', 'danger', 'link'];
const INTENTS = ['content', 'members', 'presence'];
const IACT_TTL = 15 * 60000;
const COLOR = /^#[0-9a-f]{6}$/i;

export function migrateBots(sql, addCol) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS apps (id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, descr TEXT NOT NULL DEFAULT '', avatar TEXT, bot TEXT NOT NULL,
      url TEXT, secret TEXT NOT NULL, public INTEGER NOT NULL DEFAULT 0, intents TEXT NOT NULL DEFAULT '', perms TEXT NOT NULL DEFAULT 'view,send,embed,attach,react,readHistory',
      tags TEXT, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS commands (id TEXT PRIMARY KEY, app TEXT NOT NULL, sid TEXT, type INTEGER NOT NULL DEFAULT 1, name TEXT NOT NULL, descr TEXT NOT NULL DEFAULT '',
      opts TEXT, perm TEXT, dm INTEGER NOT NULL DEFAULT 1);
    CREATE INDEX IF NOT EXISTS commands_app ON commands(app);
    CREATE TABLE IF NOT EXISTS installs (app TEXT NOT NULL, sid TEXT NOT NULL DEFAULT '', uid TEXT NOT NULL DEFAULT '', by TEXT NOT NULL, role TEXT, at INTEGER NOT NULL, PRIMARY KEY (app, sid, uid));
    CREATE TABLE IF NOT EXISTS iacts (id TEXT PRIMARY KEY, token TEXT NOT NULL, app TEXT NOT NULL, uid TEXT NOT NULL, ch TEXT, mid TEXT, kind TEXT NOT NULL, data TEXT, resp TEXT, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS eph (id TEXT PRIMARY KEY, uid TEXT NOT NULL, ch TEXT NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS webhooks (id TEXT PRIMARY KEY, sid TEXT NOT NULL, ch TEXT NOT NULL, name TEXT NOT NULL, avatar TEXT, token TEXT NOT NULL, by TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS webhooks_ch ON webhooks(ch);
  `);
  addCol('users', 'bot INTEGER NOT NULL DEFAULT 0');
  addCol('messages', 'comps TEXT');
  addCol('messages', 'meta TEXT');
  addCol('roles', 'managed TEXT');
}

// ---------- validation ----------
async function mediaUrl(core, v) {
  const s = clean(v, 600);
  if (!s) return null;
  if (/^[0-9a-z]{11}$/.test(s) && core.one('SELECT 1 AS x FROM files WHERE id=?', s)) return '/f/' + s;
  if (s.startsWith('/f/') && /^\/f\/[0-9a-z]{11}$/.test(s)) return s;
  if (!/^https:\/\/[^\s]+$/i.test(s)) return null;
  return proxied(core.env.PROXY_KEY, s);
}
const linkUrl = (v) => { const s = clean(v, 600); return /^https?:\/\/[^\s<>]+$/i.test(s) ? s : null; };
const emojiOf = (v) => { const s = clean(v, 64); return s || null; };

export async function cleanEmbeds(core, list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const e of list.slice(0, 10)) {
    if (!e || typeof e !== 'object') continue;
    const o = { type: 'rich' };
    if (e.title) o.title = clean(e.title, 256);
    if (e.desc || e.description) o.desc = clean(e.desc || e.description, 4096);
    if (e.url) o.url = linkUrl(e.url);
    if (typeof e.color === 'string' && COLOR.test(e.color)) o.color = e.color;
    else if (typeof e.color === 'number') o.color = '#' + (e.color & 0xffffff).toString(16).padStart(6, '0');
    if (e.author && typeof e.author === 'object') o.author = { name: clean(e.author.name, 256), url: linkUrl(e.author.url), icon: await mediaUrl(core, e.author.icon || e.author.icon_url) };
    if (Array.isArray(e.fields)) o.fields = e.fields.slice(0, 25).map(f => ({ name: clean(f && f.name, 256), value: clean(f && f.value, 1024), inline: !!(f && f.inline) })).filter(f => f.name || f.value);
    if (e.image) o.image = await mediaUrl(core, typeof e.image === 'object' ? e.image.url : e.image);
    if (e.thumb || e.thumbnail) o.thumb = await mediaUrl(core, typeof (e.thumb || e.thumbnail) === 'object' ? (e.thumb || e.thumbnail).url : (e.thumb || e.thumbnail));
    if (e.footer) o.footer = typeof e.footer === 'object' ? { text: clean(e.footer.text, 2048), icon: await mediaUrl(core, e.footer.icon || e.footer.icon_url) } : { text: clean(e.footer, 2048) };
    if (e.ts || e.timestamp) { const t = typeof (e.ts || e.timestamp) === 'number' ? (e.ts || e.timestamp) : Date.parse(e.ts || e.timestamp); if (t) o.ts = t; }
    if (!o.title && !o.desc && !o.fields && !o.image && !o.author) continue;
    out.push(o);
  }
  const size = JSON.stringify(out).length;
  if (size > 20000) bad('Embeds are too big');
  return out.length ? out : null;
}

function cleanButton(b) {
  const style = BTN.includes(b.style) ? b.style : 'secondary';
  const o = { type: 'button', style, label: clean(b.label, 80), emoji: emojiOf(b.emoji), disabled: !!b.disabled };
  if (style === 'link') { o.url = linkUrl(b.url); if (!o.url) bad('Link buttons need a url'); }
  else { o.id = clean(b.id || b.custom_id, 100); if (!o.id) bad('Buttons need an id'); }
  if (!o.label && !o.emoji) bad('Buttons need a label or emoji');
  return o;
}
function cleanSelect(s) {
  const kind = ['string', 'user', 'role', 'channel'].includes(s.kind) ? s.kind : 'string';
  const o = { type: 'select', kind, id: clean(s.id || s.custom_id, 100), placeholder: clean(s.placeholder, 150), disabled: !!s.disabled };
  if (!o.id) bad('Select menus need an id');
  o.min = Math.max(0, Math.min(25, s.min == null ? 1 : +s.min | 0));
  o.max = Math.max(1, Math.min(25, s.max == null ? 1 : +s.max | 0));
  if (kind === 'string') {
    o.options = (Array.isArray(s.options) ? s.options : []).slice(0, 25).map(x => ({ label: clean(x.label, 100), value: clean(x.value, 100), desc: clean(x.desc || x.description, 100) || null, emoji: emojiOf(x.emoji), default: !!x.default })).filter(x => x.label && x.value);
    if (!o.options.length) bad('Select menus need options');
    o.max = Math.min(o.max, o.options.length);
  }
  o.min = Math.min(o.min, o.max);
  return o;
}
export async function cleanComps(core, list, depth = 0) {
  if (!Array.isArray(list)) return null;
  const out = [];
  let count = 0;
  for (const c of list.slice(0, 20)) {
    if (!c || typeof c !== 'object') continue;
    const t = c.type;
    if (t === 'row') {
      const items = (Array.isArray(c.items || c.components) ? (c.items || c.components) : []).slice(0, 5);
      if (items.some(i => i.type === 'select')) out.push({ type: 'row', items: [cleanSelect(items.find(i => i.type === 'select'))] });
      else out.push({ type: 'row', items: items.map(cleanButton) });
      count += items.length;
    } else if (t === 'text') out.push({ type: 'text', content: clean(c.content, 4000) });
    else if (t === 'separator') out.push({ type: 'separator', big: !!c.big });
    else if (t === 'section') {
      const a = c.accessory;
      out.push({ type: 'section', text: clean(c.text, 4000), accessory: a ? (a.type === 'button' ? cleanButton(a) : { type: 'thumb', url: await mediaUrl(core, a.url) }) : null });
    } else if (t === 'gallery') {
      const items = [];
      for (const g of (Array.isArray(c.items) ? c.items : []).slice(0, 10)) { const u = await mediaUrl(core, g && (g.url || g)); if (u) items.push({ url: u, desc: clean(g && g.desc, 200) || null }); }
      if (items.length) out.push({ type: 'gallery', items });
    } else if (t === 'container' && depth === 0) {
      const inner = await cleanComps(core, c.items || c.components, 1);
      out.push({ type: 'container', color: COLOR.test(c.color || '') ? c.color : null, items: inner || [] });
    }
    count++;
  }
  if (count > 40) bad('Too many components');
  return out.length ? out : null;
}

function cleanOptions(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) bad('options must be a list');
  if (list.length > 25) bad('Up to 25 options');
  const seen = new Set();
  let optional = false;
  return list.map(o => {
    const name = clean(o && o.name, 32).toLowerCase();
    if (!NAME_RX.test(name) || seen.has(name)) bad('Bad option name: ' + name);
    seen.add(name);
    const type = OPT_TYPES.includes(o.type) ? o.type : 'string';
    const req = !!o.required;
    if (req && optional) bad('Required options go first');
    if (!req) optional = true;
    const out = { name, desc: clean(o.desc || o.description, 100), type, required: req };
    if (Array.isArray(o.choices) && ['string', 'int', 'number'].includes(type)) out.choices = o.choices.slice(0, 25).map(c => ({ name: clean(c.name, 100), value: type === 'string' ? clean(c.value, 100) : +c.value }));
    if (o.auto || o.autocomplete) out.auto = !out.choices;
    if (o.min != null) out.min = +o.min;
    if (o.max != null) out.max = +o.max;
    return out;
  });
}

// ---------- the mixin ----------
export function installBots(P) {
  const prev = {};
  for (const k of ['api', 'auth', 'send', 'userPublic', 'msgOut', 'postMessage', 'editMessage', 'deleteMessage', 'serverPayload', 'routeServer', 'history', 'react', 'removeMember', 'deleteChannel', 'deleteServer'])
    prev[k] = P[k];

  Object.assign(P, {
    // ---------- auth + rate limits ----------
    auth(req) {
      const hd = req.headers.get('authorization') || '';
      if (hd.startsWith('Bot ')) {
        const s = this.one('SELECT uid FROM sessions WHERE token=?', hd.slice(4));
        if (!s) return null;
        return this.one('SELECT * FROM users WHERE id=?', s.uid);
      }
      return prev.auth.call(this, req);
    },
    async api(req, url) {
      const p = url.pathname.replace(/^\/api/, '').split('/').filter(Boolean);
      const route = `${req.method} /${p.map((x, i) => (i % 2 === 1 ? ':' : x)).join('/')}`;
      // routes that use their own credentials
      if (req.method === 'POST' && p[0] === 'webhooks' && p.length === 3) return this.runWebhook(p[1], p[2], await req.json().catch(() => bad('Bad JSON')), url);
      if (p[0] === 'interactions' && p.length === 4) {
        const b = req.method === 'GET' ? {} : await req.json().catch(() => bad('Bad JSON'));
        if (req.method === 'POST' && p[3] === 'callback') return this.callback(p[1], p[2], b);
        if (req.method === 'POST' && p[3] === 'followup') return this.followup(p[1], p[2], b);
        if (req.method === 'PATCH' && p[3] === 'original') return this.editOriginal(p[1], p[2], b);
      }
      const me = this.auth(req);
      if (me && me.bot) {
        try { this.throttle(me.id, 'botapi', 50, 1000); } catch { throw new HttpError(429, 'Rate limited: 50 requests a second'); }
        const blocked = ['POST /servers', 'POST /friends', 'POST /claim', 'POST /invites/:', 'POST /mfa/:', 'POST /apps', 'POST /logout'];
        if (blocked.includes(route)) forbid('Bots can\'t do that');
      }
      return prev.api.call(this, req, url);
    },

    // ---------- bot users ----------
    userPublic(u) {
      const o = prev.userPublic.call(this, u);
      if (o && u.bot) { o.bot = u.bot === 2 ? 'system' : true; o.presence = 'online'; }
      return o;
    },
    appOf(uid) { return this.one('SELECT * FROM apps WHERE bot=?', uid); },
    botIntents(uid) {
      if (!this._botIntents) this._botIntents = new Map(this.all('SELECT bot, intents FROM apps').map(a => [a.bot, new Set(a.intents.split(',').filter(Boolean))]));
      return this._botIntents.get(uid);
    },
    ensureSystemApp() {
      if (this._sysOk) return;
      if (!this.one('SELECT 1 AS x FROM users WHERE id=?', SYS_BOT)) {
        this.sql.exec("INSERT INTO users (id,name,display,pass,salt,color,created,bot,bio) VALUES (?,?,?,'','',?,?,2,?)", SYS_BOT, 'suspense', 'Suspense', '#ff5a36', Date.now(), 'Built-in tools: leveling, welcome, roles, tickets, giveaways and more.');
      }
      if (!this.one('SELECT 1 AS x FROM apps WHERE id=?', SYS_APP)) {
        this.sql.exec("INSERT INTO apps (id,owner,name,descr,bot,secret,public,intents,created) VALUES (?,?,?,?,?,?,0,'content,members,presence',?)", SYS_APP, SYS_BOT, 'Suspense', 'Built-in tools', SYS_BOT, token(), Date.now());
      }
      this._sysOk = true;
    },

    // gateway intents: bots without the content intent get message bodies blanked
    send(uids, msg) {
      if (!this._botIntents && !this.one('SELECT 1 AS x FROM apps LIMIT 1')) return prev.send.call(this, uids, msg);
      const list = [...new Set(uids)];
      const humans = [], bots = [];
      for (const u of list) (this.botIntents(u) ? bots : humans).push(u);
      if (humans.length) prev.send.call(this, humans, msg);
      for (const b of bots) {
        const it = this.botIntents(b);
        if (msg.t === 'presence' && !it.has('presence')) continue;
        if ((msg.t === 'member.add' || msg.t === 'member.remove') && !it.has('members')) continue;
        if ((msg.t === 'msg' || msg.t === 'msg.edit') && msg.msg && !it.has('content')) {
          const m = msg.msg;
          const mine = m.author === b || (m.body || '').includes(`<@${b}>`);
          const dm = !this.one('SELECT sid FROM channels WHERE id=?', m.ch)?.sid;
          if (!mine && !dm) { prev.send.call(this, [b], { ...msg, msg: { ...m, body: '', embeds: undefined, att: [] } }); continue; }
        }
        prev.send.call(this, [b], msg);
      }
    },
    async history(me, chId, url) {
      const r = prev.history.call(this, me, chId, url);
      if (!me.bot || me.bot === 2) return r;
      const it = this.botIntents(me.id);
      if (it && it.has('content')) return r;
      const d = await r.json();
      d.messages = d.messages.map(m => (m.author === me.id || (m.body || '').includes(`<@${me.id}>`)) ? m : { ...m, body: '', embeds: undefined, att: [] });
      return json(d);
    },

    // ---------- messages from apps ----------
    msgOut(m) {
      const o = prev.msgOut.call(this, m);
      if (m.comps) o.comps = JSON.parse(m.comps);
      if (m.meta) {
        const x = JSON.parse(m.meta);
        if (x.as) o.as = x.as;
        if (x.app) o.app = x.app;
        if (x.iact) o.iact = x.iact;
        if (x.loading) o.loading = true;
      }
      return o;
    },
    // insert a message written by an app (bot, webhook or built-in tool)
    appMessage(chId, author, p, meta = {}) {
      const ch = this.channel(chId);
      if (!ch) missing('Channel not found');
      if (p.ephemeral) {
        const out = { id: newId(), ch: chId, author, body: p.body || '', kind: 'msg', flags: 0, att: [], reactions: [], embeds: p.embeds || undefined, comps: p.comps || undefined, ephemeral: true, ...this.metaOut(meta) };
        this.sql.exec('INSERT INTO eph (id,uid,ch,data,at) VALUES (?,?,?,?,?)', out.id, p.ephemeral, chId, JSON.stringify(out), Date.now());
        prev.send.call(this, [p.ephemeral], { t: 'msg', msg: out, users: this.usersFor([out]) });
        return out;
      }
      const id = newId();
      const flags = (p.silent ? 1 : 0) | (/@(everyone|here)\b/.test(p.body || '') && p.everyone ? 16 : 0);
      this.sql.exec('INSERT INTO messages (id,ch,author,body,reply,att,flags,embeds,comps,meta,kind) VALUES (?,?,?,?,?,?,?,?,?,?,?)', id, chId, author, p.body || '', p.reply || null,
        p.att && p.att.length ? JSON.stringify(p.att) : null, flags, p.embeds ? JSON.stringify(p.embeds) : null, p.comps ? JSON.stringify(p.comps) : null,
        Object.keys(meta).length ? JSON.stringify(meta) : null, p.kind || 'msg');
      this.sql.exec('UPDATE channels SET last=? WHERE id=?', id, chId);
      const out = this.msgOut(this.one('SELECT * FROM messages WHERE id=?', id));
      this.send(this.audience(ch), { t: 'msg', msg: out, users: this.usersFor([out]) });
      if (this.afterAppMessage) this.afterAppMessage(ch, out);
      return out;
    },
    metaOut(meta) { const o = {}; if (meta.as) o.as = meta.as; if (meta.app) o.app = meta.app; if (meta.iact) o.iact = meta.iact; if (meta.loading) o.loading = true; return o; },
    // edit an app's message in place (also ephemeral ones)
    appEdit(mid, p) {
      const e = this.one('SELECT * FROM eph WHERE id=?', mid);
      if (e) {
        const cur = JSON.parse(e.data);
        const next = { ...cur, ...(p.body !== undefined ? { body: p.body } : {}), ...(p.embeds !== undefined ? { embeds: p.embeds || undefined } : {}), ...(p.comps !== undefined ? { comps: p.comps || undefined } : {}) };
        delete next.loading;
        this.sql.exec('UPDATE eph SET data=? WHERE id=?', JSON.stringify(next), mid);
        prev.send.call(this, [e.uid], { t: 'msg.edit', msg: next });
        return next;
      }
      const m = this.one('SELECT * FROM messages WHERE id=?', mid);
      if (!m) missing('Message not found');
      const meta = m.meta ? JSON.parse(m.meta) : {};
      delete meta.loading;
      this.sql.exec('UPDATE messages SET body=?, embeds=?, comps=?, meta=?, edited=? WHERE id=?',
        p.body !== undefined ? p.body : m.body, p.embeds !== undefined ? (p.embeds ? JSON.stringify(p.embeds) : null) : m.embeds,
        p.comps !== undefined ? (p.comps ? JSON.stringify(p.comps) : null) : m.comps, Object.keys(meta).length ? JSON.stringify(meta) : null, p.quiet ? m.edited : (m.meta && JSON.parse(m.meta).loading ? null : m.edited), mid);
      const out = this.msgOut(this.one('SELECT * FROM messages WHERE id=?', mid));
      this.send(this.audience(this.channel(m.ch)), { t: 'msg.edit', msg: out });
      return out;
    },
    async payloadOf(b) {
      const body = clean(b.body != null ? b.body : b.content != null ? b.content : b.text, 4000);
      const embeds = await cleanEmbeds(this, b.embeds);
      const comps = await cleanComps(this, b.components || b.comps);
      if (!body && !embeds && !comps) bad('Message is empty');
      return { body, embeds, comps };
    },
    // bots post through the normal endpoint and may add embeds + components
    postMessage(me, chId, b, opts = {}) {
      if (me && me.bot && (b.embeds || b.components)) {
        return (async () => {
          const ch = this.channel(chId);
          if (!ch || !this.canSee(ch, me.id)) missing('Channel not found');
          this.throttle(me.id, 'msg', 8, 5000);
          if (ch.sid) this.checkCanPost(me, ch);
          const p = await this.payloadOf(b);
          if (b.reply) { const r = this.one('SELECT id FROM messages WHERE id=? AND ch=?', String(b.reply), chId); if (r) p.reply = r.id; }
          return json(this.appMessage(chId, me.id, p, { app: this.appOf(me.id)?.id }));
        })();
      }
      return prev.postMessage.call(this, me, chId, b, opts);
    },
    editMessage(me, id, b) {
      if (me && me.bot && (b.embeds !== undefined || b.components !== undefined)) {
        return (async () => {
          const m = this.one('SELECT * FROM messages WHERE id=?', id);
          if (!m || m.author !== me.id) missing('Message not found');
          const p = {};
          if (b.body !== undefined || b.content !== undefined) p.body = clean(b.body ?? b.content, 4000);
          if (b.embeds !== undefined) p.embeds = await cleanEmbeds(this, b.embeds);
          if (b.components !== undefined) p.comps = await cleanComps(this, b.components);
          return json(this.appEdit(id, p));
        })();
      }
      return prev.editMessage.call(this, me, id, b);
    },
    deleteMessage(me, id) {
      const e = this.one('SELECT * FROM eph WHERE id=?', id);
      if (e) {
        if (e.uid !== me.id) missing('Message not found');
        this.sql.exec('DELETE FROM eph WHERE id=?', id);
        prev.send.call(this, [me.id], { t: 'msg.gone', id, ch: e.ch });
        return json({ ok: true });
      }
      return prev.deleteMessage.call(this, me, id);
    },

    // ---------- apps (developer portal) ----------
    appPublic(a, full) {
      const bot = this.one('SELECT name, avatar FROM users WHERE id=?', a.bot) || {};
      const o = { id: a.id, name: a.name, descr: a.descr, avatar: a.avatar || bot.avatar || null, bot: a.bot, botName: bot.name, public: !!a.public, perms: a.perms.split(',').filter(Boolean),
        tags: a.tags ? JSON.parse(a.tags) : [], servers: this.one("SELECT COUNT(*) AS n FROM installs WHERE app=? AND sid<>''", a.id).n, created: a.created, system: a.id === SYS_APP };
      if (full) Object.assign(o, { url: a.url || '', intents: a.intents.split(',').filter(Boolean), secret: a.secret, owner: a.owner, commands: this.commandsOf(a.id, null) });
      return o;
    },
    myApp(me, id) {
      const a = this.one('SELECT * FROM apps WHERE id=?', id);
      if (!a || id === SYS_APP) missing('App not found');
      if (a.owner !== me.id && a.bot !== me.id) forbid('That isn\'t your app');
      return a;
    },
    createApp(me, b) {
      if (me.guest) forbid('Save your account first');
      this.throttle(me.id, 'app', 5, 3600000);
      if (this.one('SELECT COUNT(*) AS n FROM apps WHERE owner=?', me.id).n >= 25) bad('You have 25 apps already');
      const name = clean(b.name, 32);
      if (!name) bad('Give your app a name');
      const id = newId(), bot = newId();
      let uname = name.toLowerCase().replace(/[^a-z0-9_.]/g, '').slice(0, 18) || 'bot';
      while (this.one('SELECT 1 AS x FROM users WHERE name=?', uname)) uname = uname.slice(0, 18) + Math.floor(Math.random() * 9000 + 1000);
      this.sql.exec("INSERT INTO users (id,name,display,pass,salt,color,created,bot) VALUES (?,?,?,'','',?,?,1)", bot, uname, name, '#5b8def', Date.now());
      this.sql.exec('INSERT INTO apps (id,owner,name,bot,secret,created) VALUES (?,?,?,?,?,?)', id, me.id, name, bot, token(), Date.now());
      const t = 'b.' + token();
      this.sql.exec('INSERT INTO sessions (token,uid,created) VALUES (?,?,?)', t, bot, Date.now());
      this._botIntents = null;
      return json({ app: this.appPublic(this.one('SELECT * FROM apps WHERE id=?', id), true), token: t });
    },
    async updateApp(me, id, b) {
      const a = this.myApp(me, id);
      const set = {};
      if (b.name !== undefined) { set.name = clean(b.name, 32); if (!set.name) bad('Name can\'t be empty'); this.sql.exec('UPDATE users SET display=? WHERE id=?', set.name, a.bot); }
      if (b.descr !== undefined) set.descr = clean(b.descr, 400);
      if (b.avatar !== undefined) { set.avatar = b.avatar ? this.fileMeta(String(b.avatar), me.id).id : null; this.sql.exec('UPDATE users SET avatar=? WHERE id=?', set.avatar, a.bot); }
      if (b.url !== undefined) {
        const u = clean(b.url, 400);
        if (u && !/^https:\/\/[^\s]+$/.test(u)) bad('The endpoint must be an https URL');
        if (u) {
          // the endpoint has to answer a ping with { type: 'pong' }
          const r = await this.postSigned(a, u, { type: 'ping' }).catch(() => null);
          if (!r || r.type !== 'pong') bad('Your endpoint didn\'t answer the ping with {"type":"pong"}');
        }
        set.url = u || null;
      }
      if (b.public !== undefined) set.public = b.public ? 1 : 0;
      if (Array.isArray(b.intents)) set.intents = b.intents.filter(x => INTENTS.includes(x)).join(',');
      if (Array.isArray(b.perms)) set.perms = b.perms.filter(x => ALL.includes(x)).join(',');
      if (Array.isArray(b.tags)) set.tags = JSON.stringify(b.tags.map(t => clean(t, 20)).filter(Boolean).slice(0, 5));
      const keys = Object.keys(set);
      if (keys.length) this.sql.exec(`UPDATE apps SET ${keys.map(k => k + '=?').join(',')} WHERE id=?`, ...keys.map(k => set[k]), id);
      this._botIntents = null;
      const u = this.one('SELECT * FROM users WHERE id=?', a.bot);
      this.send(this.contacts ? this.contacts(a.bot) : [], { t: 'user', user: this.userPublic(u) });
      return json(this.appPublic(this.one('SELECT * FROM apps WHERE id=?', id), true));
    },
    resetToken(me, id) {
      const a = this.myApp(me, id);
      if (a.owner !== me.id) forbid();
      this.sql.exec('DELETE FROM sessions WHERE uid=?', a.bot);
      for (const ws of this.ctx.getWebSockets(a.bot)) { try { ws.close(4001, 'token reset'); } catch {} }
      const t = 'b.' + token();
      this.sql.exec('INSERT INTO sessions (token,uid,created) VALUES (?,?,?)', t, a.bot, Date.now());
      return json({ token: t });
    },
    deleteApp(me, id) {
      const a = this.myApp(me, id);
      if (a.owner !== me.id) forbid();
      for (const i of this.all("SELECT sid FROM installs WHERE app=? AND sid<>''", id)) this.uninstallFrom(i.sid, a);
      this.sql.exec('DELETE FROM installs WHERE app=?', id);
      this.sql.exec('DELETE FROM commands WHERE app=?', id);
      this.sql.exec('DELETE FROM sessions WHERE uid=?', a.bot);
      this.sql.exec('DELETE FROM apps WHERE id=?', id);
      this.sql.exec("UPDATE users SET display=display || ' (deleted)', bot=1 WHERE id=?", a.bot);
      this._botIntents = null;
      return json({ ok: true });
    },
    async postSigned(a, url, body) {
      const raw = JSON.stringify(body);
      const ts = String(Date.now());
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(a.secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      const sig = hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(ts + '.' + raw)));
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 3000);
      try {
        const r = await fetch(url, { method: 'POST', body: raw, signal: ctl.signal, headers: { 'content-type': 'application/json', 'x-suspense-timestamp': ts, 'x-suspense-signature': sig, 'user-agent': 'Suspense-Interactions/1' } });
        if (!r.ok) return null;
        return await r.json();
      } finally { clearTimeout(t); }
    },

    // ---------- commands ----------
    commandsOf(app, sid) {
      return this.all('SELECT * FROM commands WHERE app=? AND ' + (sid ? 'sid=?' : 'sid IS NULL') + ' ORDER BY type, name', ...(sid ? [app, sid] : [app])).map(c => this.cmdOut(c));
    },
    cmdOut(c) { return { id: c.id, app: c.app, sid: c.sid, type: c.type, name: c.name, desc: c.descr, opts: c.opts ? JSON.parse(c.opts) : [], perm: c.perm, dm: !!c.dm }; },
    putCommands(me, appId, sid, list) {
      const a = this.myApp(me, appId);
      if (!Array.isArray(list)) bad('Send a list of commands');
      if (list.length > 100) bad('Up to 100 commands');
      if (sid && !this.one('SELECT 1 AS x FROM installs WHERE app=? AND sid=?', a.id, sid)) missing('The app isn\'t in that server');
      const seen = new Set();
      const rows = list.map(c => {
        const type = c.type === 2 || c.type === 'user' ? 2 : c.type === 3 || c.type === 'message' ? 3 : 1;
        const name = type === 1 ? clean(c.name, 32).toLowerCase() : clean(c.name, 32);
        if (type === 1 ? !NAME_RX.test(name) : !name) bad('Bad command name: ' + name);
        const key = type + ':' + name.toLowerCase();
        if (seen.has(key)) bad('Duplicate command: ' + name);
        seen.add(key);
        return { type, name, descr: type === 1 ? clean(c.desc || c.description, 100) : '', opts: type === 1 ? cleanOptions(c.options || c.opts) : [], perm: c.perm && ALL.includes(c.perm) ? c.perm : null, dm: c.dm === false ? 0 : 1 };
      });
      this.sql.exec('DELETE FROM commands WHERE app=? AND ' + (sid ? 'sid=?' : 'sid IS NULL'), ...(sid ? [a.id, sid] : [a.id]));
      for (const r of rows) this.sql.exec('INSERT INTO commands (id,app,sid,type,name,descr,opts,perm,dm) VALUES (?,?,?,?,?,?,?,?,?)', newId(), a.id, sid || null, r.type, r.name, r.descr, JSON.stringify(r.opts), r.perm, r.dm);
      this.commandsChanged(a.id, sid);
      return json(this.commandsOf(a.id, sid));
    },
    commandsChanged(appId, sid) {
      const to = new Set();
      for (const i of this.all('SELECT sid, uid FROM installs WHERE app=?', appId)) {
        if (i.sid && (!sid || i.sid === sid)) for (const u of this.serverAudience(i.sid)) to.add(u);
        if (i.uid) to.add(i.uid);
      }
      if (to.size) prev.send.call(this, [...to], { t: 'commands' });
    },
    // every command usable in a channel: built-in tools + server apps + the user's own apps
    channelCommands(me, chId) {
      const ch = this.channel(chId);
      if (!this.canSee(ch, me.id)) missing('Channel not found');
      const out = [];
      if (this.toolCommands) for (const c of this.toolCommands(ch, me)) out.push({ ...c, app: SYS_APP, appName: 'Suspense', bot: SYS_BOT });
      const apps = new Map();
      const add = (appId) => { if (!apps.has(appId)) { const a = this.one('SELECT * FROM apps WHERE id=?', appId); if (a) apps.set(appId, a); } };
      if (ch.sid) for (const i of this.all("SELECT app FROM installs WHERE sid=?", ch.sid)) add(i.app);
      for (const i of this.all("SELECT app FROM installs WHERE uid=?", me.id)) add(i.app);
      const perms = ch.sid ? this.permsIn(me.id, ch) : null;
      if (perms && !perms.has('commands')) return json({ commands: out.filter(c => c.local) });
      for (const a of apps.values()) {
        const viaServer = ch.sid && this.one('SELECT 1 AS x FROM installs WHERE app=? AND sid=?', a.id, ch.sid);
        for (const c of this.all('SELECT * FROM commands WHERE app=? AND (sid IS NULL OR sid=?)', a.id, ch.sid || '')) {
          if (!ch.sid && !c.dm) continue;
          if (c.perm && perms && !perms.has(c.perm) && !perms.has('admin')) continue;
          if (!viaServer && c.sid) continue;
          out.push({ ...this.cmdOut(c), appName: a.name, bot: a.bot, avatar: a.avatar });
        }
      }
      return json({ commands: out });
    },

    // ---------- installs ----------
    installApp(me, appId, b) {
      const a = this.one('SELECT * FROM apps WHERE id=?', appId);
      if (!a || appId === SYS_APP) missing('App not found');
      if (!a.public && a.owner !== me.id) forbid('This app is private');
      if (b.user) {
        this.sql.exec('INSERT OR IGNORE INTO installs (app,sid,uid,by,at) VALUES (?,?,?,?,?)', a.id, '', me.id, me.id, Date.now());
        prev.send.call(this, [me.id], { t: 'commands' });
        return json({ ok: true });
      }
      const sid = String(b.sid || '');
      const s = this.server(sid);
      if (!s || !this.isMember(sid, me.id)) missing('Server not found');
      this.need(me.id, sid, 'manageServer');
      if (this.one('SELECT 1 AS x FROM bans WHERE sid=? AND uid=?', sid, a.bot)) bad('That app is banned from this server');
      const want = (Array.isArray(b.perms) ? b.perms : a.perms.split(',')).filter(x => ALL.includes(x));
      const mine = this.permsIn(me.id, sid);
      const perms = want.filter(x => mine.has(x) || mine.has('admin'));
      if (!this.isMember(sid, a.bot)) {
        this.sql.exec('INSERT INTO members (sid,uid,joined,onboarded) VALUES (?,?,?,1)', sid, a.bot, Date.now());
        // its own role, placed just under the installer's top role
        const rid = newId();
        const top = this.one('SELECT MAX(pos) AS p FROM roles WHERE sid=?', sid).p || 0;
        this.sql.exec('INSERT INTO roles (id,sid,name,color,pos,perms,managed) VALUES (?,?,?,?,?,?,?)', rid, sid, a.name, null, Math.max(1, top), perms.join(','), a.id);
        this.sql.exec('INSERT INTO mroles (sid,uid,rid) VALUES (?,?,?)', sid, a.bot, rid);
        this.sql.exec('INSERT OR REPLACE INTO installs (app,sid,uid,by,role,at) VALUES (?,?,?,?,?,?)', a.id, sid, '', me.id, rid, Date.now());
        const sys = this.one("SELECT id FROM channels WHERE sid=? AND kind='text' ORDER BY pos, id LIMIT 1", sid);
        if (sys) this.systemMessage(sys.id, a.bot, 'join');
        if (this.audit) this.audit(sid, me.id, 'app.add', a.bot, { name: a.name, perms });
        this.send(this.serverAudience(sid), { t: 'member.add', sid, user: this.getUser(a.bot), online: !!this.online(a.bot) });
        this.pushServer(sid);
        this.send([a.bot], { t: 'server', server: this.serverPayload(s, a.bot), users: this.usersMap(this.serverAudience(sid)) });
      }
      this.commandsChanged(a.id, sid);
      return json({ ok: true, sid });
    },
    uninstallFrom(sid, a) {
      const inst = this.one('SELECT * FROM installs WHERE app=? AND sid=?', a.id, sid);
      if (inst && inst.role) { this.sql.exec('DELETE FROM mroles WHERE rid=?', inst.role); this.sql.exec('DELETE FROM roles WHERE id=?', inst.role); }
      this.sql.exec('DELETE FROM installs WHERE app=? AND sid=?', a.id, sid);
      this.sql.exec('DELETE FROM commands WHERE app=? AND sid=?', a.id, sid);
      if (this.isMember(sid, a.bot)) prev.removeMember.call(this, sid, a.bot);
      this.pushServer(sid);
      this.commandsChanged(a.id, null);
    },
    removeApp(me, sid, appId) {
      this.need(me.id, sid, 'manageServer');
      const a = this.one('SELECT * FROM apps WHERE id=?', appId);
      if (!a) missing('App not found');
      this.uninstallFrom(sid, a);
      if (this.audit) this.audit(sid, me.id, 'app.remove', a.bot, { name: a.name });
      return json({ ok: true });
    },
    removeMember(sid, uid) {
      // kicking or banning an app's bot uninstalls the app
      const a = this.one('SELECT * FROM apps WHERE bot=?', uid);
      if (a && this.one('SELECT 1 AS x FROM installs WHERE app=? AND sid=?', a.id, sid)) {
        const inst = this.one('SELECT role FROM installs WHERE app=? AND sid=?', a.id, sid);
        if (inst && inst.role) { this.sql.exec('DELETE FROM mroles WHERE rid=?', inst.role); this.sql.exec('DELETE FROM roles WHERE id=?', inst.role); }
        this.sql.exec('DELETE FROM installs WHERE app=? AND sid=?', a.id, sid);
        this.sql.exec('DELETE FROM commands WHERE app=? AND sid=?', a.id, sid);
      }
      return prev.removeMember.call(this, sid, uid);
    },
    serverApps(me, sid) {
      if (!this.isMember(sid, me.id)) missing('Server not found');
      const list = this.all("SELECT * FROM installs WHERE sid=?", sid).map(i => {
        const a = this.one('SELECT * FROM apps WHERE id=?', i.app);
        return a ? { ...this.appPublic(a), by: i.by, at: i.at, role: i.role, commands: this.all('SELECT COUNT(*) AS n FROM commands WHERE app=? AND (sid IS NULL OR sid=?)', a.id, sid)[0].n } : null;
      }).filter(Boolean);
      return json({ apps: list, users: this.usersMap(new Set(list.map(a => a.by))) });
    },
    serverPayload(s, uid) {
      const o = prev.serverPayload.call(this, s, uid);
      if (o && o.roles) {
        const managed = new Map(this.all('SELECT id, managed FROM roles WHERE sid=? AND managed IS NOT NULL', s.id).map(r => [r.id, r.managed]));
        if (managed.size) o.roles = o.roles.map(r => managed.has(r.id) ? { ...r, managed: managed.get(r.id) } : r);
      }
      return o;
    },
    directory(url) {
      const q = clean(url.searchParams.get('q'), 40).toLowerCase();
      let rows = this.all('SELECT * FROM apps WHERE public=1 ORDER BY created DESC LIMIT 200');
      if (q) rows = rows.filter(a => a.name.toLowerCase().includes(q) || a.descr.toLowerCase().includes(q) || (a.tags || '').toLowerCase().includes(q));
      return json({ apps: rows.map(a => this.appPublic(a)).sort((a, b) => b.servers - a.servers) });
    },

    // ---------- interactions ----------
    async interact(me, b) {
      this.throttle(me.id, 'iact', 25, 5000);
      const kind = b.kind;
      let app, ch, mid = null, data = {}, msg = null;
      if (kind === 'command' || kind === 'autocomplete') {
        ch = this.channel(String(b.ch || ''));
        if (!this.canSee(ch, me.id)) missing('Channel not found');
        const cmdId = String(b.cmd || '');
        if (cmdId.startsWith('b:')) {
          app = this.one('SELECT * FROM apps WHERE id=?', SYS_APP);
          data = { name: cmdId.slice(2), options: b.options || {}, target: b.target || null, focused: b.focused || null, type: b.type || 1 };
        } else {
          const c = this.one('SELECT * FROM commands WHERE id=?', cmdId);
          if (!c) missing('That command is gone');
          app = this.one('SELECT * FROM apps WHERE id=?', c.app);
          const usable = (ch.sid && this.one('SELECT 1 AS x FROM installs WHERE app=? AND sid=?', c.app, ch.sid)) || this.one('SELECT 1 AS x FROM installs WHERE app=? AND uid=?', c.app, me.id);
          if (!usable) forbid('That app isn\'t available here');
          if (ch.sid) {
            const pm = this.permsIn(me.id, ch);
            if (!pm.has('commands')) forbid('You can\'t use commands here');
            if (c.perm && !pm.has(c.perm) && !pm.has('admin')) forbid('You don\'t have permission to use that');
          }
          const cmd = this.cmdOut(c);
          const resolved = { users: {}, channels: {}, roles: {} };
          data = { id: c.id, name: c.name, type: c.type, options: kind === 'autocomplete' ? (b.options || {}) : this.resolveOptions(cmd, b.options || {}, ch, resolved), resolved, focused: b.focused || null };
          if (c.type === 2) { const u = this.one('SELECT * FROM users WHERE id=?', String(b.target || '')); if (!u) missing('No one by that id'); data.target = u.id; resolved.users[u.id] = this.userPublic(u); }
          if (c.type === 3) { const t = this.one('SELECT * FROM messages WHERE id=? AND ch=?', String(b.target || ''), ch.id); if (!t) missing('Message not found'); data.target = t.id; data.message = this.msgOut(t); }
        }
      } else if (kind === 'component') {
        mid = String(b.mid || '');
        const e = this.one('SELECT * FROM eph WHERE id=?', mid);
        const m = e ? JSON.parse(e.data) : this.one('SELECT * FROM messages WHERE id=?', mid);
        if (!m) missing('Message not found');
        if (e && e.uid !== me.id) missing('Message not found');
        msg = e ? m : this.msgOut(m);
        ch = this.channel(msg.ch);
        if (!this.canSee(ch, me.id) && !e) missing('Message not found');
        const comp = this.findComp(msg.comps || [], String(b.id || ''));
        if (!comp || comp.disabled) bad('That button doesn\'t work anymore');
        const appId = (msg.app) || (this.appOf(msg.author) || {}).id || (msg.author === SYS_BOT ? SYS_APP : null);
        app = this.one('SELECT * FROM apps WHERE id=?', appId || '');
        if (!app) bad('That app is gone');
        data = { id: comp.id, kind: comp.type, values: comp.type === 'select' ? this.checkValues(comp, b.values, ch) : undefined };
      } else if (kind === 'modal') {
        const parent = this.one('SELECT * FROM iacts WHERE id=? AND uid=?', String(b.iid || ''), me.id);
        if (!parent) bad('That form expired. Try again');
        app = this.one('SELECT * FROM apps WHERE id=?', parent.app);
        ch = this.channel(parent.ch);
        mid = parent.mid;
        const fields = {};
        for (const [k, v] of Object.entries(b.fields || {}).slice(0, 5)) fields[clean(k, 100)] = clean(v, 4000);
        data = { id: clean(b.id, 100), fields };
      } else bad('Unknown interaction');
      if (!app) missing('App not found');
      const id = newId(), tok = token();
      this.sql.exec('DELETE FROM iacts WHERE at<?', Date.now() - IACT_TTL);
      this.sql.exec('DELETE FROM eph WHERE at<?', Date.now() - 6 * 3600000);
      this.sql.exec('INSERT INTO iacts (id,token,app,uid,ch,mid,kind,data,at) VALUES (?,?,?,?,?,?,?,?,?)', id, tok, app.id, me.id, ch ? ch.id : null, mid, kind, JSON.stringify(data), Date.now());
      const ia = { id, token: tok, kind, app: app.id, ch: ch ? ch.id : null, sid: ch ? ch.sid : null, mid, data, user: this.userPublic(me), message: msg || undefined,
        perms: ch && ch.sid ? [...this.permsIn(me.id, ch)] : null, roles: ch && ch.sid ? this.ridsOf(ch.sid, me.id) : null };
      let resp;
      if (app.id === SYS_APP) resp = await this.toolInteraction(ia, me);
      else if (app.id === 'demoapppomo' && this.demoBotInteraction) resp = this.demoBotInteraction(ia, me);
      else if (app.url) resp = await this.postSigned(app, app.url, { type: 'interaction', ...ia }).catch(() => null);
      else {
        if (!this.online(app.bot)) return json({ error: `${app.name} is offline right now` }, 503);
        prev.send.call(this, [app.bot], { t: 'interaction', interaction: ia });
        resp = await new Promise((res) => {
          (this.iwait ||= new Map()).set(id, res);
          setTimeout(() => { if (this.iwait.get(id) === res) { this.iwait.delete(id); res(null); } }, 3000);
        });
      }
      if (!resp) return json({ error: `${app.name} didn't respond` }, 504);
      return json(await this.applyResponse(this.one('SELECT * FROM iacts WHERE id=?', id), resp));
    },
    findComp(list, id) {
      for (const c of list) {
        if (c.type === 'row') for (const i of c.items) if (i.id === id) return i;
        if (c.type === 'section' && c.accessory && c.accessory.id === id) return c.accessory;
        if (c.type === 'container') { const f = this.findComp(c.items || [], id); if (f) return f; }
      }
      return null;
    },
    checkValues(comp, values, ch) {
      const v = (Array.isArray(values) ? values : []).map(x => clean(x, 100));
      if (v.length < comp.min || v.length > comp.max) bad(`Pick ${comp.min === comp.max ? comp.min : `${comp.min} to ${comp.max}`}`);
      if (comp.kind === 'string' && v.some(x => !comp.options.some(o => o.value === x))) bad('Bad choice');
      if (comp.kind === 'user' && v.some(x => !this.one('SELECT 1 AS x FROM users WHERE id=?', x))) bad('Bad choice');
      if (comp.kind === 'role' && v.some(x => !this.one('SELECT 1 AS x FROM roles WHERE id=? AND sid=?', x, ch.sid || ''))) bad('Bad choice');
      if (comp.kind === 'channel' && v.some(x => !this.one('SELECT 1 AS x FROM channels WHERE id=? AND sid=?', x, ch.sid || ''))) bad('Bad choice');
      return v;
    },
    resolveOptions(cmd, given, ch, resolved) {
      const out = {};
      for (const o of cmd.opts) {
        let v = given[o.name];
        if (v === undefined || v === null || v === '') { if (o.required) bad(`Fill in ${o.name}`); continue; }
        if (o.type === 'string') { v = clean(v, 6000); if (o.min != null && v.length < o.min) bad(`${o.name} is too short`); if (o.max != null && v.length > o.max) bad(`${o.name} is too long`); }
        else if (o.type === 'int' || o.type === 'number') {
          v = +v;
          if (!Number.isFinite(v) || (o.type === 'int' && !Number.isInteger(v))) bad(`${o.name} needs a ${o.type === 'int' ? 'whole number' : 'number'}`);
          if (o.min != null && v < o.min) bad(`${o.name} must be at least ${o.min}`);
          if (o.max != null && v > o.max) bad(`${o.name} must be at most ${o.max}`);
        } else if (o.type === 'bool') v = v === true || v === 'true' || v === 1;
        else if (o.type === 'user') { const u = this.one('SELECT * FROM users WHERE id=? OR name=?', String(v), String(v).replace(/^@/, '').toLowerCase()); if (!u) bad(`No one called ${v}`); v = u.id; resolved.users[u.id] = this.userPublic(u); }
        else if (o.type === 'channel') { const c = this.one('SELECT * FROM channels WHERE id=? AND sid=?', String(v), ch.sid || ''); if (!c) bad(`Pick a channel for ${o.name}`); v = c.id; resolved.channels[c.id] = { id: c.id, name: c.name, kind: c.kind }; }
        else if (o.type === 'role') { const r = this.one('SELECT * FROM roles WHERE id=? AND sid=?', String(v), ch.sid || ''); if (!r) bad(`Pick a role for ${o.name}`); v = r.id; resolved.roles[r.id] = { id: r.id, name: r.name, color: r.color }; }
        if (o.choices && !o.choices.some(c => c.value === v)) bad(`Pick one of the choices for ${o.name}`);
        out[o.name] = v;
      }
      return out;
    },
    iactBy(id, tok) {
      const ia = this.one('SELECT * FROM iacts WHERE id=?', id);
      if (!ia || ia.token !== tok || Date.now() - ia.at > IACT_TTL) throw new HttpError(404, 'Unknown or expired interaction');
      return ia;
    },
    async callback(id, tok, b) {
      const ia = this.iactBy(id, tok);
      const w = this.iwait && this.iwait.get(id);
      if (w) { this.iwait.delete(id); w(b); return json({ ok: true }); }
      if (ia.resp) bad('Already answered');
      await this.applyResponse(ia, b);
      return json({ ok: true });
    },
    // turns an app's answer into a message, an edit, a form or choices
    async applyResponse(ia, r) {
      const app = this.one('SELECT * FROM apps WHERE id=?', ia.app);
      const data = JSON.parse(ia.data || '{}');
      const type = r.type;
      const mark = (v) => this.sql.exec('UPDATE iacts SET resp=? WHERE id=?', v, ia.id);
      if (type === 'choices') return { type, choices: (Array.isArray(r.choices) ? r.choices : []).slice(0, 25).map(c => ({ name: clean(c.name, 100), value: typeof c.value === 'number' ? c.value : clean(c.value, 100) })) };
      if (type === 'modal') {
        if (ia.kind === 'modal' || ia.kind === 'autocomplete') bad('Can\'t open a form from here');
        const m = r.modal || r;
        const fields = (Array.isArray(m.fields) ? m.fields : []).slice(0, 5).map(f => ({ id: clean(f.id, 100), label: clean(f.label, 45), style: f.style === 'long' ? 'long' : 'short', required: f.required !== false,
          min: f.min != null ? Math.max(0, +f.min | 0) : null, max: f.max != null ? Math.min(4000, +f.max | 0) : null, placeholder: clean(f.placeholder, 100), value: clean(f.value, 4000) })).filter(f => f.id && f.label);
        if (!fields.length) bad('Forms need fields');
        mark('modal');
        return { type, modal: { iid: ia.id, id: clean(m.id, 100), title: clean(m.title, 45) || app.name, fields } };
      }
      if (type === 'pong' || type === 'ack') { mark('ack'); return { type: 'ack' }; }
      const meta = { app: app.id, iact: ia.kind === 'command' ? { name: data.type === 1 || !data.type ? '/' + data.name : data.name, uid: ia.uid } : undefined };
      if (type === 'defer') {
        const out = this.appMessage(ia.ch, app.bot, { body: '', ephemeral: r.ephemeral ? ia.uid : null }, { ...meta, loading: true });
        mark(out.id);
        return { type, msg: out };
      }
      const src = r.msg || r;
      if (type === 'update') {
        if (!ia.mid) bad('Nothing to update');
        const m = this.one('SELECT author FROM messages WHERE id=?', ia.mid) || this.one('SELECT uid AS author FROM eph WHERE id=?', ia.mid);
        if (!m) missing('Message not found');
        // only the fields the app sent change
        const part = { quiet: true };
        if (src.body !== undefined || src.content !== undefined) part.body = clean(src.body ?? src.content, 4000);
        if (src.embeds !== undefined) part.embeds = app.id === SYS_APP ? src.embeds : await cleanEmbeds(this, src.embeds);
        if (src.components !== undefined || src.comps !== undefined) part.comps = app.id === SYS_APP ? (src.comps ?? src.components) : await cleanComps(this, src.components ?? src.comps);
        const out = this.appEdit(ia.mid, part);
        mark('update');
        return { type, msg: out };
      }
      // a plain message (the default); the built-in app's cards skip cleaning
      const p = app.id === SYS_APP ? { body: src.body || '', embeds: src.embeds || null, comps: src.comps || null } : await this.payloadOf(src);
      if (r.reply && ia.mid) p.reply = ia.mid;
      if (r.silent) p.silent = true;
      const out = this.appMessage(ia.ch, app.bot, { ...p, ephemeral: r.ephemeral ? ia.uid : null }, meta);
      mark(out.id);
      return { type: 'message', msg: out };
    },
    async followup(id, tok, b) {
      const ia = this.iactBy(id, tok);
      const app = this.one('SELECT * FROM apps WHERE id=?', ia.app);
      const p = await this.payloadOf(b);
      // a deferred placeholder gets replaced by the first follow-up
      if (ia.resp && /^[0-9a-z]{11}$/.test(ia.resp)) {
        const m = this.one('SELECT meta FROM messages WHERE id=?', ia.resp) || this.one('SELECT data AS meta FROM eph WHERE id=?', ia.resp);
        if (m && m.meta && JSON.parse(m.meta).loading) return json(this.appEdit(ia.resp, p));
      }
      return json(this.appMessage(ia.ch, app.bot, { ...p, ephemeral: b.ephemeral ? ia.uid : null }, { app: app.id }));
    },
    async editOriginal(id, tok, b) {
      const ia = this.iactBy(id, tok);
      if (!ia.resp || !/^[0-9a-z]{11}$/.test(ia.resp)) missing('No original response');
      const p = {};
      if (b.body !== undefined || b.content !== undefined) p.body = clean(b.body ?? b.content, 4000);
      if (b.embeds !== undefined) p.embeds = await cleanEmbeds(this, b.embeds);
      if (b.components !== undefined) p.comps = await cleanComps(this, b.components);
      return json(this.appEdit(ia.resp, p));
    },

    // ---------- webhooks ----------
    whOut(w, withToken) { return { id: w.id, ch: w.ch, sid: w.sid, name: w.name, avatar: w.avatar, by: w.by, created: w.created, url: withToken ? `/api/webhooks/${w.id}/${w.token}` : undefined }; },
    listWebhooks(me, sid) {
      this.need(me.id, sid, 'manageWebhooks');
      const rows = this.all('SELECT * FROM webhooks WHERE sid=? ORDER BY created', sid);
      return json({ webhooks: rows.map(w => this.whOut(w, true)), users: this.usersMap(new Set(rows.map(w => w.by))) });
    },
    createWebhook(me, chId, b) {
      const ch = this.channel(chId);
      if (!ch || !ch.sid || !['text', 'news', 'forum', 'media'].includes(ch.kind)) missing('Channel not found');
      if (!this.can(me.id, ch, 'manageWebhooks')) forbid('You can\'t manage webhooks here');
      if (this.one('SELECT COUNT(*) AS n FROM webhooks WHERE ch=?', chId).n >= 15) bad('A channel can have 15 webhooks');
      const id = 'w' + newId().slice(1);
      const name = clean(b.name, 32) || 'Captain Hook';
      this.sql.exec('INSERT INTO webhooks (id,sid,ch,name,avatar,token,by,created) VALUES (?,?,?,?,?,?,?,?)', id, ch.sid, chId, name, b.avatar ? this.fileMeta(String(b.avatar), me.id).id : null, token(), me.id, Date.now());
      if (this.audit) this.audit(ch.sid, me.id, 'webhook.create', null, { name, ch: chId });
      return json(this.whOut(this.one('SELECT * FROM webhooks WHERE id=?', id), true));
    },
    updateWebhook(me, id, b) {
      const w = this.one('SELECT * FROM webhooks WHERE id=?', id);
      if (!w) missing('Webhook not found');
      this.need(me.id, w.sid, 'manageWebhooks');
      if (b.name !== undefined) this.sql.exec('UPDATE webhooks SET name=? WHERE id=?', clean(b.name, 32) || w.name, id);
      if (b.avatar !== undefined) this.sql.exec('UPDATE webhooks SET avatar=? WHERE id=?', b.avatar ? this.fileMeta(String(b.avatar), me.id).id : null, id);
      if (b.ch) { const c = this.channel(String(b.ch)); if (!c || c.sid !== w.sid) bad('Pick a channel in this server'); this.sql.exec('UPDATE webhooks SET ch=? WHERE id=?', c.id, id); }
      if (b.reset) this.sql.exec('UPDATE webhooks SET token=? WHERE id=?', token(), id);
      return json(this.whOut(this.one('SELECT * FROM webhooks WHERE id=?', id), true));
    },
    deleteWebhook(me, id) {
      const w = this.one('SELECT * FROM webhooks WHERE id=?', id);
      if (!w) missing('Webhook not found');
      this.need(me.id, w.sid, 'manageWebhooks');
      this.sql.exec('DELETE FROM webhooks WHERE id=?', id);
      if (this.audit) this.audit(w.sid, me.id, 'webhook.delete', null, { name: w.name });
      return json({ ok: true });
    },
    async runWebhook(id, tok, b, url) {
      const w = this.one('SELECT * FROM webhooks WHERE id=?', id);
      if (!w || w.token !== tok) missing('Unknown webhook');
      try { this.throttle(id, 'wh', 5, 2000); } catch { throw new HttpError(429, 'Rate limited: 5 messages every 2 seconds'); }
      // GitHub sends its own shape; turn pushes into a readable embed
      if (b && b.repository && b.commits) b = githubPayload(b);
      const p = await this.payloadOf({ body: b.body ?? b.content ?? b.text, embeds: b.embeds });
      const name = clean(b.username || b.name, 32) || w.name;
      const av = b.avatar_url ? await mediaUrl(this, b.avatar_url) : w.avatar ? '/f/' + w.avatar : null;
      const out = this.appMessage(w.ch, w.id, p, { as: { name, avatar: av, hook: true } });
      return url.searchParams.get('wait') === 'true' ? json(out) : new Response(null, { status: 204 });
    },

    // ---------- bot voice ----------
    async botVoice(me, chId, b) {
      if (!me.bot) forbid('Only bots use this');
      const ch = this.channel(chId);
      if (!ch || !ch.sid || !['voice', 'stage'].includes(ch.kind) || !this.isMember(ch.sid, me.id)) missing('Voice channel not found');
      if (!this.can(me.id, ch, 'connect')) forbid('Missing the connect permission');
      const here = this.one('SELECT * FROM ghosts WHERE ch=? AND uid=?', chId, me.id);
      if (b.action === 'join') {
        for (const g of this.all('SELECT ch FROM ghosts WHERE uid=?', me.id)) if (g.ch !== chId) this.ghostUpdate(g.ch, me.id, null);
        if (!here) {
          const st = { muted: !this.can(me.id, ch, 'speak'), deaf: true, video: false, screen: false, since: Date.now(), bot: true, dev: 'desktop' };
          this.sql.exec('INSERT OR REPLACE INTO ghosts (ch, uid, state) VALUES (?,?,?)', chId, me.id, JSON.stringify(st));
          this.send(this.audience(ch), { t: 'voice', ch: chId, cid: 'g' + me.id, uid: me.id, state: { ch: chId, ghost: true, ...st } });
        }
        return json({ ok: true });
      }
      if (!here) bad('Join the channel first');
      if (b.action === 'leave') { this.ghostUpdate(chId, me.id, null); return json({ ok: true }); }
      if (b.action === 'stop') { this.ghostUpdate(chId, me.id, { playing: null, started: null }); return json({ ok: true }); }
      if (b.action === 'play') {
        if (!this.can(me.id, ch, 'speak')) forbid('Missing the speak permission');
        let src = clean(b.src, 600);
        if (/^[0-9a-z]{11}$/.test(src)) { const f = this.one('SELECT mime FROM files WHERE id=?', src); if (!f || !f.mime.startsWith('audio/')) bad('That file isn\'t audio'); src = '/f/' + src; }
        else if (!/^https:\/\/[^\s]+$/.test(src)) bad('Play an uploaded audio file id or an https URL');
        const vol = Math.max(0, Math.min(1, b.volume == null ? 1 : +b.volume));
        this.ghostUpdate(chId, me.id, { playing: src, started: Date.now(), vol, loop: !!b.loop, title: clean(b.title, 100) || null });
        return json({ ok: true });
      }
      bad('action is join, leave, play or stop');
    },

    // ---------- clean-ups ----------
    deleteChannel(me, id) {
      const r = prev.deleteChannel.call(this, me, id);
      this.sql.exec('DELETE FROM webhooks WHERE ch=?', id);
      return r;
    },
    deleteServer(me, sid) {
      const r = prev.deleteServer.call(this, me, sid);
      this.sql.exec('DELETE FROM webhooks WHERE sid=?', sid);
      this.sql.exec('DELETE FROM installs WHERE sid=?', sid);
      this.sql.exec('DELETE FROM commands WHERE sid=?', sid);
      return r;
    },

    // ---------- routes ----------
    async routeServer(route, me, p, req, url) {
      const body = () => this.body(req);
      switch (route) {
        case 'GET /apps': return json({ apps: this.all('SELECT * FROM apps WHERE owner=? ORDER BY created', me.id).map(a => this.appPublic(a, true)) });
        case 'POST /apps': return this.createApp(me, await body());
        case 'GET /apps/:': { const a = this.one('SELECT * FROM apps WHERE id=?', p[1]); if (!a || (!a.public && a.owner !== me.id) || a.id === SYS_APP) missing('App not found'); return json(this.appPublic(a, a.owner === me.id)); }
        case 'PATCH /apps/:': return this.updateApp(me, p[1], await body());
        case 'DELETE /apps/:': return this.deleteApp(me, p[1]);
        case 'POST /apps/:/token': return this.resetToken(me, p[1]);
        case 'POST /apps/:/install': return this.installApp(me, p[1], await body());
        case 'DELETE /apps/:/install': this.sql.exec("DELETE FROM installs WHERE app=? AND uid=?", p[1], me.id); prev.send.call(this, [me.id], { t: 'commands' }); return json({ ok: true });
        case 'GET /apps/:/commands': return json(this.commandsOf(this.myApp(me, p[1]).id, null));
        case 'PUT /apps/:/commands': return this.putCommands(me, p[1], null, await body());
        case 'GET /apps/:/servers/:/commands': return json(this.commandsOf(this.myApp(me, p[1]).id, p[3]));
        case 'PUT /apps/:/servers/:/commands': return this.putCommands(me, p[1], p[3], await body());
        case 'GET /me/apps': return json({ apps: this.all("SELECT a.* FROM installs i JOIN apps a ON a.id=i.app WHERE i.uid=?", me.id).map(a => this.appPublic(a)) });
        case 'GET /directory': return this.directory(url);
        case 'GET /servers/:/apps': return this.serverApps(me, p[1]);
        case 'DELETE /servers/:/apps/:': return this.removeApp(me, p[1], p[3]);
        case 'GET /channels/:/commands': return this.channelCommands(me, p[1]);
        case 'POST /interactions': return this.interact(me, await body());
        case 'GET /servers/:/webhooks': return this.listWebhooks(me, p[1]);
        case 'POST /channels/:/webhooks': return this.createWebhook(me, p[1], await body());
        case 'PATCH /webhooks/:': return this.updateWebhook(me, p[1], await body());
        case 'DELETE /webhooks/:': return this.deleteWebhook(me, p[1]);
        case 'POST /channels/:/voice': return this.botVoice(me, p[1], await body());
      }
      return prev.routeServer.call(this, route, me, p, req, url);
    },
  });
}

function githubPayload(b) {
  const repo = b.repository.full_name || b.repository.name;
  const branch = String(b.ref || '').replace('refs/heads/', '');
  const lines = b.commits.slice(0, 5).map(c => `[\`${String(c.id).slice(0, 7)}\`](${c.url}) ${String(c.message).split('\n')[0].slice(0, 80)} - ${c.author && c.author.name}`);
  return { username: 'GitHub', embeds: [{ title: `[${repo}:${branch}] ${b.commits.length} new commit${b.commits.length === 1 ? '' : 's'}`, url: b.compare, desc: lines.join('\n'), color: '#7c5cff', author: b.sender ? { name: b.sender.login, icon: b.sender.avatar_url } : undefined }] };
}
