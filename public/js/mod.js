// Moderation UI: member actions (timeout, warn, kick, ban, mod view, report),
// server safety settings, AutoMod rules, audit log, bans, reports, purge/lock
// helpers and the two-factor settings.
import { h, icon, clear, toast, copyText, relTime, fullDate } from './util.js';
import { api } from './api.js';
import { S, user, displayName, permsOf, rolesOf, nameStyle, emit, on } from './state.js';
import { modal, formModal, confirmModal, avatar, menu } from './ui.js';

const live = (s) => S.servers.get(s.id) || s;
const field = (label, el, sub) => h('label.field', null, h('span', null, label), el, sub ? h('small.dim.f-sub', null, sub) : null);
const select = (opts, val) => { const el = h('select.input.sel'); for (const [v, l] of opts) el.append(h('option', { value: String(v), selected: String(v) === String(val) }, l)); return el; };
const sw = (on_, set) => {
  const b = h('button.switch' + (on_ ? '.on' : ''), { type: 'button', role: 'switch', onclick: async () => {
    const next = !b.classList.contains('on');
    b.classList.toggle('on', next);
    try { if (await set(next) === false) b.classList.toggle('on', !next); } catch (x) { b.classList.toggle('on', !next); toast(x.message, true); }
  } });
  return b;
};
const row = (label, ctl, sub) => h('div.row-set', null, h('span', null, label, sub ? h('small.dim', null, sub) : null), ctl);
const dur = (secs) => { if (secs < 3600) return Math.round(secs / 60) + ' min'; if (secs < 86400) return Math.round(secs / 3600) + ' h'; return Math.round(secs / 86400) + ' d'; };
export const left = (t) => { const s = Math.max(0, Math.ceil((t - Date.now()) / 1000)); const d = Math.floor(s / 86400), hh = Math.floor(s / 3600) % 24, mm = Math.floor(s / 60) % 60, ss = s % 60; return d ? `${d}d ${hh}h` : hh ? `${hh}h ${String(mm).padStart(2, '0')}m` : `${mm}:${String(ss).padStart(2, '0')}`; };
export const isTimedOut = (sid, uid = S.me.id) => { const s = S.servers.get(sid); return !!(s && s.touts && s.touts[uid] > Date.now()); };
const isMod = (sid) => { const P = permsOf(sid); return ['kick', 'ban', 'timeout', 'manageMessages'].some(x => P.has(x)); };

// ---------- member actions ----------
const TIMEOUTS = [[60, '60 seconds'], [300, '5 minutes'], [600, '10 minutes'], [3600, '1 hour'], [86400, '1 day'], [604800, '1 week']];
export function timeoutModal(s, uid) {
  const d = select(TIMEOUTS, 600);
  const reason = h('input.input', { maxLength: 300, placeholder: 'Optional' });
  formModal({ title: `Time out ${displayName(uid, s.id)}`, lead: 'They can read but can\'t talk, react or join voice until it ends.',
    fields: [field('Duration', d), field('Reason', reason)], cta: 'Time out', danger: true,
    submit: async (f, close) => { await api('PUT', `/servers/${s.id}/timeouts/${uid}`, { secs: +d.value, reason: reason.value }); toast(`Timed out for ${dur(+d.value)}`); close(); } });
}
export async function untimeout(s, uid) { await api('PUT', `/servers/${s.id}/timeouts/${uid}`, { secs: 0 }); toast('Timeout removed'); }
export function warnModal(s, uid) {
  const reason = h('textarea.input', { rows: 2, maxLength: 300, required: true });
  formModal({ title: `Warn ${displayName(uid, s.id)}`, lead: 'They\'ll see this right away. It stays on their record in this server.',
    fields: field('Reason', reason), cta: 'Send warning',
    submit: async (f, close) => { const r = await api('POST', `/servers/${s.id}/warns/${uid}`, { reason: reason.value }); toast(r.count > 1 ? `Warning sent. That's ${r.count}` : 'Warning sent'); close(); } });
}
export function kickModal(s, uid) {
  const reason = h('input.input', { maxLength: 300, placeholder: 'Optional' });
  formModal({ title: `Kick ${displayName(uid, s.id)}`, lead: 'They can rejoin with an invite.', fields: field('Reason', reason), cta: 'Kick', danger: true,
    submit: async (f, close) => { await api('POST', `/servers/${s.id}/kick`, { uid, reason: reason.value }); toast('Kicked'); close(); } });
}
const PURGES = [[0, 'Don\'t delete any'], [3600, 'Last hour'], [21600, 'Last 6 hours'], [43200, 'Last 12 hours'], [86400, 'Last 24 hours'], [259200, 'Last 3 days'], [604800, 'Last 7 days']];
export function banModal(s, uid) {
  const purge = select(PURGES, 3600);
  const reason = h('input.input', { maxLength: 300, placeholder: 'Optional' });
  formModal({ title: `Ban ${displayName(uid, s.id)}`, lead: 'They\'re removed and can\'t come back until someone unbans them.',
    fields: [field('Delete their messages from', purge), field('Reason', reason)], cta: 'Ban', danger: true,
    submit: async (f, close) => { const r = await api('POST', `/servers/${s.id}/bans`, { uid, reason: reason.value, purge: +purge.value }); toast(r.purged ? `Banned. Deleted ${r.purged} message${r.purged === 1 ? '' : 's'}` : 'Banned'); close(); } });
}
export function memberModItems(sid, uid) {
  const s = S.servers.get(sid);
  if (!s || uid === S.me.id || !s.members.includes(uid)) return [];
  const P = permsOf(sid);
  const owner = uid === s.owner;
  const out = [];
  if (isMod(sid)) out.push({ label: 'Mod view', icon: 'shield', run: () => modView(s, uid) });
  if (P.has('timeout') && !owner) out.push(isTimedOut(sid, uid) ? { label: 'Remove timeout', icon: 'clock', run: () => untimeout(s, uid).catch(x => toast(x.message, true)) } : { label: 'Time out', icon: 'clock', run: () => timeoutModal(s, uid) });
  if (isMod(sid) && !owner) out.push({ label: 'Warn', icon: 'alert', run: () => warnModal(s, uid) });
  if (P.has('kick') && !owner) out.push({ label: 'Kick', icon: 'out', danger: true, run: () => kickModal(s, uid) });
  if (P.has('ban') && !owner) out.push({ label: 'Ban', icon: 'block', danger: true, run: () => banModal(s, uid) });
  return out;
}

