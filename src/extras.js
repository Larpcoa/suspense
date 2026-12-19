// Things from other apps: stories (24 h, sealed for friends when everyone has
// keys), check-ins, live location, chat themes, message effects, canvases
// (sealed in encrypted chats), away auto-replies and AI catch-up recaps.
import { json, bad, forbid, missing, newId, str } from './util.js';
import { checkEnvelope } from './privacy.js';

export const THEMES = ['default', 'dusk', 'ocean', 'forest', 'ember', 'grape', 'sakura', 'mono'];
export const EFFECTS = ['confetti', 'balloons', 'fireworks', 'hearts', 'lasers', 'slam'];
const STORY_TTL = 24 * 3600000;
const AUTO_EVERY = 6 * 3600000;
const F_AUTO = 256;

export function migrateExtras(sql, addCol) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS stories (id TEXT PRIMARY KEY, uid TEXT NOT NULL, kind TEXT NOT NULL, file TEXT, body TEXT, bg TEXT, e2e TEXT, at INTEGER NOT NULL, expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS stories_uid ON stories(uid, expires);
    CREATE TABLE IF NOT EXISTS story_views (story TEXT NOT NULL, uid TEXT NOT NULL, at INTEGER NOT NULL, react TEXT, PRIMARY KEY (story, uid));
    CREATE TABLE IF NOT EXISTS checkins (id TEXT PRIMARY KEY, uid TEXT NOT NULL, ch TEXT NOT NULL, mid TEXT NOT NULL, due INTEGER NOT NULL, note TEXT, state TEXT NOT NULL DEFAULT 'active');
    CREATE TABLE IF NOT EXISTS canvases (ch TEXT PRIMARY KEY, body TEXT NOT NULL DEFAULT '', e2e TEXT, rev INTEGER NOT NULL DEFAULT 0, by TEXT, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS autoreplied (uid TEXT NOT NULL, other TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (uid, other));
  `);
  addCol('channels', 'theme TEXT');
  addCol('messages', 'fx TEXT');
  addCol('messages', 'loc TEXT');
}

const cleanLoc = (l) => {
  if (!l || typeof l !== 'object') bad('Bad location');
  const lat = +l.lat, lng = +l.lng;
  if (!(lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180)) bad('Bad location');
  const out = { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, acc: Math.min(100000, Math.max(0, Math.round(+l.acc || 0))) };
  if (l.until) { const u = +l.until; if (!(u > Date.now() - 60000 && u < Date.now() + 8 * 3600000 + 60000)) bad('Live location lasts up to 8 hours'); out.until = u; }
  if (l.stopped) out.stopped = true;
  if (l.name) out.name = String(l.name).slice(0, 80);
  return out;
};

export function installExtras(P) {
  const prev = {};
  for (const k of ['postMessage', 'msgOut', 'chanOut', 'dmPayload', 'alarm', 'routeServer'])
    prev[k] = P[k];

  Object.assign(P, {
    chanOut(c) {
      const o = prev.chanOut.call(this, c);
      if (o && c && c.theme) o.theme = c.theme;
      return o;
    },
    dmPayload(chId) {
      const d = prev.dmPayload.call(this, chId);
      const c = this.channel(chId);
      if (c && c.theme) d.theme = c.theme;
      return d;
    },
    msgOut(m) {
      const o = prev.msgOut.call(this, m);
      if (m.fx) o.fx = m.fx;
      if (m.loc) o.loc = JSON.parse(m.loc);
      return o;
    },

    // effects + plaintext location ride along with a normal message (sealed ones carry them inside)
    extFor(me, ch, b) {
      const out = { fx: null, loc: null };
      if (!b || b.e2e) return out;
      if (b.fx) { if (!EFFECTS.includes(String(b.fx))) bad('Unknown effect'); out.fx = String(b.fx); }
      if (b.loc) { if (ch.sid) bad('Location can only be shared in DMs'); out.loc = JSON.stringify(cleanLoc(b.loc)); }
      return out;
    },
    updateLoc(me, id, b) {
      const m = this.one('SELECT * FROM messages WHERE id=?', id);
      if (!m || m.author !== me.id || !m.loc) missing('Message not found');
      const cur = JSON.parse(m.loc);
      const next = b.stop ? { ...cur, stopped: true, until: Date.now() } : { ...cleanLoc({ ...b.loc, until: cur.until }), until: cur.until };
      if (cur.stopped || (cur.until && cur.until < Date.now())) bad('Sharing already ended');
      this.sql.exec('UPDATE messages SET loc=? WHERE id=?', JSON.stringify(next), id);
      const out = this.msgOut(this.one('SELECT * FROM messages WHERE id=?', id));
      this.send(this.audience(this.channel(m.ch)), { t: 'msg.edit', msg: out });
      return json(out);
    },

    // ---------- themes ----------
    setTheme(me, chId, b) {
      const ch = this.channel(chId);
      if (!ch || !this.canSee(ch, me.id)) missing('Channel not found');
      if (ch.sid) this.need(me.id, ch.sid, 'manageChannels'); else if (ch.kind !== 'dm') bad('Not supported here');
      const theme = String(b.theme || 'default');
      if (!THEMES.includes(theme)) bad('Unknown theme');
      const v = theme === 'default' ? null : theme;
      if ((ch.theme || null) === v) return json({ ok: true, theme });
      this.sql.exec('UPDATE channels SET theme=? WHERE id=?', v, chId);
      this.systemMessage(chId, me.id, 'theme', theme);
      if (ch.sid) this.pushServer(ch.sid); else this.sendDm(chId);
      return json({ ok: true, theme });
    },

    // ---------- check-in ----------
    startCheckin(me, chId, b) {
      const ch = this.channel(chId);
      if (!ch || !this.canSee(ch, me.id) || ch.sid) bad('Check-ins work in DMs');
      const mins = +b.mins;
      if (![1, 15, 30, 60, 120, 240, 480].includes(mins)) bad('Pick one of the times');
      if (this.one("SELECT 1 AS x FROM checkins WHERE uid=? AND ch=? AND state='active'", me.id, chId)) bad('You already have a check-in running here');
      const id = newId(), due = Date.now() + mins * 60000;
      const note = b.note ? String(b.note).slice(0, 120) : null;
      const mid = this.systemMessage(chId, me.id, 'checkin', JSON.stringify({ id, state: 'active', due, note }));
      this.sql.exec('INSERT INTO checkins (id,uid,ch,mid,due,note) VALUES (?,?,?,?,?,?)', id, me.id, chId, mid, due, note);
      this.armAlarm();
      return json({ id, due, mid });
    },
    endCheckin(me, id, state) {
      const c = this.one('SELECT * FROM checkins WHERE id=?', id);
      if (!c || c.uid !== me.id) missing('Check-in not found');
      if (c.state !== 'active') bad('That check-in already ended');
      this.finishCheckin(c, state);
      return json({ ok: true });
    },
    finishCheckin(c, state) {
      this.sql.exec('UPDATE checkins SET state=? WHERE id=?', state, c.id);
      this.sql.exec('UPDATE messages SET body=? WHERE id=?', JSON.stringify({ id: c.id, state, due: c.due, note: c.note }), c.mid);
      const ch = this.channel(c.ch);
      if (!ch) return;
      const m = this.one('SELECT * FROM messages WHERE id=?', c.mid);
      if (m) this.send(this.audience(ch), { t: 'msg.edit', msg: this.msgOut(m) });
      if (state === 'missed') this.systemMessage(c.ch, c.uid, 'checkin.miss', c.id);
    },

    // ---------- stories ----------
    storyAudience(uid) {
      return [uid, ...this.all("SELECT b FROM relations WHERE a=? AND state='friend'", uid).map(r => r.b)];
    },
    postStory(me, b) {
      if (me.bot) forbid();
      this.throttle(me.id, 'story', 20, 3600000);
      if (this.one('SELECT COUNT(*) AS n FROM stories WHERE uid=? AND expires>?', me.id, Date.now()).n >= 30) bad('Up to 30 stories at a time');
      const id = newId(), now = Date.now();
      let kind, file = null, body = null, bg = null, e2e = null;
      if (b.e2e) {
        e2e = checkEnvelope(b.e2e, me.id);
        kind = 'sealed';
        if (b.file) { const f = this.one('SELECT owner FROM files WHERE id=?', String(b.file)); if (!f || f.owner !== me.id) bad('Attachment not found'); file = String(b.file); }
      } else if (b.file) {
        const f = this.one('SELECT owner, mime FROM files WHERE id=?', String(b.file));
        if (!f || f.owner !== me.id || !/^(image|video)\//.test(f.mime)) bad('Stories take a photo or video');
        kind = 'photo'; file = String(b.file); body = b.body ? String(b.body).slice(0, 200) : null;
      } else {
        kind = 'text'; body = str(b.body, 300, 'Story');
        bg = /^[a-z]{3,12}$/.test(String(b.bg || '')) ? String(b.bg) : 'dusk';
      }
      this.sql.exec('INSERT INTO stories (id,uid,kind,file,body,bg,e2e,at,expires) VALUES (?,?,?,?,?,?,?,?,?)', id, me.id, kind, file, body, bg, e2e, now, now + STORY_TTL);
      this.armAlarm();
      const st = this.storyOut(this.one('SELECT * FROM stories WHERE id=?', id), me.id);
      this.send(this.storyAudience(me.id), { t: 'story', story: st });
      return json(st);
    },
    storyOut(s, viewer) {
      const o = { id: s.id, uid: s.uid, kind: s.kind, at: s.at, expires: s.expires };
      if (s.file) o.file = s.file;
      if (s.body) o.body = s.body;
      if (s.bg) o.bg = s.bg;
      if (s.e2e) { o.e2e = JSON.parse(s.e2e); o.ch = 'story'; }
      o.seen = !!this.one('SELECT 1 AS x FROM story_views WHERE story=? AND uid=?', s.id, viewer);
      if (s.uid === viewer) o.views = this.all('SELECT uid, at, react FROM story_views WHERE story=? ORDER BY at DESC', s.id);
      return o;
    },
    storiesFor(me) {
      const ids = this.storyAudience(me.id);
      const rows = this.all(`SELECT * FROM stories WHERE uid IN (${ids.map(() => '?').join(',')}) AND expires>? ORDER BY at`, ...ids, Date.now());
      return json({ stories: rows.map(s => this.storyOut(s, me.id)), users: this.usersMap([...new Set(rows.map(r => r.uid))]) });
    },
    viewStory(me, id, b) {
      const s = this.one('SELECT * FROM stories WHERE id=? AND expires>?', id, Date.now());
      if (!s || !this.storyAudience(s.uid).includes(me.id)) missing('Story not found');
      if (s.uid === me.id) return json({ ok: true });
      const react = b && b.react ? String(b.react).slice(0, 16) : null;
      this.sql.exec('INSERT INTO story_views (story,uid,at,react) VALUES (?,?,?,?) ON CONFLICT(story,uid) DO UPDATE SET react=COALESCE(excluded.react, react)', id, me.id, Date.now(), react);
      this.send([s.uid], { t: 'story.view', id, uid: me.id, react });
      return json({ ok: true });
    },
    deleteStory(me, id) {
      const s = this.one('SELECT * FROM stories WHERE id=?', id);
      if (!s || s.uid !== me.id) missing('Story not found');
      this.dropStory(s);
      return json({ ok: true });
    },
    dropStory(s) {
      this.sql.exec('DELETE FROM story_views WHERE story=?', s.id);
      this.sql.exec('DELETE FROM stories WHERE id=?', s.id);
      if (s.file && !this.one('SELECT 1 AS x FROM messages WHERE att LIKE ? LIMIT 1', `%"${s.file}"%`)) { this.sql.exec('DELETE FROM chunks WHERE fid=?', s.file); this.sql.exec('DELETE FROM files WHERE id=?', s.file); }
      this.send(this.storyAudience(s.uid), { t: 'story.gone', id: s.id, uid: s.uid });
    },

    // ---------- canvas ----------
    getCanvas(me, chId) {
      const ch = this.channel(chId);
      if (!ch || !this.canSee(ch, me.id)) missing('Channel not found');
      const c = this.one('SELECT * FROM canvases WHERE ch=?', chId);
      return json(this.canvasOut(chId, c));
    },
    canvasOut(chId, c) {
      if (!c) return { ch: chId, body: '', rev: 0 };
      const o = { ch: chId, body: c.e2e ? '' : c.body, rev: c.rev, by: c.by, at: c.at };
      if (c.e2e) o.e2e = JSON.parse(c.e2e);
      return o;
    },
    putCanvas(me, chId, b) {
      const ch = this.channel(chId);
      if (!ch || !this.canSee(ch, me.id) || ch.kind === 'voice' || ch.kind === 'stage') missing('Channel not found');
      if (ch.sid) this.checkCanPost(me, ch);
      this.throttle(me.id, 'canvas', 60, 60000);
      const cur = this.one('SELECT * FROM canvases WHERE ch=?', chId);
      const rev = cur ? cur.rev : 0;
      if (+b.rev !== rev) return json({ error: 'Someone else just edited this. Reloaded their version.', code: 'conflict', canvas: this.canvasOut(chId, cur) }, 409);
      let body = '', e2e = null;
      if (b.e2e) e2e = checkEnvelope(b.e2e, me.id);
      else {
        if (this.isE2eChannel(ch) || (!ch.sid && this.dmAllKeyed(ch.id))) bad('This chat is end-to-end encrypted. Refresh the app.');
        body = String(b.body || '');
        if (body.length > 20000) bad('Canvases are capped at 20,000 characters');
      }
      this.sql.exec('INSERT INTO canvases (ch,body,e2e,rev,by,at) VALUES (?,?,?,?,?,?) ON CONFLICT(ch) DO UPDATE SET body=excluded.body, e2e=excluded.e2e, rev=excluded.rev, by=excluded.by, at=excluded.at', chId, body, e2e, rev + 1, me.id, Date.now());
      const out = this.canvasOut(chId, this.one('SELECT * FROM canvases WHERE ch=?', chId));
      this.send(this.audience(ch), { t: 'canvas', canvas: out });
      return json(out);
    },

    // ---------- away auto-reply ----------
    maybeAutoReply(me, ch) {
      if (ch.sid || ch.kind !== 'dm' || me.bot) return;
      const others = this.all('SELECT uid FROM dm_members WHERE ch=? AND uid<>?', ch.id, me.id).map(r => r.uid);
      if (others.length !== 1) return;
      const other = others[0];
      const raw = this.pref(other, 'away');
      if (!raw) return;
      let away;
      try { away = JSON.parse(raw); } catch { return; }
      if (!away || !away.on || !away.text) return;
      const u = this.one('SELECT * FROM users WHERE id=?', other);
      if (!u) return;
      if (away.when === 'dnd' && u.presence !== 'dnd') return;
      if (away.when === 'offline' && this.online(other)) return;
      const last = this.one('SELECT at FROM autoreplied WHERE uid=? AND other=?', other, me.id);
      if (last && Date.now() - last.at < AUTO_EVERY) return;
      this.sql.exec('INSERT OR REPLACE INTO autoreplied (uid,other,at) VALUES (?,?,?)', other, me.id, Date.now());
      try { prev.postMessage.call(this, u, ch.id, { body: String(away.text).slice(0, 500) }, { internal: true, extraFlags: F_AUTO }); } catch {}
    },

    // ---------- AI catch-up ----------
    async recap(me, chId, b) {
      const ch = this.channel(chId);
      if (!ch || !this.canSee(ch, me.id)) missing('Channel not found');
      if (this.isE2eChannel(ch) || (!ch.sid && this.dmAllKeyed(ch.id))) bad('Encrypted chats stay on your devices, so the server can\'t summarize them');
      this.throttle(me.id, 'recap', 8, 600000);
      const after = String(b.after || '');
      let rows = this.all("SELECT author, body, att, poll FROM messages WHERE ch=? AND id>? AND kind='msg' AND e2e IS NULL ORDER BY id DESC LIMIT 200", chId, after).reverse();
      if (rows.length < 3) rows = this.all("SELECT author, body, att, poll FROM messages WHERE ch=? AND kind='msg' AND e2e IS NULL ORDER BY id DESC LIMIT 60", chId).reverse();
      if (rows.length < 3) bad('Not enough to catch up on yet');
      const names = {};
      const nm = (id) => names[id] || (names[id] = (this.getUser(id) || {}).display || 'someone');
      const text = rows.map(r => `${nm(r.author)}: ${(r.body || '').replace(/<@&?([0-9a-z]{11})>/g, (_, id) => '@' + nm(id)).slice(0, 400)}${r.att ? ' [attachment]' : ''}${r.poll ? ' [poll: ' + JSON.parse(r.poll).q + ']' : ''}`).join('\n').slice(-12000);
      const out = await this.ai('You summarize a group chat for someone catching up. Write 2 to 5 short bullet points, each starting with "- ". Mention who said what by name. Plain language, no intro line, no headings, no emoji.', text, 500).catch(() => '');
      if (!out) bad('Catch-up isn\'t working right now');
      return json({ text: out, count: rows.length });
    },

    extraAlarmTimes() {
      const a = this.one("SELECT MIN(due) AS t FROM checkins WHERE state='active'");
      const s = this.one('SELECT MIN(expires) AS t FROM stories');
      return [a && a.t, s && s.t];
    },
    async alarm() {
      const now = Date.now();
      for (const c of this.all("SELECT * FROM checkins WHERE state='active' AND due<=?", now)) this.finishCheckin(c, 'missed');
      for (const s of this.all('SELECT * FROM stories WHERE expires<=? LIMIT 200', now)) this.dropStory(s);
      return prev.alarm.call(this);
    },

    async routeServer(route, me, p, req, url) {
      const body = () => this.body(req);
      switch (route) {
        case 'PUT /channels/:/theme': return this.setTheme(me, p[1], await body());
        case 'POST /channels/:/checkins': return this.startCheckin(me, p[1], await body());
        case 'POST /checkins/:': { const b = await body(); return this.endCheckin(me, p[1], b.state === 'cancel' ? 'cancelled' : 'done'); }
        case 'PATCH /messages/:/loc': return this.updateLoc(me, p[1], await body());
        case 'GET /stories': return this.storiesFor(me);
        case 'POST /stories': return this.postStory(me, await body());
        case 'POST /stories/:': return this.viewStory(me, p[1], await body());
        case 'DELETE /stories/:': return this.deleteStory(me, p[1]);
        case 'GET /channels/:/canvas': return this.getCanvas(me, p[1]);
        case 'PUT /channels/:/canvas': return this.putCanvas(me, p[1], await body());
        case 'POST /channels/:/recap': return this.recap(me, p[1], await body());
      }
      return prev.routeServer.call(this, route, me, p, req, url);
    },
  });

  // auto replies hook after a DM post
  const post = P.postMessage;
  P.postMessage = function (me, chId, b, opts = {}) {
    const r = post.call(this, me, chId, b, opts);
    if (!opts.internal && !opts.system) { const ch = this.channel(chId); if (ch && !ch.sid) this.maybeAutoReply(me, ch); }
    return r;
  };
}
