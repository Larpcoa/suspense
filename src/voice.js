// Voice extras: stage channels (speakers, audience, raised hands), moderator
// controls (server mute/deafen, move, disconnect), voice channel status,
// soundboard, and in-call activities (watch together, sketch, four in a row).
// Mixed into Core.prototype after servers.js, so same-name methods here win.
import { features } from './features.js';
import { servers } from './servers.js';
import { json, bad, forbid, missing, newId } from './util.js';

const MAX_VOICE = 10;
const MAX_STAGE = 10;
const VOICE_KINDS = ['voice', 'stage'];
export const isVoiceKind = (k) => VOICE_KINDS.includes(k);
const clean = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const ACT_KINDS = ['watch', 'sketch', 'four'];
const DEFAULT_SOUNDS = ['ding', 'clap', 'drums', 'boing', 'tada', 'crickets', 'whoosh', 'laser'];

export function migrateVoice(sql, addCol) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS sounds (id TEXT PRIMARY KEY, sid TEXT NOT NULL, name TEXT NOT NULL, emoji TEXT, file TEXT NOT NULL, vol REAL NOT NULL DEFAULT 1, creator TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS sounds_sid ON sounds(sid);
    CREATE TABLE IF NOT EXISTS ghosts (ch TEXT NOT NULL, uid TEXT NOT NULL, state TEXT NOT NULL, PRIMARY KEY (ch, uid));
    CREATE TABLE IF NOT EXISTS acts (ch TEXT PRIMARY KEY, kind TEXT NOT NULL, host TEXT NOT NULL, state TEXT NOT NULL, started INTEGER NOT NULL);
  `);
  addCol('members', 'smute INTEGER NOT NULL DEFAULT 0');
  addCol('members', 'sdeaf INTEGER NOT NULL DEFAULT 0');
  addCol('channels', 'vstatus TEXT');
}

export const voice = {
  // ---------- payloads ----------
  chanOut(c) {
    const o = servers.chanOut.call(this, c);
    if (o && isVoiceKind(c.kind)) o.vstatus = c.vstatus || null;
    return o;
  },
  serverPayload(s, uid) {
    const out = servers.serverPayload.call(this, s, uid);
    out.sounds = this.all('SELECT id, name, emoji, file, vol, creator FROM sounds WHERE sid=? ORDER BY name', s.id);
    const forced = {};
    for (const r of this.all('SELECT uid, smute, sdeaf FROM members WHERE sid=? AND (smute=1 OR sdeaf=1)', s.id)) forced[r.uid] = { m: !!r.smute, d: !!r.sdeaf };
    out.forced = forced;
    return out;
  },
  ready(user, cid) {
    const r = features.ready.call(this, user, cid);
    const visible = new Set([...r.servers.flatMap(s => s.channels.map(c => c.id)), ...r.dms.map(d => d.id)]);
    r.acts = this.all('SELECT * FROM acts').filter(a => visible.has(a.ch)).map(a => this.actOut(a));
    return r;
  },

  // Demo people sitting in voice: listed like anyone else, never connected to.
  voiceStates(chs) {
    const out = [];
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment();
      if (a && a.voice) out.push({ cid: a.cid, uid: a.uid, ...a.voice });
    }
    if (!chs) return out;
    const ids = typeof chs === 'string' ? [chs] : [...chs];
    if (!ids.length) return out;
    for (const g of this.all('SELECT * FROM ghosts WHERE ch IN (SELECT value FROM json_each(?))', JSON.stringify(ids))) out.push({ cid: 'g' + g.uid, uid: g.uid, ch: g.ch, ghost: true, ...JSON.parse(g.state) });
    return out;
  },
  ghostUpdate(chId, uid, patch) {
    const g = this.one('SELECT * FROM ghosts WHERE ch=? AND uid=?', chId, uid);
    if (!g) return false;
    const ch = this.channel(chId);
    if (patch === null || patch.move) {
      this.sql.exec('DELETE FROM ghosts WHERE ch=? AND uid=?', chId, uid);
      this.send(this.audience(ch), { t: 'voice', ch: chId, cid: 'g' + uid, uid, state: null });
      if (patch && patch.move) {
        const dst = this.channel(patch.move);
        const st = { ...JSON.parse(g.state), suppress: dst.kind === 'stage', hand: null };
        this.sql.exec('INSERT OR REPLACE INTO ghosts (ch, uid, state) VALUES (?,?,?)', dst.id, uid, JSON.stringify(st));
        this.send(this.audience(dst), { t: 'voice', ch: dst.id, cid: 'g' + uid, uid, state: { ch: dst.id, ghost: true, ...st } });
      }
      return true;
    }
    const st = { ...JSON.parse(g.state), ...patch };
    if (st.smute || st.suppress) st.muted = true;
    if (st.sdeaf) st.deaf = true;
    this.sql.exec('UPDATE ghosts SET state=? WHERE ch=? AND uid=?', JSON.stringify(st), chId, uid);
    this.send(this.audience(ch), { t: 'voice', ch: chId, cid: 'g' + uid, uid, state: { ch: chId, ghost: true, ...st } });
    return true;
  },

  // ---------- joining ----------
  isStageMod(uid, ch) { return ch.sid ? (this.can(uid, ch, 'muteMembers') || this.can(uid, ch, 'moveMembers') || this.can(uid, ch, 'manageChannels')) : false; },
  joinVoice(ws, a, m) {
    const ch = this.channel(m.ch);
    const err = (e) => ws.send(JSON.stringify({ t: 'error', error: e }));
    if (!ch || !this.canSee(ch, a.uid) || !(isVoiceKind(ch.kind) || ch.kind === 'dm')) return err('Can\'t join that call');
    if (ch.sid && !this.can(a.uid, ch, 'connect')) return err('You don\'t have permission to join this channel');
    const inRoom = this.voiceStates().filter(v => v.ch === ch.id && v.cid !== a.cid && !v.ghost);
    const cap = ch.kind === 'stage' ? MAX_STAGE : MAX_VOICE;
    if (inRoom.length >= cap && !(ch.sid && this.can(a.uid, ch, 'moveMembers'))) return err('That call is full');
    for (const other of this.ctx.getWebSockets(a.uid)) {
      const oa = other.deserializeAttachment();
      if (oa && oa.voice && oa.cid !== a.cid) this.leaveVoice(other, oa);
    }
    if (a.voice) this.leaveVoice(ws, a);
    const mem = ch.sid ? this.one('SELECT smute, sdeaf FROM members WHERE sid=? AND uid=?', ch.sid, a.uid) || {} : {};
    const canSpeak = !ch.sid || this.can(a.uid, ch, 'speak');
    const stage = ch.kind === 'stage';
    a.voice = {
      ch: ch.id, muted: !!m.muted, deaf: !!m.deaf, video: false, screen: false, since: Date.now(),
      smute: !!mem.smute || !canSpeak, sdeaf: !!mem.sdeaf,
      suppress: stage && !this.isStageMod(a.uid, ch), hand: null,
      dev: m.dev === 'mobile' ? 'mobile' : 'desktop',
      ptt: !!(ch.sid && !this.can(a.uid, ch, 'vad')),
    };
    if (a.voice.smute || a.voice.suppress) a.voice.muted = true;
    if (a.voice.sdeaf) a.voice.deaf = true;
    ws.serializeAttachment(a);
    const aud = this.audience(ch);
    this.send(aud, { t: 'voice', ch: ch.id, cid: a.cid, uid: a.uid, state: a.voice });
    ws.send(JSON.stringify({ t: 'voice.peers', ch: ch.id, peers: inRoom.map(v => ({ cid: v.cid, uid: v.uid })) }));
    if (ch.kind === 'dm') {
      const here = new Set(inRoom.map(v => v.uid));
      const others = aud.filter(u => u !== a.uid && !here.has(u));
      if (others.length) this.send(others, { t: 'ring', ch: ch.id, from: a.uid });
      if (!inRoom.length) this.systemMessage(ch.id, a.uid, 'call');
    }
  },
  leaveVoice(ws, a) {
    if (!a.voice) return;
    const chId = a.voice.ch;
    a.voice = null;
    try { ws.serializeAttachment(a); } catch {}
    const ch = this.channel(chId);
    if (!ch) return;
    const aud = this.audience(ch);
    this.send(aud, { t: 'voice', ch: chId, cid: a.cid, uid: a.uid, state: null });
    const left = this.voiceStates(chId).filter(v => v.ch === chId);
    if (ch.kind === 'dm' && !left.length) this.send(aud, { t: 'ring.stop', ch: chId });
    if (!left.length) {
      // an empty room drops its status and any running activity
      if (ch.vstatus) { this.sql.exec('UPDATE channels SET vstatus=NULL WHERE id=?', chId); this.send(aud, { t: 'channel', channel: this.chanOut(this.channel(chId)) }); }
      if (this.one('SELECT ch FROM acts WHERE ch=?', chId)) { this.sql.exec('DELETE FROM acts WHERE ch=?', chId); this.send(aud, { t: 'act', ch: chId, act: null }); }
    }
  },
  socketsIn(chId, uid) {
    const out = [];
    for (const ws of this.ctx.getWebSockets(uid)) { const a = ws.deserializeAttachment(); if (a && a.voice && a.voice.ch === chId) out.push([ws, a]); }
    return out;
  },
  socketsOf(uid) {
    const out = [];
    for (const ws of this.ctx.getWebSockets(uid)) { const a = ws.deserializeAttachment(); if (a && a.voice) out.push([ws, a]); }
    return out;
  },
  pushVoice(ws, a) {
    ws.serializeAttachment(a);
    this.send(this.audience(this.channel(a.voice.ch)), { t: 'voice', ch: a.voice.ch, cid: a.cid, uid: a.uid, state: a.voice });
  },

  // own state changes (mute, camera, hand); server-enforced flags win
  voiceState(ws, a, m) {
    if (!a.voice) return;
    const v = a.voice;
    for (const k of ['muted', 'deaf', 'video', 'screen']) if (typeof m[k] === 'boolean') v[k] = m[k];
    if (v.smute || v.suppress) v.muted = true;
    if (v.sdeaf) v.deaf = true;
    const ch = this.channel(v.ch);
    if (ch && ch.kind === 'stage') {
      if (typeof m.hand === 'boolean') v.hand = m.hand && v.suppress ? Date.now() : null;
      // anyone can step down; only moderators can step up on their own
      if (m.suppress === true) { v.suppress = true; v.muted = true; v.video = false; v.screen = false; }
      if (m.suppress === false && this.isStageMod(a.uid, ch)) { v.suppress = false; v.hand = null; }
      if (v.suppress) { v.video = false; v.screen = false; }
    }
    if (typeof m.status === 'string') this.setVoiceStatus(a.uid, ch, m.status);
    this.pushVoice(ws, a);
  },

  // ---------- moderator controls ----------
  modVoice(me, chId, uid, b) {
    const ch = this.channel(chId);
    if (!ch || !ch.sid || !isVoiceKind(ch.kind)) missing('Channel not found');
    if (!this.isMember(ch.sid, uid)) missing('They aren\'t in this server');
    const s = this.server(ch.sid);
    const above = () => { if (uid !== me.id && !this.outranks(ch.sid, me.id, uid)) forbid('They have a higher role than you'); };
    if (this.one('SELECT 1 AS x FROM ghosts WHERE ch=? AND uid=?', ch.id, uid)) {
      const need = typeof b.smute === 'boolean' ? 'muteMembers' : typeof b.sdeaf === 'boolean' ? 'deafenMembers' : (b.move !== undefined || b.kick) ? 'moveMembers' : null;
      if (need && !this.can(me.id, ch, need)) forbid();
      if (typeof b.suppress === 'boolean' && !this.isStageMod(me.id, ch)) forbid();
      const patch = {};
      if (typeof b.smute === 'boolean') { patch.smute = b.smute; if (!b.smute) patch.muted = false; }
      if (typeof b.sdeaf === 'boolean') { patch.sdeaf = b.sdeaf; if (!b.sdeaf) patch.deaf = false; }
      if (typeof b.suppress === 'boolean') { patch.suppress = b.suppress; patch.hand = null; patch.muted = b.suppress; }
      if (b.move) { const dst = this.channel(String(b.move)); if (!dst || dst.sid !== ch.sid || !isVoiceKind(dst.kind)) bad('Pick a voice channel'); this.ghostUpdate(ch.id, uid, { move: dst.id }); }
      else if (b.kick) this.ghostUpdate(ch.id, uid, null);
      else this.ghostUpdate(ch.id, uid, patch);
      return json({ ok: true });
    }
    if (typeof b.smute === 'boolean') {
      if (!this.can(me.id, ch, 'muteMembers')) forbid();
      above();
      this.sql.exec('UPDATE members SET smute=? WHERE sid=? AND uid=?', b.smute ? 1 : 0, ch.sid, uid);
      for (const [ws, a] of this.socketsOf(uid)) {
        const vc = this.channel(a.voice.ch);
        if (!vc || vc.sid !== ch.sid) continue;
        a.voice.smute = b.smute || !this.can(uid, vc, 'speak');
        if (a.voice.smute) a.voice.muted = true;
        this.pushVoice(ws, a);
        ws.send(JSON.stringify({ t: 'voice.forced', smute: a.voice.smute }));
      }
    }
    if (typeof b.sdeaf === 'boolean') {
      if (!this.can(me.id, ch, 'deafenMembers')) forbid();
      above();
      this.sql.exec('UPDATE members SET sdeaf=? WHERE sid=? AND uid=?', b.sdeaf ? 1 : 0, ch.sid, uid);
      for (const [ws, a] of this.socketsOf(uid)) {
        const vc = this.channel(a.voice.ch);
        if (!vc || vc.sid !== ch.sid) continue;
        a.voice.sdeaf = b.sdeaf;
        if (b.sdeaf) a.voice.deaf = true;
        this.pushVoice(ws, a);
        ws.send(JSON.stringify({ t: 'voice.forced', sdeaf: b.sdeaf }));
      }
    }
    if (typeof b.suppress === 'boolean') {
      if (ch.kind !== 'stage') bad('Only stage channels have speakers');
      if (!this.isStageMod(me.id, ch)) forbid();
      for (const [ws, a] of this.socketsIn(ch.id, uid)) {
        a.voice.suppress = b.suppress;
        a.voice.hand = null;
        if (b.suppress) { a.voice.muted = true; a.voice.video = false; a.voice.screen = false; }
        this.pushVoice(ws, a);
        ws.send(JSON.stringify({ t: 'voice.forced', suppress: b.suppress }));
      }
    }
    if (b.move !== undefined || b.kick) {
      if (!this.can(me.id, ch, 'moveMembers')) forbid();
      above();
      const dst = b.move ? this.channel(String(b.move)) : null;
      if (b.move && (!dst || dst.sid !== ch.sid || !isVoiceKind(dst.kind))) bad('Pick a voice channel');
      if (dst && !this.can(uid, dst, 'connect') && !this.can(me.id, dst, 'moveMembers')) forbid('They can\'t join that channel');
      for (const [ws, a] of this.socketsIn(ch.id, uid)) {
        this.leaveVoice(ws, a);
        ws.send(JSON.stringify({ t: 'voice.moved', to: dst ? dst.id : null, by: me.id }));
      }
    }
    return json({ ok: true });
  },

  // ---------- voice channel status ----------
  setVoiceStatus(uid, ch, text) {
    if (!ch || !isVoiceKind(ch.kind)) return;
    const inRoom = this.voiceStates().some(v => v.ch === ch.id && v.uid === uid);
    if (!inRoom && !this.can(uid, ch, 'manageChannels')) forbid('Join the channel to set its status');
    const v = clean(text, 120) || null;
    this.sql.exec('UPDATE channels SET vstatus=? WHERE id=?', v, ch.id);
    this.send(this.audience(ch), { t: 'channel', channel: this.chanOut(this.channel(ch.id)) });
  },

  // ---------- soundboard ----------
  addSound(me, sid, b) {
    if (!this.isMember(sid, me.id)) missing('Server not found');
    if (!this.can(me.id, sid, 'manageEmoji')) forbid('You need Manage emoji to add sounds');
    const name = clean(b.name, 32);
    if (!name) bad('Give it a name');
    const f = this.one('SELECT id, mime, size FROM files WHERE id=?', String(b.file || ''));
    if (!f || !/^audio\//.test(f.mime)) bad('Upload an audio file');
    if (f.size > 512 * 1024) bad('Sounds are capped at 512 KB');
    if (this.one('SELECT COUNT(*) AS n FROM sounds WHERE sid=?', sid).n >= 48) bad('A server can hold 48 sounds');
    const vol = Math.max(0.05, Math.min(1, +b.vol || 1));
    const id = newId();
    this.sql.exec('INSERT INTO sounds (id,sid,name,emoji,file,vol,creator) VALUES (?,?,?,?,?,?,?)', id, sid, name, b.emoji ? clean(b.emoji, 64) : null, f.id, vol, me.id);
    this.pushServer(sid);
    return json({ id });
  },
  deleteSound(me, id) {
    const s = this.one('SELECT * FROM sounds WHERE id=?', id);
    if (!s) missing('Sound not found');
    if (s.creator !== me.id && !this.can(me.id, s.sid, 'manageEmoji')) forbid();
    this.sql.exec('DELETE FROM sounds WHERE id=?', id);
    this.pushServer(s.sid);
    return json({ ok: true });
  },
  playSound(ws, a, m) {
    if (!a.voice) return;
    const ch = this.channel(a.voice.ch);
    if (!ch) return;
    if (a.voice.smute || a.voice.suppress || a.voice.muted) return ws.send(JSON.stringify({ t: 'notice', text: 'Unmute to use the soundboard' }));
    if (ch.sid && !this.can(a.uid, ch, 'soundboard')) return ws.send(JSON.stringify({ t: 'notice', text: 'You can\'t use the soundboard here' }));
    this.sndT = this.sndT || new Map();
    const last = this.sndT.get(a.uid) || 0;
    if (Date.now() - last < 1500) return;
    this.sndT.set(a.uid, Date.now());
    let sound;
    const id = String(m.id || '');
    if (id.startsWith('d:') && DEFAULT_SOUNDS.includes(id.slice(2))) sound = { id, name: id.slice(2), vol: 1 };
    else {
      const s = this.one('SELECT id, sid, name, emoji, file, vol FROM sounds WHERE id=?', id);
      // sounds from other servers count as external, which needs membership there
      if (!s || !this.isMember(s.sid, a.uid)) return;
      sound = { id: s.id, name: s.name, emoji: s.emoji, file: s.file, vol: s.vol };
    }
    const uids = this.voiceStates().filter(v => v.ch === ch.id).map(v => v.uid);
    this.send(uids, { t: 'sound', ch: ch.id, uid: a.uid, cid: a.cid, sound });
  },

  // ---------- activities ----------
  actOut(r) { return { ch: r.ch, kind: r.kind, host: r.host, started: r.started, now: Date.now(), state: JSON.parse(r.state) }; },
  actAudience(ch) { return this.audience(ch); },
  activity(ws, a, m) {
    if (!a.voice) return ws.send(JSON.stringify({ t: 'notice', text: 'Join the call first' }));
    const ch = this.channel(a.voice.ch);
    if (!ch) return;
    const cur = this.one('SELECT * FROM acts WHERE ch=?', ch.id);
    const send = (act) => this.send(this.actAudience(ch), { t: 'act', ch: ch.id, act });
    if (m.t === 'act.start') {
      const kind = String(m.kind);
      if (!ACT_KINDS.includes(kind)) return;
      const state = this.actInit(kind, a.uid, m);
      this.sql.exec('INSERT OR REPLACE INTO acts (ch,kind,host,state,started) VALUES (?,?,?,?,?)', ch.id, kind, a.uid, JSON.stringify(state), Date.now());
      send(this.actOut(this.one('SELECT * FROM acts WHERE ch=?', ch.id)));
      return;
    }
    if (!cur) return;
    if (m.t === 'act.stop') {
      if (cur.host !== a.uid && !(ch.sid && this.can(a.uid, ch, 'moveMembers'))) {
        // anyone can end it once the host has left the room
        if (this.voiceStates(ch.id).some(v => v.ch === ch.id && v.uid === cur.host)) return;
      }
      this.sql.exec('DELETE FROM acts WHERE ch=?', ch.id);
      send(null);
      return;
    }
    const state = JSON.parse(cur.state);
    if (m.t === 'act.ev') {
      // fast path for live strokes: relay, and keep them for late joiners
      if (cur.kind !== 'sketch' || !m.stroke) return;
      const st = m.stroke;
      if (!Array.isArray(st.p) || st.p.length > 400) return;
      const stroke = { c: clean(st.c, 9) || '#ffffff', w: Math.max(1, Math.min(40, +st.w || 4)), p: st.p.slice(0, 400).map(n => Math.round(+n * 1000) / 1000), u: a.uid };
      state.strokes.push(stroke);
      if (state.strokes.length > 1500) state.strokes.splice(0, state.strokes.length - 1500);
      this.sql.exec('UPDATE acts SET state=? WHERE ch=?', JSON.stringify(state), ch.id);
      this.send(this.actAudience(ch).filter(u => u !== a.uid), { t: 'act.ev', ch: ch.id, stroke });
      return;
    }
    if (m.t === 'act.set') {
      const next = this.actApply(cur.kind, state, a.uid, m.data || {}, cur.host);
      if (!next) return;
      this.sql.exec('UPDATE acts SET state=? WHERE ch=?', JSON.stringify(next), ch.id);
      send(this.actOut(this.one('SELECT * FROM acts WHERE ch=?', ch.id)));
    }
  },
  actInit(kind, uid, m) {
    if (kind === 'watch') {
      const vid = ytId(m.url);
      return { vid, playing: false, t: 0, at: Date.now(), by: uid, queue: [] };
    }
    if (kind === 'sketch') return { strokes: [], bg: '#151517' };
    if (kind === 'four') return { board: Array(42).fill(0), players: [uid, null], turn: 1, winner: 0, line: null, moves: 0 };
  },
  actApply(kind, st, uid, d, host) {
    if (kind === 'watch') {
      if (d.url !== undefined) { const vid = ytId(d.url); if (!vid) return null; return { ...st, vid, playing: true, t: 0, at: Date.now(), by: uid }; }
      if (typeof d.playing === 'boolean' || typeof d.t === 'number') {
        const t = typeof d.t === 'number' ? Math.max(0, d.t) : st.t + (st.playing ? (Date.now() - st.at) / 1000 : 0);
        return { ...st, playing: typeof d.playing === 'boolean' ? d.playing : st.playing, t, at: Date.now(), by: uid };
      }
      if (d.queue) { const vid = ytId(d.queue); if (!vid || st.queue.length >= 20) return null; return { ...st, queue: [...st.queue, vid] }; }
      if (d.next) { if (!st.queue.length) return null; const [vid, ...rest] = st.queue; return { ...st, vid, queue: rest, playing: true, t: 0, at: Date.now(), by: uid }; }
      return null;
    }
    if (kind === 'sketch') {
      if (d.clear) return { ...st, strokes: [] };
      if (d.undo) { const i = st.strokes.map(s => s.u).lastIndexOf(uid); if (i < 0) return null; const strokes = st.strokes.slice(); strokes.splice(i, 1); return { ...st, strokes }; }
      return null;
    }
    if (kind === 'four') {
      if (d.join) { if (st.players[1] || st.players[0] === uid) return null; return { ...st, players: [st.players[0], uid] }; }
      if (d.reset) { if (!st.players.includes(uid)) return null; return { board: Array(42).fill(0), players: st.players.slice().reverse(), turn: 1, winner: 0, line: null, moves: 0 }; }
      if (typeof d.col === 'number') {
        const me = st.players.indexOf(uid) + 1;
        if (!me || st.winner || me !== st.turn || !st.players[1]) return null;
        const col = Math.floor(d.col);
        if (col < 0 || col > 6) return null;
        const board = st.board.slice();
        let row = -1;
        for (let r = 5; r >= 0; r--) if (!board[r * 7 + col]) { row = r; break; }
        if (row < 0) return null;
        board[row * 7 + col] = me;
        const line = fourLine(board, row, col, me);
        const moves = st.moves + 1;
        return { ...st, board, turn: me === 1 ? 2 : 1, winner: line ? me : moves >= 42 ? -1 : 0, line, moves, last: row * 7 + col };
      }
      return null;
    }
    return null;
  },

  // ---------- websocket + routes ----------
  wsExtra(ws, a, m) {
    switch (m.t) {
      case 'voice.state': return this.voiceState(ws, a, m);
      case 'voice.sound': return this.playSound(ws, a, m);
      case 'act.start': case 'act.stop': case 'act.set': case 'act.ev': return this.activity(ws, a, m);
    }
  },
  async routeServer(route, me, p, req, url) {
    const body = async () => { try { return await req.json(); } catch { return {}; } };
    switch (route) {
      case 'PATCH /channels/:/voice/:': return this.modVoice(me, p[1], p[3], await body());
      case 'PUT /channels/:/vstatus': { const ch = this.channel(p[1]); if (!ch || !this.canSee(ch, me.id)) missing('Channel not found'); this.setVoiceStatus(me.id, ch, (await body()).status); return json({ ok: true }); }
      case 'POST /servers/:/sounds': return this.addSound(me, p[1], await body());
      case 'DELETE /sounds/:': return this.deleteSound(me, p[1]);
    }
    return servers.routeServer.call(this, route, me, p, req, url);
  },
};

function ytId(u) {
  const s = String(u || '').trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  const m = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{11})/.exec(s);
  return m ? m[1] : null;
}
function fourLine(b, r, c, who) {
  for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
    const cells = [r * 7 + c];
    for (const s of [1, -1]) {
      let rr = r + dr * s, cc = c + dc * s;
      while (rr >= 0 && rr < 6 && cc >= 0 && cc < 7 && b[rr * 7 + cc] === who) { cells.push(rr * 7 + cc); rr += dr * s; cc += dc * s; }
    }
    if (cells.length >= 4) return cells;
  }
  return null;
}
