// server.js を偽の DVR に向けて起動し、録画カレンダーと時刻の自動同期のふるまいを確かめる。
// 実行: node --test tests/*.test.mjs(Node 20 以上)。本物の DVR にはつながない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { startFakeDvr } from './fake-dvr.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = ms => new Promise(r => setTimeout(r, ms));

// アプリを一時ディレクトリに写して起動する(config.json などをリポジトリに書かないため)。
async function startApp(dvrPort, env = {}, { writeConfig = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsweb-test-'));
  for (const f of ['server.js', 'sofia.js', 'relay.js', 'mp4.js']) fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  fs.cpSync(path.join(ROOT, 'public'), path.join(dir, 'public'), { recursive: true });
  if (writeConfig) fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ host: '127.0.0.1', sofiaPort: dvrPort }));
  const port = await freePort();
  const proc = spawn(process.execPath, ['server.js'], { cwd: dir, env: { ...process.env, PORT: String(port), BIND: '127.0.0.1', RTSP_RELAY_PORT: '0', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; proc.stdout.on('data', d => { log += d; }); proc.stderr.on('data', d => { log += d; });
  for (let i = 0; i < 50 && !log.includes('NVR viewer'); i++) await sleep(100);
  const base = `http://127.0.0.1:${port}`;
  const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-NVR': '1' }, body: JSON.stringify({ user: 'admin', password: 'x' }) });
  assert.equal(login.status, 200, log);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const call = (p, body) => fetch(base + p, body ? { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-NVR': '1' }, body: JSON.stringify(body) } : { headers: { Cookie: cookie } }).then(r => r.json());
  // ログインの直後は DVR との制御接続がまだ無い(自動同期の確認は接続がある時だけ走る)。1 回問い合わせて接続を待つ。
  await call('/api/channels');
  return { call, base, dir, cookie, log: () => log, stop: () => { proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('録画カレンダーに応えない機種: 待たせずに「分からない」を返し、2 回続けて応えなければ問い合わせをやめる', async () => {
  const dvr = await startFakeDvr({ calendar: 'silent' });
  const app = await startApp(dvr.port);
  const asked = () => dvr.received.filter(m => m.mid === 1446).length;
  try {
    const t0 = Date.now();
    const r1 = await app.call('/api/days?ch=1&month=2026-12');
    assert.equal(r1.unsupported, true);
    assert.equal(r1.days, null);
    assert.ok(Date.now() - t0 < 9000, '5 秒の待ちで諦めること');
    assert.equal(asked(), 1);
    // 1 回だけでは決めつけない(一時的な遅れかもしれない)
    const r2 = await app.call('/api/days?ch=1&month=2026-11');
    assert.equal(r2.unsupported, true);
    assert.equal(asked(), 2, '1 回目のあとは問い合わせ直すこと');
    // 2 回続けて応えなかったので、しばらく問い合わせない
    const t1 = Date.now();
    const r3 = await app.call('/api/days?ch=1&month=2026-10');
    assert.equal(r3.unsupported, true);
    assert.ok(Date.now() - t1 < 1000, '3 回目はすぐ返ること');
    assert.equal(asked(), 2, '3 回目は DVR に問い合わせないこと');
    // タイムアウトで切った制御接続を作り直して、キャッシュの無い問い合わせが DVR に届くこと
    const before = dvr.received.filter(m => m.mid === 1452).length;
    const info = await app.call('/api/info');
    assert.ok(info.time, JSON.stringify(info));
    assert.equal(dvr.received.filter(m => m.mid === 1452).length, before + 1);
  } finally { app.stop(); await dvr.close(); }
});

test('録画カレンダーに応える機種: 録画のある日を返し、非対応と見なさない', async () => {
  const dvr = await startFakeDvr({ calendar: 'mask' });
  const app = await startApp(dvr.port);
  try {
    for (const m of ['2026-12', '2026-11']) {
      const r = await app.call(`/api/days?ch=1&month=${m}`);
      assert.equal(r.unsupported, undefined);
      assert.deepEqual(r.days, [1, 3]);
    }
    assert.equal(dvr.received.filter(m => m.mid === 1446).length, 2);
  } finally { app.stop(); await dvr.close(); }
});

test('録画カレンダーで「機能が無い」(Ret 605)を返す機種: 1 回で非対応と見なす', async () => {
  const dvr = await startFakeDvr({ calendar: 'ret605' });
  const app = await startApp(dvr.port);
  try {
    assert.equal((await app.call('/api/days?ch=1&month=2026-12')).unsupported, true);
    assert.equal((await app.call('/api/days?ch=1&month=2026-11')).unsupported, true);
    assert.equal(dvr.received.filter(m => m.mid === 1446).length, 1);
  } finally { app.stop(); await dvr.close(); }
});

test('自動同期: ずれが上限を超えたら時刻を書き込まず、理由を知らせる', async () => {
  const dvr = await startFakeDvr({ clockOffsetSec: 2 * 3600 });
  const app = await startApp(dvr.port, { TIMESYNC_MAX_SEC: '3600' });
  try {
    const r = await app.call('/api/timesync', { enabled: true, everyMin: 60 });
    assert.equal(r.maxSec, 3600);
    let st;
    for (let i = 0; i < 50; i++) { st = (await app.call('/api/timesync')).state; if (st.lastCheck) break; await sleep(100); }
    assert.ok(st.lastCheck, '確認が走ること');
    assert.ok(Math.abs(st.driftSec + 7200) <= 2, `ずれは約 -7200 秒: ${st.driftSec}`);
    assert.match(st.error, /limit of 3600s/);
    // 画面で訳すための元の英語の文と値も返す
    assert.match(st.errorKey, /limit of \{1\}s/);
    assert.equal(st.errorArgs[1], 3600);
    assert.equal(dvr.received.filter(m => m.mid === 1450 && m.name === 'OPTimeSetting').length, 0, '時刻を書き込まないこと');
  } finally { app.stop(); await dvr.close(); }
});

test('自動同期: 上限の内側のずれは合わせる', async () => {
  const dvr = await startFakeDvr({ clockOffsetSec: 30 });
  const app = await startApp(dvr.port);
  try {
    await app.call('/api/timesync', { enabled: true, everyMin: 60 });
    let st;
    for (let i = 0; i < 50; i++) { st = (await app.call('/api/timesync')).state; if (st.lastSet) break; await sleep(100); }
    assert.ok(st.lastSet, '時刻を合わせること');
    assert.equal(st.error, null);
    assert.equal(dvr.received.filter(m => m.mid === 1450 && m.name === 'OPTimeSetting').length, 1);
  } finally { app.stop(); await dvr.close(); }
});

// 自動同期を有効にして 1 回目の確認が終わるまで待ち、状態を返す
async function syncOnce(app) {
  await app.call('/api/timesync', { enabled: true, everyMin: 60 });
  let st;
  for (let i = 0; i < 50; i++) { st = (await app.call('/api/timesync')).state; if (st.lastCheck) break; await sleep(100); }
  return st;
}

test('TIMESYNC_MAX_SEC=0 は上限なし: 大きなずれも合わせる', async () => {
  const dvr = await startFakeDvr({ clockOffsetSec: 2 * 3600 });
  const app = await startApp(dvr.port, { TIMESYNC_MAX_SEC: '0' });
  try {
    assert.equal((await app.call('/api/timesync')).maxSec, null);
    const st = await syncOnce(app);
    assert.ok(st.lastSet, '合わせること');
    assert.equal(dvr.received.filter(m => m.mid === 1450 && m.name === 'OPTimeSetting').length, 1);
  } finally { app.stop(); await dvr.close(); }
});

test('TIMESYNC_MAX_SEC が空や数字でないときは既定の 3600 にする(上限なしにしない)', async () => {
  for (const v of ['', 'abc']) {
    const dvr = await startFakeDvr({ clockOffsetSec: 2 * 3600 });
    const app = await startApp(dvr.port, { TIMESYNC_MAX_SEC: v });
    try {
      assert.equal((await app.call('/api/timesync')).maxSec, 3600, `値 ${JSON.stringify(v)}`);
      const st = await syncOnce(app);
      assert.match(st.error, /limit of 3600s/);
      assert.equal(dvr.received.filter(m => m.mid === 1450 && m.name === 'OPTimeSetting').length, 0);
    } finally { app.stop(); await dvr.close(); }
  }
});

test('上限を超えたあと手で合わせたら、エラーの表示を消す', async () => {
  const dvr = await startFakeDvr({ clockOffsetSec: 2 * 3600 });
  const app = await startApp(dvr.port);
  try {
    const st = await syncOnce(app);
    assert.match(st.error, /limit/);
    const r = await app.call('/api/time', { time: '2026-12-30 12:00:00' });
    assert.equal(r.ret, 100);
    assert.equal((await app.call('/api/timesync')).state.error, null);
  } finally { app.stop(); await dvr.close(); }
});

test('NVR_HOST で接続先を固定すると、画面からは変えられない(DVR に届かないときも)', async () => {
  const dvr = await startFakeDvr();
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'nsweb-data-'));
  const app = await startApp(dvr.port, { NVR_HOST: '127.0.0.1', NVR_SOFIA_PORT: String(dvr.port), DATA_DIR: data }, { writeConfig: false });
  const post = (p, body) => fetch(app.base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-NVR': '1' }, body: JSON.stringify(body) });
  try {
    const setup = await (await fetch(app.base + '/api/setup')).json();
    assert.equal(setup.host, '127.0.0.1');
    assert.equal(setup.fixed, true);
    assert.equal(setup.canChange, false);
    await dvr.close();   // DVR に届かない状態(固定していなければ、ログインしていない人が接続先を変えられた)
    const r = await post('/api/nvr/set', { host: '192.168.0.99' });
    assert.equal(r.status, 403);
    assert.match((await r.json()).error, /fixed by NVR_HOST/);
    assert.equal((await post('/api/nvr/test', { host: '192.168.0.99' })).status, 403);
    // ログインしていても変えられない
    const signedIn = await fetch(app.base + '/api/nvr/set', { method: 'POST', headers: { Cookie: app.cookie, 'Content-Type': 'application/json', 'X-NVR': '1' }, body: JSON.stringify({ host: '192.168.0.99' }) });
    assert.equal(signedIn.status, 403);
    assert.equal((await fetch(app.base + '/api/nvr/find', { headers: { Cookie: app.cookie } })).status, 403);
    assert.equal((await (await fetch(app.base + '/api/setup')).json()).host, '127.0.0.1');
  } finally { app.stop(); fs.rmSync(data, { recursive: true, force: true }); }
});

test('DATA_DIR を渡すと、書き込むファイルはそこに置く(アプリのフォルダには書かない)', async () => {
  const dvr = await startFakeDvr();
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'nsweb-data-'));
  const app = await startApp(dvr.port, { NVR_HOST: '127.0.0.1', NVR_SOFIA_PORT: String(dvr.port), DATA_DIR: data }, { writeConfig: false });
  try {
    await app.call('/api/timesync', { enabled: true, everyMin: 60, background: true });
    for (const f of ['settings.json', 'timesync-login.json']) {
      assert.ok(fs.existsSync(path.join(data, f)), `${f} は DATA_DIR に`);
      assert.ok(!fs.existsSync(path.join(app.dir, f)), `${f} をアプリのフォルダには書かない`);
    }
  } finally { app.stop(); await dvr.close(); fs.rmSync(data, { recursive: true, force: true }); }
});

test('保存したログインは、保存したときの接続先にだけ使う(NVR_HOST を変えて再起動したら使わない)', async () => {
  const dvr = await startFakeDvr();
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'nsweb-data-'));
  // 前の DVR(192.168.0.50)で保存したログインと、接続先の書かれていない古い形
  for (const saved of [{ user: 'old', password: 'secret', host: '192.168.0.50', sofiaPort: 34567 }, { user: 'old', password: 'secret' }]) {
    fs.writeFileSync(path.join(data, 'timesync-login.json'), JSON.stringify(saved));
    const app = await startApp(dvr.port, { NVR_HOST: '127.0.0.1', NVR_SOFIA_PORT: String(dvr.port), DATA_DIR: data }, { writeConfig: false });
    try {
      assert.equal((await app.call('/api/timesync')).background, null, JSON.stringify(saved));
    } finally { app.stop(); }
  }
  // 今の接続先で保存したものは使う
  fs.writeFileSync(path.join(data, 'timesync-login.json'), JSON.stringify({ user: 'old', password: 'secret', host: '127.0.0.1', sofiaPort: dvr.port }));
  const app = await startApp(dvr.port, { NVR_HOST: '127.0.0.1', NVR_SOFIA_PORT: String(dvr.port), DATA_DIR: data }, { writeConfig: false });
  try {
    assert.deepEqual((await app.call('/api/timesync')).background, { user: 'old' });
  } finally { app.stop(); await dvr.close(); fs.rmSync(data, { recursive: true, force: true }); }
});

test('NVR_HOST や NVR_SOFIA_PORT が正しくなければ起動しない', async () => {
  for (const env of [{ NVR_HOST: ' ' }, { NVR_HOST: '127.0.0.1', NVR_SOFIA_PORT: '99999' }, { NVR_HOST: '127.0.0.1', NVR_RTSP_PORT: 'abc' }, { NVR_HOST: 'a b' }, { NVR_HOST: '127.0.0.1', PUBLIC_ORIGINS: 'dvr.lan' }]) {
    const proc = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(await freePort()), RTSP_RELAY_PORT: '0', DATA_DIR: os.tmpdir(), ...env }, stdio: 'ignore' });
    const code = await new Promise(r => { const t = setTimeout(() => { proc.kill(); r('running'); }, 3000); proc.on('exit', c => { clearTimeout(t); r(c); }); });
    assert.equal(code, 1, JSON.stringify(env));
  }
});

