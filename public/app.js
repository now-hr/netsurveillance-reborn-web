'use strict';
const $ = (s, r = document) => r.querySelector(s);
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const k in attrs) {
    const v = attrs[k];
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(e.dataset, v);
    else if (v === true) e.setAttribute(k, '');
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(c));
  return e;
}
async function api(path, body) {
  const o = body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-NVR': '1' }, body: JSON.stringify(body) } : {};
  const r = await fetch(path, o);
  let j; try { j = await r.json(); } catch { j = {}; }
  if (r.status === 401) { location.href = '/login.html'; throw new Error(t('Signed out')); }
  if (!r.ok) throw new Error(j.error ? I18N.err(j) : 'HTTP ' + r.status);
  return j;
}
function toast(msg, cls = '') {
  const t = h('div', { class: cls }, msg); $('#toast').append(t); setTimeout(() => t.remove(), 4500);
}
const today = () => new Date().toLocaleDateString('en-CA');
const pad = n => String(n).padStart(2, '0');
const mmss = s => `${pad(Math.floor(s / 60))}:${pad(Math.floor(s % 60))}`;
const store = { get: (k, d) => { try { const v = localStorage.getItem('nvr.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } }, set: (k, v) => { try { localStorage.setItem('nvr.' + k, JSON.stringify(v)); } catch {} } };

/* ---------- H.264 decode (WebCodecs, Annex-B) ---------- */
function codecFrom(d) {
  for (let i = 0; i + 8 < d.length && i < 600; i++)
    if (d[i] === 0 && d[i + 1] === 0 && d[i + 2] === 1 && (d[i + 3] & 31) === 7)
      return 'avc1.' + [d[i + 4], d[i + 5], d[i + 6]].map(x => x.toString(16).padStart(2, '0')).join('');
  return 'avc1.4d0032';
}
class Dec {
  constructor(cv, onFrame) { this.cv = cv; this.ctx = cv.getContext('2d'); this.onFrame = onFrame; this.d = null; this.n = 0; }
  // returns 1 = accepted, 0 = busy (retry), 2 = skipped (waiting for key frame)
  feed(key, data) {
    if (!this.d) {
      if (!key) return 2;
      this.d = new VideoDecoder({
        output: f => {
          if (this.cv.width !== f.displayWidth || this.cv.height !== f.displayHeight) { this.cv.width = f.displayWidth; this.cv.height = f.displayHeight; }
          this.ctx.drawImage(f, 0, 0); f.close(); this.onFrame && this.onFrame();
        },
        error: e => { console.warn('decoder', e.message); this.d = null; }
      });
      this.d.configure({ codec: codecFrom(data), optimizeForLatency: true, avc: { format: 'annexb' } });
    }
    if (this.d.state !== 'configured') { this.d = null; return 2; }
    if (this.d.decodeQueueSize > 30) return 0;
    try { this.d.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: (this.n++) * 40000, data })); } catch { this.d = null; return 2; }
    return 1;
  }
  reset() { try { if (this.d && this.d.state !== 'closed') this.d.close(); } catch {} this.d = null; }
}
const wsUrl = p => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${p}`;   // HTTPS のページからは wss で(混在コンテンツで止められないように)

/* ---------- RTSP link dialog (for VLC, Frigate, ...) ---------- */
function rtspDialog(chans, startCh) {
  let ch = startCh || (chans[0] && chans[0].id) || 1, via = true, pw = false, relayOk = true;
  const dlg = h('dialog', { class: 'dlg' });
  const mk = () => h('input', { type: 'text', readonly: true, style: 'width:100%', onclick: e => e.target.select(), spellcheck: false });
  const rows = [[t('Main stream'), 0, mk()], [t('Sub stream'), 1, mk()]];
  const cmdOf = u => via && relayOk ? `"C:\\Program Files\\VideoLAN\\VLC\\vlc.exe" --rtsp-tcp "${u}"` : `ffplay -rtsp_transport tcp "${u}"`;
  const note = h('div', { class: 'note', style: 'margin-top:12px' });
  async function refresh() {
    try {
      const res = await Promise.all(rows.map(([, st]) => api(`/api/rtsp?ch=${ch}&sub=${st}&pw=${pw ? 1 : 0}&via=${via ? 'app' : 'nvr'}`)));
      relayOk = res[0].relay; if (!relayOk && via) { via = false; routeSel.value = 'nvr'; return refresh(); }
      rows.forEach(([, , inp], i) => { inp.value = res[i].url; });
      note.textContent = via ? t('Via this app: works in VLC, ffplay and similar players, on this PC while this app is running. The app only passes the video along, it does not decode it, so CPU use is tiny.')
        : t('Direct to the NVR: works in ffmpeg-based tools (ffplay, mpv, Frigate, go2rtc). VLC cannot open this link: the NVR lists an audio track VLC cannot read.');
    } catch (e) { rows.forEach(([, , inp]) => { inp.value = e.message; }); }
  }
  const copy = text => async () => {
    try { await navigator.clipboard.writeText(text()); } catch { const t = h('textarea', { style: 'position:fixed;opacity:0' }, text()); document.body.append(t); t.select(); try { document.execCommand('copy'); } catch {} t.remove(); }
    toast(t('Copied'), 'ok');
  };
  const chSel = h('select', { onchange: e => { ch = +e.target.value; refresh(); } }, chans.map(c => h('option', { value: c.id, selected: c.id === ch }, `${c.id} · ${c.name}`)));
  const routeSel = h('select', { onchange: e => { via = e.target.value === 'app'; refresh(); } }, [['app', N_('Via this app (VLC and others)')], ['nvr', N_('Direct to the NVR (ffmpeg tools, Frigate)')]].map(([v, l]) => h('option', { value: v }, t(l))));
  const warn = h('div', { class: 'note', hidden: true }, t('The password will be visible in these links. Do not paste them anywhere you would not type your password.'));
  const inc = h('input', { type: 'checkbox', onchange: e => { pw = e.target.checked; warn.hidden = !pw; refresh(); } });
  dlg.append(h('h3', { style: 'margin:0 0 12px' }, t('RTSP links')),
    h('div', { class: 'row' }, h('label', {}, t('Camera')), chSel), h('div', { class: 'row' }, h('label', {}, t('Route')), routeSel),
    h('label', { class: 'chk mut', style: 'margin:8px 0' }, inc, ' ' + t('Include my password in the links')), warn,
    ...rows.map(([label, , inp]) => h('div', {}, h('div', { class: 'mut', style: 'margin:10px 0 4px;font-size:12.5px' }, label),
      h('div', { class: 'cprow' }, inp, h('button', { class: 'btn pri', onclick: copy(() => inp.value) }, t('Copy link')), h('button', { class: 'btn', title: t('Copy a ready-to-run command'), onclick: copy(() => cmdOf(inp.value)) }, t('Copy command'))))),
    note, h('p', { class: 'mut', style: 'font-size:12px;margin:10px 0 0' }, t('Replace YOUR_PASSWORD with your NVR password.')),
    h('p', { style: 'text-align:right;margin:14px 0 0' }, h('button', { class: 'btn', onclick: () => dlg.close() }, t('Close'))));
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
  document.body.append(dlg); dlg.showModal(); refresh();
}

/* ---------- Live ---------- */
class Cam {
  constructor(ch, name, onChange, sub = 1) {
    this.ch = ch; this.name = name; this.sub = sub; this.nosig = false; this.onChange = onChange; this.alive = true;
    this.cv = h('canvas', { width: 640, height: 360 });
    this.st = h('div', { class: 'st' }, t('connecting'));
    this.ptz = this.makePtz();
    this.el = h('div', { class: 'cam' }, this.cv, h('div', { class: 'lbl' }, `${ch} · ${name}`), this.st, this.ptz);
    this.dec = new Dec(this.cv, () => { this.last = Date.now(); this.setSig(false); this.status(this.sub ? t('live · sub') : t('live · main'), 'ok'); });
    this.connect();
    this.timer = setInterval(() => { if (this.ws && Date.now() - this.last > 6000) { this.setSig(true); this.status(t('no signal'), 'bad'); } }, 1500);
  }
  setSig(v) { if (this.nosig !== v) { this.nosig = v; this.el.classList.toggle('nosig', v); this.onChange && this.onChange(); } }
  status(t, c = '') { this.st.textContent = t; this.st.className = 'st ' + c; }
  connect() {
    if (!this.alive) return;
    this.last = Date.now(); this.status(t('connecting'));
    const ws = this.ws = new WebSocket(wsUrl(`/ws?ch=${this.ch}&sub=${this.sub}`));
    ws.binaryType = 'arraybuffer';
    ws.onmessage = e => { const u = new Uint8Array(e.data); this.dec.feed(u[0] === 1, u.subarray(1)); };
    ws.onclose = () => { if (this.ws === ws) { this.ws = null; this.dec.reset(); this.status(t('reconnecting'), 'bad'); setTimeout(() => this.connect(), 3000); } };
  }
  drop() { const w = this.ws; this.ws = null; if (w) { w.onclose = null; w.close(); } this.dec.reset(); }
  setSub(s) { if (s === this.sub && this.ws) return; this.sub = s; this.drop(); this.connect(); }
  destroy() { this.alive = false; clearInterval(this.timer); this.drop(); }
  makePtz() {
    const step = () => store.get('ptzStep', 5);
    const send = (cmd, stop) => api('/api/ptz', { ch: this.ch, cmd, stop, step: step() }).catch(e => toast('PTZ: ' + e.message, 'bad'));
    // Press = start moving, release = stop. Stop is queued strictly AFTER the start request has finished,
    // and sent twice, so a quick tap can never leave the camera running.
    const hold = (b, cmd) => {
      let active = false, starting = null;
      const stop = () => {
        if (!active) return;
        active = false; b.classList.remove('on');
        (starting || Promise.resolve()).then(() => send(cmd, true)).then(() => new Promise(r => setTimeout(r, 200))).then(() => send(cmd, true));
      };
      b.addEventListener('pointerdown', e => {
        e.preventDefault(); e.stopPropagation();
        if (active) return;
        active = true; b.classList.add('on');
        try { b.setPointerCapture(e.pointerId); } catch {}
        starting = send(cmd, false);
      });
      for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(t, e => { e.stopPropagation(); stop(); });
      b.addEventListener('contextmenu', e => e.preventDefault());
      b.addEventListener('click', e => e.stopPropagation());
      return b;
    };
    const arrow = (cls, cmd, deg, title) => {
      const b = h('button', { class: 'b ' + cls, title: t(title) });
      b.innerHTML = `<svg viewBox="0 0 24 24" style="transform:rotate(${deg}deg)"><path d="M6 15l6-6 6 6"/></svg>`;
      return hold(b, cmd);
    };
    const pad = h('div', { class: 'pad' },
      arrow('n', 'DirectionUp', 0, N_('Up')), arrow('e', 'DirectionRight', 90, N_('Right')), arrow('s', 'DirectionDown', 180, N_('Down')), arrow('w', 'DirectionLeft', 270, N_('Left')),
      arrow('d ne', 'DirectionRightUp', 45, N_('Up-right')), arrow('d se', 'DirectionRightDown', 135, N_('Down-right')), arrow('d sw', 'DirectionLeftDown', 225, N_('Down-left')), arrow('d nw', 'DirectionLeftUp', 315, N_('Up-left')),
      h('div', { class: 'hub' }, 'PTZ'));
    const lens = (label, plus, minus, tp, tm) => h('div', { class: 'lens' }, hold(h('button', { class: 'b2', title: t(tp) }, '+'), plus), h('small', {}, t(label)), hold(h('button', { class: 'b2', title: t(tm) }, '−'), minus));
    const spd = h('input', { type: 'range', min: 1, max: 8, value: step(), oninput: e => store.set('ptzStep', +e.target.value) });
    const panel = h('div', { class: 'panel' },
      h('div', { class: 'row1' }, pad, lens(N_('Zoom'), 'ZoomTile', 'ZoomWide', N_('Zoom in'), N_('Zoom out')), lens(N_('Focus'), 'FocusFar', 'FocusNear', N_('Focus far'), N_('Focus near'))),
      h('label', { class: 'spd' }, t('Speed'), spd));
    const root = h('div', { class: 'ptz' + (store.get('ptzMin', false) ? ' min' : ''), onclick: e => e.stopPropagation() });
    const tog = h('button', { class: 'tog', title: t('Show / hide PTZ controls'), onclick: e => { e.stopPropagation(); store.set('ptzMin', root.classList.toggle('min')); } });
    tog.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/></svg>';
    root.append(tog, panel);
    return root;
  }
}
async function liveView() {
  let hideEmpty = store.get('hideEmpty', true), single = null, cams = [];
  const grid = h('div', { id: 'liveGrid' }), empty = h('div', { class: 'mut', style: 'position:absolute;inset:0;display:none;align-items:center;justify-content:center;pointer-events:none' }, t('No camera with signal')), wrap = h('div', { id: 'liveWrap' }, grid, empty);
  const cbHide = h('input', { type: 'checkbox', checked: hideEmpty, onchange: e => { hideEmpty = e.target.checked; store.set('hideEmpty', hideEmpty); layout(); } });
  const back = h('button', { class: 'btn', hidden: true, onclick: () => setSingle(null) }, t('← All cameras'));
  const snap = h('button', { class: 'btn', hidden: true, onclick: () => { if (!single) return; single.cv.toBlob(b => { const a = h('a', { href: URL.createObjectURL(b), download: `cam${single.ch}-${Date.now()}.png` }); a.click(); }); } }, t('Snapshot'));
  const full = h('button', { class: 'btn', onclick: () => { document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen(); } }, t('Fullscreen'));
  const MODES = ['auto', 'main', 'sub'], MODE_LABEL = { auto: N_('Auto'), main: N_('Main'), sub: N_('Sub') };
  let quality = store.get('liveQuality', 'auto');                 // default for every camera
  if (!MODES.includes(quality)) quality = 'auto';
  const perCh = store.get('liveQ', {}) || {};                      // per-camera overrides: { channel: 'main' | 'sub' | 'auto' }
  const modeOf = ch => MODES.includes(perCh[ch]) ? perCh[ch] : quality;
  // auto = small stream in the grid, full stream when that one camera is open
  const subFor = (ch, isSingle) => { const m = modeOf(ch); return m === 'main' ? 0 : m === 'sub' ? 1 : (isSingle ? 0 : 1); };
  const tileSels = new Map();
  const qsel = h('select', { title: t('Sets every camera. Main = full quality, uses more bandwidth. Sub = smaller picture, lighter. You can still change a single camera on its tile.'), 'aria-label': t('Stream quality for all cameras'), onchange: e => {
    quality = e.target.value; store.set('liveQuality', quality);
    for (const k of Object.keys(perCh)) delete perCh[k]; store.set('liveQ', perCh);
    tileSels.forEach((s, ch) => { s.value = modeOf(ch); });
    cams.forEach(o => { if (!single || o === single) o.setSub(subFor(o.ch, o === single)); });
  } }, MODES.map(v => h('option', { value: v, selected: v === quality }, v === 'auto' ? t('Auto') : v === 'main' ? t('Main stream') : t('Sub stream'))));
  const bar = h('div', { class: 'bar' }, back, snap, h('label', {}, cbHide, ' ' + t('Hide cameras without signal')), h('span', { class: 'grow' }), h('span', { class: 'mut', id: 'liveInfo' }), h('label', { class: 'mut' }, t('Quality') + ' ', qsel), h('button', { class: 'btn', title: t('Link to open this camera in VLC, Frigate, etc.'), onclick: () => rtspDialog(chans, single ? single.ch : 0) }, t('RTSP link')), full);
  const root = h('div', { class: 'view' }, bar, wrap);
  function layout() {
    const vis = single ? [single] : cams.filter(c => !(hideEmpty && c.nosig));
    cams.forEach(c => { c.el.style.display = vis.includes(c) ? '' : 'none'; });
    const n = Math.max(vis.length, 1), W = wrap.clientWidth - 12, H = wrap.clientHeight - 12, g = 6;
    if (W <= 0 || H <= 0) return;
    let best = { w: 0, cols: 1 };
    for (let cols = 1; cols <= n; cols++) {
      const rows = Math.ceil(n / cols);
      const w = Math.min((W - (cols - 1) * g) / cols, ((H - (rows - 1) * g) / rows) * 16 / 9);
      if (w > best.w) best = { w, cols };
    }
    const tw = Math.floor(best.w), th = Math.floor(best.w * 9 / 16);
    grid.style.gridTemplateColumns = `repeat(${best.cols}, ${tw}px)`;
    grid.style.gridAutoRows = `${th}px`;
    $('#liveInfo', root) && ($('#liveInfo', root).textContent = t('{0}/{1} cameras with signal', vis.filter(c => !c.nosig).length, cams.length));
    empty.style.display = vis.length ? 'none' : 'flex';
  }
  function setSingle(c) {
    single = c; back.hidden = snap.hidden = !c;
    cams.forEach(o => { o.el.classList.toggle('single', o === c); if (c && o !== c) o.drop(); });
    if (c) c.setSub(subFor(c.ch, true)); else cams.forEach(o => o.setSub(subFor(o.ch, false)));
    layout();
  }
  let chans = [];
  try { chans = await api('/api/channels'); } catch (e) { toast(t('Cannot reach NVR: {0}', e.message), 'bad'); }
  if (!('VideoDecoder' in window)) wrap.textContent = t('This browser lacks WebCodecs. Use Edge or Chrome.');
  cams = chans.map(c => new Cam(c.id, c.name, layout, subFor(c.id, false)));
  cams.forEach(c => {
    const s = h('select', { class: 'qsel', title: t('Stream for this camera only. Auto = Sub in the grid, Main when opened.'), 'aria-label': t('Stream for camera {0}', c.ch),
      onclick: e => e.stopPropagation(), ondblclick: e => e.stopPropagation(),
      onchange: e => { const v = e.target.value; if (v === quality) delete perCh[c.ch]; else perCh[c.ch] = v; store.set('liveQ', perCh); c.setSub(subFor(c.ch, single === c)); } },
      MODES.map(v => h('option', { value: v }, t(MODE_LABEL[v]))));
    s.value = modeOf(c.ch); tileSels.set(c.ch, s); c.el.append(s);
  });
  cams.forEach(c => { grid.append(c.el); c.el.addEventListener('click', () => { if (!single) setSingle(c); }); });
  const ro = new ResizeObserver(layout); ro.observe(wrap);
  setTimeout(layout, 0);
  return { el: root, destroy() { ro.disconnect(); cams.forEach(c => c.destroy()); } };
}

/* ---------- Playback ---------- */
const secOf = t => { const [a, b, c] = t.split(' ')[1].split(':'); return +a * 3600 + +b * 60 + +c; };
const hms = (s, withSec = true) => { s = Math.max(0, Math.round(s)); return `${pad(Math.floor(s / 3600) % 24)}:${pad(Math.floor(s / 60) % 60)}${withSec ? ':' + pad(s % 60) : ''}`; };
// One playback stream starting `off` seconds into a recording. Seeking = open a new PB at the new offset
// (the NVR starts streaming from that moment), so a seek costs well under a second.
class PB {
  constructor(cv, clip, cb, off = 0) {
    this.cv = cv; this.clip = clip; this.cb = cb; this.off = off; this.q = []; this.pos = 0; this.base = off; this.basePos = 0; this.mark = null; this.m0 = null; this.fps = 25; this.speed = 1; this.paused = false; this.ended = false; this.alive = true; this.held = false;
    this.dec = new Dec(cv); this.dur = clip.e - clip.s; this.loading = true;   // 最初の映像が来るまで
    const ws = this.ws = new WebSocket(wsUrl(`/wsp?file=${encodeURIComponent(clip.name)}&begin=${encodeURIComponent(clip.begin)}&end=${encodeURIComponent(clip.end)}&from=${Math.floor(off)}`));
    ws.binaryType = 'arraybuffer';
    ws.onmessage = e => {
      if (this.retired) return;
      const u = new Uint8Array(e.data);
      if (u[0] === 2) {
        this.awaiting = false; this.loading = false;
        try {
          const m = JSON.parse(new TextDecoder().decode(u.subarray(1))); if (!this.fpsEst) this.fps = m.fps || 25;   // 見積もった後は見出しの値(25)で戻さない
          // the NVR starts at a key frame near the time we asked for: show the real time
          if (m.t0) { const o = secOf(m.t0) - clip.s; if (o >= 0 && o <= this.dur + 5) this.off = o; }
          this.base = this.off; this.basePos = this.pos;
        } catch {}
        cb.onState && cb.onState('playing'); cb.onFirst && cb.onFirst(); this.tick();
      }
      else if (this.awaiting) return;          // leftovers of the stream we just left
      else if (u[0] === 3) { this.ended = true; }
      // 4 = 次のキーフレームの DVR の時刻。そのコマを出したときに再生位置を直す(コマ数だけだとずれが積もる)
      else if (u[0] === 4) { const o = secOf(new TextDecoder().decode(u.subarray(1))) - clip.s; this.mark = o >= -5 && o <= this.dur + 5 ? o : null; }
      else { const f = { key: u[0] === 1, data: u.subarray(1) }; if (f.key && this.mark != null) { f.at = this.mark; this.mark = null; } this.q.push(f); this.flow(); }
    };
    ws.onclose = () => { this.ended = true; };
    cb.onState && cb.onState('loading');
  }
  // Jump inside this clip without opening a new NVR session (about 0.3 s instead of 1-3 s). false = not possible, open a new one.
  seek(off) {
    if (!this.alive || this.ws.readyState !== 1) return false;
    this.loading = true;
    this.off = off; this.q = []; this.pos = 0; this.base = off; this.basePos = 0; this.mark = null; this.m0 = null; this.ended = false; this.held = false; this.paused = false; this.awaiting = true;
    this.dec.reset(); clearTimeout(this.timer);          // the picture stays on screen until the new one arrives
    try { this.ws.send('s' + Math.max(0, Math.floor(off))); } catch { return false; }
    this.cb.onState && this.cb.onState('loading');
    return true;
  }
  // back-pressure: ask the server to stop sending when we are far ahead, resume when low
  flow() {
    const ahead = this.q.length - this.pos;
    if (!this.held && ahead > 40 * this.fps) { this.held = true; try { this.ws.send('p'); } catch {} }
    else if (this.held && ahead < 15 * this.fps) { this.held = false; try { this.ws.send('r'); } catch {} }
  }
  time() { return this.base + (this.pos - this.basePos) / this.fps; }
  // キーフレームの DVR の時刻で、再生位置と本当のコマの速さを直す。
  // DVR の言う fps(25)と実際のコマ数が違う機種がある(夜の録画で 1 秒に 7 コマほど)。fps のまま出すと 3 倍速ほどで進んでしまう。
  // 時刻は秒までなので、3 秒以上離れた最初のキーフレームからの平均で求める。
  markAt(at) {
    if (!this.m0 || at < this.m0.at) this.m0 = { at, pos: this.pos };
    else { const est = PBSync.estimateFps(this.m0, at, this.pos); if (est) { this.fps = est; this.fpsEst = true; } }
    this.base = at; this.basePos = this.pos;
  }
  // 閉じる予定の再生: 絵を描くのをやめ、届くものは捨てる。受信は止めない('p' で止めた接続は DVR の送り出しをふさぎ、
  // ほかの再生が遅れる)。止めていたら 'r' で戻す。閉じるまでは PB.retiring に入れておき、画面はそのあいだ時刻を動かす操作を受けない
  retire() {
    this.retired = true; this.paused = true; clearTimeout(this.timer); this.dec.reset(); this.q = []; this.pos = 0;
    if (this.held) { this.held = false; try { this.ws.send('r'); } catch {} }
    this.retiredAt = performance.now(); PB.retiring.add(this);
  }
  tick() {
    clearTimeout(this.timer);
    if (!this.alive || this.paused) return;
    let delay = 1000 / (this.fps * this.speed);
    if (this.pos >= this.q.length) {
      if (this.ended) { this.cb.onTime(this.time(), this.dur); this.cb.onEnd && this.cb.onEnd(); return; }
      delay = 40;
    } else {
      // 全カメラの再生: 共通の時計(follow)より先なら待ち、遅れていれば待たずに送る
      if (this.follow) {
        const f = this.q[this.pos], a = PBSync.pace(f.at != null ? f.at : this.time(), this.follow());
        if (a === 'wait') { this.flow(); this.timer = setTimeout(() => this.tick(), 20); return; }
        if (a === 'fast') delay = 0;
      }
      const f = this.q[this.pos], r = this.dec.feed(f.key, f.data);
      if (r === 0) delay = 15; else { if (f.at != null) this.markAt(f.at); this.q[this.pos] = null; this.pos++; }
      this.cb.onTime(this.time(), this.dur);
    }
    this.flow();
    this.timer = setTimeout(() => this.tick(), delay);
  }
  pause(p) { this.paused = p; if (!p) this.tick(); }
  destroy() { PB.retiring.delete(this); this.alive = false; clearTimeout(this.timer); try { this.ws.onclose = null; this.ws.close(); } catch {} this.dec.reset(); }
}

PB.retiring = new Set();   // 閉じる予定でまだ閉じていない再生(DVR の送り出しを食っている)

// Zoomable, scrollable day timeline. Wheel = zoom, drag = pan, click = seek.
function makeTimeline(onSeek) {
  const cv = h('canvas'), tip = h('div', { class: 'tltip' });
  const zoomBy = (f, cx) => { const c = cx == null ? (a + b) / 2 : cx; setView(c - (c - a) * f, c + (b - c) * f); };
  const btn = (t, title, fn) => h('button', { title, onclick: fn }, t);
  const btns = h('div', { class: 'tlbtns' }, btn('−', t('Zoom out'), () => zoomBy(1.6)), btn('+', t('Zoom in'), () => zoomBy(1 / 1.6)), btn(t('Day'), t('Show whole day'), () => setView(0, 86400)), btn('◎', t('Center on playhead'), () => { if (play != null) { const s = b - a; setView(play - s / 2, play + s / 2); } }));
  const el = h('div', { class: 'tlwrap' }, cv, tip, btns);
  let a = 0, b = 86400, clips = [], play = null, raf = 0, drag = null, hover = null;
  const COL = { R: '#3f78e0', M: '#e0a82e', A: '#e0475b', H: '#38b27a' };
  function setView(x, y) {
    const span = Math.min(86400, Math.max(120, y - x));
    x = (x + y) / 2 - span / 2; if (x < 0) x = 0; if (x + span > 86400) x = 86400 - span;
    a = x; b = x + span; schedule();
  }
  function schedule() { if (!raf) raf = requestAnimationFrame(draw); }
  function draw() {
    raf = 0;
    const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const pps = W / (b - a), X = t => (t - a) * pps;
    g.fillStyle = '#10131a'; g.fillRect(0, 24, W, H - 24);
    const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600];
    const step = steps.find(s => s * pps >= 90) || 21600;
    g.font = '11px system-ui'; g.textBaseline = 'top'; g.fillStyle = '#8a91a3'; g.strokeStyle = '#262b38'; g.lineWidth = 1;
    for (let t = Math.ceil(a / step) * step; t <= b; t += step) {
      const x = Math.round(X(t)) + .5;
      g.beginPath(); g.moveTo(x, 18); g.lineTo(x, H); g.stroke();
      g.fillText(hms(t, step < 60), x + 4, 4);
    }
    const y0 = 30, bh = H - 40;
    for (const c of clips) {
      if (c.e < a || c.s > b) continue;
      const x1 = X(Math.max(c.s, a)), x2 = Math.max(X(Math.min(c.e, b)), x1 + 1.5);
      g.fillStyle = COL[c.type] || '#6b7280'; g.fillRect(x1, y0, x2 - x1, bh);
    }
    if (play != null && play >= a && play <= b) {
      const x = Math.round(X(play)) + .5;
      g.strokeStyle = '#ff5a6a'; g.lineWidth = 2; g.beginPath(); g.moveTo(x, 14); g.lineTo(x, H); g.stroke();
      g.fillStyle = '#ff5a6a'; g.beginPath(); g.moveTo(x - 6, 12); g.lineTo(x + 6, 12); g.lineTo(x, 22); g.fill();
    }
    if (hover != null) { const x = Math.round(X(hover)) + .5; g.strokeStyle = '#ffffff55'; g.lineWidth = 1; g.beginPath(); g.moveTo(x, 24); g.lineTo(x, H); g.stroke(); }
  }
  const tAt = e => { const r = cv.getBoundingClientRect(); return a + (e.clientX - r.left) / r.width * (b - a); };
  cv.addEventListener('wheel', e => { e.preventDefault(); zoomBy(e.deltaY > 0 ? 1.25 : 1 / 1.25, tAt(e)); }, { passive: false });
  cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); drag = { x: e.clientX, a, b, moved: 0 }; });
  cv.addEventListener('pointermove', e => {
    const r = cv.getBoundingClientRect();
    if (drag) {
      const dx = e.clientX - drag.x; drag.moved = Math.max(drag.moved, Math.abs(dx));
      if (drag.moved > 4) { const d = -dx / r.width * (drag.b - drag.a); setView(drag.a + d, drag.b + d); cv.style.cursor = 'grabbing'; }
    }
    hover = tAt(e);
    const c = clips.find(c => hover >= c.s && hover <= c.e);
    tip.textContent = hms(hover) + '  ·  ' + (c ? (c.type === 'M' ? t('motion') : c.type === 'A' ? t('alarm') : c.type === 'R' ? t('regular') : c.type) : t('no recording'));
    tip.style.display = 'block'; tip.style.left = Math.min(Math.max(e.clientX - r.left, 60), r.width - 100) + 'px';
    schedule();
  });
  cv.addEventListener('pointerleave', () => { hover = null; tip.style.display = 'none'; schedule(); });
  // 読み込み中は、押しても飛ばない(拡大・ずらしはできる)
  let locked = false;
  cv.addEventListener('pointerup', e => { if (drag && drag.moved <= 4 && !locked) onSeek(tAt(e)); drag = null; cv.style.cursor = ''; });
  new ResizeObserver(schedule).observe(cv);
  return {
    el, view: () => [a, b],
    lock(b) { if (locked === b) return; locked = b; el.classList.toggle('locked', b); },
    setClips(list) { clips = list; if (list.length) { const s = Math.min(...list.map(c => c.s)), e = Math.max(...list.map(c => c.e)); setView(s - 600, Math.max(e + 600, s + 3600)); } else setView(0, 86400); },
    setPlay(sec) { play = sec; if (sec != null && !drag && (sec < a || sec > b)) { const s = b - a; setView(sec - s * 0.25, sec + s * 0.75); } schedule(); }
  };
}

function playbackView() {
  let ch = store.get('pbch', 1), date = today(), clips = [], cur = null, pb = null;
  const chSel = h('select', { onchange: e => { ch = +e.target.value; store.set('pbch', ch); init(); } });
  // ---- calendar: only days that have recordings can be picked ----
  const dayCache = new Map();   // "ch-YYYY-MM" -> Set(day numbers)
  // null は「この機種は録画のある日を返さない(分からない)」。どの日も選べるようにする。
  let noCalendar = false, recRange;   // recRange: ストレージの録画の期間 { from, to }(null = 分からない)
  const emptyDays = new Set();   // 開いてみて録画の無かった日("ch-YYYY-MM-DD")
  // カレンダーに応えない機種は、ストレージの録画の期間の日を「録画あり」とみなす(開いて無かった日は外す)
  const rangeDays = (c, ym) => {
    const [Y, M] = ym.split('-').map(Number), dim = new Date(Y, M, 0).getDate(), set = new Set();
    for (let d = 1; d <= dim; d++) { const ds = `${ym}-${pad(d)}`; if (ds >= recRange.from.slice(0, 10) && ds <= recRange.to.slice(0, 10) && !emptyDays.has(c + '-' + ds)) set.add(d); }
    return set;
  };
  let rangeAskedAt = 0;
  const calCh = () => mode === 'all' ? 'all' : ch;   // カレンダーで見るカメラ
  const monthDays = async (c, ym) => {
    // 全カメラでは、どれかのカメラに録画のある日(カレンダーに応える機種は各台の和)
    if (c === 'all' && !noCalendar) {
      // 1 台目で、機種がカレンダーに応えるかを先に確かめる(応えない機種に全台を同時に聞くと、5 秒の時間切れが重なって 20 秒ほど待つ)
      const list = chans.length ? chans : await chReady;
      if (!list.length) return null;
      const first = await monthDays(list[0].id, ym);
      if (noCalendar) return monthDays('all', ym);
      const sets = [first, ...await Promise.all(list.slice(1).map(x => monthDays(x.id, ym)))];
      if (sets.some(s => !s)) return null;
      return new Set(sets.flatMap(s => [...s]));
    }
    if (noCalendar) {
      // 録画の期間が取れなかったときは、1 分おきに聞き直す(サーバーは次の問い合わせでまた試す)
      if (!recRange && Date.now() - rangeAskedAt > 60e3) { rangeAskedAt = Date.now(); try { recRange = (await api(`/api/days?ch=1&month=${ym}`)).range || null; } catch {} }
      return recRange ? rangeDays(c, ym) : null;
    }
    const k = c + '-' + ym;
    if (!dayCache.has(k)) {
      try {
        const r = await api(`/api/days?ch=${c}&month=${ym}`);
        if (r.unsupported) { noCalendar = true; recRange = r.range || null; rangeAskedAt = Date.now(); return recRange ? rangeDays(c, ym) : null; }
        dayCache.set(k, new Set(r.days));
      } catch { return new Set(); }
    }
    return dayCache.get(k);
  };
  // 表示用の日付(日本語は 2026年12月30日、英語は元の 30 Dec 2026)
  const fmtDate = d => new Date(d + 'T12:00:00').toLocaleDateString(I18N.dateLocale, I18N.lang === 'ja' ? { year: 'numeric', month: 'long', day: 'numeric' } : { day: '2-digit', month: 'short', year: 'numeric' });
  let viewMonth = date.slice(0, 7);
  const cal = h('div', { class: 'cal', hidden: true, onclick: e => e.stopPropagation() });
  const dateLbl = h('span', {}, fmtDate(date));
  const dateBtn = h('button', { class: 'btn datebtn', onclick: e => { e.stopPropagation(); cal.hidden = !cal.hidden; if (!cal.hidden) { viewMonth = date.slice(0, 7); drawCal(); } } },
    h('span', { html: '' }), dateLbl);
  dateBtn.insertAdjacentHTML('afterbegin', '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>');
  const setDate = d => { date = d; dateLbl.textContent = fmtDate(d); cal.hidden = true; load(); };
  async function drawCal() {
    const [Y, M] = viewMonth.split('-').map(Number);
    const days = await monthDays(calCh(), viewMonth);
    const nav = n => { const t = new Date(Y, M - 1 + n, 1); viewMonth = `${t.getFullYear()}-${pad(t.getMonth() + 1)}`; drawCal(); };
    const first = new Date(Y, M - 1, 1).getDay(), dim = new Date(Y, M, 0).getDate();
    const grid = h('div', { class: 'calgrid' }, [N_('Sun'), N_('Mon'), N_('Tue'), N_('Wed'), N_('Thu'), N_('Fri'), N_('Sat')].map(d => h('span', { class: 'dow' }, t(d))));
    for (let i = 0; i < first; i++) grid.append(h('span'));
    for (let d = 1; d <= dim; d++) {
      const ds = `${viewMonth}-${pad(d)}`, has = !!days && days.has(d), pick = days ? has : ds <= today();
      grid.append(h('button', { class: 'day' + (has ? ' has' : !days && pick ? ' pick' : '') + (ds === date ? ' sel' : '') + (ds === today() ? ' today' : ''), disabled: !pick, title: days ? (has ? t('Has recordings') : t('No recordings')) : t('This device does not tell which days have recordings'), onclick: () => setDate(ds) }, d));
    }
    cal.replaceChildren(
      h('div', { class: 'calhead' }, h('button', { class: 'btn', onclick: () => nav(-1) }, '‹'), h('b', {}, new Date(Y, M - 1, 1).toLocaleString(I18N.monthLocale, { month: 'long', year: 'numeric' })), h('button', { class: 'btn', onclick: () => nav(1) }, '›')),
      grid, days && !noCalendar ? h('div', { class: 'callegend' }, h('i'), ' ' + t('has recordings'))
        : days ? h('div', { class: 'callegend' }, h('i'), ' ' + t('recorded period of the disk ({0} – {1})', recRange.from.slice(0, 10), recRange.to.slice(0, 10)))
        : h('div', { class: 'callegend' }, t('This device does not tell which days have recordings')));
  }
  const onDoc = () => { cal.hidden = true; };
  document.addEventListener('click', onDoc);
  // previous / next day that actually has recordings
  async function shift(dir) {
    const d = new Date(date + 'T12:00:00'), now = new Date();
    for (let i = 0; i < 800; i++) {
      d.setDate(d.getDate() + dir);
      if (dir > 0 && d > now) break;
      const set = await monthDays(calCh(), d.toLocaleDateString('en-CA').slice(0, 7));
      if (!set || set.has(d.getDate())) return setDate(d.toLocaleDateString('en-CA'));   // 分からない機種では 1 日ずつ
    }
    toast(noCalendar && !recRange ? t('No later day to show') : dir < 0 ? t('No earlier recordings') : t('No later recordings'));
  }
  // open on today, or the latest day that has recordings
  async function init() {
    const d = new Date();
    for (let m = 0; m < 12; m++) {
      const ym = d.toLocaleDateString('en-CA').slice(0, 7), set = await monthDays(calCh(), ym);
      if (!set) break;   // 分からない機種では今日を開く
      if (set.size) { const last = Math.max(...set); const cand = `${ym}-${pad(last)}`; if (cand <= today()) { date = cand; break; } }
      d.setMonth(d.getMonth() - 1, 1);
    }
    dateLbl.textContent = fmtDate(date);
    load();
  }
  const list = h('div', { class: 'list' });
  const info = h('div', { class: 'mut', style: 'padding:6px 12px' });
  // 1 台 / 全カメラ の切り替え(全カメラは、全部の録画を時刻をそろえて同時に再生する)
  let mode = store.get('pbmode', 'one') === 'all' ? 'all' : 'one';
  const modeBtn = h('button', { class: 'btn', onclick: () => mode === 'one' ? toAll() : setMode('one') });
  const side = h('div', { class: 'side' }, h('div', { class: 'bar', style: 'position:relative' }, chSel, h('button', { class: 'btn', title: t('Previous recorded day'), onclick: () => shift(-1) }, '‹'), dateBtn, h('button', { class: 'btn', title: t('Next recorded day'), onclick: () => shift(1) }, '›'), cal), h('div', { class: 'bar' }, modeBtn), info, list);
  const cv = h('canvas', { width: 1280, height: 720 });
  const grid = h('div', { class: 'pbgrid', hidden: true });
  const stateL = h('span', { class: 'mut' }, t('Click the timeline or a clip'));
  const play_ = h('button', { class: 'btn', onclick: () => togglePause() }, '❚❚');
  const speed = h('select', { onchange: e => { const v = +e.target.value; if (mode === 'all') { clock.rate(v); for (const x of tiles) if (x.pb) x.pb.speed = v; } else if (pb) pb.speed = v; } }, [0.5, 1, 2, 4, 8].map(s => h('option', { value: s, selected: s === 1 }, s + '×')));
  let dragging = false;
  const seek = h('input', { type: 'range', min: 0, max: 1000, value: 0,
    oninput: e => { dragging = true; if (cur) time.textContent = `${mmss(e.target.value / 1000 * (cur.e - cur.s))} / ${mmss(cur.e - cur.s)}`; },
    onchange: e => { dragging = false; if (cur && !busy()) { userAt = performance.now(); playAt(cur, e.target.value / 1000 * (cur.e - cur.s)); } } });
  const time = h('span', { class: 'mut', style: 'min-width:92px' }, '00:00 / 00:00');
  const auto = h('input', { type: 'checkbox', checked: true }), autoL = h('label', { class: 'mut' }, auto, ' ' + t('auto-next'));
  // MP4 のダウンロード: 同時に 1 本だけ(サーバーが全員で 1 本に限る)。始める前に、ほかのダウンロードが無いかを確かめる。
  // 見えない iframe で開く(断られたときに画面が JSON のページに移らないように)
  const dl = h('a', { class: 'btn', style: 'text-decoration:none;color:inherit', hidden: true, onclick: async e => {
    e.preventDefault();
    try {
      const s = await api('/api/download/status');
      if (s.active) { toast(t('Another download is in progress. Wait for it to finish, or stop it.'), 'bad'); return; }
      const href = dlHref(); if (!href) return;
      // 添付として保存されるときは iframe の load は来ない。来たら断られた(429・409・502 など)ので、返ってきた JSON を見せる
      const f = h('iframe', { hidden: true }); document.body.append(f); setTimeout(() => f.remove(), 60e3 * 60);
      f.addEventListener('load', () => {
        let j = {}; try { j = JSON.parse(f.contentDocument.body.textContent); } catch {}
        toast(j.error ? I18N.err(j) : t('Download failed'), 'bad'); f.remove(); pollDl();
      });
      f.src = href;
      toast(t('Download started'), 'ok'); setTimeout(pollDl, 1000);
    } catch (err) { toast(err.message, 'bad'); }
  } }, t('Download MP4'));
  // ダウンロードの時間の範囲(再生している録画の中で)。既定は録画の全部。「今」で再生している位置を入れる
  // 時刻は HH:MM:SS の文字で(type=time はブラウザーの言語で午前・午後の表示になり、秒も入れにくい)
  const tIn = () => h('input', { type: 'text', class: 'dltime', inputmode: 'numeric', maxlength: 8, placeholder: '00:00:00', spellcheck: false });
  const dlFrom = tIn(), dlTo = tIn();
  const nowBtn = inp => h('button', { class: 'btn', title: t('Use the current playback position'), onclick: () => { if (cur && pb) inp.value = hms(cur.s + pb.time()); } }, t('Now'));
  const dlOf = h('span', { class: 'mut' });   // どの録画の範囲か(続けて再生で録画が変わると、範囲はその録画の全部に戻る)
  const dlRange = h('span', { class: 'dlrange', hidden: true }, dlOf, dlFrom, nowBtn(dlFrom), '〜', dlTo, nowBtn(dlTo));
  const inSec = v => { const m = /^(\d\d):(\d\d)(?::(\d\d))?$/.exec(v || ''); return m ? +m[1] * 3600 + +m[2] * 60 + +(m[3] || 0) : null; };
  function dlHref() {
    const c = cur; if (!c) return null;
    // 0 時をまたぐ録画(23:12:30〜00:12:30 など)では、始まりより前の時刻は次の日として数える
    const day = c.begin.slice(0, 10), nextDay = c.end.slice(0, 10) !== day;
    const realEnd = nextDay ? 86400 + secOf(c.end) : secOf(c.end);
    let s = inSec(dlFrom.value), e = inSec(dlTo.value);
    if (nextDay && s != null && s < c.s) s += 86400;
    if (nextDay && e != null && e < c.s) e += 86400;
    if (s == null || e == null || s < c.s || e > realEnd || e <= s) { toast(t('Choose a range inside this recording ({0} – {1}), with the end after the start.', c.begin.slice(11), c.end.slice(11)), 'bad'); return null; }
    const at = v => v >= 86400 ? `${c.end.slice(0, 10)} ${hms(v - 86400)}` : `${day} ${hms(v)}`;
    // 終わりが録画の終わりなら full=1(サーバーは切らずに、録画の最後まで入れる)
    const full = e === realEnd, end = full ? c.end : at(e);
    return `/api/download?file=${encodeURIComponent(c.name)}&begin=${encodeURIComponent(at(s))}&end=${encodeURIComponent(end)}${full ? '&full=1' : ''}`;
  }
  // 進んでいるダウンロード(誰のものでも)と、強制停止のボタン
  const dlStop = h('button', { class: 'btn dng', onclick: async () => {
    if (!confirm(t('Stop the download? What has been received so far is saved as the MP4.'))) return;
    try { await api('/api/download/stop', {}); toast(t('Download stopped')); pollDl(); } catch (err) { toast(err.message, 'bad'); }
  } }, t('Stop download'));
  const dlInfo = h('span', { class: 'mut' }), dlBox = h('span', { class: 'dlbox', hidden: true }, dlInfo, ' ', dlStop);
  async function pollDl() {
    try {
      const s = await api('/api/download/status');
      dlBox.hidden = !s.active;
      if (s.active) dlInfo.textContent = t('Downloading {0}: {1} in {2} s', s.active.file, fsz(s.active.bytes), s.active.sec);
    } catch {}
  }
  const dlTimer = setInterval(pollDl, 3000);
  // 読み込み中は、時刻を動かす操作(タイムライン・一覧・スライダー・←/→)を受けない。
  // 続けて押すと DVR への再生の開き直しが重なり、送り出しが追いつかずに固まるため。来ない台があっても 8 秒で解く
  // 閉じる予定の再生が残っているあいだと、前に動かしてから 2 秒のあいだも受けない(DVR に再生の開き直しを重ねない)
  let pbAt = 0, userAt = -1e9;
  function busy() {
    const now = performance.now();
    const loadingMs = mode === 'all' ? (started ? tiles.filter(x => x.pb && (x.waitFirst || x.pb.loading)).map(x => now - x.openAt) : [])   // 開いた・ユーザーが動かしたときから(追いつくための送り直しでは数え直さない)
      : pb && pb.loading ? [now - pbAt] : [];
    return PBSync.seekLocked({ retiringMs: [...PB.retiring].map(p => now - p.retiredAt), sinceUserMs: now - userAt, loadingMs });
  }
  const userSeek = fn => (...a) => { if (!busy()) { userAt = performance.now(); fn(...a); } };
  const tl = makeTimeline(userSeek(s => mode === 'all' ? seekAll(s) : seekAbs(s)));
  const pane = h('div', { class: 'pane' }, h('div', { class: 'player' }, h('div', { class: 'stage' }, cv, grid), tl.el,
    h('div', { class: 'ctl' }, play_, speed, seek, time, autoL, stateL),
    h('div', { class: 'ctl dlrow' }, dlRange, dl, dlBox)));
  const root = h('div', { class: 'view' }, h('div', { class: 'split' }, side, pane));
  const fsz = b => b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB';
  function togglePause() {
    if (mode === 'all') {
      if (!started) { const n = PBSync.nextStart(tiles.map(x => x.list), -1); if (n != null) seekAll(n); return; }
      userPaused = !userPaused; play_.textContent = userPaused ? '▶' : '❚❚'; watch(); return;
    }
    if (!pb) return; pb.pause(!pb.paused); play_.textContent = pb.paused ? '▶' : '❚❚';
  }
  function playAt(c, off) {
    const base = c.s;
    pbAt = performance.now();
    if (pb && cur === c && pb.seek(off)) {          // same clip: seek on the open stream
      play_.textContent = '❚❚'; tl.setPlay(base + off); return;
    }
    // Different clip: open the new stream BEFORE letting go of the old one. The NVR is slow to
    // start a new session right after another one was closed (1-3 s); started first, it is instant.
    const old = pb; cur = c;
    if (old) old.retire();
    [...list.children].forEach(e => e.classList.toggle('on', e.dataset.name === c.name));
    let released = false; const release = () => { if (!released) { released = true; if (old) old.destroy(); } };
    let mine = null;   // (callbacks can fire while the constructor still runs)
    mine = pb = new PB(cv, c, {
      onState: s => { if (!mine || pb === mine) stateL.textContent = s === 'loading' ? t('loading…') : `${c.begin.slice(11)} – ${c.end.slice(11)}`; },
      onFirst: release,
      onTime: (t, tot) => { if (pb !== mine || dragging) return; time.textContent = `${mmss(t)} / ${mmss(tot)}`; seek.value = tot ? Math.min(1000, t / tot * 1000) : 0; tl.setPlay(base + t); },
      onEnd: () => { if (pb === mine && auto.checked) { const i = clips.indexOf(cur); if (clips[i + 1]) playAt(clips[i + 1], 0); } }
    }, off);
    setTimeout(release, 6000);
    pb.speed = +speed.value; play_.textContent = '❚❚'; tl.setPlay(base + off);
    // 別の録画に移ったときだけ、範囲を録画の全部に戻す(同じ録画の中のシークでは、選んだ範囲を残す)
    if (dlRange.dataset.name !== c.name) { dlRange.dataset.name = c.name; dlFrom.value = c.begin.slice(11); dlTo.value = c.end.slice(11); dlOf.textContent = t('Range (recording {0} – {1})', c.begin.slice(11), c.end.slice(11)); }
    dl.hidden = false; dlRange.hidden = false; dl.href = `/api/download?file=${encodeURIComponent(c.name)}&begin=${encodeURIComponent(c.begin)}&end=${encodeURIComponent(c.end)}`;
  }
  // seek to absolute time-of-day (seconds): inside a clip, or the next clip after a gap
  function seekAbs(sec) {
    sec = Math.max(0, sec);
    const c = clips.find(c => sec >= c.s && sec <= c.e);
    if (c) return playAt(c, sec - c.s);
    const n = clips.find(c => c.s > sec);
    if (n) playAt(n, 0); else toast(t('No recording after that time'));
  }

  // ---- 全カメラ: 共通の時計 1 つに、各台の再生を合わせる ----
  // 時計はその日の 0 時からの秒。止まっているあいだは進まない(一時停止、最初の映像待ち、タブが裏)
  const clock = { t: 0, at: 0, run: false, speed: 1,
    now() { return this.run ? this.t + (performance.now() - this.at) / 1000 * this.speed : this.t; },
    set(v) { this.t = v; this.at = performance.now(); },
    go(on) { if (on === this.run) return; this.t = this.now(); this.at = performance.now(); this.run = on; },
    rate(s) { this.t = this.now(); this.at = performance.now(); this.speed = s; } };
  let tiles = [], started = false, userPaused = false, holdFrom = 0, hidden = document.hidden, chans = [];
  const dropTile = x => { if (x.pb) x.pb.destroy(); x.pb = null; x.clip = null; x.own = null; x.waitFirst = false; };
  const showState = (x, s) => { x.st.textContent = s || ''; x.st.hidden = !s; };
  // 1 台に録画を開く。古い再生は、新しい再生の最初の映像が来てから閉じる(DVR は閉じた直後の開始が遅い)
  function openTile(x, c, off, wait) {
    const old = x.pb;
    if (old) old.retire();
    let released = false; const release = () => { if (!released) { released = true; if (old) old.destroy(); } };
    x.clip = c; x.seekAt = x.openAt = performance.now(); x.waitFirst = wait; x.own = null; showState(x, t('loading…'));
    let mine = null;
    mine = x.pb = new PB(x.cv, c, {
      onFirst: () => { release(); if (x.pb === mine) { x.waitFirst = false; showState(x, ''); } },
      onTime: tt => { if (x.pb === mine) x.own = c.s + tt; }
    }, off);
    mine.follow = () => clock.now() - c.s;
    mine.speed = clock.speed;
    setTimeout(release, 6000);
  }
  // 全台を sec へ。どの台にも録画が無い時刻なら、次に始まる録画へ。録画のある台の最初の映像が来るまで時計を止める
  function seekAll(sec, user = true) {
    const lists = tiles.map(x => x.list);
    sec = Math.max(0, Math.min(sec, 86399));
    if (PBSync.gapAt(lists, sec)) { const n = PBSync.nextStart(lists, sec); if (n == null) { toast(t('No recording after that time')); return; } sec = n; }
    if (user) { userPaused = false; play_.textContent = '❚❚'; }   // その日の終わりで止まった後でも、押せば動く
    started = true; clock.go(false); clock.set(sec); holdFrom = performance.now();
    for (const x of tiles) {
      const want = PBSync.clipAt(x.list, sec);
      if (!want) { dropTile(x); showState(x, t('no recording')); continue; }
      if (x.pb && x.clip.name === want.name && x.pb.seek(sec - want.s)) { x.seekAt = x.openAt = performance.now(); x.waitFirst = true; showState(x, t('loading…')); continue; }
      openTile(x, want, sec - want.s, true);
    }
    watch();
  }
  // 250 ms ごと: 時計を進めるか決め、各台の録画の切り替え・遅れの送り直しをし、表示を直す
  function watch() {
    if (mode !== 'all' || !started) return;
    const lists = tiles.map(x => x.list);
    const T = clock.now();
    if (T >= 86400 || PBSync.gapAt(lists, T)) {
      const n = T < 86400 ? PBSync.nextStart(lists, T) : null;
      if (n != null) return seekAll(n, false);   // 全台に録画の無い時間は飛ばす
      clock.go(false); userPaused = true; play_.textContent = '▶'; stateL.textContent = t('End of the recordings for this day'); return;
    }
    for (const x of tiles) {
      const want = PBSync.clipAt(x.list, T);
      if (!want) { if (x.pb) dropTile(x); showState(x, t('no recording')); continue; }
      if (!x.pb || x.clip.name !== want.name) { openTile(x, want, T - want.s, false); continue; }   // 名前で比べる(同じ録画を何本も開かない)
      if (x.pb.ws.readyState > 1) { openTile(x, want, T - want.s, false); continue; }   // DVR が切った・通信が途切れた
      if (!x.pb.awaiting && !x.pb.loading && PBSync.needSeek(x.pb.time(), T - want.s, performance.now() - x.seekAt)) {
        if (x.pb.seek(T - want.s)) x.seekAt = performance.now(); else openTile(x, want, T - want.s, false);
      }
    }
    const waiting = tiles.filter(x => x.waitFirst).length;
    clock.go(!userPaused && !hidden && !PBSync.holdClock(waiting, performance.now() - holdFrom));
    const now = clock.now();
    tl.setPlay(now); time.textContent = hms(now);
    stateL.textContent = waiting && clock.run === false && !userPaused ? t('loading…') : '';
    for (const x of tiles) x.el.dataset.t = x.own != null ? x.own.toFixed(2) : '';   // 確認用(各台の再生位置)
  }
  // 読み込み中の見た目(タイムラインと一覧は待ちのカーソル、スライダーは押せない)
  function showLock() { const b = busy(); tl.lock(b); list.classList.toggle('locked', b); seek.disabled = b; }
  const timer = setInterval(() => { watch(); showLock(); }, 250);
  const onVis = () => { hidden = document.hidden; watch(); };   // 裏のタブでは時計を止める(戻ったときに全台が一度にシークしないように)
  document.addEventListener('visibilitychange', onVis);
  function dropTiles() { for (const x of tiles) dropTile(x); tiles = []; grid.replaceChildren(); started = false; userPaused = false; clock.go(false); }
  // マスを押す: その時刻のまま、その台の 1 台の再生へ。全台の再生は 1 台の再生が始まってから閉じる
  async function toOne(id) {
    const T = clock.now(), olds = tiles.map(x => x.pb).filter(Boolean);
    for (const p of olds) p.retire();
    for (const x of tiles) x.pb = null;
    ch = id; store.set('pbch', ch); chSel.value = String(ch);
    await setMode('one');
    if (clips.length) seekAbs(T);
    // 1 台の再生の最初の映像が来たら(来なくても 6 秒で)全台の再生を閉じる
    const one = pb, t0 = Date.now();
    const iv = setInterval(() => { if (!one || one.q.length || !one.alive || Date.now() - t0 > 6000) { clearInterval(iv); olds.forEach(p => p.destroy()); } }, 200);
  }
  // 1 台から全カメラへ: 見ていた時刻(と一時停止)のまま全台へ。1 台の再生は、全台のどれかの最初の映像が来てから閉じる
  // (読み込み中は時刻を動かす操作と同じく受け付けない)
  async function toAll() {
    if (busy()) return;
    const old = pb, T = old && cur ? cur.s + old.time() : null, paused = !!(old && old.paused);
    if (old) { old.retire(); pb = null; cur = null; }
    await setMode('all');
    if (T != null && mode === 'all' && tiles.some(x => x.list.length)) {
      userAt = performance.now(); seekAll(T);
      if (paused) { userPaused = true; play_.textContent = '▶'; }
    }
    if (!old) return;
    const t0 = Date.now();
    const iv = setInterval(() => { if (mode !== 'all' || tiles.some(x => x.pb && !x.waitFirst) || Date.now() - t0 > 6000) { clearInterval(iv); old.destroy(); } }, 200);
  }
  // 全カメラでは速さに上限(DVR が全体で出せる量が足りない)
  function capSpeed(max) {
    for (const o of speed.options) o.disabled = +o.value > max;
    if (+speed.value > max) speed.value = String(max);
    clock.rate(+speed.value);
  }
  function setMode(m, reload = true) {
    mode = m; store.set('pbmode', m);
    const all = m === 'all';
    modeBtn.textContent = all ? t('One camera') : t('All cameras');
    chSel.hidden = all; cv.hidden = all; grid.hidden = !all; seek.hidden = all; autoL.hidden = all;
    if (all) { dl.hidden = true; dlRange.hidden = true; if (pb) { pb.destroy(); pb = null; } cur = null; }
    else dropTiles();
    capSpeed(all ? PBSync.maxSpeedFor(chans.length || 4) : Infinity);
    time.textContent = all ? '--:--:--' : '00:00 / 00:00'; stateL.textContent = t('Click the timeline or a clip'); play_.textContent = '❚❚';
    return reload ? load() : Promise.resolve();
  }
  const onKey = e => {
    if (e.target.matches('input,select,textarea')) return;
    if (e.code === 'Space') { e.preventDefault(); togglePause(); }
    else if ((e.code === 'ArrowLeft' || e.code === 'ArrowRight') && busy()) e.preventDefault();
    else if (mode === 'all' && started && (e.code === 'ArrowLeft' || e.code === 'ArrowRight')) { e.preventDefault(); userAt = performance.now(); seekAll(clock.now() + (e.code === 'ArrowLeft' ? -10 : 10)); }
    else if (e.code === 'ArrowLeft' && cur && pb) { e.preventDefault(); userAt = performance.now(); seekAbs(cur.s + pb.time() - 10); }
    else if (e.code === 'ArrowRight' && cur && pb) { e.preventDefault(); userAt = performance.now(); seekAbs(cur.s + pb.time() + 10); }
  };
  document.addEventListener('keydown', onKey);
  const toClips = raw => raw.map(c => { const s = secOf(c.begin); let e = secOf(c.end); if (e < s) e = 86400; return { ...c, s, e }; });
  let loadN = 0;
  async function load() {
    const n = ++loadN;
    list.replaceChildren(); info.textContent = t('Searching…'); if (pb) { pb.destroy(); pb = null; } cur = null; clips = []; tl.setPlay(null);
    try {
      if (mode === 'all') {
        dropTiles();
        if (!chans.length) chans = await chReady;
        const lists = [];
        for (const c of chans) lists.push({ ch: c, clips: toClips(await api(`/api/files?ch=${c.id}&date=${date}`)) });
        if (n !== loadN) return;
        capSpeed(PBSync.maxSpeedFor(lists.length));
        for (const l of lists) if (!l.clips.length) emptyDays.add(l.ch.id + '-' + date);
        if (lists.every(l => !l.clips.length)) emptyDays.add('all-' + date);
        grid.style.setProperty('--cols', Math.ceil(Math.sqrt(lists.length)) || 1);
        tiles = lists.map(l => {
          // マスに時刻は出さない(映像に DVR の時刻が焼き込まれている。キーフレームの時刻は秒までなので、出すと 1 秒食い違って見える)
          const cvT = h('canvas', { width: 704, height: 576 }), st = h('div', { class: 'tstate' });
          const el = h('div', { class: 'ptile', dataset: { ch: l.ch.id }, title: t('Show this camera alone'), onclick: userSeek(() => toOne(l.ch.id)) }, cvT, h('div', { class: 'tbar' }, h('span', {}, `${l.ch.id} · ${l.ch.name}`)), st);
          const x = { id: l.ch.id, list: l.clips, el, cv: cvT, st, pb: null, clip: null, own: null, seekAt: 0, waitFirst: false };
          showState(x, l.clips.length ? '' : t('no recording'));
          return x;
        });
        grid.replaceChildren(...tiles.map(x => x.el));
        const all = lists.flatMap(l => l.clips);
        tl.setClips(all);
        // 一覧: 始まりの時刻(分)でまとめる。押すとその時刻から全台
        const groups = new Map();
        for (const c of all) { const k = Math.floor(c.s / 60); const g = groups.get(k) || { s: c.s, e: c.e, n: 0, size: 0 }; g.s = Math.min(g.s, c.s); g.e = Math.max(g.e, c.e); g.n++; g.size += c.size; groups.set(k, g); }
        const rows = [...groups.values()].sort((a, b) => a.s - b.s);
        info.textContent = all.length ? t('{0} clips · {1}', all.length, fsz(all.reduce((a, c) => a + c.size, 0))) : t('No recordings this day');
        for (const g of rows) list.append(h('div', { class: 'clip', onclick: userSeek(() => seekAll(g.s)) }, `${hms(g.s)} – ${hms(g.e)}`, h('span', { class: 'grow' }), h('span', { class: 'mut' }, t('{0} cameras', g.n) + ' · ' + fsz(g.size))));
        return;
      }
      const raw = await api(`/api/files?ch=${ch}&date=${date}`);
      if (n !== loadN) return;
      clips = toClips(raw);
      if (!clips.length) emptyDays.add(ch + '-' + date);
      tl.setClips(clips);
      info.textContent = clips.length ? t('{0} clips · {1}', clips.length, fsz(clips.reduce((a, c) => a + c.size, 0))) : t('No recordings this day');
      for (const c of clips) list.append(h('div', { class: 'clip', dataset: { name: c.name }, onclick: userSeek(() => playAt(c, 0)) }, h('span', { class: 'badge ' + c.type }, c.type), `${c.begin.slice(11)} – ${c.end.slice(11)}`, h('span', { class: 'grow' }), h('span', { class: 'mut' }, fsz(c.size))));
    } catch (e) { if (n === loadN) info.textContent = t('Error: {0}', e.message); }
  }
  const chReady = api('/api/channels').then(c => { chans = c; chSel.replaceChildren(...c.map(x => h('option', { value: x.id, selected: x.id === ch }, `${x.id} · ${x.name}`))); return c; }).catch(() => []);
  setMode(mode, false);   // 表示だけ整える(一覧は init が日付を決めてから読む)
  init();
  pollDl();
  return { el: root, destroy() { clearInterval(timer); clearInterval(dlTimer); document.removeEventListener('keydown', onKey); document.removeEventListener('click', onDoc); document.removeEventListener('visibilitychange', onVis); if (pb) pb.destroy(); dropTiles(); } };
}

/* ---------- Events ---------- */
function eventsView() {
  const feed = h('div', { class: 'list' });
  const logs = h('tbody'), type = h('select', {}, [['LogAll', N_('All')]].map(([v, l]) => h('option', { value: v }, t(l))));
  const days = h('select', {}, [1, 3, 7, 30].map(d => h('option', { value: d, selected: d === 3 }, d > 1 ? t('last {0} days', d) : t('last 1 day'))));
  const status = h('span', { class: 'mut' });
  const addEv = e => {
    const nm = e.Event || e.Name || t('event'), stt = e.Status || '';
    feed.prepend(h('div', { class: 'ev' }, h('span', { class: 't' }, (e.t ? new Date(e.t) : new Date()).toLocaleTimeString()), h('span', {}, `${nm}${e.Channel != null ? ' · ' + t('cam {0}', +e.Channel + 1) : ''}${stt ? ' · ' + stt : ''}`)));
  };
  const es = new EventSource('/api/events');
  es.onmessage = m => { const j = JSON.parse(m.data); if (j.hello) j.recent.reverse().forEach(addEv); else addEv(j); };
  async function loadLogs() {
    logs.replaceChildren(); status.textContent = t('Loading…');
    const end = new Date(), begin = new Date(Date.now() - days.value * 864e5);
    const f = d => `${d.toLocaleDateString('en-CA')} ${d.toTimeString().slice(0, 8)}`;
    try {
      const r = await api(`/api/logs?begin=${encodeURIComponent(f(begin))}&end=${encodeURIComponent(f(end))}&type=${type.value}`);
      status.textContent = t('{0} entries (Ret {1})', r.logs.length, r.ret);
      for (const l of r.logs.reverse()) logs.append(h('tr', {}, h('td', {}, l.Time), h('td', {}, l.Type), h('td', {}, l.User), h('td', {}, typeof l.Data === 'string' ? l.Data : JSON.stringify(l.Data))));
    } catch (e) { status.textContent = t('Error: {0}', e.message); }
  }
  const root = h('div', { class: 'view' }, h('div', { class: 'split' },
    h('div', { class: 'side' }, h('div', { class: 'bar' }, h('strong', {}, t('Live alarms'))), feed),
    h('div', { class: 'pane' }, h('div', { class: 'bar' }, h('strong', {}, t('System log')), type, days, h('button', { class: 'btn', onclick: loadLogs }, t('Load')), status),
      h('div', { class: 'scroll', style: 'padding:0' }, h('table', {}, h('thead', {}, h('tr', {}, [N_('Time'), N_('Type'), N_('User'), N_('Details')].map(x => h('th', {}, t(x))))), logs)))));
  loadLogs();
  return { el: root, destroy() { es.close(); } };
}

/* ---------- Settings ---------- */
// [group, [[label, config name, perChannel, description], ...]]
const PAGES = [
  [N_('General'), [[N_('Basics'), 'General.General', 0, N_('Device name, what happens when the disk is full, screen and sign-out timers.')], [N_('Date & language'), 'General.Location', 0, N_('Language, date and clock format, video standard, daylight saving.')], [N_('Time zone'), 'System.TimeZone', 0, N_('Time zone of the NVR clock.')], [N_('Auto maintenance'), 'General.AutoMaintain', 0, N_('Automatic reboot and deleting old files.')], [N_('Display'), 'fVideo.GUISet', 0, N_('On-screen menu and monitor output.')], [N_('Tour'), 'fVideo.Tour', 0, N_('Rotate channels on the local monitor.')]]],
  [N_('Network'), [[N_('Basics'), 'NetWork.NetCommon', 0, N_('IP address, ports and host name of the NVR.')], ['DHCP', 'NetWork.NetDHCP', 0, N_('Get the address automatically from your router.')], ['DNS', 'NetWork.NetDNS', 0, N_('Name servers.')], [N_('Time server (NTP)'), 'NetWork.NetNTP', 0, N_('Keep the NVR clock right automatically.')], [N_('Email alerts'), 'NetWork.NetEmail', 0, N_('Send an email when an alarm happens.')], ['FTP', 'NetWork.NetFTP', 0, N_('Upload recordings and snapshots to an FTP server.')], ['DDNS', 'NetWork.NetDDNS', 0, N_('Reach the NVR by name from outside.')], [N_('Cloud (XMeye)'), 'NetWork.NetARSP', 0, N_('Manufacturer cloud / phone app access.')], ['UPnP', 'NetWork.Upnp', 0, N_('Open router ports automatically.')], ['RTSP', 'NetWork.RTSP', 0, N_('Standard video stream access.')], [N_('IP filter'), 'NetWork.NetIPFilter', 0, N_('Allow or block addresses.')]]],
  [N_('Cameras'), [[N_('Image / color'), 'AVEnc.VideoColor.[#]', 1, N_('Brightness, contrast and color for a channel.')], [N_('Camera parameters'), 'Camera.Param.[#]', 1, N_('Exposure, white balance and other camera options.')], [N_('Titles & overlays'), 'AVEnc.VideoWidget', 0, N_('Channel name and time shown on the picture.')], [N_('OSD info'), 'fVideo.OSDInfo', 0, N_('What the on-screen display shows.')]]],
  [N_('Recording'), [[N_('Recording & schedule'), 'Record.[#]', 1, N_('Mode, pre-record and the weekly schedule for a channel.')]]],
  [N_('Alarms'), [[N_('Motion detect'), 'Detect.MotionDetect.[#]', 1, N_('Record or alert when something moves.')], [N_('Video blind'), 'Detect.BlindDetect.[#]', 1, N_('Alert when the lens is covered.')], [N_('Video loss'), 'Detect.LossDetect.[#]', 1, N_('Alert when the picture is lost.')], [N_('Alarm out'), 'Alarm.AlarmOut', 0, N_('Alarm output relay.')], [N_('Network alarm'), 'Alarm.NetAlarm', 0, ''], [N_('Network abort'), 'Alarm.NetAbort', 0, ''], [N_('IPC alarm'), 'Alarm.IPCAlarm', 0, '']]],
  [N_('PTZ & serial'), [['PTZ', 'Uart.PTZ.[#]', 1, N_('Pan / tilt / zoom protocol and address.')], [N_('Serial port'), 'Uart.Comm.[#]', 1, '']]],
  [N_('This viewer'), [[N_('NVR name'), '@app', 0, N_('The name shown in this app.')]]],
  [N_('Advanced'), [['PPPoE', 'NetWork.NetPPPoE'], ['3G', 'NetWork.Net3G'], ['WiFi', 'NetWork.Wifi'], [N_('Mobile'), 'NetWork.NetMobile'], [N_('Keyboard'), 'NetWork.NetKeyboard'], ['PMS', 'NetWork.PMS'], ['SPVMN', 'NetWork.SPVMN'], [N_('Cloud storage'), 'NetWork.CloudStorage'], [N_('Digital manager'), 'NetWork.DigManagerShow'], [N_('Record, all channels'), 'Record'], [N_('Raw config editor'), '*', 0, N_('Any NVR config key as JSON.')]]]
];
const humanize = k => k.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
const LABELS = {
  MachineName: N_('Device name'), OverWrite: N_('When the disk is full'), AutoLogout: N_('Auto sign-out (minutes, 0 = never)'), ScreenAutoShutdown: N_('Screen off after (minutes)'), ScreenSaveTime: N_('Screen saver after (minutes, 0 = off)'),
  VideoOutPut: N_('Monitor output'), FontSize: N_('Menu font size'), VideoFormat: N_('Video standard'), DateFormat: N_('Date order'), DateSeparator: N_('Date separator'), TimeFormat: N_('Clock'), DSTRule: N_('Daylight saving'),
  HostName: N_('Host name'), HostIP: N_('IP address'), Submask: N_('Subnet mask'), GateWay: N_('Gateway'), HttpPort: N_('Web port'), TCPPort: N_('Media port (TCP)'), UDPPort: N_('Media port (UDP)'), SSLPort: N_('HTTPS port'),
  MaxBps: N_('Bandwidth limit (kbps, 0 = none)'), TCPMaxConn: N_('Max clients'), MonMode: N_('Stream mode'), TransferPlan: N_('Priority'), UseHSDownLoad: N_('High-speed download'), MAC: N_('MAC address'),
  UpdatePeriod: N_('Update every (minutes)'), PreRecord: N_('Pre-record (seconds)'), PacketLength: N_('File length (minutes)'), RecordMode: N_('Mode'), Redundancy: N_('Redundant recording'), Enable: N_('Enabled'),
  UserName: N_('User name'), Anonymity: N_('Anonymous'), UseSSL: N_('Use SSL'), SendAddr: N_('Sender address'), Recievers: N_('Receivers'), TimeZone: N_('Time zone'),
  Value: N_('Value'),
};
// 項目名: 表にあれば訳、無ければ DVR のキーを読みやすくしたもの(英語)
const labelOf = k => LABELS[k] ? t(LABELS[k]) : humanize(k);
const HELP = { HostIP: N_('Changing this changes how you reach the NVR.'), Submask: '', GateWay: N_('Usually your router.'), OverWrite: N_('Overwrite = delete the oldest recordings. Stop = stop recording.'), PreRecord: N_('Seconds of video kept from before an event starts.'), MaxBps: N_('Limit for remote viewing.') };
const OPTIONS = {
  OverWrite: ['OverWrite', 'StopRecord'], VideoFormat: ['PAL', 'NTSC'], DateFormat: ['YYMMDD', 'MMDDYY', 'DDMMYY'], DateSeparator: ['-', '/', '.'], TimeFormat: ['24', '12'], DSTRule: ['Off', 'On'],
  MonMode: ['TCP', 'UDP', 'MCAST'], RecordMode: ['ConfigRecord', 'ManualRecord', 'ClosedRecord'], TransferPlan: ['Quality', 'Fluency', 'AutoAdapt'],
};
const OPT_LABEL = { OverWrite: N_('Overwrite oldest'), StopRecord: N_('Stop recording'), ConfigRecord: N_('By schedule'), ManualRecord: N_('Always on'), ClosedRecord: N_('Off'), On: N_('On'), Off: N_('Off'), YYMMDD: N_('Year-Month-Day'), MMDDYY: N_('Month-Day-Year'), DDMMYY: N_('Day-Month-Year'), '24': N_('24-hour'), '12': N_('12-hour'), Quality: N_('Image quality'), Fluency: N_('Smoothness'), AutoAdapt: N_('Automatic'), MCAST: N_('Multicast') };
const MORE_KEYS = new Set(['BandWidthTips', 'HddNum', 'IranCalendarEnable', 'IranCalendar', 'LocalNo', 'RebootNum', 'RepairDisk', 'RepairRebootNum', 'WorkDay', 'Reserved']);
const FIELD_ORDER = ['Enable', 'MachineName', 'HostName', 'HostIP', 'Submask', 'GateWay', 'MAC', 'HttpPort', 'SSLPort', 'TCPPort', 'UDPPort', 'Language', 'DateFormat', 'DateSeparator', 'TimeFormat', 'VideoFormat', 'OverWrite', 'RecordMode', 'PreRecord', 'PacketLength', 'Redundancy'];
const READONLY_KEYS =new Set(['MAC', 'SerialNo', 'HddNum']);
const isIpKey = k => /(Address|HostIP|GateWay|Gateway|Submask|DNS)$/i.test(k);
const hexIp = v => typeof v === 'string' && /^0x[0-9a-f]{8}$/i.test(v);
const toDotted = v => { const n = parseInt(v, 16); return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255].join('.'); };
const fromDotted = s => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s.trim());
  if (!m || m.slice(1).some(x => +x > 255)) throw new Error(t('"{0}" is not a valid IP address', s));
  return '0x' + (((+m[4] << 24) | (+m[3] << 16) | (+m[2] << 8) | +m[1]) >>> 0).toString(16).toUpperCase().padStart(8, '0');
};
const isPrim = x => x === null || typeof x !== 'object';
const isFlag = (k, v) => (v === 0 || v === 1) && /(^|[a-z])(Enable|Enabled)$/.test(k);

function schedEditor(ts, mask) {
  const DAYS = [N_('Sunday'), N_('Monday'), N_('Tuesday'), N_('Wednesday'), N_('Thursday'), N_('Friday'), N_('Saturday')], hasMask = !!mask;
  const re = /^([01]) (\d\d):(\d\d):(\d\d)-(\d\d):(\d\d):(\d\d)$/;
  const S = ts.map((day, di) => day.map((s, pi) => { const m = re.exec(s); return { orig: s, om: hasMask ? mask[di][pi] : null, on: !!m && m[1] === '1', from: m ? `${m[2]}:${m[3]}` : '00:00', to: m ? `${m[5]}:${m[6]}` : '00:00', types: hasMask ? (parseInt(mask[di][pi], 16) || 0) : 7, touched: false }; }));
  const box = h('div', { class: 'sched' });
  const poke = () => box.dispatchEvent(new Event('input', { bubbles: true }));
  const clear = p => Object.assign(p, { on: false, from: '00:00', to: '00:00', touched: true });
  const set24 = (p, types) => Object.assign(p, { on: true, from: '00:00', to: '24:00', types, touched: true });
  const TYPES = [[1, N_('Regular')], [2, N_('Motion')], [4, N_('Alarm')]];   // ビットが値、名前は表示だけ
  function render() {
    const presets = h('div', { class: 'spre' }, h('span', { class: 'mut' }, t('Quick set:') + ' '),
      h('button', { class: 'btn', type: 'button', onclick: () => { S.forEach(d => d.forEach((p, i) => i ? clear(p) : set24(p, 7))); render(); poke(); } }, t('Record 24/7')),
      hasMask ? h('button', { class: 'btn', type: 'button', onclick: () => { S.forEach(d => d.forEach((p, i) => i ? clear(p) : set24(p, 6))); render(); poke(); } }, t('Only on motion / alarm')) : null,
      h('button', { class: 'btn', type: 'button', onclick: () => { S.forEach(d => d.forEach(clear)); render(); poke(); } }, t('Clear all')));
    box.replaceChildren(presets, ...S.map((day, di) => {
      const act = day.filter(p => p.on), free = day.find(p => !p.on);
      const rows = act.map(p => h('div', { class: 'per' },
        h('input', { type: 'text', value: p.from, size: 5, maxlength: 5, 'aria-label': t('From'), oninput: e => { p.from = e.target.value.trim(); p.touched = true; } }), h('span', { class: 'mut' }, '–'),
        h('input', { type: 'text', value: p.to, size: 5, maxlength: 5, 'aria-label': t('To'), oninput: e => { p.to = e.target.value.trim(); p.touched = true; } }),
        hasMask ? TYPES.map(([bit, nm]) => h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: !!(p.types & bit), onchange: e => { p.types = e.target.checked ? p.types | bit : p.types & ~bit; p.touched = true; poke(); } }), t(nm))) : null,
        h('button', { class: 'btn x', type: 'button', title: t('Remove'), onclick: () => { clear(p); render(); poke(); } }, '×')));
      return h('div', { class: 'srow' }, h('div', { class: 'sday' }, t(DAYS[di]), h('button', { class: 'lnk', type: 'button', title: t('Copy this day to every day'), onclick: () => { S.forEach((d2, j) => { if (j !== di) d2.forEach((p2, k) => { Object.assign(p2, day[k], { orig: p2.orig, om: p2.om, touched: true }); }); }); render(); poke(); } }, t('copy to all'))),
        h('div', { class: 'speriods' }, rows.length ? rows : h('span', { class: 'mut' }, t('No recording')), free ? h('button', { class: 'btn', type: 'button', onclick: () => { set24(free, 7); render(); poke(); } }, t('+ Add time')) : null));
    }));
  }
  render();
  box._get = () => {
    const ok = t => /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(t);
    const T = [], M = [];
    S.forEach((day, di) => {
      T.push([]); M.push([]);
      day.forEach(p => {
        if (!p.touched) { T[di].push(p.orig); M[di].push(p.om); return; }
        if (p.on && (!ok(p.from) || !ok(p.to) || p.from >= p.to)) throw new Error(t('{0}: use times like 08:00 – 18:30 (start before end)', t(DAYS[di])));
        T[di].push(`${p.on ? 1 : 0} ${p.from}:00-${p.to}:00`); M[di].push('0x' + (p.types >>> 0).toString(16).toUpperCase().padStart(8, '0'));
      });
    });
    return { TimeSection: T, Mask: hasMask ? M : undefined };
  };
  return box;
}

function ctlFor(key, val, path) {
  const d = { path: JSON.stringify(path), t: typeof val };
  const lbl = labelOf(key);
  let el, wide = false;
  if (typeof val === 'boolean') el = h('label', { class: 'sw' }, h('input', { type: 'checkbox', checked: val, dataset: d }), h('span', {}));
  else if (isFlag(key, val)) el = h('label', { class: 'sw' }, h('input', { type: 'checkbox', checked: val === 1, dataset: { ...d, t: 'flag' } }), h('span', {}));
  else if (typeof val === 'string' && OPTIONS[key]) {
    const opts = OPTIONS[key].includes(val) ? OPTIONS[key] : [val, ...OPTIONS[key]];
    el = h('select', { dataset: { ...d, kind: 'sel' } }, opts.map(o => h('option', { value: o, selected: o === val }, OPT_LABEL[o] ? t(OPT_LABEL[o]) : o)));
  } else if (hexIp(val) && isIpKey(key)) el = h('input', { type: 'text', value: toDotted(val), placeholder: '0.0.0.0', inputmode: 'decimal', dataset: { ...d, kind: 'ip' } });
  else if (typeof val === 'string' && /Pass(word)?$/i.test(key)) el = h('input', { type: 'password', value: val, autocomplete: 'new-password', dataset: d });
  else if (typeof val === 'number') el = h('input', { type: 'number', step: 'any', value: val, dataset: d });
  else el = h('input', { type: 'text', value: val == null ? '' : val, readonly: READONLY_KEYS.has(key), dataset: { ...d, null: val === null ? '1' : '' } });
  return { lbl, el, help: HELP[key] ? t(HELP[key]) : '', sw: el.classList && el.classList.contains('sw') };
}
const fieldEl = (key, val, path) => {
  const c = ctlFor(key, val, path);
  return h('div', { class: 'f' + (c.sw ? ' fsw' : ''), dataset: { k: key } }, h('label', {}, c.lbl), c.el, c.help ? h('div', { class: 'help' }, c.help) : null);
};
function primArrayEl(key, val, path) {
  return h('div', { class: 'f wide' }, h('label', {}, labelOf(key)), h('input', { type: 'text', value: val.join(', '), dataset: { path: JSON.stringify(path), kind: 'arr', t: typeof val[0] } }), h('div', { class: 'help' }, t('Separate values with commas.')));
}
function jsonEl(key, val, path) {
  return h('details', { class: 'more' }, h('summary', {}, t('{0} · advanced data', labelOf(key))),
    h('textarea', { spellcheck: false, rows: 6, value: JSON.stringify(val), dataset: { path: JSON.stringify(path), kind: 'json' } }));
}
// An object becomes cards: one for its plain fields, a sub-card for every nested object.
function renderObj(obj, path, title, depth = 0) {
  const grid = [], more = [], subs = [];
  const sched = obj.TimeSection && Array.isArray(obj.TimeSection) && obj.TimeSection.every(r => Array.isArray(r) && r.every(x => typeof x === 'string')) ? obj : null;
  for (const k of Object.keys(obj)) {
    const v = obj[k], p = [...path, k];
    if (sched && (k === 'TimeSection' || (k === 'Mask' && Array.isArray(v) && Array.isArray(v[0])))) continue;
    if (Array.isArray(v)) {
      if (v.length && v.every(isPrim) && v.length <= 8) grid.push(primArrayEl(k, v, p));
      else if (v.length && v.every(x => x && typeof x === 'object' && !Array.isArray(x))) v.forEach((x, i) => subs.push(...renderObj(x, [...p, i], `${labelOf(k)} ${i + 1}`, depth + 1)));
      else more.push(jsonEl(k, v, p));
    } else if (v && typeof v === 'object') subs.push(...renderObj(v, p, labelOf(k), depth + 1));
    else (MORE_KEYS.has(k) ? more : grid).push(fieldEl(k, v, p));
  }
  const rank = e => { const i = FIELD_ORDER.indexOf(e.dataset && e.dataset.k); return i < 0 ? 999 : i; };
  grid.sort((a, b) => rank(a) - rank(b));   // important fields first, the rest keep the NVR's order
  const out = [];
  if (grid.length || more.length || sched) {
    out.push(h('div', { class: 'scard' }, title ? h(depth ? 'h4' : 'h3', {}, title) : null, grid.length ? h('div', { class: 'fgrid' }, grid) : null,
      sched ? h('div', { class: 'schedwrap', dataset: { sched: JSON.stringify(path) } }, schedEditor(obj.TimeSection, Array.isArray(obj.Mask) && Array.isArray(obj.Mask[0]) ? obj.Mask : null)) : null,
      more.length ? h('details', { class: 'more' }, h('summary', {}, t('More options')), h('div', { class: 'fgrid' }, more.filter(m => m.tagName !== 'DETAILS')), more.filter(m => m.tagName === 'DETAILS')) : null));
  }
  return [...out, ...subs];
}
function buildForm(val) {
  if (isPrim(val)) return h('div', { class: 'scard' }, h('div', { class: 'fgrid' }, fieldEl('Value', val, [])));
  if (Array.isArray(val)) return h('div', {}, val.flatMap((v, i) => isPrim(v) ? [h('div', { class: 'scard' }, h('div', { class: 'fgrid' }, fieldEl(t('Item {0}', i + 1), v, [i])))] : renderObj(v, [i], t('Item {0}', i + 1))));
  return h('div', {}, renderObj(val, [], ''));
}
function collectForm(root, orig) {
  const out = JSON.parse(JSON.stringify(orig));
  const conv = (s, t) => t === 'number' ? Number(s) : t === 'boolean' ? s === 'true' : s;
  const put = (path, v) => { let o = out; for (let i = 0; i < path.length - 1; i++) o = o[path[i]]; o[path[path.length - 1]] = v; };
  for (const inp of root.querySelectorAll('[data-path]')) {
    const path = JSON.parse(inp.dataset.path), k = inp.dataset.kind;
    let v;
    if (k === 'arr') v = inp.value.split(',').map(s => s.trim()).filter(s => s !== '').map(s => conv(s, inp.dataset.t));
    else if (k === 'json') { try { v = JSON.parse(inp.value); } catch { throw new Error(t('Advanced data is not valid JSON')); } }
    else if (k === 'ip') v = fromDotted(inp.value);
    else if (inp.type === 'checkbox') v = inp.dataset.t === 'flag' ? (inp.checked ? 1 : 0) : inp.checked;
    else if (inp.dataset.t === 'number') v = inp.value === '' ? 0 : Number(inp.value);
    else v = inp.dataset.null && inp.value === '' ? null : inp.value;
    put(path, v);
  }
  for (const w of root.querySelectorAll('[data-sched]')) {
    const base = JSON.parse(w.dataset.sched), r = w.firstChild._get();
    let o = out; for (const p of base) o = o[p];
    o.TimeSection = r.TimeSection; if (r.Mask) o.Mask = r.Mask;
  }
  return out;
}
function settingsView() {
  let page = store.get('spage', 'General.General'), ch = 1, nCh = 4, curName = null, orig = null, base = '', q = '';
  if (!PAGES.some(([, it]) => it.some(x => x[1] === page))) page = 'General.General';
  const menu = h('div', { class: 'menu' }), body = h('div', { class: 'scroll sbody' }), title = h('strong', {}), desc = h('span', { class: 'mut sdesc' });
  const chSel = h('select', { hidden: true, onchange: e => { ch = +e.target.value; open(page); } });
  const status = h('span', { class: 'mut' }, ''), saveBtn = h('button', { class: 'btn pri', disabled: true, onclick: () => save() }, t('Save changes')), discard = h('button', { class: 'btn', disabled: true, onclick: () => open(page) }, t('Discard'));
  const savebar = h('div', { class: 'savebar', hidden: true }, status, h('span', { class: 'grow' }), discard, saveBtn);
  const search = h('input', { type: 'search', placeholder: t('Search settings…'), 'aria-label': t('Search settings'), oninput: e => { q = e.target.value.trim().toLowerCase(); drawMenu(); } });
  const root = h('div', { class: 'view' }, h('div', { class: 'split' }, h('div', { class: 'side', style: 'width:250px' }, h('div', { class: 'sside' }, search), menu),
    h('div', { class: 'pane' }, h('div', { class: 'bar sbar' }, h('div', { class: 'stitle' }, title, desc), chSel), body, savebar)));
  const find = name => { for (const [, items] of PAGES) for (const it of items) if (it[1] === name) return it; };
  const groupOf = name => (PAGES.find(([, items]) => items.some(i => i[1] === name)) || [])[0];
  function drawMenu() {
    const btn = it => h('button', { class: it[1] === page ? 'on' : '', onclick: () => open(it[1]) }, t(it[0]));
    if (q) {
      // 英語と訳のどちらでも引ける
      const hits = PAGES.flatMap(([g, items]) => items.filter(it => [it[0], g, it[3] || ''].flatMap(x => [x, t(x)]).join(' ').toLowerCase().includes(q)).map(it => [g, it]));
      menu.replaceChildren(...(hits.length ? hits.map(([g, it]) => h('button', { class: it[1] === page ? 'on' : '', onclick: () => open(it[1]) }, t(it[0]), h('span', { class: 'mut gtag' }, t(g)))) : [h('p', { class: 'mut', style: 'padding:8px 10px' }, t('No settings match.'))]));
      return;
    }
    menu.replaceChildren(...PAGES.map(([g, items]) => h('details', { open: g === groupOf(page) || undefined, ontoggle: e => { if (e.target.open) menu.querySelectorAll('details').forEach(x => { if (x !== e.target) x.open = false; }); } }, h('summary', {}, t(g)), items.map(btn))));
  }
  const resolve = (name, perCh) => perCh ? name.replace('#', ch - 1) : name;
  const cur = () => { try { return JSON.stringify(collectForm(body, orig)); } catch { return 'invalid'; } };
  function mark() {
    const dirty = !!orig && cur() !== base;
    savebar.hidden = !orig; saveBtn.disabled = !dirty; discard.disabled = !dirty; status.textContent = dirty ? t('You have unsaved changes') : t('No changes');
    status.className = dirty ? 'warn' : 'mut';
  }
  body.addEventListener('input', () => mark()); body.addEventListener('change', () => mark());
  async function open(name) {
    if (savebar.hidden === false && !saveBtn.disabled && name !== page && !confirm(t('Discard your unsaved changes?'))) return;
    page = name; store.set('spage', name); orig = null; savebar.hidden = true; drawMenu();
    const it = find(name) || [name, name];
    title.textContent = t(it[0]); desc.textContent = it[3] ? t(it[3]) : ''; chSel.hidden = !it[2]; body.replaceChildren(h('p', { class: 'mut' }, t('Loading…')));
    if (name === '*') return rawEditor();
    if (name === '@app') return appEditor();
    curName = resolve(name, it[2]);
    try {
      const r = await api('/api/cfg?name=' + encodeURIComponent(curName));
      if (r.ret !== 100 || r.value === undefined) return body.replaceChildren(h('p', { class: 'mut' }, t('This page is not available on this NVR (Ret {0}).', r.ret)));
      orig = r.value;
      const warn = /^NetWork\.(NetCommon|NetDHCP|NetDNS|NetPPPoE|Wifi|Net3G)/.test(curName) ? h('div', { class: 'note' }, t('Changing network settings can make the NVR unreachable at this address.')) : null;
      body.replaceChildren(...[warn, buildForm(orig)].filter(Boolean));
      base = cur(); mark(); body.scrollTop = 0;
    } catch (e) { body.replaceChildren(h('p', { class: 'mut' }, t('Error: {0}', e.message))); }
  }
  async function save() {
    let value; try { value = collectForm(body, orig); } catch (e) { return toast(e.message, 'bad'); }
    if (/^NetWork\./.test(curName) && !confirm(t('Network settings can lock you out of the NVR. Save anyway?'))) return;
    saveBtn.disabled = true;
    try {
      const r = await api('/api/cfg', { name: curName, value });
      toast(r.ret === 100 ? t('Saved') : t('The NVR did not accept this (Ret {0})', r.ret), r.ret === 100 ? 'ok' : 'bad');
      if (r.ret === 100) { orig = value; base = cur(); mark(); } else mark();
    } catch (e) { toast(t('Save failed: {0}', e.message), 'bad'); mark(); }
  }
  async function appEditor() {
    const cur = (await api('/api/session')).name, br = await api('/api/branding');
    const nm = h('input', { type: 'text', value: cur, maxlength: 40, style: 'width:320px;max-width:100%' });
    const also = h('input', { type: 'checkbox' });
    const go = async () => {
      const name = nm.value.trim(); if (!name) return toast(t('Enter a name'), 'bad');
      try {
        await api('/api/branding', { name }); setBrand(name);
        if (also.checked) {
          const r = await api('/api/cfg?name=General.General');
          if (r.ret === 100) { r.value.MachineName = name; const w = await api('/api/cfg', { name: 'General.General', value: r.value }); if (w.ret !== 100) return toast(t('Saved here, but the NVR replied Ret {0}', w.ret), 'bad'); }
        }
        toast(t('Name saved'), 'ok');
      } catch (e) { toast(e.message, 'bad'); }
    };
    body.replaceChildren(h('div', { class: 'scard' }, h('h3', {}, t('Display name')),
      h('p', { class: 'mut' }, t('Shown in the sidebar, the browser tab and on the sign-in page.')),
      h('p', {}, nm, ' ', h('button', { class: 'btn pri', onclick: go }, t('Save'))),
      h('label', { class: 'chk mut' }, also, ' ' + t('Also set it as the NVR\'s own device name'))),
      // 画面の言語(変えたら再読み込み)
      h('div', { class: 'scard' }, h('h3', {}, t('Language')),
        h('p', { class: 'mut', style: 'margin-top:0' }, t('Language of this app. The page reloads when you change it.')),
        h('p', {}, I18N.langSelect({ 'aria-label': t('Language') }))),
      h('div', { class: 'scard' }, h('h3', {}, t('NVR connection')),
        h('p', { class: 'mut', style: 'margin-top:0' }, t('The address of the NVR this app talks to. Change it if you move this app to another network or use another NVR.')),
        h('div', { class: 'kv' }, h('div', {}, t('NVR address')), h('div', {}, br.host || '—')),
        h('p', {}, h('a', { class: 'btn', href: '/setup.html', style: 'text-decoration:none;display:inline-block' }, t('Change NVR address…')))));
  }
  function rawEditor() {
    const nm = h('input', { type: 'text', value: 'General.General', style: 'width:260px;max-width:100%' }), ta = h('textarea', { style: 'width:100%;height:55vh;font-family:Consolas,monospace' });
    const ld = async () => { try { const r = await api('/api/cfg?name=' + encodeURIComponent(nm.value)); ta.value = r.value === undefined ? `// Ret ${r.ret} ${r.raw || ''}` : JSON.stringify(r.value, null, 2); } catch (e) { ta.value = '// ' + e.message; } };
    const sv = async () => { try { if (!confirm(t('Write this raw value to the NVR?'))) return; const r = await api('/api/cfg', { name: nm.value, value: JSON.parse(ta.value) }); toast(t('NVR replied Ret {0}', r.ret), r.ret === 100 ? 'ok' : 'bad'); } catch (e) { toast(e.message, 'bad'); } };
    body.replaceChildren(h('div', { class: 'note' }, t('Raw access to any NVR config key. Wrong values can break the device.')), h('p', {}, nm, ' ', h('button', { class: 'btn', onclick: ld }, t('Load')), ' ', h('button', { class: 'btn pri', onclick: sv }, t('Save'))), ta);
  }
  api('/api/channels').then(c => { nCh = c.length; chSel.replaceChildren(...c.map(x => h('option', { value: x.id }, `${x.id} · ${x.name}`))); });
  open(page);
  return { el: root };
}

