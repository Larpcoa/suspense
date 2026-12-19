// Composer extras: polls, scheduled sends, reminders, forwarding,
// voice messages, attachment options and slash commands.
import { h, icon, clear, toast, relTime, fullDate } from './util.js';
import { api, upload } from './api.js';
import { S, displayName, dmTitle, isRequest } from './state.js';
import { modal, formModal, menu, avatar, serverIcon } from './ui.js';
import { openPicker, emojiGlyph } from './pickers.js';

const pad = (n) => String(n).padStart(2, '0');
const localInput = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

// ---------- polls ----------
export function pollModal(chId, question = '') {
  const q = h('input.input', { maxLength: 300, placeholder: 'What should we ask?', value: question });
  const answers = h('div.poll-answers');
  const durations = [[1, '1 hour'], [4, '4 hours'], [8, '8 hours'], [24, '24 hours'], [72, '3 days'], [168, '1 week'], [336, '2 weeks']];
  const dur = h('select.input', null, ...durations.map(([v, l]) => h('option', { value: v, selected: v === 24 }, l)));
  const multi = h('input', { type: 'checkbox' });
  const addAnswer = (text = '') => {
    if (answers.children.length >= 10) return;
    let emoji = null;
    const eb = h('button.poll-emoji', { type: 'button', title: 'Add emoji', onclick: () => openPicker(eb, { emojiOnly: true, place: 'right-start', onEmoji: (v) => { emoji = v; clear(eb); eb.append(emojiGlyph(v)); } }) }, icon('smile', 'sm'));
    const inp = h('input.input', { maxLength: 55, placeholder: 'Answer', value: text });
    const row = h('div.poll-answer.enter', null, eb, inp,
      h('button.icon-btn', { type: 'button', title: 'Remove', onclick: () => { if (answers.children.length > 2) { row.classList.add('out'); setTimeout(() => row.remove(), 150); } } }, icon('x', 'sm')));
    row.get = () => ({ text: inp.value.trim(), emoji });
    answers.append(row);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && inp.value && row === answers.lastElementChild) { e.preventDefault(); addAnswer(); answers.lastElementChild.querySelector('input').focus(); } });
  };
  addAnswer(); addAnswer();
  formModal({
    title: 'Poll',
    cta: 'Post',
    fields: [
      h('label.field', null, h('span', null, 'Question'), q),
      h('div.field', null, h('span', null, 'Answers'), answers,
        h('button.btn.small.ghost', { type: 'button', onclick: () => addAnswer() }, icon('plus', 'sm'), 'Add answer')),
      h('div.row-2', null,
        h('label.field', null, h('span', null, 'Duration'), dur),
        h('label.check', null, multi, h('span', null, 'Allow multiple answers'))),
    ],
    submit: async (f, close) => {
      const a = [...answers.children].map(r => r.get()).filter(x => x.text);
      await api('POST', `/channels/${chId}/messages`, { poll: { q: q.value, a, hours: +dur.value, multi: multi.checked } });
      close();
    },
  });
}

// ---------- scheduled send ----------
export function scheduleModal(chId, body, opts = {}) {
  const at = h('input.input', { type: 'datetime-local', value: localInput(Date.now() + 3600e3), min: localInput(Date.now() + 60e3) });
  const quick = [['In 1 hour', 3600e3], ['In 3 hours', 3 * 3600e3], ['Tomorrow 9 AM', 'tm']].map(([l, v]) => h('button.chip', { type: 'button', onclick: () => {
    let t;
    if (v === 'tm') { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); t = +d; } else t = Date.now() + v;
    at.value = localInput(t);
  } }, l));
  const preview = h('div.sched-preview', null, body.length > 200 ? body.slice(0, 200) + '…' : body);
  formModal({
    title: 'Schedule message',
    cta: 'Schedule',
    fields: [preview, h('div.chips', null, quick), h('label.field', null, h('span', null, 'Send at'), at)],
    submit: async (f, close) => {
      const t = +new Date(at.value);
      if (!t) throw new Error('Pick a time');
      await api('POST', `/channels/${chId}/scheduled`, { body, at: t, silent: !!opts.silent });
      toast(`Scheduled for ${fullDate(t)}`);
      opts.onDone && opts.onDone();
      close();
    },
  });
}

