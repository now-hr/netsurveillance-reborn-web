# netsurveillance-web guide

English | [日本語](guide_ja.md)

A browser screen for viewing and managing XMeye (Xiongmai) DVRs without the Internet Explorer / ActiveX "NetSurveillance" client. It covers live view, recording playback and download, settings, storage, users and time sync.

The screenshots were taken with a 4-channel DVR running firmware from around 2014 (the model, firmware, serial number and IP address are hidden, and the camera video is blurred). The screen can be switched between English and Japanese.

## 1. Start

```bash
cd netsurveillance-web
cp sample.env .env          # set NVR_HOST to the DVR address (e.g. 192.168.1.10)
docker compose up -d
```

Open `http://127.0.0.1:8094/` in a browser. To stop it, run `docker compose down` (add `-v` to delete the saved settings too).

- The DVR is fixed by `NVR_HOST` in `.env`. It cannot be changed from the screen.
- It is meant to keep running (`restart: unless-stopped`), so it comes back after a host restart and keeps the time sync going. Use `docker compose down` to keep it stopped.
- To use it from other PCs or phones, put an HTTPS reverse proxy (Apache or similar) in front that forwards to `http://127.0.0.1:8094/`, and add the URL you open to `WEB_PUBLIC_ORIGINS` in `.env` (see "Quick start" in the [README](../README.md)). Live video only plays over HTTPS or on localhost.

## 2. Sign in

![Sign-in screen](images/en/01-login.png)

Sign in with an account of the DVR itself (the same user name and password as in the IE NetSurveillance client). The app does not store passwords. The selector at the bottom switches the screen language (English / 日本語).

## 3. Live

![Live (all cameras)](images/en/02-live.png)

Shows all cameras side by side. "Quality" at the top picks the stream for all cameras. "Auto" uses the light sub stream in the grid and the main stream when one camera is open.

![Live (one camera)](images/en/03-live-one.png)

Click a video to show that camera alone. The round pad at the bottom right is PTZ (pan, tilt, zoom, focus) and moves only while you hold it. Without a PTZ camera, pressing it does nothing. "Snapshot" saves the current picture and "← All cameras" goes back to the grid.

## 4. Playback

![Playback](images/en/04-playback.png)

Pick a camera and a date at the top left, and that day's recordings are listed by the hour. Click a recording to play it. Click the timeline below to jump to that time, and change the speed (1×, 2× and so on). "Download MP4" saves the recording being played as an MP4. One recording is an hour (about 400–800 MB). It is saved as it arrives from the DVR, so it starts at once but takes a few minutes to finish.

- Only one download runs at a time, for all users together (the DVR can send only so much, and overlapping downloads can stall playback or the DVR itself). While another download is running, a new one cannot start.
- "Range" saves only part of the recording (the default is the whole recording). Enter times as `01:05:00`. "Now" fills in the current playback position. Start and end must be inside that recording. The file runs from the key frame just before the start to the key frame just before the end (key frames come about every 2 seconds; if the end is the end of the recording, it goes to the very end). Next to "Range" it shows which recording the range belongs to. When auto-next moves on to the next recording, the range resets to the whole of that recording. The file is named "date_range_channel.mp4" (for example `2026-12-29_010500-011000_001.mp4`).
- While a download is running, the bottom shows "Downloading file name: ○ MB in ○ s" and "Stop download". Stopping cuts the DVR connection at once and finishes what has arrived as an MP4. The browser reports it as complete and saves the file (with the video up to the moment you stopped). Anyone can stop anyone's download.

![Choosing a date](images/en/05-calendar.png)

The app keeps the recording lists of finished days, so they show at once the second time (today and the oldest recorded day are asked from the DVR every time).

Click the date to open the calendar. This DVR is an old model that does not answer "which days have recordings", so the calendar instead colors the days inside the period that still has recordings in storage (2026-11-25 to 2026-12-30 in the picture). Days before that cannot be picked. A day that turns out to have no recordings when opened loses its color. The buttons on either side of the date move to the previous or next recorded day.

### Playing all cameras at once

![Playback of all cameras](images/en/10-playback-all.png)

Click "All cameras" on the left to play all cameras' recordings in a 2×2 grid, kept at the same time (click again for "One camera").

