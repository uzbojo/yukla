import { T, tr, setLang, uiLang } from "./i18n.js";
import * as m from "./media.js";
import { BUILD, MOBILE, readSettings } from "./settings.js";
import { FORMATS, parse, convert, merge } from "./subs.js";
import { PRESETS, FONTS, look, veilFor } from "./themes.js";
import { glass, reshape } from "./glass.js";
import { tabbar } from "./lens.js";
import { place, readHad } from "./had.js";
import { clipsButton, clipsOpen, clipsView, findClips } from "./clips.js"; // like shelf.js below
import { BOOKS, bookLine, explainBook, look as lookAt, mangaView, picsView } from "./shelf.js"; // it uses this file too: only when called, never while loading

const $ = (id) => document.getElementById(id);
/** Build an element. Text always goes in as text, never as HTML. */
export function h(tag, props = {}, ...kids) {
  const [name, ...cls] = tag.split(".");
  const el = Object.assign(document.createElement(name), props);
  if (cls.length) el.className = cls.join(" ");
  el.append(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));
  return el;
}
export async function ask(t, data = {}) {
  const r = await chrome.runtime.sendMessage({ t, ...data });
  if (!r) throw new Error("Native host has exited.");
  if (r.error) throw new Error(r.error);
  return r.data;
}

const panel = location.search === "?panel";
document.body.classList.toggle("panel", panel);
document.body.classList.toggle("mobile", MOBILE);
const BARS = { "H.264": "--h264", VP9: "--vp9", VP8: "--vp9", AV1: "--av1", "H.265": "--h265", OPUS: "--vp9", AAC: "--h264" };

export let tab, settings, view = "video", had = new Set(); // had: what was downloaded before, see had.js
let found = [], jobs = [];
let settleTabs, settleSettings;
let src = null, info = null, failure = null, loading = false, asking = false, run = 0; // asking: the downloader is still at it, though something may be shown already
let pick = {}; // chosen rows: {video, audio}, byHand once the user chose the video; ticks in the subtitle list: {subs: Map key -> language, formats}
let extra = { lang: "", subs: undefined, from: "", to: "", playlist: false, parts: false, open: false };
let allLangs = false; // short list first
let subQuery = "", preview = null, lineQuery = "", busy = ""; // preview: the lines of the track being read
let live = []; // subtitles read from the player's own text tracks: {key, name, lang, cues, upTo}
const peeked = new Map(); // subtitle key -> first words, or false when it is not a subtitle
const cueCache = new Map();

// ---- loading a source ----

const streams = () => m.streams(found);
const asSource = (f, auto) => ({ url: f.url, referer: f.referer || tab.url, origin: f.origin, stream: true, auto });

let settled; // the promise of the latest load
const load = (...args) => (settled = loadFrom(...args));
async function loadFrom(next, { fresh = false, auto = false } = {}) {
  const mine = ++run;
  // Going on with the stream that is already shown keeps the list and the choices.
  const shown = info?.quick && next.url === info.quick.url && info;
  src = next; info = shown || null; failure = null; loading = !shown; asking = false; preview = null;
  if (!shown) {
    pick = {}; allLangs = false;
    Object.assign(extra, { lang: "", subs: undefined, from: "", to: "", playlist: false, parts: false });
  }
  $("url").value = src.url;
  render();
  // A YouTube page already holds every format with its bitrate. Asking YouTube again takes seconds and gets the user rate limited.
  const page = !src.stream && !src.cookies && src.url === tab?.url && await readPage();
  if (mine !== run) return;
  if (page) {
    info = page; loading = false; render();
    return ask("hello").catch((e) => { if (mine === run && m.explain(e.message).fix === "install") { info = null; failure = { raw: e.message, ...m.explain(e.message) }; render(); } });
  }
  const first = glance();
  if (MOBILE) await first; // the engine reads the stream itself: it cannot work out pages the way yt-dlp does
  if (mine !== run) return;
  asking = true;
  try {
    const r = await ask("probe", { src: (MOBILE && info?.quick) || src, fresh });
    if (mine !== run) return;
    if (!info?.quick || !m.beats(info, r)) {
      const chosen = pick.byHand && m.quality(pick.video);
      info = r;
      pick = { subs: pick.subs, formats: pick.formats }; // ticks made meanwhile stay
      if (chosen && (pick.video = m.sortVideo(r.formats, "quality").find((f) => m.quality(f) === chosen))) pick.byHand = true;
    }
  } catch (e) {
    if (mine !== run) return;
    const why = m.explain(e.message);
    if (!info || why.fix === "install") { info = null; failure = { raw: e.message, ...why }; }
    // The page itself gave nothing: go on with what the player actually requested.
    if (auto && why.fix !== "install" && streams().length) return load(info?.quick || asSource(streams()[0], true));
  }
  loading = asking = false;
  render();
}
/** While the downloader works out the page, show what the player's own playlists and files already say. */
let glancing = 0;
async function glance() {
  const mine = run, turn = ++glancing;
  if (!(loading || info?.quick) || src?.item > 1 || (!src?.stream && src?.url !== tab?.url)) return;
  const list = (src.stream ? [found.find((f) => f.url === src.url) || { ...src, ...m.classify(src.url) }] : streams().filter((f) => !f.stale)).slice(0, 6);
  if (!list.length) return;
  const [playing] = (await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: sample, args: [MOBILE] }).catch(() => [])).map((x) => x.result).filter(Boolean).sort((a, b) => b.w - a.w);
  const read = await Promise.all(list.map((f) => about(f, playing, list.length === 1).then((r) => r && { ...r, quick: asSource(f, true) }, () => null)));
  const best = read.filter((r) => r?.formats.some((f) => !f.has_drm)).reduce((a, b) => (a && !m.beats(b, a) ? a : b), null);
  if (mine !== run || turn !== glancing || !best || !(loading || info?.quick)) return;
  if (info && !m.beats(best, info)) return;
  info = { title: tab.title, uploader: "", thumbnail: "", subs: [], autoSubs: [], ...best, duration: best.duration || playing?.d || 0 };
  loading = false;
  if (!pick.byHand) delete pick.video;
  delete pick.audio;
  render();
}
const manifests = new Map(); // address -> text
async function about(f, playing, only) {
  if (f.kind === "file") {
    const mine = playing && (only || playing.src === f.url), audio = /^(mp3|m4a|ogg|opus|flac|wav|aac)$/.test(f.ext), d = mine ? playing.d : 0;
    return { duration: d, formats: [{ format_id: "b/bv*+ba", filesize: f.size, tbr: f.size && d ? (f.size * 8) / d / 1000 : 0, vcodec: audio ? "none" : f.ext === "webm" ? "vp8" : "", acodec: audio ? f.ext : "", ...(mine && !audio ? { width: playing.w, height: playing.h } : {}) }] };
  }
  if (!manifests.has(f.url)) manifests.set(f.url, await fetchText(f.url));
  const r = (f.kind === "hls" ? m.fromHls : m.fromDash)(manifests.get(f.url));
  if (r?.formats.length === 1 && !r.formats[0].height && playing && only) Object.assign(r.formats[0], { width: playing.w, height: playing.h });
  return r;
}

const YT = /^https:\/\/(www|m)\.youtube\.com\/(watch|shorts\/)/;
async function readPage() {
  if (!YT.test(tab.url)) return null;
  const id = new URL(tab.url).searchParams.get("v") || tab.url.split("/shorts/")[1]?.split(/[?/]/)[0];
  const [x] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: "MAIN", args: [id], func: (want) => {
    const list = [...document.querySelectorAll("#movie_player, #shorts-player")].map((p) => p.getPlayerResponse?.());
    const r = [...list, window.ytInitialPlayerResponse].find((p) => p?.videoDetails?.videoId === want);
    return r && JSON.parse(JSON.stringify({ videoDetails: r.videoDetails, streamingData: r.streamingData, captions: r.captions }));
  } }).catch(() => []);
  const r = x?.result && m.fromYouTube(x.result);
  return r?.formats.length ? r : null;
}
/** Collect the video from the page's player. row is null when the site is unknown. */
function record(row, opts, label) {
  return ask("download", { req: { src: { url: tab.url }, capture: true, tabId: tab.id, height: row?.level || 0, label, title: title(), thumbnail: "", opts: { ...opts, title: named() } } }).then(() => { view = "jobs"; render(); });
}

function title() {
  const page = src?.stream || src?.url === tab?.url ? tab?.title : "";
  // yt-dlp numbers the videos of a plain page: "Name (1)".
  if (src?.stream || !info?.title || info.title.replace(/ \(\d+\)$/, "") === page) return page || info?.title || "Video";
  return info.title;
}
/** The name for the files, with the author when the user wants that. */
const named = () => (settings.author && info?.uploader && !title().includes(info.uploader) ? `${info.uploader} - ${title()}` : title());
const hasPlaylist = () => /[?&]list=/.test(src?.url || "") || info?.count > 1;

// ---- rendering ----

export const show = (v) => { view = v; render(); };
export function render() {
  document.body.dataset.view = view;
  $("info").hidden = !info;
  if (info) {
    $("title").textContent = title();
    $("meta").textContent = [info.uploader, info.live ? T`jonli efir` : info.duration && m.fmtTime(info.duration), src && had.has(place((src.auto && tab?.url) || src.url)) && T`avval yuklangan`].filter(Boolean).join(", ");
    const ok = /^https?:/.test(info.thumbnail);
    $("thumb").hidden = !ok;
    if (ok) $("thumb").firstElementChild.src = info.thumbnail;
    document.body.style.setProperty("--cover", ok ? `url(${JSON.stringify(info.thumbnail)})` : "none");
    $("itemBox").hidden = !(info.count > 1);
    $("item").value = src.item || 1;
    $("item").max = info.count || 1;
    $("itemCount").textContent = `/ ${info.count}`;
  }
  renderSources();
  for (const b of document.querySelectorAll("#tabs button")) {
    b.setAttribute("aria-selected", b.dataset.tab === view);
    b.tabIndex = b.dataset.tab === view ? 0 : -1;
  }
  count();
  const scroll = $("view").scrollTop, focused = document.activeElement?.id;
  settleTabs?.();
  const [body, foot] = { video: videoView, audio: audioView, subs: subsView, manga: mangaView, pics: picsView, jobs: jobsView }[view]();
  $("view").replaceChildren(...[body].flat(3).filter(Boolean));
  $("foot").replaceChildren(...[foot || []].flat().filter(Boolean));
  $("view").scrollTop = scroll;
  if (focused && document.activeElement?.id !== focused) $(focused)?.focus({ preventScroll: true });
}

const count = () => { $("active").textContent = jobs.filter((j) => ["running", "post", "queued"].includes(j.state)).length || ""; };