// ---------- reports ----------
const REASONS = [['spam', 'Spam'], ['harassment', 'Harassment or bullying'], ['hate', 'Hate'], ['violence', 'Threats or violence'], ['sexual', 'Sexual content'], ['selfharm', 'Self-harm'], ['scam', 'Scam or phishing'], ['impersonation', 'Pretending to be someone'], ['other', 'Something else']];
export const reasonLabel = (k) => (REASONS.find(r => r[0] === k) || [k, k])[1];
export function reportModal({ kind, target, sid, preview }) {
  let reason = null;
  const list = h('div.rep-reasons');
  for (const [k, l] of REASONS) list.append(h('button.rep-r', { type: 'button', onclick: (e) => { reason = k; list.querySelectorAll('.rep-r').forEach(b => b.classList.toggle('on', b === e.currentTarget)); } }, h('span', null, l), h('i.rep-dot')));
  const note = h('textarea.input', { rows: 2, maxLength: 500, placeholder: 'Anything else? (optional)' });
  formModal({
    title: kind === 'msg' ? 'Report message' : kind === 'user' ? 'Report ' + displayName(target) : 'Report server',
    lead: sid ? 'This goes to the server\'s moderators.' : 'This goes to the Suspense team.',
    fields: [preview || null, list, note].filter(Boolean), cta: 'Send report',
    submit: async (f, close) => {
      if (!reason) throw new Error('Pick a reason');
      await api('POST', '/reports', { kind, target, sid, reason, note: note.value });
      close(); toast('Thanks. Report sent');
    },
  });
}

// ---------- mod view ----------
export async function modView(s0, uid) {
  const s = live(s0);
  let d;
  try { d = await api('GET', `/servers/${s.id}/modview/${uid}`); } catch (x) { toast(x.message, true); return; }
  Object.assign(S.users, d.users || {});
  const u = user(uid);
  modal((close) => {
    const stat = (n, l) => h('div.mv-stat', null, h('b', null, n), h('span', null, l));
    const head = h('div.mv-head', null, avatar(uid, 56, { sid: s.id }),
      h('div.grow', null, h('h2', { style: nameStyle(s.id, uid) }, displayName(uid, s.id)), h('div.dim', null, '@' + u.name, d.guest ? ' · guest' : '', d.mfa ? ' · 2FA on' : '')),
      h('button.icon-btn', { title: 'Close', onclick: close }, icon('x')));
    const stats = h('div.mv-stats', null,
      stat(relTime(d.created).replace(' ago', ''), 'account age'), stat(d.joined ? relTime(d.joined).replace(' ago', '') : '—', 'in server'),
      stat(d.messages, 'messages'), stat(d.warns.length, d.warns.length === 1 ? 'warning' : 'warnings'), stat(d.reports, d.reports === 1 ? 'report' : 'reports'));
    const flags = h('div.mv-flags');
    if (d.tout) flags.append(h('span.mv-flag.warn', null, icon('clock', 'sm'), `Timed out · ${left(d.tout)} left`));
    if (d.ban) flags.append(h('span.mv-flag.bad', null, icon('block', 'sm'), `Banned by ${displayName(d.ban.by)}${d.ban.reason ? ': ' + d.ban.reason : ''}`));
    if (!d.member && !d.ban) flags.append(h('span.mv-flag', null, 'Not in this server'));
    const roles = rolesOf(s, uid).filter(r => r.id !== s.id);
    const acts = h('div.mv-acts', null, memberModItems(s.id, uid).filter(i => i.label !== 'Mod view').map(i => h('button.btn.small' + (i.danger ? '.danger' : ''), { onclick: () => { close(); i.run(); } }, icon(i.icon, 'sm'), i.label)));
    const sec = (title, body) => h('div.mv-sec', null, h('h3', null, title), body);
    const warns = d.warns.length ? h('div.mv-list', null, d.warns.map(w => h('div.mv-item', null, icon('alert', 'sm'), h('div.grow', null, h('div', null, w.reason), h('small.dim', null, `${displayName(w.by)} · ${relTime(w.at)}`)),
      h('button.icon-btn', { title: 'Remove warning', onclick: async (e) => { await api('DELETE', '/warns/' + w.id); e.currentTarget.closest('.mv-item').remove(); } }, icon('x', 'sm'))))) : h('p.dim', null, 'No warnings.');
    const recent = d.recent.length ? h('div.mv-list', null, d.recent.map(m => h('button.mv-msg', { onclick: () => { close(); import('./panels.js').then(p => p.jumpTo({ id: m.id, ch: m.ch })); } },
      h('small.dim', null, `#${m.chName} · ${relTime(parseInt(m.id, 36) / 1024)}`), h('div', null, m.body || (m.files ? `${m.files} attachment${m.files > 1 ? 's' : ''}` : '…'))))) : h('p.dim', null, 'Nothing yet.');
    const hist = d.log.length ? h('div.mv-list', null, d.log.map(a => h('div.mv-item', null, actIcon(a.action), h('div.grow', null, h('div', null, auditText(a, s)), h('small.dim', null, relTime(a.at)))))) : h('p.dim', null, 'Clean record.');
    return h('div.modview', null, head, flags, stats,
      roles.length ? h('div.p-roles', null, roles.map(r => h('span.role-chip', null, h('i', { style: { background: r.color || 'var(--text-3)' } }), r.name))) : null,
      acts, sec('Warnings', warns), sec('Recent messages', recent), sec('History', hist));
  }, { wide: true });
}

