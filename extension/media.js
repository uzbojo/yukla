// Pure logic: what counts as media, format choice, bitrate and size maths, error wording. No chrome.* here.
import { T } from "./i18n.js";

const SUB_TYPES = ["text/vtt", "application/x-subrip", "application/x-srt", "text/srt", "application/ttml+xml", "application/ttaf+xml", "application/dfxp+xml"];
const SUB_EXT = ["vtt", "webvtt", "srt", "ttml", "dfxp", "ass", "ssa"];
const VAGUE = ["", "text/plain", "text/xml", "application/xml", "application/octet-stream", "binary/octet-stream"]; // servers that do not name the format
const MIN_SIZE = 300 * 1024; // smaller "videos" are previews, ads and stream segments

/** Classify a network response: {kind: 'sub'|'hls'|'dash'|'file', ext} or null. */
export function classify(url, type = "", size = 0) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const path = u.pathname.toLowerCase();
  const ext = (/\.([a-z0-9]{2,5})$/.exec(path) || [])[1] || "";
  type = type.split(";")[0].trim().toLowerCase();
  if (/(thumb(nail)?s?|sprites?|storyboards?)[^/]*\.vtt$/.test(path)) return null;
  if (/\/(api\/)?timedtext$/.test(path)) return { kind: "sub", ext: "json3" };
  if (SUB_EXT.includes(ext) || SUB_TYPES.includes(type)) {
    if (/(seg|frag|chunk|sequence)[^/]*\d+\.(web)?vtt$/.test(path) || /\/\d+\.(web)?vtt$/.test(path)) return null; // pieces of one HLS track
    return { kind: "sub", ext: ext || type.replace(/^.*[/+-]/, "") };
  }
  // An address without an extension can still say what it is. "weak": shown only once its text parses.
  const said = [...u.searchParams].find(([k, v]) => /^(file_?ext(ension)?|ext|format|fmt|type)$/i.test(k) && SUB_EXT.includes(v.toLowerCase()))?.[1].toLowerCase();
  if (VAGUE.includes(type) && (said || (/subtitle|caption/.test(path) && ["", "txt", "xml"].includes(ext)))) return { kind: "sub", ext: said || "", weak: true };
  if (/\.googlevideo\.com$/.test(u.hostname)) return null; // the page address covers YouTube
  if (ext === "m3u8" || ext === "m3u" || type.includes("mpegurl")) return { kind: "hls", ext: "m3u8" };
  if (ext === "mpd" || type === "application/dash+xml") return { kind: "dash", ext: "mpd" };
  if (["ts", "m4s", "m4f", "cmfv", "cmfa", "key"].includes(ext) || type === "video/mp2t" || type === "video/iso.segment") return null;
  const isFile = /^(video|audio)\//.test(type) || (["mp4", "webm", "mkv", "mov", "m4v", "flv", "avi", "mp3", "m4a", "ogg", "opus", "flac", "wav", "aac"].includes(ext) && !/^(text|image)\/|json/.test(type));
  if (!isFile || (size && size < MIN_SIZE)) return null;
  return { kind: "file", ext: ext || type.split("/")[1].replace("quicktime", "mov").replace("mpeg", "mp3").replace(/^x-/, "") };
}

/** Same resource requested again with another byte range or player nonce. */
export function dedupeKey(url) {
  const u = new URL(url);
  if (/timedtext$/.test(u.pathname)) return u.origin + u.pathname + ["v", "lang", "tlang", "name", "kind"].map((k) => u.searchParams.get(k) || "").join("|");
  for (const k of ["range", "bytestart", "byteend", "_nc_ohc"]) u.searchParams.delete(k);
  return u.href;
}

export function codec(c) {
  if (!c || c === "none") return "";
  if (/^(av01|av1)/.test(c)) return "AV1";
  if (/^(vp0?9|vp9)/.test(c)) return "VP9";
  if (/^vp0?8/.test(c)) return "VP8";
  if (/^(avc|h264)/.test(c)) return "H.264";
  if (/^(hev|hvc|hevc|h265|dvh)/.test(c)) return "H.265";
  if (/^mp4a|^aac/.test(c)) return "AAC";
  if (/^ec-3|^eac3/.test(c)) return "E-AC-3";
  if (/^ac-3|^ac3/.test(c)) return "AC-3";
  return c.split(".")[0].toUpperCase();
}