/* ---------- Cameras (digital channels, like the original console) ---------- */
const CH_STATUS = { Connected: [N_('Connected'), 'ok'], NoConfig: [N_('Not configured'), ''], Offline: [N_('Offline'), 'bad'], NoConnect: [N_('Not connected'), 'bad'], NoLogin: [N_('Wrong login'), 'bad'], UnKnown: [N_('Unknown'), ''] };
const emptyConn = () => ({ ConnType: 'SINGLE', Decoder: null, EnCheckTime: true, Enable: false, SingleConnId: '0x00000000', SynchResolution: false, TourIntv: 10 });
function camerasView() {
  let v3 = [], status = [], nCh = 4, host = '', editing = null;
  const body = h('div', { class: 'scroll' });
  const root = h('div', { class: 'view' }, h('div', { class: 'bar' }, h('strong', {}, t('Cameras')), h('span', { class: 'mut' }, t('IP cameras connected to the NVR channels')), h('span', { class: 'grow' }), h('button', { class: 'btn', onclick: () => load() }, t('Refresh'))), body);
  const decOf = i => v3[i] && v3[i].Decoder && v3[i].Decoder[0];
  let found = null, searching = false, subnet = '';

  async function load(keep) {
    try {
      const [c, s, ch, br] = await Promise.all([api('/api/cfg?name=NetWork.RemoteDeviceV3'), api('/api/cfg?name=NetWork.ChnStatus'), api('/api/channels'), api('/api/branding')]);
      v3 = c.value || []; status = (s.value || []).filter(x => x.ChnName); nCh = ch.length; host = br.host || '';
      if (!subnet) subnet = host.split('.').slice(0, 3).join('.');
      if (!keep) editing = null;
      render();
    } catch (e) { body.replaceChildren(t('Error: {0}', e.message)); }
  }
  async function write(next, okMsg) {
    try {
      const r = await api('/api/cfg', { name: 'NetWork.RemoteDeviceV3', value: next });
      if (r.ret !== 100) return toast(t('NVR refused the change (Ret {0})', r.ret), 'bad');
      toast(okMsg, 'ok'); editing = null;
      await new Promise(r => setTimeout(r, 1500)); await load();
      setTimeout(load, 6000);   // the NVR needs a few seconds to connect and report the new status
    } catch (e) { toast(e.message, 'bad'); }
  }
  function openEdit(i, pre) {
    const d = decOf(i) || {};
    editing = { i, f: { enable: v3[i] && v3[i].Decoder ? v3[i].Enable !== false : true, name: d.ConfName || `Camera ${i + 1}` /* DVR に書く値なので訳さない(機種によっては日本語が化ける) */, ip: d.IPAddress || '', port: d.Port || 80, proto: d.Protocol || 'ONVIF', user: d.UserName || 'admin', pass: d.PassWord || '', stream: d.StreamType || 'MAIN', main: d.MainRtspUrl || '', sub: d.SubRtspUrl || '', ...pre } };
    render(); body.scrollTop = 0;
  }
  async function save() {
    const { i, f } = editing, el = k => $('#cf_' + k, body);
    for (const k of Object.keys(f)) f[k] = el(k) ? (el(k).type === 'checkbox' ? el(k).checked : el(k).value.trim()) : f[k];
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(f.ip) && !/^[\w.-]+$/.test(f.ip)) return toast(t('Enter a valid IP address'), 'bad');
    if (!(+f.port >= 1 && +f.port <= 65535)) return toast(t('Port must be 1–65535'), 'bad');
    const old = decOf(i);
    if (old && v3[i].Enable && !confirm(t('Channel {0} is in use. Changing it reconnects the camera. Continue?', i + 1))) return;
    const dec = { Channel: 0, DevType: 'IPC', Interval: 10, MacAddr: '', SerialNo: '', TransModel: 0, ...old, ConfName: f.name.slice(0, 32), Enable: true, IPAddress: f.ip, Port: +f.port, Protocol: f.proto, UserName: f.user, PassWord: f.pass, StreamType: f.stream, MainRtspUrl: f.main, SubRtspUrl: f.sub };
    const next = JSON.parse(JSON.stringify(v3));
    const conn = next[i] && next[i].Decoder ? next[i] : emptyConn();
    Object.assign(conn, { ConnType: 'SINGLE', Decoder: [dec], Enable: f.enable, SingleConnId: '0x00000001' });
    next[i] = conn;
    write(next, t('Channel {0} saved', i + 1));
  }
  async function remove(i) {
    if (!confirm(t('Remove the camera from channel {0}?', i + 1))) return;
    const next = JSON.parse(JSON.stringify(v3)); next[i] = emptyConn();
    write(next, t('Channel {0} cleared', i + 1));
  }
  async function search() {
    subnet = $('#subnet', body).value.trim(); searching = true; found = null; render();
    try { found = (await api('/api/discover?subnet=' + encodeURIComponent(subnet))).devices; } catch (e) { toast(e.message, 'bad'); found = []; }
    searching = false; render();
  }
  function useDevice(d, i) {
    const port = d.kind === 'ONVIF' ? +((/:(\d+)\//.exec(d.xaddr || '') || [])[1] || 80) : d.kind === 'Xiongmai' ? (d.port || 34567) : (d.ports.includes(554) ? 554 : (d.ports[0] || 80));
    openEdit(i, { ip: d.ip, port, proto: d.kind === 'ONVIF' ? 'ONVIF' : d.kind === 'Xiongmai' ? 'NETIP' : 'RTSP', name: d.name || d.model || d.ip, main: d.kind === 'RTSP' ? `rtsp://${d.ip}:554/` : '', sub: '' });
  }
  const fld = (label, el) => h('div', { class: 'row' }, h('label', {}, label), el);
  function form() {
    const { i, f } = editing, id = k => 'cf_' + k;
    const dl = h('datalist', { id: 'protos' }, ['ONVIF', 'NETIP', 'RTSP'].map(x => h('option', { value: x })));
    const pw = h('input', { id: id('pass'), type: 'password', value: f.pass, autocomplete: 'off' });
    return h('div', { class: 'card' }, h('h3', { style: 'margin:0 0 6px' }, `${t('Channel {0}', i + 1)} · ${(status[i] && status[i].ChnName) || ''}`), dl,
      fld(t('Enabled'), h('input', { id: id('enable'), type: 'checkbox', checked: f.enable })),
      fld(t('Name'), h('input', { id: id('name'), type: 'text', value: f.name, maxlength: 32 })),
      fld(t('Protocol'), h('input', { id: id('proto'), type: 'text', value: f.proto, list: 'protos' })),
      fld(t('IP address / host'), h('input', { id: id('ip'), type: 'text', value: f.ip })),
      fld(t('Port'), h('input', { id: id('port'), type: 'number', value: f.port })),
      fld(t('Username'), h('input', { id: id('user'), type: 'text', value: f.user, autocomplete: 'off' })),
      fld(t('Password'), h('span', {}, pw, ' ', h('button', { class: 'btn', type: 'button', onclick: e => { pw.type = pw.type === 'password' ? 'text' : 'password'; e.target.textContent = pw.type === 'password' ? t('Show') : t('Hide'); } }, t('Show')))),
      fld(t('Stream'), h('select', { id: id('stream'), style: 'max-width:420px' }, ['MAIN', 'SUB'].map(x => h('option', { value: x, selected: x === f.stream }, x === 'MAIN' ? t('Main stream') : t('Extra stream'))))),
      /RTSP/i.test(f.proto) ? fld(t('Main RTSP URL'), h('input', { id: id('main'), type: 'text', value: f.main, style: 'max-width:520px' })) : null,
      /RTSP/i.test(f.proto) ? fld(t('Sub RTSP URL'), h('input', { id: id('sub'), type: 'text', value: f.sub, style: 'max-width:520px' })) : null,
      h('p', { style: 'margin-top:14px' }, h('button', { class: 'btn pri', onclick: save }, t('Save')), ' ', h('button', { class: 'btn', onclick: () => { editing = null; render(); } }, t('Cancel'))),
      h('p', { class: 'mut', style: 'font-size:12px' }, t('ONVIF suits most IP cameras (port 80 or 8000/8899). The NVR takes a few seconds to connect after saving.')));
  }
  function render() {
    const rows = [];
    for (let i = 0; i < nCh; i++) {
      const st = status[i] || {}, d = decOf(i), enabled = v3[i] && v3[i].Enable;
      const [label, cls] = CH_STATUS[st.Status] ? [t(CH_STATUS[st.Status][0]), CH_STATUS[st.Status][1]] : [st.Status || '—', ''];
      rows.push(h('tr', {}, h('td', {}, `${i + 1}`), h('td', {}, st.ChnName || `D0${i + 1}`),
        h('td', {}, h('span', { class: 'pill ' + cls }, label)),
        h('td', {}, d ? h('div', {}, h('b', {}, d.ConfName || t('Camera')), h('div', { class: 'mut' }, `${d.IPAddress}:${d.Port} · ${d.Protocol}${enabled ? '' : ' · ' + t('disabled')}`)) : h('span', { class: 'mut' }, t('No camera'))),
        h('td', { class: 'mut' }, st.CurRes && st.CurRes !== 'Unknown' ? st.CurRes : '—'),
        h('td', { style: 'white-space:nowrap;text-align:right' }, h('button', { class: 'btn', onclick: () => openEdit(i) }, d ? t('Edit') : t('Add')), d ? [' ', h('button', { class: 'btn dng', onclick: () => remove(i) }, t('Remove'))] : null)));
    }
    const used = new Set(v3.map(c => c && c.Decoder && c.Decoder[0] && c.Decoder[0].IPAddress).filter(Boolean));
    const freeCh = Array.from({ length: nCh }, (_, i) => i).filter(i => !decOf(i));
    const res = searching ? h('p', { class: 'mut' }, t('Searching… (about 10 seconds)')) : found == null ? null :
      found.length ? h('table', {}, h('thead', {}, h('tr', {}, [N_('IP address'), N_('Type'), N_('Name / model'), N_('Open ports'), '', ''].map(x => h('th', {}, x && t(x))))), h('tbody', {}, found.map(d => {
        const sel = h('select', {}, (freeCh.length ? freeCh : [...Array(nCh).keys()]).map(i => h('option', { value: i }, t('Channel {0}', i + 1))));
        return h('tr', {}, h('td', {}, d.ip), h('td', {}, d.kind), h('td', {}, [d.name, d.model].filter(Boolean).join(' · ') || '—'), h('td', { class: 'mut' }, d.ports.join(', ') || '—'),
          h('td', {}, used.has(d.ip) ? h('span', { class: 'pill ok' }, t('already added')) : null), h('td', { style: 'white-space:nowrap;text-align:right' }, sel, ' ', h('button', { class: 'btn', onclick: () => useDevice(d, +sel.value) }, t('Add'))));
      }))) : h('p', { class: 'mut' }, t('No cameras found on that network.'));
    body.replaceChildren(...[
      h('div', { class: 'card' }, h('h3', { style: 'margin:0 0 10px' }, t('Channels')), h('table', {}, h('thead', {}, h('tr', {}, ['#', N_('Channel'), N_('Status'), N_('Camera'), N_('Resolution'), ''].map(x => h('th', {}, x && t(x))))), h('tbody', {}, rows))),
      editing ? form() : null,
      h('div', { class: 'card' }, h('h3', { style: 'margin:0 0 6px' }, t('Auto search')),
        h('p', { class: 'mut', style: 'margin:0 0 10px' }, t('Looks for ONVIF, Xiongmai and RTSP cameras on a network (first three numbers of the address, e.g. 192.168.30).')),
        h('p', {}, h('input', { id: 'subnet', type: 'text', value: subnet, style: 'width:150px' }), '.1–254 ', h('button', { class: 'btn pri', disabled: searching, onclick: search }, searching ? t('Searching…') : t('Search'))), res)].filter(Boolean));
  }
  load();
  return { el: root };
}

/* ---------- Users & groups (accounts live inside the NVR) ---------- */
const AUTH_LABEL = {
  ShutDown: N_('Shut down / reboot'), ChannelTitle: N_('Channel titles'), RecordConfig: N_('Record settings'), Backup: N_('Backup'), StorageManager: N_('Disk management'),
  Account: N_('Manage accounts'), SysInfo: N_('System info'), QueryLog: N_('View logs'), DelLog: N_('Clear logs'), SysUpgrade: N_('Firmware upgrade'), AutoMaintain: N_('Auto maintenance'),
  TourConfig: N_('Tour settings'), TVadjustConfig: N_('TV adjust'), GeneralConfig: N_('General settings'), EncodeConfig: N_('Encode settings'), CommConfig: N_('Serial / comm settings'),
  NetConfig: N_('Network settings'), AlarmConfig: N_('Alarm settings'), VideoConfig: N_('Video settings'), PtzConfig: N_('PTZ settings'), PTZControl: N_('PTZ control'),
  DefaultConfig: N_('Restore defaults'), Talk_01: N_('Two-way talk'), DigitalManager: N_('Cameras (digital channels)'), ImExport: N_('Import / export config'),
};
function authLabel(a) {
  const m = /^(Monitor|Replay)_(\d+)$/.exec(a);
  return m ? (m[1] === 'Monitor' ? t('Live view · channel {0}', +m[2]) : t('Playback · channel {0}', +m[2])) : (AUTH_LABEL[a] ? t(AUTH_LABEL[a]) : a);
}
function permPicker(all, start) {
  const boxes = new Map();
  const mk = a => { const cb = h('input', { type: 'checkbox' }); cb.checked = start.includes(a); boxes.set(a, cb); return h('label', { class: 'chk' }, cb, ' ', authLabel(a)); };
  const cam = all.filter(a => /^(Monitor|Replay)_/.test(a)), sys = all.filter(a => !/^(Monitor|Replay)_/.test(a));
  const all_ = v => boxes.forEach(cb => { cb.checked = v; });
  const el = h('div', {},
    h('p', { style: 'margin:0 0 6px' }, h('button', { class: 'btn', type: 'button', onclick: () => all_(true) }, t('All')), ' ', h('button', { class: 'btn', type: 'button', onclick: () => all_(false) }, t('None'))),
    h('div', { class: 'mut', style: 'margin:6px 0 2px' }, t('Cameras')), h('div', { class: 'perm' }, cam.map(mk)),
    h('div', { class: 'mut', style: 'margin:10px 0 2px' }, t('System')), h('div', { class: 'perm' }, sys.map(mk)));
  return { el, get: () => [...boxes].filter(([, cb]) => cb.checked).map(([a]) => a), set: list => boxes.forEach((cb, a) => { cb.checked = list.includes(a); }) };
}
function usersView() {
  let D = null, ed = null;
  const body = h('div', { class: 'scroll' });
  const root = h('div', { class: 'view' }, h('div', { class: 'bar' }, h('strong', {}, t('Users')), h('span', { class: 'mut' }, t('Accounts stored in the NVR')), h('span', { class: 'grow' }), h('button', { class: 'btn', onclick: () => load() }, t('Refresh'))), body);
  const fld = (label, el) => h('div', { class: 'row' }, h('label', {}, label), el);
  async function load(keep) {
    try { D = await api('/api/users'); if (!keep) ed = null; render(); }
    catch (e) { body.replaceChildren(t('Error: {0}', e.message)); }
  }
  async function act(req, msg) {
    try { const r = await api('/api/users', req); toast(msg, 'ok'); return r; }
    catch (e) { toast(e.message, 'bad'); return null; }
  }
  const pwInputs = () => {
    const a = h('input', { type: 'password', autocomplete: 'new-password' }), b = h('input', { type: 'password', autocomplete: 'new-password' });
    const show = h('button', { class: 'btn', type: 'button', onclick: e => { const ty = a.type === 'password' ? 'text' : 'password'; a.type = b.type = ty; e.target.textContent = ty === 'password' ? t('Show') : t('Hide'); } }, t('Show'));
    return { a, b, show, check() { if (a.value.length < 6 || a.value.length > 32) { toast(t('Password must be 6–32 characters'), 'bad'); return null; } if (a.value !== b.value) { toast(t('The two passwords differ'), 'bad'); return null; } return a.value; } };
  };
  const cancel = h('button', { class: 'btn', type: 'button', onclick: () => { ed = null; render(); } }, t('Cancel'));

  function myPasswordForm() {
    const cur = h('input', { type: 'password', autocomplete: 'current-password' }), pw = pwInputs();
    return h('div', { class: 'card' }, h('h3', { style: 'margin:0 0 6px' }, t('Change my password')),
      fld(t('Current password'), cur), fld(t('New password'), pw.a), fld(t('Repeat new password'), pw.b), fld('', pw.show),
      h('p', { class: 'mut', style: 'font-size:12px' }, t('You will be signed out and must sign in again with the new password.')),
      h('p', {}, h('button', { class: 'btn pri', onclick: async () => {
        const n = pw.check(); if (!n) return;
        if (!cur.value) return toast(t('Enter your current password'), 'bad');
        const r = await act({ action: 'password', old: cur.value, new: n }, t('Password changed'));
        if (r) setTimeout(() => { location.href = '/login.html'; }, 900);
      } }, t('Change password')), ' ', cancel));
  }
  function userForm() {
    const add = ed.mode === 'add', u = ed.u || {}, groups = D.groups;
    const name = h('input', { type: 'text', value: u.name || '', maxlength: 16, disabled: !add, autocomplete: 'off' });
    const grp = h('select', {}, groups.map(g => h('option', { value: g.name, selected: g.name === (u.group || 'user') }, g.name)));
    const memo = h('input', { type: 'text', value: u.memo || '', maxlength: 32 });
    const share = h('input', { type: 'checkbox', checked: u.sharable !== false });
    const g0 = groups.find(g => g.name === grp.value);
    const perms = permPicker(D.authorities, u.authority || (g0 ? g0.authority : []));
    grp.onchange = () => { if (add) { const g = groups.find(x => x.name === grp.value); if (g) perms.set(g.authority); } };
    const pw = add ? pwInputs() : null;
    return h('div', { class: 'card' }, h('h3', { style: 'margin:0 0 6px' }, add ? t('Add user') : `${t('Edit user')} · ${u.name}`),
      fld(t('User name'), name), pw ? fld(t('Password'), pw.a) : null, pw ? fld(t('Repeat password'), pw.b) : null, pw ? fld('', pw.show) : null,
      fld(t('Group'), grp), fld(t('Memo'), memo), fld(t('Several sign-ins at once'), share),
      h('div', { style: 'margin:8px 0 4px' }, h('b', {}, t('Permissions')), h('span', { class: 'mut' }, add ? '  ' + t('(filled from the group, change as needed)') : '')), perms.el,
      h('p', { style: 'margin-top:14px' }, h('button', { class: 'btn pri', onclick: async () => {
        const req = { action: add ? 'add' : 'modify', name: name.value.trim(), group: grp.value, memo: memo.value.trim(), sharable: share.checked, authority: perms.get() };
        if (add) { const p = pw.check(); if (!p) return; req.password = p; }
        if (await act(req, add ? t('User added') : t('User saved'))) load();
      } }, t('Save')), ' ', cancel));
  }
  function resetForm() {
    const pw = pwInputs();
    return h('div', { class: 'card' }, h('h3', { style: 'margin:0 0 6px' }, `${t('Set new password')} · ${ed.u.name}`),
      fld(t('New password'), pw.a), fld(t('Repeat new password'), pw.b), fld('', pw.show),
      h('p', { class: 'mut', style: 'font-size:12px;max-width:560px' }, t('The NVR only lets a person change their own password. So this removes the account and creates it again with the same group and permissions. They are signed out.')),
      h('p', {}, h('button', { class: 'btn pri', onclick: async () => {
        const p = pw.check(); if (!p) return;
        if (!confirm(t('Re-create "{0}" with the new password?', ed.u.name))) return;
        if (await act({ action: 'reset', name: ed.u.name, password: p }, t('Password set'))) load();
      } }, t('Set password')), ' ', cancel));
  }
  function groupForm() {
    const add = ed.mode === 'add', g = ed.g || {};
    const name = h('input', { type: 'text', value: g.name || '', maxlength: 16, disabled: !add, autocomplete: 'off' });
    const memo = h('input', { type: 'text', value: g.memo || '', maxlength: 32 });
    const perms = permPicker(D.authorities, g.authority || []);
    return h('div', { class: 'card' }, h('h3', { style: 'margin:0 0 6px' }, add ? t('Add group') : `${t('Edit group')} · ${g.name}`),
      fld(t('Group name'), name), fld(t('Memo'), memo),
      h('div', { style: 'margin:8px 0 4px' }, h('b', {}, t('Permissions')), h('span', { class: 'mut' }, '  ' + t('(new users in this group start with these)'))), perms.el,
      h('p', { style: 'margin-top:14px' }, h('button', { class: 'btn pri', onclick: async () => {
        if (await act({ action: add ? 'gadd' : 'gmodify', name: name.value.trim(), memo: memo.value.trim(), authority: perms.get() }, t('Group saved'))) load();
      } }, t('Save')), ' ', cancel));
  }
  const summary = a => a.length === 1 ? t('1 permission') : a.length ? t('{0} permissions', a.length) : t('none');
  function render() {
    const me = D.me, cards = [];
    cards.push(h('div', { class: 'card' }, h('h3', { style: 'margin:0 0 8px' }, t('My account')),
      h('div', { class: 'kv' }, h('div', {}, t('Signed in as')), h('div', {}, me.name), h('div', {}, t('Group')), h('div', {}, me.group || '—'), h('div', {}, t('May manage accounts')), h('div', {}, me.canManage ? t('Yes') : t('No'))),
      me.canManage ? h('p', {}, h('button', { class: 'btn', onclick: () => { ed = { kind: 'me' }; render(); body.scrollTop = body.scrollHeight; } }, t('Change my password'))) : null));
    if (ed && ed.kind === 'me') cards.push(myPasswordForm());
    if (me.canManage) {
      cards.push(h('div', { class: 'card' }, h('h3', { style: 'margin:0 0 10px' }, t('Users'), ' ', h('button', { class: 'btn pri', style: 'margin-left:10px', onclick: () => { ed = { kind: 'user', mode: 'add' }; render(); body.scrollTop = body.scrollHeight; } }, t('Add user'))),
        h('table', {}, h('thead', {}, h('tr', {}, [N_('User'), N_('Group'), N_('Memo'), N_('Permissions'), ''].map(x => h('th', {}, x && t(x))))),
          h('tbody', {}, D.users.map(u => h('tr', {}, h('td', {}, h('b', {}, u.name), u.name === me.name ? h('span', { class: 'pill ok', style: 'margin-left:8px' }, t('you')) : null), h('td', {}, u.group), h('td', { class: 'mut' }, u.memo || '—'), h('td', { class: 'mut' }, summary(u.authority)),
            h('td', { style: 'white-space:nowrap;text-align:right' },
              h('button', { class: 'btn', onclick: () => { ed = { kind: 'user', mode: 'edit', u }; render(); body.scrollTop = body.scrollHeight; } }, t('Edit')), ' ',
              u.name === me.name ? null : [h('button', { class: 'btn', onclick: () => { ed = { kind: 'reset', u }; render(); body.scrollTop = body.scrollHeight; } }, t('Password')), ' ',
                u.reserved ? null : h('button', { class: 'btn dng', onclick: async () => { if (confirm(t('Delete user "{0}"?', u.name)) && await act({ action: 'delete', name: u.name }, t('User deleted'))) load(); } }, t('Delete'))])))))));
      if (ed && ed.kind === 'user') cards.push(userForm());
      if (ed && ed.kind === 'reset') cards.push(resetForm());
      cards.push(h('div', { class: 'card' }, h('h3', { style: 'margin:0 0 10px' }, t('Groups'), ' ', h('button', { class: 'btn', style: 'margin-left:10px', onclick: () => { ed = { kind: 'group', mode: 'add' }; render(); body.scrollTop = body.scrollHeight; } }, t('Add group'))),
        h('table', {}, h('thead', {}, h('tr', {}, [N_('Group'), N_('Memo'), N_('Users'), N_('Permissions'), ''].map(x => h('th', {}, x && t(x))))),
          h('tbody', {}, D.groups.map(g => h('tr', {}, h('td', {}, h('b', {}, g.name)), h('td', { class: 'mut' }, g.memo || '—'), h('td', { class: 'mut' }, D.users.filter(u => u.group === g.name).length), h('td', { class: 'mut' }, summary(g.authority)),
            h('td', { style: 'white-space:nowrap;text-align:right' }, h('button', { class: 'btn', onclick: () => { ed = { kind: 'group', mode: 'edit', g }; render(); body.scrollTop = body.scrollHeight; } }, t('Edit')), ' ',
              g.name === 'admin' || g.name === 'user' ? null : h('button', { class: 'btn dng', onclick: async () => { if (confirm(t('Delete group "{0}"?', g.name)) && await act({ action: 'gdelete', name: g.name }, t('Group deleted'))) load(); } }, t('Delete')))))))));
      if (ed && ed.kind === 'group') cards.push(groupForm());
    } else {
      cards.push(h('p', { class: 'mut' }, t('Your account has no “Manage accounts” permission, so the NVR will not let it list or change accounts. Sign in as an administrator to manage users.')));
    }
    body.replaceChildren(...cards.filter(Boolean));
  }
  load();
  return { el: root };
}

/* ---------- Storage ---------- */
function storageView() {
  const body = h('div', { class: 'scroll' }), root = h('div', { class: 'view' }, h('div', { class: 'bar' }, h('strong', {}, t('Storage')), h('span', { class: 'grow' }), h('button', { class: 'btn', onclick: load }, t('Refresh'))), body);
  const gb = mb => (mb / 1024).toFixed(1) + ' GB';
  async function load() {
    body.replaceChildren(t('Loading…'));
    try {
      const i = await api('/api/info'); body.replaceChildren();
      const ow = i.general && i.general.OverWrite;
      i.storage.forEach((disk, di) => disk.Partition.forEach((p, pi) => {
        const tot = parseInt(p.TotalSpace, 16), rem = parseInt(p.RemainSpace, 16);
        if (!tot) return;
        const used = tot - rem, none = p.NewStartTime.startsWith('0000');
        const cf = h('input', { type: 'text', placeholder: t('type FORMAT'), style: 'width:130px' }), fb = h('button', { class: 'btn dng', disabled: true, onclick: async () => {
          try { const r = await api('/api/storage', { action: 'Clear', part: di, serial: pi, confirm: 'FORMAT' }); toast(t('Format: Ret {0}', r.ret), r.ret === 100 ? 'ok' : 'bad'); load(); } catch (e) { toast(e.message, 'bad'); } } }, t('Format disk'));
        cf.oninput = () => { fb.disabled = cf.value !== 'FORMAT'; };
        body.append(h('div', { class: 'card' }, h('h3', { style: 'margin:0 0 10px' }, t('Disk {0} · partition {1}', di + 1, pi + 1) + (p.IsCurrent ? ' ' + t('(recording)') : '')),
          h('div', { class: 'meter' }, h('i', { style: `width:${used / tot * 100}%` })),
          h('p', { class: 'mut' }, t('{0} used of {1} · {2} free ({3}%)', gb(used), gb(tot), gb(rem), (rem / tot * 100).toFixed(0))),
          h('div', { class: 'kv' }, h('div', {}, t('Status')), h('div', {}, p.Status === 0 ? t('OK') : t('Code {0}', p.Status)), h('div', {}, t('Recordings from')), h('div', {}, none ? '—' : p.NewStartTime), h('div', {}, t('Recordings to')), h('div', {}, none ? '—' : p.NewEndTime), h('div', {}, t('Overwrite policy')), h('div', {}, ow ? (OPT_LABEL[ow] ? t(OPT_LABEL[ow]) : ow) : '?')),
          h('p', { style: 'margin-top:14px' }, h('span', { class: 'mut' }, t('Erase all recordings on this disk:') + ' '), cf, ' ', fb)));
      }));
      if (!body.children.length) body.append(h('p', { class: 'mut' }, t('No disk reported.')));
    } catch (e) { body.replaceChildren(t('Error: {0}', e.message)); }
  }
  load();
  return { el: root };
}

/* ---------- Backup, restore and firmware cards (System page) ---------- */
function cfgLabel(name) {
  if (name === 'NetWork.RemoteDeviceV3') return t('Cameras (channel setup)');
  const m = /\.\[(\d+)\]$/.exec(name), key = m ? name.replace(/\.\[\d+\]$/, '.[#]') : name;
  for (const [g, items] of PAGES) for (const it of items) if (it[1] === key) return `${t(g)} › ${t(it[0])}${m ? ' · ' + t('channel {0}', +m[1] + 1) : ''}`;
  return name;
}
function backupCard(sys) {
  const out = h('div', {});
  const risky = n => /^NetWork\.(NetCommon|NetDHCP|NetDNS|NetPPPoE)$/.test(n);
  const pick = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: e => { const f = e.target.files[0]; e.target.value = ''; if (f) loadFile(f); } });
  async function loadFile(file) {
    let data;
    try { data = JSON.parse(await file.text()); } catch { return toast(t('That file is not a backup'), 'bad'); }
    if (!data || data.format !== 'nvr-viewer-backup' || !data.config) return toast(t('That file was not made by this app'), 'bad');
    try { const pv = await api('/api/restore', { action: 'preview', config: data.config }); showPlan(data, pv.items); }
    catch (e) { toast(e.message, 'bad'); }
  }
  function showPlan(data, items) {
    const diff = items.filter(x => x.state === 'differs'), boxes = new Map();
    const other = data.device && data.device.serial && sys.SerialNo && data.device.serial !== sys.SerialNo;
    const head = h('p', { class: 'mut' }, t('Backup made {0}', data.created ? new Date(data.created).toLocaleString('sv') : '?') + (data.device && data.device.firmware ? ' · ' + t('firmware {0}', data.device.firmware) : ''));
    if (!diff.length) return out.replaceChildren(head, h('p', {}, t('Nothing to restore: the NVR already matches this file.')), h('p', {}, h('button', { class: 'btn', onclick: () => out.replaceChildren() }, t('Close'))));
    const rows = diff.map(it => {
      const cb = h('input', { type: 'checkbox', checked: !risky(it.name) }); boxes.set(it.name, cb);
      return h('tr', {}, h('td', {}, cb), h('td', {}, cfgLabel(it.name), risky(it.name) ? h('span', { class: 'pill bad', style: 'margin-left:8px' }, t('network address')) : null));
    });
    const apply = h('button', { class: 'btn pri', onclick: async () => {
      const names = [...boxes].filter(([, cb]) => cb.checked).map(([n]) => n);
      if (!names.length) return toast(t('Nothing selected'), 'bad');
      if (names.some(risky) && !confirm(t('You selected network address settings. If they differ, the NVR may change address and this app will lose it. Continue?'))) return;
      if (!confirm(names.length > 1 ? t('Write {0} settings to the NVR?', names.length) : t('Write 1 setting to the NVR?'))) return;
      apply.disabled = true;
      try {
        const r = await api('/api/restore', { action: 'apply', config: data.config, names });
        if (r.failed.length) toast(t('{0} restored, {1} refused: {2}', r.done.length, r.failed.length, r.failed.map(f => cfgLabel(f.name) + ' (Ret ' + f.ret + ')').join(', ')), 'bad');
        else toast(r.done.length === 1 ? t('1 setting restored') : t('{0} settings restored', r.done.length), 'ok');
        out.replaceChildren();
      } catch (e) { toast(e.message, 'bad'); apply.disabled = false; }
    } }, t('Restore selected'));
    out.replaceChildren(...[head, other ? h('div', { class: 'note' }, t('This backup came from a different NVR. Check the list carefully.')) : null,
      h('p', {}, diff.length > 1 ? t('{0} settings differ from what is on the NVR now ({1} already match). Tick what to restore:', diff.length, items.length - diff.length) : t('1 setting differs from what is on the NVR now ({0} already match). Tick what to restore:', items.length - diff.length)),
      h('table', {}, h('tbody', {}, rows)), h('p', {}, apply, ' ', h('button', { class: 'btn', onclick: () => out.replaceChildren() }, t('Cancel')))].filter(Boolean));
  }
  return h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, t('Backup & restore')),
    h('p', { class: 'mut', style: 'margin-top:0;max-width:640px' }, t('Saves settings (general, network, cameras, recording, alarms, image) to a file. User accounts are not included. The file contains camera and email passwords, so keep it private.')),
    h('p', {}, h('a', { class: 'btn pri', href: '/api/backup', download: '', style: 'text-decoration:none;display:inline-block' }, t('Download backup')), ' ', h('button', { class: 'btn', onclick: () => pick.click() }, t('Restore from file…')), pick), out);
}
function firmwareCard(sys) {
  return h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, t('Firmware')),
    h('div', { class: 'kv' }, h('div', {}, t('Installed version')), h('div', {}, String(sys.SoftWareVersion || '—')), h('div', {}, t('Build date')), h('div', {}, String(sys.BuildTime || '—')), h('div', {}, t('Hardware')), h('div', {}, String(sys.HardWare || '—'))),
    h('p', { class: 'mut', style: 'max-width:640px' }, t('Flashing firmware is not offered here. A wrong or interrupted file can leave the NVR unable to start, and it cannot be tested safely without the exact file for this model. Download a backup first and use the manufacturer’s tool or the NVR’s local menu (Maintain › Upgrade, USB stick) for updates.')));
}