// ---------- audit log text ----------
const A_ICON = { member: 'users', role: 'shield', channel: 'hash', message: 'msg', automod: 'bolt', server: 'gear', invite: 'link', emoji: 'smile', voice: 'voice', event: 'calendar', raid: 'alert', report: 'flag' };
function actIcon(action) {
  const k = action.split('.')[0];
  const bad = /ban|kick|timeout|block|delete|purge|lock|warn|raid|disconnect/.test(action) && !/unban|untimeout|unlock|unwarn/.test(action);
  return h('span.au-ic' + (bad ? '.bad' : ''), null, icon(A_ICON[k] || 'dots', 'sm'));
}
export function auditText(a, s) {
  const W = (id) => h('b', null, id ? displayName(id, s && s.id) : 'Someone');
  const N = (t) => h('b', null, t);
  const x = a.extra || {};
  const why = x.reason ? h('span.dim', null, ` · ${x.reason}`) : null;
  const ch = x.name ? N('#' + x.name) : x.ch && S.channels.get(x.ch) ? N('#' + S.channels.get(x.ch).name) : null;
  switch (a.action) {
    case 'member.ban': return [W(a.actor), ' banned ', W(a.target), x.purged ? ` and deleted ${x.purged} messages` : '', why];
    case 'member.unban': return [W(a.actor), ' unbanned ', W(a.target)];
    case 'member.bulkban': return [W(a.actor), ` banned ${x.n} people at once`, why];
    case 'member.kick': return [W(a.actor), ' kicked ', W(a.target), why];
    case 'member.timeout': return [W(a.actor), ' timed out ', W(a.target), ` until ${new Date(x.until).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`, why];
    case 'member.untimeout': return [W(a.actor), ' removed the timeout on ', W(a.target)];
    case 'member.warn': return [W(a.actor), ' warned ', W(a.target), why];
    case 'member.unwarn': return [W(a.actor), ' removed a warning from ', W(a.target)];
    case 'member.nick': return [W(a.actor), x.to ? [' set ', W(a.target), '\'s nickname to ', N(x.to)] : [' cleared ', W(a.target), '\'s nickname']];
    case 'member.roles': return [W(a.actor), ' updated ', W(a.target), '\'s roles', x.add && x.add.length ? [' · added ', N(x.add.join(', '))] : '', x.remove && x.remove.length ? [' · removed ', N(x.remove.join(', '))] : ''];
    case 'automod.block': return [h('b', null, 'AutoMod'), x.join ? ' stopped ' : ' blocked a message from ', W(a.target), x.join ? ' from joining' : '', x.rule ? h('span.dim', null, ` · ${x.rule}`) : null];
    case 'automod.flag': return [h('b', null, 'AutoMod'), ' flagged a message from ', W(a.target), x.rule ? h('span.dim', null, ` · ${x.rule}`) : null];
    case 'automod.timeout': return [h('b', null, 'AutoMod'), ' timed out ', W(a.target), x.rule ? h('span.dim', null, ` · ${x.rule}`) : null];
    case 'automod.create': return [W(a.actor), ' made the AutoMod rule ', N(x.name)];
    case 'automod.update': return [W(a.actor), ' changed the AutoMod rule ', N(x.name)];
    case 'automod.delete': return [W(a.actor), ' deleted the AutoMod rule ', N(x.name)];
    case 'message.delete': return [W(a.actor), ' deleted a message from ', W(a.target), ch ? [' in ', ch] : ''];
    case 'message.purge': return [W(a.actor), ` purged ${x.n} message${x.n === 1 ? '' : 's'}`, a.target ? [' from ', W(a.target)] : '', ch ? [' in ', ch] : ''];
    case 'message.pin': return [W(a.actor), ' pinned a message', ch ? [' in ', ch] : ''];
    case 'message.unpin': return [W(a.actor), ' unpinned a message', ch ? [' in ', ch] : ''];
    case 'channel.create': return [W(a.actor), ' made ', ch || N(x.name)];
    case 'channel.update': return [W(a.actor), ' edited ', ch];
    case 'channel.delete': return [W(a.actor), ' deleted ', ch];
    case 'channel.perms': return [W(a.actor), ' changed permissions in ', ch, x.who ? [' for ', N(x.who)] : x.uid ? [' for ', W(x.uid)] : ''];
    case 'channel.lock': return [W(a.actor), ' locked ', ch];
    case 'channel.unlock': return [W(a.actor), ' unlocked ', ch];
    case 'role.create': return [W(a.actor), ' made the role ', N(x.name)];
    case 'role.update': return [W(a.actor), ' edited the role ', N(x.name)];
    case 'role.delete': return [W(a.actor), ' deleted the role ', N(x.name)];
    case 'server.update': return [W(a.actor), ' updated the server', x.keys && x.keys.length ? h('span.dim', null, ` · ${x.keys.join(', ')}`) : ''];
    case 'server.safety': return [W(a.actor), ' changed safety settings'];
    case 'invite.delete': return [W(a.actor), ' deleted the invite ', N(x.code)];
    case 'emoji.create': return [W(a.actor), ' added the emoji ', N(':' + x.name + ':')];
    case 'emoji.delete': return [W(a.actor), ' removed the emoji ', N(':' + x.name + ':')];
    case 'voice.mute': return [W(a.actor), ' server muted ', W(a.target)];
    case 'voice.unmute': return [W(a.actor), ' unmuted ', W(a.target)];
    case 'voice.deafen': return [W(a.actor), ' server deafened ', W(a.target)];
    case 'voice.undeafen': return [W(a.actor), ' undeafened ', W(a.target)];
    case 'voice.move': return [W(a.actor), ' moved ', W(a.target), ' to another channel'];
    case 'voice.disconnect': return [W(a.actor), ' disconnected ', W(a.target), ' from voice'];
    case 'event.create': return [W(a.actor), ' scheduled ', N(x.name)];
    case 'event.delete': return [W(a.actor), ' cancelled ', N(x.name)];
    case 'raid.lock': return [h('b', null, 'Raid protection'), ` paused joins after ${x.joins} people joined in ${x.secs}s`];
    case 'report.resolved': return [W(a.actor), ' resolved a report about ', W(a.target)];
    case 'report.dismissed': return [W(a.actor), ' dismissed a report about ', W(a.target)];
  }
  return [W(a.actor), ' ', a.action];
}

