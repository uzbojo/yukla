// Phones have no native helper. This page answers the same commands (see helper/Helper.cs) with the browser's own means:
// fetch for the network, Mediabunny for joining and converting, the browser's private file system for unfinished files.
import * as mb from "./lib/mediabunny.js";
import { registerMp3Encoder } from "./lib/mp3.js";
import { registerFlacEncoder } from "./lib/flac.js";
import { classify, fromHls, fromDash, beats, streams } from "./media.js";
import { readSettings } from "./settings.js";
import { T } from "./i18n.js";

globalThis[Symbol.for("@mediabunny/mp3-encoder:workerUrl")] = chrome.runtime.getURL("lib/mp3.worker.js");
globalThis[Symbol.for("@mediabunny/flac-encoder:workerUrl")] = chrome.runtime.getURL("lib/flac.worker.js");
globalThis[Symbol.for("mediabunny:workerUrl")] = chrome.runtime.getURL("lib/mediabunny.worker.js");
registerMp3Encoder();
registerFlacEncoder();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ask(t, data) {
  const r = await chrome.runtime.sendMessage({ t, ...data });
  if (r?.error) throw new Error(r.error);
  return r?.data;
}

// ---- unfinished files ----

const store = (async () => {
  const root = await navigator.storage.getDirectory();
  await root.removeEntry("work", { recursive: true }).catch(() => {}); // left by a browser that was closed
  return root.getDirectoryHandle("work", { create: true });
})();
let files = 0;
/** A new unfinished file. It goes away together with its piece of work. */
async function temp(work) {
  const name = String(++files);
  work.files.push(name);
  return (await store).getFileHandle(name, { create: true });
}
const drop = async (name) => (await store).removeEntry(name).catch(() => {});

// ---- network ----

const known = new Map(); // host -> {key, ready}
/** Fetch the way the page did: many servers want its address in the referer. */
async function get(url, src, init = {}) {
  const host = new URL(url).hostname, key = `${src.referer || ""} ${src.origin || ""}`;
  // shortcut: one referer per host at a time, enough unless two sites share a server and are downloaded together
  if (src.referer && known.get(host)?.key !== key) known.set(host, { key, ready: ask("pretend", { id: known.has(host) ? [...known.keys()].indexOf(host) + 1 : known.size + 1, host, referer: src.referer, origin: src.origin }).catch(() => {}) });
  await known.get(host)?.ready;
  const r = await fetch(url, { credentials: "include", ...init });
  if (!r.ok) throw new Error(`HTTP Error ${r.status}`);
  return r;
}
const refused = (e) => /HTTP Error 4(?!08|29)/.test(e.message);
const reader = (src, work) => (u, init) => get(String(u.url || u), src, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, work.signal]) : work.signal });
/** The same for a playlist, whose pieces are asked for one by one: fetches the next four while one is being read. */
function eager(src, work) {
  const plain = reader(src, work), follows = new Map(), early = new Map(); // address -> the next address, address -> its answer
  const whole = (init) => { const r = new Headers(init?.headers).get("range"); return !r || r === "bytes=0-"; };
  return async (u, init) => {
    const url = String(u.url || u);
    if (!follows.has(url) || !whole(init)) {
      const r = await plain(u, init);
      if (classify(url, r.headers.get("content-type") || "")?.kind !== "hls") return r;
      const text = await r.text();
      const list = text.includes("#EXTINF") && !text.includes("#EXT-X-BYTERANGE") ? text.split(/\r?\n/).filter((l) => l && !l.startsWith("#")).map((l) => new URL(l, url).href) : [];
      list.forEach((x, i) => follows.set(x, list[i + 1]));
      const headers = new Headers(r.headers);
      for (const h of ["content-length", "content-encoding", "content-range"]) headers.delete(h);
      return new Response(text, { headers });
    }
    const mine = early.get(url);
    early.delete(url);
    for (let next = follows.get(url), n = 0; next && n < 4; next = follows.get(next), n++) {
      if (early.has(next)) continue;
      const answer = get(next, src, { headers: init?.headers, signal: work.signal }).then(async (r) => [await r.arrayBuffer(), { status: r.status, headers: r.headers }]);
      answer.catch(() => {});
      early.set(next, answer);
    }
    const got = await mine?.catch(() => null); // failed early: ask once more in the usual way
    return got ? new Response(...got) : plain(u, init);
  };
}
/** What Mediabunny reads a remote file or playlist through. */
const remote = (src, work, fetchFn = reader(src, work)) => new mb.UrlSource(src.url, {
  parallelism: 4,
  fetchFn,
  getRetryDelay: (n, e) => (n > 4 || refused(e) || work.signal.aborted ? null : 2 ** n * 0.5),
  handleUnhandledError: () => {},
});

