# Yukla: video, subtitle, manga and picture downloader

[O'zbekcha](README.uz.md) | [Русский](README.ru.md)

A free extension for Chrome, Edge and Brave on Windows. It downloads video, audio and subtitles without losing quality and shows the bitrate of every version. No account, no download limits, no ads. It also saves manga, manhwa and pictures in their original files. The interface is in English, Russian and Uzbek.

![Video list, manga and themes](docs/screenshot.png)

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

What differs from the computer version: YouTube is collected from the page's own player, so keep the page open; a playlist is taken by ticking its videos, each one plays in a tab of its own; subtitles inside a video are WebVTT, which not every player shows. Manga and pictures work as on the computer; a chapter that has to be read page by page opens in a new tab, stay on it until Yukla brings you back.

## Use

- **Alt+Y** opens the window, **Alt+Shift+Y** downloads the page's video in the best quality at once. The same command is in the right-click menu.
- **Video**: every version with its codec and bitrate, or only the best of each quality. The list is there at once on YouTube and on sites whose stream the player has loaded. MP4, MKV, WebM, MOV without re-encoding. Trim, subtitles inside the video, audio language, whole playlists. The ends of a cut can be taken from the playing video or from its chapters, and one download can be split into a file per chapter. On YouTube, sponsor segments can be cut out (their places come from the [SponsorBlock](https://sponsor.ajay.app) database).
- **Lists**: on a playlist, a channel or any page with many videos, press "Choose and download", tick what you need and take it as MP4 or MP3. What you downloaded before is marked, so new videos and new chapters are one press away.
- **Audio**: original, MP3 320k, M4A, Opus, FLAC, WAV.
- **Subtitles**: SRT, VTT, text, text with time, ASS, LRC, CSV, JSON. Your favourite languages are ticked in advance; turn any of them off or others on before you download. Two languages can go into one file. A track can be read in the window: search in it, press a line to move the video there.
- **Manga and manhwa**: open a series or a chapter and the Manga tab lists the chapters. Tick them or type a range such as `1-20, 25`, then take CBZ, PDF, EPUB, ZIP or separate files, one per chapter or all in one. The site's own files are kept byte for byte; a PDF holds JPEG and most PNG pages unchanged and the rest without loss. EPUB is made for e-readers: one picture on a page, long strips cut between the drawings, right to left when you ask for it. Nothing is tied to particular sites: Yukla reads the page, its scripts and, when that is not enough, goes through the chapter in a small window. Cancelled or broken downloads go on from the chapter they stopped at, and a page that could not be had is always named.
- **Pictures**: every picture on the page with its size, chosen by hand or all at once, saved separately or as ZIP, PDF or CBZ. Yukla looks for a bigger copy behind each preview. "Download picture in original quality" is in the right-click menu too.
- **While a video plays**: save a frame, small window, playback speed.
- **Several links** pasted into the link field all go into the queue.
- **Look**: 20 themes and your own, your own background picture, any installed font, liquid or frosted glass.
- **Speed limit** and the author's name in file names: Settings, General.
- **Download button over videos**: off by default, see Settings, General.

If a site refuses, Yukla tries the stream found on the page and then the page's own player. If a site stops working: Settings, General, Downloader, Update.

## Limits

- Video protected by DRM (Netflix, Disney+, Spotify and similar) cannot be downloaded.
- Live streams are not recorded.
- Manga sites that scramble their pages or show them only to those who paid are not unlocked. When a site checks that you are not a robot, you answer it yourself in the window that opens, and the download goes on.
- Download only what you have the right to download.

## Privacy

Yukla collects nothing and has no server. It needs access to all sites to find the video on the page you are on. "Browser session" is optional: it gives the site's cookies only to the helper on your computer, and the temporary file is deleted afterwards. The marks of what was downloaded stay in your browser and can be cleared in Settings, General. If you turn on cutting of sponsor segments, SponsorBlock is asked about the video.

## Files

| File | Purpose |
|---|---|
| `extension/background.js` | watches the network, runs the queue, talks to the helper |
| `extension/media.js`, `subs.js` | finding media, choosing formats, reading and converting subtitles |
| `extension/capture.js`, `bridge.js` | collecting from the page's player |
| `extension/popup.*`, `themes.js`, `glass.js`, `lens.js` | the window, themes, the glass effect |
| `extension/shelf.js` | the Manga and Pictures tabs |
| `extension/clips.js`, `had.js` | the list of the page's videos, the marks of what was downloaded |
| `extension/gather.js`, `manga.js` | finding pictures and videos in a page, telling pages and chapters from the rest |
| `extension/book.js`, `pack.js`, `net.js` | downloading chapters and making CBZ, ZIP, PDF and EPUB |
| `extension/button.js` | the button over videos |
| `extension/i18n.js` | English and Russian texts |
| `helper/Helper.cs` | the local program that runs `yt-dlp` and `ffmpeg` |

Tests: `node test/test.mjs`, `node test/manga.mjs` and `helper\yukla-helper.exe --selftest`.