export const isAudio = (f) => f.vcodec === "none" && f.acodec !== "none";
export const isVideo = (f) => f.vcodec !== "none";
/** kbit/s of the track itself, 0 when unknown. */
export const kbps = (f) => (isAudio(f) ? f.abr || f.tbr : f.acodec === "none" ? f.vbr || f.tbr : f.tbr || f.vbr) || 0;
export const bytes = (f, duration) => f.filesize || f.filesize_approx || (duration && kbps(f) ? (kbps(f) * 1000 / 8) * duration : 0);
const shortSide = (f) => (f.width && f.height ? Math.min(f.width, f.height) : f.height || 0);
export const quality = (f) => (shortSide(f) ? `${shortSide(f)}p${f.fps > 31 ? Math.round(f.fps) : ""}` : f.format_note || "Video");

const SORTS = {
  quality: (a, b) => shortSide(b) - shortSide(a) || (b.fps || 0) - (a.fps || 0) || kbps(b) - kbps(a),
  bitrate: (a, b) => kbps(b) - kbps(a),
  size: (a, b) => bytes(b, 1) - bytes(a, 1),
};
export const sortVideo = (formats, by, duration) =>
  formats.filter((f) => isVideo(f) && !f.has_drm).sort(by === "size" ? (a, b) => bytes(b, duration) - bytes(a, duration) : SORTS[by] || SORTS.quality);
/** A track of unknown bitrate is left out when the same language has a measured one. */
export const sortAudio = (formats) => formats.filter((f) => isAudio(f) && !f.has_drm && (kbps(f) || !formats.some((o) => isAudio(o) && !o.has_drm && kbps(o) && o.language === f.language))).sort((a, b) => (b.language_preference || 0) - (a.language_preference || 0) || kbps(b) - kbps(a));

/** Index of the row to preselect under a height limit (0 = no limit). Expects quality order. */
export function preferred(sorted, limit) {
  if (!limit) return sorted[0];
  return sorted.find((f) => shortSide(f) <= limit) || sorted[sorted.length - 1];
}

/** The best row of each quality, so the list stays short. Rows that fit the wanted container win. */
export function compact(sorted, container) {
  const rows = new Map();
  const fits = (f) => containers(f).includes(container);
  for (const f of sorted) {
    const key = quality(f), old = rows.get(key);
    if (!old || (!fits(old) && fits(f))) rows.set(key, f);
  }
  return [...rows.values()];
}

/** The ticked subtitles. ticked: Map key -> language, or undefined while the user has not touched the list.
 *  A list that was loaded again may name a track differently, so a lost key is matched by its language. */
export function chosenSubs(all, ticked, standard) {
  if (!ticked) return all.filter((s) => standard.includes(s));
  const base = (l) => (l || "").toLowerCase().split(/[-_]/)[0];
  const lost = [...ticked].filter(([k, l]) => l && !all.some((s) => s.key === k)).map(([, l]) => all.find((s) => base(s.lang) === base(l)));
  return all.filter((s) => ticked.has(s.key) || lost.includes(s));
}

/** Containers that can hold this video without re-encoding. */
export function containers(f) {
  const c = codec(f.vcodec);
  if (c === "VP8") return ["mkv", "webm"];
  if (c === "VP9" || c === "AV1") return f.acodec === "none" || /opus|vorbis/.test(f.acodec || "") ? ["mp4", "mkv", "webm"] : ["mp4", "mkv"];
  if (c === "H.264" || c === "H.265") return ["mp4", "mkv", "mov"];
  return ["mp4", "mkv"];
}

/** yt-dlp format expression for one chosen video row. */
export function videoSpec(f, container, lang) {
  if (f.acodec !== "none") return f.format_id;
  const l = lang ? `[language=${lang}]` : "";
  const ext = container === "webm" ? "[ext=webm]" : container === "mkv" ? "" : "[ext=m4a]";
  const audio = [...new Set([`ba${l}${ext}`, `ba${l}`, "ba"])].map((a) => `${f.format_id}+${a}`);
  return [...audio, f.format_id].join("/");
}
export function bestSpec(limit, container) {
  const h = limit ? `[height<=${limit}]` : "";
  return [...new Set([...(container === "mkv" ? [] : [`bv*${h}+ba[ext=m4a]`]), `bv*${h}+ba`, `b${h}`, "bv*+ba", "b"])].join("/");
}