/** Copy one address into a file, going on from where a broken connection stopped. */
async function copy(url, src, work, onBytes) {
  const handle = await temp(work), out = await handle.createWritable();
  let done = 0, total = 0;
  for (let tries = 0; ;) {
    try {
      const r = await get(url, src, { signal: work.signal, headers: done ? { range: `bytes=${done}-` } : {} });
      if (done && r.status !== 206) { await out.truncate(0); await out.seek(0); done = 0; }
      total = r.headers.get("content-encoding") ? 0 : done + Number(r.headers.get("content-length"));
      const reader = r.body.getReader();
      for (let x; !(x = await reader.read()).done;) { await out.write(x.value); done += x.value.length; tries = 0; onBytes(done, total); }
      if (total > done) throw new Error("connection cut");
      await out.close();
      return handle;
    } catch (e) {
      if (work.signal.aborted || refused(e) || ++tries > 5) { await out.abort().catch(() => {}); throw e; }
      await sleep(1000 * tries);
    }
  }
}
/** Copy pieces into one file, four at a time and in order. */
const missing = (e) => /^HTTP Error (404|410)$/.test(e.message);
/** guessed: the number of pieces was worked out from the length, so the last ones may not exist. */
async function join(urls, src, work, onPiece, guessed) {
  const handle = await temp(work), out = await handle.createWritable();
  const piece = async (url) => {
    for (let tries = 0; ;) try { return await (await get(url, src, { signal: work.signal })).arrayBuffer(); } catch (e) {
      if (work.signal.aborted || refused(e) || ++tries > (missing(e) ? 1 : 5)) throw e;
      await sleep(1000 * tries);
    }
  };
  const ahead = [];
  let next = 0;
  const more = () => { while (ahead.length < 4 && next < urls.length) { const p = piece(urls[next++]); p.catch(() => {}); ahead.push(p); } };
  for (let got = 0; more(), ahead.length; got++) {
    let b;
    try { b = await ahead.shift(); } catch (e) {
      if (!guessed || got < 2 || !missing(e) || (await Promise.allSettled(ahead)).some((x) => x.status === "fulfilled" || !missing(x.reason))) throw e;
      handle.short = true; // the end, unless the length says otherwise later
      break;
    }
    await out.write(b);
    onPiece(b.byteLength);
  }
  await out.close();
  return handle;
}

// ---- what a source offers ----

/** The wanted version out of a list of {width, height, kbps}. want: a chosen row {height, kbps}, or {limit}. */
function choose(list, want = {}) {
  const side = (x) => Math.min(x.width || 1e5, x.height || 1e5) % 1e5;
  const off = (x) => [want.height ? Math.abs((x.height || 0) - want.height) : 0, Math.abs((x.kbps || 0) - want.kbps)];
  if (want.height || want.kbps) return [...list].sort((a, b) => off(a)[0] - off(b)[0] || off(a)[1] - off(b)[1])[0];
  const best = [...list].sort((a, b) => side(b) - side(a) || b.kbps - a.kbps);
  return best.find((x) => !want.limit || side(x) <= want.limit) || best.at(-1);
}

/** Open an address and say what is behind it: {kind, ext, size, text}. kind is empty for a web page. */
async function look(src, work) {
  const stop = new AbortController();
  const r = await get(src.url, src, { signal: AbortSignal.any([stop.signal, work.signal]) });
  const type = r.headers.get("content-type") || "", size = Number(r.headers.get("content-length")) || 0;
  const hit = classify(src.url, type, size) || {};
  if (hit.kind === "file") { stop.abort(); return { ...hit, size }; }
  return { ...hit, size, text: await r.text() };
}