function renderSources() {
  const list = streams();
  $("sourceBox").hidden = !list.length || !["video", "audio"].includes(view);
  const page = /^https?:/.test(tab?.url) ? [h("option", { value: "", textContent: T`Sahifaning o'zi`, selected: !src?.stream })] : [];
  $("source").replaceChildren(...page, ...list.map((f) => h("option", {
    value: f.url, selected: src?.url === f.url,
    textContent: `${{ hls: T`HLS oqim`, dash: T`DASH oqim`, file: T`${f.ext.toUpperCase()} fayl` }[f.kind]}${f.size && f.kind === "file" ? `, ${m.fmtSize(f.size)}` : ""}: ${new URL(f.url).pathname.split("/").pop() || new URL(f.url).hostname}`,
  })));
}

/** What to show when there are no formats yet. */
function status() {
  if (loading || asking) return h("div.empty", {}, h("strong", { textContent: T`Formatlar o'qilmoqda` }), h("div.wait"), h("p.muted", { textContent: T`Odatda 5-15 soniya.` }));
  if (!failure) return h("div.empty", {}, h("strong", { textContent: T`Video sahifasini oching` }), h("p.muted", { textContent: T`Yoki yuqoridagi maydonga video havolasini qo'yib, Enter bosing.` }));
  if (failure.fix === "install") return h("div.empty", {},
    h("strong", { textContent: failure.text }),
    h("p", { textContent: T`Extension papkasidagi INSTALL.bat faylini bir marta ishga tushiring, keyin shu oynani qayta oching.` }),
    h("button.plain", { textContent: T`Qayta tekshirish`, onclick: () => load(src, { fresh: true, auto: true }) }),
    directFiles());
  return h("div.empty", {},
    h("strong", { textContent: failure.text }),
    (last || playable()) && h("button.go", { textContent: T`Ijrodagi videoni yuklab olish`, onclick: () => record(null, { container: settings.favVideo[0] }, T`Pleyerdan`) }),
    (last || playable()) && h("p.muted", { textContent: T`Sahifa qayta ochiladi va video tez o'tkaziladi. Tugaguncha uni yopmang.` }),
    h("div.row", {}, fixButtons(failure.fix, () => load({ ...src, cookies: true }, { fresh: true })),
      h("button.plain", { textContent: T`Qayta urinish`, onclick: () => load(src, { fresh: true, auto: true }) })),
    failure.fix === "cookies" && !MOBILE && h("p.muted", { textContent: T`Brauzer sessiyasi: shu saytning cookie'lari faqat kompyuteringizdagi yordamchiga beriladi va ish tugagach o'chiriladi. Parol so'ralmaydi.` }),
    h("p.muted.raw", { textContent: failure.raw }));
}
const playable = () => MOBILE && /^https?:/.test(tab?.url);
function fixButtons(fix, withCookies) {
  if (MOBILE) return [];
  if (fix === "cookies") return [h("button.plain", { textContent: T`Brauzer sessiyasi bilan`, onclick: withCookies })];
  if (fix === "update") return [h("button.plain", { textContent: T`Yuklagichni yangilash`, onclick: update })];
  return [];
}
// Without the helper Chrome can still save plain files.
function directFiles() {
  const files = streams().filter((f) => f.kind === "file");
  return files.length ? h("div", {}, h("p", { textContent: T`Hozircha oddiy fayllarni yuklab olish mumkin:` }), files.map((f) =>
    h("button.plain", { textContent: `${f.ext.toUpperCase()}, ${m.fmtSize(f.size) || T`hajmi noma'lum`}`, onclick: () => save(f.url, `${title()}.${f.ext}`) }))) : null;
}

function rung(name, checked, onPick, left, color, share, under, right, below) {
  return h("label.rung", {}, h("input", { type: "radio", name, checked, onchange: onPick }),
    h("span.quality", { textContent: left, title: left }),
    h("span", {}, h("span.track", {}, h("i", { style: `width:${Math.round(share * 100)}%;--c:var(${color || "--other"})` })), h("span.muted", { textContent: under })),
    h("span.right", {}, h("div.rate", { textContent: right }), h("div.muted", { textContent: below })));
}
function chips(name, options, value, onPick) {
  return h("div.chips", { role: "radiogroup", ariaLabel: T`Format` }, options.map(([v, label, off, why]) =>
    h("label", { title: off ? why : "" }, h("input", { type: "radio", name, value: v, checked: v === value, disabled: !!off, onchange: () => onPick(v) }), h("span", { textContent: label }))));
}
export function icon(d) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"), path = document.createElementNS(svg.namespaceURI, "path");
  svg.setAttribute("viewBox", "0 0 24 24"); path.setAttribute("d", d); svg.append(path);
  return svg;
}
export const option = (value, textContent, current) => h("option", { value, textContent, selected: value === current });

/** One download button per favourite format: the first is the main one. */
export const goButtons = (list) => h("div.row", {}, list.map(([label, small, onclick, off], i) => h(i ? "button.go.second" : "button.go", { onclick, disabled: !!off }, label, small && h("small", { textContent: small }))));

function videoView() {
  if (clipsOpen()) return clipsView();
  const [body, foot] = videoList(), more = clipsButton();
  return [info && !(info.count > 1) ? [body, more] : [more, body], foot]; // on the page of a playlist its list comes first
}
function videoList() {
  const sorted = info && m.sortVideo(info.formats, "quality");
  if (!sorted) return [status()];
  if (!sorted.length) return [h("div.empty", {}, h("strong", { textContent: info.formats.some((f) => f.has_drm) ? T`Bu video DRM bilan himoyalangan. Uni yuklab bo'lmaydi.` : T`Bu yerda faqat audio bor. Audio bo'limiga o'ting.` }))];
  const short = m.compact(sorted, settings.favVideo[0]);
  pick.video ||= m.preferred(short, Number(settings.limit));
  const f = pick.video;
  const chapters = info.chapters || [];
  const full = settings.allRows || !short.includes(f);
  const list = full ? m.sortVideo(info.formats, settings.sort, info.duration) : short;
  const top = Math.max(...list.map(m.kbps), 1);
  const sort = h("label", { textContent: T`Tartib: ` }, h("select", { onchange: (e) => setting("sort", e.target.value) },
    [["quality", T`sifat`], ["bitrate", T`bitreyt`], ["size", T`hajm`]].map(([v, t]) => option(v, t, settings.sort))));
  const body = [full && h("div.bar-top", {}, h("span", { textContent: T`${list.length} ta variant` }), sort), ...list.map((x) => {
    const c = m.codec(x.vcodec);
    // Square root keeps low bitrates visible next to 4K ones.
    return rung("v", x === f, () => { pick.video = x; pick.byHand = true; render(); }, tr(m.quality(x)), BARS[c], Math.sqrt(m.kbps(x) / top),
      [c, x.dynamic_range && x.dynamic_range !== "SDR" && x.dynamic_range, x.acodec === "none" ? "" : T`ovozi bilan`].filter(Boolean).join(", "),
      m.fmtRate(m.kbps(x)), m.fmtSize(m.bytes(x, info.duration)));
  }), sorted.length > short.length && h("button.more", { textContent: full ? T`Faqat eng yaxshilarini ko'rsatish` : T`Barcha ${sorted.length} ta variant`, onclick: () => { if (full) pick.video = short.find((x) => m.quality(x) === m.quality(f)); setting("allRows", !full); } })];

  const can = m.containers(f);
  const favs = settings.favVideo.filter((c) => can.includes(c));
  if (!favs.length) favs.push(can.includes("mp4") ? "mp4" : "mkv");
  const get = async (c) => {
    if (asking && settings.withSubs) { toast(T`Subtitrlar izlanmoqda`, 20000); await settled; toast(T`Yuklash boshlandi`); } // the quick list may not know them yet
    if (settings.sponsor && onYouTube() || extra.parts) if (!await upToDate()) return null;
    const f = pick.video;
    const side = Math.min(f.width || 1e5, f.height || 1e5);
    return start({ format: extra.playlist ? m.bestSpec(side < 1e5 ? side : 0, c) : m.videoSpec(f, c, extra.lang), container: c, playlist: extra.playlist, parts: extra.parts && !MOBILE, tag: info.page ? "auto" : tagOf(f), want: { height: f.height, kbps: m.kbps(f), lang: extra.lang }, ...await subOpts() }, `${m.quality(f)} ${c.toUpperCase()}`);
  };
  const others = ["mp4", "mkv", "webm", "mov"].filter((c) => can.includes(c) && !favs.includes(c));
  const langs = [...new Set(info.formats.filter(m.isAudio).map((a) => a.language).filter(Boolean))];
  const subs = embeddable();
  const time = (key, label) => h("input.field", { value: extra[key], placeholder: label, ariaLabel: label, oninput: (e) => { extra[key] = e.target.value; } });
  const more = h("details", { open: extra.open, ontoggle: (e) => { extra.open = e.target.open; } }, h("summary", { textContent: T`Boshqa format, kesish, subtitr` }),
    h("div.extra", {},
      others.length > 0 && [h("span", { textContent: T`Format` }), h("div.row", {}, others.map((c) => h("button.plain", { textContent: c.toUpperCase(), onclick: () => get(c) })))],
      [h("span", { textContent: T`Kesib olish` }), h("div.pair", {}, time("from", T`boshi, 0:30`), here("from", T`Boshi: videoning hozirgi joyi`), time("to", T`oxiri, 1:45`), here("to", T`Oxiri: videoning hozirgi joyi`))],
      chapters.length > 1 && [h("span", { textContent: T`Bob` }), h("select", { ariaLabel: T`Bob`, onchange: (e) => {
        const i = e.target.value === "" ? -1 : Number(e.target.value), end = chapters[i + 1]?.start_time;
        Object.assign(extra, { from: i < 0 ? "" : clock(chapters[i].start_time), to: i < 0 || end === undefined ? "" : clock(end) });
        render();
      } }, option("", T`Butun video`, null), chapters.map((c, i) => h("option", { value: i, textContent: `${m.fmtTime(c.start_time)} ${c.title}`, selected: extra.from === clock(c.start_time) && extra.to === (chapters[i + 1] ? clock(chapters[i + 1].start_time) : "") })))],
      chapters.length > 1 && !MOBILE && [h("span", { textContent: T`Boblarga bo'lish` }), h("label", { title: T`To'liq video ham, papkada har bir bob ham alohida fayl bo'ladi` }, h("input", { type: "checkbox", checked: extra.parts, onchange: (e) => { extra.parts = e.target.checked; } }), ` ${T`har bir bob alohida faylga`}`)],
      onYouTube() && !MOBILE && [h("span", { textContent: T`Homiy reklamasi` }), h("label", { title: T`Video ichidagi homiylik va obuna chaqiriqlari kesib tashlanadi. Joylari SponsorBlock bazasidan olinadi.` }, h("input", { type: "checkbox", checked: settings.sponsor, onchange: (e) => setting("sponsor", e.target.checked) }), ` ${T`kesib tashlansin`}`)],
      langs.length > 1 && [h("span", { textContent: T`Audio tili` }), h("select", { ariaLabel: T`Audio tili`, onchange: (e) => { extra.lang = e.target.value; } }, option("", T`Asl til`, extra.lang), langs.map((l) => option(l, langName(l), extra.lang)))],
      subs.length > 0 && [h("span", { textContent: T`Ichiga subtitr` }), ticks(T`Video ichiga subtitr`, [...new Set([...favSubs(subs), ...embedded(subs)])].map((s) => [s, s.name]), embedded(subs), (list) => { extra.subs = marks(list); render(); }, [T`Boshqa til`, subs.map((s) => [s, s.name])])],
      hasPlaylist() && !MOBILE && [h("span", { textContent: T`Pleylist` }), h("label", {}, h("input", { type: "checkbox", checked: extra.playlist, onchange: (e) => { extra.playlist = e.target.checked; render(); } }), ` ${T`hammasini yuklash`}`)]));
  const size = m.fmtSize(m.bytes(f, info.duration));
  return [body, [
    goButtons(favs.map((c, i) => [i ? c.toUpperCase() : extra.playlist ? T`Pleylist, ${m.quality(f)} gacha, ${c.toUpperCase()}` : T`${`${tr(m.quality(f))} ${c.toUpperCase()}`} yuklash`, !i && !extra.playlist && size, () => get(c)])),
    more]];
}
const clock = (s) => (Number.isInteger(s) ? m.fmtTime(s) : String(Math.round(s * 10) / 10));
const onYouTube = () => /^https:\/\/([\w-]+\.)?(youtube\.com|youtu\.be)\//.test(src?.url || "");
/** Helpers built before 1.7 leave out silently what they do not know, so ask first. */
let helperAge;
async function upToDate() {
  if (MOBILE) return true;
  const r = await (helperAge ||= ask("hello")).catch(() => { helperAge = null; });
  if (!r || r.version >= 2) return true; // without any helper the download itself says so
  helperAge = null;
  toast(T`Bu imkoniyat uchun INSTALL.bat faylini yana bir marta ishga tushiring.`, 8000);
  return false;
}
/** Read from the page's largest video, paused or not. */
const watched = async () => (await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: sample, args: [true] }).catch(() => [])).map((x) => x.result).filter(Boolean).sort((a, b) => b.w - a.w)[0];
const here = (key, label) => h("button.icon", { title: label, ariaLabel: label, onclick: async () => {
  const v = await watched();
  if (!v) return toast(T`Sahifada video topilmadi`);
  extra[key] = clock(Math.round(v.t * 10) / 10);
  render();
} }, icon("M12 21c4-4 6.500-7 6.500-10.500a6.500 6.500 0 1 0-13 0C5.500 14 8 17 12 21zM12 10.500h.01"));
/** Runs inside the page. */
function jump(t) {
  const v = [...document.querySelectorAll("video")].filter((x) => x.videoWidth).sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  if (v) v.currentTime = t;
  return !!v;
}
async function goTo(t) {
  const r = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: jump, args: [t] }).catch(() => []);
  if (r.some((x) => x.result)) mark(t); else toast(T`Sahifada video topilmadi`);
}
/** Show which line is being said. */
function mark(t) {
  const i = preview ? preview.findLastIndex((c) => c.start <= t + 0.05) : -1, now = document.querySelector(".line.now"), next = document.getElementById(`line-${i}`);
  if (now !== next) { now?.classList.remove("now"); next?.classList.add("now"); }
}
const tagOf = (f) => `${m.quality(f)}${m.kbps(f) ? ` ${Math.round(m.kbps(f))}k` : ""}`;
const marks = (list) => new Map(list.map((s) => [s.key, s.lang]));
const embedded = (subs) => m.chosenSubs(subs, extra.subs, settings.withSubs ? favSubs(subs) : []);
// The phone engine is given the text itself, so there any track will do.
const embeddable = () => allSubs().filter((s) => MOBILE || (!s.url && !s.cues));
async function subOpts() {
  const list = embedded(embeddable()).slice(0, 10);
  if (MOBILE) return { subsText: (await Promise.all(list.map((s) => cues(s).then((c) => ({ lang: s.lang, name: s.name, vtt: convert(c, "vtt") }), () => null)))).filter(Boolean) };
  return list.length ? { subLang: list.map((s) => s.lang).join(","), subAuto: list.some((s) => s.auto) } : {};
}
/** Chips to tick on and off for this download only. items: [[value, label]], more: [label, all items] adds one that is not shown yet. */
function ticks(name, items, on, onChange, more) {
  const rest = (more?.[1] || []).filter(([v]) => !items.some(([x]) => x === v));
  return h("div.chips", { role: "group", ariaLabel: name },
    items.map(([v, label], i) => h("label", {}, h("input", { type: "checkbox", id: `${name}-${i}`, checked: on.includes(v), onchange: (e) => onChange(e.target.checked ? [...on, v] : on.filter((x) => x !== v)) }), h("span", { textContent: label }))),
    rest.length > 0 && h("select.add", { ariaLabel: more[0], onchange: (e) => onChange([...on, rest[e.target.value][0]]) }, option("", more[0], ""), rest.map(([, label], i) => option(String(i), label, null))));
}