/** "1:02:03", "2:05" or "45.5" to seconds. "" stays "", nonsense is null. */
export function parseTime(t) {
  t = t.trim();
  if (!t) return "";
  if (!/^(\d+:){0,2}\d+(\.\d+)?$/.test(t)) return null;
  return t.split(":").reduce((s, x) => s * 60 + Number(x), 0);
}

export const fmtRate = (k) => (!k ? T`bitreyt noma'lum` : k >= 1000 ? `${(k / 1000).toFixed(k >= 10000 ? 1 : 2)} Mbit/s` : `${Math.round(k)} kbit/s`);
export function fmtSize(b) {
  if (!b) return "";
  const i = Math.min(3, Math.floor(Math.log(b) / Math.log(1024)));
  return `${(b / 1024 ** i).toFixed(i > 1 && b / 1024 ** i < 100 ? 1 : 0)} ${["B", "KB", "MB", "GB"][i]}`;
}
export function fmtTime(s) {
  s = Math.round(s || 0);
  const p = (n) => String(n).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${Math.floor(s / 60)}:${p(s % 60)}`;
}

/** Our info shape from the player data a YouTube page already holds. One row per height: the player picks the codec. */
export function fromYouTube(r) {
  const all = r.streamingData?.adaptiveFormats || [];
  const rate = (f) => (f.averageBitrate || f.bitrate || 0) / 1000;
  const rank = (f) => ["av01", "vp9", "vp09"].findIndex((c) => f.mimeType.includes(c)) >= 0 ? 1 : 0;
  const rows = new Map();
  for (const f of all.filter((x) => x.height)) {
    const old = rows.get(f.qualityLabel);
    if (!old || rank(f) > rank(old) || (rank(f) === rank(old) && rate(f) > rate(old))) rows.set(f.qualityLabel, f);
  }
  const sound = all.filter((f) => f.mimeType.startsWith("audio")).sort((a, b) => rate(b) - rate(a))[0];
  const base = (f) => ({ format_id: String(f.itag), tbr: rate(f), filesize: Number(f.contentLength) || 0 });
  const tracks = r.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  const sub = (t) => ({ lang: t.languageCode, name: t.name?.simpleText || t.name?.runs?.[0]?.text || t.languageCode });
  return {
    page: true, title: r.videoDetails.title, uploader: r.videoDetails.author, duration: Number(r.videoDetails.lengthSeconds), live: !!r.videoDetails.isLive,
    thumbnail: r.videoDetails.thumbnail?.thumbnails?.at(-1)?.url || "",
    formats: [
      ...[...rows.values()].map((f) => ({ ...base(f), width: f.width, height: f.height, fps: f.fps, level: parseInt(f.qualityLabel), vcodec: "page", acodec: "none", dynamic_range: /HDR/.test(f.qualityLabel) ? "HDR" : "" })),
      ...(sound ? [{ ...base(sound), vcodec: "none", acodec: /codecs="([^"]+)/.exec(sound.mimeType)?.[1] || "" }] : []),
    ],
    subs: tracks.filter((t) => t.kind !== "asr").map(sub), autoSubs: tracks.filter((t) => t.kind === "asr").map(sub),
  };
}

/** Streams the page requested, most complete first. */
export const streams = (found) => {
  const rank = { hls: 0, dash: 1, file: 2 };
  return found.filter((f) => f.kind !== "sub").sort((a, b) => rank[a.kind] - rank[b.kind] || b.size - a.size);
};

/** What to try after a failed download: "nosubs" | "again" | "session" | "stream" | "player" | "" (give up). */
export function nextWay(raw, job, { session, stream }) {
  if (job.capture || /DRM|No space left|CANCELLED/.test(raw) || explain(raw).fix === "install") return "";
  const o = job.opts;
  if (o.subLang && /subtitle/i.test(raw)) return "nosubs"; // the video matters more than the captions inside it
  if (/timed out|getaddrinfo|resolve host|connection|has exited/i.test(raw) && (job.tries || 0) < 2) return "again";
  // YouTube may punish an account whose session is used outside the browser, so never there.
  if (session && explain(raw).fix === "cookies" && !job.src.cookies && !/(youtube\.com|youtu\.be)$/.test(new URL(job.src.url).hostname)) return "session";
  if (!job.fallback || o.playlist) return "";
  if (stream && !job.src.stream) return "stream";
  return o.from || o.to ? "" : "player";
}

/** Turn a yt-dlp or Chrome error into {text, fix}. fix: 'cookies' | 'update' | 'install' | ''. */
export function explain(raw) {
  const has = (re) => re.test(raw);
  if (has(/^FILE_MISSING/)) return { text: T`Fayl topilmadi. U ko'chirilgan yoki o'chirilgan.`, fix: "" };
  if (has(/native messaging host not found|HELPER_MISSING/i)) return { text: T`Yordamchi dastur o'rnatilmagan.`, fix: "install" };
  if (has(/host is forbidden/i)) return { text: T`Yordamchi boshqa extension ID uchun o'rnatilgan. INSTALL.bat faylini qayta ishga tushiring.`, fix: "install" };
  if (has(/host has exited|Error when communicating/i)) return { text: T`Yordamchi dastur to'xtab qoldi. Qayta urinib ko'ring.`, fix: "" };
  if (has(/^INCOMPLETE/)) return { text: T`Video to'liq yig'ilmadi, shuning uchun fayl saqlanmadi. Reklama xalaqit bergan bo'lishi mumkin. Qayta urinib ko'ring.`, fix: "" };
  if (has(/^STALLED/)) return { text: T`Pleyer yuklashdan to'xtab qoldi. Sahifada video ijro bo'layotganini tekshirib, qayta urining.`, fix: "" };
  if (has(/^NOPLAYER/)) return { text: T`Sahifadagi pleyer ishga tushmadi. Videoni o'zingiz ijro ettirib, qayta urining.`, fix: "" };
  if (has(/^CLOSED/)) return { text: T`Video sahifasi yopildi yoki almashdi. Yuklash tugaguncha uni ochiq qoldiring.`, fix: "" };
  if (has(/^LIVE/)) return { text: T`Jonli efirni pleyerdan yig'ib bo'lmaydi.`, fix: "" };
  if (has(/DRM/)) return { text: T`Bu video DRM bilan himoyalangan. Uni yuklab bo'lmaydi.`, fix: "" };
  if (has(/sign in|log ?in|cookies|private|members|age.?restrict|not a bot|account|authenti|empty media response/i)) return { text: T`Sayt bu usulda ruxsat bermadi.`, fix: "cookies" };
  if (has(/Unsupported URL|No video formats|no video|Unable to extract/i)) return { text: T`Bu sahifada video topilmadi. Videoni ijro eting, keyin qayta urinib ko'ring.`, fix: "" };
  if (has(/HTTP Error 403|HTTP Error 401/i)) return { text: T`Sayt ruxsat bermadi.`, fix: "cookies" };
  if (has(/HTTP Error 429/i)) return { text: T`Sayt so'rovlarni vaqtincha chekladi. Birozdan keyin urinib ko'ring.`, fix: "cookies" };
  if (has(/HTTP Error 404|removed|unavailable|not available/i)) return { text: T`Video o'chirilgan yoki bu hududda ochilmaydi.`, fix: "" };
  if (has(/No space left/i)) return { text: T`Diskda joy qolmadi.`, fix: "" };
  if (has(/timed out|getaddrinfo|resolve|connection/i)) return { text: T`Tarmoq javob bermadi. Internetni tekshirib, qayta urining.`, fix: "" };
  if (has(/ffmpeg.*not found|ffmpeg is not installed/i)) return { text: T`ffmpeg topilmadi. INSTALL.bat faylini qayta ishga tushiring.`, fix: "install" };
  return { text: T`Yuklab bo'lmadi.`, fix: "update" };
}