- The list on the left groups the cameras' recordings by start time. Click a row or the timeline and all cameras start together from that time. The clock waits until each camera's first picture arrives (up to 5 seconds).
- Pause (also the space key), speed, and the ← / → keys (10 seconds back or forward) apply to all cameras. Speed goes up to 2× (4 cameras at 4× is more than the DVR can send).
- Playback carries on across the hourly recording boundaries without stopping. Times when no camera has recordings are skipped.
- A camera with no recording at that time shows "no recording".
- Click a tile to switch to that camera alone, keeping the time. Going back with "All cameras" also keeps the time you were watching, and all cameras start together (if paused, it stays paused).
- While loading (until each camera's first picture arrives), the timeline, list, tiles and ← / → keys cannot move the time (the cursor shows a wait shape). The same goes for 2 seconds after a move. Moving again and again makes the DVR fall behind re-opening playback, and it stops answering for a while. Single-camera playback works the same way, and its slider is disabled. Even if a camera never answers, the controls unlock after 8 seconds.
- The cameras are kept in step by the time the DVR attaches to the video (to the second). Judged by the time burned into the video, all 4 cameras show the same second.

## 5. System and time sync

![System](images/en/06-system.png)

Shows the model, firmware, uptime and so on. The "Time" section below sets the clock.

- **NVR time / This PC**: the two clocks side by side. The DVR clock drifts little by little.
- **Set NVR time to this PC**: sets it right away.
- **Always keep the NVR clock in sync with this computer**: when on, the offset is checked at every "Check every" interval and corrected if it is more than 2 seconds. If the offset is more than 3600 seconds (1 hour), it is not corrected automatically but reported on the screen. This keeps a wrong PC clock from moving the recording times far back; set it by hand in that case (the limit is `TIMESYNC_MAX_SEC` in `.env`).
- **Keep syncing even when nobody is signed in to this app**: when on, it keeps syncing with the screen closed. In return, the password of the current account stays in plain text in `timesync-login.json` in the volume. It is safer with an account that is only allowed to set the time.

This DVR's time zone is still set to GMT+8 (China time). The DVR's own NTP is off, so that is fine for now. Turning on the DVR's NTP would put the clock an hour off, so use the sync on this screen.

Below that are config backup and restore, firmware information, and reboot. Reboot only works after you type "REBOOT".

## 6. Settings

![Settings](images/en/07-settings.png)

Reads and writes the DVR settings section by section. Pick a section on the left, change it, and click "Save changes" at the bottom to write it to the DVR. The box at the top searches the settings in English or Japanese.

- Changing the network settings (IP address and so on) can make the DVR unreachable. You are asked to confirm before saving.
- The "This viewer" section changes the app's display name and language.

## 7. Storage

![Storage](images/en/08-storage.png)

Shows the HDD capacity, the period that still has recordings, and what happens when it is full (overwrite the oldest recordings). "Format disk" deletes all recordings, so it only works after you type "FORMAT".

## 8. Events

![Events](images/en/09-events.png)

The left side lists alarms as they happen (motion detection and so on). The right side is the DVR log: pick a type and a period and click "Load". Sign-ins and sign-outs are recorded too.

## 9. Other screens

- **Cameras**: channel status, and adding or changing IP cameras (digital channels). This DVR has 4 analog channels, so it is mostly for checking status.
- **Users**: the accounts and groups stored in the DVR, and changing your own password.
- **RTSP link**: "RTSP link" on the live screen makes a URL to open in VLC and similar players.

## Troubleshooting

| Problem | What to check |
| --- | --- |
| Live stays black | Is it opened over HTTPS or on localhost? Is the browser Chrome or Edge (WebCodecs is needed)? |
| The screen does not open (403) | Is the name in the URL listed in `WEB_PUBLIC_ORIGINS`? |
| Cannot sign in | Is it a DVR account? Repeated wrong passwords can make the DVR lock the account |
| Waiting for the playback list | The first time, it asks the DVR "which days have recordings" and waits 5 seconds (this model does not answer) |
| Time sync shows a problem | The offset is above the limit (1 hour by default). Check this PC's clock, then set the time by hand |