function audioView() {
  if (!info) return [status()];
  let list = m.sortAudio(info.formats);
  if (!list.length) { // only combined files: take the sound out of the best one
    const f = m.sortVideo(info.formats, "bitrate").find((x) => x.acodec !== "none");
    if (!f) return [h("div.empty", {}, h("strong", { textContent: T`Bu videoda ovoz topilmadi` }))];
    list = [f];
  }
  const f = (pick.audio ||= list[0]);
  const rate = (x) => (m.isAudio(x) ? m.kbps(x) : x.abr || 0);
  const top = Math.max(...list.map(rate), 1);
  const body = list.map((x) => rung("a", x === f, () => { pick.audio = x; render(); }, m.codec(x.acodec) || "Audio", BARS[m.codec(x.acodec)], rate(x) / top,
    [m.isAudio(x) ? "" : T`videodan ajratiladi`, x.language && langName(x.language)].filter(Boolean).join(", "), m.fmtRate(rate(x)), m.isAudio(x) ? m.fmtSize(m.bytes(x, info.duration)) : ""));
  const NAMES = { best: T`Asl holida`, mp3: "MP3", m4a: "M4A", opus: "Opus", flac: "FLAC", wav: "WAV" };
  const get = (c) => start({ format: m.audioSpec(f), container: c, audioOnly: true, want: { kbps: m.isAudio(f) ? rate(f) : 0, lang: f.language }, tag: rate(f) ? `${Math.round(rate(f))}k` : "audio" }, `Audio, ${c === "best" ? m.codec(f.acodec) || T`asl` : NAMES[c]}`);
  const others = Object.keys(NAMES).filter((c) => !settings.favAudio.includes(c));
  return [body, [
    goButtons(settings.favAudio.map((c, i) => [i ? NAMES[c] : T`${NAMES[c]} yuklash`, "", () => get(c)])),
    others.length > 0 && h("div.row", {}, h("span.muted", { textContent: T`Boshqa:` }), others.map((c) => h("button.plain", { textContent: NAMES[c], onclick: () => get(c) }))),
    h("p.muted", { textContent: T`Asl holida: qayta kodlanmaydi, sifat yo'qolmaydi.` })]];
}

const intl = (l) => new Intl.DisplayNames([l], { type: "language", fallback: "none" });
const english = intl("en");
const UZ = { uz: "O'zbek", en: "Ingliz", ru: "Rus", tr: "Turk", kk: "Qozoq", ky: "Qirg'iz", tg: "Tojik", tk: "Turkman", az: "Ozarbayjon", kaa: "Qoraqalpoq", fa: "Fors", ar: "Arab", hi: "Hind", ur: "Urdu", zh: "Xitoy", ja: "Yapon", ko: "Koreys", de: "Nemis", fr: "Fransuz", es: "Ispan", pt: "Portugal", it: "Italyan", uk: "Ukrain", pl: "Polyak", nl: "Golland", id: "Indonez", ms: "Malay", vi: "Vyetnam", th: "Tay", he: "Ivrit", el: "Yunon", cs: "Chex", sv: "Shved", ro: "Rumin", hu: "Venger", fi: "Fin", da: "Dan", no: "Norveg", bg: "Bolgar", sr: "Serb", ka: "Gruzin", hy: "Arman", bn: "Bengal", ta: "Tamil", mn: "Mo'g'ul" };
/** A language's name in the interface language. Chrome has no Uzbek names for most, hence the table. */
export function langName(l) {
  const uz = document.documentElement.lang === "uz";
  if (uz && UZ[l]) return UZ[l];
  const [base, ...rest] = l.split("-");
  if (uz && UZ[base] && rest.length) return `${UZ[base]} (${rest.join("-")})`;
  try { const n = intl(document.documentElement.lang).of(l) || english.of(l) || l; return n[0].toUpperCase() + n.slice(1); } catch { return l; }
}
const isLang = (s, l) => {
  if (s.lang) return s.lang.toLowerCase().split(/[-_]/)[0] === l;
  const n = (s.name || "").toLowerCase(); // tracks that only carry a label, in English or in their own language
  return [UZ[l], english.of(l), intl(l).of(l)].some((x) => x && n.startsWith(x.toLowerCase()));
};
/** The favourite languages this video has, in the user's order, one best track each. Lists come best first. */
const favSubs = (list) => settings.favLangs.map((l) => list.find((s) => isLang(s, l) && !s.auto) || list.find((s) => isLang(s, l))).filter(Boolean);
/** Manual tracks first, then what the page loaded, then automatic ones with the original language leading. */
function allSubs() {
  const nice = (s, auto) => ({ key: `${auto ? "a" : "m"}:${s.lang}`, lang: s.lang, auto, from: s.from, name: /^[a-z]{2,3}(-\w+)*$/i.test(s.lang) ? langName(s.lang.replace(/-orig$/, "")) : s.name || s.lang, note: auto ? (/-orig$/.test(s.lang) ? T`avtomatik, asl til` : T`avtomatik`) : T`muallifniki` });
  const weight = (s) => (/-orig$/.test(s.lang) ? 0 : 1);
  return [
    ...(info?.subs || []).map((s) => nice(s, false)).sort((a, b) => weight(a) - weight(b)),
    ...pageSubs(),
    ...(info?.autoSubs || []).map((s) => nice(s, true)).sort((a, b) => weight(a) - weight(b)),
  ];
}