function timeSyncBox() {
  const box = h('div', { class: 'tsync' });
  async function draw() {
    let c; try { c = await api('/api/timesync'); } catch (e) { return box.replaceChildren(t('Error: {0}', e.message)); }
    const st = c.state || {}, ago = at => { const s = Math.round((Date.now() - at) / 1000); return s < 90 ? t('just now') : s < 5400 ? t('{0} min ago', Math.round(s / 60)) : t('{0} h ago', Math.round(s / 3600)); };
    const save = async (ev) => { try { await api('/api/timesync', { enabled: on.checked, everyMin: +every.value, background: on.checked && bg.checked, replace: !!(ev && ev.target === bg) }); toast(on.checked ? t('Auto sync on') : t('Auto sync off'), 'ok'); setTimeout(draw, 1500); } catch (e) { toast(e.message, 'bad'); } };
    const on = h('input', { type: 'checkbox', checked: !!c.enabled, onchange: save });
    const bg = h('input', { type: 'checkbox', checked: !!c.background, disabled: !c.enabled, onchange: save });
    const every = h('select', { onchange: save }, [[5, N_('5 minutes')], [15, N_('15 minutes')], [60, N_('hour')], [360, N_('6 hours')], [1440, N_('day')]].map(([m, l]) => h('option', { value: m, selected: m === c.everyMin }, t(l))));
    // 時刻同期の状態。サーバーの英語のメッセージは errorKey / errorArgs があれば差し込みつきで訳す
    const stErr = st.error ? I18N.err({ error: st.error, key: st.errorKey, args: st.errorArgs }) : '';
    const drift = Math.abs(st.driftSec), how = Math.abs(st.driftSec) <= 2 ? t('clock was right') : st.driftSec > 0 ? t('was {0} s behind', drift) : t('was {0} s ahead', drift);
    const line = !c.enabled ? t('Off') : st.error ? t('Problem: {0}', stErr) : st.lastCheck ? (st.lastSet && Math.abs(st.driftSec) > 2 ? t('Checked {0}, {1}, corrected {2}', ago(st.lastCheck), how, ago(st.lastSet)) : t('Checked {0}, {1}', ago(st.lastCheck), how)) : t('Waiting for the first check…');
    box.replaceChildren(h('div', { class: 'f fsw', style: 'max-width:520px' }, h('label', {}, t('Always keep the NVR clock in sync with this computer')), h('label', { class: 'sw' }, on, h('span', {}))),
      h('p', { style: 'margin:10px 0 4px' }, t('Check every') + ' ', every), h('p', { class: st.error ? 'warn' : 'mut', style: 'margin:4px 0;font-size:12.5px' }, line),
      h('label', { style: 'display:flex;gap:8px;align-items:flex-start;max-width:560px;margin:8px 0' }, bg, h('span', {}, t('Keep syncing even when nobody is signed in to this app'), h('br'), h('small', { class: 'mut' }, c.background ? t('Using the login of {0}.', c.background.user) : t('Will use your login ({0}).', c.you)))),
      h('p', { class: 'mut', style: 'font-size:12px;max-width:560px' }, c.background
        ? t('The login of "{0}" is saved in plain text in the file timesync-login.json in this app\'s folder, so the server can check the clock on its own (also after a restart). Anyone who can read that folder can read it. Untick the box to delete it. Tip: use an NVR account that only needs to set the time. If that account\'s password changes, sign in and save again.', c.background.user)
        : c.maxSec ? t('Without the box ticked, the check only runs while someone is signed in, and the app keeps no passwords. It only changes the clock if it is more than 2 seconds off, and not by itself if it is more than {0} seconds off (set it by hand then).', c.maxSec)
        : t('Without the box ticked, the check only runs while someone is signed in, and the app keeps no passwords. It only changes the clock if it is more than 2 seconds off.')));
  }
  draw();
  return box;
}
/* ---------- System ---------- */
function systemView() {
  const body = h('div', { class: 'scroll' }), root = h('div', { class: 'view' }, h('div', { class: 'bar' }, h('strong', {}, t('System')), h('span', { class: 'grow' }), h('button', { class: 'btn', onclick: load }, t('Refresh'))), body);
  async function load() {
    body.replaceChildren(t('Loading…'));
    try {
      const i = await api('/api/info'), s = i.system, kv = [];
      const add = (k, v) => kv.push(h('div', {}, t(k)), h('div', {}, String(v)));
      add(N_('Device type'), i.login && i.login['DeviceType '] || s.DeviceType); add(N_('Hardware'), s.HardWare); add(N_('Serial number'), s.SerialNo); add(N_('Firmware'), s.SoftWareVersion); add(N_('Build time'), s.BuildTime);
      add(N_('Uptime'), (() => { const m = parseInt(s.DeviceRunTime, 16); return t('{0}d {1}h {2}m', Math.floor(m / 1440), Math.floor(m % 1440 / 60), m % 60); })());
      add(N_('Digital channels'), s.DigChannel); add(N_('Analog channels'), s.VideoInChannel); add(N_('Alarm in / out'), `${s.AlarmInChannel} / ${s.AlarmOutChannel}`); add(N_('Audio in'), s.AudioInChannel); add(N_('Machine name'), i.general && i.general.MachineName);
      const rb = h('button', { class: 'btn dng', disabled: true, onclick: async () => { try { const r = await api('/api/machine', { action: 'Reboot', confirm: 'REBOOT' }); toast(t('Reboot: Ret {0}', r.ret), r.ret === 100 ? 'ok' : 'bad'); } catch (e) { toast(e.message, 'bad'); } } }, t('Reboot NVR'));
      const rc = h('input', { type: 'text', placeholder: t('type REBOOT'), style: 'width:130px', oninput: () => { rb.disabled = rc.value !== 'REBOOT'; } });
      const sync = h('button', { class: 'btn', onclick: async () => { const d = new Date(); const tm = `${d.toLocaleDateString('en-CA')} ${d.toTimeString().slice(0, 8)}`; try { const r = await api('/api/time', { time: tm }); toast(t('Time set: Ret {0}', r.ret), r.ret === 100 ? 'ok' : 'bad'); load(); } catch (e) { toast(e.message, 'bad'); } } }, t('Set NVR time to this PC'));
      body.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'kv' }, kv)),
        h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, t('Time')), h('div', { class: 'kv' }, h('div', {}, t('NVR time')), h('div', {}, i.time), h('div', {}, t('This PC')), h('div', {}, new Date().toLocaleString('sv'))), h('p', {}, sync), timeSyncBox()),
        backupCard(s), firmwareCard(s),
        h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, t('Maintenance')), rc, ' ', rb));
    } catch (e) { body.replaceChildren(t('Error: {0}', e.message)); }
  }
  load();
  return { el: root };
}