export async function scheduledList(chId) {
  const r = await api('GET', '/scheduled');
  const items = r.items.filter(i => !chId || i.ch === chId);
  modal((close) => {
    const list = h('div.sched-list');
    const draw = () => {
      clear(list);
      if (!items.length) list.append(h('p.lead', null, 'Nothing scheduled'));
      for (const it of items) {
        const row = h('div.sched-row', null,
          h('div', null, h('b', null, fullDate(it.at)), h('div.dim', null, it.body.slice(0, 140))),
          h('button.icon-btn', { title: 'Cancel', onclick: async () => { await api('DELETE', `/scheduled/${it.id}`); items.splice(items.indexOf(it), 1); draw(); } }, icon('trash', 'sm')));
        list.append(row);
      }
    };
    draw();
    return h('div', null, h('div.modal-body', null, h('h2', null, 'Scheduled'), list), h('div.modal-foot', null, h('button.btn.primary', { onclick: close }, 'Done')));
  });
}

// ---------- reminders ----------
export function remindMenu(anchor, m, place = 'left-start') {
  const set = async (t) => {
    try { await api('PUT', `/messages/${m.id}/save`, { remind: t }); toast(`Reminder set ${relTime(t)}`); }
    catch (x) { toast(x.message, true); }
  };
  const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return +d; };
  const nextWeek = () => { const d = new Date(); d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7)); d.setHours(9, 0, 0, 0); return +d; };
  menu(anchor, [
    { label: 'In 20 minutes', icon: 'clock', run: () => set(Date.now() + 20 * 60e3) },
    { label: 'In 1 hour', icon: 'clock', run: () => set(Date.now() + 3600e3) },
    { label: 'In 3 hours', icon: 'clock', run: () => set(Date.now() + 3 * 3600e3) },
    { label: 'Tomorrow', icon: 'calendar', run: () => set(tomorrow()) },
    { label: 'Next week', icon: 'calendar', run: () => set(nextWeek()) },
    '-',
    { label: 'Pick a time', icon: 'edit', run: () => {
      const at = h('input.input', { type: 'datetime-local', value: localInput(Date.now() + 3600e3) });
      formModal({ title: 'Remind me', cta: 'Set reminder', fields: [h('label.field', null, h('span', null, 'When'), at)], submit: async (f, close) => { await set(+new Date(at.value)); close(); } });
    } },
  ], { place });
}

// ---------- forward ----------
export function forwardModal(m) {
  const picked = new Set();
  const note = h('input.input', { placeholder: 'Add a message (optional)', maxLength: 2000 });
  const filter = h('input.input', { placeholder: 'Search channels and people' });
  const list = h('div.fwd-list.scroll');
  const targets = [];
  for (const d of S.dms.values()) if (!isRequest(d)) targets.push({ id: d.id, label: dmTitle(d), sub: d.group ? `${d.users.length} members` : 'Direct message', glyph: d.group ? h('div.av.group-av', null, icon('users', 'sm')) : avatar(d.users.find(u => u !== S.me.id) || S.me.id, 28), last: d.last || '' });
  for (const s of S.servers.values()) for (const c of s.channels) if (c.kind === 'text' || c.kind === 'thread') targets.push({ id: c.id, label: (c.kind === 'thread' ? '' : '#') + c.name, sub: s.name, glyph: h('div.fwd-ic', null, icon(c.kind === 'thread' ? 'thread' : 'hash', 'sm')), last: c.last || '' });
  targets.sort((a, b) => b.last.localeCompare(a.last));
  const draw = () => {
    clear(list);
    const q = filter.value.toLowerCase();
    for (const t of targets.filter(t => !q || t.label.toLowerCase().includes(q) || t.sub.toLowerCase().includes(q)).slice(0, 60)) {
      const cb = h('input', { type: 'checkbox', checked: picked.has(t.id), onchange: () => { if (cb.checked) { if (picked.size >= 5) { cb.checked = false; toast('Up to 5 at once'); return; } picked.add(t.id); } else picked.delete(t.id); } });
      list.append(h('label.fwd-row', null, t.glyph, h('div.grow', null, h('b', null, t.label), h('span.dim', null, t.sub)), cb));
    }
  };
  filter.addEventListener('input', draw);
  draw();
  formModal({
    title: 'Forward',
    cta: 'Send',
    fields: [filter, list, note],
    submit: async (f, close) => {
      if (!picked.size) throw new Error('Pick where to send it');
      await api('POST', `/messages/${m.id}/forward`, { to: [...picked], body: note.value });
      toast('Forwarded');
      close();
    },
  });
}