/** What the page itself loaded or its player holds. */
function pageSubs() {
  if (src && !src.stream && src.url !== tab?.url) return []; // a pasted link has nothing to do with the open page
  const list = found.filter((f) => f.kind === "sub" && !(f.weak && peeked.get(f.url) === false)).map((f, i) => {
    const u = new URL(f.url);
    const l = f.lang || u.searchParams.get("tlang") || u.searchParams.get("lang") || (/[._/-]([a-z]{2})(?:-[a-z]{2})?\.\w+$/i.exec(u.pathname) || [])[1];
    return { key: f.url, url: f.url, lang: l, name: l ? langName(l) : f.name || T`Subtitr ${i + 1}`, label: f.name, note: T`sahifadan` };
  });
  for (const s of list) if (s.label && list.some((x) => x !== s && x.name === s.name)) s.note = s.label; // "English" and "English CC"
  const same = (t) => list.some((s) => (t.lang && s.lang === t.lang) || s.name === t.name);
  return [...list, ...live.filter((t) => !same(t)).map((t) => ({ ...t, note: t.upTo ? T`pleyerdan, ${m.fmtTime(t.upTo)} gacha` : T`pleyerdan` }))];
}
/** Load the page's own subtitles ahead, so each row can show its first words. */
async function peek(list) {
  const todo = list.filter((s) => (s.url || s.cues) && !peeked.has(s.key)).slice(0, 12);
  if (!todo.length) return;
  todo.forEach((s) => peeked.set(s.key, ""));
  await Promise.all(todo.map((s) => cues(s).then((c) => peeked.set(s.key, c.slice(0, 6).map((x) => x.text.replace(/\n/g, " ")).join(" ").slice(0, 160)), () => peeked.set(s.key, false))));
  if (view === "subs" && !preview && document.activeElement?.type !== "search") render();
}

function subsView() {
  const page = pageSubs();
  // The page's own tracks are in the full list too: show each language once.
  const all = allSubs().filter((s) => info?.page ? !s.url : s.url || s.cues || s.auto || !page.some((p) => p.lang && p.lang === s.lang));
  peek(all);
  if (!all.length) return [loading || asking || failure ? status() : h("div.empty", {}, h("strong", { textContent: T`Subtitr topilmadi` }), h("p.muted", { textContent: T`Videoni ijro ettirib, pleyerda CC (subtitr) tugmasini yoqing. U shu yerda o'zi paydo bo'ladi.` }), h("button.plain", { textContent: T`Qayta qidirish`, onclick: () => rescan().catch((e) => toast(e.message)) }))];
  const favs = favSubs(all), rest = all.filter((s) => !favs.includes(s));
  const on = m.chosenSubs([...favs, ...rest], pick.subs, favs.length ? favs : all.slice(0, 1));
  const formats = pick.formats || settings.favSubs;
  const choose = (list) => { pick.subs = marks(list); render(); };
  /** Run one piece of work with every download button off, so a second click cannot start it twice. */
  const use = (work) => async () => {
    if (busy) return;
    busy = T`Olinmoqda`; render();
    try { await work(); } catch (err) { toast(subError(err)); }
    busy = ""; render();
  };
  const saveAll = async (list) => {
    let n = 0, bad = 0;
    const many = list.length * formats.length;
    for (const s of list) {
      if (many > 1) { busy = T`Olinmoqda ${n}/${many}`; render(); }
      try { const c = await cues(s); for (const k of formats) await saveSub(s, c, k); } catch (e) { if (list.length === 1) throw e; bad++; }
      n += formats.length;
    }
    if (many > 1) toast(bad ? T`${list.length - bad} ta til saqlandi, ${bad} tasi ochilmadi` : T`${many} ta fayl saqlandi`);
  };
  const names = formats.map((k) => tr(FORMATS[k][0])).join(", ");
  const row = (s) => h("label.rung.lang", { hidden: !`${s.name} ${s.lang}`.toLowerCase().includes(subQuery) },
    h("input", { type: "checkbox", id: `s-${s.key}`, checked: on.includes(s), onchange: (e) => choose(e.target.checked ? [...on, s] : on.filter((x) => x !== s)) }),
    h("i.tick"),
    h("span", {}, h("b", { textContent: s.name }), h("span.muted", { textContent: s.note })),
    h("button.icon", { disabled: !!busy || !formats.length, title: T`Faqat shuni yuklash: ${s.name}`, ariaLabel: T`Faqat shuni yuklash: ${s.name}`, onclick: use(() => saveAll([s])) }, icon("M12 4v11M7 10.5l5 5 5-5M5 20h14")),
    peeked.get(s.key) && h("span.muted.snippet", { textContent: peeked.get(s.key) }));
  const rows = h("div", {}, rest.map(row));
  const search = rest.length > 8 && h("div.bar-top", {}, h("input.field", { type: "search", placeholder: T`${rest.length} ta til ichidan qidirish`, ariaLabel: T`Til qidirish`, value: subQuery, oninput: (e) => {
    subQuery = e.target.value.toLowerCase();
    rest.forEach((s, i) => { rows.children[i].hidden = !`${s.name} ${s.lang}`.toLowerCase().includes(subQuery); });
  } }));
  const missing = settings.favLangs.filter((l) => !favs.some((s) => isLang(s, l)));
  const open = allLangs || !favs.length;
  const extraOn = rest.filter((s) => on.includes(s)).length;
  const [first, second] = on;
  const off = !!busy || !on.length || !formats.length;
  const tools = on.length > 0 && h("div.row", {},
      second && h("button.more", { disabled: off, textContent: T`Ikki tilli`, title: T`${first.name} va ${second.name} bitta faylda`, onclick: use(async () => {
        const [a, b] = [await cues(first), await cues(second)];
        await saveSub({ lang: `${first.lang || first.name}+${second.lang || second.name}` }, merge(a, b), formats[0]);
      }) }),
      h("button.more", { textContent: T`Ko'rish`, disabled: off, onclick: use(async () => { preview = await cues(first); lineQuery = ""; }) }),
      h("button.more", { textContent: T`Nusxalash`, disabled: off, onclick: use(async () => { await navigator.clipboard.writeText(convert(await cues(first), formats[0])); toast(T`Nusxalandi`); }) }));
  const list = [
    h("div.bar-top", {}, h("span", { textContent: on.length ? T`Tanlandi: ${on.length}` : T`Kerakli tillarni belgilang` }), tools,
      on.length ? h("button.more", { textContent: T`Tozalash`, onclick: () => choose([]) }) : h("button.more", { textContent: T`Sevimlilarni belgilash`, hidden: !favs.length, onclick: () => choose(favs) })),
    favs.map(row), favs.length > 0 && missing.length > 0 && h("p.muted.gap", { textContent: T`Bu videoda yo'q: ${missing.map(langName).join(", ")}` }),
    rest.length > 0 && favs.length > 0 && h("button.more", { textContent: open ? T`Boshqa tillarni yashirish` : `${T`Boshqa tillar`} (${rest.length})${extraOn ? `, ${T`Tanlandi: ${extraOn}`}` : ""}`, onclick: () => { allLangs = !open; subQuery = ""; render(); } }),
    open && [search, rows]];

  const label = (k) => tr(FORMATS[k][0]);
  return [preview ? transcript(first?.name) : list.flat(3), [
    ticks(T`Subtitr formatlari`, [...new Set([...settings.favSubs, ...formats])].map((k) => [k, label(k)]), formats, (l) => { pick.formats = l; render(); }, [T`Boshqa format`, Object.keys(FORMATS).map((k) => [k, label(k)])]),
    h("button.go", { disabled: off, textContent: busy || (on.length ? formats.length ? T`Yuklash` : T`Format tanlang` : T`Til tanlang`), onclick: use(() => saveAll(on)) },
      !off && h("small", { textContent: `${on.length > 2 ? T`${on.length} ta til` : on.map((s) => s.name).join(", ")}, ${names}` }))]];
}
function saveSub(s, c, k) {
  const [, ext, mime] = FORMATS[k];
  return save(URL.createObjectURL(new Blob([convert(c, k)], { type: mime })), `${named()}.${s.lang || s.name}${k === "timed" ? ".timed" : ""}.${ext}`);
}
/** The text of a track, to search in and to move the video with. */
function transcript(name) {
  const lines = preview.map((c, i) => h("button.line", { id: `line-${i}`, title: T`Videoni shu joyga o'tkazish`, onclick: () => goTo(c.start) }, h("small", { textContent: m.fmtTime(c.start) }), h("span", { textContent: c.text.replace(/\n/g, " ") })));
  const none = h("p.muted.gap", { textContent: T`Topilmadi`, hidden: true });
  const filter = () => { let n = 0; lines.forEach((l, i) => { l.hidden = !preview[i].text.toLowerCase().includes(lineQuery); if (!l.hidden) n++; }); none.hidden = n > 0; };
  filter();
  if (last) queueMicrotask(() => mark(last.t));
  return [h("div.bar-top.tools", {}, h("button.more", { textContent: T`Orqaga`, onclick: () => { preview = null; render(); } }),
    h("input.field", { id: "lineQuery", type: "search", value: lineQuery, placeholder: T`${name || ""}: matn ichidan qidirish`, ariaLabel: T`Matn ichidan qidirish`, oninput: (e) => { lineQuery = e.target.value.toLowerCase(); filter(); } })), h("div", {}, lines), none];
}
const subError = (e) => (/^SUB:/.test(e.message) ? e.message.slice(4) : /429/.test(e.message) ? T`Sayt so'rovni chekladi. Pleyerda subtitrni yoqing, keyin "sahifadan" belgili qatorni tanlang.` : m.explain(e.message).text);

async function cues(s) {
  if (s.cues) return s.cues;
  const key = s.url || JSON.stringify([src.url, src.item, s.key]);
  if (!cueCache.has(key)) {
    const text = s.url ? await fetchText(s.url) : info.page && !src.cookies ? await playerSub(s).catch(() => helperSub(s)) : await helperSub(s);
    const list = parse(text);
    if (!list.length) throw new Error("SUB:" + T`Bu subtitr bo'sh yoki formati noma'lum.`);
    cueCache.set(key, list);
  }
  return cueCache.get(key);
}
const helperSub = async (s) => (await ask("subs", { src: info?.quick || src, lang: s.lang, auto: s.auto })).text || "";
/** Have YouTube's own player load the track, then read the request it made. */
async function playerSub(s) {
  const id = new URL(tab.url).searchParams.get("v"), base = s.from || s; // a translation is asked for on top of its original
  const hit = () => found.find((f) => { const q = new URL(f.url).searchParams; return f.kind === "sub" && (!id || !q.get("v") || q.get("v") === id) && q.get("lang") === base.lang && (q.get("tlang") || "") === (s.from ? s.lang : "") && (q.get("kind") === "asr") === base.auto; });
  const track = (args) => chrome.scripting.executeScript({ target: { tabId: tab.id }, world: "MAIN", args, func: (t) => {
    const p = document.querySelector("#movie_player, #shorts-player");
    p.loadModule("captions");
    p.setOption("captions", "track", t);
  } });
  if (!hit()) {
    await track([{ languageCode: base.lang, ...(base.auto ? { kind: "asr" } : {}), ...(s.from ? { translationLanguage: { languageCode: s.lang, languageName: s.name } } : {}) }]);
    for (let i = 0; i < 40 && !hit(); i++) await new Promise((r) => setTimeout(r, 250));
    track([{}]); // captions off again
  }
  if (!hit()) throw new Error("SUB:" + T`Pleyerda CC tugmasini bosib subtitrni yoqing, keyin qayta urinib ko'ring.`);
  return fetchText(hit().url);
}
async function fetchText(url) {
  const r = await fetch(url, { credentials: "include" }).catch(() => null);
  if (r?.ok) { const t = await r.text(); if (t) return t; }
  // Some servers check the referer, so ask from inside the page.
  const [x] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, args: [url], func: (u) => fetch(u, { credentials: "include" }).then((p) => (p.ok ? p.text() : "")).catch(() => "") });
  if (!x?.result) throw new Error("SUB:" + T`Subtitr fayli ochilmadi. Sahifani yangilab, qayta urinib ko'ring.`);
  return x.result;
}