// WebSocket の握手を生の HTTP で試す(101 が返れば通った)
function upgrade(base, { host, origin, cookie }) {
  const u = new URL(base);
  return new Promise(resolve => {
    const req = http.request({ host: u.hostname, port: u.port, path: '/ws?ch=1&sub=1', headers: { Host: host, Origin: origin, Cookie: cookie, Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' } });
    req.on('upgrade', (res, sock) => { sock.destroy(); resolve(101); });
    req.on('response', res => { res.resume(); resolve(res.statusCode); });
    req.on('error', () => resolve('closed'));
    req.end();
  });
}

test('PUBLIC_ORIGINS: HTTPS のプロキシ越しの Host と Origin を許し、それ以外は断る', async () => {
  const dvr = await startFakeDvr();
  const app = await startApp(dvr.port, { NVR_HOST: '127.0.0.1', NVR_SOFIA_PORT: String(dvr.port), DATA_DIR: os.tmpdir(), PUBLIC_ORIGINS: 'https://dvr.lan' }, { writeConfig: false });
  try {
    const local = `127.0.0.1:${new URL(app.base).port}`;
    // プロキシが Host を保つ(dvr.lan、dvr.lan:443)
    assert.equal(await upgrade(app.base, { host: 'dvr.lan', origin: 'https://dvr.lan', cookie: app.cookie }), 101);
    assert.equal(await upgrade(app.base, { host: 'dvr.lan:443', origin: 'https://dvr.lan', cookie: app.cookie }), 101);
    // プロキシが Host を 127.0.0.1:PORT に書き換える
    assert.equal(await upgrade(app.base, { host: local, origin: 'https://dvr.lan', cookie: app.cookie }), 101);
    // 許していない Origin・Host は断る(握手では 403 を返さずに切る)
    assert.equal(await upgrade(app.base, { host: local, origin: 'https://evil.example', cookie: app.cookie }), 'closed');
    assert.equal(await upgrade(app.base, { host: 'evil.example', origin: 'https://evil.example', cookie: app.cookie }), 'closed');
    assert.equal(await upgrade(app.base, { host: 'dvr.lan:8443', origin: 'https://dvr.lan', cookie: app.cookie }), 'closed');
    // HTTP の Host も同じ
    const page = await new Promise(r => http.get({ host: '127.0.0.1', port: new URL(app.base).port, path: '/api/session', headers: { Host: 'dvr.lan' } }, res => { res.resume(); r(res.statusCode); }));
    assert.equal(page, 401);   // Host は通り、ログインしていないので 401
  } finally { app.stop(); await dvr.close(); }
});

test('言語ファイル: /locales/ja.json を JSON として配り、差し込みの数がキーと訳で合う', async () => {
  const dvr = await startFakeDvr();
  const app = await startApp(dvr.port);
  try {
    const r = await fetch(app.base + '/locales/ja.json');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /^application\/json/);
    const ja = await r.json();
    assert.equal(ja['Sign in'], 'サインイン');
    for (const [k, v] of Object.entries(ja)) {
      const marks = x => [...new Set(x.match(/\{\d+\}/g) || [])].sort().join();
      assert.equal(marks(v), marks(k), `差し込みが合わない: ${k}`);
    }
  } finally { app.stop(); await dvr.close(); }
});

test('画面で訳すために、数の入るメッセージは key と args も返す(error は値を入れた英語)', async () => {
  // DVR がパスワードの変更を断る(Ret 203)
  const dvr = await startFakeDvr({ rets: { 1488: 203 } });
  const app = await startApp(dvr.port);
  try {
    const r = await fetch(app.base + '/api/users', { method: 'POST', headers: { Cookie: app.cookie, 'Content-Type': 'application/json', 'X-NVR': '1' }, body: JSON.stringify({ action: 'password', old: 'x', new: 'abcdef' }) });
    assert.equal(r.status, 502);
    const j = await r.json();
    assert.equal(j.error, 'NVR refused the change (Ret 203)');
    assert.equal(j.key, 'NVR refused the change (Ret {0})');
    assert.deepEqual(j.args, [203]);
    // つながらないアドレス(TEST-NET。テストはネットワークなしで動く)
    const n = await app.call('/api/nvr/test', { host: '192.0.2.1' });
    assert.equal(n.ok, false);
    assert.match(n.key, /^Nothing answered at \{0\}:\{1\}\./);
    assert.deepEqual(n.args, ['192.0.2.1', 34567]);
    assert.match(n.error, /^Nothing answered at 192\.0\.2\.1:34567\./);
  } finally { app.stop(); await dvr.close(); }
});

test('録画カレンダーに応えない機種: ストレージの録画の期間を返し、日付が変わるまでためておく', async () => {
  const dvr = await startFakeDvr({ calendar: 'ret605' });
  const app = await startApp(dvr.port);
  const asked = () => dvr.received.filter(m => m.mid === 1020 && m.name === 'StorageInfo').length;
  try {
    const r1 = await app.call('/api/days?ch=1&month=2026-12');
    assert.equal(r1.unsupported, true);
    // 区画の中でいちばん前の始まりと、いちばん後の終わり。0000-… の区画は使わない
    assert.deepEqual(r1.range, { from: '2026-11-25 09:25:12', to: '2026-12-30 03:26:45' });
    const r2 = await app.call('/api/days?ch=2&month=2026-11');
    assert.deepEqual(r2.range, r1.range);
    assert.equal(asked(), 1, '2 回目は DVR に問い合わせないこと');
  } finally { app.stop(); await dvr.close(); }
});

test('録画の一覧: 終わった日はためてボリュームに残し、今日といちばん古い日はためない', async () => {
  const day = n => { const d = new Date(Date.now() + n * 864e5); const p = v => String(v).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
  const oldest = day(-30), past = day(-3), today = day(0);
  const storage = { OldStartTime: `${oldest} 09:00:00`, OldEndTime: `${today} 00:00:01`, NewStartTime: `${oldest} 09:00:00`, NewEndTime: `${today} 00:00:01` };
  const dvr = await startFakeDvr({ calendar: 'ret605', storage });
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'nsweb-data-'));
  let app = await startApp(dvr.port, { NVR_HOST: '127.0.0.1', NVR_SOFIA_PORT: String(dvr.port), DATA_DIR: data }, { writeConfig: false });
  const asked = d => dvr.received.filter(m => m.mid === 1440 && m.body.OPFileQuery.BeginTime.startsWith(d)).length;
  try {
    for (const d of [past, today, oldest]) {
      const a = await app.call(`/api/files?ch=2&date=${d}`), b = await app.call(`/api/files?ch=2&date=${d}`);
      assert.equal(a.length, 2); assert.deepEqual(a, b);
    }
    assert.equal(asked(past), 1, '終わった日は 2 回目を DVR に問い合わせない');
    assert.equal(asked(today), 2, '今日はまだ録画中なので毎回問い合わせる');
    assert.equal(asked(oldest), 2, 'いちばん古い日は上書きで消えていくので毎回問い合わせる');
    await new Promise(r => setTimeout(r, 1500));   // ファイルへの書き出しは 1 秒まとめる
    const saved = JSON.parse(fs.readFileSync(path.join(data, 'files-cache.json'), 'utf8'));
    assert.deepEqual(Object.keys(saved.days), [`1|${past}`]);
    // 起動し直しても、ためた一覧を使う
    app.stop(); app = await startApp(dvr.port, { NVR_HOST: '127.0.0.1', NVR_SOFIA_PORT: String(dvr.port), DATA_DIR: data }, { writeConfig: false });
    assert.equal((await app.call(`/api/files?ch=2&date=${past}`)).length, 2);
    assert.equal(asked(past), 1, '起動し直したあとも問い合わせない');
  } finally { app.stop(); await dvr.close(); }
});

test('MP4 のダウンロード: 同時に 1 本だけ、強制停止で切れる', async () => {
  const dvr = await startFakeDvr({ calendar: 'ret605' });   // 偽の DVR は録画の再生に映像を送らないので、ダウンロードは「途中」のまま
  const app = await startApp(dvr.port);
  const file = '/idea0/2026-12-29/001/01.00.00-01.59.59[H][@1][0].h264';
  const url = `/api/download?file=${encodeURIComponent(file)}&begin=2026-12-29%2001:00:00&end=2026-12-29%2001:59:59`;
  try {
    const first = fetch(app.base + url, { headers: { Cookie: app.cookie } });
    for (let i = 0; i < 30 && !(await app.call('/api/download/status')).active; i++) await new Promise(r => setTimeout(r, 100));
    const st = await app.call('/api/download/status');
    assert.equal(st.active.file, '01.00.00-01.59.59[H][@1][0].h264');
    assert.equal(st.active.user, 'admin');
    // 2 本目は断る(画面が訳せるよう key も返す)
    const second = await fetch(app.base + url, { headers: { Cookie: app.cookie } });
    assert.equal(second.status, 429);
    assert.equal((await second.json()).key, 'Another download is in progress. Wait for it to finish, or stop it.');
    // 強制停止は POST だけ(画面の印 X-NVR と JSON が要る)
    assert.equal((await fetch(app.base + '/api/download/stop', { method: 'POST', headers: { Cookie: app.cookie } })).status, 400);
    const r = await fetch(app.base + '/api/download/stop', { method: 'POST', headers: { Cookie: app.cookie, 'Content-Type': 'application/json', 'X-NVR': '1' }, body: '{}' });
    assert.deepEqual(await r.json(), { stopped: true });
    assert.equal((await first).status, 409, '止めたダウンロードは、まだ何も送っていなければ 409');
    assert.equal((await app.call('/api/download/status')).active, null);
    // 止めたあとは、また始められる
    const again = fetch(app.base + url, { headers: { Cookie: app.cookie } });
    for (let i = 0; i < 30 && !(await app.call('/api/download/status')).active; i++) await new Promise(r => setTimeout(r, 100));
    assert.ok((await app.call('/api/download/status')).active);
    await fetch(app.base + '/api/download/stop', { method: 'POST', headers: { Cookie: app.cookie, 'Content-Type': 'application/json', 'X-NVR': '1' }, body: '{}' });
    await again;
  } finally { app.stop(); await dvr.close(); }
});

test('MP4 のダウンロード: 送り始めてから止める・受け手が切る・最後まで送る', async () => {
  // 偽の DVR が 7 コマ/秒の録画として映像を送る(キーフレームは 14 コマごと)
  const dvr = await startFakeDvr({ calendar: 'ret605', playback: { frames: 56, gop: 14, everyMs: 20 } });
  const app = await startApp(dvr.port);
  const file = '/idea0/2026-12-29/001/01.00.00-01.59.59[H][@1][0].h264';
  const url = app.base + `/api/download?file=${encodeURIComponent(file)}&begin=2026-12-29%2001:00:00&end=2026-12-29%2001:59:59`;
  const H = { Cookie: app.cookie };
  const stop = () => fetch(app.base + '/api/download/stop', { method: 'POST', headers: { Cookie: app.cookie, 'Content-Type': 'application/json', 'X-NVR': '1' }, body: '{}' });
  const idle = async () => { for (let i = 0; i < 50 && (await app.call('/api/download/status')).active; i++) await new Promise(r => setTimeout(r, 100)); return (await app.call('/api/download/status')).active; };
  try {
    // 1) 最後まで: 映像が止まって 2.5 秒で終わる。ftyp から始まり、4 つの断片がある
    const r = await fetch(url, { headers: H });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'video/mp4');
    const b = Buffer.from(await r.arrayBuffer());
    assert.equal(b.toString('latin1', 4, 8), 'ftyp');
    assert.equal(b.toString('latin1').split('moof').length - 1, 4);
    assert.equal(await idle(), null);
    // 2) 送り始めてから止める: そこまでを MP4 としてきれいに終える(ブラウザーが完了として保存できる)。次も始められる
    const r2 = await fetch(url, { headers: H });
    assert.equal(r2.status, 200);
    const rd = r2.body.getReader(); const got = [Buffer.from((await rd.read()).value)];
    await new Promise(r => setTimeout(r, 400));
    assert.deepEqual(await (await stop()).json(), { stopped: true });
    for (;;) { const x = await rd.read(); if (x.done) break; got.push(Buffer.from(x.value)); }
    const b2 = Buffer.concat(got);
    assert.equal(b2.toString('latin1', 4, 8), 'ftyp');
    assert.ok(b2.toString('latin1').includes('moof'), '止めるまでに受け取った断片が入っている');
    assert.equal(await idle(), null);
    // 3) 受け手が切る: 片付いて、次が始められる
    const ac = new AbortController();
    const r3 = await fetch(url, { headers: H, signal: ac.signal });
    await r3.body.getReader().read(); ac.abort();
    assert.equal(await idle(), null, '受け手が切ったら、ダウンロード中のままにしない');
    // 4) 時間の範囲: 01:00:00〜01:00:04 なら、4 秒目のキーフレームで終える(2 秒ごとのキーフレームで 2 断片)。名前は日付_範囲_チャンネル
    const r4 = await fetch(app.base + `/api/download?file=${encodeURIComponent(file)}&begin=2026-12-29%2001:00:00&end=2026-12-29%2001:00:04`, { headers: H });
    assert.equal(r4.status, 200);
    assert.match(r4.headers.get('content-disposition'), /filename="2026-12-29_010000-010004_001\.mp4"/);
    const b4 = Buffer.from(await r4.arrayBuffer());
    assert.equal(b4.toString('latin1').split('moof').length - 1, 2);
    assert.equal(await idle(), null);
    // full=1(終わりが録画の終わり)なら、終わりの時刻のキーフレームでも切らない(偽の DVR は 4 断片ぶん送る)
    const r5 = await fetch(app.base + `/api/download?file=${encodeURIComponent(file)}&begin=2026-12-29%2001:00:00&end=2026-12-29%2001:00:04&full=1`, { headers: H });
    assert.equal(Buffer.from(await r5.arrayBuffer()).toString('latin1').split('moof').length - 1, 4);
    assert.equal(await idle(), null);
    // 範囲が逆・形が違うときは断る
    for (const [b, e] of [['2026-12-29%2001:00:04', '2026-12-29%2001:00:00'], ['x', '2026-12-29%2001:00:00']]) {
      const bad = await fetch(app.base + `/api/download?file=${encodeURIComponent(file)}&begin=${b}&end=${e}`, { headers: H });
      assert.equal(bad.status, 400);
      assert.equal((await bad.json()).key, 'Choose an end time after the start time.');
    }
  } finally { app.stop(); await dvr.close(); }
});
