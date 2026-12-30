# netsurveillance-web

[English](README.md) | 日本語

![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)
![License](https://img.shields.io/badge/license-MIT-blue)
![Docker Compose](https://img.shields.io/badge/docker-compose-2496ED?logo=docker&logoColor=white)

XMeye 系(Xiongmai)の DVR を、IE の NetSurveillance(ActiveX)の代わりにブラウザで見る・管理する画面です。公開の [zulsyah/netsurveillance-reborn](https://github.com/zulsyah/netsurveillance-reborn)(MIT ライセンス)のフォークで、アナログ 4 チャンネルの DVR(2014 年ごろのファームウェア)に合わせて直したものです。「元の README の内容」の節は、元の README(英語)を日本語にしたもので、機能の一覧と細かい設定はそちらにあります。

画面の写真つきの説明書は [docs/guide_ja.md](docs/guide_ja.md)(英語版は [docs/guide.md](docs/guide.md)) にあります。

## 元からの違い

- 録画のある日の問い合わせに応えない古い機種でも、再生画面がすぐ開きます(元は一覧が出るまで約 2 分半かかり、その間ほかの画面も止まっていました)。
- 時刻の自動同期は、ずれが `TIMESYNC_MAX_SEC`(既定 3600 秒)を超えたら自動では合わせず、画面で知らせます。
- docker compose で動かします。待ち受けは 127.0.0.1、コードは読み取り専用で、書き込むのはボリュームだけです。
- 接続先の DVR を `NVR_HOST` で固定します。元は、DVR に届かないときに、ログインしていない人でも接続先を変えられました。
- 前段の HTTPS のプロキシ越しに使えます(`PUBLIC_ORIGINS`)。元は WebSocket が `ws://` 固定で、プロキシの名前やポートも通らず、ライブと再生が映りませんでした。
- 「誰もログインしていないときも時刻を合わせる」で保存したログインは、保存したときの接続先にだけ使います。
- 再生画面に「全カメラ」を足しました。全部のカメラの録画を 2×2 に並べ、時刻をそろえて同時に再生します(速さは 2× まで)。
- 1 台の再生で、DVR の言う fps と実際のコマ数が違う録画(夜の録画で 1 秒に 7 コマほど)が、3 倍速ほどで進んでいたのを直しました。キーフレームの時刻で、再生位置とコマの速さを合わせます。
- MP4 のダウンロードは分割 MP4 で、DVR から届いたそばから送ります(元は 1 本を全部メモリに組み立ててから送ったので、数分のあいだ何も返さず、前段のプロキシが時間切れにしていました)。時間はキーフレームの DVR の時刻で決めます。ダウンロードは時間の範囲を選べ、止めるとそこまでを MP4 として保存します。ダウンロードは全員で同時に 1 本までで、再生画面から強制停止できます。
- 再生画面では、読み込み中と、時刻を動かしてから 2 秒のあいだは、時刻を動かす操作を受けません(続けて動かすと DVR が固まるため)。終わった日の録画の一覧はためておき(ボリュームの `files-cache.json`)、2 回目からはすぐ出します。
- 録画のある日を返さない機種でも、ストレージに録画の残っている期間の日に、カレンダーで色を付けます。
- 画面は日本語と英語に切り替えられます。ブラウザーの言語が日本語なら日本語で開き、ログイン画面と「設定 › この画面」の「言語」で変えられます(訳は `public/locales/ja.json`)。

## 使い方

```bash
cp sample.env .env          # NVR_HOST に DVR のアドレスを書く
docker compose up -d
# http://127.0.0.1:8094/ を開き、DVR のアカウントでログインする
docker compose down         # 止める(設定も消すなら -v)
```

常駐させる作りです(`restart: unless-stopped`)。時刻の自動同期を続けるためで、止めておくときは `docker compose down` で止めます。誰もサインインしていないときも合わせるには、画面の「システム › 時刻」で「このアプリに誰もサインインしていないときも合わせる」を入れます(そのアカウントのパスワードがボリュームの `timesync-login.json` に残ります)。

- ログインには DVR 自身のアカウントを使います。このアプリはパスワードを保存しません。ただし、「誰もログインしていないときも時刻を合わせる」を選んだときだけは例外で、そのアカウントのパスワードがボリュームの `timesync-login.json` に平文で残ります。
- ライブ映像はブラウザの WebCodecs で再生するので、HTTPS か localhost でないと映りません。LAN の他の端末やスマホから使うときは、前段の HTTPS のリバースプロキシ(Apache など)から `http://127.0.0.1:8094/` へ中継し、開く URL(例 `https://dvr.lan`)を `WEB_PUBLIC_ORIGINS` に書いてください。プロキシは WebSocket(`/ws`、`/wsp`)も中継する設定にします(Apache なら `ProxyPass / http://127.0.0.1:8094/ upgrade=websocket`)。Host は保っても書き換えても構いません。
- 設定(`sample.env`):

| 変数 | 意味 | 既定 |
| --- | --- | --- |
| `NVR_HOST` | DVR のアドレス(必須。画面からは変えられない) | なし |
| `NVR_SOFIA_PORT` / `NVR_RTSP_PORT` | DVR の DVRIP / RTSP のポート | `34567` / `554` |
| `WEB_BIND` / `WEB_PORT` | 待ち受け | `127.0.0.1` / `8094` |
| `WEB_PUBLIC_ORIGINS` | 前段の HTTPS のプロキシ越しに開く URL(カンマ区切り) | なし |
| `WEB_TZ` | 時刻同期に使うタイムゾーン(DVR の時刻は時差つきの現地時刻) | `Asia/Tokyo` |
| `TIMESYNC_MAX_SEC` | 自動同期で合わせる最大のずれ(秒、0 で上限なし) | `3600` |

## 動作を確かめた機器

- DVR のファームウェア V4.02 系(2014 年のビルド)、アナログ 4 チャンネルの DVR

元のリポジトリが試した機種は、下の「試した機種」にあります。同じプロトコル(TCP 34567)を話すほかの Xiongmai の機器でも動くかもしれません。

## テスト

```bash
docker run --rm --network none -v "$PWD":/w:ro -w /w node:26.15.1-alpine3.25 node --test tests/*.test.mjs
```

テストは偽の DVR を相手にし、本物の DVR にはつなぎません。

---

## 元の README の内容(netsurveillance-reborn)

元の README(英語)を日本語にしたものです。Node で直接動かすときの設定などは、この節が詳しいです。

**Xiongmai / JFTech の「NetSurveillance」NVR・HVR のための、新しいウェブの閲覧・管理の画面。**
古い Internet Explorer / ActiveX のクライアントの代わりになります。依存するパッケージは無く、Node.js だけで動きます。

### 機能

| 分野 | できること |
| --- | --- |
| **ライブ** | RTSP → WebSocket → WebCodecs。カメラごとのメイン・サブストリーム、PTZ |
| **再生** | 拡大できるタイムライン、速いシーク、MP4 のダウンロード、録画のある日のカレンダー(カレンダーの問い合わせに応えない古い機種は、今日の日付で開き、好きな日を選べる) |
| **監視** | イベントとアラーム、ストレージ、システムの情報 |
| **設定** | 検索できる設定と、週の予定の編集、カメラの自動検索、NVR に保存されるユーザーとグループ |
| **バックアップ** | 設定のバックアップと復元 |
| **RTSP の中継** | VLC でストリームを再生できるようにする(NVR 自身の RTSP のリンクは VLC で失敗する) |
| **時刻の同期** | NVR の時刻を自動で合わせる(任意。誰もサインインしていないときも)。`TIMESYNC_MAX_SEC` より大きくずれた時計は自動では直さない |
| **準備** | NVR のアドレスはウェブの画面で設定する。ファイルの編集は要らない |

### すぐに試す

```bash
node server.js
```

<http://127.0.0.1:8088> を開きます。最初に NVR のアドレスを選び、NVR 自身のアカウントでサインインします。

**必要なもの**

- Node.js 18 以降
- WebCodecs の使えるブラウザー(Chrome か Edge)
- WebCodecs は安全な接続でしか使えません。`localhost` はそのままで使え、それ以外は HTTPS が要ります

### 設定

| 設定 | 方法 | 既定 |
| --- | --- | --- |
| ウェブのポート | 環境変数 `PORT`、または `config.json` の `port` | `8088` |
| 待ち受けのアドレス | 環境変数 `BIND`、または `config.json` の `bind` | `127.0.0.1`(`0.0.0.0` で LAN 全体) |
| ほかのホスト名 | 環境変数 `ALLOWED_HOSTS`(カンマ区切り) | なし |
| HTTPS のプロキシ越しの URL | 環境変数 `PUBLIC_ORIGINS`(カンマ区切り。例 `https://dvr.lan`)。そのホスト名と WebSocket の送り元を受け付ける | なし |
| NVR のアドレスの固定 | 環境変数 `NVR_HOST`(と `NVR_SOFIA_PORT`、`NVR_RTSP_PORT`)。ウェブの画面からはアドレスを変えられない | なし |
| データのフォルダー | 環境変数 `DATA_DIR`。`config.json`、`settings.json`、`timesync-login.json` を書く場所 | アプリのフォルダー |
| RTSP の中継のポート | 環境変数 `RTSP_RELAY_PORT`、または `relayPort` | `8554`(`0` で使わない) |
| RTSP の中継の待ち受け | 環境変数 `RTSP_RELAY_BIND` | `127.0.0.1` |
| 時刻の同期の上限 | 環境変数 `TIMESYNC_MAX_SEC`。自動の同期は、これより大きなずれを直さずに知らせる(`0` 以下で上限なし。空や数でないときは既定) | `3600` |

`BIND` がループバックでないときは、IPv4 のアドレスそのものは、いつでもホスト名として受け付けます。ほかの名前は `ALLOWED_HOSTS` に書きます。

`config.json`、`settings.json`、`timesync-login.json` は動かしたときにできるもので、リポジトリには入っていません。

### テスト

`node --test tests/*.test.mjs`(Node 20 以降)。テストは 127.0.0.1 の偽の機器を相手に `server.js` を起動し、本物の NVR にはつなぎません。

### ほかの PC から使う

```bash
BIND=0.0.0.0 PORT=8199 node server.js
```

`http://<サーバーの IP>:8199` を開きます。ただの HTTP なので、ブラウザーは WebCodecs を隠し、ライブは映りません。次のどれかにします。

1. **SSH のトンネル**(ブラウザーは変えない): `ssh -L 8199:127.0.0.1:8199 user@server` のあと `http://localhost:8199` を開く
2. **Chrome / Edge のフラグ**: `chrome://flags/#unsafely-treat-insecure-origin-as-secure` にアドレスを足す
3. サーバーの前に **HTTPS のリバースプロキシ**を置く

### CasaOS

`casaos/docker-compose.yml` で、CasaOS のアプリとして動かせます(`node:22-alpine`、ホストのネットワーク、ポート 8199、LAN で待ち受け)。

1. バインドマウントの `source` を、このリポジトリを置いた場所に直す
2. ファイルを `/var/lib/casaos/apps/netsurveillance-reborn/` に写す
3. そのフォルダーで `docker compose up -d` を実行する

ほかの PC から開くときは、上と同じブラウザーの制限があります。

### セキュリティ

- サインインには NVR 自身のアカウントを使います。セッションはメモリにだけ持ちます。サーバーはパスワードを保存しません。ただし、時刻の同期のためのログイン(任意)だけは例外で、その印を入れたときに `timesync-login.json` に平文で残ります。
- 既定では `127.0.0.1` で待ち受け、`localhost` / `127.0.0.1` のホスト名だけを受け付けます。LAN で使うのは選んだときだけで、HTTPS は組み込まれていないので、信頼できるネットワークで使ってください。
- ファームウェアの書き換えは、わざと作っていません。

### 名前

画面の名前は既定で「NetSurveillance NVR」です。**設定 › この画面**で変えられ、`settings.json` に保存されます。

### 試した機種

ファームウェア `V4.03.R11.C638023D`、ハードウェア `NBD80X16S-KL`。同じプロトコル(TCP 34567)を話すほかの Xiongmai の機器でも動くかもしれません。

### ライセンス

MIT。[`LICENSE`](LICENSE) を見てください。非公式のプロジェクトで、Xiongmai / JFTech とは関係ありません。
