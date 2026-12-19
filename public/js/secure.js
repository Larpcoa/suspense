// Encryption UI: the lock in chat headers, safety numbers, device setup and
// linking, recovery keys, disappearing messages and view-once media.
import { h, clear, icon, toast } from './util.js';
import { api } from './api.js';
import { S, displayName, emit, dmOther, can } from './state.js';
import { modal, confirmModal, popover, avatar } from './ui.js';
import * as X from './e2e.js';

export const TTLS = [[0, 'Off'], [30, '30 seconds'], [300, '5 minutes'], [3600, '1 hour'], [28800, '8 hours'], [86400, '1 day'], [604800, '1 week'], [2419200, '4 weeks']];
export const ttlLabel = (s) => (TTLS.find(t => t[0] === s) || [0, `${s}s`])[1];
const ttlShort = (s) => s >= 604800 ? Math.round(s / 604800) + 'w' : s >= 86400 ? Math.round(s / 86400) + 'd' : s >= 3600 ? Math.round(s / 3600) + 'h' : s >= 60 ? Math.round(s / 60) + 'm' : s + 's';

// ---------- header ----------
export function headButtons(c) {
  const out = [];
  const ttl = (c.kind === 'dm' ? (S.dms.get(c.id) || {}).ttl : c.ttl) || 0;
  if (ttl) out.push(h('button.ttl-chip', { title: `Messages disappear after ${ttlLabel(ttl)}`, onclick: (e) => privacyPanel(e.currentTarget, c) }, icon('hourglass', 'sm'), ttlShort(ttl)));
  const enc = X.isEncrypted(c.id);
  const anyChanged = c.kind === 'dm' && (S.dms.get(c.id).users || []).some(u => u !== S.me.id && X.keyChangedAt(u));
  const verified = c.kind === 'dm' && !(S.dms.get(c.id).group) && X.isVerified(dmOther(S.dms.get(c.id)));
  const b = h('button.icon-btn.lock-btn' + (enc ? '.on' : '') + (anyChanged ? '.warn' : '') + (verified ? '.ok' : ''), {
    title: enc ? 'End-to-end encrypted' : 'Not end-to-end encrypted',
    onclick: () => privacyPanel(b, c),
  }, icon(enc ? 'lock' : 'lockOpen'));
  if (c.kind === 'dm' || c.e2e || c.ttl || (c.sid && canManage(c))) out.push(b);
  return out;
}
const canManage = (c) => { try { return !!(c.sid && can(c.sid, 'manageChannels', c.id)); } catch { return false; } };
function toggle(on, set) {
  const sw = h('button.switch' + (on ? '.on' : ''), { role: 'switch', 'aria-checked': String(on), onclick: async () => {
    const next = !sw.classList.contains('on');
    sw.classList.toggle('on', next);
    const ok = await set(next);
    if (ok === false) { sw.classList.toggle('on', !next); return; }
    sw.setAttribute('aria-checked', String(next));
  } });
  return sw;
}

