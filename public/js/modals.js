// Dialogs: servers, invites, channels, emoji, settings.
import { h, icon, clear, toast, copyText, initials } from './util.js';
import { api, upload, fileUrl, emojiUrl, setToken } from './api.js';
import { S, user, displayName, emit, apply, pref, dmTitle, isRequest } from './state.js';
import { modal, formModal, confirmModal, avatar, pickFile } from './ui.js';
import { call, switchMic, switchSpeaker, getMicLevel, keyLabel, pttKey, refreshInputMode, camFx, camFxPref, setCamFx, CAM_FILTERS, goLivePref, setGoLive } from './voice.js';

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

export { invite, createChannel, channelSettings, serverSettings } from './srv.js';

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

// ---------- user settings ----------
export function userSettings(start = 'profile') {
  let tab = start;
  let meterT = null, testStream = null, stopCam = null;
  const stopTest = () => { clearInterval(meterT); if (testStream) testStream.getTracks().forEach(t => t.stop()); testStream = null; if (stopCam) { stopCam(); stopCam = null; } };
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
        h('div.field', null, h('span', null, 'Name color'), sw),
        (() => {
          const tagged = [...S.servers.values()].filter(x => x.tag);
          if (!tagged.length) return null;
          const cur = me.stag ? me.stag.sid : '';
          const sel = h('select.input.sel', { onchange: () => api('PUT', '/me/tag', { sid: sel.value || null }).then(() => toast('Tag updated')).catch(x => toast(x.message, true)) },
            h('option', { value: '' }, 'None'), tagged.map(x => h('option', { value: x.id, selected: x.id === cur }, `${x.tag} · ${x.name}`)));
          return h('label.field', null, h('span', null, 'Server tag'), sel);
        })(),
        err,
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
      cam.onchange = () => { localStorage.setItem('suspense.cam', cam.value); fxPreview(); };
      wrap.append(
        h('label.field', null, h('span', null, 'Microphone'), mic, h('div.meter', null, bar)),
        h('label.field', null, h('span', null, 'Speaker'), spk));

      // input mode
      const modes = ['vad', 'ptt'];
      let mode = localStorage.getItem('suspense.inputMode') === 'ptt' ? 'ptt' : 'vad';
      const pttBox = h('div.ptt-box');
      const seg = h('div.seg', { style: { '--n': 2, '--i': modes.indexOf(mode) } });
      const drawPtt = () => {
        clear(pttBox);
        pttBox.classList.toggle('open', mode === 'ptt');
        if (mode !== 'ptt') return;
        const keyBtn = h('button.keycap', { type: 'button' }, keyLabel(pttKey()));
        keyBtn.onclick = () => {
          keyBtn.classList.add('rec');
          keyBtn.textContent = 'Press a key';
          const done = (code) => {
            removeEventListener('keydown', kd, true); removeEventListener('mousedown', md, true);
            localStorage.setItem('suspense.pttKey', code);
            keyBtn.classList.remove('rec');
            keyBtn.textContent = keyLabel(code);
            refreshInputMode();
          };
          const kd = (e) => { e.preventDefault(); e.stopPropagation(); if (e.code === 'Escape') { done(pttKey()); return; } done(e.code); };
          const md = (e) => { if (e.button > 2) { e.preventDefault(); done('Mouse' + (e.button + 1)); } };
          addEventListener('keydown', kd, true); addEventListener('mousedown', md, true);
        };
        const delay = h('input', { type: 'range', min: 0, max: 1000, step: 20, value: +(localStorage.getItem('suspense.pttDelay') || 120) });
        const dl = h('span.dim', null, `${delay.value} ms`);
        delay.oninput = () => { localStorage.setItem('suspense.pttDelay', delay.value); dl.textContent = `${delay.value} ms`; };
        pttBox.append(
          h('div.row-set', null, h('span', null, 'Shortcut'), keyBtn),
          h('div.row-set', null, h('span', null, 'Release delay'), h('div.range-row', null, delay, dl)),
          h('div.row-set', null, h('span', null, 'Click sound'), toggle(localStorage.getItem('suspense.pttSound') !== 'off', (v) => localStorage.setItem('suspense.pttSound', v ? 'on' : 'off'))));
      };
      for (const m of modes) seg.append(h('button' + (m === mode ? '.on' : ''), { onclick: () => {
        mode = m;
        localStorage.setItem('suspense.inputMode', m);
        seg.style.setProperty('--i', modes.indexOf(m));
        seg.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', modes[i] === m));
        drawPtt();
        refreshInputMode();
      } }, m === 'vad' ? 'Voice activity' : 'Push to talk'));
      drawPtt();
      wrap.append(h('h3', null, 'Input mode'), seg, pttBox);

      // camera + effects
      const fxv = h('video', { autoplay: true, muted: true, playsInline: true });
      const fxBox = h('div.fx-prev', null, fxv, h('div.fx-off', null, icon('videoOff')));
      let pref = camFxPref();
      let rawPrev = null, fxTrack = null;
      const stopPrev = () => { if (fxTrack && fxTrack !== rawPrev) fxTrack.stop(); if (rawPrev) rawPrev.stop(); rawPrev = fxTrack = null; fxv.srcObject = null; fxBox.classList.remove('live'); };
      const fxPreview = async () => {
        if (!fxBox.isConnected && rawPrev === null && !fxBox.dataset.want) return;
        stopPrev();
        try {
          const id = localStorage.getItem('suspense.cam');
          const st = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 360 }, ...(id ? { deviceId: id } : {}) } });
          rawPrev = st.getVideoTracks()[0];
          fxTrack = await camFx(rawPrev, pref);
          fxv.srcObject = new MediaStream([fxTrack]);
          fxBox.classList.add('live');
        } catch {}
      };
      stopCam = stopPrev;
      const startBtn = h('button.btn', { type: 'button', onclick: () => { fxBox.dataset.want = '1'; startBtn.remove(); fxPreview(); } }, icon('video', 'sm'), 'Test camera');
      const filters = h('div.fx-filters');
      const drawFilters = () => {
        clear(filters);
        for (const k of Object.keys(CAM_FILTERS)) filters.append(h('button.fx' + (pref.filter === k ? '.on' : ''), { type: 'button', onclick: async () => {
          pref = { ...pref, filter: k };
          drawFilters();
          await setCamFx(pref);
          if (rawPrev) { if (fxTrack && fxTrack !== rawPrev) fxTrack.stop(); fxTrack = await camFx(rawPrev, pref); fxv.srcObject = new MediaStream([fxTrack]); }
        } }, h('i', { style: { filter: CAM_FILTERS[k] || 'none' } }), h('span', null, k === 'none' ? 'None' : k[0].toUpperCase() + k.slice(1))));
      };
      drawFilters();
      wrap.append(h('h3', null, 'Video'),
        h('label.field', null, h('span', null, 'Camera'), cam),
        fxBox, startBtn,
        h('div.row-set', null, h('span', null, 'Blur background'), toggle(pref.blur, async (v) => {
          pref = { ...pref, blur: v };
          await setCamFx(pref);
          if (rawPrev) { if (fxTrack && fxTrack !== rawPrev) fxTrack.stop(); fxTrack = await camFx(rawPrev, pref); fxv.srcObject = new MediaStream([fxTrack]); }
        })),
        h('span.label', null, 'Filter'), filters);

      // go live
      const g = goLivePref();
      const set = (patch) => setGoLive({ ...goLivePref(), ...patch });
      wrap.append(h('h3', null, 'Screen share'),
        h('div.row-set', null, h('span', null, 'Resolution'), selectEl([[720, '720p'], [1080, '1080p'], [1440, '1440p'], [0, 'Source']], g.res, (v) => set({ res: +v }))),
        h('div.row-set', null, h('span', null, 'Frame rate'), selectEl([[15, '15 fps'], [30, '30 fps'], [60, '60 fps']], g.fps, (v) => set({ fps: +v }))),
        h('div.row-set', null, h('span', null, 'Share audio'), toggle(g.audio, (v) => set({ audio: v }))));

      // soundboard
      const sb = h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: +(localStorage.getItem('suspense.sbVol') || 0.8) });
      sb.oninput = () => localStorage.setItem('suspense.sbVol', sb.value);
      wrap.append(h('h3', null, 'Soundboard'), h('div.row-set', null, h('span', null, 'Volume'), h('div.range-row', null, sb)));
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

function selectEl(opts, val, onchange) {
  const el = h('select.input.sel', { onchange: () => onchange(el.value) });
  for (const [v, l] of opts) el.append(h('option', { value: String(v), selected: String(v) === String(val) }, l));
  return el;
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
        for (const c of s.channels) out.push({ label: c.name, sub: s.name, ic: c.kind === 'voice' ? 'voice' : c.kind === 'stage' ? 'stage' : c.kind === 'thread' ? 'thread' : 'hash', path: `/s/${s.id}/${c.id}`, last: c.last || '' });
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
