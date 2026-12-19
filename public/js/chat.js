// The message list + composer for a text channel, thread or DM.
import { h, icon, clear, idTime, timeOf, dayOf, stampOf, sameDay, bytes, toast, copyText, debounce, relTime, untilText, fullDate } from './util.js';
import { api, upload, fileUrl, emojiUrl } from './api.js';
import { S, on, emit, user, displayName, serverOf, allEmojis, pref, mentionsMe, dmTitle, isRequest, F_SILENT, F_NOPING, F_VOICE, F_NOEMBED, can, nameStyle, rolesOf } from './state.js';
import { render, isJumbo, plain, encode, decode, stamp } from './markdown.js';
import { openPicker, emojiGlyph, recentEmoji, emojiList, loadEmoji } from './pickers.js';
import { avatar, profileCard, lightbox, menu, confirmModal, pickFile, popover, closePop } from './ui.js';
import { pollModal, scheduleModal, scheduledList, remindMenu, forwardModal, attachmentModal, voiceRecorder, sendVoice, COMMANDS, runCommand } from './compose.js';
import { pinsPanel, placeLabel, jumpTo, msgPreview } from './panels.js';
import { blockUser, groupIcon } from './social.js';
import { navigate } from './app.js';
import * as MOD from './mod.js';
import * as AP from './apps.js';
import * as SEC from './secure.js';
import * as EX from './extras.js';

const GROUP_MS = 7 * 60 * 1000;
const drafts = new Map();
let socketRef = null;
export function setChatSocket(s) { socketRef = s; }
const devMode = () => localStorage.getItem('suspense.dev') === '1';

const slowText = (n) => n >= 3600 ? Math.round(n / 3600) + 'h' : n >= 60 ? `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}` : n + 's';

