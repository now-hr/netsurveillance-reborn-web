// 全カメラの同時再生の判断(public/pbsync.js)のテスト
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const P = require('../public/pbsync.js');

// 台ごとに始まりの秒が少し違う、1 時間ごとの録画
const cam1 = [{ name: 'a1', s: 0, e: 3600 }, { name: 'a2', s: 3600, e: 7200 }];
const cam2 = [{ name: 'b1', s: 2, e: 3602 }, { name: 'b2', s: 3602, e: 7202 }, { name: 'b3', s: 36000, e: 39600 }];
const cam3 = [];

test('clipAt: 始まりは含み、終わりは含まない', () => {
  assert.equal(P.clipAt(cam1, 0).name, 'a1');
  assert.equal(P.clipAt(cam1, 3599.9).name, 'a1');
  assert.equal(P.clipAt(cam1, 3600).name, 'a2');
  assert.equal(P.clipAt(cam2, 1), null, '始まる前は録画なし');
  assert.equal(P.clipAt(cam1, 7200), null);
  assert.equal(P.clipAt(cam3, 10), null);
});

test('nextStart と gapAt: どの台にも録画の無い時間は、次に始まる録画へ飛べる', () => {
  assert.equal(P.gapAt([cam1, cam2, cam3], 8000), true);
  assert.equal(P.nextStart([cam1, cam2, cam3], 8000), 36000);
  assert.equal(P.gapAt([cam1, cam2, cam3], 7201), false, '1 台でも録画があれば飛ばない');
  assert.equal(P.nextStart([cam1, cam2], 40000), null, 'その日の最後より後');
  assert.equal(P.nextStart([cam1, cam2], 1), 2, 'いちばん早い始まり');
});

test('pace: 時計より先なら待ち、遅れていれば待たずに送る', () => {
  assert.equal(P.pace(10.5, 10), 'wait');
  assert.equal(P.pace(10.01, 10), 'normal');
  assert.equal(P.pace(9.95, 10), 'normal');
  assert.equal(P.pace(9.5, 10), 'fast');
});

test('needSeek: 3 秒より遅れ、前のシークから 5 秒たったときだけ送り直す', () => {
  assert.equal(P.needSeek(6, 10, 6000), true);
  assert.equal(P.needSeek(7.5, 10, 6000), false, '2.5 秒の遅れは追いつくのを待つ');
  assert.equal(P.needSeek(6, 10, 3000), false, 'シークの直後は続けてシークしない');
  assert.equal(P.needSeek(12, 10, 9000), false, '先にいるときはシークしない');
});

test('holdClock: 最初の映像を待つのは 5 秒まで', () => {
  assert.equal(P.holdClock(2, 1000), true);
  assert.equal(P.holdClock(0, 1000), false);
  assert.equal(P.holdClock(1, 5000), false, '5 秒たったら来ない台を待たない');
});

test('estimateFps: 3 秒以上離れたキーフレームから本当のコマの速さを求める', () => {
  assert.equal(P.estimateFps(null, 10, 50), null);
  assert.equal(P.estimateFps({ at: 10, pos: 0 }, 12, 14), null, '2 秒では見積もらない(時刻は秒まで)');
  assert.equal(P.estimateFps({ at: 10, pos: 0 }, 14, 28), 7, '夜の録画: 1 秒に 7 コマ');
  assert.equal(P.estimateFps({ at: 10, pos: 0 }, 14, 2), null, '1 コマ/秒 未満はおかしい');
  assert.equal(P.estimateFps({ at: 10, pos: 0 }, 14, 400), null, '60 コマ/秒 超もおかしい');
});

test('maxSpeedFor: 4 台までは 2×、それより多ければ 1×', () => {
  assert.equal(P.maxSpeedFor(4), 2);
  assert.equal(P.maxSpeedFor(1), 2);
  assert.equal(P.maxSpeedFor(8), 1);
});

test('seekLocked: 読み込み中・閉じる再生が残るあいだ・動かしてから 2 秒は受けない(どれも 8 秒で解く)', () => {
  assert.equal(P.seekLocked({}), false, '何も無ければ受ける');
  assert.equal(P.seekLocked({ sinceUserMs: 1500 }), true, '動かしてから 2 秒のあいだ');
  assert.equal(P.seekLocked({ sinceUserMs: 2500 }), false);
  assert.equal(P.seekLocked({ loadingMs: [300, 9000] }), true, '最初の映像を待っている台がある');
  assert.equal(P.seekLocked({ loadingMs: [9000] }), false, '8 秒来ない台は待たない');
  assert.equal(P.seekLocked({ retiringMs: [1000] }), true, '閉じる予定の再生が残っている');
  assert.equal(P.seekLocked({ retiringMs: [8500] }), false, '8 秒閉じない再生は数えない');
});