// ---------- server settings: safety ----------
export function safetyPane(s0) {
  const s = live(s0);
  const owner = s.owner === S.me.id;
  const wrap = h('div', null, h('h2', null, 'Safety'));
  const patch = (b) => api('PATCH', `/servers/${s.id}`, b);
  const VER = [[0, 'None'], [1, 'Saved account'], [2, 'Account older than 5 minutes'], [3, 'Member for 10 minutes'], [4, 'Two-factor on']];
  const ver = select(VER, s.verify || 0);
  ver.onchange = () => patch({ verify: +ver.value }).then(() => toast('Saved')).catch(x => toast(x.message, true));
  const media = select([[0, 'Off'], [1, 'Members without roles'], [2, 'Everyone']], s.mediaf || 0);
  media.onchange = () => patch({ mediaf: +media.value }).then(() => toast('Saved')).catch(x => toast(x.message, true));
  wrap.append(
    row('Verification level', ver, 'What someone needs before they can chat. People with a role skip it.'),
    row('Blur media from', media, 'Images and videos stay blurred until clicked.'),
    owner ? row('Mods need two-factor', sw(!!s.mfa, (v) => patch({ mfa: v })), 'Moderator actions are blocked for anyone without 2FA.') : null);
  // pauses
  const pauseRow = (label, key, sub) => {
    const until = live(s)[key];
    const box = h('div.pe-row');
    const draw = () => {
      clear(box);
      const u = live(s)[key];
      if (u && u > Date.now()) box.append(h('span.dim', null, `Paused · ${left(u)} left`), h('button.btn.small', { onclick: () => patch({ [key]: 0 }).then(() => setTimeout(draw, 300)) }, 'Resume'));
      else box.append(select([[1, '1 hour'], [6, '6 hours'], [12, '12 hours'], [24, '24 hours']], 1), h('button.btn.small.danger', { onclick: (e) => patch({ [key]: +e.currentTarget.previousSibling.value }).then(() => { toast('Paused'); setTimeout(draw, 300); }) }, 'Pause'));
    };
    draw();
    return row(label, box, sub);
  };
  wrap.append(h('h3', null, 'Lockdown'),
    pauseRow('Pause invites', 'invpause', 'Nobody new can join.'),
    pauseRow('Pause DMs', 'dmpause', 'Members who aren\'t friends can\'t start new DMs with each other.'));
  // raid
  const r = { ...(s.raid || { on: false, joins: 10, secs: 10, minAge: 0, avatar: false, alert: null, lockMins: 60 }) };
  const textChans = s.channels.filter(c => c.kind === 'text');
  const joins = h('input.input.num', { type: 'number', min: 3, max: 50, value: r.joins });
  const secs = h('input.input.num', { type: 'number', min: 5, max: 300, value: r.secs });
  const lock = select([[15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [180, '3 hours'], [720, '12 hours']], r.lockMins);
  const age = select([[0, 'Any age'], [10, '10 minutes'], [60, '1 hour'], [1440, '1 day'], [10080, '1 week'], [43200, '1 month']], r.minAge);
  const alert = select([['', 'Don\'t post'], ...textChans.map(c => [c.id, '#' + c.name])], r.alert || '');
  const raidBody = h('div.raid-body' + (r.on ? '' : '.off'));
  const save = () => patch({ raid: { on: r.on, joins: +joins.value, secs: +secs.value, lockMins: +lock.value, minAge: +age.value, avatar: r.avatar, alert: alert.value || null } }).then(() => toast('Saved')).catch(x => toast(x.message, true));
  for (const el of [joins, secs, lock, age, alert]) el.addEventListener('change', save);
  raidBody.append(
    row('Pause joins when', h('div.pe-row', null, joins, h('span.dim', null, 'people join within'), secs, h('span.dim', null, 'seconds'))),
    row('Pause for', lock),
    row('Accounts must be at least', age),
    row('Require a profile picture', sw(r.avatar, (v) => { r.avatar = v; return save(); })),
    row('Post alerts in', alert));
  wrap.append(h('h3', null, 'Raid protection'), row('Raid protection', sw(r.on, (v) => { r.on = v; raidBody.classList.toggle('off', !v); return save(); })), raidBody);
  return wrap;
}

// ---------- AutoMod ----------
const KINDS = {
  keyword: ['Blocked words', 'Words, phrases or patterns'], spam: ['Spam', 'Floods and copy-paste'], mentions: ['Mention spam', 'Too many pings in one message'],
  links: ['Links', 'Links outside an allow list'], invites: ['Invites', 'Invites to other servers'], caps: ['Caps lock', 'Mostly capital letters'],
  emoji: ['Emoji spam', 'Too many emoji'], zalgo: ['Glitch text', 'Stacked accent marks'], names: ['Names', 'Usernames and nicknames'],
};
const TOUT_OPTS = [[0, 'No timeout'], [60, '60 seconds'], [300, '5 minutes'], [600, '10 minutes'], [3600, '1 hour'], [86400, '1 day'], [604800, '1 week']];
export function automodPane(s0) {
  const s = live(s0);
  const wrap = h('div', null, h('div.pane-head', null, h('h2', null, 'AutoMod'), h('button.btn.primary.small', { onclick: () => pickKind() }, icon('plus', 'sm'), 'New rule')));
  const list = h('div.am-list');
  let rules = [];
  const draw = () => {
    clear(list);
    if (!rules.length) list.append(h('div.empty-note', null, h('b', null, 'No rules yet'), h('span', null, 'AutoMod checks every message before it posts.')));
    for (const r of rules) {
      const sum = [r.acts.block ? 'Block' : null, r.acts.alert ? 'Alert' : null, r.acts.timeout ? 'Timeout ' + dur(r.acts.timeout) : null].filter(Boolean).join(' · ');
      list.append(h('div.am-rule' + (r.enabled ? '' : '.off'), null,
        h('span.am-ic', null, icon(r.kind === 'keyword' || r.kind === 'names' ? 'filter' : r.kind === 'links' || r.kind === 'invites' ? 'link' : r.kind === 'mentions' ? 'at' : 'bolt', 'sm')),
        h('button.grow.am-main', { onclick: () => editRule(r.kind, r) }, h('b', null, r.name), h('small.dim', null, `${KINDS[r.kind][0]} · ${sum}`)),
        sw(r.enabled, async (v) => { rules = (await api('PATCH', '/automod/' + r.id, { enabled: v })).rules; setTimeout(draw, 200); })));
    }
  };
  const load = () => api('GET', `/servers/${s.id}/automod`).then(d => { rules = d.rules; draw(); }).catch(x => toast(x.message, true));
  const pickKind = () => {
    const el = h('div.am-kinds');
    modal((close) => {
      for (const [k, [n, d]] of Object.entries(KINDS)) el.append(h('button.am-kind', { onclick: () => { close(); setTimeout(() => editRule(k), 180); } }, h('b', null, n), h('small.dim', null, d)));
      return h('div', null, h('div.modal-body', null, h('h2', null, 'New rule'), el), h('div.modal-foot', null, h('button.btn', { onclick: close }, 'Cancel')));
    });
  };
  const editRule = (kind, r) => {
    const c = (r && r.cfg) || {};
    const a = (r && r.acts) || { block: true, alert: null, timeout: 0, msg: null };
    const name = h('input.input', { maxLength: 60, value: r ? r.name : KINDS[kind][0], required: true });
    const fields = [field('Name', name)];
    let words, regex, allow, limit, dupes;
    if (kind === 'keyword' || kind === 'names') {
      words = h('textarea.input', { rows: 3, placeholder: 'free nitro, *scam*, leaked*' }, (c.words || []).join(', '));
      regex = h('textarea.input.mono', { rows: 2, placeholder: 'one pattern per line' }, (c.regex || []).join('\n'));
      allow = h('input.input', { placeholder: 'words that are fine', value: (c.allow || []).join(', ') });
      fields.push(field('Words and phrases', words, 'Comma separated. * matches part of a word: *cheat* also catches "cheating".'), field('Patterns', regex), field('Allowed anyway', allow));
    } else if (kind === 'links') {
      allow = h('textarea.input', { rows: 2, placeholder: 'youtube.com, wikipedia.org' }, (c.allow || []).join(', '));
      fields.push(field('Allowed sites', allow, 'Subdomains count too.'));
    } else if (kind in { mentions: 1, caps: 1, emoji: 1, spam: 1 }) {
      const L = { mentions: ['Most mentions allowed', 5], caps: ['Only check messages with at least this many letters', 12], emoji: ['Most emoji allowed', 10], spam: ['Most messages in 10 seconds', 7] }[kind];
      limit = h('input.input.num', { type: 'number', value: c.limit || L[1] });
      fields.push(field(L[0], limit));
      if (kind === 'spam') { dupes = h('input.input.num', { type: 'number', value: c.dupes || 3 }); fields.push(field('Same message repeated', dupes, 'Within a minute.')); }
    }
    const block = sw(a.block !== false, () => {});
    const msg = h('input.input', { maxLength: 150, placeholder: 'Shown to the sender (optional)', value: a.msg || '' });
    const alert = select([['', 'Don\'t alert'], ...s.channels.filter(x => x.kind === 'text').map(x => [x.id, '#' + x.name])], a.alert || '');
    const tout = select(TOUT_OPTS, a.timeout || 0);
    const exR = h('div.am-chips');
    const ex = new Set(((r && r.exempt && r.exempt.roles) || []));
    for (const role of s.roles.filter(x => x.id !== s.id)) exR.append(h('button.chip-t' + (ex.has(role.id) ? '.on' : ''), { type: 'button', onclick: (e) => { ex.has(role.id) ? ex.delete(role.id) : ex.add(role.id); e.currentTarget.classList.toggle('on'); } }, h('i', { style: { background: role.color || 'var(--text-3)' } }), role.name));
    const test = h('input.input', { placeholder: 'Try a message' });
    const testOut = h('span.am-test');
    let tt = null;
    const cfgNow = () => ({ words: words && words.value, regex: regex && regex.value, allow: allow && allow.value, limit: limit && +limit.value, dupes: dupes && +dupes.value });
    test.oninput = () => { clearTimeout(tt); tt = setTimeout(async () => {
      if (!test.value) { testOut.textContent = ''; testOut.className = 'am-test'; return; }
      try { const d = await api('POST', `/servers/${s.id}/automodtest`, { kind, name: 'test', cfg: cfgNow(), text: test.value }); testOut.className = 'am-test ' + (d.hit ? 'hit' : 'ok'); testOut.textContent = d.hit ? `Caught: "${d.hit}"` : 'Passes'; }
      catch (x) { testOut.className = 'am-test hit'; testOut.textContent = x.message; }
    }, 250); };
    if (kind !== 'spam') fields.push(h('div.am-try', null, test, testOut));
    fields.push(h('h3.f-h', null, 'When it matches'),
      row(kind === 'names' ? 'Block the name' : 'Block the message', block), kind === 'names' ? null : field('Message to the sender', msg),
      field('Alert channel', alert), kind === 'names' ? null : field('Time them out', tout),
      h('h3.f-h', null, 'Skip these roles'), exR);
    formModal({
      title: r ? 'Edit rule' : KINDS[kind][0], fields: fields.filter(Boolean), cta: r ? 'Save' : 'Create rule', wide: true,
      extra: r ? h('button.btn.link.danger-text', { type: 'button', onclick: async (e) => { rules = (await api('DELETE', '/automod/' + r.id)).rules; draw(); e.currentTarget.closest('.scrim').querySelector('.modal-foot .btn.link:not(.danger-text)').click(); } }, 'Delete rule') : null,
      submit: async (f, close) => {
        const body = { kind, name: name.value, cfg: cfgNow(), acts: { block: block.classList.contains('on'), msg: msg.value, alert: alert.value || null, timeout: +tout.value }, exempt: { roles: [...ex] } };
        rules = (await api(r ? 'PATCH' : 'POST', r ? '/automod/' + r.id : `/servers/${s.id}/automod`, body)).rules;
        draw(); close(); toast(r ? 'Rule saved' : 'Rule created');
      },
    });
  };
  wrap.append(list);
  load();
  return wrap;
}

// ---------- audit log ----------
const AUDIT_FILTERS = [['', 'Everything'], ['member', 'Members'], ['member.ban', 'Bans'], ['member.timeout', 'Timeouts'], ['member.warn', 'Warnings'], ['automod', 'AutoMod'], ['message', 'Messages'], ['channel', 'Channels'], ['role', 'Roles'], ['server', 'Server'], ['voice', 'Voice']];
export function auditPane(s0) {
  const s = live(s0);
  const list = h('div.au-list');
  const filt = select(AUDIT_FILTERS, '');
  const who = select([['', 'Anyone'], ...s.members.map(u => [u, displayName(u, s.id)])], '');
  let last = null, busy = false, done = false;
  const more = h('button.btn.small.au-more', { onclick: () => load() }, 'Load more');
  const load = async (reset) => {
    if (busy) return;
    busy = true;
    if (reset) { clear(list); last = null; done = false; }
    const q = new URLSearchParams();
    if (filt.value) q.set('action', filt.value);
    if (who.value) q.set('user', who.value);
    if (last) q.set('before', last);
    try {
      const d = await api('GET', `/servers/${s.id}/audit?${q}`);
      Object.assign(S.users, d.users || {});
      let day = list.lastElementChild && list.lastElementChild.dataset.day;
      for (const e of d.entries) {
        const dd = new Date(e.at).toDateString();
        if (dd !== day) { list.append(h('div.au-day', { dataset: { day: dd } }, new Date(e.at).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }))); day = dd; }
        const r = h('div.au-row', { dataset: { day: dd } }, actIcon(e.action), avatar(e.actor, 24, { deco: false }), h('div.grow', null, auditText(e, s)), h('time.dim', { title: fullDate(e.at) }, new Date(e.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })));
        list.append(r);
      }
      if (!d.entries.length && !last) list.append(h('p.dim', null, 'Nothing here yet.'));
      last = d.entries.length ? d.entries[d.entries.length - 1].id : last;
      done = !d.more;
      more.style.display = done ? 'none' : '';
    } catch (x) { toast(x.message, true); }
    busy = false;
  };
  filt.onchange = () => load(true);
  who.onchange = () => load(true);
  load(true);
  return h('div', null, h('div.pane-head', null, h('h2', null, 'Audit log'), h('div.pe-row', null, who, filt)), list, more);
}

