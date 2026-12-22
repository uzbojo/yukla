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
  const l = lang ? `[language=${lang}]` : "";
  const ext = container === "webm" ? "[ext=webm]" : container === "mkv" ? "" : "[ext=m4a]";
  const sound = [...new Set([`ba${l}${ext}`, `ba${l}`, "ba"])];
  const quick = f.format_id.startsWith("bv*"); // named by its properties: it may turn out to hold the sound itself
  if (f.acodec !== "none" && !quick) return f.format_id;
  const ways = [f.format_id];
  if (f.near?.height) ways.push(`bv*[height=${f.near.height}][vcodec^=${f.near.vcodec}]`, `bv*[height=${f.near.height}]`, `bv*[height<=${f.near.height}]`);
  if (quick && f.height) ways.push(`bv*[height=${f.height}]`, `bv*[height<=${f.height}]`);
  return [...ways.flatMap((v) => [...sound.map((x) => `${v}+${x}`), v]), ...(f.near || quick ? ["b"] : [])].join("/");
}
/** The same for one sound track. */
export const audioSpec = (f) => (f.near ? [...(f.near.language ? [`ba[format_id^=${f.format_id}][language=${f.near.language}]`] : []), f.format_id, `ba[format_id^=${f.format_id}]`, "ba", "b"].join("/") : /^(ba|bv)/.test(f.format_id) ? `${f.format_id}/ba/b` : f.format_id);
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

/** Chapters written in a description as lines of "0:00 Name": [{start_time, title}]. */
export function chaptersIn(text, duration) {
  const list = (text || "").split("\n").map((l) => /^\W{0,4}((?:\d{1,2}:)?\d{1,2}:\d{2})[)\]]?(?:\s*[-–—:|.])?\s+(.*\p{L}.*)$/u.exec(l.trim())).filter(Boolean).map(([, t, title]) => ({ start_time: parseTime(t), title: title.trim().slice(0, 100) }));
  const good = list.length > 2 && list[0].start_time === 0 && list.every((c, i) => (!i || c.start_time > list[i - 1].start_time) && (!duration || c.start_time < duration));
  return good ? list : [];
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

/** Our info shape from the player data a YouTube page already holds: every version with its codec and real bitrate. */
export function fromYouTube(r) {
  const seen = new Set();
  const formats = (r.streamingData?.adaptiveFormats || []).filter((f) => !f.isDrc && !/drc/i.test(f.xtags || "")).map((f) => {
    const lang = f.audioTrack?.id?.split(".")[0], video = f.mimeType.startsWith("video"), c = /codecs="([^"]+)/.exec(f.mimeType)?.[1] || "";
    return {
      format_id: String(f.itag), tbr: (f.averageBitrate || f.bitrate || 0) / 1000, filesize: Number(f.contentLength) || 0,
      vcodec: video ? c : "none", acodec: video ? "none" : c,
      ...(video ? { width: f.width, height: f.height, fps: f.fps, dynamic_range: /HDR/.test(f.qualityLabel) ? "HDR" : "" } : { language: lang, language_preference: f.audioTrack ? (f.audioTrack.audioIsDefault ? 10 : -1) : 0 }),
      // The downloader may be offered other versions than the page: then the nearest one.
      near: video ? { height: f.height, vcodec: c.split(".")[0] } : { language: lang },
    };
  }).filter((f) => { const k = f.format_id + (f.language || ""); return !seen.has(k) && seen.add(k); });
  const list = r.captions?.playerCaptionsTracklistRenderer || {}, tracks = list.captionTracks || [];
  const label = (t) => t?.simpleText || t?.runs?.[0]?.text;
  const sub = (t) => ({ lang: t.languageCode, name: label(t.name) || t.languageCode });
  const base = tracks.find((t) => t.kind === "asr" && t.isTranslatable !== false) || tracks.find((t) => t.isTranslatable);
  const translated = base ? (list.translationLanguages || []).filter((l) => !tracks.some((t) => t.languageCode === l.languageCode))
    .map((l) => ({ lang: l.languageCode, name: label(l.languageName) || l.languageCode, from: { lang: base.languageCode, auto: base.kind === "asr" } })) : [];
  return {
    page: true, title: r.videoDetails.title, uploader: r.videoDetails.author, duration: Number(r.videoDetails.lengthSeconds), live: !!r.videoDetails.isLive,
    thumbnail: r.videoDetails.thumbnail?.thumbnails?.at(-1)?.url || "", formats,
    chapters: chaptersIn(r.videoDetails.shortDescription, Number(r.videoDetails.lengthSeconds)),
    subs: tracks.filter((t) => t.kind !== "asr").map(sub), autoSubs: [...tracks.filter((t) => t.kind === "asr").map(sub), ...translated],
  };
}

