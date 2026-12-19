// Dialogs: servers, invites, channels, emoji, settings.
import { h, icon, clear, toast, copyText, initials } from './util.js';
import { api, upload, fileUrl, emojiUrl, setToken } from './api.js';
import { S, user, displayName, emit, apply, pref, dmTitle, isRequest } from './state.js';
import { modal, formModal, confirmModal, avatar, pickFile } from './ui.js';
import { call, switchMic, switchSpeaker, getMicLevel } from './voice.js';

const COLORS = ['#c2410c', '#0f766e', '#4d7c0f', '#1d4ed8', '#9333ea', '#be123c', '#a16207', '#0e7490', '#7c2d12', '#15803d', '#6d28d9', '#b45309'];

function imageUploader(current, round, label) {
  let fileId = current;
  const pic = h('div.pic' + (round ? '.round-pic' : ''), { title: 'Upload image' });
  const show = (src) => { clear(pic); src ? pic.append(h('img', { src })) : pic.append(icon('upload')); };
  show(current ? fileUrl(current) : null);
  pic.onclick = async () => {
    const [f] = await pickFile('image/png,image/jpeg,image/gif,image/webp');
    if (!f) return;
    if (f.size > 8 * 1024 * 1024) return toast('Images are capped at 8 MB', true);
    show(URL.createObjectURL(f));
    try { fileId = (await upload(f)).id; } catch (x) { toast(x.message, true); show(current ? fileUrl(current) : null); }
  };
  const el = h('div.uploader', null, pic, h('div', null, h('b', { style: { display: 'block', fontSize: '14px', marginBottom: '2px' } }, label), 
    current ? h('button.btn.link', { type: 'button', style: { padding: 0, height: 'auto', marginTop: '6px' }, onclick: () => { fileId = null; show(null); } }, 'Remove') : null));
  return { el, get: () => fileId };
}

export function createServer(navigate) {
  const name = h('input.input', { name: 'name', maxLength: 40, value: '', required: true });
  const up = imageUploader(null, false, 'Server icon');
  formModal({
    title: 'Create a server',
    fields: [up.el, h('label.field', null, h('span', null, 'Server name'), name)],
    cta: 'Create server',
    submit: async (f, close) => {
      const s = await api('POST', '/servers', { name: name.value, icon: up.get() });
      apply({ t: 'server', server: s });
      close();
      navigate(`/s/${s.id}`);
    },
  });
}

export function parseInvite(v) {
  v = v.trim();
  const m = /(?:invite\/)?([A-Za-z0-9]{6,12})\/?$/.exec(v);
  return m ? m[1] : null;
}

export function joinServer(navigate) {
  const input = h('input.input', { placeholder: `${location.host}/invite/hTKzmak2`, required: true, autocapitalize: 'off', spellcheck: false });
  formModal({
    title: 'Join a server',
    fields: h('label.field', null, h('span', null, 'Invite link'), input),
    cta: 'Join',
    submit: async (f, close) => {
      const code = parseInvite(input.value);
      if (!code) throw new Error('That doesn\'t look like an invite link');
      const s = await api('POST', '/invites/' + code);
      if (!S.servers.has(s.id)) apply({ t: 'server', server: s });
      close();
      navigate(`/s/${s.id}`);
    },
  });
}

export async function invite(s) {
  let code;
  try { code = (await api('POST', `/servers/${s.id}/invites`)).code; } catch (x) { return toast(x.message, true); }
  const link = `${location.origin}/invite/${code}`;
  modal((close) => {
    const inp = h('input.input', { value: link, readOnly: true, onfocus: (e) => e.target.select() });
    return h('div', null,
      h('div.modal-body', null, h('h2', null, `Invite to ${s.name}`), 
        h('div.invite-row', null, inp, h('button.btn.primary', { onclick: () => copyText(link) }, 'Copy'))),
      h('div.modal-foot', null, navigator.share ? h('button.btn.link.left', { onclick: () => navigator.share({ title: s.name, url: link }).catch(() => {}) }, 'Share…') : null, h('button.btn', { onclick: close }, 'Done')));
  });
}