export function chatView(chId, opts = {}) {
  const ch = S.channels.get(chId);
  const server = serverOf(chId);
  const isDm = ch.kind === 'dm';
  const dm = isDm ? S.dms.get(chId) : null;
  const other = dm && !dm.group ? dm.users.find(u => u !== S.me.id) || S.me.id : null;
  const sid = server ? server.id : null;
  const P = (perm) => !server || can(sid, perm, chId);
  const canManage = isDm || (server && can(sid, 'manageMessages', chId));
  const threadable = server && ['text', 'news'].includes(ch.kind);
  const canSend = () => !server || (ch.kind === 'thread' ? can(sid, 'sendThreads', chId) : can(sid, 'send', chId));
  const label = isDm ? (dm.group ? dmTitle(dm) : '@' + displayName(other)) : ch.kind === 'thread' ? ch.name : '#' + ch.name;

  const inner = h('div.msgs-inner');
  const scroller = h('div.msgs.scroll', null, inner);
  const jump = h('button.jump-new', { onclick: () => { if (cache() && cache().detached) toPresent(); else scrollBottom(true); } }, h('span.jl', null, 'New messages below'), h('span', null, 'Jump ↓'));
  const unreadBar = h('div.unread-bar', null,
    h('button.grow', { onclick: () => { const n = inner.querySelector('.new-line'); if (n) n.scrollIntoView({ block: 'center', behavior: 'smooth' }); } }, h('span.ub-text')),
    h('button', { onclick: () => { S.holdRead.delete(chId); unreadFrom = null; unreadBar.classList.remove('show'); inner.querySelector('.new-line')?.remove(); markRead(true); } }, 'Mark as read', icon('check', 'sm')));
  const comp = composer();
  const root = h('div.chat', null, unreadBar, jump, scroller, comp.el);
  const subs = [];
  let unreadFrom = null;
  let loadingOlder = false, loadingNewer = false;
  const nodes = new Map();

  const cache = () => S.msgs.get(chId);
  const atBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
  const scrollBottom = (smooth) => {
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    jump.classList.remove('show');
  };

  // ---------- rendering ----------
  function intro() {
    if (isDm && dm.group) {
      return h('div.chat-start', null, groupIcon(dm, 72), h('h2', { style: { marginTop: '12px' } }, dmTitle(dm)), h('p', null, 'This is the start of the group.'));
    }
    if (isDm) {
      return h('div.chat-start', null, avatar(other, 72), h('h2', { style: { marginTop: '12px' } }, displayName(other)),
        h('p', null, '@' + user(other).name));
    }
    if (ch.kind === 'thread') {
      const box = h('div.chat-start', null, h('div.big', null, icon('thread')), h('h2', null, ch.name), h('p', null, 'Started by ', h('b', null, displayName(ch.owner))));
      const holder = h('div.thread-origin');
      box.append(holder);
      if (ch.pmid) api('GET', `/channels/${ch.parent}/messages?around=${ch.pmid}&limit=2`).then(r => {
        for (const [k, v] of Object.entries(r.users)) if (!S.users[k]) S.users[k] = v;
        const pm = r.messages.find(m => m.id === ch.pmid);
        if (pm) holder.append(msgPreview(pm));
      }).catch(() => {});
      return box;
    }
    return h('div.chat-start', null, h('div.big', null, icon(ch.kind === 'news' ? 'megaphone' : 'hash')), h('h2', null, `Welcome to #${ch.name}`),
      ch.topic ? h('p', null, ch.topic) : null);
  }

  function grouped(prev, m) {
    if (!prev || prev.kind !== 'msg' || m.kind !== 'msg' || m.reply || m.fwd || prev.fwd || m.iact || m.ephemeral || prev.ephemeral) return false;
    if (prev.author !== m.author || (m.as || {}).name !== (prev.as || {}).name) return false;
    const a = prev.nonce ? Date.now() : idTime(prev.id), b = m.nonce ? Date.now() : idTime(m.id);
    return b - a < GROUP_MS && sameDay(a, b);
  }

  function rebuild(keepBottomOffset) {
    const c = cache();
    const offset = scroller.scrollHeight - scroller.scrollTop;
    clear(inner);
    nodes.clear();
    if (!c || !c.loaded) { inner.append(h('div.loading-older', null, h('div.spin'))); return; }
    if (c.more) inner.append(h('div.loading-older', null, h('div.spin')));
    else inner.append(intro());
    let prev = null;
    for (const m of c.list) { appendNode(m, prev); prev = m; }
    if (c.detached) inner.append(h('div.loading-older', null, h('div.spin')));
    if (keepBottomOffset) scroller.scrollTop = scroller.scrollHeight - offset;
    placeSeen();
    syncUnreadBar();
  }

  function appendNode(m, prev) {
    const t = m.nonce ? Date.now() : idTime(m.id);
    if (!prev || !sameDay(prev.nonce ? Date.now() : idTime(prev.id), t)) inner.append(h('div.day', null, dayOf(t)));
    if (unreadFrom && m.id === unreadFrom) inner.append(h('div.new-line', null, 'NEW'));
    const el = msgEl(m, grouped(prev, m));
    nodes.set(m.id || m.nonce, el);
    const tail = inner.lastElementChild;
    if (tail && tail.classList.contains('loading-older') && tail !== inner.firstElementChild) tail.before(el); else inner.append(el);
  }

  const who = (uid) => h('b.sys-who', { onclick: (e) => profileCard(e.currentTarget, uid) }, displayName(uid));
  const SYS = {
    join: { ic: 'arrow', text: (m) => [who(m.author), ' joined'] },
    call: { ic: 'phone', text: (m) => [who(m.author), ' started a call'] },
    pin: { ic: 'pin', text: (m) => [who(m.author), ' pinned ', h('a', { onclick: () => jumpTo({ id: m.body, ch: m.ch }) }, 'a message'), ' to this channel. ', h('a', { onclick: (e) => pinsPanel(e.currentTarget, m.ch) }, 'See all pinned messages'), '.'] },
    thread: { ic: 'thread', text: (m) => { const t = S.channels.get(m.body); return [who(m.author), ' started a thread: ', t ? h('a', { onclick: () => navigate(`/s/${t.sid}/${t.id}`) }, t.name) : h('i', null, 'deleted thread')]; } },
    add: { ic: 'userPlus', text: (m) => [who(m.author), ' added ', who(m.body), ' to the group'] },
    remove: { ic: 'out', text: (m) => [who(m.author), ' removed ', who(m.body), ' from the group'] },
    leave: { ic: 'out', text: (m) => [who(m.author), ' left the group'] },
    rename: { ic: 'edit', text: (m) => [who(m.author), ' renamed the group to ', h('b', null, m.body)] },
    ttl: { ic: 'hourglass', text: (m) => SEC.sysText(m, who) },
    e2e: { ic: 'lock', text: (m) => SEC.sysText(m, who) },
    theme: { ic: 'palette', text: (m) => [who(m.author), ' changed the chat theme to ', h('b', null, (EX.THEMES.find(t => t[0] === m.body) || [0, m.body])[1])] },
    'checkin.miss': { ic: 'alert', text: (m) => [who(m.author), ' didn\'t check in on time'] },
  };

  function automodEl(m) {
    let d = {};
    try { d = JSON.parse(m.body); } catch { /* old */ }
    const t = idTime(m.id);
    const where = d.ch && S.channels.get(d.ch);
    const tag = d.raid ? 'Raid protection' : d.blocked ? (d.join ? 'Blocked join' : 'Blocked') : 'Flagged';
    return h('div.msg.sys-msg.am-alert', { dataset: { id: m.id } },
      h('div.gutter', null, h('span.am-badge' + (d.blocked || d.raid ? '.bad' : ''), null, icon(d.raid ? 'alert' : 'shield', 'sm'))),
      h('div.am-card', null,
        h('div.am-card-top', null, h('b', null, 'AutoMod'), h('span.am-tag' + (d.blocked || d.raid ? '.bad' : ''), null, tag), d.rule ? h('span.dim', null, d.rule) : null, h('time', { title: fullDate(t) }, stampOf(t))),
        d.raid ? h('div', null, `${d.joins} people joined in ${d.secs}s. New joins are paused until ${new Date(d.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`)
          : h('div.am-who', null, avatar(m.author, 20, { deco: false }), h('b.sys-who', { onclick: (e) => profileCard(e.currentTarget, m.author) }, displayName(m.author, sid)),
            d.join ? h('span.dim', null, ' tried to join') : where ? h('span.dim', null, ' in #' + where.name) : null),
        d.body ? h('div.am-body', null, d.hit && !d.raid ? hl(d.body, d.hit) : d.body) : null,
        d.tout ? h('div.dim.small', null, `Timed out for ${d.tout >= 86400 ? Math.round(d.tout / 86400) + ' day' + (d.tout >= 172800 ? 's' : '') : Math.round(d.tout / 60) + ' min'}`) : null,
        !d.raid && server && m.author !== S.me.id && MOD.memberModItems(sid, m.author).length ? h('div.am-acts', null, MOD.memberModItems(sid, m.author).slice(0, 4).map(i => h('button.btn.small' + (i.danger ? '.danger' : ''), { onclick: i.run }, i.label))) : null));
  }
  const hl = (body, hit) => {
    const i = body.toLowerCase().indexOf(String(hit).toLowerCase());
    if (i < 0) return body;
    return [body.slice(0, i), h('mark.am-hit', null, body.slice(i, i + hit.length)), body.slice(i + hit.length)];
  };
  const blurMedia = (m) => {
    if (m.author === S.me.id) return false;
    if (server) {
      const lvl = server.mediaf || 0;
      if (lvl === 2) return true;
      if (lvl === 1) return !rolesOf(S.servers.get(sid) || server, m.author).some(r => r.id !== sid);
      return false;
    }
    const pref_ = localStorage.getItem('suspense.sensitive') || 'strangers';
    return pref_ === 'all' || (pref_ === 'strangers' && S.rel[m.author] !== 'friend');
  };

  function msgEl(m, compact) {
    const t = m.nonce ? Date.now() : idTime(m.id);
    if (m.kind === 'automod') return automodEl(m);
    if (m.kind === 'checkin') return EX.checkinEl(m, who);
    if (SYS[m.kind]) {
      const sd = SYS[m.kind];
      return h('div.msg.sys-msg', { dataset: { id: m.id } },
        h('div.gutter', null, icon(sd.ic, 'sm')),
        h('div.sys', null, h('span', null, sd.text(m)), h('time', null, stampOf(t))));
    }
    const mine = m.author === S.me.id;
    const u = user(m.author);
    const el = h('div.msg' + (compact ? '' : '.head') + ((m.reply || m.iact) && !compact ? '.has-reply' : '') + (m.nonce ? '.pending' : '') + (m.ephemeral ? '.eph' : '') + (mentionsMe(m) ? '.mention' : ''), { dataset: { id: m.id || '' } });
    const content = h('div.content', { style: { minWidth: 0 } });
    const silent = (m.flags & F_SILENT) ? h('span.flag-ic', { title: 'Silent message' }, icon('bellOff', 'sm')) : null;
    if (compact) {
      el.append(h('div.gutter', null, h('span.stamp', { title: fullDate(t) }, timeOf(t))));
      if (m.expires || m.e2eUnverified) content.append(h('div.meta-float', null, ...SEC.metaBits(m)));
    } else {
      const av = m.as ? AP.asAvatar(m, 40) : avatar(m.author, 40);
      if (!m.as) av.onclick = () => profileCard(av, m.author);
      el.append(h('div.gutter', null, av));
      if (m.reply) content.append(replyRef(m.reply));
      else if (m.iact) content.append(AP.iactLine(m));
      content.append(h('div.msg-meta', null,
        m.as ? h('span.author', null, m.as.name) : h('span.author', { style: nameStyle(server ? sid : null, m.author, { color: true }), onclick: (e) => profileCard(e.currentTarget, m.author) }, displayName(m.author, sid)),
        AP.appTag(m), m.as ? null : roleIcon(m.author), m.as ? null : userTag(m.author),
        h('time', { title: fullDate(t) }, stampOf(t)), silent, ...SEC.metaBits(m),
        (m.flags & 256) ? h('span.auto-tag', null, 'Auto-reply') : null,
        (m.flags & 32) ? h('span.pub-chip', { title: 'Published to followers' }, icon('megaphone', 'sm')) : null));
    }
    if (m.fwd) content.append(fwdEl(m));
    if (m.loading) content.append(AP.loadingEl(m));
    else content.append(bodyEl(m));
    if (m.att && m.att.length) {
      const atts = attsEl(m.att, m);
      if (m.att.some(a => a.type === 'gif' || (a.mime && /^(image|video)\//.test(a.mime))) && blurMedia(m)) {
        atts.classList.add('media-blur');
        atts.append(h('button.media-reveal', { onclick: (e) => { e.stopPropagation(); atts.classList.remove('media-blur'); e.currentTarget.remove(); } }, icon('eyeOff', 'sm'), 'Sensitive media? Click to show'));
      }
      content.append(atts);
    }
    if (m.loc) content.append(EX.locEl(m));
    if (m.poll) content.append(pollEl(m));
    if (m.embeds && m.embeds.length && !(m.flags & F_NOEMBED)) content.append(embedsEl(m));
    if (m.comps && m.comps.length) content.append(AP.compsEl(m, wireBody));
    if (m.ephemeral) content.append(AP.ephemeralBar(m));
    if (m.thread) content.append(threadChip(m.thread));
    if (m.reactions && m.reactions.length) content.append(reactsEl(m));
    el.append(content);
    if ((m.flags & 128) && !mine && S.rel[m.author] !== 'friend' && localStorage.getItem('suspense.dmspam') !== 'off') {
      el.classList.add('spam-hid');
      content.prepend(h('div.spam-bar', null, icon('alert', 'sm'), h('span', null, 'Possible spam from someone you don\'t know'),
        h('button.btn.small', { onclick: () => el.classList.remove('spam-hid') }, 'Show')));
    }
    if (!m.nonce && !m.ephemeral) {
      el.append(toolsEl(m, mine));
      el.addEventListener('contextmenu', (e) => {
        if (e.target.closest('a, video, audio, input, textarea')) return;
        e.preventDefault();
        fullMenu({ x: e.clientX, y: e.clientY, getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY, width: 0, height: 0 }) }, m, mine, 'bottom-start');
      });
      if (matchMedia('(pointer: coarse)').matches) {
        let timer;
        el.addEventListener('touchstart', (e) => { timer = setTimeout(() => fullMenu(el, m, mine, 'bottom-start'), 480); }, { passive: true });
        el.addEventListener('touchend', () => clearTimeout(timer));
        el.addEventListener('touchmove', () => clearTimeout(timer), { passive: true });
      }
    }
    return el;
  }

  function replyRef(r) {
    if (r.gone) return h('div.reply-ref', null, h('span', { style: { fontStyle: 'italic' } }, 'Deleted message'));
    return h('div.reply-ref', { onclick: () => flashTo(r.id) },
      avatar(r.author, 16), h('b', { style: nameStyle(server ? sid : null, r.author, { color: true }) }, displayName(r.author, sid)),
      h('span', null, r.body ? plain(r.body) : (r.flags & F_VOICE) ? 'Voice message' : r.poll ? 'Poll: ' + r.poll.q : r.att ? 'Click to see attachment' : ''));
  }

  function wireBody(el) {
    el.addEventListener('click', (e) => {
      const sp = e.target.closest('.spoiler');
      if (sp) sp.classList.add('shown');
      const me = e.target.closest('.ment[data-uid]');
      if (me) profileCard(me, me.dataset.uid, 'bottom-start');
      const cm = e.target.closest('.chan-ment[data-ch]');
      if (cm) { const c = S.channels.get(cm.dataset.ch); if (c) navigate(`/s/${c.sid}/${c.id}`); }
      const pre = e.target.closest('pre');
      if (pre && e.target.closest('.copy-code')) copyText(pre.querySelector('code').textContent);
    });
    for (const pre of el.querySelectorAll('pre')) pre.append(h('button.copy-code', { title: 'Copy' }, icon('copy', 'sm')));
    return el;
  }

  function bodyEl(m) {
    if (m.e2eErr) return SEC.errBody(m);
    if (!m.body) return h('div.body', { style: { display: 'none' } });
    const trimmed = m.body.trim();
    const embedOnly = m.embeds && m.embeds.length === 1 && m.embeds[0].type === 'image' && /^https?:\/\/\S+$/.test(trimmed);
    if (embedOnly) return h('div.body', { style: { display: 'none' } });
    const imgOnly = !m.embeds && /^https?:\/\/\S+\.(gif|png|jpe?g|webp)(\?\S*)?$/i.test(trimmed);
    const el = h('div.body' + (isJumbo(m.body) ? '.jumbo' : ''));
    if (imgOnly) {
      el.append(h('div.att-media', { style: { maxWidth: '360px' }, onclick: () => lightbox(trimmed) }, h('img', { src: trimmed, loading: 'lazy', referrerpolicy: 'no-referrer', alt: '', onload: () => keepPinned() })));
    } else {
      el.innerHTML = render(m.body);
      if (m.edited) el.append(h('span.edited', { title: 'Edited ' + fullDate(m.edited) }, '(edited)'));
    }
    return wireBody(el);
  }

  function fit(w, hgt, maxW = 420, maxH = 320) {
    if (!w || !hgt) return { width: maxW + 'px', height: Math.round(maxW * 0.6) + 'px' };
    const s = Math.min(1, maxW / w, maxH / hgt);
    return { width: Math.round(w * s) + 'px', height: Math.round(hgt * s) + 'px' };
  }

  const spoilerWrap = (el, on) => {
    if (!on) return el;
    el.classList.add('att-spoiler');
    el.append(h('span.spoiler-tag', null, 'SPOILER'));
    el.addEventListener('click', (e) => { if (el.classList.contains('att-spoiler')) { e.stopPropagation(); e.preventDefault(); el.classList.remove('att-spoiler'); } }, true);
    return el;
  };

  function attsEl(att, m) {
    const box = h('div.atts');
    const media = att.filter(a => a.type === 'file' && !a.once && (a.mime.startsWith('image/')) && !(m && (m.flags & F_VOICE)));
    const gallery = media.length >= 2 ? h('div.gallery.n' + Math.min(media.length, 5)) : null;
    if (gallery) box.append(gallery);
    for (const a of att) {
      if (a.once) { box.append(SEC.onceEl(a, m || {}, lightbox)); continue; }
      if (a.type === 'gif') {
        const mediaEl = a.mp4
          ? h('video', { src: a.mp4, autoplay: true, loop: true, muted: true, playsInline: true, poster: a.url })
          : h('img', { src: a.url, alt: a.title || 'GIF', loading: 'lazy' });
        box.append(spoilerWrap(h('div.att-media.att-gif', { style: fit(a.w, a.h, 360, 300), title: a.title }, mediaEl, h('span.src', null, (a.src || 'gif').toUpperCase())), a.spoiler));
        continue;
      }
      const url = fileUrl(a.id, a.name);
      if (a.mime.startsWith('image/')) {
        const img = h('img', { src: url, alt: a.alt || a.name, loading: 'lazy' });
        const tile = spoilerWrap(h('div.att-media', { style: gallery ? null : fit(a.w, a.h), onclick: () => lightbox(url, 'image', a.alt || a.name) }, img,
          a.alt ? h('span.alt-badge', { title: a.alt }, 'ALT') : null), a.spoiler);
        (gallery || box).append(tile);
      } else if (a.mime.startsWith('video/')) {
        box.append(spoilerWrap(h('div.att-video', null, h('video', { src: url, controls: true, preload: 'metadata', style: fit(a.w, a.h, 420, 340) })), a.spoiler));
      } else if (a.mime.startsWith('audio/') && (a.wave || (m && (m.flags & F_VOICE)))) {
        box.append(voicePlayer(url, a));
      } else if (a.mime.startsWith('audio/')) {
        box.append(h('div.att-file', null, icon('voice'), h('div.meta', null, h('a', { href: url, target: '_blank' }, a.name), h('audio', { src: url, controls: true, preload: 'none', style: { width: '100%', marginTop: '6px', height: '32px' } }))));
      } else {
        box.append(spoilerWrap(h('div.att-file', null, icon('file'), h('div.meta', null, h('a', { href: url, download: a.name }, a.name), h('span', null, bytes(a.size)))), a.spoiler));
      }
    }
    return box;
  }

  function voicePlayer(url, a) {
    const wave = (a.wave && a.wave.length ? a.wave : Array.from({ length: 40 }, () => 60)).map(v => Math.max(0.12, v / 255));
    const bars = wave.map(v => h('i', { style: { height: (v * 100) + '%' } }));
    const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    const time = h('span.vm-time', null, fmt(a.dur || 0));
    const audio = new Audio();
    audio.preload = 'none';
    const btn = h('button.vm-play', { title: 'Play', onclick: () => { if (!audio.src) audio.src = url; audio.paused ? audio.play() : audio.pause(); } }, icon('play'));
    const track = h('div.vm-wave', { onclick: (e) => {
      if (!audio.src) audio.src = url;
      const r = track.getBoundingClientRect();
      const f = (e.clientX - r.left) / r.width;
      const go = () => { audio.currentTime = f * (audio.duration || a.dur || 0); audio.play(); };
      if (audio.readyState >= 1) go(); else audio.addEventListener('loadedmetadata', go, { once: true });
    } }, bars);
    let speed = 1;
    const rate = h('button.vm-rate', { onclick: () => { speed = speed === 1 ? 1.5 : speed === 1.5 ? 2 : 1; audio.playbackRate = speed; rate.textContent = speed + '×'; } }, '1×');
    audio.addEventListener('play', () => { clear(btn); btn.append(icon('pause')); });
    audio.addEventListener('pause', () => { clear(btn); btn.append(icon('play')); });
    audio.addEventListener('timeupdate', () => {
      const d = audio.duration && isFinite(audio.duration) ? audio.duration : (a.dur || 1);
      const f = audio.currentTime / d;
      bars.forEach((b, i) => b.classList.toggle('played', i / bars.length < f));
      time.textContent = fmt(audio.paused && !audio.currentTime ? (a.dur || 0) : audio.currentTime);
    });
    audio.addEventListener('ended', () => { bars.forEach(b => b.classList.remove('played')); time.textContent = fmt(a.dur || 0); });
    return h('div.voice-msg', null, btn, track, time, rate);
  }

  function embedsEl(m) {
    const box = h('div.embeds');
    for (const e of m.embeds) {
      if (e.type === 'image') {
        box.append(h('div.att-media.embed-image', { onclick: () => lightbox(e.image, 'image') }, h('img', { src: e.image, loading: 'lazy', alt: '', onload: () => keepPinned() })));
        continue;
      }
      if (e.type === 'rich') { box.append(AP.richEmbed(e, m, wireBody)); continue; }
      const card = h('div.embed' + (e.large || e.type === 'youtube' ? '.large' : ''), { style: { '--bar': e.color || 'var(--line-strong)' } });
      const text = h('div.embed-text');
      if (e.site) text.append(h('div.embed-site', null, e.site));
      if (e.title) text.append(h('a.embed-title', { href: e.url, target: '_blank', rel: 'noopener noreferrer nofollow' }, e.title));
      if (e.desc && e.type !== 'youtube') text.append(h('div.embed-desc', null, e.desc));
      card.append(text);
      if (e.type === 'youtube') {
        const th = h('div.embed-yt', { onclick: () => th.replaceWith(h('iframe.embed-frame', { src: `https://www.youtube-nocookie.com/embed/${e.vid}?autoplay=1`, allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen', allowFullscreen: true, referrerpolicy: 'strict-origin-when-cross-origin' })) },
          e.image ? h('img', { src: e.image, loading: 'lazy', alt: '', onload: () => keepPinned() }) : null, h('span.play', null, icon('play')));
        card.append(th);
      } else if (e.image) {
        card.append(h('img.embed-img', { src: e.image, loading: 'lazy', alt: '', onclick: () => lightbox(e.image, 'image'), onload: () => keepPinned() }));
      }
      box.append(card);
    }
    return box;
  }

  function roleIcon(uid) {
    if (!server) return null;
    const r = rolesOf(server, uid).find(r => r.icon);
    return r ? h('span.ricon', { title: r.name }, emojiGlyph(r.icon)) : null;
  }
  function userTag(uid) {
    const t = user(uid).stag;
    return t ? h('span.stag.small', { title: t.name || '', style: { '--tc': t.color || 'var(--text-3)' } }, t.tag) : null;
  }

  function fwdEl(m) {
    const f = m.fwd;
    const body = h('div.body');
    if (f.body) { body.innerHTML = render(f.body); wireBody(body); }
    const known = S.channels.get(f.ch);
    return h('div.fwd', null,
      f.xpost ? h('div.fwd-label.xpost', null, icon('megaphone', 'sm'), h('b', null, f.xpost.server), ` #${f.xpost.channel}`) : h('div.fwd-label', null, icon('forward', 'sm'), 'Forwarded'),
      f.body ? body : null,
      f.att && f.att.length ? attsEl(f.att, { flags: f.flags || 0 }) : null,
      f.poll ? h('div.poll.no-anim', null, h('div.poll-q', null, f.poll.q), h('div.poll-sub', null, 'Poll'),
        h('div.poll-opts', null, f.poll.a.map(a => h('div.poll-opt', null, a.emoji ? h('span.pe', null, emojiGlyph(a.emoji)) : null, h('span.pt', null, a.text))))) : null,
      f.xpost ? null : h('div.fwd-src', null, known ? h('a', { onclick: () => jumpTo({ id: f.id, ch: f.ch }) }, placeLabel(f.ch)) : null, known ? ' · ' : '', stampOf(f.at)));
  }

  function threadChip(t) {
    return h('button.thread-chip', { onclick: () => { const c = S.channels.get(t.id); if (c) navigate(`/s/${c.sid}/${c.id}`); } },
      icon('thread', 'sm'), h('b', null, t.name),
      h('span', null, t.count === 1 ? '1 message' : `${t.count} messages`),
      t.last && t.count ? h('span.dim', null, relTime(idTime(t.last))) : null);
  }

  function pollEl(m) {
    const p = m.poll;
    const ended = Date.now() > p.end;
    const voters = new Set(Object.values(p.votes || {}).flat());
    const mine = new Set(Object.entries(p.votes || {}).filter(([, us]) => us.includes(S.me.id)).map(([a]) => +a));
    const show = ended || mine.size > 0;
    const sel = new Set(mine);
    const max = Math.max(0, ...Object.values(p.votes || {}).map(v => v.length));
    const total = voters.size;
    const vote = async (list) => { try { await api('PUT', `/messages/${m.id}/votes`, { a: list }); } catch (x) { toast(x.message, true); } };
    const submit = h('button.btn.small.primary', { style: { display: 'none' }, onclick: () => vote([...sel]) }, 'Vote');
    const opts = h('div.poll-opts');
    p.a.forEach((a, i) => {
      const n = (p.votes[i] || []).length;
      const pct = total ? Math.round(n / total * 100) : 0;
      const b = h('button.poll-opt' + (mine.has(i) ? '.voted' : '') + (show ? '.show' : '') + (ended && n && n === max ? '.won' : ''), {
        disabled: ended,
        style: { '--pct': (show ? pct : 0) + '%' },
        title: n ? (p.votes[i] || []).slice(0, 10).map(displayName).join(', ') : '',
        onclick: () => {
          if (!p.multi) { vote(mine.has(i) ? [] : [i]); return; }
          sel.has(i) ? sel.delete(i) : sel.add(i);
          b.classList.toggle('sel', sel.has(i));
          submit.style.display = [...sel].sort().join() === [...mine].sort().join() ? 'none' : '';
        },
      }, h('span.fill'), a.emoji ? h('span.pe', null, emojiGlyph(a.emoji)) : null, h('span.pt', null, a.text),
        show ? h('span.pn', null, `${pct}%`) : h('span.radio-dot' + (p.multi ? '.sq' : '')));
      opts.append(b);
    });
    return h('div.poll', null,
      h('div.poll-q', null, p.q),
      h('div.poll-sub', null, ended ? 'Final results' : p.multi ? 'Pick one or more' : 'Pick one'),
      opts,
      h('div.poll-foot', null,
        h('span', null, `${total} ${total === 1 ? 'vote' : 'votes'} · ${ended ? 'Poll closed' : untilText(p.end)}`),
        h('span.grow'),
        !ended && mine.size ? h('button.btn.link.small', { onclick: () => vote([]) }, 'Remove vote') : null,
        submit));
  }

  function reactsEl(m) {
    const box = h('div.reacts');
    for (const r of m.reactions) {
      const mineR = r.users.includes(S.me.id);
      const sup = (r.supers || []).length;
      const names = r.users.slice(0, 6).map(displayName).join(', ') + (r.users.length > 6 ? ` and ${r.users.length - 6} more` : '');
      box.append(h('button.react' + (mineR ? '.mine' : '') + (sup ? '.super' : ''), { dataset: { e: r.e, n: r.users.length, s: sup }, title: `${names} reacted with ${r.e.startsWith('<') ? r.e.split(':')[1] : r.e}`, onclick: () => react(m, r.e, false, mineR ? false : true) },
        emojiGlyph(r.e), h('span.n', null, r.users.length)));
    }
    const add = h('button.react.add', { title: 'Add reaction', onclick: () => openPicker(add, { emojiOnly: true, place: 'top-start', onEmoji: (v) => react(m, v) }) }, icon('smile', 'sm'));
    box.append(add);
    return box;
  }

  function toolsEl(m, mine) {
    const quick = (recentEmoji().length ? recentEmoji() : ['👍', '😂', '🔥']).filter(v => !v.startsWith('<')).slice(0, 3);
    const tools = h('div.msg-tools');
    if (P('react')) for (const q of quick) tools.append(h('button.quick', { title: 'React ' + q, onclick: () => react(m, q) }, q));
    const addBtn = h('button', { title: 'Add reaction', onclick: () => openPicker(addBtn, { emojiOnly: true, place: 'left-start', onEmoji: (v) => react(m, v) }) }, icon('smile', 'sm'));
    if (P('react')) tools.append(addBtn);
    if (canSend()) tools.append(h('button', { title: 'Reply', onclick: () => comp.setReply(m) }, icon('reply', 'sm')));
    if (mine && m.kind === 'msg' && !m.poll && !(m.flags & F_VOICE)) tools.append(h('button', { title: 'Edit', onclick: () => startEdit(m) }, icon('edit', 'sm')));
    else if (threadable && (m.thread || P('createThreads'))) tools.append(h('button', { title: m.thread ? 'Open thread' : 'Create thread', onclick: () => makeThread(m) }, icon('thread', 'sm')));
    const more = h('button', { title: 'More', onclick: () => fullMenu(more, m, mine, 'left-start') }, icon('dots', 'sm'));
    tools.append(more);
    return tools;
  }

  function fullMenu(anchor, m, mine, place) {
    const canDel = mine || canManage;
    const saved = S.saved.has(m.id);
    const base = location.origin + (ch.sid ? `/s/${ch.sid}/${chId}/${m.id}` : `/dm/${chId}/${m.id}`);
    const items = [
      P('react') ? { label: 'Add reaction', icon: 'smile', run: () => openPicker(anchor.getBoundingClientRect ? anchor : nodes.get(m.id), { emojiOnly: true, place: 'left-start', onEmoji: (v) => react(m, v) }) } : null,
      P('react') ? { label: 'Super reaction', icon: 'sparkle', run: () => openPicker(nodes.get(m.id) || anchor, { emojiOnly: true, place: 'left-start', onEmoji: (v) => react(m, v, true) }) } : null,
      mine && m.kind === 'msg' && !m.poll && !(m.flags & F_VOICE) ? { label: 'Edit message', icon: 'edit', run: () => startEdit(m) } : null,
      canSend() ? { label: 'Reply', icon: 'reply', run: () => comp.setReply(m) } : null,
      m.e2e ? null : { label: 'Forward', icon: 'forward', run: () => forwardModal(m) },
      threadable && (m.thread || P('createThreads')) ? { label: m.thread ? 'Open thread' : 'Create thread', icon: 'thread', run: () => makeThread(m) } : null,
      ch.kind === 'news' && m.kind === 'msg' && !(m.flags & 32) && (mine || canManage) ? { label: 'Publish', icon: 'megaphone', run: () => api('POST', `/messages/${m.id}/publish`).then(r => toast(r.sent ? `Published to ${r.sent} server${r.sent > 1 ? 's' : ''}` : 'Published')).catch(x => toast(x.message, true)) } : null,
      '-',
      canManage ? { label: m.pinned ? 'Unpin message' : 'Pin message', icon: 'pin', run: () => api(m.pinned ? 'DELETE' : 'PUT', `/messages/${m.id}/pin`).catch(x => toast(x.message, true)) } : null,
      { label: saved ? 'Remove from saved' : 'Save message', icon: 'bookmark', run: () => api(saved ? 'DELETE' : 'PUT', `/messages/${m.id}/save`, saved ? undefined : {}).then(() => toast(saved ? 'Removed' : 'Saved')).catch(x => toast(x.message, true)) },
      { label: 'Remind me', icon: 'clock', run: () => remindMenu(nodes.get(m.id) || anchor, m) },
      { label: 'Mark unread', icon: 'unread', run: () => api('POST', `/messages/${m.id}/unread`).catch(x => toast(x.message, true)) },
      '-',
      m.body ? { label: 'Copy text', icon: 'copy', run: () => copyText(decode(m.body)) } : null,
      { label: 'Copy message link', icon: 'link', run: () => copyText(base) },
      AP.appMenuItems(chId, 3, m.id, nodes.get(m.id) || anchor),
      devMode() ? { label: 'Copy message ID', icon: 'hashId', run: () => copyText(m.id) } : null,
      m.embeds && m.embeds.length && (mine || canManage) ? { label: 'Remove embeds', icon: 'x', run: () => api('DELETE', `/messages/${m.id}/embeds`) } : null,
      m.poll && mine && Date.now() < m.poll.end ? { label: 'End poll now', icon: 'poll', run: () => api('POST', `/messages/${m.id}/endpoll`) } : null,
      canDel || !mine ? '-' : null,
      !mine && server ? (() => { const it = MOD.memberModItems(sid, m.author); return it.length ? { label: 'Moderate ' + displayName(m.author, sid), icon: 'shield', run: () => menu(nodes.get(m.id) || anchor, it, { place: 'left-start' }) } : null; })() : null,
      !mine && m.kind === 'msg' ? { label: 'Report message', icon: 'flag', danger: true, run: () => MOD.reportModal({ kind: 'msg', target: m.id, sid: ch.sid || null, preview: h('div.rep-preview', null, h('b', null, displayName(m.author, sid)), h('span', null, (plain(m.body || '') || 'attachment').slice(0, 200))) }) } : null,
      canDel ? { label: 'Delete message', icon: 'trash', danger: true, run: () => del(m) } : null,
    ];
    menu(anchor, items, { place });
  }

  async function makeThread(m) {
    try {
      const t = await api('POST', `/messages/${m.id}/thread`, {});
      if (!S.channels.has(t.id)) { const s = S.servers.get(t.sid); if (s) { s.channels.push(t); S.channels.set(t.id, t); } }
      navigate(`/s/${t.sid}/${t.id}`);
    } catch (x) { toast(x.message, true); }
  }

  async function react(m, e, sup, onOff) {
    const body = { emoji: e, super: !!sup };
    if (sup) body.on = true;
    else if (onOff !== undefined) body.on = onOff;
    try { await api('PUT', `/messages/${m.id}/reactions`, body); } catch (x) { toast(x.message, true); }
  }
  async function del(m, skipConfirm) {
    const go = async () => { await api('DELETE', `/messages/${m.id}`); };
    if (skipConfirm) { try { await go(); } catch (x) { toast(x.message, true); } return; }
    confirmModal('Delete message', null, 'Delete', go);
  }

  function startEdit(m) {
    const el = nodes.get(m.id);
    if (!el) return;
    const body = el.querySelector('.body');
    const ta = h('textarea', { rows: 1 });
    ta.value = decode(m.body);
    const done = () => { el.classList.remove('editing'); box.replaceWith(body); comp.focus(); };
    const save = async () => {
      const v = ta.value.trim();
      if (v === decode(m.body).trim()) return done();
      if (!v && !(m.att && m.att.length)) { done(); return del(m); }
      try { await api('PATCH', `/messages/${m.id}`, { body: encode(v, server && server.id), _ch: m.ch }); done(); }
      catch (x) { toast(x.message, true); }
    };
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); }
    });
    const grow = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
    ta.addEventListener('input', grow);
    const box = h('div.edit-box', null, ta, h('div.hint', null, 'Escape to ', h('a', { onclick: done }, 'cancel'), ' · Enter to ', h('a', { onclick: save }, 'save')));
    body.replaceWith(box);
    body.style.display = '';
    el.classList.add('editing');
    grow();
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }

  function flashTo(id) {
    const el = nodes.get(id);
    if (!el) { loadAround(id); return; }
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  }

  // ---------- read receipts ----------
  function placeSeen() {
    inner.querySelectorAll('.seen').forEach(e => e.remove());
    if (!isDm || pref('receipts') === 'off') return;
    const rc = S.receipts[chId] || {};
    const c = cache();
    if (!c || !c.loaded) return;
    const groups = new Map();
    for (const [uid, last] of Object.entries(rc)) {
      if (uid === S.me.id || !dm.users.includes(uid)) continue;
      let target = null;
      for (let i = c.list.length - 1; i >= 0; i--) { const mm = c.list[i]; if (mm.id && mm.id <= last && mm.author !== uid) { target = mm; break; } }
      if (!target) continue;
      if (!dm.group && target.author !== S.me.id) continue;
      if (!groups.has(target.id)) groups.set(target.id, []);
      groups.get(target.id).push(uid);
    }
    for (const [mid, uids] of groups) {
      const el = nodes.get(mid);
      if (!el) continue;
      el.after(h('div.seen', { title: 'Seen by ' + uids.map(displayName).join(', ') }, dm.group ? uids.slice(0, 8).map(u => avatar(u, 16)) : h('span', null, 'Seen')));
    }
  }

  // ---------- unread bar ----------
  function syncUnreadBar() {
    const line = inner.querySelector('.new-line');
    if (!unreadFrom || !line) { unreadBar.classList.remove('show'); return; }
    const c = cache();
    const n = c.list.filter(m => m.id >= unreadFrom && m.author !== S.me.id).length;
    unreadBar.querySelector('.ub-text').textContent = `${n}${c.more && n >= c.list.length - 1 ? '+' : ''} new message${n === 1 ? '' : 's'} since ${timeOf(idTime(unreadFrom))}`;
    const above = line.offsetTop < scroller.scrollTop;
    unreadBar.classList.toggle('show', above);
  }

  let pinnedBottom = true;
  function keepPinned() { if (pinnedBottom) scroller.scrollTop = scroller.scrollHeight; }

  // ---------- data ----------
  const mergeUsers = (u) => { for (const [k, v] of Object.entries(u || {})) if (!S.users[k]) S.users[k] = v; };
  async function load() {
    let c = cache();
    if (opts.focus) { const f = opts.focus; opts.focus = null; if (c && c.loaded && !c.stale && c.list.some(m => m.id === f)) { computeUnread(); rebuild(); flashTo(f); return; } return loadAround(f); }
    if (c && c.loaded && !c.stale && !c.detached) { computeUnread(); rebuild(); scrollBottom(); markRead(); return; }
    if (!c) { c = { list: [], more: true, loaded: false }; S.msgs.set(chId, c); }
    rebuild();
    try {
      const r = await api('GET', `/channels/${chId}/messages?limit=50`);
      mergeUsers(r.users);
      c.list = r.messages; c.more = r.more; c.loaded = true; c.stale = false; c.detached = false;
      computeUnread();
      rebuild();
      const line = inner.querySelector('.new-line');
      if (line && line.offsetTop < scroller.scrollHeight - scroller.clientHeight) { line.scrollIntoView({ block: 'center' }); pinnedBottom = false; }
      else scrollBottom();
      markRead();
    } catch (x) {
      clear(inner);
      inner.append(h('div.loading-older', null, x.message));
    }
  }
  async function loadAround(id) {
    let c = cache();
    if (!c) { c = { list: [], more: true, loaded: false }; S.msgs.set(chId, c); }
    try {
      const r = await api('GET', `/channels/${chId}/messages?around=${id}&limit=50`);
      mergeUsers(r.users);
      c.list = r.messages; c.more = r.more; c.loaded = true; c.stale = false; c.detached = r.newer;
      computeUnread();
      rebuild();
      pinnedBottom = false;
      const el = nodes.get(id);
      if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); }
      else toast('That message is gone');
      if (c.detached) { jump.querySelector('.jl').textContent = 'You\'re viewing older messages'; jump.classList.add('show'); }
    } catch (x) { toast(x.message, true); }
  }
  function toPresent() {
    const c = cache();
    if (c) { c.stale = true; c.detached = false; }
    jump.querySelector('.jl').textContent = 'New messages below';
    pinnedBottom = true;
    load();
  }
  function computeUnread() {
    const read = S.reads[chId] || '';
    const c = cache();
    const first = c.list.find(m => m.id > read && m.author !== S.me.id && !(m.kind !== 'msg' && !SYS[m.kind]));
    unreadFrom = read && first && (first !== c.list[0] || S.holdRead.has(chId)) ? first.id : null;
  }
  async function loadOlder() {
    const c = cache();
    if (!c || !c.more || loadingOlder || !c.list.length) return;
    loadingOlder = true;
    try {
      const r = await api('GET', `/channels/${chId}/messages?before=${c.list[0].id}&limit=50`);
      mergeUsers(r.users);
      c.list = [...r.messages, ...c.list];
      c.more = r.more;
      rebuild(true);
    } catch {}
    loadingOlder = false;
  }
  async function loadNewer() {
    const c = cache();
    if (!c || !c.detached || loadingNewer || !c.list.length) return;
    loadingNewer = true;
    try {
      const r = await api('GET', `/channels/${chId}/messages?after=${c.list[c.list.length - 1].id}&limit=50`);
      mergeUsers(r.users);
      const top = scroller.scrollTop;
      c.list = [...c.list, ...r.messages.filter(m => !c.list.some(x => x.id === m.id))];
      c.detached = r.newer;
      rebuild();
      scroller.scrollTop = top;
      if (!c.detached) { jump.classList.remove('show'); jump.querySelector('.jl').textContent = 'New messages below'; }
    } catch {}
    loadingNewer = false;
  }

  const markRead = debounce((force) => {
    const c = S.channels.get(chId);
    if (!c || !c.last || document.hidden || (!atBottom() && !force)) return;
    if (S.holdRead.has(chId) && !force) return;
    if (cache() && cache().detached) return;
    if ((S.reads[chId] || '') >= c.last && !S.dmUnread[chId] && !S.mentions[chId]) return;
    S.reads[chId] = c.last;
    delete S.dmUnread[chId];
    delete S.mentions[chId];
    emit('unread');
    api('POST', `/channels/${chId}/read`, { id: c.last }).catch(() => {});
  }, 400);

  scroller.addEventListener('scroll', () => {
    pinnedBottom = atBottom();
    if (pinnedBottom) { if (!(cache() && cache().detached)) jump.classList.remove('show'); markRead(); }
    if (scroller.scrollTop < 300) loadOlder();
    if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 300) loadNewer();
    syncUnreadBar();
  }, { passive: true });
  new ResizeObserver(() => keepPinned()).observe(scroller);
  new ResizeObserver(() => keepPinned()).observe(inner);
  const onFocus = () => markRead();
  window.addEventListener('focus', onFocus);
  document.addEventListener('visibilitychange', onFocus);
  const tsTimer = setInterval(() => {
    inner.querySelectorAll('.ts[data-st="R"]').forEach(el => { el.textContent = stamp(+el.dataset.ts, 'R'); });
  }, 30000);

  // ---------- live events ----------
  subs.push(on('msg', ({ msg, nonce }) => {
    if (msg.ch !== chId) return;
    const c = cache();
    if (!c || !c.loaded) return;
    if (c.detached) { if (msg.author !== S.me.id) jump.classList.add('show'); return; }
    const wasBottom = atBottom() || msg.author === S.me.id;
    if (nonce && nodes.has(nonce)) {
      const old = nodes.get(nonce);
      const i = c.list.findIndex(x => x.id === msg.id);
      const prev = i > 0 ? c.list[i - 1] : null;
      const el = msgEl(msg, grouped(prev, msg));
      old.replaceWith(el);
      nodes.delete(nonce);
      nodes.set(msg.id, el);
    } else if (!nodes.has(msg.id)) {
      const i = c.list.findIndex(x => x.id === msg.id);
      appendNode(msg, i > 0 ? c.list[i - 1] : null);
      const n = nodes.get(msg.id);
      if (n) n.classList.add('enter');
    }
    placeSeen();
    if (wasBottom) { scrollBottom(); markRead(); }
    else if (msg.author !== S.me.id) jump.classList.add('show');
  }));
  subs.push(on('msg.edit', (m) => {
    if (m.ch !== chId) return;
    const old = nodes.get(m.id);
    if (!old || old.classList.contains('editing')) return;
    const el = msgEl(m, !old.classList.contains('head') && !old.classList.contains('sys-msg'));
    const before = {};
    old.querySelectorAll('.react[data-e]').forEach(r => { before[r.dataset.e] = [+r.dataset.n, +r.dataset.s]; });
    el.querySelectorAll('.react[data-e]').forEach(r => {
      const was = before[r.dataset.e];
      if (was === undefined) r.classList.add('pop-in');
      else if (was[0] !== +r.dataset.n) r.classList.add('bump');
      if (+r.dataset.s > (was ? was[1] : 0)) r.classList.add('burst');
    });
    const oldPoll = old.querySelector('.poll'), newPoll = el.querySelector('.poll');
    if (oldPoll && newPoll) newPoll.classList.add('no-anim');
    if (old.classList.contains('tools-open')) el.classList.add('tools-open');
    old.replaceWith(el);
    nodes.set(m.id, el);
    keepPinned();
  }));
  subs.push(on('msg.gone', (m) => { if (m.ch === chId) rebuild(true); }));
  subs.push(on('users', () => rebuild(true)));
  subs.push(on('ready', () => { if (cache() && cache().stale) load(); }));
  subs.push(on('receipt', (c) => { if (c === chId) placeSeen(); }));
  subs.push(on('marked', (c) => { if (c === chId) { computeUnread(); rebuild(true); syncUnreadBar(); } }));
  subs.push(on('dm', (id) => { if (id === chId) comp.refresh(); }));
  subs.push(on('server', (id) => { if (id === sid) { comp.refresh(); rebuild(true); } }));
  subs.push(on('channel', (id) => { if (id === chId) comp.refresh(); }));
  subs.push(on('rel', () => { if (isDm) comp.refresh(); }));

  load();
  return {
    el: root,
    focus: () => comp.focus(),
    jumpTo: (id) => flashTo(id),
    destroy() {
      subs.forEach(u => u());
      comp.destroy();
      clearInterval(tsTimer);
      S.holdRead.delete(chId);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    },
    dropFiles: (files) => comp.addFiles(files),
  };

  // ---------- composer ----------
  function composer() {
    const ta = h('textarea', { rows: 1, placeholder: `Message ${label}`, enterKeyHint: 'send', spellcheck: true });
    ta.value = drafts.get(chId) || '';
    const ctxBar = h('div', { style: { display: 'none' } });
    let pendingFx = null;
    const fxChip = h('button.fx-chip', { title: 'Remove effect', style: { display: 'none' }, onclick: () => setFx(null) });
    const setFx = (k) => {
      pendingFx = k;
      const e = EX.EFFECTS.find(x => x[0] === k);
      clear(fxChip);
      fxChip.style.display = e ? '' : 'none';
      if (e) fxChip.append(h('span', null, e[2]), e[1], icon('x', 'sm'));
    };
    const tray = h('div.tray', { style: { display: 'none' } });
    const typingEl = h('div.typing');
    let reply = null, replyPing = true;
    let files = [];
    let ac = null;
    let lastTyping = 0;
    let recorder = null;

    const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, innerHeight * 0.4) + 'px'; syncEmpty(); };
    const setReply = (m) => {
      reply = m;
      replyPing = true;
      clear(ctxBar);
      if (!m) { ctxBar.style.display = 'none'; return; }
      ctxBar.className = 'compose-ctx';
      ctxBar.style.display = 'flex';
      const pingBtn = h('button.ping-toggle.on', { title: 'Mention them in the reply', onclick: () => { replyPing = !replyPing; pingBtn.classList.toggle('on', replyPing); pingBtn.lastChild.textContent = replyPing ? 'ON' : 'OFF'; } }, '@', h('span', null, 'ON'));
      ctxBar.append(h('span.grow', null, 'Replying to ', h('b', null, displayName(m.author))),
        m.author !== S.me.id ? pingBtn : null,
        h('button', { title: 'Cancel reply', onclick: () => setReply(null) }, icon('x', 'sm')));
      ta.focus();
    };
    const addFiles = (list) => {
      for (const f of list) {
        if (files.length >= 10) { toast('Up to 10 files per message', true); break; }
        if (f.size > 8 * 1024 * 1024) { toast(`${f.name} is over the 8 MB limit`, true); continue; }
        const entry = { file: f, id: null, failed: false, spoiler: /^SPOILER_/.test(f.name), alt: '' };
        const thumb = h('div.thumb');
        if (f.type.startsWith('image/')) thumb.style.backgroundImage = `url(${URL.createObjectURL(f)})`;
        else thumb.append(icon('file'));
        const bar = h('i');
        const flags = h('div.tray-flags');
        const drawFlags = () => { clear(flags); if (entry.spoiler) flags.append(h('span', null, 'SPOILER')); if (entry.alt) flags.append(h('span', null, 'ALT')); if (entry.once) flags.append(h('span', null, 'ONCE')); thumb.classList.toggle('blur', entry.spoiler); };
        entry.el = h('div.tray-item.enter', null, thumb, flags, h('div.bar', null, bar), h('div.nm', null, f.name),
          h('div.tray-acts', null,
            h('button', { title: 'Options', onclick: () => attachmentModal(entry, drawFlags) }, icon('edit', 'sm')),
            h('button', { title: 'Remove', onclick: () => { files = files.filter(x => x !== entry); entry.el.classList.add('out'); setTimeout(() => entry.el.remove(), 150); if (!files.length) tray.style.display = 'none'; syncEmpty(); } }, icon('x', 'sm'))));
        drawFlags();
        tray.append(entry.el);
        files.push(entry);
        entry.promise = upload(f, (p) => { bar.style.width = (p * 100) + '%'; }, undefined, chId)
          .then(r => { entry.id = r.id; bar.parentElement.remove(); })
          .catch(x => { entry.failed = true; toast(x.message, true); entry.el.remove(); files = files.filter(y => y !== entry); if (!files.length) tray.style.display = 'none'; });
      }
      tray.style.display = files.length ? 'flex' : 'none';
      syncEmpty();
      ta.focus();
    };

    async function send(extra = {}) {
      if (bar.classList.contains('slowed')) { slowEl.classList.remove('nudge'); void slowEl.offsetWidth; slowEl.classList.add('nudge'); return; }
      let text = ta.value.trim();
      if (!text && !files.length && !extra.gif) return;
      let sendOpts = {};
      const typedCmd = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text);
      if (typedCmd && !COMMANDS.some(c => c.name === typedCmd[1].toLowerCase())) {
        const ac_ = (AP.cachedCommands(chId) || []).find(c => c.type === 1 && c.name === typedCmd[1].toLowerCase());
        if (ac_) { startCmd(ac_, typedCmd[2]); return; }
      }
      if (text.startsWith('/') && COMMANDS.some(c => text.slice(1).split(/\s/)[0].toLowerCase() === c.name)) {
        let r;
        try { r = await runCommand(text, { chId, sid, encode: (t) => encode(t, server && server.id), openGifs: (q) => openPicker(gifBtn, { tab: 'gif', query: q, onEmoji: insertEmoji, onGif: (g) => send({ gif: g }) }) }); }
        catch (x) { toast(x.message, true); return; }
        if (!r) { ta.value = ''; drafts.delete(chId); grow(); closeAc(); return; }
        if (r.keep) { ta.value = r.body + ' '; grow(); return; }
        text = r.body;
        sendOpts = r.opts || {};
        if (!text && !files.length) return;
      }
      const body = encode(text, server && server.id);
      const pend = files.slice();
      const nonce = 'n' + Math.random().toString(36).slice(2);
      const replyTo = reply, ping = replyPing;
      ta.value = '';
      lastTyping = 0;
      drafts.delete(chId);
      grow();
      setReply(null);
      files = [];
      clear(tray); tray.style.display = 'none';
      closeAc();
      S.holdRead.delete(chId);
      const c = cache();
      const temp = { nonce, id: '', ch: chId, author: S.me.id, body, kind: 'msg', att: [], reactions: [], flags: (sendOpts.silent ? F_SILENT : 0) | (sendOpts.tts ? 64 : 0), reply: replyTo ? { id: replyTo.id, author: replyTo.author, body: replyTo.body } : null };
      if (c && c.loaded && !c.detached && (body || extra.gif)) {
        if (extra.gif) temp.att = [{ type: 'gif', ...extra.gif }];
        c.list.push(temp);
        appendNode(temp, c.list[c.list.length - 2]);
        const tn = nodes.get(nonce);
        if (tn) tn.classList.add('enter');
        scrollBottom();
      } else if (c && c.detached) toPresent();
      try {
        await Promise.all(pend.map(p => p.promise));
        const fl = pend.filter(p => p.id).map(p => ({ id: p.id, spoiler: p.spoiler || undefined, alt: p.alt || undefined, once: p.once || undefined }));
        if (!body && !fl.length && !extra.gif) return;
        const fx = sendOpts.fx || pendingFx || undefined;
        setFx(null);
        await api('POST', `/channels/${chId}/messages`, { body, files: fl, gif: extra.gif, reply: replyTo && replyTo.id, noping: replyTo && !ping, silent: sendOpts.silent, tts: sendOpts.tts, fx, nonce });
        startSlow();
      } catch (x) {
        toast(x.message, true);
        if (c) c.list = c.list.filter(m => m !== temp);
        const n = nodes.get(nonce);
        if (n) n.remove();
        nodes.delete(nonce);
        if (!ta.value) { ta.value = decode(body); grow(); }
      }
    }

    // typing indicator
    const renderTyping = () => {
      const m = S.typing.get(chId);
      const whoT = m ? [...m.keys()].filter(u => u !== S.me.id) : [];
      typingEl.classList.toggle('show', whoT.length > 0);
      if (!whoT.length) return;
      clear(typingEl);
      const names = whoT.map(displayName);
      const text = names.length === 1 ? [h('b', null, names[0]), ' is typing']
        : names.length === 2 ? [h('b', null, names[0]), ' and ', h('b', null, names[1]), ' are typing']
        : names.length === 3 ? [h('b', null, names[0]), ', ', h('b', null, names[1]), ' and ', h('b', null, names[2]), ' are typing'] : ['Several people are typing'];
      typingEl.append(h('span.dots', null, h('i'), h('i'), h('i')), h('span', null, text));
    };
    const unsubTyping = on('typing', (c) => { if (c === chId) renderTyping(); });
    renderTyping();

    // ---------- autocomplete: :emoji: @member #channel /command ----------
    const acBox = h('div.ac.scroll', { style: { display: 'none' } });
    function closeAc() { ac = null; acBox.style.display = 'none'; }
    function checkAc() {
      const pos = ta.selectionStart;
      const before = ta.value.slice(0, pos);
      const cmd = /^\/(\w*)$/.exec(before);
      if (cmd) {
        const q = cmd[1].toLowerCase();
        const own = COMMANDS.filter(c => c.name.startsWith(q) && (!c.perm || (server && c.perm.split('|').some(p => P(p))))).map(c => ({ glyph: icon('slash', 'sm'), label: '/' + c.name + (c.arg ? ` ` : ''), dim: c.desc, insert: `/${c.name} `, argHint: c.arg }));
        const items = [...EX.quickItems(q), ...own, ...AP.slashItems(chId, q, new Set(COMMANDS.map(c => c.name)))].slice(0, 30);
        if (!items.length) { if (!AP.cachedCommands(chId)) AP.loadCommands(chId).then(() => { if (/^\/\w*$/.test(ta.value.slice(0, ta.selectionStart))) checkAc(); }); return closeAc(); }
        ac = { items, sel: 0, start: 0, end: pos, kind: '/' };
        return drawAc();
      }
      const m = /(^|\s)([:@#])([\w.+-]{0,32})$/.exec(before);
      if (!m || (m[2] === ':' && m[3].length < 2) || (m[2] === '#' && !server)) return closeAc();
      const q = m[3].toLowerCase();
      let items = [];
      if (m[2] === ':') {
        const custom = allEmojis().filter(e => e.name.toLowerCase().includes(q)).sort((a, b) => (a.server.id === (server && server.id) ? -1 : 0) - (b.server.id === (server && server.id) ? -1 : 0) || a.name.toLowerCase().indexOf(q) - b.name.toLowerCase().indexOf(q)).slice(0, 6)
          .map(e => ({ glyph: h('img', { src: emojiUrl(e.id) }), label: `:${e.name}:`, dim: e.server.name, insert: `:${e.name}: ` }));
        const uni = [];
        for (const e of emojiList()) {
          const c = e[2].find(c => c.startsWith(q)) || e[2].find(c => c.includes(q));
          if (c) uni.push({ glyph: e[1], label: `:${c}:`, insert: e[1] + ' ', score: c.startsWith(q) ? (c === q ? -1 : 0) : 1 });
        }
        uni.sort((a, b) => a.score - b.score);
        items = [...custom, ...uni.slice(0, 10 - custom.length)];
      } else if (m[2] === '#') {
        items = server.channels.filter(c => c.kind !== 'thread' && c.name.toLowerCase().includes(q)).slice(0, 8)
          .filter(c => c.kind !== 'category').map(c => ({ glyph: icon({ voice: 'voice', stage: 'stage', news: 'megaphone', forum: 'forum', media: 'image' }[c.kind] || 'hash', 'sm'), label: c.name, dim: c.kind === 'voice' ? 'Voice' : c.kind === 'stage' ? 'Stage' : '', insert: `#${c.name} ` }));
      } else {
        const pool = isDm ? dm.users : server.members;
        items = pool.map(user).filter(u => u.name.includes(q) || (u.display || '').toLowerCase().includes(q)).slice(0, 8)
          .map(u => ({ glyph: avatar(u.id, 22), label: displayName(u.id, sid), dim: '@' + u.name, insert: `@${u.name} ` }));
        if (server) {
          const all = P('mentionEveryone');
          for (const r of (server.roles || [])) if (r.id !== server.id && (r.ment || all) && r.name.toLowerCase().includes(q)) items.push({ glyph: h('i.role-dot', { style: { background: r.color || 'var(--text-3)' } }), label: '@' + r.name, dim: 'Role', insert: `@${r.name} ` });
          if (all) for (const w of ['everyone', 'here']) if (w.startsWith(q)) items.push({ glyph: icon('at', 'sm'), label: '@' + w, dim: w === 'everyone' ? 'Everyone in the server' : 'Everyone online', insert: `@${w} ` });
          items = items.slice(0, 10);
        }
      }
      if (!items.length) return closeAc();
      ac = { items, sel: 0, start: pos - m[3].length - 1, end: pos, kind: m[2] };
      drawAc();
    }
    function drawAc() {
      clear(acBox);
      acBox.style.display = 'block';
      const titles = { ':': 'Emoji', '@': 'Members', '#': 'Channels', '/': 'Commands' };
      acBox.append(h('div.ac-title', null, titles[ac.kind]));
      ac.items.forEach((it, i) => {
        acBox.append(h('div.ac-item' + (i === ac.sel ? '.sel' : ''), { onmousedown: (e) => { e.preventDefault(); ac.sel = i; acceptAc(); } },
          h('span.glyph', null, it.glyph), h('span', null, it.label, it.argHint ? h('i.arg', null, it.argHint) : null), it.dim ? h('span.dim', null, it.dim) : null));
      });
    }
    function acceptAc() {
      const it = ac.items[ac.sel];
      if (it.appCmd) { startCmd(it.appCmd); return; }
      ta.value = ta.value.slice(0, ac.start) + it.insert + ta.value.slice(ac.end);
      const p = ac.start + it.insert.length;
      ta.setSelectionRange(p, p);
      closeAc();
      grow();
      ta.focus();
    }

    ta.addEventListener('keydown', (e) => {
      if (ac) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); ac.sel = (ac.sel + (e.key === 'ArrowDown' ? 1 : -1) + ac.items.length) % ac.items.length; drawAc(); return; }
        if (e.key === 'Enter' && ac.kind === '/' && !e.shiftKey) {
          const typed = ta.value.trim().slice(1).toLowerCase();
          const c = COMMANDS.find(x => x.name === typed);
          if (c && !c.arg) { closeAc(); e.preventDefault(); send(); return; }
        }
        if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); acceptAc(); return; }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAc(); return; }
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !(matchMedia('(pointer: coarse)').matches)) { e.preventDefault(); send(); return; }
      if (e.key === 'Escape' && reply) { e.preventDefault(); setReply(null); return; }
      if (e.key === 'ArrowUp' && !ta.value) {
        const c = cache();
        const last = c && [...c.list].reverse().find(m => m.author === S.me.id && m.kind === 'msg' && m.id && !m.poll);
        if (last) { e.preventDefault(); startEdit(last); }
      }
    });
    ta.addEventListener('input', () => {
      grow();
      drafts.set(chId, ta.value);
      checkAc();
      if (ta.value && !ta.value.startsWith('/') && Date.now() - lastTyping > 4000 && localStorage.getItem('suspense.silentTyping') !== '1') { lastTyping = Date.now(); socketRef && socketRef.send({ t: 'typing', ch: chId }); }
    });
    ta.addEventListener('click', checkAc);
    ta.addEventListener('blur', () => setTimeout(closeAc, 120));
    ta.addEventListener('paste', (e) => {
      const fl = [...(e.clipboardData.files || [])];
      if (fl.length) { e.preventDefault(); addFiles(fl); }
    });

    const plusBtn = h('button.icon-btn', { title: 'More', onclick: () => menu(plusBtn, [
      { label: 'Upload a file', icon: 'upload', run: async () => addFiles(await pickFile('', true)) },
      { label: 'Create a poll', icon: 'poll', run: () => pollModal(chId) },
      { label: 'Voice message', icon: 'mic', run: () => startRecording() },
      !server ? { label: 'Share location', icon: 'mapPin', run: () => EX.locationModal(chId, (b) => api('POST', `/channels/${chId}/messages`, b)) } : null,
      !server ? { label: 'Check in', icon: 'shield', run: () => EX.checkinModal(chId) } : null,
      { label: 'Send with effect', icon: 'wand', run: () => EX.effectMenu(plusBtn, (k) => { setFx(k); ta.focus(); }) },
      '-',
      { label: 'Schedule this message', icon: 'clock', run: () => { const t = ta.value.trim(); if (!t) { toast('Write something first'); return; } scheduleModal(chId, encode(t, server && server.id), { onDone: () => { ta.value = ''; drafts.delete(chId); grow(); } }); } },
      { label: 'Send silently', icon: 'bellOff', run: () => { if (!ta.value.trim()) { toast('Write something first'); return; } ta.value = '/silent ' + ta.value; send(); } },
      { label: 'Scheduled messages', icon: 'calendar', run: () => scheduledList(chId) },
    ], { place: 'top-start' }) }, icon('plus'));
    const gifBtn = h('button.icon-btn.gif-btn', { title: 'GIFs', onclick: () => openPicker(gifBtn, { tab: 'gif', onEmoji: insertEmoji, onGif: (g) => send({ gif: g }) }) }, h('span', null, 'GIF'));
    const emoBtn = h('button.icon-btn', { title: 'Emoji', onclick: () => openPicker(emoBtn, { tab: 'emoji', onEmoji: insertEmoji, onGif: (g) => send({ gif: g }) }) }, icon('smile'));
    const micBtn = h('button.icon-btn.mic-btn', { title: 'Voice message', onclick: () => startRecording() }, icon('mic'));
    const sendBtn = h('button.icon-btn.send-btn', { title: 'Send', onclick: () => cmdUi ? cmdUi.submit() : send() }, icon('send'));
    // app slash commands swap the text box for an option bar
    let cmdUi = null;
    function startCmd(c, rest) {
      closeAc();
      ta.value = ''; drafts.delete(chId); grow();
      const firstText = c.opts.find(o => o.type === 'string' && !o.choices);
      if (!c.opts.length) {
        bar.classList.add('cmd-run');
        AP.runInteraction({ kind: 'command', ch: chId, cmd: c.id, options: {} }).catch(x => toast(x.message, true)).finally(() => bar.classList.remove('cmd-run'));
        return;
      }
      if (cmdUi) cmdUi.el.remove();
      const prefill = rest && firstText ? { [firstText.name]: rest } : null;
      cmdUi = AP.commandBar(chId, c, { onCancel: endCmd, onDone: endCmd, prefill });
      bar.classList.add('cmd-mode');
      ta.before(cmdUi.el);
      cmdUi.focus();
    }
    function endCmd() {
      if (!cmdUi) return;
      cmdUi.el.remove();
      cmdUi = null;
      bar.classList.remove('cmd-mode');
      ta.focus();
    }
    function insertEmoji(v) {
      let text = v;
      if (v.startsWith('<')) { const m = /^<a?:(\w+):/.exec(v); text = `:${m[1]}:`; }
      const s = ta.selectionStart ?? ta.value.length, en = ta.selectionEnd ?? ta.value.length;
      const pre = ta.value.slice(0, s);
      const ins = (pre && !/\s$/.test(pre) && v.startsWith('<') ? ' ' : '') + text + (v.startsWith('<') ? ' ' : '');
      ta.value = pre + ins + ta.value.slice(en);
      const p = s + ins.length;
      ta.focus();
      ta.setSelectionRange(p, p);
      grow();
      drafts.set(chId, ta.value);
    }

    const bar = h('div.compose-bar', null, plusBtn, fxChip, ta, gifBtn, emoBtn, micBtn, sendBtn);
    const slowEl = h('span.slow-count');
    let slowTimer = null;
    function startSlow() {
      const cur = S.channels.get(chId) || ch;
      if (!server || !cur.slow || P('manageMessages') || P('manageChannels')) return;
      let left = cur.slow;
      clearInterval(slowTimer);
      bar.classList.add('slowed');
      bar.append(slowEl);
      const tick = () => {
        slowEl.textContent = slowText(left);
        if (left-- <= 0) { clearInterval(slowTimer); bar.classList.remove('slowed'); slowEl.remove(); }
      };
      tick();
      slowTimer = setInterval(tick, 1000);
    }
    function syncEmpty() { bar.classList.toggle('empty', !ta.value.trim() && !files.length); }
    async function startRecording() {
      if (recorder) return;
      recorder = voiceRecorder(async (file, meta) => {
        stopRecUi();
        try { await sendVoice(chId, file, meta, reply && reply.id); setReply(null); }
        catch (x) { toast(x.message, true); }
      }, () => stopRecUi());
      bar.classList.add('recording');
      bar.append(recorder.el);
      if (!await recorder.begin()) stopRecUi();
    }
    function stopRecUi() {
      if (recorder) recorder.el.remove();
      recorder = null;
      bar.classList.remove('recording');
    }

    const box = h('div.compose-box', null, acBox, ctxBar, tray, bar);
    const el = h('div.composer', null, box, typingEl);
    const gate = h('div.compose-gate');
    function refresh() {
      const d = isDm ? S.dms.get(chId) : null;
      gate.remove();
      clear(gate);
      box.style.display = '';
      const cur = S.channels.get(chId) || ch;
      const sv = server && S.servers.get(sid);
      if (sv && sv.pending === true && sv.rules) {
        gate.append(h('div', null, 'Agree to the rules to start talking'), h('div.gate-acts', null, h('button.btn.small.primary', { onclick: () => import('./srv.js').then(m => m.rulesModal(sv)) }, 'Read rules')));
      } else if (cur.kind === 'thread' && cur.archived) {
        gate.append(h('div', null, 'This thread is closed'), (cur.owner === S.me.id || P('manageThreads')) ? h('div.gate-acts', null, h('button.btn.small', { onclick: () => api('PATCH', `/channels/${chId}`, { archived: false }) }, 'Reopen')) : null);
      } else if (server && MOD.isTimedOut(sid)) {
        const until = S.servers.get(sid).touts[S.me.id];
        const tl = h('b', null, MOD.left(until));
        gate.append(h('div.tout-gate', null, icon('clock', 'sm'), h('span', null, 'You\'re timed out. You can talk again in '), tl));
        const iv = setInterval(() => { if (!tl.isConnected) return clearInterval(iv); if (Date.now() >= until) { clearInterval(iv); refresh(); } else tl.textContent = MOD.left(until); }, 1000);
      } else if (server && !canSend()) {
        gate.append(h('div.dim', null, icon('lock', 'sm'), ' You can\'t send messages here'));
      } else if (d && isRequest(d)) {
        const o = d.users.find(u => u !== S.me.id);
        gate.append(h('div', null, h('b', null, displayName(o)), ' wants to message you'),
          h('div.gate-acts', null,
            h('button.btn.small.primary', { onclick: () => api('POST', `/dms/${chId}/accept`) }, 'Accept'),
            h('button.btn.small', { onclick: () => api('POST', `/dms/${chId}/ignore`).then(() => navigate('/')) }, 'Ignore'),
            h('button.btn.small.danger', { onclick: () => blockUser(o) }, 'Block')));
      } else if (d && !d.group && S.rel[other] === 'block') {
        gate.append(h('div', null, 'You blocked this person'), h('div.gate-acts', null, h('button.btn.small', { onclick: () => api('DELETE', '/blocks/' + other) }, 'Unblock')));
      } else return;
      box.style.display = 'none';
      el.prepend(gate);
    }
    refresh();
    loadEmoji();
    AP.loadCommands(chId);
    ta.placeholder = server && (S.channels.get(chId) || ch).slow ? `Message ${label} · slowmode ${slowText((S.channels.get(chId) || ch).slow)}` : `Message ${label}`;
    requestAnimationFrame(grow);
    return {
      el, setReply, addFiles, refresh,
      focus: () => { if (matchMedia('(pointer: fine)').matches) ta.focus(); },
      destroy: () => { unsubTyping(); clearInterval(slowTimer); if (recorder) recorder.stop(false); },
    };
  }
}
