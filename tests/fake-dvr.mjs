// テスト用の偽の DVR(DVRIP、TCP)。ログイン・KeepAlive・時刻の問い合わせと設定・設定の取得に応える。
// OPSCalendar(1446)は calendar で選ぶ: 'silent' は応えない(古い機種)、'mask' は 1 日と 3 日に録画あり、
// 'ret605' は「機能が無い」を返す。rets({ 命令の番号: Ret })で、その他の命令の Ret を変えられる。
// 受け取った命令の番号は received に残す。
import net from 'node:net';

// 録画の映像(XM の形)。704×576 の SPS / PPS(ffmpeg の libx264 で作った録画から取った)
const SPS = Buffer.from('6742c016d900b0126c044000000300400000030383c58b92', 'hex'), PPS = Buffer.from('68cb83cb20', 'hex');
const SC = Buffer.from([0, 0, 0, 1]);
const xmTime = d => ((d.getFullYear() - 2000) << 26 | (d.getMonth() + 1) << 22 | d.getDate() << 17 | d.getHours() << 12 | d.getMinutes() << 6 | d.getSeconds()) >>> 0;
function xmFrame(key, i, at) {
  const data = key ? Buffer.concat([SC, SPS, SC, PPS, SC, Buffer.from([0x65, i & 255, 1, 2, 3])]) : Buffer.concat([SC, Buffer.from([0x41, i & 255, 4, 5, 6])]);
  const h = Buffer.alloc(key ? 16 : 8);
  if (key) { h.set([0, 0, 1, 0xfc, 0, 25]); h.writeUInt32LE(xmTime(at), 8); h.writeUInt32LE(data.length, 12); }
  else { h.set([0, 0, 1, 0xfd]); h.writeUInt32LE(data.length, 4); }
  return Buffer.concat([h, data]);
}

// playback: { frames, gop, everyMs } を渡すと、録画の再生(DownloadStart)に映像を送る(7 コマ/秒の録画として時刻を付ける)
export function startFakeDvr({ clockOffsetSec = 0, calendar = 'silent', rets = {}, storage = null, playback = null } = {}) {
  const received = [];
  const p = n => String(n).padStart(2, '0');
  const fmt = d => `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  const reply = (sock, mid, obj) => {
    const body = Buffer.from(JSON.stringify(obj) + '\n\0');
    const h = Buffer.alloc(20);
    h[0] = 0xff; h.writeUInt32LE(1, 4); h.writeUInt16LE(mid, 14); h.writeUInt32LE(body.length, 16);
    sock.write(Buffer.concat([h, body]));
  };
  const socks = new Set();
  const server = net.createServer(sock => {
    socks.add(sock); sock.on('close', () => socks.delete(sock));
    let buf = Buffer.alloc(0);
    sock.on('error', () => {});
    sock.on('data', d => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 20) {
        const len = buf.readUInt32LE(16);
        if (buf.length < 20 + len) break;
        const mid = buf.readUInt16LE(14);
        let req = {};
        try { req = JSON.parse(buf.subarray(20, 20 + len).toString().replace(/\0/g, '').trim()); } catch {}
        buf = buf.subarray(20 + len);
        received.push({ mid, name: req.Name, body: req });
        if (mid === 1000) reply(sock, 1001, { Ret: 100, SessionID: '0x00000001', AliveInterval: 20, ChannelNum: 4, 'DeviceType ': 'DVR' });
        else if (mid === 1446) {
          if (calendar === 'mask') reply(sock, 1447, { Name: 'OPSCalendar', Ret: 100, OPSCalendar: { Mask: 0b101 } });
          else if (calendar === 'ret605') reply(sock, 1447, { Name: 'OPSCalendar', Ret: 605 });
          // 'silent' は応えない
        }
        else if (mid === 1452) reply(sock, 1453, { Name: 'OPTimeQuery', Ret: 100, OPTimeQuery: fmt(new Date(Date.now() + clockOffsetSec * 1000)) });
        else if (mid === 1450) reply(sock, 1451, { Name: req.Name, Ret: 100 });
        else if (mid === 1440) {   // 録画の検索: どの日も 0 時と 1 時の 2 本(1 時間ずつ)
          const d = req.OPFileQuery.BeginTime.slice(0, 10), c = req.OPFileQuery.Channel;
          const list = req.OPFileQuery.BeginTime.slice(11) === '00:00:00' ? ['00', '01'].map(h => ({ BeginTime: `${d} ${h}:00:00`, EndTime: `${d} ${h}:59:59`, FileLength: '0x00000400', FileName: `/idea0/${d}/00${c}/${h}.00.00-${h}.59.59[H][@1][0].h264` })) : [];
          reply(sock, 1441, { Name: 'OPFileQuery', Ret: 100, OPFileQuery: list });
        }
        else if (mid === 1020 && req.Name === 'StorageInfo') reply(sock, 1021, { Name: 'StorageInfo', Ret: 100, StorageInfo: [{ Partition: [
          storage || { OldStartTime: '2026-11-25 09:35:40', OldEndTime: '2026-12-30 03:26:45', NewStartTime: '2026-11-25 09:25:12', NewEndTime: '2026-12-30 03:26:45' },
          { OldStartTime: '0000-00-00 00:00:00', OldEndTime: '0000-00-00 00:00:00', NewStartTime: '0000-00-00 00:00:00', NewEndTime: '0000-00-00 00:00:00' }] }] });
        else if (mid === 1420 && playback && req.OPPlayBack && req.OPPlayBack.Action === 'DownloadStart') {
          reply(sock, 1421, { Name: req.Name, Ret: 100 });
          const t0 = new Date(req.OPPlayBack.StartTime.replace(' ', 'T'));
          let i = 0;
          const tick = () => {
            if (sock.destroyed || i >= playback.frames) return;
            const key = i % playback.gop === 0, at = new Date(t0.getTime() + Math.floor(i / 7) * 1000);
            const body = xmFrame(key, i, at), h = Buffer.alloc(20);
            h[0] = 0xff; h.writeUInt32LE(1, 4); h.writeUInt16LE(1426, 14); h.writeUInt32LE(body.length, 16);
            sock.write(Buffer.concat([h, body])); i++;
            setTimeout(tick, playback.everyMs);
          };
          tick();
        }
        else if (mid === 1042 && req.Name === 'AVEnc.VideoWidget') reply(sock, 1043, { Name: req.Name, Ret: 100, 'AVEnc.VideoWidget': [1, 2, 3, 4].map(i => ({ ChannelTitle: { Name: 'CAM0' + i } })) });
        else reply(sock, mid + 1, { Name: req.Name, Ret: rets[mid] ?? 100 });   // rets で命令ごとの Ret を変えられる
      }
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, received, close: () => new Promise(r => { server.close(() => r()); for (const s of socks) s.destroy(); }) })));
}