export function createChannel(s, kind = 'text', navigate) {
  const name = h('input.input', { name: 'name', maxLength: 40, placeholder: kind === 'text' ? 'new-channel' : 'Hangout', required: true });
  const choice = h('div.choice', null,
    h('label', null, h('input', { type: 'radio', name: 'kind', value: 'text', checked: kind === 'text' }), icon('hash'), 'Text'),
    h('label', null, h('input', { type: 'radio', name: 'kind', value: 'voice', checked: kind === 'voice' }), icon('voice'), 'Voice'));
  formModal({
    title: 'Create a channel',
    fields: [choice, h('label.field', null, h('span', null, 'Channel name'), name)],
    cta: 'Create',
    submit: async (f, close) => {
      const k = f.querySelector('input[name=kind]:checked').value;
      const c = await api('POST', `/servers/${s.id}/channels`, { name: name.value, kind: k });
      apply({ t: 'channel', channel: c });
      close();
      if (k === 'text') navigate(`/s/${s.id}/${c.id}`);
    },
  });
}

export function channelSettings(c) {
  const name = h('input.input', { value: c.name, maxLength: 40, required: true });
  const topic = h('textarea.input', { maxLength: 200, rows: 2, placeholder: '' }, c.topic || '');
  const close = formModal({
    title: c.kind === 'voice' ? 'Voice channel' : `#${c.name}`,
    fields: [h('label.field', null, h('span', null, 'Name'), name), c.kind === 'text' ? h('label.field', null, h('span', null, 'Topic'), topic) : null],
    extra: h('button.btn.link.left', { type: 'button', style: { color: 'var(--danger)' }, onclick: () => {
      close();
      confirmModal('Delete channel', `Delete ${c.kind === 'text' ? '#' : ''}${c.name}? Its messages go with it.`, 'Delete channel', () => api('DELETE', `/channels/${c.id}`));
    } }, 'Delete channel'),
    submit: async (f, cl) => { await api('PATCH', `/channels/${c.id}`, { name: name.value, topic: topic.value }); cl(); },
  });
}

export function deleteServer(s, navigate) {
  const conf = h('input.input', { placeholder: s.name });
  formModal({
    title: `Delete ${s.name}`,
    lead: 'Type the server name to confirm.',
    fields: h('label.field', null, h('span', null, 'Server name'), conf),
    cta: 'Delete server',
    danger: true,
    submit: async (f, close) => {
      if (conf.value.trim() !== s.name) throw new Error('Name doesn\'t match');
      await api('DELETE', `/servers/${s.id}`);
      close();
      navigate('/');
    },
  });
}

export function leaveServer(s, navigate) {
  confirmModal(`Leave ${s.name}`, null, 'Leave server', async () => {
    await api('POST', `/servers/${s.id}/leave`);
    navigate('/');
  });
}

export function newDm(openDm) {
  const input = h('input.input', { placeholder: 'username', required: true, autocapitalize: 'off', spellcheck: false });
  formModal({
    title: 'New message',
    fields: h('label.field', null, h('span', null, 'Username'), input),
    cta: 'Message',
    submit: async (f, close) => { await startDmByName(input.value, openDm, true); close(); },
  });
}
export async function startDmByName(name, openDm, throwErr) {
  try {
    const u = await api('GET', '/users/' + encodeURIComponent(name.trim().replace(/^@/, '').toLowerCase()));
    S.users[u.id] = S.users[u.id] || u;
    await openDm(u.id);
  } catch (x) {
    if (throwErr) throw x;
    toast(x.message, true);
  }
}