async function describe(src, work) {
  const at = await look(src, work);
  const quick = { url: src.url, referer: src.referer, origin: src.origin, stream: true, auto: src.auto };
  if (at.kind === "hls" || at.kind === "dash") {
    const r = (at.kind === "hls" ? fromHls : fromDash)(at.text);
    if (!r) throw new Error("No video formats");
    if (at.kind === "hls" && !r.duration) r.duration = await length(src, work).catch(() => 0);
    return { ...r, autoSubs: [], quick, stream: src };
  }
  if (at.kind !== "file") return page(src, at.text || "", work);
  const input = new mb.Input({ formats: mb.ALL_FORMATS, source: remote(src, work) });
  try {
    const v = await input.getPrimaryVideoTrack(), a = await input.getPrimaryAudioTrack();
    if (!v && !a) throw new Error("No video formats");
    const duration = await (v || a).getDurationFromMetadata() || await (v || a).computeDuration(), tbr = at.size && duration ? (at.size * 8) / duration / 1000 : 0;
    return { duration, subs: [], autoSubs: [], quick, stream: src, formats: [{ format_id: "b/bv*+ba", filesize: at.size, tbr,
      vcodec: v ? await v.getCodecParameterString() || "" : "none", acodec: a ? await a.getCodecParameterString() || "" : "none", abr: a ? (await a.getAverageBitrate() || 0) / 1000 : 0,
      ...(v ? { width: await v.getDisplayWidth(), height: await v.getDisplayHeight() } : {}) }] };
  } finally { input.dispose(); }
}
/** The length of a playlist that only lists versions, read from its first version. */
async function length(src, work) {
  const text = (await look(src, work)).text, first = text.split(/\r?\n/).find((l, i, all) => l && !l.startsWith("#") && all[i - 1]?.startsWith("#EXT-X-STREAM-INF"));
  return first ? fromHls((await look({ ...src, url: new URL(first, src.url).href }, work)).text)?.duration : 0;
}