// ---------- bans ----------
export function bansPane(s0) {
  const s = live(s0);
  const list = h('div.ban-list');
  const q = h('input.input', { placeholder: 'Search bans', oninput: () => draw() });
  let data = { bans: [], users: {} };
  const draw = () => {
    clear(list);
    const t = q.value.trim().toLowerCase();
    const rows = data.bans.filter(b => { const u = data.users[b.uid] || {}; return !t || (u.name || '').includes(t) || (u.display || '').toLowerCase().includes(t) || (b.reason || '').toLowerCase().includes(t); });
    if (!rows.length) list.append(h('p.dim', null, data.bans.length ? 'No matches.' : 'Nobody is banned.'));
    for (const b of rows) {
      const u = data.users[b.uid] || { display: 'Unknown', name: '?' };
      list.append(h('div.mem-row', null, avatar(b.uid, 32, { deco: false }), h('div.grow', null, h('b', null, u.display), h('span.dim', null, ' @' + u.name), h('div.dim.small', null, (b.reason || 'No reason') + ` · ${displayName(b.by)} · ${relTime(b.at)}`)),
        h('button.btn.small', { onclick: async (e) => { await api('DELETE', `/servers/${s.id}/bans/${b.uid}`); data.bans = data.bans.filter(x => x !== b); draw(); toast('Unbanned'); } }, 'Unban')));
    }
  };
  const load = () => api('GET', `/servers/${s.id}/bans`).then(d => { data = d; Object.assign(S.users, d.users); draw(); }).catch(x => toast(x.message, true));
  const bulk = () => {
    const users = h('textarea.input', { rows: 4, placeholder: 'usernames or ids, one per line', required: true });
    const reason = h('input.input', { maxLength: 300, placeholder: 'Optional' });
    const purge = select(PURGES, 0);
    formModal({ title: 'Ban several people', lead: 'Works for people who haven\'t joined yet too.', fields: [field('People', users), field('Delete their messages from', purge), field('Reason', reason)], cta: 'Ban all', danger: true,
      submit: async (f, close) => { const r = await api('POST', `/servers/${s.id}/bulkban`, { users: users.value, reason: reason.value, purge: +purge.value }); close(); toast(`Banned ${r.banned.length}` + (r.failed.length ? `, ${r.failed.length} skipped` : '')); load(); } });
  };
  load();
  return h('div', null, h('div.pane-head', null, h('h2', null, 'Bans'), h('button.btn.small', { onclick: bulk }, 'Ban several')), q, list);
}

