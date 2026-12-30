# netsurveillance-web

English | [日本語](README_JA.md)

![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)
![License](https://img.shields.io/badge/license-MIT-blue)
![Docker Compose](https://img.shields.io/badge/docker-compose-2496ED?logo=docker&logoColor=white)

A browser-based viewer and manager for XMeye (Xiongmai / JFTech) DVRs and NVRs. It replaces the old Internet Explorer / ActiveX "NetSurveillance" client. Zero dependencies, just Node.js.

This is a fork of [zulsyah/netsurveillance-reborn](https://github.com/zulsyah/netsurveillance-reborn) (MIT), adapted to an older 4-channel DVR (firmware from around 2014). An illustrated guide is in [docs/guide.md](docs/guide.md) (Japanese: [docs/guide_ja.md](docs/guide_ja.md)).

## Features

| Area | What you get |
|---|---|
| **Live view** | RTSP to WebSocket to WebCodecs, main/sub stream per camera, PTZ |
| **Playback** | Zoomable timeline, fast seeking, all cameras in a time-synced 2×2 grid, calendar of recorded days |
| **MP4 download** | Streamed as fragmented MP4 while it arrives, with a selectable time range; one download at a time, which can be stopped and still saved |
| **Monitoring** | Events and alarms, storage, system info |
| **Configuration** | Searchable settings with a weekly schedule editor, camera auto search, users and groups stored in the DVR |
| **Backup** | Config backup and restore |
| **RTSP relay** | Lets VLC play the streams |
| **Time sync** | Optional automatic DVR clock sync, even when nobody is signed in |
| **Languages** | English and Japanese (`public/locales/ja.json`) |

## Changes from upstream

- Playback opens at once on old devices that do not answer the calendar query. Recorded days are still marked, using the storage's recording period.
- Frame timing follows the DVR time of each key frame, so recordings whose real frame rate differs from the header (about 7 fps at night) play at normal speed.
- MP4 downloads are streamed, so a reverse proxy no longer times out (the original built the whole hour in memory first).
- Seeking is locked while video is loading, because rapid re-opening stalls the DVR. Finished days' recording lists are cached (`files-cache.json`).
- The DVR address is fixed by `NVR_HOST`. The original let anyone change it while the DVR was unreachable.
- Works behind an HTTPS reverse proxy (`PUBLIC_ORIGINS`), including WebSockets.
- Automatic time sync leaves offsets larger than `TIMESYNC_MAX_SEC` alone and reports them.
- Runs with docker compose: binds to 127.0.0.1, read-only code, writes only to a volume.

## Quick start

```bash
cp sample.env .env          # set NVR_HOST to the DVR address
docker compose up -d
# open http://127.0.0.1:8094/ and sign in with an account of the DVR itself
docker compose down         # stop (add -v to delete the saved settings too)
```

Requirements: Docker, and a browser with WebCodecs (Chrome or Edge). WebCodecs needs a secure context: `localhost` works, anything else needs HTTPS.

To use it from other PCs, put an HTTPS reverse proxy in front that forwards to `http://127.0.0.1:8094/`, including WebSockets (`/ws`, `/wsp`; on Apache `ProxyPass / http://127.0.0.1:8094/ upgrade=websocket`). Add the URL you open (for example `https://dvr.lan`) to `WEB_PUBLIC_ORIGINS`.

## Configuration (`.env`)

| Variable | Meaning | Default |
|---|---|---|
| `NVR_HOST` | DVR address (required, cannot be changed from the web page) | none |
| `NVR_SOFIA_PORT` / `NVR_RTSP_PORT` | DVR DVRIP / RTSP ports | `34567` / `554` |
| `WEB_BIND` / `WEB_PORT` | Listen address and port | `127.0.0.1` / `8094` |
| `WEB_PUBLIC_ORIGINS` | URLs opened through an HTTPS proxy, comma separated | none |
| `WEB_TZ` | Time zone for time sync (the DVR keeps local time) | `Asia/Tokyo` |
| `TIMESYNC_MAX_SEC` | Largest offset the automatic sync corrects (seconds, `0` = no limit) | `3600` |

Running `node server.js` directly also works; see [README_JA.md](README_JA.md) for those settings (`PORT`, `BIND`, `ALLOWED_HOSTS`, `DATA_DIR`, RTSP relay).

## Security notes

- Sign-in uses the DVR's own accounts. Sessions live in memory and no passwords are stored, except the optional time-sync login (plain text in `timesync-login.json`, only if you enable syncing while nobody is signed in).
- Keep it on a trusted network. Firmware flashing is deliberately not implemented.

## Tested with

- DVR firmware V4.02 family (2014 build), 4-channel analog DVR

Upstream was tested with firmware `V4.03.R11.C638023D`, hardware `NBD80X16S-KL`. Other Xiongmai devices that speak the same protocol (TCP 34567) may work.

## Tests

```bash
docker run --rm --network none -v "$PWD":/w:ro -w /w node:26.15.1-alpine3.25 node --test tests/*.test.mjs
```

The tests run against a fake DVR and never contact a real one.

## License

MIT, see [`LICENSE`](LICENSE). This is an unofficial project and is not affiliated with Xiongmai / JFTech.