function privacyPanel(anchor, c) {
  const box = h('div.priv-pop');
  const draw = () => {
    clear(box);
    const enc = X.isEncrypted(c.id);
    const d = c.kind === 'dm' ? S.dms.get(c.id) : null;
    box.append(h('div.priv-head', null, h('span.priv-ic' + (enc ? '.on' : ''), null, icon(enc ? 'lock' : 'lockOpen')),
      h('div', null, h('b', null, enc ? 'End-to-end encrypted' : 'Not encrypted'),
        h('small', null, enc ? 'Only the people in this chat can read it. Not even Suspense.' : d ? notEncReason(d) : 'Messages here are stored readable on the server.'))));
    if (X.E.status !== 'ready' && X.E.status !== 'off') box.append(h('button.btn.small.primary', { onclick: () => setupModal() }, 'Set up this device'));
    if (d && enc) {
      const others = d.users.filter(u => u !== S.me.id);
      for (const u of others) {
        const ch = X.keyChangedAt(u), ok = X.isVerified(u);
        box.append(h('button.priv-person', { onclick: () => safetyModal(u) }, avatar(u, 24), h('span.grow', null, displayName(u)),
          ch ? h('span.priv-tag.warn', null, 'Key changed') : ok ? h('span.priv-tag.ok', null, icon('check', 'sm'), 'Verified') : h('span.priv-tag', null, 'Verify')));
      }
    }
    if (c.sid && canManage(c) && (c.kind === 'text' || c.kind === 'news')) {
      box.append(h('div.row-set.tight', null, h('span', null, 'Encrypt this channel', h('small.dim', null, 'Bots and search can\'t read it. Up to 250 members.')),
        toggle(!!c.e2e, async (v) => { try { await api('PUT', `/channels/${c.id}/privacy`, { e2e: v }); } catch (x) { toast(x.message, true); return false; } })));
    }
    if (d || (c.sid && canManage(c))) {
      const cur = (d ? d.ttl : c.ttl) || 0;
      const sel = h('select.input.sel', { onchange: async () => { try { await api('PUT', `/channels/${c.id}/privacy`, { ttl: +sel.value }); } catch (x) { toast(x.message, true); sel.value = cur; } } });
      for (const [v, l] of TTLS) sel.append(h('option', { value: v, selected: v === cur }, l));
      box.append(h('div.row-set.tight', null, h('span', null, 'Disappearing messages'), sel));
    }
  };
  draw();
  const off = X.onChange(() => draw());
  popover(anchor, box, { place: 'bottom-end', onClose: off });
}
function notEncReason(d) {
  const missing = (d.users || []).filter(u => !X.E.peers.get(u));
  if (X.E.status !== 'ready') return 'This device isn\'t set up for encryption yet.';
  if (missing.length) return `${missing.filter(u => u !== S.me.id).map(u => displayName(u)).join(', ') || 'Someone'} hasn't set up encryption yet.`;
  return 'Checking keys…';
}

// ---------- safety numbers ----------
export async function safetyModal(uid) {
  const num = await X.safetyNumber(uid);
  if (!num) { toast(`${displayName(uid)} hasn't set up encryption`, true); return; }
  modal((close) => {
    const verified = X.isVerified(uid);
    const btn = h('button.btn' + (verified ? '' : '.primary'), { onclick: () => { X.setVerified(uid, !verified); close(); toast(verified ? 'Marked as not verified' : 'Verified'); emit('nav'); } }, verified ? 'Clear verification' : 'Mark as verified');
    return h('div.modal-col', null,
      h('div.modal-body', null,
        h('h2', null, `Safety number with ${displayName(uid)}`),
        h('p.lead', null, 'Compare these numbers with what they see on their screen, in person or on a call. If they match, nobody is in the middle.'),
        X.keyChangedAt(uid) ? h('div.priv-warn', null, icon('alert', 'sm'), `${displayName(uid)}'s keys changed ${new Date(X.keyChangedAt(uid)).toLocaleString()}. They may have reset or used a new device without linking it.`) : null,
        h('div.safety', null, num.map(g => h('span', null, g))),
        h('button.btn.link.small', { onclick: () => { navigator.clipboard.writeText(num.join(' ')); toast('Copied'); } }, icon('copy', 'sm'), 'Copy')),
      h('div.modal-foot', null, h('button.btn.link', { onclick: close }, 'Close'), btn));
  });
}

// ---------- this device ----------
let bannerEl = null;
export function setupBanner(host) {
  const draw = () => {
    const need = X.E.status === 'locked' || X.E.status === 'stale';
    if (!need) { if (bannerEl) { bannerEl.classList.add('out'); const b = bannerEl; setTimeout(() => b.remove(), 200); bannerEl = null; } return; }
    if (bannerEl) return;
    bannerEl = h('div.e2e-banner', null, icon('lock', 'sm'),
      h('span.grow', null, X.E.status === 'stale' ? 'Your encryption keys changed on another device. Link this one to keep reading encrypted chats.' : 'Encrypted chats are locked on this device.'),
      h('button.btn.small.primary', { onclick: () => setupModal() }, 'Unlock'));
    host.prepend(bannerEl);
  };
  draw();
  X.onChange((w) => { if (w === 'status') draw(); });
}