// ---------- reports ----------
export function reportsPane(s0) {
  const s = live(s0);
  const list = h('div.rep-list');
  let state = 'open';
  const tabs = h('div.seg', { style: { '--n': 2, '--i': 0 } },
    h('button.on', { onclick: (e) => setState('open', 0, e) }, 'Open'), h('button', { onclick: (e) => setState('closed', 1, e) }, 'Closed'));
  const setState = (st, i, e) => { state = st; tabs.style.setProperty('--i', i); tabs.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === e.currentTarget)); load(); };
  const load = () => api('GET', `/servers/${s.id}/reports${state === 'closed' ? '?state=closed' : ''}`).then(d => {
    Object.assign(S.users, d.users);
    clear(list);
    if (!d.reports.length) list.append(h('div.empty-note', null, h('b', null, state === 'open' ? 'All clear' : 'Nothing closed yet'), h('span', null, state === 'open' ? 'Reports from members show up here.' : '')));
    for (const r of d.reports) {
      const subj = r.kind === 'msg' ? r.snap.author : r.target;
      const card = h('div.rep-card', null,
        h('div.rep-top', null, avatar(subj, 32, { deco: false }), h('div.grow', null, h('b', null, displayName(subj, s.id)), h('div.dim.small', null, `${reasonLabel(r.reason)} · reported by ${displayName(r.by)} · ${relTime(r.at)}`)),
          r.state !== 'open' ? h('span.rep-state.' + r.state, null, r.state === 'resolved' ? 'Resolved' : 'Dismissed') : null),
        r.snap ? h('button.rep-snap', { onclick: () => import('./panels.js').then(p => p.jumpTo({ id: r.target, ch: r.ch })) }, h('small.dim', null, r.ch && S.channels.get(r.ch) ? '#' + S.channels.get(r.ch).name : 'Message'), h('div', null, r.snap.body || r.snap.att.join(', '))) : null,
        r.note ? h('div.rep-note', null, '“', r.note, '”') : null);
      if (r.state === 'open') {
        const items = memberModItems(s.id, subj);
        const acts = h('div.rep-acts', null,
          h('button.btn.small.primary', { onclick: async () => { await api('PATCH', '/reports/' + r.id, { state: 'resolved' }); card.classList.add('gone'); setTimeout(load, 250); } }, 'Resolve'),
          h('button.btn.small', { onclick: async () => { await api('PATCH', '/reports/' + r.id, { state: 'dismissed' }); card.classList.add('gone'); setTimeout(load, 250); } }, 'Dismiss'),
          r.kind === 'msg' && permsOf(s.id).has('manageMessages') ? h('button.btn.small', { onclick: async () => { try { await api('DELETE', '/messages/' + r.target); toast('Message deleted'); } catch (x) { toast(x.message, true); } } }, 'Delete message') : null,
          items.length ? (() => { const b = h('button.btn.small', { onclick: () => menu(b, items, { place: 'bottom-end' }) }, 'Act on member', icon('down', 'sm')); return b; })() : null);
        card.append(acts);
      } else if (r.handler) card.append(h('div.dim.small', null, `${displayName(r.handler)} · ${relTime(r.done)}`));
      list.append(card);
    }
  }).catch(x => toast(x.message, true));
  load();
  return h('div', null, h('div.pane-head', null, h('h2', null, 'Reports'), tabs), list);
}

