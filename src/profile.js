// Profiles: banner, pronouns, theme colors, name style, cosmetics (avatar
// decorations, profile effects, nameplates), connected accounts, rich presence,
// badges, private notes + friend nicknames, mutuals, per-server avatars.
// Mixed into Core.prototype after voice.js.
import { voice } from './voice.js';
import { servers } from './servers.js';
import { features } from './features.js';
import { json, bad, forbid, missing, code } from './util.js';

export const DECOS = ['halo', 'orbit', 'leaves', 'ears', 'headphones', 'flame', 'frost', 'crown', 'glitch', 'bubbles'];
export const EFFECTS = ['snow', 'stars', 'confetti', 'rain', 'fireflies', 'aurora', 'petals', 'scan'];
export const PLATES = ['dusk', 'tide', 'moss', 'ember', 'grid', 'static', 'paper', 'chrome'];
export const FONTS = ['default', 'serif', 'mono', 'round', 'wide', 'hand'];
const LINK_TYPES = ['github', 'twitch', 'youtube', 'x', 'instagram', 'tiktok', 'reddit', 'bluesky', 'steam', 'spotify', 'xbox', 'psn', 'website'];
const ACT_KINDS = ['playing', 'listening', 'watching', 'competing', 'streaming'];
const hex = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
const clean = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

export function migrateProfile(sql, addCol) {
  for (const c of ['banner TEXT', 'pronouns TEXT', 'theme TEXT', 'deco TEXT', 'effect TEXT', 'plate TEXT', 'nstyle TEXT', 'links TEXT', 'act TEXT']) addCol('users', c);
  addCol('members', 'savatar TEXT');
  sql.exec('CREATE TABLE IF NOT EXISTS unotes (a TEXT NOT NULL, b TEXT NOT NULL, note TEXT, nick TEXT, PRIMARY KEY (a, b))');
}