export function setupModal() {
  let abort = null;
  modal((close) => {
    const body = h('div.modal-body');
    const foot = h('div.modal-foot');
    const home = () => {
      if (abort) { abort.abort(); abort = null; }
      clear(body); clear(foot);
      body.append(h('h2', null, 'Unlock encrypted chats'),
        h('p.lead', null, 'Your keys live on your devices, not on our servers. Bring them to this one.'),
        h('div.choice-list', null,
          h('button.choice', { onclick: link }, icon('devices'), h('div', null, h('b', null, 'Link from another device'), h('small', null, 'Approve it on a phone or computer where you\'re signed in'))),
          h('button.choice', { onclick: recover }, icon('key'), h('div', null, h('b', null, 'Use your recovery key'), h('small', null, 'The 25-letter key you saved'))),
          h('button.choice.danger', { onclick: fresh }, icon('refresh'), h('div', null, h('b', null, 'Start fresh'), h('small', null, 'New keys. Old encrypted messages stay locked forever.')))));
      foot.append(h('button.btn.link', { onclick: close }, 'Later'));
    };
    const link = async () => {
      clear(body); clear(foot);
      const codeEl = h('div.link-code', null, h('div.spin'));
      body.append(h('h2', null, 'Link this device'), h('p.lead', null, 'Open Suspense on a device that\'s already set up. It will ask to approve this one. Check that it shows this code:'), codeEl);
      foot.append(h('button.btn.link', { onclick: home }, 'Back'));
      abort = new AbortController();
      try {
        await X.requestLink((code) => { clear(codeEl); codeEl.textContent = code; }, abort.signal);
        toast('This device is linked');
        close();
      } catch (x) { if (x.message !== 'Cancelled') { toast(x.message, true); home(); } }
    };
    const recover = () => {
      clear(body); clear(foot);
      const inp = h('input.input.mono', { placeholder: 'XXXXX-XXXXX-XXXXX-XXXXX-XXXXX', autocomplete: 'off', spellcheck: false });
      const err = h('div.err', { style: { display: 'none' } });
      const go = h('button.btn.primary', { onclick: async () => {
        go.disabled = true; err.style.display = 'none';
        try { await X.restoreBackup(inp.value); toast('Unlocked'); close(); }
        catch (x) { err.textContent = x.message; err.style.display = 'block'; go.disabled = false; }
      } }, 'Unlock');
      body.append(h('h2', null, 'Recovery key'), h('label.field', null, h('span', null, 'Key'), inp), err);
      foot.append(h('button.btn.link', { onclick: home }, 'Back'), go);
      inp.focus();
    };
    const fresh = () => confirmModal('Start fresh?', 'Everyone you talk to will see that your keys changed. Encrypted messages sent before now can\'t be read on any device that doesn\'t already have your old keys.', 'Make new keys', async () => {
      await X.resetKeys();
      toast('New keys made');
      close();
    });
    home();
    return h('div.modal-col', null, body, foot);
  }, { onClose: () => { if (abort) abort.abort(); } });
}

// Another device of mine asked to be linked.
export function linkRequest(ev) {
  if (X.E.status !== 'ready') return;
  X.codeFor(ev.pub).then(code => {
    modal((close) => h('div.modal-col', null,
      h('div.modal-body', null,
        h('h2', null, 'Link a new device?'),
        h('p.lead', null, `${ev.name} wants your encryption keys. Only approve if you just asked for this and the code matches.`),
        h('div.link-code', null, code)),
      h('div.modal-foot', null,
        h('button.btn.link', { onclick: async () => { await X.denyLink(ev.id).catch(() => {}); close(); } }, 'Deny'),
        h('button.btn.primary', { onclick: async (e) => { e.currentTarget.disabled = true; try { await X.approveLink(ev.id, ev.pub); toast('Linked'); } catch (x) { toast(x.message, true); } close(); } }, 'Approve'))));
  });
}

