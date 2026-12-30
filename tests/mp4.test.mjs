// 分割 MP4(mp4.js の FragMuxer)のテスト
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { FragMuxer } = createRequire(import.meta.url)('../mp4.js');

// 704×576 の baseline の SPS / PPS(ffmpeg の libx264 で作った録画から取った)
const SPS = Buffer.from('6742c016d900b0126c044000000300400000030383c58b92', 'hex'), PPS = Buffer.from('68cb83cb20', 'hex');
const sc = Buffer.from([0, 0, 0, 1]);
const au = (key, i) => Buffer.concat(key ? [sc, SPS, sc, PPS, sc, Buffer.from([0x65, i])] : [sc, Buffer.from([0x41, i])]);
// 箱を並べて読む
function boxes(b, off = 0, end = b.length) {
  const out = [];
  while (off + 8 <= end) { const len = b.readUInt32BE(off), type = b.toString('latin1', off + 4, off + 8); out.push({ type, off, len }); off += len; }
  return out;
}
const child = (b, parent, type) => boxes(b, parent.off + 8, parent.off + parent.len).find(x => x.type === type);
// moof ごとに、始まりの時刻(tfdt)とコマの時間の一覧を取り出す
function frags(b) {
  return boxes(b).filter(x => x.type === 'moof').map(moof => {
    const traf = child(b, moof, 'traf'), tfdt = child(b, traf, 'tfdt'), trun = child(b, traf, 'trun');
    const n = b.readUInt32BE(trun.off + 12), durs = [];
    for (let i = 0; i < n; i++) durs.push(b.readUInt32BE(trun.off + 20 + i * 12));
    return { t: b.readUInt32BE(tfdt.off + 16), durs, offset: b.readUInt32BE(trun.off + 16), moof };
  });
}

test('FragMuxer: 先頭に ftyp と moov(mvex 付き)、キーフレームごとに moof と mdat', () => {
  const chunks = [], m = new FragMuxer(c => chunks.push(c), 25);
  for (let i = 0; i < 21; i++) m.push({ key: i % 7 === 0, data: au(i % 7 === 0, i), tm: i % 7 === 0 ? `2026-12-29 01:00:0${i / 7}` : undefined });
  assert.equal(m.end(), true);
  const b = Buffer.concat(chunks);
  assert.deepEqual(boxes(b).map(x => x.type), ['ftyp', 'moov', 'moof', 'mdat', 'moof', 'mdat', 'moof', 'mdat']);
  assert.ok(child(b, boxes(b)[1], 'mvex'), 'moov に mvex がある');
  assert.equal(chunks.length, 4, '最初の 1 回(ftyp + moov)と、断片ごとに 1 回ずつ書く');
  // trun のデータの位置は moof の頭から数えて mdat の中身を指す
  for (const f of frags(b)) assert.equal(b.toString('latin1', f.moof.off + f.offset - 4, f.moof.off + f.offset), 'mdat');
});

test('FragMuxer: 見出しの fps(25)ではなく、キーフレームの DVR の時刻でコマの時間を決める', () => {
  const chunks = [], m = new FragMuxer(c => chunks.push(c), 25);
  // 本当は 1 秒に 7 コマ。キーフレームは 2 秒ごと
  for (let i = 0; i < 42; i++) m.push({ key: i % 14 === 0, data: au(i % 14 === 0, i), tm: i % 14 === 0 ? `2026-12-29 01:00:0${(i / 7)}` : undefined });
  m.end();
  const f = frags(Buffer.concat(chunks));
  assert.deepEqual(f.map(x => x.t), [0, 180000, 360000], '断片の始まりは 0 秒・2 秒・4 秒(90000 = 1 秒)');
  assert.equal(f[0].durs.reduce((a, d) => a + d, 0), 180000, '最初の断片は 14 コマで 2 秒');
  assert.ok(Math.abs(f[2].durs.reduce((a, d) => a + d, 0) - 180000) <= 1, '最後の断片も見積もった速さ(7 コマ/秒)で 2 秒');
});

test('FragMuxer: キーフレームより前のコマは捨て、映像が無ければ end は false', () => {
  const chunks = [], m = new FragMuxer(c => chunks.push(c), 25);
  m.push({ key: false, data: au(false, 1) });
  assert.equal(m.end(), false);
  assert.equal(chunks.length, 0);
});