/** The versions an HLS playlist offers: {formats, duration, live}. A playlist of segments is one version of unknown quality. */
export function fromHls(text) {
  if (!text.trimStart().startsWith("#EXTM3U")) return null;
  const attrs = (line) => Object.fromEntries([...line.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)].map(([, k, v]) => [k, v.replace(/^"|"$/g, "")]));
  const lines = text.split(/\r?\n/), of = (tag) => lines.filter((l) => l.startsWith(tag)).map((l) => attrs(l.slice(tag.length)));
  const has_drm = /#EXT-X-(SESSION-)?KEY:.*(SAMPLE-AES|widevine|playready|fairplay|streamingkeydelivery)/i.test(text);
  const media = of("#EXT-X-MEDIA:");
  const formats = of("#EXT-X-STREAM-INF:").map((a) => {
    const codecs = (a.CODECS || "").split(",").map((c) => c.trim()), v = codecs.find((c) => /^(avc|hvc|hev|vp|av01|dvh)/.test(c)), s = codecs.find((c) => /^(mp4a|ac-3|ec-3|opus|flac)/i.test(c));
    const [width, height] = (a.RESOLUTION || "").split("x").map(Number), apart = media.some((x) => x.TYPE === "AUDIO" && x["GROUP-ID"] === a.AUDIO && x.URI);
    // Rounded the way yt-dlp counts it, so that the row can be found again there.
    return { tbr: Number(a["AVERAGE-BANDWIDTH"] || a.BANDWIDTH || 0) / 1000, width: width || undefined, height: height || undefined, fps: Number(a["FRAME-RATE"]) || undefined,
      vcodec: v || (s && !height && codecs.length ? "none" : ""), acodec: apart ? "none" : s || "", dynamic_range: /PQ|HLG/.test(a["VIDEO-RANGE"]) ? "HDR" : "", has_drm };
  }).filter((f, i, all) => all.findIndex((x) => x.tbr === f.tbr && x.height === f.height && x.vcodec === f.vcodec) === i).map((f) => ({ ...f, format_id: specOf(f) }));
  const subs = media.filter((x) => x.TYPE === "SUBTITLES" && x.URI).map((x) => ({ lang: x.LANGUAGE || x.NAME, name: x.NAME })).filter((x, i, all) => all.findIndex((y) => y.lang === x.lang) === i);
  if (formats.length) return { formats, subs, duration: 0, live: false };
  const duration = lines.reduce((n, l) => n + (l.startsWith("#EXTINF:") ? parseFloat(l.slice(8)) || 0 : 0), 0);
  return duration ? { formats: [{ format_id: "b/bv*+ba", vcodec: "", acodec: "", has_drm }], duration, live: !text.includes("#EXT-X-ENDLIST") } : null;
}

/** The versions in a DASH manifest, same shape as fromHls(). */
export function fromDash(text) {
  if (!/<MPD[\s>]/.test(text)) return null;
  const attrs = (tag) => Object.fromEntries([...tag.matchAll(/([\w:]+)="([^"]*)"/g)].map(([, k, v]) => [k, v]));
  const rate = (r) => { const [a, b = 1] = (r || "").split("/").map(Number); return a / b || undefined; };
  const formats = [];
  for (const set of text.match(/<AdaptationSet[\s\S]*?<\/AdaptationSet>/g) || []) {
    const outer = attrs(/<AdaptationSet[^>]*>/.exec(set)[0]);
    for (const tag of set.match(/<Representation[^>]*>/g) || []) {
      const a = { ...outer, ...attrs(tag) }, type = a.mimeType || a.contentType || "", audio = type.startsWith("audio");
      if (!audio && !type.startsWith("video")) continue;
      const f = { tbr: Number(a.bandwidth || 0) / 1000, vcodec: audio ? "none" : a.codecs || "", acodec: audio ? a.codecs || "mp4a" : "none", has_drm: set.includes("<ContentProtection"),
        ...(audio ? { language: a.lang } : { width: Number(a.width) || undefined, height: Number(a.height) || undefined, fps: rate(a.frameRate) }) };
      formats.push({ ...f, format_id: specOf(f) });
    }
  }
  const t = /mediaPresentationDuration="P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?"/.exec(text);
  return formats.length ? { formats, duration: t ? (t[1] || 0) * 86400 + (t[2] || 0) * 3600 + (t[3] || 0) * 60 + Number(t[4] || 0) : 0, live: /type="dynamic"/.test(text) } : null;
}
/** Names a version by its height and bitrate, for when the downloader has not numbered it yet. */
function specOf(f) {
  const near = f.tbr ? `[tbr>${(f.tbr - 1).toFixed(0)}][tbr<${(f.tbr + 1).toFixed(0)}]` : "";
  if (f.vcodec === "none") return `ba${near}`;
  return `bv*${f.height ? `[height=${f.height}]` : ""}${near}`;
}
/** Of two lists of versions, is the first the better one? */
export function beats(a, b) {
  const top = (x) => { const v = sortVideo(x.formats, "quality")[0]; return v ? [shortSide(v), kbps(v)] : [0, 0]; };
  const [p, q] = [top(a), top(b)];
  return p[0] !== q[0] ? p[0] > q[0] : p[1] > q[1];
}

/** Streams the page requested, most complete first. */
export const streams = (found) => {
  const rank = { hls: 0, dash: 1, file: 2 };
  return found.filter((f) => f.kind !== "sub").sort((a, b) => rank[a.kind] - rank[b.kind] || b.size - a.size);
};

/** What to try after a failed download: "nosubs" | "again" | "session" | "stream" | "player" | "" (give up). */
export function nextWay(raw, job, { session, stream, cuts }) {
  if (job.capture || /DRM|No space left|CANCELLED/.test(raw) || explain(raw).fix === "install") return "";
  const o = job.opts;
  if (o.subLang && /subtitle/i.test(raw)) return "nosubs"; // the video matters more than the captions inside it
  if (/timed out|getaddrinfo|resolve host|connection|has exited/i.test(raw) && (job.tries || 0) < 2) return "again";
  // YouTube may punish an account whose session is used outside the browser, so never there.
  if (session && explain(raw).fix === "cookies" && !job.src.cookies && !/(youtube\.com|youtu\.be)$/.test(new URL(job.src.url).hostname)) return "session";
  if (!job.fallback || o.playlist) return "";
  if (stream && !job.src.stream) return "stream";
  return (o.from || o.to) && !cuts ? "" : "player"; // cuts: what is collected can be cut afterwards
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