// ---------- attachment options ----------
export function attachmentModal(entry, onChange) {
  const alt = h('textarea.input', { rows: 3, maxLength: 1000, placeholder: 'Describe this for people using screen readers' });
  alt.value = entry.alt || '';
  const sp = h('input', { type: 'checkbox', checked: !!entry.spoiler });
  const once = h('input', { type: 'checkbox', checked: !!entry.once });
  const visual = /^(image|video)\//.test(entry.file.type);
  formModal({
    title: entry.file.name,
    fields: [
      entry.file.type.startsWith('image/') ? h('label.field', null, h('span', null, 'Alt text'), alt) : null,
      h('label.check', null, sp, h('span', null, 'Mark as spoiler')),
      visual ? h('label.check', null, once, h('span', null, 'View once')) : null,
    ],
    submit: async (f, close) => { entry.alt = alt.value.trim(); entry.spoiler = sp.checked; entry.once = visual && once.checked; onChange(); close(); },
  });
}

// ---------- voice messages ----------
// Records with MediaRecorder; samples loudness for the waveform while recording.
export function voiceRecorder(onSend, onCancel) {
  let rec, stream, chunks = [], start = 0, timer, ac, an, raf;
  const levels = [];
  const wave = h('div.rec-wave');
  const time = h('span.rec-time', null, '0:00');
  const el = h('div.recorder', null,
    h('button.icon-btn', { title: 'Cancel', onclick: () => stop(false) }, icon('trash')),
    h('span.rec-dot'), time, wave,
    h('button.icon-btn.send-voice', { title: 'Send', onclick: () => stop(true) }, icon('send')));
  const fmt = (ms) => `${Math.floor(ms / 60000)}:${pad(Math.floor(ms / 1000) % 60)}`;
  async function begin() {
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch { toast('Mic blocked', true); onCancel(); return false; }
    const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
    rec = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 48000 } : undefined);
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.start(250);
    start = Date.now();
    ac = new AudioContext();
    an = ac.createAnalyser();
    an.fftSize = 512;
    ac.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.fftSize);
    let lastPush = 0;
    const tick = () => {
      an.getByteTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += (v - 128) ** 2;
      const rms = Math.min(1, Math.sqrt(sum / buf.length) / 40);
      if (Date.now() - lastPush > 90) {
        lastPush = Date.now();
        levels.push(rms);
        const bar = h('i', { style: { height: Math.max(8, rms * 100) + '%' } });
        wave.append(bar);
        while (wave.children.length > 60) wave.firstChild.remove();
      }
      time.textContent = fmt(Date.now() - start);
      if (Date.now() - start > 5 * 60e3) stop(true);
      raf = requestAnimationFrame(tick);
    };
    tick();
    return true;
  }
  function stop(send) {
    cancelAnimationFrame(raf);
    const dur = (Date.now() - start) / 1000;
    if (!rec) { onCancel(); return; }
    rec.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      try { ac.close(); } catch {}
      if (!send || dur < 0.6) { onCancel(); return; }
      const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
      // squash the level history into up to 64 bars
      const n = Math.min(64, levels.length);
      const wavePts = [];
      for (let i = 0; i < n; i++) {
        const a = Math.floor(i * levels.length / n), b = Math.max(a + 1, Math.floor((i + 1) * levels.length / n));
        wavePts.push(Math.round(Math.max(...levels.slice(a, b)) * 255));
      }
      const ext = (rec.mimeType || '').includes('mp4') ? 'm4a' : (rec.mimeType || '').includes('ogg') ? 'ogg' : 'webm';
      const file = new File([blob], `voice-message.${ext}`, { type: (rec.mimeType || 'audio/webm').split(';')[0] });
      onSend(file, { wave: wavePts, dur: Math.round(dur * 10) / 10 });
    };
    rec.stop();
  }
  return { el, begin, stop };
}

export async function sendVoice(chId, file, meta, reply) {
  const r = await upload(file, null, meta, chId);
  await api('POST', `/channels/${chId}/messages`, { files: [r.id], voice: true, reply: reply || undefined });
}