const SORTS = { video: "M4 5h16v14H4zM10 9l5 3-5 3z", audio: "M9 18V6l10-2v12M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M19 16a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0", manga: "M12 6c-2-1.6-5-2-8-1.500v13c3-.5 6-.1 8 1.500 2-1.600 5-2 8-1.500v-13c-3-.5-6-.1-8 1.500zM12 6v13", pics: "M4 5h16v14H4zM4 16l4.500-4.500 4 4 2.500-2.500 5 5M15.500 9.500h.01" };
const LONGEST = 50;
function jobsView() {
  if (!jobs.length) return [h("div.empty", {}, h("strong", { textContent: T`Hali hech narsa yuklanmagan` }), h("p.muted", { textContent: MOBILE ? T`Sahifadagi videoga bir marta tegsangiz, yuklash tugmasi chiqadi.` : T`Alt+Shift+Y tugmasi sahifadagi videoni darhol eng yuqori sifatda yuklaydi.` }))];
  const act = (textContent, t, data) => h("button.plain", { textContent, onclick: () => ask(t, data).catch((e) => toast(m.explain(e.message).text)) });
  // What is running comes first, then the queue in its order. A long list would only slow the window down.
  const rank = (j) => (["running", "post"].includes(j.state) ? 0 : j.state === "queued" ? 1 : 2);
  const order = [...jobs.filter((j) => rank(j) < 2).reverse().sort((a, b) => rank(a) - rank(b)), ...jobs.filter((j) => rank(j) === 2)];
  const busyOnes = jobs.filter((j) => rank(j) < 2), failed = jobs.filter((j) => j.state === "error");
  // Those that wait are cancelled first, or each one stopped would let the next one start.
  const all = (list, t) => async () => { for (const j of list) await ask(t, { id: j.id }).catch((e) => toast(m.explain(e.message).text)); };
  const tools = (busyOnes.length > 2 || failed.length > 1) && h("div.row.gap", {},
    busyOnes.length > 2 && h("button.plain", { textContent: T`Hammasini bekor qilish`, onclick: all([...busyOnes].sort((a, b) => rank(b) - rank(a)), "cancel") }),
    failed.length > 1 && h("button.plain", { textContent: T`Xatolarni qayta urinish (${failed.length})`, onclick: all([...failed].reverse(), "retry") }));
  const rows = order.slice(0, LONGEST).map((j) => {
    const pct = j.frags ? (j.frag / j.frags) * 100 : j.total ? Math.min(100, (j.done / j.total) * 100) : 0; // segment counts beat a guessed size
    const err = j.state === "error" && (j.raw ? j.book ? { text: explainBook(j.raw), fix: "" } : m.explain(j.raw) : { text: tr(j.error), fix: "" });
    const line = {
      queued: T`Navbatda`,
      running: j.book ? `${bookLine(j)}${j.done ? `, ${m.fmtSize(j.done)}` : ""}${j.speed ? `, ${m.fmtSize(j.speed)}/s` : ""}` : j.done ? `${j.audio ? "Audio" : "Video"}: ${pct ? `${pct.toFixed(0)}%, ` : ""}${m.fmtSize(j.done)}${j.speed ? `, ${m.fmtSize(j.speed)}/s` : ""}${j.eta ? `, ${T`${m.fmtTime(j.eta)} qoldi`}` : ""}` : T`Boshlanmoqda`,
      post: j.book ? T`Fayl yig'ilmoqda` : T`Birlashtirilmoqda`,
      done: `${T`Tayyor`}${j.files > 1 ? `, ${T`${j.files} ta fayl`}` : j.size ? `, ${m.fmtSize(j.size)}` : ""}${j.warning ? `. ${T`Ogohlantirish`}: ${j.warning}` : ""}`,
      cancelled: T`Bekor qilindi`,
    }[j.state];
    const bar = ["running", "post"].includes(j.state) && h("progress", { max: 100, ariaLabel: T`Yuklanish` });
    if (bar && pct && j.state === "running") bar.value = pct;
    return h(`div.job.${j.state}`, {}, h("i.sort", { ariaHidden: "true" }, icon(SORTS[j.book ? j.book.kind : j.opts.audioOnly ? "audio" : "video"])), h("div", {}, h("b", { textContent: j.title || j.src.url }), h("span.muted", { textContent: j.label })), j.note && j.state !== "done" && h("span.muted", { textContent: tr(j.note) }), bar,
      err ? h("span.bad", { textContent: err.text }) : h("span.num", { textContent: line }),
      err && j.raw && h("span.muted.raw", { textContent: j.raw }),
      h("div.row", {},
        ["running", "queued", "post"].includes(j.state) && act(T`Bekor qilish`, "cancel", { id: j.id }),
        j.state === "done" && MOBILE && h("button.plain", { textContent: T`Ochish`, onclick: async () => { try { await chrome.downloads.open(j.download); } catch { toast(T`Fayl telefonning Yuklanmalar papkasida: ${j.file}`, 8000); } } }),
        j.state === "done" && !MOBILE && [act(T`Ochish`, "open", { path: j.file, download: j.download }), act(T`Papkada ko'rsatish`, "reveal", { path: j.file, download: j.download })],
        err && fixButtons(err.fix, () => ask("retry", { id: j.id, cookies: true })),
        ["error", "cancelled"].includes(j.state) && act(T`Qayta urinish`, "retry", { id: j.id })));
  });
  return [[tools, rows, order.length > LONGEST && h("p.muted.gap", { textContent: T`Yana ${order.length - LONGEST} ta` })], h("button.plain", { textContent: T`Tugaganlarni ro'yxatdan olib tashlash`, onclick: () => ask("clearJobs") })];
}

// ---- actions ----

async function start(opts, label) {
  const from = m.parseTime(extra.from), to = m.parseTime(extra.to);
  if (!opts.audioOnly) {
    if (from === null || to === null || (from !== "" && to !== "" && to <= from)) return toast(T`Vaqtni 1:30 ko'rinishida yozing. Oxiri boshidan katta bo'lsin.`);
    // yt-dlp cuts the video but not its subtitles, so they would run out of sync.
    if ((opts.subLang || opts.subsText?.length) && (from !== "" || to !== "")) return toast(T`Kesilgan videoga subtitr joylab bo'lmaydi. Uni Subtitr bo'limidan alohida yuklang.`);
    Object.assign(opts, { from, to });
  }
  const t = named();
  // The video of the open tab has other ways to it when the site refuses the helper. background.js picks them.
  const source = info?.quick || src, fallback = source.url === tab?.url || !!source.auto;
  if (MOBILE) Object.assign(opts, { artist: info?.uploader, cover: info?.thumbnail });
  // On a phone YouTube is only open to its own player. The sound does not depend on the picture, so the smallest one will do for it.
  await ask("download", { req: { src: source, label, title: t, fallback, page: tab?.url, tabId: tab?.id, ...(MOBILE && info?.page ? { capture: true } : {}), height: opts.audioOnly ? (MOBILE ? 144 : 0) : Math.min(pick.video?.width || 0, pick.video?.height || 0), opts: { ...opts, title: opts.playlist ? "" : MOBILE || source.stream || fallback ? t : "" } } });
  view = "jobs";
  render();
}