// ---------- server settings ----------
export function serverSettings(s, navigate, start = 'overview') {
  const owner = s.owner === S.me.id;
  let tab = owner ? start : 'emoji';
  modal((close) => {
    const nav = h('nav');
    const pane = h('div.pane');
    const tabs = [
      owner && ['overview', 'Overview'],
      ['emoji', 'Emoji'],
      owner && ['members', 'Members'],
    ].filter(Boolean);
    const draw = () => {
      if (!nav.childElementCount) {
        for (const [k, label] of tabs) nav.append(h('button', { dataset: { tab: k }, onclick: () => { tab = k; draw(); } }, label));
        if (owner) nav.append(h('button.danger', { onclick: () => { close(); deleteServer(s, navigate); } }, 'Delete server'));
      }
      nav.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
      clear(pane);
      const inner = tab === 'overview' ? overview() : tab === 'emoji' ? emojiManager() : membersPane();
      inner.classList.add('view-enter');
      pane.append(inner);
    };
    const overview = () => {
      const up = imageUploader(s.icon, false, 'Server icon');
      const name = h('input.input', { value: s.name, maxLength: 40 });
      const err = h('div.err');
      return h('div', null, h('h2', null, 'Overview'), up.el, h('label.field', null, h('span', null, 'Server name'), name), err,
        h('button.btn.primary', { onclick: async () => {
          try { await api('PATCH', `/servers/${s.id}`, { name: name.value, icon: up.get() }); toast('Saved'); s = S.servers.get(s.id) || s; }
          catch (x) { err.textContent = x.message; }
        } }, 'Save changes'));
    };
    const emojiManager = () => {
      const wrap = h('div');
      const live = () => S.servers.get(s.id) || s;
      let file = null;
      const prev = h('div.prev', { title: 'Pick an image' }, icon('upload'));
      const name = h('input.input', { placeholder: 'emoji_name', maxLength: 32, style: { height: '40px' } });
      const err = h('div.err');
      prev.onclick = async () => {
        const [f] = await pickFile('image/png,image/gif,image/webp,image/jpeg');
        if (!f) return;
        if (f.size > 512 * 1024) { err.textContent = 'Emoji images are capped at 512 KB'; return; }
        file = f;
        clear(prev); prev.append(h('img', { src: URL.createObjectURL(f) }));
        if (!name.value) name.value = f.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 32);
        name.focus();
      };
      const addBtn = h('button.btn.primary', { onclick: async () => {
        err.textContent = '';
        if (!file) { err.textContent = 'Pick an image first'; return; }
        addBtn.disabled = true;
        try {
          const up = await upload(file);
          await api('POST', `/servers/${s.id}/emojis`, { name: name.value, file: up.id });
          file = null; name.value = ''; clear(prev); prev.append(icon('upload'));
          setTimeout(drawList, 50);
        } catch (x) { err.textContent = x.message; }
        addBtn.disabled = false;
      } }, 'Upload');
      const list = h('div.emoji-admin');
      const count = h('p.lead', { style: { margin: '14px 0 0' } });
      const drawList = () => {
        clear(list);
        const es = live().emojis;
        count.textContent = `${es.length} / 200`;
        for (const e of es) {
          const canDel = e.creator === S.me.id || owner;
          list.append(h('div.e', { title: `:${e.name}: by ${displayName(e.creator)}` }, h('img', { src: emojiUrl(e.id), loading: 'lazy' }), h('span', null, `:${e.name}:`),
            canDel ? h('button', { title: 'Delete', onclick: async () => { try { await api('DELETE', `/emojis/${e.id}`); setTimeout(drawList, 50); } catch (x) { toast(x.message, true); } } }, icon('x', 'sm')) : null));
        }
      };
      drawList();
      wrap.append(h('h2', null, 'Emoji'), 
        h('div.emoji-add', null, prev, h('label.field', { style: { flex: 1, margin: 0 } }, h('span', null, 'Name'), name), addBtn), err, count, list);
      return wrap;
    };
    const membersPane = () => {
      const wrap = h('div', null, h('h2', null, 'Members'));
      for (const uid of live().members) {
        const u = user(uid);
        wrap.append(h('div.member', { style: { cursor: 'default' } }, avatar(uid, 32), h('span.who', null, h('b', null, u.display), h('span', null, '@' + u.name)),
          uid !== S.me.id ? h('button.btn', { style: { height: '30px', fontSize: '13px' }, onclick: () => confirmModal(`Kick ${u.display}`, null, 'Kick', async () => { await api('POST', `/servers/${s.id}/kick`, { uid }); }) }, 'Kick') : h('span', { style: { fontSize: '12px', color: 'var(--text-3)' } }, 'Owner')));
      }
      return wrap;
    };
    const live = () => S.servers.get(s.id) || s;
    draw();
    return h('div', null, h('div.settings', null, nav, pane), h('div.modal-foot', { style: { borderTop: '1px solid var(--line-soft)' } }, h('button.btn', { onclick: close }, 'Done')));
  }, { wide: true });
}

