// 全カメラの同時再生で使う判断(画面にも DVR にも触らない純粋な関数)。
// ブラウザでは素の script として読み込み(window.PBSync)、テストでは module.exports から読む。
// 時刻はすべて「その日の 0 時からの秒」。録画は { s, e, name }(s 以上 e 未満を録画の範囲とする)。
(function (root) {
  const PBSync = {
    // t を含む録画(無ければ null)
    clipAt(clips, t) {
      for (const c of clips) if (t >= c.s && t < c.e) return c;
      return null;
    },
    // どのカメラかの録画が t より後に始まる、いちばん早い時刻(無ければ null)
    nextStart(lists, t) {
      let n = null;
      for (const l of lists) for (const c of l) if (c.s > t && (n === null || c.s < n)) n = c.s;
      return n;
    },
    // どのカメラも t に録画を持たないか
    gapAt(lists, t) {
      return lists.every(l => !PBSync.clipAt(l, t));
    },
    // 1 台の再生が共通の時計に合わせて、次のコマをどうするか。
    // own: その台の再生位置(秒)、target: 共通の時計の位置(秒)。
    //  'wait' = 時計より先にいるので待つ、'fast' = 遅れているので待たずに送る、'normal' = いつもの間隔で送る
    pace(own, target) {
      if (own > target + 0.02) return 'wait';
      if (own < target - 0.1) return 'fast';
      return 'normal';
    },
    // 遅れすぎた台を、送り直し(シーク)で追いつかせるか。
    // 3 秒より遅れていて、前のシーク(または開いたとき)から 5 秒たっていれば true。
    // シークは前のキーフレームから始まるので、続けてシークすると遅れが戻らない。
    needSeek(own, target, sinceSeekMs) {
      return target - own > 3 && sinceSeekMs > 5000;
    },
    // 共通の時計を止めて待つか。始めとユーザーのシークのあとだけ、録画のある台が最初の映像を受けるまで待つ(最長 5 秒)。
    // waiting: まだ最初の映像の来ていない台の数、sinceMs: 待ち始めてからの時間
    holdClock(waiting, sinceMs) {
      return waiting > 0 && sinceMs < 5000;
    },
    // 全カメラの再生で選べる速さ。DVR が全体で出せる量は毎秒 3〜4MB ほどで、4 台なら実時間の 4 倍ほど、
    // 8 台ならほぼ実時間(2026-12-30 実測)。4 台までは 2×、それより多ければ 1×
    maxSpeedFor(n) { return n <= 4 ? 2 : 1; },
    // 時刻を動かす操作(タイムライン・一覧・スライダー・←/→・マス)を、今は受けないか。
    // 続けて動かすと DVR への再生の開き直しが重なり、送り出しが追いつかずに固まる(2026-12-30 に実機で DVR の管理の口が止まった)。
    // retiringMs: 閉じる予定でまだ閉じていない再生の、閉じると決めてからの時間(ミリ秒)の一覧
    // sinceUserMs: 前に時刻を動かしてからの時間、loadingMs: 最初の映像を待っている再生の、開いてからの時間の一覧
    // どれも 8 秒たったものは数えない(来ない・閉じない再生でいつまでも操作できなくならないように)
    seekLocked({ retiringMs = [], sinceUserMs = Infinity, loadingMs = [] }) {
      if (sinceUserMs < 2000) return true;
      return retiringMs.some(t => t < 8000) || loadingMs.some(t => t < 8000);
    },
    // キーフレームの DVR の時刻(秒まで)から、本当のコマの速さ(コマ/秒)を見積もる。
    // first: 見積もりの起点 { at, pos }、at / pos: 今のキーフレームの時刻と、その前までに出したコマ数。
    // 秒までの時刻なので、起点から 3 秒以上たってから。ありえない値(1 未満、60 超)は null
    estimateFps(first, at, pos) {
      if (!first || at - first.at < 3) return null;
      const est = (pos - first.pos) / (at - first.at);
      return est >= 1 && est <= 60 ? est : null;
    }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PBSync;
  else root.PBSync = PBSync;
})(this);