async function save(url, name) {
  const filename = name.replace(/[\\/:*?"<>|~\x00-\x1f]+/g, " ").replace(/\s+/g, " ").replace(/^[. ]+/, "").trim();
  const cut = filename.length > 180 ? filename.slice(0, 140) + filename.slice(-30) : filename;
  try { await chrome.downloads.download({ url, filename: cut }); toast(T`Saqlandi: ${cut}`); } catch (e) {
    if (MOBILE) return Object.assign(document.createElement("a"), { href: url, download: cut }).click(); // a browser without the downloads API
    toast(T`Saqlab bo'lmadi: ${e.message}`); }
}

export async function setting(key, value) {
  settings[key] = value;
  await chrome.storage.local.set({ settings });
  applyTheme();
  if ($("settings").hidden) render(); else renderSettings();
}
let picture = ""; // the user's own background, kept apart from the settings because of its size
function applyTheme() {
  const lang = setLang(uiLang(settings.ui, chrome.i18n.getUILanguage()));
  const t = look(settings, matchMedia("(prefers-color-scheme: dark)").matches), root = document.documentElement;
  for (const k of ["bg", "bg2", "ink", "accent", "on"]) root.style.setProperty(`--${k}`, t[k]);
  root.style.setProperty("--size", `${settings.size}px`);
  for (const k of ["--font", "--display"]) if (settings.font) root.style.setProperty(k, `${JSON.stringify(settings.font)}, "Segoe UI", sans-serif`); else root.style.removeProperty(k);
  const own = settings.back === "image" && picture;
  root.style.setProperty("--picture", own ? `url(${picture})` : "none");
  root.style.setProperty("--blur", `${settings.blur}px`);
  t.veil = own ? veilFor(t, settings.tones) : 0; // the least veil that keeps the text readable
  root.style.setProperty("--veil", `${Math.max(settings.veil, t.veil)}%`);
  root.style.colorScheme = t.dark ? "dark" : "light";
  root.toggleAttribute("data-dark", t.dark);
  root.toggleAttribute("data-still", settings.motion === "auto" ? matchMedia("(prefers-reduced-motion: reduce)").matches : settings.motion === "off");
  Object.assign(root.dataset, { effect: settings.effect, back: own ? "image" : settings.back === "image" ? "none" : settings.back });
  if (root.lang !== lang || !root.dataset.ready) localize(lang);
  root.dataset.ready = "";
  reshape();
  return t;
}
const texts = []; // one function per text of popup.html, which puts it in the current language
function localize(lang) {
  document.documentElement.lang = lang;
  if (!texts.length) for (const e of document.querySelectorAll("header *, main *")) {
    for (const a of ["title", "aria-label", "placeholder"]) if (e.hasAttribute(a)) { const text = e.getAttribute(a); texts.push(() => e.setAttribute(a, tr(text))); }
    for (const n of e.childNodes) if (n.nodeType === 3 && /[a-z]/i.test(n.data)) { const text = n.data.trim(); texts.push(() => { n.data = `${tr(text)} `; }); }
  }
  for (const put of texts) put();
}
/** Shrink the picture to the window's size and remember its darkest and lightest tones. */
async function setPicture(file) {
  if (!/^image\//.test(file?.type)) return toast(T`Rasm faylini tanlang`);
  const pic = await createImageBitmap(file).catch(() => null);
  if (!pic) return toast(T`Bu rasmni ochib bo'lmadi`);
  const draw = (w, h) => { const c = new OffscreenCanvas(w, h), g = c.getContext("2d"); g.drawImage(pic, 0, 0, w, h); return [c, g]; };
  const k = Math.min(1, 1200 / Math.max(pic.width, pic.height));
  const [c] = draw(Math.max(1, Math.round(pic.width * k)), Math.max(1, Math.round(pic.height * k)));
  const d = draw(24, 24)[1].getImageData(0, 0, 24, 24).data;
  const hex = (i) => `#${[0, 1, 2].map((n) => d[i + n].toString(16).padStart(2, "0")).join("")}`;
  const order = Array.from({ length: 576 }, (_, i) => i * 4).sort((a, b) => d[a] * 0.21 + d[a + 1] * 0.72 + d[a + 2] * 0.07 - (d[b] * 0.21 + d[b + 1] * 0.72 + d[b + 2] * 0.07));
  const blob = await c.convertToBlob({ type: "image/webp", quality: 0.85 });
  picture = await new Promise((ok) => { const f = new FileReader(); f.onload = () => ok(f.result); f.readAsDataURL(blob); });
  await chrome.storage.local.set({ picture });
  settings.tones = [hex(order[12]), hex(order[563])];
  await setting("back", "image");
}
async function update() {
  toast(T`Yuklagich yangilanmoqda, bir daqiqacha kuting`, 60000);
  try { await ask("update"); toast(T`Yuklagich yangi. Qayta urinib ko'ring.`); } catch (e) { toast(T`Yangilab bo'lmadi: ${e.message}`); }
}
let hide;
export function toast(text, ms = 4000) {
  $("toast").textContent = text;
  $("toast").classList.add("on");
  clearTimeout(hide);
  hide = setTimeout(() => $("toast").classList.remove("on"), ms);
}

/** Chips where several can be on. The number is the order they were chosen in, which is the order they show in. */
function favourites(key, options, keepOne = true) {
  const now = settings[key];
  return h("div.chips.wide", { role: "group", ariaLabel: key }, options.map(([v, label]) => {
    const n = now.indexOf(v) + 1;
    return h("label", {}, h("input", { type: "checkbox", checked: n > 0, onchange: (e) => {
      if (e.target.checked) return setting(key, [...now, v]);
      if (keepOne && now.length === 1) { e.target.checked = true; return toast(T`Kamida bittasi qolsin`); }
      setting(key, now.filter((x) => x !== v));
    } }), h("span", { textContent: label }, n > 0 && now.length > 1 && h("sup", { textContent: n })));
  }));
}
/** Changing a colour of a built-in theme makes the user's own copy of it, so the original stays. */
function editTheme(change, done) {
  const t = look(settings, matchMedia("(prefers-color-scheme: dark)").matches);
  let mine = settings.themes.find((x) => x.id === t.id);
  if (!mine) {
    mine = { id: `my-${Date.now()}`, name: T`Mavzum ${settings.themes.length + 1}`, bg: t.bg, bg2: t.bg2, ink: t.ink, accent: t.accent };
    settings.themes = [...settings.themes, mine];
    settings.theme = mine.id;
  }
  Object.assign(mine, change);
  applyTheme();
  if (done) setting("themes", settings.themes);
}

function renderSettings() {
  const scroll = $("setView").scrollTop;
  const focused = document.activeElement?.id;
  const pickOne = (key, list, num, label = key) => h("select", { ariaLabel: label, onchange: (e) => setting(key, num ? Number(e.target.value) : typeof settings[key] === "boolean" ? e.target.value === "true" : e.target.value) }, list.map(([v, t]) => option(v, t, String(settings[key]))));
  const check = (key, label) => h("input", { type: "checkbox", ariaLabel: label, checked: settings[key], onchange: (e) => setting(key, e.target.checked) });
  const row = (label, control, note) => h("div.set", {}, h("span", { textContent: label }), control, note && h("span.muted", { textContent: note }));
  const t = applyTheme();
  const swatch = (id, name, [bg, bg2, ink, accent]) => h("label", {}, h("input", { type: "radio", name: "theme", checked: settings.theme === id, onchange: () => setting("theme", id) }),
    h("span.swatch", { style: `background:linear-gradient(155deg,${bg} 15%,${bg2});color:${ink}` }, "Aa", h("i", { style: `background:${accent}` })), h("span", { textContent: name }));
  const color = (key, label) => h("label", { textContent: label }, h("input", { id: `c-${key}`, type: "color", value: t[key], oninput: (e) => editTheme({ [key]: e.target.value }), onchange: (e) => editTheme({ [key]: e.target.value }, true) }));
  const own = settings.themes.find((x) => x.id === t.id);
  const addable = Object.keys(UZ).filter((l) => !settings.favLangs.includes(l));

  const slide = (key, min, max, label) => h("input", { type: "range", min, max, value: Math.max(min, settings[key]), ariaLabel: label,
    oninput: (e) => { settings[key] = Number(e.target.value); applyTheme(); }, onchange: (e) => setting(key, Number(e.target.value)) });
  const file = h("input", { type: "file", accept: "image/*", hidden: true, onchange: (e) => setPicture(e.target.files[0]).catch((x) => toast(x.message)) });
  const books = Object.entries(BOOKS).map(([k, x]) => [k, typeof x === "function" ? x() : x]);
  const card = (...rows) => h("div.card", {}, rows);
  const back = { cover: T`Video muqovasi`, none: T`Mavzu rangi`, image: T`O'z rasmim` };

  const pages = {
    look: () => [
      card(h("div.set", {}, h("span", { textContent: T`Mavzu` }), h("button.plain", { textContent: T`Yangi mavzu`, onclick: () => {
        const mine = { id: `my-${Date.now()}`, name: T`Mavzum ${settings.themes.length + 1}`, bg: t.bg, bg2: t.bg2, ink: t.ink, accent: t.accent };
        settings.theme = mine.id;
        setting("themes", [...settings.themes, mine]);
      } }),
        h("div.swatches.wide", { role: "radiogroup", ariaLabel: T`Mavzu` },
          swatch("system", T`Tizim`, ["#ffffff", "#1d1a2b", "#1d1a2b", "#f3f1fa"]),
          Object.entries(PRESETS).map(([id, [name, ...c]]) => swatch(id, tr(name), c)),
          settings.themes.map((x) => swatch(x.id, x.name, [x.bg, x.bg2, x.ink, x.accent])))),
      h("div.set", {}, h("span", { textContent: T`Ranglar` }), h("span"),
        h("div.colors.wide", {}, color("ink", T`Matn`), color("accent", T`Tugma`), color("bg", T`Fon`), color("bg2", T`Fon 2`)),
        t.low > 0 && h("span.muted.bad", { textContent: T`Matn fonda qiyin o'qiladi (kontrast ${t.low.toFixed(1)}, kamida 4.5 kerak).` }),
        own ? h("div.row.wide", {}, h("input.field", { id: "themeName", value: own.name, maxLength: 24, ariaLabel: T`Mavzu nomi`, onchange: (e) => editTheme({ name: e.target.value.trim() || own.name }, true) }),
          h("button.plain", { textContent: T`Mavzuni o'chirish`, onclick: () => { settings.theme = "system"; setting("themes", settings.themes.filter((x) => x !== own)); } }))
          : h("span.muted", { textContent: T`Rangni o'zgartirsangiz, shu mavzudan o'zingizning nusxangiz yaratiladi.` }))),
      card(h("div.set", {}, h("span", { textContent: T`Orqa fon` }), h("button.plain", { textContent: T`Rasm tanlash`, onclick: () => file.click() }), file,
        h("div.wide", {}, chips("back", Object.entries(back).map(([k, v]) => [k, v, k === "image" && !picture, T`Avval rasm tanlang`]), settings.back, (v) => setting("back", v))),
        h("span.muted", { textContent: MOBILE ? T`Rasm telefoningizdan chiqmaydi.` : T`Rasmni shu oynaga tashlash yoki Ctrl+V bilan qo'yish ham mumkin. U kompyuteringizdan chiqmaydi.` })),
      settings.back === "image" && picture && [
        row(T`Rasm xiraligi`, slide("blur", 0, 40, T`Rasm xiraligi`)),
        row(T`Rasm ustidagi parda`, slide("veil", t.veil, 95, T`Rasm ustidagi parda`), t.veil > 0 && T`Eng kami ${t.veil}%: undan pastda matn o'qilmay qoladi.`)]),
      card(h("div.set", {}, h("span", { textContent: T`Effekt` }), h("span"), h("div.wide", {}, chips("effect", [["liquid", T`Suyuq shisha`], ["frost", T`Xira shisha`], ["none", T`Effektsiz`]], settings.effect, (v) => setting("effect", v))),
        h("span.muted", { textContent: MOBILE ? T`Telefon sekin bo'lsa, Effektsiz eng yengili.` : T`Kompyuter sekin bo'lsa, Effektsiz eng yengili.` })),
      row(T`Harakat`, pickOne("motion", [["auto", MOBILE ? T`Tizimdagidek` : T`Windows'dagidek`], ["on", T`Yoqilgan`], ["off", T`O'chirilgan`]], false, T`Harakat`))),
      card(h("div.set", {}, h("span", { textContent: T`Shrift` }),
        h("select.fonts", { ariaLabel: T`Boshqa shrift`, onchange: (e) => setting("font", e.target.value) }, option("", T`Barcha shriftlar`, settings.font), installed.map((f) => option(f, f, settings.font))),
        h("div.faces.wide", { role: "radiogroup", ariaLabel: T`Shrift` }, ["", ...(MOBILE ? installed : FONTS.filter((f) => installed.includes(f)))].map((f) =>
          h("label", {}, h("input", { type: "radio", name: "font", checked: settings.font === f, onchange: () => setting("font", f) }), h("span", { style: `font-family:${f ? JSON.stringify(f) : "Bahnschrift"}` }, "Aa"), h("small", { textContent: f || T`Asl` }))))),
      row(T`Matn o'lchami`, pickOne("size", [["13", T`Kichik`], ["14", T`O'rta`], ["15.5", T`Katta`]], true, T`Matn o'lchami`)))],

    favs: () => [
      card(h("div.set", {}, h("span", { textContent: T`Subtitr tillari` }),
        h("select", { ariaLabel: T`Til qo'shish`, onchange: (e) => e.target.value && setting("favLangs", [...settings.favLangs, e.target.value]) }, option("", T`Til qo'shish`, ""), addable.map((l) => [l, langName(l)]).sort((a, b) => a[1].localeCompare(b[1])).map(([l, n]) => option(l, n, null))),
        favourites("favLangs", settings.favLangs.map((l) => [l, langName(l)]), false),
        h("span.muted", { textContent: T`Bular birinchi chiqadi va oldindan belgilanadi. Yuklashdan oldin har birini o'chirish yoki yoqish mumkin.` })),
      h("div.set", {}, h("span", { textContent: T`Subtitr formatlari` }), favourites("favSubs", Object.entries(FORMATS).map(([k, f]) => [k, tr(f[0])])))),
      card(h("div.set", {}, h("span", { textContent: T`Video formatlari` }), favourites("favVideo", [["mp4", "MP4"], ["mkv", "MKV"], ["webm", "WEBM"], ["mov", "MOV"]]),
        h("span.muted", { textContent: T`MP4 hamma joyda ochiladi. MKV eng yuqori bitreytli audioni ham oladi.` })),
      h("div.set", {}, h("span", { textContent: T`Audio formatlari` }), favourites("favAudio", [["best", T`Asl holida`], ["mp3", "MP3"], ["m4a", "M4A"], ["opus", "Opus"], ["flac", "FLAC"], ["wav", "WAV"]]))),
      card(h("div.set", {}, h("span", { textContent: T`Manga formatlari` }), favourites("favBook", books),
        h("span.muted", { textContent: T`CBZ manga o'qish dasturlari uchun, EPUB elektron kitob (Kindle) uchun, PDF hamma joyda ochiladi. Rasmlar qayta siqilmaydi.` })),
      h("div.set", {}, h("span", { textContent: T`Rasm formatlari` }), favourites("favPics", books.filter(([k]) => k !== "epub"))),
      row(T`Rasm turi`, pickOne("as", [["orig", T`Asl holida`], ["jpg", "JPG"], ["png", "PNG"]], false, T`Rasm turi`), T`Asl holida: sayt bergan fayl o'zgarishsiz saqlanadi.`)),
      card(row(T`Oldindan tanlanadigan sifat`, pickOne("limit", [["0", T`Eng yuqori`], ...["2160", "1440", "1080", "720", "480"].map((q) => [q, T`${q}p gacha`])], false, T`Oldindan tanlanadigan sifat`)),
      row(T`Video ichiga sevimli subtitrlar qo'shilsin`, check("withSubs", T`Video ichiga subtitr`)))],

    main: () => [
      card(row(T`Interfeys tili`, h("select", { ariaLabel: "Language", onchange: (e) => setting("ui", e.target.value) }, [["auto", T`Brauzer tili`], ["uz", "O'zbekcha"], ["en", "English"], ["ru", "Русский"]].map(([v, x]) => option(v, x, settings.ui))))),
      card(!MOBILE && row(T`Saqlash papkasi`, h("button.plain", { textContent: T`Tanlash`, onclick: async () => { try { const r = await ask("pickFolder"); if (r.folder) setting("folder", r.folder); } catch (e) { toast(m.explain(e.message).text); } } }), settings.folder || T`Brauzerdagi Yuklanmalar papkasi`),
      row(T`Fayl nomi`, pickOne("author", [["false", T`Video nomi`], ["true", T`Muallif - Video nomi`]], false, T`Fayl nomi`)),
      row(T`Faylga nom, muallif, sana va muqova yozilsin`, check("metadata", T`Faylga nom, muallif, sana va muqova yozilsin`)),
      !MOBILE && row(T`Rad etilsa, brauzer sessiyasi bilan urinsin`, check("session", T`Brauzer sessiyasi`), T`Parol so'ralmaydi. Saytning cookie'lari faqat kompyuteringizdagi yordamchiga beriladi va ish tugagach o'chiriladi. YouTube'da ishlatilmaydi.`)),
      card(row(T`Video ustida yuklash tugmasi`, check("button", T`Video ustida yuklash tugmasi`), MOBILE ? T`Videoga tegilganda chiqadi va eng yuqori sifatda yuklaydi. Ochiq sahifalarni yangilang.` : T`Sichqoncha video ustiga kelganda chiqadi va eng yuqori sifatda yuklaydi. Ochiq sahifalarni yangilang.`),
      !MOBILE && row(T`Yon panelda ochilsin`, check("panel", T`Yon panel`), T`Panel sahifa bilan yonma-yon turadi va o'zi yopilmaydi.`)),
      card(!MOBILE && row(T`Tezlik chegarasi`, h("select", { ariaLabel: T`Tezlik chegarasi`, onchange: async (e) => { const v = e.target.value; if (v === "0" || await upToDate()) setting("rate", v); else renderSettings(); } }, [["0", T`Cheklanmagan`], ["500K", "500 KB/s"], ["1M", "1 MB/s"], ["2M", "2 MB/s"], ["5M", "5 MB/s"], ["10M", "10 MB/s"]].map(([v, x]) => option(v, x, settings.rate))), T`Internet boshqalarga ham yetsin desangiz. Bunda videolar navbat bilan yuklanadi.`),
      row(T`Yuklanganlar belgisi`, h("button.plain", { textContent: T`Tozalash`, disabled: !had.size, onclick: async () => { await chrome.storage.local.remove("had"); had = new Set(); renderSettings(); } }), T`Ro'yxatlarda "yuklangan" deb belgilangan: ${had.size} ta. Bu ma'lumot faqat shu brauzerda turadi.`)),
      !MOBILE && card(row(T`Yuklagich`, h("button.plain", { textContent: T`Yangilash`, onclick: update }), T`Sayt ishlamay qolsa, avval shuni bosing.`)),
      h("div.about", {}, h("img", { src: "icons/48.png", alt: "" }), h("p.muted", { id: "version" }))],
  };
  for (const b of $("setNav").querySelectorAll("button")) { b.setAttribute("aria-selected", b.dataset.page === page); b.tabIndex = b.dataset.page === page ? 0 : -1; }
  $("setView").replaceChildren(...pages[page]().flat().filter(Boolean));
  $("setView").scrollTop = scroll;
  settleSettings();
  if (focused) $(focused)?.focus({ preventScroll: true });
  if (page !== "main") return;
  hello ||= ask("hello").then((r) => `Yukla ${chrome.runtime.getManifest().version}${r.ytdlp ? `, yt-dlp ${r.ytdlp}` : ""}`, (e) => m.explain(e.message).text);
  hello.then((text) => { const v = $("version"); if (v) v.textContent = text; });
}
let page = "look", installed = [];
let hello;

// ---- live bitrate of the playing video ----

const trace = [];
let last = null;
function sample(paused) { // runs inside the page. paused: a phone pauses the page while this window covers it
  const v = [...document.querySelectorAll("video")].filter((x) => x.videoWidth && (paused || !x.paused)).sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  return v ? { w: v.videoWidth, h: v.videoHeight, speed: v.playbackRate, t: v.currentTime, d: Number.isFinite(v.duration) ? v.duration : 0, src: v.currentSrc, b: v.webkitVideoDecodedByteCount + v.webkitAudioDecodedByteCount } : null;
}
async function meter() {
  if (!/^https?:/.test(tab?.url)) return;
  const r = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: sample, args: [false] }).catch(() => []);
  const now = r.filter((x) => x.result).map((x) => ({ ...x.result, frame: x.frameId })).sort((a, b) => b.w - a.w)[0];
  $("live").hidden = !now;
  if (now && last && now.t > last.t && now.b >= last.b && now.w === last.w) {
    trace.push(((now.b - last.b) * 8) / (now.t - last.t) / 1000);
    if (trace.length > 60) trace.shift();
    const recent = trace.slice(-8);
    $("liveRate").textContent = m.fmtRate(recent.reduce((a, b) => a + b, 0) / recent.length);
    const top = Math.max(...trace, 1);
    $("trace").setAttribute("points", trace.map((v, i) => `${(i / 59) * 120},${27 - (v / top) * 25}`).join(" "));
  } else if (now && !trace.length) $("liveRate").textContent = T`O'lchanmoqda`;
  if (now) {
    $("liveInfo").textContent = `${now.w}×${now.h}`;
    const speeds = [...new Set([0.5, 0.75, 1, 1.25, 1.5, 2, 3, now.speed])].sort((a, b) => a - b);
    if (document.activeElement !== $("speed")) $("speed").replaceChildren(...speeds.map((x) => option(String(x), `${x}x`, String(now.speed))));
  }
  const turned = !last !== !now;
  last = now;
  if (now && preview && view === "subs") mark(now.t);
  if (turned && failure && view !== "jobs") render(); // the "download what is playing" button depends on it
}

// ---- tools for the playing video ----

/** Runs inside the page, on the same video that sample() measures. */
async function control(what, value) {
  const v = [...document.querySelectorAll("video")].filter((x) => x.videoWidth && !x.paused).sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  if (!v) return { error: "STOPPED" };
  if (what === "speed") { v.playbackRate = value; return {}; }
  if (what === "pip") {
    try {
      if (document.pictureInPictureElement === v) await document.exitPictureInPicture();
      else { v.disablePictureInPicture = false; await v.requestPictureInPicture(); }
      return {};
    } catch (e) { return { error: e.message }; }
  }
  const c = Object.assign(document.createElement("canvas"), { width: v.videoWidth, height: v.videoHeight });
  c.getContext("2d").drawImage(v, 0, 0);
  const time = v.currentTime;
  try { return { time, image: c.toDataURL("image/png") }; } catch { // the video comes from another site: photograph the tab instead
    const b = v.getBoundingClientRect();
    return { time, box: window === top && { x: b.x, y: b.y, w: b.width, h: b.height, dpr: devicePixelRatio } };
  }
}
async function tool(what, value) {
  if (!last) return null;
  const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [last.frame] }, func: control, args: [what, value ?? null] });
  if (r?.result?.error) toast(r.result.error === "STOPPED" ? T`Video ijro bo'lmayapti` : T`Kichik oyna ochilmadi: ${r.result.error}`);
  return r?.result;
}
async function shot() {
  const r = await tool("shot");
  if (!r || r.error) return;
  let image = r.image;
  if (!image) {
    const pic = await createImageBitmap(await (await fetch(await chrome.tabs.captureVisibleTab({ format: "png" }))).blob());
    const b = r.box || { x: 0, y: 0, w: pic.width, h: pic.height, dpr: 1 };
    const x = Math.max(0, b.x * b.dpr), y = Math.max(0, b.y * b.dpr);
    const c = Object.assign(document.createElement("canvas"), { width: Math.min(pic.width, (b.x + b.w) * b.dpr) - x, height: Math.min(pic.height, (b.y + b.h) * b.dpr) - y });
    c.getContext("2d").drawImage(pic, -x, -y);
    image = c.toDataURL("image/png");
  }
  await save(URL.createObjectURL(await (await fetch(image)).blob()), `${title()} ${m.fmtTime(r.time).replace(/:/g, ".")}.png`);
}
$("shot").onclick = () => shot().catch((e) => toast(e.message));
$("pip").onclick = () => tool("pip").catch((e) => toast(e.message));
$("speed").onchange = (e) => { tool("speed", Number(e.target.value)).catch((x) => toast(x.message)); e.target.blur(); };

