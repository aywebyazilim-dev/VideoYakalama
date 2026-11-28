<div align="center">

<img src="docs/img/banner.png" alt="Video Yakalama" width="100%">

<br>

![Version](https://img.shields.io/badge/version-0.12.0-6b5cf6?style=for-the-badge)
![Chrome and Edge](https://img.shields.io/badge/Chrome%20%7C%20Edge-Manifest%20V3-a497ff?style=for-the-badge&logo=googlechrome&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-1f7a4d?style=for-the-badge)

**A Chrome / Edge extension that captures the video you are playing and downloads it with one click, no link hunting.**
MP4, HLS (.m3u8), DASH and YouTube. Multi-connection downloads, pause/resume, audio-only.

[Türkçe](README.md)

</div>

---

> The interface is in Turkish. This page is a short English summary; the [Turkish README](README.md) is the full reference.

## What it does

Play a video in your browser; the extension watches the tab's network traffic, picks the video that is actually playing and offers it as a single card. Press **Download** (or the button that appears on top of the player) and the file is saved to `Downloads\VideoYakalama`.

<p align="center">
  <img src="docs/img/01-youtube-oynatici-dugme.png" alt="Download button on the player" width="85%">
</p>

## Features

- **Download button on the player** (also in fullscreen); picks the highest quality.
- **Only the playing video** is listed; ads and previews are tucked away.
- **File info window** (like IDM): name, quality, duration and size before you start; or add to the queue for later.
- **Multi-connection downloads**: single files are split into 8 MB chunks and fetched over 8 parallel connections (1 / 4 / 8 / 16).
- **Pause and resume**, even after a restart (with the helper program).
- **HLS to MP4** with ffmpeg stream copy (no re-encoding); AES-128 decryption; separate audio merged.
- **YouTube** via yt-dlp, highest resolution and frame rate, as MP4.
- **Audio only**: M4A (no re-encode when the source is AAC) or MP3 320 kbps.
- **Self-updating yt-dlp** (checks at most once a day).

## Supported

| Type | With helper | Without helper |
| --- | --- | --- |
| Single file (`.mp4`, `.webm`…) | ✅ | ✅ |
| HLS (`.m3u8`) | ✅ MP4 | ✅ `.ts` / `.mp4` (in browser memory) |
| HLS, AES-128 | ✅ | ✅ |
| HLS, separate audio | ✅ | ❌ |
| DASH (`.mpd`) | ✅ | ❌ |
| YouTube | ✅ | ❌ |
| Live streams | ⏳ not yet | ⏳ not yet |
| DRM-protected (Netflix, Disney+…) | ❌ | ❌ |

## Install

Requires Chrome 116+ (or Edge). The helper program is for Windows.

1. Download the zip from [Releases](../../releases/latest) and extract it to a **permanent folder** (e.g. `C:\VideoYakalama`).
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and select the `eklenti` folder.
3. *(Recommended)* Run `yardimci\kur.bat`. It installs/updates yt-dlp, finds ffmpeg and registers the helper for Chrome and Edge (current user only, `HKCU`). Python is required; ffmpeg and Deno are offered through `winget`.

To remove: delete the extension from `chrome://extensions` and run `yardimci\kaldir.bat`.

## Permissions and privacy

The extension runs on all sites (to see video requests wherever you play them) and does not send data to any server of its own. For yt-dlp downloads the page's session cookies are written to a temporary file for yt-dlp and deleted afterwards. The helper talks to the video's own server and to pypi.org to check for new yt-dlp versions.

## Disclaimer

Use it only for **your own videos** or content you are **allowed to download**. Copyright and sites' terms of use are your responsibility. DRM-protected content is not supported.

## License

[MIT](LICENSE)