// ---------- slash commands ----------
export const COMMANDS = [
  { name: 'shrug', desc: 'Appends ¯\\_(ツ)_/¯', arg: 'message' },
  { name: 'tableflip', desc: 'Appends (╯°□°)╯︵ ┻━┻', arg: 'message' },
  { name: 'unflip', desc: 'Appends ┬─┬ノ( º _ ºノ)', arg: 'message' },
  { name: 'lenny', desc: 'Appends ( ͡° ͜ʖ ͡°)', arg: 'message' },
  { name: 'me', desc: 'Says it in italics', arg: 'action' },
  { name: 'spoiler', desc: 'Hides the message behind a spoiler', arg: 'message' },
  { name: 'silent', desc: 'Sends without notifying anyone', arg: 'message' },
  { name: 'confetti', desc: 'Sends with confetti', arg: 'message' },
  { name: 'balloons', desc: 'Sends with balloons', arg: 'message' },
  { name: 'fireworks', desc: 'Sends with fireworks', arg: 'message' },
  { name: 'hearts', desc: 'Sends with floating hearts', arg: 'message' },
  { name: 'lasers', desc: 'Sends with lasers', arg: 'message' },
  { name: 'slam', desc: 'Slams the message down', arg: 'message' },
  { name: 'tts', desc: 'Reads the message out loud to everyone here', arg: 'message' },
  { name: 'poll', desc: 'Starts a poll', arg: 'question' },
  { name: 'gif', desc: 'Searches GIFs', arg: 'search' },
  { name: 'schedule', desc: 'Sends this message later', arg: 'message' },
  { name: 'scheduled', desc: 'Shows your scheduled messages' },
  { name: 'status', desc: 'Sets your custom status', arg: 'text' },
  { name: 'msg', desc: 'Sends a direct message', arg: '@user message' },
  { name: 'timestamp', desc: 'Inserts a time that shows in everyone\'s time zone', arg: 'time' },
  { name: 'timeout', desc: 'Times someone out', arg: '@user 10m reason', perm: 'timeout' },
  { name: 'warn', desc: 'Warns someone', arg: '@user reason', perm: 'timeout|kick|ban|manageMessages' },
  { name: 'kick', desc: 'Kicks someone', arg: '@user reason', perm: 'kick' },
  { name: 'ban', desc: 'Bans someone', arg: '@user reason', perm: 'ban' },
  { name: 'purge', desc: 'Deletes recent messages here', arg: 'count @user', perm: 'manageMessages' },
  { name: 'lock', desc: 'Only mods can talk here', perm: 'manageChannels' },
  { name: 'unlock', desc: 'Lets everyone talk here again', perm: 'manageChannels' },
  { name: 'slowmode', desc: 'Sets slowmode here', arg: '10s, 1m, off', perm: 'manageChannels' },
];
const SPAN = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 };
const parseSpan = (t) => { const m = /^(\d+)\s*([smhdw])?$/i.exec(t || ''); return m ? +m[1] * SPAN[(m[2] || 'm').toLowerCase()] : null; };
async function who(arg, sid) {
  const m = /^<@([a-z0-9]+)>|^@?([a-z0-9_.]{2,24})/i.exec(arg || '');
  if (!m) throw new Error('Mention someone first');
  const { S } = await import('./state.js');
  const s = S.servers.get(sid);
  let uid = m[1];
  if (!uid) uid = s.members.find(u => (S.users[u] || {}).name === m[2].toLowerCase());
  if (!uid) throw new Error('Not in this server: ' + m[0]);
  return { uid, rest: arg.slice(m[0].length).trim() };
}