export const profile = {
  userPublic(u) {
    const out = servers.userPublic.call(this, u);
    if (!out) return out;
    out.banner = u.banner || null;
    out.pronouns = u.pronouns || '';
    out.theme = parse(u.theme, null);
    out.deco = u.deco || null;
    out.effect = u.effect || null;
    out.plate = u.plate || null;
    out.nstyle = parse(u.nstyle, null);
    const act = parse(u.act, null);
    out.act = act && (!act.until || act.until > Date.now()) ? act : null;
    return out;
  },

  serverPayload(s, uid) {
    const out = voice.serverPayload.call(this, s, uid);
    const sav = {};
    for (const r of this.all('SELECT uid, savatar FROM members WHERE sid=? AND savatar IS NOT NULL', s.id)) sav[r.uid] = r.savatar;
    out.savatars = sav;
    return out;
  },

  ready(user, cid) {
    const r = voice.ready.call(this, user, cid);
    const notes = {};
    for (const n of this.all('SELECT b, note, nick FROM unotes WHERE a=?', user.id)) notes[n.b] = { note: n.note || '', nick: n.nick || '' };
    r.notes = notes;
    return r;
  },

  // ---------- profile fields ----------
  async updateMe(me, b) {
    const set = {};
    if (b.banner !== undefined) {
      if (b.banner === null) set.banner = null;
      else { const f = this.one('SELECT id, mime FROM files WHERE id=? AND owner=?', String(b.banner), me.id); if (!f || !f.mime.startsWith('image/')) bad('Banner must be an image you uploaded'); set.banner = f.id; }
    }
    if (b.pronouns !== undefined) set.pronouns = clean(b.pronouns, 40) || null;
    if (b.theme !== undefined) {
      if (b.theme === null) set.theme = null;
      else { if (!Array.isArray(b.theme) || b.theme.length !== 2 || !b.theme.every(hex)) bad('Pick two colors'); set.theme = JSON.stringify(b.theme); }
    }
    if (b.deco !== undefined) { if (b.deco !== null && !DECOS.includes(b.deco)) bad('Unknown decoration'); set.deco = b.deco; }
    if (b.effect !== undefined) { if (b.effect !== null && !EFFECTS.includes(b.effect)) bad('Unknown effect'); set.effect = b.effect; }
    if (b.plate !== undefined) { if (b.plate !== null && !PLATES.includes(b.plate)) bad('Unknown nameplate'); set.plate = b.plate; }
    if (b.nstyle !== undefined) {
      if (b.nstyle === null) set.nstyle = null;
      else {
        const f = FONTS.includes(b.nstyle.f) ? b.nstyle.f : 'default';
        const g = Array.isArray(b.nstyle.g) && b.nstyle.g.length === 2 && b.nstyle.g.every(hex) ? b.nstyle.g : null;
        set.nstyle = f === 'default' && !g ? null : JSON.stringify({ f, g });
      }
    }
    if (b.act !== undefined) {
      if (b.act === null) set.act = null;
      else {
        const k = ACT_KINDS.includes(b.act.k) ? b.act.k : 'playing';
        const name = clean(b.act.name, 64);
        if (!name) bad('Name the activity');
        const a = { k, name, details: clean(b.act.details, 80) || null, state: clean(b.act.state, 80) || null, start: b.act.timer === false ? null : Date.now() };
        if (k === 'streaming' && b.act.url) { const u = clean(b.act.url, 200); if (!/^https:\/\//.test(u)) bad('Stream link must start with https://'); a.url = u; }
        const mins = +b.act.mins;
        if (mins > 0) a.until = Date.now() + Math.min(mins, 7 * 24 * 60) * 60000;
        set.act = JSON.stringify(a);
      }
    }
    const keys = Object.keys(set);
    if (keys.length) this.sql.exec(`UPDATE users SET ${keys.map(k => k + '=?').join(', ')} WHERE id=?`, ...keys.map(k => set[k]), me.id);
    const fresh = this.one('SELECT * FROM users WHERE id=?', me.id);
    return this.coreUpdateMe(fresh, b);
  },

  // ---------- connected accounts ----------
  linksOf(uid) { return parse(this.one('SELECT links FROM users WHERE id=?', uid)?.links, []); },
  saveLinks(me, links) {
    this.sql.exec('UPDATE users SET links=? WHERE id=?', links.length ? JSON.stringify(links) : null, me.id);
    return json({ links });
  },
  setLink(me, b) {
    const t = String(b.t || '');
    if (!LINK_TYPES.includes(t)) bad('Unknown account type');
    let v = clean(b.v, t === 'website' ? 200 : 64).replace(/^@/, '');
    if (!v) bad('Enter your username');
    if (t === 'website') { if (!/^https?:\/\/[^\s]+\.[^\s]+$/.test(v)) bad('Enter a full link, like https://you.com'); }
    else if (!/^[\w.\-]+$/.test(v)) bad('That doesn\'t look like a username');
    const links = this.linksOf(me.id).filter(l => l.t !== t);
    if (links.length >= 12) bad('Up to 12 connections');
    const l = { t, v, ok: false };
    if (t === 'github') l.code = 'suspense-' + code(8).toLowerCase();
    links.push(l);
    return this.saveLinks(me, links);
  },
  delLink(me, t) { return this.saveLinks(me, this.linksOf(me.id).filter(l => l.t !== t)); },
  hideLink(me, t, b) { return this.saveLinks(me, this.linksOf(me.id).map(l => l.t === t ? { ...l, hide: !!b.hide } : l)); },
  // GitHub ownership: the code has to be in the account's public bio
  async verifyGithub(me) {
    const links = this.linksOf(me.id);
    const l = links.find(x => x.t === 'github');
    if (!l) missing('Add your GitHub first');
    this.throttle(me.id, 'ghv', 6, 60000);
    const r = await fetch(`https://api.github.com/users/${encodeURIComponent(l.v)}`, { headers: { 'user-agent': 'suspense-app', accept: 'application/vnd.github+json' } });
    if (r.status === 404) bad('No GitHub account by that name');
    if (!r.ok) bad('GitHub didn\'t answer, try again in a minute');
    const gh = await r.json();
    if (!String(gh.bio || '').includes(l.code)) bad(`Put ${l.code} in your GitHub bio, then try again`);
    l.ok = true; l.v = gh.login; delete l.code;
    return this.saveLinks(me, links);
  },

  // ---------- notes, friend nicknames ----------
  setNote(me, uid, b) {
    if (!this.one('SELECT id FROM users WHERE id=?', uid)) missing('No one by that id');
    const cur = this.one('SELECT note, nick FROM unotes WHERE a=? AND b=?', me.id, uid) || {};
    const note = b.note !== undefined ? clean(b.note, 256) : cur.note || '';
    const nick = b.nick !== undefined ? clean(b.nick, 32) : cur.nick || '';
    if (nick && this.rel(me.id, uid) !== 'friend') bad('Friend nicknames are for friends');
    if (!note && !nick) this.sql.exec('DELETE FROM unotes WHERE a=? AND b=?', me.id, uid);
    else this.sql.exec('INSERT OR REPLACE INTO unotes (a,b,note,nick) VALUES (?,?,?,?)', me.id, uid, note || null, nick || null);
    this.send([me.id], { t: 'note', uid, note, nick });
    return json({ note, nick });
  },

  // ---------- full profile ----------
  badgesOf(u) {
    const out = [];
    if (u.guest || u.demo) return out;
    if (this.ogCut === undefined || this.ogCut === null) {
      const r = this.one('SELECT created FROM users WHERE guest=0 AND demo=0 ORDER BY created LIMIT 1 OFFSET 99');
      this.ogCut = r ? r.created : null;
    }
    if (this.ogCut === null || u.created <= this.ogCut) out.push('og');
    if (u.created < Date.UTC(2027, 0, 1)) out.push('early');
    if (this.one('SELECT 1 AS x FROM servers s WHERE s.owner=? AND (SELECT COUNT(*) FROM members m WHERE m.sid=s.id) >= 3 LIMIT 1', u.id)) out.push('founder');
    if (this.linksOf(u.id).some(l => l.ok)) out.push('verified');
    return out;
  },
  fullProfile(me, uid) {
    const u = this.one('SELECT * FROM users WHERE id=? OR name=?', uid, String(uid).toLowerCase());
    if (!u) missing('No one by that name');
    const mine = u.id === me.id;
    const blocked = this.rel(u.id, me.id) === 'block';
    const servers = this.all('SELECT a.sid FROM members a JOIN members b ON a.sid=b.sid WHERE a.uid=? AND b.uid=?', me.id, u.id).map(r => r.sid);
    const friends = mine ? [] : this.all(`SELECT a.b AS uid FROM relations a JOIN relations b ON a.b=b.b WHERE a.a=? AND b.a=? AND a.state='friend' AND b.state='friend'`, me.id, u.id).map(r => r.uid);
    const n = this.one('SELECT note, nick FROM unotes WHERE a=? AND b=?', me.id, u.id) || {};
    const links = blocked ? [] : this.linksOf(u.id).filter(l => mine || !l.hide).map(l => mine ? l : { t: l.t, v: l.v, ok: !!l.ok });
    return json({
      user: this.userPublic(u), created: u.created, badges: this.badgesOf(u), links,
      mutualServers: mine ? [] : servers, mutualFriends: friends, users: this.usersMap(new Set(friends)),
      note: n.note || '', nick: n.nick || '',
    });
  },

  // ---------- per-server avatar ----------
  setServerAvatar(me, sid, b) {
    if (!this.isMember(sid, me.id)) missing('Server not found');
    this.need(me.id, sid, 'changeNick');
    let v = null;
    if (b.file) { const f = this.one('SELECT id, mime FROM files WHERE id=? AND owner=?', String(b.file), me.id); if (!f || !f.mime.startsWith('image/')) bad('Pick an image you uploaded'); v = f.id; }
    this.sql.exec('UPDATE members SET savatar=? WHERE sid=? AND uid=?', v, sid, me.id);
    this.pushServer(sid);
    return json({ ok: true });
  },

  async routeServer(route, me, p, req, url) {
    const body = async () => { try { return await req.json(); } catch { return {}; } };
    switch (route) {
      case 'GET /users/:/profile': return this.fullProfile(me, p[1]);
      case 'PUT /users/:/note': return this.setNote(me, p[1], await body());
      case 'PUT /links': return this.setLink(me, await body());
      case 'GET /links': return json({ links: this.linksOf(me.id) });
      case 'DELETE /links/:': return this.delLink(me, p[1]);
      case 'PATCH /links/:': return this.hideLink(me, p[1], await body());
      case 'POST /links/:/verify': if (p[1] === 'github') return this.verifyGithub(me); break;
      case 'PUT /servers/:/avatar': return this.setServerAvatar(me, p[1], await body());
    }
    return voice.routeServer.call(this, route, me, p, req, url);
  },
};