// ---------- user settings ----------
export function userSettings(start = 'profile') {
  let tab = start;
  let meterT = null, testStream = null;
  const stopTest = () => { clearInterval(meterT); if (testStream) testStream.getTracks().forEach(t => t.stop()); testStream = null; };
  modal((close) => {
    const nav = h('nav');
    const pane = h('div.pane');
    const draw = () => {
      stopTest();
      if (!nav.childElementCount) {
        for (const [k, label] of [['profile', 'Profile'], ['account', 'Account'], ['privacy', 'Privacy & safety'], ['notify', 'Notifications'], ['voice', 'Voice & video'], ['look', 'Appearance'], ['advanced', 'Advanced']]) {
          nav.append(h('button', { dataset: { tab: k }, onclick: () => { tab = k; draw(); } }, label));
        }
        nav.append(h('button.danger', { onclick: logout }, 'Log out'));
      }
      nav.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
      clear(pane);
      const inner = { profile, voice, look, account, privacy, notify, advanced }[tab]();
      inner.classList.add('view-enter');
      pane.append(inner);
    };
    const profile = () => {
      const me = S.me;
      const up = imageUploader(me.avatar, true, 'Profile photo');
      const display = h('input.input', { value: me.display, maxLength: 32 });
      const status = h('input.input', { value: me.status || '', maxLength: 80, placeholder: '' });
      const bio = h('textarea.input', { maxLength: 300, rows: 3, placeholder: '' }, me.bio || '');
      let color = me.color;
      const sw = h('div.swatches');
      const drawSw = () => { if (!sw.childElementCount) for (const c of COLORS) sw.append(h('button', { type: 'button', style: { background: c }, dataset: { c }, title: c, onclick: () => { color = c; drawSw(); } })); sw.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.c === color)); };
      drawSw();
      const err = h('div.err');
      return h('div', null, h('h2', null, 'Profile'), up.el,
        h('label.field', null, h('span', null, 'Display name'), display),
        h('label.field', null, h('span', null, 'Status'), status),
        h('label.field', null, h('span', null, 'About me'), bio),
        h('div.field', null, h('span', null, 'Name color'), sw), err,
        h('button.btn.primary', { onclick: async () => {
          err.textContent = '';
          try { await api('PATCH', '/me', { display: display.value, status: status.value, bio: bio.value, color, avatar: up.get() }); toast('Profile saved'); }
          catch (x) { err.textContent = x.message; }
        } }, 'Save profile'));
    };
    const voice = () => {
      const wrap = h('div', null, h('h2', null, 'Voice & video'));
      const mic = h('select.input.devsel'), spk = h('select.input.devsel'), cam = h('select.input.devsel');
      const bar = h('i');
      (async () => {
        try {
          // labels only show after permission
          testStream = await navigator.mediaDevices.getUserMedia({ audio: localStorage.getItem('suspense.mic') ? { deviceId: localStorage.getItem('suspense.mic') } : true });
          const ac = new AudioContext();
          const an = ac.createAnalyser(); an.fftSize = 512;
          ac.createMediaStreamSource(testStream).connect(an);
          const buf = new Uint8Array(512);
          meterT = setInterval(() => {
            an.getByteTimeDomainData(buf);
            let sum = 0; for (const v of buf) { const x = (v - 128) / 128; sum += x * x; }
            bar.style.width = Math.min(100, Math.sqrt(sum / buf.length) * 400) + '%';
          }, 60);
        } catch {}
        const devs = await navigator.mediaDevices.enumerateDevices();
        const fill = (sel, kind, key) => {
          sel.append(h('option', { value: '' }, 'Default'));
          for (const d of devs.filter(d => d.kind === kind && d.deviceId !== 'default')) sel.append(h('option', { value: d.deviceId, selected: localStorage.getItem(key) === d.deviceId }, d.label || 'Device'));
        };
        fill(mic, 'audioinput', 'suspense.mic');
        fill(spk, 'audiooutput', 'suspense.speaker');
        fill(cam, 'videoinput', 'suspense.cam');
      })();
      mic.onchange = () => { switchMic(mic.value); draw(); };
      spk.onchange = () => switchSpeaker(spk.value);
      cam.onchange = () => localStorage.setItem('suspense.cam', cam.value);
      wrap.append(
        h('label.field', null, h('span', null, 'Microphone'), mic, h('div.meter', null, bar)),
        h('label.field', null, h('span', null, 'Speaker'), spk),
        h('label.field', null, h('span', null, 'Camera'), cam));
      return wrap;
    };
    const look = () => {
      const wrap = h('div', null, h('h2', null, 'Appearance'));
      const themes = ['dark', 'light'];
      const seg = h('div.seg', { style: { '--n': 2, '--i': themes.indexOf(document.documentElement.dataset.theme) } });
      const setTheme = (t) => {
        const root = document.documentElement;
        root.classList.add('theme-anim');
        root.dataset.theme = t;
        localStorage.setItem('suspense.theme', t);
        document.querySelector('meta[name=theme-color]').content = t === 'dark' ? '#111113' : '#f4f4f5';
        seg.style.setProperty('--i', themes.indexOf(t));
        seg.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', themes[i] === t));
        setTimeout(() => root.classList.remove('theme-anim'), 400);
      };
      for (const t of themes) seg.append(h('button' + (document.documentElement.dataset.theme === t ? '.on' : ''), { onclick: () => setTheme(t) }, t === 'dark' ? 'Dark' : 'Light'));
      const perm = 'Notification' in window ? Notification.permission : 'denied';
      wrap.append(h('div.row-set', null, h('span', null, 'Theme'), seg));
      return wrap;
    };
    const notify = () => {
      const wrap = h('div', null, h('h2', null, 'Notifications'));
      const perm = 'Notification' in window ? Notification.permission : 'denied';
      const q = pref('quiet') || { on: false, from: '22:00', to: '07:00' };
      const from = h('input.input.time', { type: 'time', value: q.from || '22:00' });
      const to = h('input.input.time', { type: 'time', value: q.to || '07:00' });
      const saveQ = (patch) => api('PUT', '/prefs', { k: 'quiet', v: { ...(pref('quiet') || { from: '22:00', to: '07:00' }), ...patch } });
      from.onchange = () => saveQ({ from: from.value });
      to.onchange = () => saveQ({ to: to.value });
      wrap.append(
        h('div.row-set', null, h('span', null, 'Desktop notifications'), perm === 'denied' && 'Notification' in window
          ? h('span.dim', null, 'Blocked by browser')
          : toggle(perm === 'granted' && localStorage.getItem('suspense.notify') !== 'off', async (v) => {
            if (v && Notification.permission !== 'granted') { const r = await Notification.requestPermission(); if (r !== 'granted') return false; }
            localStorage.setItem('suspense.notify', v ? 'on' : 'off');
          })),
        h('div.row-set', null, h('span', null, 'Show message text'), toggle(localStorage.getItem('suspense.notifyPreview') !== 'off', (v) => localStorage.setItem('suspense.notifyPreview', v ? 'on' : 'off'))),
        h('div.row-set', null, h('span', null, 'Sounds'), toggle(localStorage.getItem('suspense.sounds') !== 'off', (v) => { v ? localStorage.removeItem('suspense.sounds') : localStorage.setItem('suspense.sounds', 'off'); })),
        h('div.row-set', null, h('span', null, 'Quiet hours'), toggle(!!q.on, (v) => saveQ({ on: v }))),
        h('div.row-set.sub', null, h('span', null, 'From'), h('div.time-range', null, from, h('span.dim', null, 'to'), to)));
      return wrap;
    };
    const privacy = () => {
      const wrap = h('div', null, h('h2', null, 'Privacy & safety'));
      const dmfrom = ['everyone', 'friends'];
      const seg = h('div.seg', { style: { '--n': 2, '--i': pref('dmfrom') === 'friends' ? 1 : 0 } });
      for (const [i, k] of dmfrom.entries()) seg.append(h('button' + ((pref('dmfrom') || 'everyone') === k ? '.on' : ''), { onclick: async () => {
        await api('PUT', '/prefs', { k: 'dmfrom', v: k === 'everyone' ? null : k });
        seg.style.setProperty('--i', i);
        seg.querySelectorAll('button').forEach((b, j) => b.classList.toggle('on', j === i));
      } }, k === 'everyone' ? 'Everyone' : 'Friends'));
      wrap.append(
        h('div.row-set', null, h('span', null, 'Who can message you'), seg),
        h('div.row-set', null, h('span', null, 'Read receipts'), toggle(pref('receipts') !== 'off', (v) => api('PUT', '/prefs', { k: 'receipts', v: v ? null : 'off' }))),
        h('div.row-set', null, h('span', null, 'Show when I\'m typing'), toggle(localStorage.getItem('suspense.silentTyping') !== '1', (v) => localStorage.setItem('suspense.silentTyping', v ? '0' : '1'))),
        h('div.row-set', null, h('span', null, 'Blocked people'), h('button.btn.small', { onclick: () => { close(); localStorage.setItem('suspense.friendsTab', 'blocked'); history.pushState(null, '', '/'); dispatchEvent(new PopStateEvent('popstate')); } }, 'View')));
      return wrap;
    };
    const advanced = () => h('div', null, h('h2', null, 'Advanced'),
      h('div.row-set', null, h('span', null, 'Developer mode'), toggle(localStorage.getItem('suspense.dev') === '1', (v) => localStorage.setItem('suspense.dev', v ? '1' : '0'))),
      h('div.row-set', null, h('span', null, 'Keyboard shortcuts'), h('button.btn.small', { onclick: shortcuts }, 'Show')));
    const account = () => {
      if (S.me.guest) {
        const nm = h('input.input', { autocomplete: 'username', autocapitalize: 'off', spellcheck: false, maxLength: 24 });
        const dn = h('input.input', { maxLength: 32 });
        const pw = h('input.input', { type: 'password', autocomplete: 'new-password' });
        nm.addEventListener('input', () => { nm.value = nm.value.toLowerCase().replace(/[^a-z0-9_.]/g, ''); });
        const err = h('div.err');
        return h('div', null, h('h2', null, 'Save your account'),
          h('label.field', null, h('span', null, 'Username'), nm),
          h('label.field', null, h('span', null, 'Display name'), dn),
          h('label.field', null, h('span', null, 'Password'), pw), err,
          h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
            h('button.btn.primary', { onclick: async () => {
              err.textContent = '';
              try { await api('POST', '/claim', { name: nm.value, display: dn.value, password: pw.value }); localStorage.setItem('suspense.hasAccount', '1'); toast('Account saved'); draw(); }
              catch (x) { err.textContent = x.message; }
            } }, 'Save'),
            h('button.btn.link', { onclick: logout }, 'Sign in instead')));
      }
      const cur = h('input.input', { type: 'password', autocomplete: 'current-password' });
      const nw = h('input.input', { type: 'password', autocomplete: 'new-password', minLength: 8 });
      const err = h('div.err');
      return h('div', null, h('h2', null, 'Account'),
        h('div.field', null, h('span', null, 'Username'), h('div', { style: { fontSize: '15px' } }, '@' + S.me.name)),
        h('h3', { style: { fontSize: '15px', margin: '22px 0 10px' } }, 'Change password'),
        h('label.field', null, h('span', null, 'Current password'), cur),
        h('label.field', null, h('span', null, 'New password'), nw), err,
        h('button.btn.primary', { onclick: async () => {
          err.textContent = '';
          try { await api('PATCH', '/me', { password: cur.value, newPassword: nw.value }); cur.value = nw.value = ''; toast('Password changed'); }
          catch (x) { err.textContent = x.message; }
        } }, 'Change password'));
    };
    draw();
    return h('div', null, h('div.settings', null, nav, pane), h('div.modal-foot', { style: { borderTop: '1px solid var(--line-soft)' } }, h('button.btn', { onclick: close }, 'Done')));
  }, { wide: true, onClose: stopTest });
}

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