// Returns { body, opts } to send, or null if the command handled itself.
export async function runCommand(text, ctx) {
  const m = /^\/(\w+)(?:\s+([\s\S]*))?$/.exec(text);
  if (!m) return { body: text };
  const cmd = m[1].toLowerCase(), arg = (m[2] || '').trim();
  switch (cmd) {
    case 'shrug': return { body: (arg ? arg + ' ' : '') + '¯\\\\\\_(ツ)\\_/¯' };
    case 'tableflip': return { body: (arg ? arg + ' ' : '') + '(╯°□°)╯︵ ┻━┻' };
    case 'unflip': return { body: (arg ? arg + ' ' : '') + '┬─┬ノ( º _ ºノ)' };
    case 'lenny': return { body: (arg ? arg + ' ' : '') + '( ͡° ͜ʖ ͡°)' };
    case 'me': return { body: arg ? `_${arg}_` : '' };
    case 'spoiler': return { body: arg ? `||${arg}||` : '' };
    case 'silent': return { body: arg, opts: { silent: true } };
    case 'confetti': case 'balloons': case 'fireworks': case 'hearts': case 'lasers': case 'slam': return { body: arg, opts: { fx: cmd } };
    case 'tts': return { body: arg, opts: { tts: true } };
    case 'poll': pollModal(ctx.chId, arg); return null;
    case 'gif': ctx.openGifs(arg); return null;
    case 'schedule': if (!arg) { toast('Write the message after /schedule', true); return null; } scheduleModal(ctx.chId, ctx.encode(arg)); return null;
    case 'scheduled': scheduledList(ctx.chId); return null;
    case 'timeout': case 'warn': case 'kick': case 'ban': {
      if (!ctx.sid) { toast('Only works in servers', true); return null; }
      try {
        const { uid, rest } = await who(arg, ctx.sid);
        if (cmd === 'timeout') {
          const mm = /^(\S+)\s*([\s\S]*)$/.exec(rest);
          const secs = mm && parseSpan(mm[1]);
          await api('PUT', `/servers/${ctx.sid}/timeouts/${uid}`, { secs: secs || 600, reason: secs ? mm[2] : rest });
          toast(`Timed out for ${secs ? mm[1] : '10m'}`);
        } else if (cmd === 'warn') { if (!rest) throw new Error('Add a reason'); await api('POST', `/servers/${ctx.sid}/warns/${uid}`, { reason: rest }); toast('Warning sent'); }
        else if (cmd === 'kick') { await api('POST', `/servers/${ctx.sid}/kick`, { uid, reason: rest }); toast('Kicked'); }
        else { await api('POST', `/servers/${ctx.sid}/bans`, { uid, reason: rest, purge: 0 }); toast('Banned'); }
      } catch (x) { toast(x.message, true); }
      return null;
    }
    case 'purge': {
      const mm = /^(\d+)\s*([\s\S]*)$/.exec(arg);
      if (!mm) { toast('Try /purge 20 or /purge 20 @name', true); return null; }
      try {
        const b = { count: Math.min(+mm[1], 100) };
        if (mm[2]) b.user = (await who(mm[2], ctx.sid)).uid;
        const r = await api('POST', `/channels/${ctx.chId}/purge`, b);
        toast(`Deleted ${r.deleted} message${r.deleted === 1 ? '' : 's'}`);
      } catch (x) { toast(x.message, true); }
      return null;
    }
    case 'lock': case 'unlock':
      try { await api('POST', `/channels/${ctx.chId}/lock`, { on: cmd === 'lock' }); toast(cmd === 'lock' ? 'Locked. Only mods can talk' : 'Unlocked'); } catch (x) { toast(x.message, true); }
      return null;
    case 'slowmode': {
      const secs = /^(off|0)$/i.test(arg) ? 0 : parseSpan(arg);
      if (secs == null) { toast('Try /slowmode 10s or /slowmode off', true); return null; }
      try { await api('PATCH', `/channels/${ctx.chId}`, { slow: Math.min(secs, 21600) }); toast(secs ? 'Slowmode on' : 'Slowmode off'); } catch (x) { toast(x.message, true); }
      return null;
    }
    case 'status': await api('PATCH', '/me', { status: arg, suntil: null }); toast(arg ? 'Status set' : 'Status cleared'); return null;
    case 'msg': {
      const mm = /^@?([a-z0-9_.]{2,24})\s+([\s\S]+)$/i.exec(arg);
      if (!mm) { toast('Try /msg @name hello', true); return null; }
      const d = await api('POST', '/dms', { name: mm[1] });
      await api('POST', `/channels/${d.id}/messages`, { body: ctx.encode(mm[2]) });
      toast(`Sent to ${d.user.display}`);
      return null;
    }
    case 'timestamp': {
      const d = arg ? new Date(arg) : new Date();
      if (isNaN(d)) { toast('Couldn\'t read that time', true); return null; }
      return { body: `<t:${Math.floor(+d / 1000)}:f>`, keep: true };
    }
  }
  return { body: text };
}

// ---------- server/channel pick helper for links ----------
export function serverGlyph(s) { return h('div.fwd-ic', null, serverIcon(s, 28)); }