/** Look for a video in the text of a web page. */
async function page(src, text, work) {
  const doc = new DOMParser().parseFromString(text, "text/html");
  const plain = text.replace(/\\u002f/gi, "/").replace(/\\u0026/gi, "&").replace(/\\\//g, "/").replace(/&amp;/g, "&");
  const marked = [...doc.querySelectorAll('video[src], audio[src], source[src], meta[property^="og:video"][content]')].map((e) => e.getAttribute("src") || e.content);
  const urls = [...marked, ...plain.match(/https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mpd|mp4|webm|m4v|mp3|m4a)(?:\?[^\s"'<>\\]*)?(?=["'<>\s\\]|$)/g) || []];
  const list = streams([...new Set(urls)].filter((u) => URL.canParse(u, src.url)).map((u) => new URL(u, src.url).href).map((url) => ({ url, size: 0, ...classify(url) })).filter((x) => x.kind)).slice(0, 5);
  const read = (await Promise.all(list.map((x) => describe({ url: x.url, referer: src.url, origin: "", auto: true }, work).catch(() => null)))).filter((r) => r?.formats.some((f) => !f.has_drm));
  if (!read.length) throw new Error("Unsupported URL");
  const about = (n) => doc.querySelector(`meta[property="og:${n}"]`)?.content;
  return { ...read.reduce((a, b) => (beats(b, a) ? b : a)), title: about("title") || doc.title, thumbnail: about("image") || "" };
}

/** The addresses of all pieces of one version in a DASH manifest. */
export function dashPieces(rep, period, base, seconds) {
  const set = rep.parentElement, child = (e, n) => [...e.children].find((x) => x.localName === n);
  for (const e of [period.parentElement, period, set, rep]) { const b = child(e, "BaseURL")?.textContent.trim(); if (b) base = new URL(b, base).href; }
  const spec = (n) => [rep, set, period].map((e) => child(e, n)).filter(Boolean);
  const list = spec("SegmentList")[0], ways = spec("SegmentTemplate");
  const abs = (u) => new URL(u, base).href;
  if (list) return [child(list, "Initialization")?.getAttribute("sourceURL"), ...[...list.children].filter((x) => x.localName === "SegmentURL").map((x) => x.getAttribute("media"))].filter(Boolean).map(abs);
  if (!ways.length) return [base]; // one plain file
  const attr = (n) => ways.map((w) => w.getAttribute(n)).find((x) => x !== null);
  const fill = (t, more = {}) => abs(t.replace(/\$(\w*)(?:%0(\d+)d)?\$/g, (_, k, width) => (k ? String({ RepresentationID: rep.id, Bandwidth: rep.getAttribute("bandwidth"), ...more }[k]).padStart(width || 0, "0") : "$")));
  const scale = Number(attr("timescale") || 1), first = Number(attr("startNumber") ?? 1), media = attr("media"), init = attr("initialization");
  const line = ways.map((w) => child(w, "SegmentTimeline")).find(Boolean), times = [];
  if (line) {
    let t = 0;
    const all = [...line.children], n = (e, k) => (e?.hasAttribute(k) ? Number(e.getAttribute(k)) : null);
    for (const [i, s] of all.entries()) {
      t = n(s, "t") ?? t;
      const d = n(s, "d"), r = n(s, "r") ?? 0;
      const count = r < 0 ? Math.ceil(((n(all[i + 1], "t") ?? seconds * scale) - t) / d - 0.01) : r + 1; // negative: repeat until the next one
      for (let k = 0; k < count; k++, t += d) times.push(t);
    }
  } else for (let i = 0, d = Number(attr("duration")); i < Math.ceil((seconds * scale) / d - 0.01); i++) times.push(i * d);
  return [...(init ? [fill(init)] : []), ...times.map((t, i) => fill(media, { Number: first + i, Time: t }))];
}

// ---- making the file ----

const FORMAT = {
  mp4: () => new mb.Mp4OutputFormat({ fastStart: false }), mov: () => new mb.MovOutputFormat({ fastStart: false }), mkv: () => new mb.MkvOutputFormat(), webm: () => new mb.WebMOutputFormat(),
  m4a: () => new mb.Mp4OutputFormat({ fastStart: false }), mka: () => new mb.MkvOutputFormat(), opus: () => new mb.OggOutputFormat(), mp3: () => new mb.Mp3OutputFormat(), flac: () => new mb.FlacOutputFormat(), wav: () => new mb.WavOutputFormat(),
};
const ENCODE = { mp3: ["mp3", 320e3], m4a: ["aac", 256e3], opus: ["opus", 192e3], flac: ["flac"], wav: ["pcm-s16"] };
const ORIGINAL = { aac: "m4a", opus: "opus", mp3: "mp3", flac: "flac" }; // the usual file for each kind of sound

const ISO3 = { uz: "uzb", en: "eng", ru: "rus", tr: "tur", kk: "kaz", ky: "kir", tg: "tgk", tk: "tuk", az: "aze", fa: "fas", ar: "ara", hi: "hin", ur: "urd", zh: "zho", ja: "jpn", ko: "kor", de: "deu", fr: "fra", es: "spa", pt: "por", it: "ita", uk: "ukr", pl: "pol", nl: "nld", id: "ind", vi: "vie", th: "tha" };
const iso3 = (l) => { const c = String(l || "").toLowerCase().split(/[-_]/)[0]; return ISO3[c] || (/^[a-z]{3}$/.test(c) ? c : "und"); };

/** Join the tracks without touching their quality. Only a sound format the user asked for is encoded anew. */
async function make({ video, audio, total = 0, whole = 0 }, o, work) {
  if (o.audioOnly) video = null;
  if (!video && !audio) throw new Error("No video formats");
  const sound = audio && await audio.getCodec(), picture = video && await video.getCodec();
  if ((audio && !sound && !video) || (video && !picture)) throw new Error("Unknown codec");
  if (!sound) audio = null;
  let ext = o.container === "best" ? ORIGINAL[sound] || "mka" : o.container;
  const holds = (e) => (!video || FORMAT[e]().getSupportedVideoCodecs().includes(picture)) && (!audio || FORMAT[e]().getSupportedAudioCodecs().includes(sound));
  if (video && !(FORMAT[ext] && holds(ext))) ext = "mkv"; // holds every codec
  const encode = !video && ENCODE[ext] && ENCODE[ext][0] !== sound;
  const handle = await temp(work);
  const output = new mb.Output({ format: FORMAT[ext](), target: new mb.StreamTarget(await handle.createWritable(), { chunked: true, chunkSize: 4 * 2 ** 20 }) });
  const from = Number(o.from) || 0, to = Number(o.to) || Infinity, span = Math.max(0.1, Math.min(to, total || to) - from);
  const tags = await tagsOf(o);
  let bytes = 0, said = 0, end = 0;
  const step = (t) => { if (Date.now() - said < 400) return; said = Date.now(); work.tell({ done: bytes, total: 0, audio: !video, ...(Number.isFinite(span) ? { frag: Math.min(t, span) * 1000, frags: span * 1000 } : {}) }); };
  const stop = () => output.cancel().catch(() => {});
  work.signal.addEventListener("abort", stop);
  try {
    if (encode) {
      const [codec, bitrate] = ENCODE[ext];
      const job = await mb.Conversion.init({ input: audio.input, output, tracks: "all", showWarnings: false, tags, video: { discard: true }, audio: (t) => (t === audio ? { codec, bitrate } : { discard: true }), trim: { ...(from ? { start: from } : {}), ...(to < Infinity ? { end: to } : {}) } });
      if (!job.isValid) throw new Error(`This browser cannot make ${ext.toUpperCase()}: ${job.discardedTracks.map((d) => d.reason).join(", ")}`);
      job.onProgress = (p) => { step(p * span); };
      work.signal.addEventListener("abort", () => job.cancel().catch(() => {}));
      await job.execute();
      end = span;
    } else {
      if (tags) output.setMetadataTags(tags);
      const parts = [video, audio].filter(Boolean).map((track) => ({ track, sink: new mb.EncodedPacketSink(track) }));
      const zero = Math.min(...await Promise.all(parts.map((p) => p.track.getFirstTimestamp())));
      // A cut starts at the key frame before it: a video cannot start in between without encoding it anew.
      for (const p of parts) p.first = from ? await p.sink[p.track === video ? "getKeyPacket" : "getPacket"](zero + from) || undefined : undefined;
      const base = from && parts[0].first ? parts[0].first.timestamp : zero, until = to + zero - base;
      for (const p of parts) {
        p.source = p.track === video ? new mb.EncodedVideoPacketSource(picture) : new mb.EncodedAudioPacketSource(sound);
        if (p.track === video) output.addVideoTrack(p.source, { rotation: await video.getRotation() }); else output.addAudioTrack(p.source, { languageCode: iso3(await audio.getLanguageCode()) });
      }
      const texts = video ? (o.subsText || []).map((s) => { const source = new mb.TextSubtitleSource("webvtt"); output.addSubtitleTrack(source, { languageCode: iso3(s.lang), name: s.name }); return [source, s.vtt]; }) : [];
      await output.start();
      const flow = async ({ track, sink, first, source }, main) => {
        const meta = { decoderConfig: await track.getDecoderConfig() };
        let last = 0;
        for await (const p of sink.packets(first)) {
          work.signal.throwIfAborted();
          const t = p.timestamp - base;
          if (t >= until) break;
          if (t < 0) continue;
          if (whole && main && t - last > 3) throw new Error("INCOMPLETE"); // never hand over a file with a hole in it
          last = Math.max(last, t);
          await source.add(p.clone({ timestamp: t }), meta);
          bytes += p.byteLength;
          if (main) { end = Math.max(end, t + p.duration); step(t); }
        }
        source.close();
      };
      await Promise.all([...parts.map((p, i) => flow(p, i === 0)), ...texts.map(async ([source, vtt]) => { await source.add(vtt); source.close(); })]);
      if (whole && Math.abs(whole - end) > Math.max(2, whole * 0.01)) throw new Error("INCOMPLETE");
      work.post();
      await output.finalize();
    }
  } catch (e) { await stop(); throw e; } finally { work.signal.removeEventListener("abort", stop); }
  const side = video && Math.min(await video.getDisplayWidth(), await video.getDisplayHeight());
  return { handle, ext, tag: video ? `${side}p ${Math.round((bytes * 8) / Math.max(1, end) / 1000)}k` : o.tag };
}
async function tagsOf(o) {
  if (!o.metadata) return {};
  const cover = /^https?:/.test(o.cover) && await fetch(o.cover).then((r) => (r.ok ? r.blob() : null)).catch(() => null);
  return { title: o.title || undefined, artist: o.artist || undefined, ...(cover && /^image\/(jpeg|png|webp)$/.test(cover.type) ? { images: [{ data: new Uint8Array(await cover.arrayBuffer()), mimeType: cover.type, kind: "coverFront" }] } : {}) };
}

const MIME = { mp4: "video/mp4", mov: "video/quicktime", mkv: "video/x-matroska", webm: "video/webm", m4a: "audio/mp4", mka: "audio/x-matroska", opus: "audio/ogg", mp3: "audio/mpeg", flac: "audio/flac", wav: "audio/wav" };
/** Hand the finished file to the browser's downloads. */
async function deliver({ handle, ext, tag }, o, work) {
  const file = await handle.getFile();
  if (!file.size) throw new Error("No output file");
  const clean = (s, n) => String(s || "").replace(/[\\/:*?"<>|~\x00-\x1f]+/g, " ").replace(/\s+/g, " ").replace(/^[. ]+/, "").trim().slice(0, n);
  const name = `${clean(o.title, 120) || "Video"}${tag ? ` [${clean(tag, 40)}]` : ""}.${ext}`;
  const url = URL.createObjectURL(file.slice(0, file.size, MIME[ext] || "application/octet-stream"));
  const r = await ask("save", { url, name }).catch((e) => { if (/USER_CANCELED/.test(e.message)) throw new Error("CANCELLED"); return null; });
  if (!r) { // no downloads API here: a link does the same
    document.body.append(Object.assign(document.createElement("a"), { href: url, download: name }));
    document.body.lastElementChild.click();
    await sleep(Math.min(60000, 3000 + file.size / 1e4));
  }
  if (!r || r.unsure) work.files.splice(work.files.indexOf(handle.name), 1); // it may still be read, so it stays until the next start
  else URL.revokeObjectURL(url);
  return { file: name, files: 1, size: file.size, warning: "", download: r?.id };
}

// ---- downloads ----

async function fromPlaylist(src, o, work) {
  const text = (await look(src, work)).text, about = fromHls(text);
  if (!about) throw new Error("No video formats");
  if (about.formats.every((f) => f.has_drm)) throw new Error("DRM");
  const input = new mb.Input({ formats: mb.HLS_FORMATS, source: remote(src, work, eager(src, work)) });
  work.end.push(() => input.dispose());
  const videos = await input.getVideoTracks();
  const list = await Promise.all(videos.map(async (track) => ({ track, kbps: (await track.getAverageBitrate() || await track.getBitrate() || 0) / 1000, ...(videos.length > 1 ? { width: await track.getDisplayWidth(), height: await track.getDisplayHeight() } : {}) })));
  const video = list.length ? choose(list, o.want).track : null;
  const sounds = video ? await video.getPairableAudioTracks() : await input.getAudioTracks();
  const lang = o.want?.lang, main = video ? await video.getPrimaryPairableAudioTrack() : await input.getPrimaryAudioTrack();
  let audio = main;
  if (lang) for (const s of sounds) if ((await s.getLanguageCode()).slice(0, 2) === lang.slice(0, 2)) { audio = s; break; }
  const any = video || audio;
  if (!any) throw new Error("No video formats");
  if (await any.isLive()) throw new Error("LIVE");
  return make({ video, audio, total: about.duration || await length(src, work) }, o, work);
}

async function fromManifest(src, o, work) {
  const doc = new DOMParser().parseFromString((await look(src, work)).text, "text/xml"), mpd = doc.documentElement;
  if (mpd.getAttribute("type") === "dynamic") throw new Error("LIVE");
  const all = (e, n) => [...e.getElementsByTagNameNS("*", n)], periods = all(doc, "Period");
  if (periods.length !== 1) throw new Error("No video formats: several periods"); // the page's player knows how to join them
  const seconds = fromDash(new XMLSerializer().serializeToString(doc))?.duration || 0;
  const reps = all(doc, "Representation").map((rep) => {
    const get = (n) => rep.getAttribute(n) || rep.parentElement.getAttribute(n) || "";
    return { rep, type: get("mimeType") || get("contentType"), lang: get("lang"), width: Number(get("width")), height: Number(get("height")), kbps: Number(get("bandwidth")) / 1000, drm: all(rep.parentElement, "ContentProtection").length > 0 };
  });
  const videos = reps.filter((r) => r.type.startsWith("video")), sounds = reps.filter((r) => r.type.startsWith("audio")), lang = o.want?.lang || sounds[0]?.lang;
  const video = !o.audioOnly && videos.length ? choose(videos, o.want) : null, mine = sounds.filter((s) => s.lang === lang);
  const audio = choose(mine.length ? mine : sounds, o.audioOnly && o.want?.kbps ? { kbps: o.want.kbps } : {}) || (o.audioOnly ? choose(videos) : null);
  const chosen = [video, audio].filter(Boolean);
  if (!chosen.length) throw new Error("No video formats");
  if (chosen.some((c) => c.drm)) throw new Error("DRM");
  const pieces = chosen.map((c) => dashPieces(c.rep, periods[0], src.url, seconds)), count = pieces.flat().length;
  let done = 0, n = 0;
  const got = [];
  for (const [i, urls] of pieces.entries()) {
    const about = { audio: chosen[i] === audio };
    got.push(urls.length === 1 ? await copy(urls[0], src, work, (d, total) => work.tell({ done: d, total, ...about })) : await join(urls, src, work, (b) => { done += b; work.tell({ done, total: 0, frag: ++n, frags: count, ...about }); }, !all(doc, "SegmentTimeline").length && !all(doc, "SegmentURL").length));
  }
  return fromFiles(video && got[0], audio && got.at(-1), { total: seconds, whole: got.some((h) => h.short) ? seconds : 0 }, o, work);
}
/** Tracks that were collected into separate files. */
async function fromFiles(videoFile, audioFile, about, o, work) {
  const open = async (h) => { const input = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(await h.getFile()) }); work.end.push(() => input.dispose()); return input; };
  const v = videoFile && await open(videoFile), a = audioFile ? await open(audioFile) : v;
  return make({ video: v && await v.getPrimaryVideoTrack(), audio: await a.getPrimaryAudioTrack(), ...about }, o, work);
}

async function fromFile(src, at, o, work) {
  const same = { m4v: "mp4" }[at.ext] || at.ext;
  if (!o.audioOnly && same === o.container && !o.from && !o.to && !o.subsText?.length) { // exactly as the site has it
    const handle = await copy(src.url, src, work, (done, total) => work.tell({ done, total }));
    return { handle, ext: same, tag: o.tag };
  }
  const input = new mb.Input({ formats: mb.ALL_FORMATS, source: remote(src, work) });
  work.end.push(() => input.dispose());
  const video = await input.getPrimaryVideoTrack(), audio = await input.getPrimaryAudioTrack(), any = video || audio;
  if (!any) throw new Error("No video formats");
  if (!video) o = { ...o, audioOnly: true, container: ENCODE[o.container] ? o.container : "best" };
  return make({ video, audio, total: await any.getDurationFromMetadata() || await any.computeDuration() }, o, work);
}

async function download(m, work) {
  let src = { url: m.url, referer: m.referer, origin: m.origin }, at = await look(src, work);
  if (!at.kind) {
    const found = await page(src, at.text || "", work);
    if (!m.title) { m.title = found.title; work.send({ event: "title", title: found.title }); }
    m.cover ||= found.thumbnail;
    at = await look(src = found.stream, work);
  }
  const made = await (at.kind === "hls" ? fromPlaylist(src, m, work) : at.kind === "dash" ? fromManifest(src, m, work) : fromFile(src, at, m, work));
  return deliver(made, m, work);
}

/** A subtitle track of an HLS playlist, its pieces put together. */
async function subs(m, work) {
  const src = { url: m.url, referer: m.referer, origin: m.origin }, text = (await look(src, work)).text || "";
  for (const line of text.split(/\r?\n/)) {
    const a = (n) => new RegExp(`[:,]${n}="([^"]*)"`).exec(line)?.[1];
    if (!line.startsWith("#EXT-X-MEDIA:TYPE=SUBTITLES") || (a("LANGUAGE") || a("NAME")) !== m.lang) continue;
    const url = new URL(a("URI"), src.url).href, list = (await look({ ...src, url }, work)).text;
    if (!list.startsWith("#EXTM3U")) return { text: list };
    const pieces = [...new Set(list.split(/\r?\n/).filter((l) => l && !l.startsWith("#")))].map((l) => new URL(l, url).href);
    const read = [];
    for (let i = 0; i < pieces.length; i += 6) read.push(...await Promise.all(pieces.slice(i, i + 6).map(async (u) => (await get(u, src, { signal: work.signal })).text())));
    const seen = new Set(); // a line that runs over two pieces stands in both
    return { text: `WEBVTT\n\n${read.flatMap((t) => t.replace(/\r/g, "").split(/\n\n+/)).filter((b) => b.includes("-->") && !seen.has(b.trim()) && seen.add(b.trim())).join("\n\n")}\n` };
  }
  throw new Error("No subtitles");
}

// ---- media copied from the page's player ----

const bytesOf = (s) => (Uint8Array.fromBase64 ? Uint8Array.fromBase64(s) : Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
const recs = new Map(); // id -> {tracks: track -> {handle, out}, queue, error, finish}
function record(m, work) {
  return new Promise((ok, no) => {
    const rec = { tracks: new Map(), queue: Promise.resolve(), error: null };
    recs.set(m.id, rec);
    work.end.push(() => recs.delete(m.id));
    work.signal.addEventListener("abort", () => no(new Error("CANCELLED")));
    rec.finish = async (e) => {
      try {
        await rec.queue;
        if (rec.error) throw rec.error;
        for (const t of rec.tracks.values()) await t.out.close();
        const file = (n) => rec.tracks.get(n)?.handle, v = file(e.video), a = file(e.audio);
        if (!v && !a) throw new Error("NOPLAYER");
        ok(await deliver(await fromFiles(v, a, { total: e.duration, whole: m.from || m.to ? 0 : e.duration }, m, work), m, work));
      } catch (x) { no(x); }
    };
    rec.put = (d) => { rec.queue = rec.queue.then(async () => {
      if (rec.error || work.signal.aborted) return;
      let t = rec.tracks.get(d.track);
      if (!t) { const handle = await temp(work); rec.tracks.set(d.track, t = { handle, out: await handle.createWritable() }); }
      await t.out.write(bytesOf(d.data));
    }).catch((x) => { rec.error ||= x; }); };
  });
}

// ---- commands ----

const commands = {
  hello: () => ({ ytdlp: "" }),
  probe: async (m, work) => { const { stream, ...r } = await describe({ url: m.url, referer: m.referer, origin: m.origin, auto: true }, work); return { info: r }; },
  subs, download, record,
  recEnd: (m) => { recs.get(m.target)?.finish(m); return {}; },
  cancel: (m) => { const w = works.get(m.target); if (w) { w.reason = m.reason || "CANCELLED"; w.stop.abort(); } return {}; },
};
const works = new Map(); // id -> work
const port = chrome.runtime.connect({ name: "engine" });
port.onMessage.addListener(async (m) => {
  if (m.cmd === "recData") return recs.get(m.target)?.put(m);
  const stop = new AbortController(), send = (x) => port.postMessage({ id: m.id, ...x });
  const work = { stop, signal: stop.signal, files: [], end: [], send, tell: (x) => { if (Date.now() - (work.said || 0) > 300) { work.said = Date.now(); send({ event: "progress", ...x }); } }, post: () => send({ event: "post" }) };
  works.set(m.id, work);
  try {
    if (!commands[m.cmd]) throw new Error(`Unknown command ${m.cmd}`);
    const r = await commands[m.cmd](m, work);
    send({ ok: true, ...(r.info || r) });
  } catch (e) {
    console.warn(m.cmd, e);
    send({ ok: false, error: work.reason || (e.name === "QuotaExceededError" ? "No space left" : e.message) });
  }
  works.delete(m.id);
  for (const f of work.end) f();
  work.files.forEach(drop);
});
// The worker sleeps after 30 quiet seconds, and with it the download.
setInterval(() => works.size && port.postMessage({ id: "", event: "awake" }), 20000);
port.onDisconnect.addListener(async () => {
  const tab = await chrome.tabs?.getCurrent?.().catch(() => null);
  if (tab) chrome.tabs.remove(tab.id); else close();
});
readSettings().then(() => { document.getElementById("note").textContent = T`Yukla shu yerda ishlayapti. Yuklash tugaguncha bu sahifani yopmang.`; });