// ---------- two-factor (user settings) ----------
export function mfaSection() {
  const box = h('div.mfa-box');
  const draw = () => {
    clear(box);
    if (S.me.guest) { box.append(row('Two-factor authentication', h('span.dim', null, 'Save your account first'))); return; }
    if (S.me.mfa) {
      box.append(row('Two-factor authentication', h('span.mfa-on', null, icon('check', 'sm'), 'On')),
        h('div.pe-row', null,
          h('button.btn.small', { onclick: () => codePrompt('New backup codes', 'Enter a code from your authenticator app.', async (code) => { const r = await api('POST', '/mfa/backup', { code }); showBackup(r.backup); }) }, 'New backup codes'),
          h('button.btn.small.danger', { onclick: () => codePrompt('Turn off two-factor', 'Enter a code from your app or a backup code.', async (code) => { await api('POST', '/mfa/disable', { code }); S.me.mfa = false; draw(); toast('Two-factor is off'); }) }, 'Turn off')));
    } else box.append(row('Two-factor authentication', h('button.btn.small.primary', { onclick: setup }, 'Set up'), 'A code from your phone each time you sign in.'));
  };
  const setup = async () => {
    let d;
    try { d = await api('POST', '/mfa/setup'); } catch (x) { toast(x.message, true); return; }
    const qr = h('div.mfa-qr');
    qrInto(qr, d.uri);
    const code = h('input.input.code-in', { inputMode: 'numeric', maxLength: 6, placeholder: '123456', autocomplete: 'one-time-code' });
    formModal({
      title: 'Set up two-factor',
      fields: [h('div.mfa-setup', null, qr, h('div', null, h('p', null, 'Scan this with an authenticator app (Google Authenticator, 1Password, Authy).'),
        h('p.dim.small', null, 'Can\'t scan? Enter this key:'), h('code.mfa-key', { onclick: () => { copyText(d.secret); toast('Copied'); } }, d.secret.match(/.{1,4}/g).join(' ')))),
        field('Code from the app', code)],
      cta: 'Turn on',
      submit: async (f, close) => { const r = await api('POST', '/mfa/enable', { code: code.value }); S.me.mfa = true; close(); draw(); showBackup(r.backup); },
    });
    setTimeout(() => code.focus(), 200);
  };
  draw();
  return box;
}
function codePrompt(title, lead, run) {
  const code = h('input.input.code-in', { maxLength: 10, placeholder: '123456', autocomplete: 'one-time-code' });
  formModal({ title, lead, fields: field('Code', code), cta: 'Confirm', submit: async (f, close) => { await run(code.value); close(); } });
}
function showBackup(codes) {
  modal((close) => h('div', null, h('div.modal-body', null, h('h2', null, 'Backup codes'),
    h('p.dim', null, 'Each one works once if you lose your phone. Keep them somewhere safe.'),
    h('div.backup-grid', null, codes.map(c => h('code', null, c)))),
    h('div.modal-foot', null, h('button.btn', { onclick: () => { copyText(codes.join('\n')); toast('Copied'); } }, 'Copy'), h('button.btn.primary', { onclick: close }, 'Done'))));
}
// QR codes come from a small library loaded on demand.
async function qrInto(el, text) {
  try {
    const mod = await import('https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/+esm');
    const qrcode = mod.default || mod;
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    el.innerHTML = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  } catch { el.append(h('span.dim.small', null, 'Use the key instead')); }
}

// ---------- notices for the person being moderated ----------
on('raw:mod.notice', (m) => {
  if (m.kind === 'timeout' && m.until) setTimeout(() => emit('server', m.sid), Math.min(m.until - Date.now() + 400, 2 ** 31 - 1));
  const s = S.servers.get(m.sid);
  const where = s ? s.name : 'a server';
  modal((close) => h('div', null, h('div.modal-body.notice', null,
    h('div.notice-ic' + (m.kind === 'warn' ? '.warn' : ''), null, icon(m.kind === 'warn' ? 'alert' : 'clock')),
    h('h2', null, m.kind === 'warn' ? `You got a warning in ${where}` : `You're timed out in ${where}`),
    m.kind === 'timeout' ? h('p.dim', null, `You can talk again in ${left(m.until)}.`) : null,
    m.reason ? h('blockquote.notice-why', null, m.reason) : null),
    h('div.modal-foot', null, h('button.btn.primary', { onclick: close }, 'Got it'))));
});
on('raw:reports', (m) => { const s = S.servers.get(m.sid); if (s) { s.openReports = m.open; emit('server', m.sid); emit('nav'); } });