// ---- start ----

/** Media that sits in the page markup and may never cross the network listener. */
function scan() {
  const abs = (s) => { try { return new URL(s, location.href).href; } catch { return ""; } };
  const roots = [document]; // players built as web components hide in shadow roots
  for (const r of roots) for (const e of r.querySelectorAll("*")) { const s = e instanceof HTMLElement && chrome.dom.openOrClosedShadowRoot(e); if (s) roots.push(s); }
  const all = (q) => roots.flatMap((r) => [...r.querySelectorAll(q)]);
  const subs = /^(subtitles|captions)$/;
  const tracks = all("track[src]").filter((e) => subs.test(e.kind));
  const media = tracks.map((e) => ({ url: abs(e.getAttribute("src")), kind: "sub", ext: "", lang: e.srclang, name: e.label, referer: location.href }));
  // Subtitles this page already fetched, for when it was open before the extension was. Not after an address change: they may be the last video's.
  if (performance.getEntriesByType("navigation")[0]?.name.split("#")[0] === location.href.split("#")[0]) media.push(...performance.getEntriesByType("resource").map((e) => ({ url: e.name, seen: true, referer: location.href })));
  const live = [];
  for (const v of all("video, audio")) for (const [i, t] of [...v.textTracks].entries()) {
    const el = tracks.find((e) => e.track === t);
    if (!subs.test(t.kind) || (el && /^https?:/.test(abs(el.getAttribute("src"))))) continue;
    if (el && t.mode === "disabled") t.mode = "hidden"; // makes the browser load it without showing it
    const cues = [...(t.cues || [])].filter((c) => c.text).map((c) => ({ start: c.startTime, end: c.endTime, text: c.text.replace(/<[^>]*>/g, "") }));
    const upTo = cues.at(-1)?.end;
    if (cues.length) live.push({ key: `t${i}:${t.language}:${t.label}`, lang: t.language, name: t.label || t.language || `CC ${i + 1}`, cues, upTo: v.duration > upTo * 1.25 ? upTo : 0 }); // some players add lines as they play
  }
  const links = all("video[src], video source[src], audio[src], audio source[src]").map((e) => abs(e.getAttribute("src")))
    .concat([...document.querySelectorAll('meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"]')].map((e) => abs(e.content)))
    .map((url) => ({ url, referer: location.href }));
  return { media: media.concat(links).filter((x) => /^https?:/.test(x.url)), live };
}
async function rescan() {
  const id = tab.id;
  const r = (await chrome.scripting.executeScript({ target: { tabId: id, allFrames: true }, func: scan }).catch(() => [])).map((x) => x.result).filter(Boolean);
  if (id !== tab?.id) return;
  const items = r.flatMap((x) => x.media).map(({ seen, ...x }) => ({ size: 0, ...m.classify(x.url), ...x, seen })).filter((x) => x.kind && (!x.seen || x.kind === "sub" || (MOBILE && x.kind !== "file"))).map(({ seen, ...x }) => x);
  if (items.length) await ask("addFound", { tabId: id, items });
  const next = r.flatMap((x) => x.live), count = (l) => l.map((t) => t.key + t.cues.length).join();
  if (count(next) !== count(live)) {
    live = next;
    if (view === "subs" && !preview && document.activeElement?.type !== "search") render();
  }
}