export function shortcuts() {
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
  const rows = [[`${mod} K`, 'Quick switcher'], [`${mod} F`, 'Search'], ['Alt ↑ / ↓', 'Previous / next channel'], ['Alt Shift ↑ / ↓', 'Previous / next unread'], ['Esc', 'Mark channel read'], ['↑', 'Edit your last message'], [`${mod} Shift M`, 'Mute'], [`${mod} Shift D`, 'Deafen'], ['Shift Enter', 'New line']];
  modal((close) => h('div', null, h('div.modal-body', null, h('h2', null, 'Keyboard shortcuts'),
    h('div.keys', null, rows.map(([k, l]) => h('div.key-row', null, h('span', null, l), h('kbd', null, k))))),
    h('div.modal-foot', null, h('button.btn.primary', { onclick: close }, 'Done'))));
}

export function quickSwitcher(navigate) {
  modal((close) => {
    const input = h('input.input.qs-input', { placeholder: 'Where to?', spellcheck: false });
    const list = h('div.qs-list');
    let items = [], sel = 0;
    const all = () => {
      const out = [];
      for (const d of S.dms.values()) if (!isRequest(d)) out.push({ label: dmTitle(d), sub: d.group ? 'Group' : '', ic: d.group ? 'users' : 'at', path: '/dm/' + d.id, last: d.last || '' });
      for (const s of S.servers.values()) {
        out.push({ label: s.name, sub: 'Server', ic: 'home', path: '/s/' + s.id, last: '' });
        for (const c of s.channels) out.push({ label: c.name, sub: s.name, ic: c.kind === 'voice' ? 'voice' : c.kind === 'thread' ? 'thread' : 'hash', path: `/s/${s.id}/${c.id}`, last: c.last || '' });
      }
      return out;
    };
    const draw = () => {
      const q = input.value.trim().toLowerCase().replace(/^[#@]/, '');
      items = all().map(x => {
        const n = x.label.toLowerCase();
        const score = !q ? 0 : n.startsWith(q) ? 3 : n.includes(q) ? 2 : [...q].every((ch, i, a) => n.indexOf(ch, i ? n.indexOf(a[i - 1]) + 1 : 0) >= 0) ? 1 : -1;
        return { ...x, score };
      }).filter(x => x.score >= 0).sort((a, b) => b.score - a.score || b.last.localeCompare(a.last)).slice(0, 10);
      sel = Math.min(sel, Math.max(0, items.length - 1));
      clear(list);
      items.forEach((it, i) => list.append(h('button.qs-item' + (i === sel ? '.sel' : ''), { onmouseenter: () => { sel = i; draw(); }, onclick: () => { close(); navigate(it.path); } }, icon(it.ic, 'sm'), h('span', null, it.label), h('span.dim', null, it.sub))));
    };
    input.addEventListener('input', () => { sel = 0; draw(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % Math.max(1, items.length); draw(); }
      if (e.key === 'Enter' && items[sel]) { e.preventDefault(); e.stopPropagation(); close(); setTimeout(() => navigate(items[sel].path), 0); }
    });
    draw();
    return h('div.qs', null, input, list);
  });
}

async function logout() {
  try { await api('POST', '/logout'); } catch {}
  setToken(null);
  location.href = '/login';
}
