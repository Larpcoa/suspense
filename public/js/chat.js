// The message list + composer for a text channel or DM.
import { h, icon, clear, idTime, timeOf, dayOf, stampOf, sameDay, bytes, toast, copyText, debounce } from './util.js';
import { api, upload, fileUrl, emojiUrl } from './api.js';
import { S, on, emit, user, displayName, serverOf, allEmojis } from './state.js';
import { render, isJumbo, plain, encode, decode } from './markdown.js';
import { openPicker, emojiGlyph, recentEmoji, emojiList, loadEmoji, customToken } from './pickers.js';
import { avatar, profileCard, lightbox, menu, confirmModal, pickFile } from './ui.js';

const GROUP_MS = 7 * 60 * 1000;
const drafts = new Map();
let socketRef = null;
export function setChatSocket(s) { socketRef = s; }

export function chatView(chId, opts = {}) {
  const ch = S.channels.get(chId);
  const server = serverOf(chId);
  const isDm = ch.kind === 'dm';
  const dm = isDm ? S.dms.get(chId) : null;
  const other = dm ? dm.users.find(u => u !== S.me.id) || S.me.id : null;

  const inner = h('div.msgs-inner');
  const scroller = h('div.msgs.scroll', null, inner);
  const jump = h('button.jump-new', { onclick: () => scrollBottom(true) }, h('span', null, 'New messages below'), h('span', null, 'Jump ↓'));
  const comp = composer();
  const root = h('div.chat', null, jump, scroller, comp.el);
  const subs = [];
  let unreadFrom = null;   // first unread message id when channel opened
  let loadingOlder = false;
  const nodes = new Map(); // msg id -> element

  const cache = () => S.msgs.get(chId);
  const atBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
  const scrollBottom = (smooth) => {
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    jump.classList.remove('show');
  };

  // ---------- rendering ----------
  function intro() {
    if (isDm) {
      return h('div.chat-start', null, avatar(other, 72), h('h2', { style: { marginTop: '12px' } }, displayName(other)),
        h('p', null, '@' + user(other).name));
    }
    return h('div.chat-start', null, h('div.big', null, icon('hash')), h('h2', null, `Welcome to #${ch.name}`),
      ch.topic ? h('p', null, ch.topic) : null);
  }

  function grouped(prev, m) {
    if (!prev || prev.kind !== 'msg' || m.kind !== 'msg' || m.reply) return false;
    if (prev.author !== m.author) return false;
    const a = prev.nonce ? Date.now() : idTime(prev.id), b = m.nonce ? Date.now() : idTime(m.id);
    return b - a < GROUP_MS && sameDay(a, b);
  }

  function rebuild(keepBottomOffset) {
    const c = cache();
    const offset = scroller.scrollHeight - scroller.scrollTop;
    clear(inner);
    nodes.clear();
    if (!c || !c.loaded) { inner.append(h('div.loading-older', null, 'Loading messages…')); return; }
    if (c.more) inner.append(h('div.loading-older', null, 'Loading older messages…'));
    else inner.append(intro());
    let prev = null;
    for (const m of c.list) {
      appendNode(m, prev);
      prev = m;
    }
    if (keepBottomOffset) scroller.scrollTop = scroller.scrollHeight - offset;
  }

  function appendNode(m, prev) {
    const t = m.nonce ? Date.now() : idTime(m.id);
    if (!prev || !sameDay(prev.nonce ? Date.now() : idTime(prev.id), t)) inner.append(h('div.day', null, dayOf(t)));
    if (unreadFrom && m.id === unreadFrom) inner.append(h('div.new-line', null, 'NEW'));
    const el = msgEl(m, grouped(prev, m));
    nodes.set(m.id || m.nonce, el);
    inner.append(el);
  }

  function msgEl(m, compact) {
    const t = m.nonce ? Date.now() : idTime(m.id);
    if (m.kind === 'join' || m.kind === 'call') {
      return h('div.msg', { dataset: { id: m.id } },
        h('div.gutter', null, icon(m.kind === 'join' ? 'arrow' : 'phone', 'sm')),
        h('div.sys', null, h('b', { style: { cursor: 'pointer' }, onclick: (e) => profileCard(e.currentTarget, m.author) }, displayName(m.author)),
          m.kind === 'join' ? ' joined' : ' started a call',
          h('time', { style: { fontSize: '12px' } }, ' ' + stampOf(t))));
    }
    const mine = m.author === S.me.id;
    const u = user(m.author);
    const mentioned = m.body && (m.body.includes(`<@${S.me.id}>`));
    const el = h('div.msg' + (compact ? '' : '.head') + (m.reply && !compact ? '.has-reply' : '') + (m.nonce ? '.pending' : '') + (mentioned ? '.mention' : ''), { dataset: { id: m.id || '' } });
    const content = h('div.content', { style: { minWidth: 0 } });
    if (compact) {
      el.append(h('div.gutter', null, h('span.stamp', { title: stampOf(t) }, timeOf(t))));
    } else {
      const av = avatar(m.author, 40);
      av.onclick = (e) => profileCard(av, m.author);
      el.append(h('div.gutter', null, av));
      if (m.reply) content.append(replyRef(m.reply));
      content.append(h('div.msg-meta', null,
        h('span.author', { style: { color: u.color }, onclick: (e) => profileCard(e.currentTarget, m.author) }, u.display),
        h('time', { title: new Date(t).toLocaleString() }, stampOf(t))));
    }
    content.append(bodyEl(m));
    if (m.att && m.att.length) content.append(attsEl(m.att));
    if (m.reactions && m.reactions.length) content.append(reactsEl(m));
    el.append(content);
    if (!m.nonce) el.append(toolsEl(m, mine));
    return el;
  }

  function replyRef(r) {
    if (r.gone) return h('div.reply-ref', null, h('span', { style: { fontStyle: 'italic' } }, 'Deleted message'));
    return h('div.reply-ref', { onclick: () => flashTo(r.id) },
      avatar(r.author, 16), h('b', { style: { color: user(r.author).color } }, displayName(r.author)),
      h('span', null, r.body ? plain(r.body) : (r.att ? 'Click to see attachment' : '')));
  }

  function bodyEl(m) {
    if (!m.body) return h('div.body', { style: { display: 'none' } });
    const imgOnly = /^https?:\/\/\S+\.(gif|png|jpe?g|webp)(\?\S*)?$/i.test(m.body.trim());
    const el = h('div.body' + (isJumbo(m.body) ? '.jumbo' : ''));
    if (imgOnly) {
      const src = m.body.trim();
      el.append(h('div.att-media', { style: { maxWidth: '360px' }, onclick: () => lightbox(src) }, h('img', { src, loading: 'lazy', referrerpolicy: 'no-referrer', alt: '', onload: () => keepPinned() })));
    } else {
      el.innerHTML = render(m.body);
      if (m.edited) el.append(h('span.edited', { title: 'Edited ' + new Date(m.edited).toLocaleString() }, '(edited)'));
    }
    el.addEventListener('click', (e) => {
      const sp = e.target.closest('.spoiler');
      if (sp) sp.classList.add('shown');
      const me = e.target.closest('.ment');
      if (me) profileCard(me, me.dataset.uid, 'bottom-start');
    });
    return el;
  }

  function fit(w, hgt, maxW = 420, maxH = 320) {
    if (!w || !hgt) return { width: maxW + 'px', height: Math.round(maxW * 0.6) + 'px' };
    const s = Math.min(1, maxW / w, maxH / hgt);
    return { width: Math.round(w * s) + 'px', height: Math.round(hgt * s) + 'px' };
  }

  function attsEl(att) {
    const box = h('div.atts');
    for (const a of att) {
      if (a.type === 'gif') {
        const media = a.mp4
          ? h('video', { src: a.mp4, autoplay: true, loop: true, muted: true, playsInline: true, poster: a.url })
          : h('img', { src: a.url, alt: a.title || 'GIF', loading: 'lazy' });
        box.append(h('div.att-media.att-gif', { style: fit(a.w, a.h, 360, 300), title: a.title }, media, h('span.src', null, (a.src || 'gif').toUpperCase())));
        continue;
      }
      const url = fileUrl(a.id, a.name);
      if (a.mime.startsWith('image/')) {
        box.append(h('div.att-media', { style: fit(a.w, a.h), onclick: () => lightbox(url, 'image', a.name) }, h('img', { src: url, alt: a.name, loading: 'lazy' })));
      } else if (a.mime.startsWith('video/')) {
        box.append(h('div.att-video', null, h('video', { src: url, controls: true, preload: 'metadata', style: fit(a.w, a.h, 420, 340) })));
      } else if (a.mime.startsWith('audio/')) {
        box.append(h('div.att-file', null, icon('voice'), h('div.meta', null, h('a', { href: url, target: '_blank' }, a.name), h('audio', { src: url, controls: true, preload: 'none', style: { width: '100%', marginTop: '6px', height: '32px' } }))));
      } else {
        box.append(h('div.att-file', null, icon('file'), h('div.meta', null, h('a', { href: url, download: a.name }, a.name), h('span', null, bytes(a.size)))));
      }
    }
    return box;
  }

  function reactsEl(m) {
    const box = h('div.reacts');
    for (const r of m.reactions) {
      const mine = r.users.includes(S.me.id);
      const names = r.users.slice(0, 6).map(displayName).join(', ') + (r.users.length > 6 ? ` and ${r.users.length - 6} more` : '');
      box.append(h('button.react' + (mine ? '.mine' : ''), { dataset: { e: r.e, n: r.users.length }, title: `${names} reacted with ${r.e.startsWith('<') ? r.e.split(':')[1] : r.e}`, onclick: () => react(m, r.e) }, emojiGlyph(r.e), h('span.n', null, r.users.length)));
    }
    const add = h('button.react.add', { title: 'Add reaction', onclick: () => openPicker(add, { emojiOnly: true, place: 'top-start', onEmoji: (v) => react(m, v) }) }, icon('smile', 'sm'));
    box.append(add);
    return box;
  }

  function toolsEl(m, mine) {
    const owner = server && server.owner === S.me.id;
    const quick = (recentEmoji().length ? recentEmoji() : ['👍', '😂', '🔥']).filter(v => !v.startsWith('<')).slice(0, 3);
    const tools = h('div.msg-tools');
    for (const q of quick) tools.append(h('button.quick', { title: 'React ' + q, onclick: () => react(m, q) }, q));
    const addBtn = h('button', { title: 'Add reaction', onclick: () => openPicker(addBtn, { emojiOnly: true, place: 'left-start', onEmoji: (v) => react(m, v) }) }, icon('smile', 'sm'));
    tools.append(addBtn);
    tools.append(h('button', { title: 'Reply', onclick: () => comp.setReply(m) }, icon('reply', 'sm')));
    if (mine && m.kind === 'msg') tools.append(h('button', { title: 'Edit', onclick: () => startEdit(m) }, icon('edit', 'sm')));
    const more = h('button', {
      title: 'More', onclick: () => menu(more, [
        { label: 'Reply', icon: 'reply', run: () => comp.setReply(m) },
        m.body ? { label: 'Copy text', icon: 'copy', run: () => copyText(decode(m.body)) } : null,
        mine ? { label: 'Edit message', icon: 'edit', run: () => startEdit(m) } : null,
        (mine || owner) ? '-' : null,
        (mine || owner) ? { label: 'Delete message', icon: 'trash', danger: true, run: () => del(m) } : null,
      ], { place: 'left-start' }),
    }, h('span', { style: { fontWeight: 800, letterSpacing: '1px' } }, '···'));
    tools.append(more);
    return tools;
  }

  async function react(m, e) {
    try { await api('PUT', `/messages/${m.id}/reactions`, { emoji: e }); } catch (x) { toast(x.message, true); }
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
      try { await api('PATCH', `/messages/${m.id}`, { body: encode(v, server && server.id) }); done(); }
      catch (x) { toast(x.message, true); }
    };
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); }
    });
    const grow = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
    ta.addEventListener('input', grow);
    const box = h('div.edit-box', null, ta, h('div.hint', null, h('a', { onclick: done }, 'Cancel'), ' · ', h('a', { onclick: save }, 'Save')));
    body.replaceWith(box);
    body.style.display = '';
    el.classList.add('editing');
    grow();
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }

  function flashTo(id) {
    const el = nodes.get(id);
    if (!el) { toast('Scroll up to find it'); return; }
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  }

  let pinned = true;
  function keepPinned() { if (pinned) scroller.scrollTop = scroller.scrollHeight; }

  // ---------- data ----------
  async function load() {
    let c = cache();
    if (c && c.loaded && !c.stale) { computeUnread(); rebuild(); scrollBottom(); markRead(); return; }
    if (!c) { c = { list: [], more: true, loaded: false }; S.msgs.set(chId, c); }
    rebuild();
    try {
      const r = await api('GET', `/channels/${chId}/messages?limit=50`);
      Object.assign(S.users, Object.fromEntries(Object.entries(r.users).filter(([k]) => !S.users[k])));
      c.list = r.messages; c.more = r.more; c.loaded = true; c.stale = false;
      computeUnread();
      rebuild();
      scrollBottom();
      markRead();
    } catch (x) {
      clear(inner);
      inner.append(h('div.loading-older', null, x.message));
    }
  }
  function computeUnread() {
    const read = S.reads[chId] || '';
    const c = cache();
    const first = c.list.find(m => m.id > read && m.author !== S.me.id);
    unreadFrom = read && first && first !== c.list[0] ? first.id : null;
  }
  async function loadOlder() {
    const c = cache();
    if (!c || !c.more || loadingOlder || !c.list.length) return;
    loadingOlder = true;
    try {
      const r = await api('GET', `/channels/${chId}/messages?before=${c.list[0].id}&limit=50`);
      Object.assign(S.users, Object.fromEntries(Object.entries(r.users).filter(([k]) => !S.users[k])));
      c.list = [...r.messages, ...c.list];
      c.more = r.more;
      rebuild(true);
    } catch {}
    loadingOlder = false;
  }

  const markRead = debounce(() => {
    const c = S.channels.get(chId);
    if (!c || !c.last || document.hidden || !atBottom()) return;
    if ((S.reads[chId] || '') >= c.last && !S.dmUnread[chId] && !S.mentions[chId]) return;
    S.reads[chId] = c.last;
    delete S.dmUnread[chId];
    delete S.mentions[chId];
    emit('unread');
    api('POST', `/channels/${chId}/read`, { id: c.last }).catch(() => {});
  }, 400);

  scroller.addEventListener('scroll', () => {
    pinned = atBottom();
    if (pinned) { jump.classList.remove('show'); markRead(); }
    if (scroller.scrollTop < 300) loadOlder();
  }, { passive: true });
  new ResizeObserver(() => keepPinned()).observe(scroller);
  new ResizeObserver(() => keepPinned()).observe(inner);
  const onFocus = () => markRead();
  window.addEventListener('focus', onFocus);
  document.addEventListener('visibilitychange', onFocus);

  // ---------- live events ----------
  subs.push(on('msg', ({ msg, nonce }) => {
    if (msg.ch !== chId) return;
    const c = cache();
    if (!c || !c.loaded) return;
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
    if (wasBottom) { scrollBottom(); markRead(); }
    else if (msg.author !== S.me.id) jump.classList.add('show');
  }));
  subs.push(on('msg.edit', (m) => {
    if (m.ch !== chId) return;
    const old = nodes.get(m.id);
    if (!old || old.classList.contains('editing')) return;
    const el = msgEl(m, !old.classList.contains('head'));
    const before = {};
    old.querySelectorAll('.react[data-e]').forEach(r => { before[r.dataset.e] = +r.dataset.n; });
    el.querySelectorAll('.react[data-e]').forEach(r => {
      const was = before[r.dataset.e];
      if (was === undefined) r.classList.add('pop-in');
      else if (was !== +r.dataset.n) r.classList.add('bump');
    });
    old.replaceWith(el);
    nodes.set(m.id, el);
  }));
  subs.push(on('msg.gone', (m) => { if (m.ch === chId) rebuild(true); }));
  subs.push(on('users', () => rebuild(true)));
  subs.push(on('emojis', () => {}));
  subs.push(on('ready', () => { if (cache() && cache().stale) load(); }));

  load();
  return {
    el: root,
    focus: () => comp.focus(),
    destroy() {
      subs.forEach(u => u());
      comp.destroy();
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    },
    dropFiles: (files) => comp.addFiles(files),
  };

  // ---------- composer ----------
  function composer() {
    const ta = h('textarea', { rows: 1, placeholder: isDm ? `Message @${displayName(other)}` : `Message #${ch.name}`, enterKeyHint: 'send', spellcheck: true });
    ta.value = drafts.get(chId) || '';
    const ctxBar = h('div', { style: { display: 'none' } });
    const tray = h('div.tray', { style: { display: 'none' } });
    const typingEl = h('div.typing');
    let reply = null;
    let files = []; // {file, id?, progress, el, failed}
    let ac = null;  // autocomplete state
    let lastTyping = 0;

    const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, innerHeight * 0.4) + 'px'; };
    const setReply = (m) => {
      reply = m;
      clear(ctxBar);
      if (!m) { ctxBar.style.display = 'none'; return; }
      ctxBar.className = 'compose-ctx';
      ctxBar.style.display = 'flex';
      ctxBar.append(h('span.grow', null, 'Replying to ', h('b', null, displayName(m.author))), h('button', { title: 'Cancel reply', onclick: () => setReply(null) }, icon('x', 'sm')));
      ta.focus();
    };
    const addFiles = (list) => {
      for (const f of list) {
        if (files.length >= 10) { toast('Up to 10 files per message', true); break; }
        if (f.size > 8 * 1024 * 1024) { toast(`${f.name} is over the 8 MB limit`, true); continue; }
        const entry = { file: f, id: null, failed: false };
        const thumb = h('div.thumb');
        if (f.type.startsWith('image/')) thumb.style.backgroundImage = `url(${URL.createObjectURL(f)})`;
        else thumb.append(icon('file'));
        const bar = h('i');
        entry.el = h('div.tray-item', null, thumb, h('div.bar', null, bar), h('div.nm', null, f.name),
          h('button.rm', { title: 'Remove', onclick: () => { files = files.filter(x => x !== entry); entry.el.remove(); if (!files.length) tray.style.display = 'none'; } }, icon('x', 'sm')));
        tray.append(entry.el);
        files.push(entry);
        entry.promise = upload(f, (p) => { bar.style.width = (p * 100) + '%'; })
          .then(r => { entry.id = r.id; bar.parentElement.remove(); })
          .catch(x => { entry.failed = true; toast(x.message, true); entry.el.remove(); files = files.filter(y => y !== entry); if (!files.length) tray.style.display = 'none'; });
      }
      tray.style.display = files.length ? 'flex' : 'none';
      ta.focus();
    };

    async function send(extra = {}) {
      const text = ta.value.trim();
      if (!text && !files.length && !extra.gif) return;
      if (/^\/shrug\b/.test(text)) ta.value = text.replace(/^\/shrug/, '') + ' ¯\\\\\\_(ツ)\\_/¯';
      if (/^\/tableflip\b/.test(text)) ta.value = text.replace(/^\/tableflip/, '') + ' (╯°□°)╯︵ ┻━┻';
      const body = encode(ta.value.trim(), server && server.id);
      const pend = files.slice();
      const nonce = 'n' + Math.random().toString(36).slice(2);
      const replyTo = reply;
      ta.value = '';
      lastTyping = 0;
      drafts.delete(chId);
      grow();
      setReply(null);
      files = [];
      clear(tray); tray.style.display = 'none';
      closeAc();
      // optimistic row (text only; attachments show once uploaded)
      const c = cache();
      const temp = { nonce, id: '', ch: chId, author: S.me.id, body, kind: 'msg', att: [], reactions: [], reply: replyTo ? { id: replyTo.id, author: replyTo.author, body: replyTo.body } : null };
      if (c && c.loaded && (body || extra.gif)) {
        if (extra.gif) temp.att = [{ type: 'gif', ...extra.gif }];
        c.list.push(temp);
        appendNode(temp, c.list[c.list.length - 2]);
        const tn = nodes.get(nonce);
        if (tn) tn.classList.add('enter');
        scrollBottom();
      }
      try {
        await Promise.all(pend.map(p => p.promise));
        const ids = pend.filter(p => p.id).map(p => p.id);
        if (!body && !ids.length && !extra.gif) return;
        await api('POST', `/channels/${chId}/messages`, { body, files: ids, gif: extra.gif, reply: replyTo && replyTo.id, nonce });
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
      const who = m ? [...m.keys()].filter(u => u !== S.me.id) : [];
      typingEl.classList.toggle('show', who.length > 0);
      if (!who.length) return;
      clear(typingEl);
      const names = who.map(displayName);
      const text = names.length === 1 ? [h('b', null, names[0]), ' is typing']
        : names.length === 2 ? [h('b', null, names[0]), ' and ', h('b', null, names[1]), ' are typing']
        : names.length === 3 ? [h('b', null, names[0]), ', ', h('b', null, names[1]), ' and ', h('b', null, names[2]), ' are typing'] : ['Several people are typing'];
      typingEl.append(h('span.dots', null, h('i'), h('i'), h('i')), h('span', null, text));
    };
    const unsubTyping = on('typing', (c) => { if (c === chId) renderTyping(); });
    renderTyping();

    // ---------- autocomplete ----------
    const acBox = h('div.ac.scroll', { style: { display: 'none' } });
    function closeAc() { ac = null; acBox.style.display = 'none'; }
    function checkAc() {
      const pos = ta.selectionStart;
      const before = ta.value.slice(0, pos);
      const m = /(^|\s)([:@])([\w.+-]{0,32})$/.exec(before);
      if (!m || (m[2] === ':' && m[3].length < 2)) return closeAc();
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
      } else {
        const pool = isDm ? dm.users : server.members;
        items = pool.map(user).filter(u => u.name.includes(q) || (u.display || '').toLowerCase().includes(q)).slice(0, 8)
          .map(u => ({ glyph: avatar(u.id, 22), label: u.display, dim: '@' + u.name, insert: `@${u.name} ` }));
      }
      if (!items.length) return closeAc();
      ac = { items, sel: 0, start: pos - m[3].length - 1, end: pos, kind: m[2] };
      drawAc();
    }
    function drawAc() {
      clear(acBox);
      acBox.style.display = 'block';
      acBox.append(h('div.ac-title', null, ac.kind === ':' ? 'Emoji matching ' : 'Members matching ', h('b', null, ta.value.slice(ac.start, ac.end))));
      ac.items.forEach((it, i) => {
        acBox.append(h('div.ac-item' + (i === ac.sel ? '.sel' : ''), { onmousedown: (e) => { e.preventDefault(); ac.sel = i; acceptAc(); } },
          h('span.glyph', null, it.glyph), h('span', null, it.label), it.dim ? h('span.dim', null, it.dim) : null));
      });
    }
    function acceptAc() {
      const it = ac.items[ac.sel];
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
        if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); acceptAc(); return; }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAc(); return; }
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !(matchMedia('(pointer: coarse)').matches)) { e.preventDefault(); send(); return; }
      if (e.key === 'Escape' && reply) { e.preventDefault(); setReply(null); return; }
      if (e.key === 'ArrowUp' && !ta.value) {
        const c = cache();
        const last = c && [...c.list].reverse().find(m => m.author === S.me.id && m.kind === 'msg' && m.id);
        if (last) { e.preventDefault(); startEdit(last); }
      }
    });
    ta.addEventListener('input', () => {
      grow();
      drafts.set(chId, ta.value);
      checkAc();
      if (ta.value && Date.now() - lastTyping > 4000) { lastTyping = Date.now(); socketRef && socketRef.send({ t: 'typing', ch: chId }); }
    });
    ta.addEventListener('click', checkAc);
    ta.addEventListener('blur', () => setTimeout(closeAc, 120));
    ta.addEventListener('paste', (e) => {
      const fl = [...(e.clipboardData.files || [])];
      if (fl.length) { e.preventDefault(); addFiles(fl); }
    });

    const attachBtn = h('button.icon-btn', { title: 'Upload a file', onclick: async () => addFiles(await pickFile('', true)) }, icon('clip'));
    const gifBtn = h('button.icon-btn.gif-btn', { title: 'GIFs', onclick: () => openPicker(gifBtn, { tab: 'gif', onEmoji: insertEmoji, onGif: (g) => send({ gif: g }) }) }, h('span', null, 'GIF'));
    const emoBtn = h('button.icon-btn', { title: 'Emoji', onclick: () => openPicker(emoBtn, { tab: 'emoji', onEmoji: insertEmoji, onGif: (g) => send({ gif: g }) }) }, icon('smile'));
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

    const box = h('div.compose-box', null, acBox, ctxBar, tray, h('div.compose-bar', null, attachBtn, ta, gifBtn, emoBtn, h('button.icon-btn.send-btn', { title: 'Send', onclick: () => send() }, icon('send'))));
    const el = h('div.composer', null, box, typingEl);
    loadEmoji();
    requestAnimationFrame(grow);
    return {
      el, setReply, addFiles,
      focus: () => { if (matchMedia('(pointer: fine)').matches) ta.focus(); },
      destroy: () => unsubTyping(),
    };
  }
}