async function open() {
  const before = run;
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  // Some phone browsers open this window as a tab of its own: then the video is in the tab used before it.
  if (MOBILE && !/^https?:/.test(tab?.url)) tab = (await chrome.tabs.query({})).filter((t) => /^https?:/.test(t.url)).sort((a, b) => (b.lastAccessed || b.id) - (a.lastAccessed || a.id))[0] || tab;
  [settings, had] = await Promise.all([readSettings(), readHad()]);
  applyTheme();
  const state = await ask("state", { tabId: tab?.id });
  ({ found, jobs } = state);
  // The files are newer than the running worker: restart the extension once, and it opens this window again.
  if (state.build !== BUILD && localStorage.restarted !== BUILD && !jobs.some((j) => ["running", "post", "queued"].includes(j.state))) {
    localStorage.restarted = BUILD;
    await chrome.storage.local.set({ reopen: Date.now() });
    return chrome.runtime.reload();
  }
  if (settings.back === "image" && !picture) picture = (await chrome.storage.local.get("picture")).picture || "";
  applyTheme();
  trace.length = 0; last = null;
  const reads = lookAt().catch(() => false); // is it a manga?
  if (!/^https?:/.test(tab?.url)) { src = info = failure = null; loading = false; $("url").value = ""; $("live").hidden = true; return render(); }
  live = [];
  peeked.clear();
  meter(); // now, not a second later: its row pushes the tabs down
  if (run === before) load({ url: tab.url }, { auto: true }); // unless the user already entered a link
  findClips();
  rescan(); // what it finds comes back as a "found" message
  if (await reads && view === "video" && !last && !streams().length && run <= before + 1) show("manga");
  else if (view === "manga" || view === "pics") render();
}

$("address").onsubmit = (e) => {
  e.preventDefault();
  let url = $("url").value.trim();
  if (url && !/^https?:\/\//i.test(url)) url = "https://" + url;
  if (!URL.canParse(url)) return toast(T`Havola noto'g'ri. U https:// bilan boshlanadi.`);
  if (view === "manga" || view === "pics") { lookAt(url).catch((x) => toast(explainBook(x.message))); return render(); }
  load(src?.url === url ? src : { url }, { fresh: true, auto: url === tab?.url });
};
$("url").onpaste = (e) => {
  const urls = [...new Set(e.clipboardData.getData("text").match(/https?:\/\/[^\s<>"']+/g))];
  if (urls.length < 2) return;
  e.preventDefault();
  view = "jobs"; render();
  toast(T`${urls.length} ta havola navbatga qo'yilmoqda`);
  ask("batch", { urls }).catch((x) => toast(x.message));
};
$("url").onfocus = (e) => e.target.select();
$("source").onchange = (e) => { const f = found.find((x) => x.url === e.target.value); load(f ? asSource(f) : { url: tab.url }); };
$("item").onchange = (e) => { const n = Math.max(1, Math.min(info.count, Number(e.target.value) || 1)); load({ ...src, item: n }); };
$("thumb").onclick = () => save(info.thumbnail, `${title()}.jpg`);
/** New content slides in from the side it was called from, coming into focus like something seen through glass. */
function arrive(el, dx, dy = 0) {
  if (!document.documentElement.hasAttribute("data-still")) el.animate([{ opacity: 0, transform: `translate(${dx}px, ${dy}px)`, filter: "blur(7px)" }, { opacity: 1, transform: "none", filter: "blur(0)" }], { duration: 340, easing: "cubic-bezier(.2, .9, .25, 1)" });
}
/** Android's own typefaces, as far as this browser finds them by name. */
function phoneFonts() {
  const g = new OffscreenCanvas(1, 1).getContext("2d");
  const width = (f) => { g.font = `40px ${f}`; return g.measureText("Yuklab olish 123 mwi").width; };
  return ["Roboto", "Noto Serif", "Droid Sans Mono", "Cutive Mono", "Coming Soon", "Dancing Script", "Carrois Gothic SC", "Roboto Condensed"].filter((f) => width(`"${f}", serif`) !== width("serif") || width(`"${f}", monospace`) !== width("monospace"));
}
$("gear").onclick = async () => {
  const on = $("settings").hidden;
  $("settings").hidden = !on; $("work").hidden = on;
  $("gear").setAttribute("aria-expanded", on);
  if (!on) { render(); return arrive($("work"), 0, -14); }
  renderSettings();
  arrive($("settings"), 0, 22);
  if (!installed.length) {
    installed = MOBILE ? phoneFonts() : (await chrome.fontSettings?.getFontList() || []).map((f) => f.fontId).sort((a, b) => a.localeCompare(b));
    picture ||= (await chrome.storage.local.get("picture")).picture || "";
    renderSettings();
  }
};
/** Clicks and arrow keys for a row of tabs. */
function wire(nav, pick, body) {
  const tabs = [...nav.querySelectorAll("button")];
  for (const [i, b] of tabs.entries()) {
    b.onclick = () => {
      const from = tabs.findIndex((x) => x.ariaSelected === "true");
      body.scrollTop = 0;
      pick(b);
      if (from !== i) arrive(body, Math.sign(i - from) * 34);
    };
    b.onkeydown = (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { const n = tabs[(i + d + tabs.length) % tabs.length]; n.click(); n.focus(); } };
  }
  return tabbar(nav);
}
chrome.storage.onChanged.addListener((c) => { if (c.had) had = new Set(c.had.newValue); });
settleTabs = wire($("tabs"), (b) => { view = b.dataset.tab; render(); }, $("view"));
settleSettings = wire($("setNav"), (b) => { page = b.dataset.page; renderSettings(); }, $("setView"));

const image = (list) => [...(list || [])].find((f) => /^image\//.test(f.type));
document.addEventListener("paste", (e) => { const f = !$("settings").hidden && image(e.clipboardData.files); if (f) { e.preventDefault(); setPicture(f).catch((x) => toast(x.message)); } });
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => { e.preventDefault(); const f = image(e.dataTransfer.files); if (f) setPicture(f).then(() => { if ($("settings").hidden) $("gear").click(); }).catch((x) => toast(x.message)); });
// A pressed button glows from the point of the touch.
document.addEventListener("pointerdown", (e) => {
  const b = e.target.closest?.("button"), r = b?.getBoundingClientRect();
  if (r) { b.style.setProperty("--px", `${e.clientX - r.x}px`); b.style.setProperty("--py", `${e.clientY - r.y}px`); }
});

function listen() {
  const p = chrome.runtime.connect();
  p.onMessage.addListener((x) => {
    if (x.t === "jobs") { jobs = x.jobs; if (view === "jobs") render(); else count(); }
    if (x.t === "found" && x.tabId === tab?.id) {
      found = x.found;
      renderSources();
      glance();
      if (view === "subs" && !preview && document.activeElement?.type !== "search") render();
      if (failure && failure.fix !== "install" && src?.url === tab.url && streams().length) load(asSource(streams()[0], true));
    }
  });
  p.onDisconnect.addListener(() => setTimeout(listen, 500)); // the worker restarted
}
// Never fail in silence.
addEventListener("error", (e) => { if (!/ResizeObserver/.test(e.message)) toast(e.message); });
addEventListener("unhandledrejection", (e) => toast(String(e.reason?.message || e.reason)));
listen();
glass($("tabs"), $("foot"), $("setNav"));
new ResizeObserver(() => $("view").style.setProperty("--foot", `${$("foot").offsetHeight}px`)).observe($("foot"));
if (panel) {
  let wait;
  const again = () => { clearTimeout(wait); wait = setTimeout(open, 600); };
  chrome.tabs.onActivated.addListener(again);
  chrome.tabs.onUpdated.addListener((id, c) => { if (id === tab?.id && c.url) again(); });
}
matchMedia("(prefers-color-scheme: dark)").onchange = applyTheme;
if (MOBILE) document.addEventListener("visibilitychange", async () => { // back from the page: it may be another one now
  if (document.hidden || !settings) return;
  const was = tab?.url;
  const all = (await chrome.tabs.query({})).filter((t) => /^https?:/.test(t.url)).sort((a, b) => (b.lastAccessed || b.id) - (a.lastAccessed || a.id));
  if (all[0] && all[0].url !== was) open().catch((e) => toast(e.message));
});
open().catch((e) => toast(e.message));
setInterval(meter, 1000);
setInterval(() => { if (view === "subs" && !preview && /^https?:/.test(tab?.url)) rescan(); }, 2500); // subtitles switched on while the popup is open