/* ---------- shell ---------- */
const TAB_TITLE = { live: N_('Live'), cameras: N_('Cameras'), playback: N_('Playback'), events: N_('Events'), settings: N_('Settings'), storage: N_('Storage'), users: N_('Users'), system: N_('System') };
const VIEWS = { live: liveView, cameras: camerasView, playback: playbackView, events: eventsView, settings: settingsView, storage: storageView, users: usersView, system: systemView };
let current = null, seq = 0;
async function show(tab) {
  const my = ++seq;
  if (current && current.destroy) current.destroy();
  current = null; $('#view').replaceChildren();
  [...$('#nav').children].forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  $('#pageTitle').textContent = t(TAB_TITLE[tab]);
  store.set('tab', tab);
  const v = await VIEWS[tab]();
  if (my !== seq) { v.destroy && v.destroy(); return; }
  current = v; $('#view').append(v.el);
  if (v.el.querySelector('#liveGrid')) window.dispatchEvent(new Event('resize'));
}
function setBrand(n) { $('#brandName').textContent = n; document.title = n; }
async function signOut() { try { await api('/api/logout', {}); } catch {} location.href = '/login.html'; }
// 言語ファイルを読み終えてから最初の描画をする(読めなければ英語のまま)
I18N.ready.then(() => {
$('#nav').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) show(b.dataset.tab); });
setInterval(() => { $('#clock').textContent = new Date().toLocaleString('sv'); }, 1000);
setInterval(() => api('/api/state').then(s => { $('#dot').className = 'dot ' + (s.ok ? 'ok' : 'bad'); $('#nvrState').textContent = s.ok ? t('NVR connected') : t('NVR offline'); }).catch(() => { $('#dot').className = 'dot bad'; }), 8000);
$('#logout').onclick = signOut; $('#logout2').onclick = signOut;
api('/api/state').then(s => { $('#dot').className = 'dot ' + (s.ok ? 'ok' : 'bad'); }).catch(() => {});
api('/api/session').then(s => { if (s.user) { $('#userName').textContent = s.user; setBrand(s.name); } }).catch(() => {});
show(VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : store.get('tab', 'live'));
});
