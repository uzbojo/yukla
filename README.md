# Yukla: video and subtitle downloader

[O'zbekcha](README.uz.md) | [Русский](README.ru.md)

A free extension for Chrome, Edge and Brave on Windows. It downloads video, audio and subtitles without losing quality and shows the bitrate of every version. No account, no download limits, no ads. The interface is in English, Russian and Uzbek.

![Subtitles, themes and favourites](docs/screenshot.png)

## Install

1. Unzip the folder to a place where it can stay. If Windows blocked the zip, open its Properties first and tick **Unblock**.
2. Double-click `INSTALL.bat`. No admin rights are needed. It builds a small helper program on your computer and gets `yt-dlp`, `ffmpeg` and `deno` through `winget` when they are missing.
3. Open `chrome://extensions` and turn on **Developer mode**.
4. Press **Load unpacked** and choose the `extension` folder.

To update, replace the files and run `INSTALL.bat` again: Yukla restarts itself the next time you open its window. If you move the folder later, repeat steps 2 and 4. To remove: `INSTALL.bat -Remove`, then remove the extension from the browser.

## Android

Browsers that take Chrome extensions (Quetta, Lemur, Kiwi and others) get their own package. It needs no helper program: joining, converting and cutting happen inside the browser.

1. `node mobile/build.mjs <new folder>` and zip what is **inside** that folder.
2. In the phone browser open the extensions page, switch on developer mode and load the zip.

What differs from the computer version: YouTube is collected from the page's own player, so keep the page open; whole playlists are not offered; subtitles inside a video are WebVTT, which not every player shows.

## Use

- **Alt+Y** opens the window, **Alt+Shift+Y** downloads the page's video in the best quality at once. The same command is in the right-click menu.
- **Video**: every version with its codec and bitrate, or only the best of each quality. The list is there at once on YouTube and on sites whose stream the player has loaded. MP4, MKV, WebM, MOV without re-encoding. Trim, subtitles inside the video, audio language, whole playlists.
- **Audio**: original, MP3 320k, M4A, Opus, FLAC, WAV.
- **Subtitles**: SRT, VTT, text, text with time, ASS, LRC, CSV, JSON. Your favourite languages are ticked in advance; turn any of them off or others on before you download. Two languages can go into one file.
- **While a video plays**: save a frame, small window, playback speed.
- **Several links** pasted into the link field all go into the queue.
- **Look**: 19 themes and your own, your own background picture, any installed font, liquid or frosted glass.
- **Download button over videos**: off by default, see Settings, General.

If a site refuses, Yukla tries the stream found on the page and then the page's own player. If a site stops working: Settings, General, Downloader, Update.

## Limits

- Video protected by DRM (Netflix, Disney+, Spotify and similar) cannot be downloaded.
- Live streams are not recorded.
- Download only what you have the right to download.

## Privacy

Yukla collects nothing and has no server. It needs access to all sites to find the video on the page you are on. "Browser session" is optional: it gives the site's cookies only to the helper on your computer, and the temporary file is deleted afterwards.

## Files

| File | Purpose |
|---|---|
| `extension/background.js` | watches the network, runs the queue, talks to the helper |
| `extension/media.js`, `subs.js` | finding media, choosing formats, reading and converting subtitles |
| `extension/capture.js`, `bridge.js` | collecting from the page's player |
| `extension/popup.*`, `themes.js`, `glass.js`, `lens.js` | the window, themes, the glass effect |
| `extension/button.js` | the button over videos |
| `extension/i18n.js` | English and Russian texts |
| `helper/Helper.cs` | the local program that runs `yt-dlp` and `ffmpeg` |

Tests: `node test/test.mjs` and `helper\yukla-helper.exe --selftest`.