// ---------- settings ----------
export function settingsSection() {
  const wrap = h('div');
  const draw = async () => {
    clear(wrap);
    wrap.append(h('h3', null, 'Encryption'));
    const st = X.E.status;
    if (st === 'unsupported') { wrap.append(h('p.dim', null, 'This browser can\'t do encryption.')); return; }
    const mine = X.E.keys ? await X.peers([S.me.id]).then(([p]) => p) : null;
    wrap.append(h('div.row-set', null,
      h('span', null, 'This device', h('small.dim', null, st === 'ready' ? 'Has your keys. DMs are end-to-end encrypted by default.' : 'Doesn\'t have your keys yet.')),
      st === 'ready' ? h('span.priv-tag.ok', null, icon('lock', 'sm'), 'Ready') : h('button.btn.small.primary', { onclick: () => setupModal() }, 'Unlock')));
    if (mine) wrap.append(h('div.row-set', null, h('span', null, 'Key fingerprint'), h('code.fp', null, mine.fp.replace(/[^A-Za-z0-9]/g, '').slice(0, 24).match(/.{4}/g).join(' '))));
    if (st === 'ready') {
      const has = await X.hasBackup().catch(() => false);
      wrap.append(h('div.row-set', null,
        h('span', null, 'Recovery key', h('small.dim', null, has ? 'Saved. You can unlock new devices with it.' : 'Lets you unlock a new device when your old ones are gone.')),
        h('button.btn.small', { onclick: () => recoveryModal(draw) }, has ? 'Make a new one' : 'Create')));
      wrap.append(h('div.row-set', null,
        h('span', null, 'Reset keys', h('small.dim', null, 'Only if a device was lost or stolen.')),
        h('button.btn.small.danger', { onclick: () => confirmModal('Reset your keys?', 'Old encrypted messages become unreadable everywhere except devices that already loaded them. People you talk to will see your keys changed.', 'Reset', async () => { await X.resetKeys(); draw(); toast('Keys reset'); }) }, 'Reset')));
    }
  };
  draw();
  return wrap;
}
function recoveryModal(after) {
  const code = X.newRecoveryKey();
  modal((close) => {
    const ok = h('input', { type: 'checkbox' });
    const save = h('button.btn.primary', { disabled: true, onclick: async () => {
      save.disabled = true;
      try { await X.saveBackup(code); toast('Recovery key saved'); close(); after && after(); }
      catch (x) { toast(x.message, true); save.disabled = false; }
    } }, 'Done');
    ok.onchange = () => { save.disabled = !ok.checked; };
    return h('div.modal-col', null,
      h('div.modal-body', null,
        h('h2', null, 'Your recovery key'),
        h('p.lead', null, 'Write it down or put it in a password manager. We can\'t show it again or reset it for you.'),
        h('div.recovery', null, code),
        h('button.btn.link.small', { onclick: () => { navigator.clipboard.writeText(code); toast('Copied'); } }, icon('copy', 'sm'), 'Copy'),
        h('label.check', null, ok, h('span', null, 'I saved it somewhere safe'))),
      h('div.modal-foot', null, h('button.btn.link', { onclick: close }, 'Cancel'), save));
  });
}

// ---------- messages ----------
export function sysText(m, who) {
  if (m.kind === 'ttl') {
    const s = +m.body || 0;
    return s ? [who(m.author), ` set messages to disappear after ${ttlLabel(s)}`] : [who(m.author), ' turned off disappearing messages'];
  }
  if (m.kind === 'e2e') return m.body === '1' ? [who(m.author), ' turned on end-to-end encryption. New messages are only readable by members.'] : [who(m.author), ' turned off encryption for new messages'];
  return null;
}
export function metaBits(m) {
  const out = [];
  if (m.e2eUnverified) out.push(h('span.flag-ic.warn', { title: 'Couldn\'t confirm who sent this. Their keys may have changed.' }, icon('alert', 'sm')));
  if (m.expires) out.push(h('span.flag-ic', { title: `Disappears ${new Date(m.expires).toLocaleString()}` }, icon('hourglass', 'sm')));
  return out;
}
export function errBody(m) {
  return h('div.body.e2e-err', null, icon('lock', 'sm'), h('span', null, m.e2eErr));
}

export function onceEl(a, m, lightbox) {
  const mine = m.author === S.me.id;
  const opened = (a.viewed || []).includes(S.me.id);
  const kind = (a.mime || '').startsWith('video/') ? 'Video' : 'Photo';
  if (mine) {
    const n = (a.viewed || []).length;
    return h('div.once.mine', null, icon('eye', 'sm'), h('span', null, `${kind} · view once`), h('small', null, n ? `Opened${n > 1 ? ' by ' + n : ''}` : 'Not opened yet'));
  }
  if (opened) return h('div.once.done', null, icon('eyeOff', 'sm'), h('span', null, 'Opened'));
  const b = h('button.once', { onclick: async () => {
    b.disabled = true;
    try {
      const url = await X.openOnce(m.id, a);
      lightbox(url, kind === 'Video' ? 'video' : 'image', '', { once: true, onClose: () => URL.revokeObjectURL(url) });
      b.replaceWith(h('div.once.done', null, icon('eyeOff', 'sm'), h('span', null, 'Opened')));
    } catch (x) { toast(x.message, true); b.disabled = false; }
  } }, icon('eye', 'sm'), h('span', null, `${kind} · view once`), h('small', null, 'Tap to open'));
  return b;
}

// Drop messages whose timer ran out even if the server's notice is late.
export function startExpiry(apply) {
  setInterval(() => {
    const now = Date.now();
    for (const [ch, c] of S.msgs) for (const m of c.list || []) if (m.expires && m.expires <= now && m.id) apply({ t: 'msg.gone', id: m.id, ch });
  }, 3000);
}

// ---------- socket events ----------
export function onSocket(m) {
  if (m.t === 'e2e.key') { X.forgetPeer(m.uid); if (m.uid === S.me.id && X.E.status === 'ready') X.init(S.me).then(() => emit('nav')); else X.peers([m.uid], true).then(() => emit('nav')).catch(() => {}); }
  else if (m.t === 'e2e.link') linkRequest(m);
}

// ---------- email ----------
export function emailSection() {
  const wrap = h('div.email-sec');
  const draw = async () => {
    clear(wrap);
    let st = { email: null, ok: false, available: false };
    try { st = await api('GET', '/me/email'); } catch {}
    const inp = h('input.input', { type: 'email', autocomplete: 'email', placeholder: 'you@example.com', value: st.email || '' });
    const code = h('input.input.code-in', { inputMode: 'numeric', autocomplete: 'one-time-code', maxLength: 6, placeholder: '123456' });
    const codeRow = h('div.email-code', { style: { display: 'none' } }, code,
      h('button.btn.primary.small', { onclick: async () => { try { await api('POST', '/me/email/verify', { code: code.value }); toast('Email confirmed'); draw(); } catch (x) { toast(x.message, true); } } }, 'Confirm'));
    const send = h('button.btn.small', { onclick: async () => {
      if (!st.available) { toast('Email confirmation is coming soon'); return; }
      send.disabled = true;
      try { await api('POST', '/me/email', { email: inp.value }); toast('Code sent'); codeRow.style.display = 'flex'; code.focus(); }
      catch (x) { toast(x.message, true); }
      send.disabled = false;
    } }, st.ok ? 'Change' : 'Send code');
    wrap.append(h('label.field', null, h('span', null, 'Email', st.ok ? h('span.priv-tag.ok', { style: { marginLeft: '8px' } }, icon('check', 'sm'), 'Confirmed') : null),
      h('div.email-row', null, inp, send)), codeRow);
  };
  draw();
  return wrap;
}
