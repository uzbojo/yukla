// Service worker: watches the network for media and subtitles, talks to the native helper, runs the download queue.
import { T, K, uiLang } from "./i18n.js";
import { BUILD, MOBILE, readSettings as settings } from "./settings.js";
import { gather, step, press, rest, grab } from "./gather.js";
import { addHad } from "./had.js";
import { classify, dedupeKey, bestSpec, explain, nextWay, streams } from "./media.js";

const HOST = "uz.yukla.helper";
const PARALLEL = 3;
const HISTORY = 100;
// ---- detected media, per tab ----

let found = {}; // tabId -> [{url, kind, ext, size, referer, origin}]
const headers = new Map(); // requestId -> {referer, origin}
const foundReady = chrome.storage.session.get("found").then((r) => { found = { ...r.found, ...found }; });

function saveFound(tabId) {
  chrome.storage.session.set({ found });
  const n = (found[tabId] || []).length;
  chrome.action.setBadgeText?.({ tabId, text: n ? String(n) : "" })?.catch(() => {}); // tab may be closed already
  tell({ t: "found", tabId, found: found[tabId] || [] });
}

async function addFound(tabId, item) {
  await foundReady;
  const list = (found[tabId] ||= []);
  const key = dedupeKey(item.url);
  const old = list.find((x) => dedupeKey(x.url) === key);
  if (old) {
    const stale = old.stale;
    delete old.stale; // requested again, so it belongs to what is on screen now
    if (!stale && (!item.name || old.name)) return;
    Object.assign(old, { name: item.name || old.name, lang: item.lang || old.lang });
    return saveFound(tabId);
  }
  // The first stream of the next video retires the last one; a new subtitle retires only old subtitles.
  const keep = list.filter((x) => !x.stale || (item.kind === "sub" && x.kind !== "sub"));
  if (keep.length < list.length) list.splice(0, list.length, ...keep);
  if (list.length >= 60) return;
  list.push({ ...item, at: Date.now() });
  saveFound(tabId);
}

/** The address changed without a page load: maybe the next video, maybe the same page tidying its address (Coursera). */
async function ageFound(tabId, url) {
  await foundReady;
  if (!found[tabId]) return;
  if (/\.youtube\.com$/.test(new URL(url).hostname)) return clearFound(tabId); // the page itself holds the new data
  for (const x of found[tabId]) if (Date.now() - x.at > 5000) x.stale = true;
  chrome.storage.session.set({ found });
}

async function clearFound(tabId) {
  await foundReady;
  if (!found[tabId]) return;
  delete found[tabId];
  saveFound(tabId);
}

const TYPES = ["media", "xmlhttprequest", "object", "other", "main_frame", "sub_frame"];
chrome.webRequest.onSendHeaders.addListener((d) => {
  if (d.tabId < 0) return;
  const get = (n) => d.requestHeaders?.find((h) => h.name.toLowerCase() === n)?.value || "";
  headers.set(d.requestId, { referer: get("referer"), origin: get("origin") });
}, { urls: ["<all_urls>"], types: TYPES }, ["requestHeaders", "extraHeaders"]);
chrome.webRequest.onErrorOccurred.addListener((d) => { headers.delete(d.requestId); }, { urls: ["<all_urls>"], types: TYPES });
chrome.webRequest.onResponseStarted.addListener((d) => {
  const sent = headers.get(d.requestId);
  headers.delete(d.requestId);
  if (d.tabId < 0 || d.statusCode >= 300) return;
  const get = (n) => d.responseHeaders?.find((h) => h.name.toLowerCase() === n)?.value || "";
  const size = Number(get("content-range").split("/")[1]) || Number(get("content-length")) || 0;
  const hit = classify(d.url, get("content-type"), size);
  if (hit) addFound(d.tabId, { ...hit, url: d.url, size, referer: sent?.referer || "", origin: sent?.origin || "" });
}, { urls: ["<all_urls>"], types: TYPES }, ["responseHeaders"]);

chrome.webNavigation?.onCommitted.addListener((d) => { if (d.frameId === 0) clearFound(d.tabId); });
// Single-page sites change video without a page load.
chrome.webNavigation?.onHistoryStateUpdated.addListener((d) => { if (d.frameId === 0) ageFound(d.tabId, d.url); });
chrome.tabs.onRemoved.addListener(clearFound);
chrome.action.setBadgeBackgroundColor?.({ color: "#FF9000" });
chrome.action.setBadgeTextColor?.({ color: "#0E0E0E" });

// ---- native helper ----

let port = null;
let connecting = null, engineUp;
/** The phone's helper is a page of the extension: hidden where the browser can do that, otherwise a tab in the background. */
async function engine() {
  const up = new Promise((ok, no) => { engineUp = ok; setTimeout(() => no(new Error("Native host has exited.")), 20000); });
  up.catch(() => {});
  chrome.declarativeNetRequest?.getSessionRules().then((old) => chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: old.map((r) => r.id) })).catch(() => {});
  await chrome.offscreen?.closeDocument().catch(() => {}); // left by a worker that was stopped
  try { await chrome.offscreen.createDocument({ url: "engine.html", reasons: ["BLOBS", "WORKERS"], justification: "Joins the pieces of a download into one file" }); } catch { await chrome.tabs.create({ url: chrome.runtime.getURL("engine.html"), active: false }); }
  return up;
}
let seq = 0;
let idle;
const calls = new Map(); // id -> {resolve, reject, onEvent, text}

async function helper(cmd, data = {}, onEvent, id = `${Date.now()}-${++seq}`) {
  clearTimeout(idle);
  const line = port || (MOBILE ? await (connecting ||= engine().finally(() => { connecting = null; })) : chrome.runtime.connectNative(HOST));
  return new Promise((resolve, reject) => {
    if (port !== line) {
      port = line;
      port.onMessage.addListener(onHelper);
      port.onDisconnect.addListener(() => {
        const message = chrome.runtime.lastError?.message || "Native host has exited.";
        port = null;
        for (const c of calls.values()) c.reject(new Error(message));
        calls.clear();
      });
    }
    calls.set(id, { resolve, reject, onEvent, text: "" });
    port.postMessage({ ...data, id, cmd });
  });
}

function onHelper(m) {
  const c = calls.get(m.id);
  if (!c) return;
  if (m.part !== undefined) { c.text += m.part; return; }
  if (m.event) { c.onEvent?.(m); return; }
  calls.delete(m.id);
  if (m.ok) c.resolve(c.text ? { ...m, text: c.text } : m);
  else c.reject(new Error(m.error));
  // An open port keeps this worker alive, so let go of it when nothing runs.
  if (!calls.size) idle = setTimeout(() => { if (MOBILE && books.size) return; port?.disconnect(); port = null; }, 60000); // on phones the same page also makes the books
}

// ---- chapters and pictures, see book.js ----

const books = new Map(); // job id -> {resolve, reject, onEvent}
let bookPort = null, bookUp, bookIdle;
async function bookPage() {
  clearTimeout(bookIdle);
  if (bookPort) return bookPort;
  const up = new Promise((ok, no) => { bookUp = ok; setTimeout(() => no(new Error("The page for books did not start")), 20000); });
  up.catch(() => {});
  if (MOBILE) { await helper("hello"); return bookPort || up; }
  await chrome.offscreen.closeDocument().catch(() => {}); // left by a worker that was stopped
  await chrome.offscreen.createDocument({ url: "book.html", reasons: ["DOM_PARSER", "BLOBS"], justification: "Reads the pages of a chapter and packs them into one file" });
  return up;
}
function onBook(p) {
  bookPort = p;
  p.onMessage.addListener((m) => {
    const b = books.get(m.id);
    if (!b) return;
    if (m.event) return b.onEvent(m);
    books.delete(m.id);
    if (m.ok) b.resolve(m.result); else b.reject(Object.assign(new Error(m.error), { last: m.result }));
    if (books.size) return;
    if (MOBILE) helper("hello").catch(() => {}); // starts its idle time again
    else bookIdle = setTimeout(() => chrome.offscreen.closeDocument().catch(() => {}), 60000);
  });
  p.onDisconnect.addListener(() => { if (bookPort === p) bookPort = null; for (const b of books.values()) b.reject(new Error("CLOSED")); books.clear(); });
  bookUp?.(p);
}
async function makeBook(job) {
  const p = await bookPage(), { ui } = await settings();
  const r = await new Promise((resolve, reject) => {
    books.set(job.id, { resolve, reject, onEvent: (e) => {
      if (e.event === "had") return addHad(e.urls);
      if (e.event === "chapter") { if (!e.short) addHad([e.url]); job.book.chapters = job.book.chapters.filter((c) => c.url !== e.url); return changed(); } // trying again goes on from here
      if (e.event !== "book") return;
      const per = 1 / e.chapters;
      Object.assign(job, { state: e.post ? "post" : "running", at: { chapter: e.chapter, chapters: e.chapters, page: e.page, pages: e.pages }, frag: ((e.chapter - 1) * per + (e.pages ? (e.page / e.pages) * per : 0)) * 1000, frags: 1000, done: e.done ?? job.done, speed: e.speed ?? job.speed });
      changed();
    } });
    p.postMessage({ cmd: "start", id: job.id, book: job.book, lang: uiLang(ui, chrome.i18n.getUILanguage()) });
  });
  delete job.book.chapters; // a finished job keeps only its name
  return r;
}
const inPage = { gather, step, press, rest, grab };
const visits = new Map(); // job id -> tab in a window of its own
const cameFrom = new Map(); // job id -> on phones, the tab the user was on
const toFront = (t) => Promise.all([MOBILE && chrome.tabs.update(t.id, { active: true }), chrome.windows?.update(t.windowId, { focused: true })]).catch(() => {});
const CHECKING = /just a moment|attention required|один момент|bir daqiqa|checking your browser|verify(ing)? you are|are you (a )?(human|robot)|ddos-guard/i;

/** The browser saves into its own folder. When the user chose another one, the helper moves the file there. */
async function toFolder(path, name) {
  const { folder } = await settings();
  if (MOBILE || !folder) return path;
  return helper("move", { path, folder, name }).then((r) => r.path, () => path); // an older helper cannot: then it stays
}

async function siteCookies(url) {
  const host = new URL(url).hostname;
  const site = /^[\d.]+$|:/.test(host) ? host : host.split(".").slice(/\.(co|com|org|net|gov|ac)\.\w\w$/.test(host) ? -3 : -2).join(".");
  return (await chrome.cookies.getAll({ domain: site })).map((c) => ({
    domain: c.domain, path: c.path, secure: c.secure, expires: Math.round(c.expirationDate || 0), name: c.name, value: c.value,
  }));
}

/** Request fields the helper needs to reach the source the way the browser did. */
async function access(src) {
  const out = { url: src.url, item: src.item || 1 };
  if (src.referer) out.referer = src.referer;
  if (src.origin && src.origin !== "null") out.origin = src.origin;
  if (src.stream || src.cookies) out.ua = navigator.userAgent;
  if (src.cookies) out.cookies = [...await siteCookies(src.url), ...(src.referer ? await siteCookies(src.referer) : [])];
  return out;
}

const YOUTUBE = /^https:\/\/((www|m|music)\.)?(youtube\.com|youtu\.be)\//;
const probes = new Map(); // key -> {at, promise}
function probe(src, fresh) {
  const key = JSON.stringify([src.url, src.item || 1, !!src.cookies]);
  const hit = probes.get(key);
  if (hit && !fresh && Date.now() - hit.at < 600000) return hit.promise;
  const ask = (s) => access(s).then((a) => helper("probe", a));
  const promise = ask(src).catch(async (e) => {
    const way = nextWay(e.message, { src, opts: {}, tries: 2 }, { session: (await settings()).session });
    if (way === "session") return ask({ ...src, cookies: true });
    throw e;
  });
  probes.set(key, { at: Date.now(), promise });
  promise.catch(() => probes.delete(key));
  if (probes.size > 30) probes.delete(probes.keys().next().value);
  return promise;
}

// ---- download queue ----

let jobs = [];
const jobsReady = chrome.storage.local.get("jobs").then((r) => {
  jobs = r.jobs || [];
  for (const j of jobs) if (["running", "queued", "post"].includes(j.state)) { j.state = "error"; j.error = K`Brauzer yopilgani uchun to'xtadi. Qayta urinsangiz, qolgan joyidan davom etadi.`; }
});

let saving;
function changed(now) {
  tell({ t: "jobs", jobs });
  if (now) { clearTimeout(saving); saving = null; chrome.storage.local.set({ jobs }); }
  else saving ||= setTimeout(() => { saving = null; chrome.storage.local.set({ jobs }); }, 3000);
}

/** req: {src, label, title, thumbnail, opts}. opts go to the helper as they are. */
async function enqueue(...reqs) {
  await jobsReady;
  const ids = reqs.map(put);
  const old = jobs.filter((j) => !["running", "queued", "post"].includes(j.state)).slice(HISTORY);
  jobs = jobs.filter((j) => !old.includes(j));
  changed(true);
  pump();
  return ids[0];
}
function put(req) {
  const job = { id: crypto.randomUUID(), at: Date.now(), state: "queued", ...req };
  // Lessons are often all called "Introduction": without a number the second would be taken for the first, already saved.
  const o = job.opts, where = (j) => j.page || j.src.url;
  if (o.title) {
    const base = o.title, taken = (t) => jobs.some((j) => j.opts.title === t && j.opts.tag === o.tag && j.opts.container === o.container && where(j) !== where(job));
    for (let n = 2; taken(o.title); n++) o.title = `${base} (${n})`;
  }
  jobs.unshift(job);
  return job.id;
}

let lanes = PARALLEL; // a speed limit is meant for everything together, so then one at a time
const countLanes = async () => { lanes = !MOBILE && (await settings()).rate !== "0" ? 1 : PARALLEL; };
countLanes();

function pump() {
  const active = jobs.filter((j) => j.state === "running" || j.state === "post").length;
  let reading = jobs.some((j) => j.book?.kind === "manga" && (j.state === "running" || j.state === "post"));
  let capturing = jobs.some((j) => j.capture && (j.state === "running" || j.state === "post"));
  const next = jobs.filter((j) => j.state === "queued").reverse().filter((j) => !j.capture || (!capturing && (capturing = true))) // one player at a time
    .filter((j) => j.book?.kind !== "manga" || (!reading && (reading = true))); // and one series, not to press the site
  next.slice(0, Math.max(0, lanes - active)).forEach(run);
}

async function run(job) {
  Object.assign(job, { state: "running", done: 0, total: 0, frags: 0, speed: 0, eta: 0, error: "", raw: "", stop: false });
  changed(true);
  try {
    const s = await settings();
    let base;
    // On a phone the page's own stream or player is the way in; only without them is the page's text searched.
    if (MOBILE && !job.capture && !job.src.stream && job.fallback && (YOUTUBE.test(job.src.url) || streams(found[job.tabId] || []).length)) throw new Error("Unsupported URL");
    const r = job.book ? await makeBook(job) : job.capture ? await capture(job, s) : await helper("download", { ...await access(job.src), folder: s.folder, metadata: s.metadata, rate: s.rate, author: s.author, sponsor: s.sponsor, ...job.opts }, (e) => {
      if (e.event === "title") job.title ||= e.title;
      else if (e.event === "post") job.state = "post";
      else {
        // Parallel segments make yt-dlp's own speed and ETA jump around, so average them here.
        if (e.frags && base?.frags === e.frags && e.frag > base.frag) {
          const sec = (Date.now() - base.at) / 1000;
          e.speed = (e.done - base.done) / sec;
          e.eta = ((e.frags - e.frag) * sec) / (e.frag - base.frag);
        } else if (e.frags) { base = { at: Date.now(), frag: e.frag, frags: e.frags, done: e.done }; e.speed = e.eta = 0; }
        Object.assign(job, { state: "running", done: e.done, total: e.total, speed: e.speed, eta: e.eta, audio: e.audio, frag: e.frag, frags: e.frags });
      }
      changed();
    }, job.id);
    Object.assign(job, { state: "done", file: r.file, files: r.files, size: r.size, warning: r.warning, download: r.download });
    if (!r.file) Object.assign(job, { state: "error", raw: "No output file" });
    else {
      if (!job.book && !job.opts.playlist && !job.opts.from && !job.opts.to && !(job.src.item > 1)) addHad([job.fallback ? job.page : job.src.url]);
      if (!job.quiet) notify(job.title || "Video", T`Yuklab olindi`);
      else if (!jobs.some((j) => j.quiet && ["queued", "running", "post"].includes(j.state) && j !== job)) notify("Yukla", T`Ro'yxatdagi videolar yuklab olindi`);
    }
  } catch (e) {
    if (e.message === "CANCELLED") job.state = "cancelled";
    else if (!job.book && await another(job, e.message)) job.state = job.stop ? "cancelled" : "queued";
    else { Object.assign(job, { state: "error", raw: e.message }); if (!job.quiet) notify(job.title || job.src.url, T`Yuklab bo'lmadi.`); }
  }
  changed(true);
  pump();
}

/** Jobs from a list have no tab yet, and Chrome throws at once for a wrong id instead of rejecting. */
const tabOf = async (job) => (job.tabId === undefined ? null : chrome.tabs.get(job.tabId).catch(() => null));

/** Set the job up for its next way of getting the video. False when there is none left. */
async function another(job, raw) {
  const s = await settings();
  const tab = job.fallback && await tabOf(job);
  const here = tab?.url === job.page;
  const stream = here && streams(found[job.tabId] || [])[0];
  const way = nextWay(raw, job, { session: s.session, stream, cuts: MOBILE });
  if (!way) return false;
  if (way === "nosubs") { delete job.opts.subLang; job.note = K`Subtitr olinmadi, video subtitrsiz yuklanmoqda.`; }
  if (way === "again") { job.tries = (job.tries || 0) + 1; job.note = K`Aloqa uzildi, davom ettirilmoqda.`; await new Promise((r) => setTimeout(r, 4000)); }
  if (way === "session") { job.src = { ...job.src, cookies: true }; job.note = K`Brauzer sessiyasi bilan olinmoqda.`; }
  if (way === "stream") {
    const { subLang, subAuto, ...opts } = job.opts;
    job.src = { url: stream.url, referer: stream.referer || job.page, origin: stream.origin, stream: true };
    job.opts = { ...opts, title: opts.title || job.title, format: opts.audioOnly ? "ba/b" : bestSpec(job.height || s.limit, opts.container) };
    if (!MOBILE) job.note = K`Sayt rad etdi, sahifadagi oqimdan olinmoqda.`;
  }
  if (way === "player") { job.capture = true; job.opts = { ...job.opts, title: job.opts.title || job.title, ...(job.opts.audioOnly ? {} : { tag: job.height ? `${job.height}p` : "" }) }; job.note = MOBILE ? K`Sahifadagi pleyerdan olinmoqda. Sahifani yopmang.` : K`Sayt rad etdi, sahifadagi pleyerdan olinmoqda. Sahifani yopmang.`; }
  return true;
}

// ---- capture: collect what the page's own player loads ----

const lines = new Map(); // job id -> port of the page being captured
async function capture(job, s) {
  if (MOBILE) await helper("hello"); // the engine must be up before the page starts sending
  const result = helper("record", { folder: s.folder, ...job.opts }, undefined, job.id);
  const fail = (reason) => helper("cancel", { target: job.id, reason }).catch(() => {});
  let late, opened = 0;
  const closed = (id) => { if (id === job.tabId) fail("CLOSED"); };
  try {
    let tab = await tabOf(job);
    const page = job.page || job.src.url;
    if (tab?.url !== page) {
      tab = await chrome.tabs.create({ url: page });
      job.tabId = tab.id;
      if (job.own) opened = tab.id; // opened for a list: it goes when its video is done
      await new Promise((ok) => {
        const done = (id, c) => { if (id === tab.id && c.status === "complete") { chrome.tabs.onUpdated.removeListener(done); ok(); } };
        chrome.tabs.onUpdated.addListener(done);
        setTimeout(ok, 30000);
      });
    }
    chrome.tabs.onRemoved.addListener(closed);
    await chrome.scripting.executeScript({ target: { tabId: job.tabId, allFrames: true }, args: [{ at: Date.now(), height: job.height, mobile: MOBILE, note: T`Yukla videoni yig'moqda. Sahifani yopmang.` }],
      func: (c) => { try { sessionStorage.setItem("yukla-capture", JSON.stringify(c)); } catch { /* sandboxed frame */ } } });
    if (MOBILE) await chrome.tabs.update(job.tabId, { active: true }); // phones stop a player nobody sees
    await chrome.tabs.reload(job.tabId);
    late = setTimeout(() => { if (!lines.has(job.id)) fail("NOPLAYER"); }, 75000);
  } catch (e) { fail(e.message); }
  try { return await result; } finally {
    clearTimeout(late);
    chrome.tabs.onRemoved.removeListener(closed);
    lines.get(job.id)?.disconnect();
    lines.delete(job.id);
    if (opened) chrome.tabs.remove(opened).catch(() => {});
  }
}

function onCapture(p) {
  const job = jobs.find((j) => j.capture && j.state === "running" && j.tabId === p.sender.tab?.id);
  if (!job || lines.has(job.id)) return p.disconnect();
  lines.set(job.id, p);
  let ended = false;
  const start = Date.now();
  job.done = 0;
  p.onMessage.addListener((m) => {
    if (!port || ended) return;
    if (m.t === "data") { job.done += m.data.length * 0.75; port.postMessage({ cmd: "recData", target: job.id, track: m.track, data: m.data }); }
    else if (m.t === "progress" && m.duration > 0) {
      const part = Math.min(1, m.at / m.duration), sec = (Date.now() - start) / 1000;
      Object.assign(job, { frag: part * 1000, frags: 1000, speed: job.done / sec, eta: part > 0.02 ? (sec * (1 - part)) / part : 0 });
      changed();
    } else if (m.t === "end") {
      ended = true;
      job.state = "post";
      changed();
      helper("recEnd", { target: job.id, video: m.video, audio: m.audio, duration: m.duration }).catch(() => {});
    } else if (m.t === "fail") { ended = true; helper("cancel", { target: job.id, reason: m.error }).catch(() => {}); }
  });
  p.onDisconnect.addListener(() => { if (!ended && lines.get(job.id) === p) helper("cancel", { target: job.id, reason: "CLOSED" }).catch(() => {}); });
}

function notify(title, message) {
  chrome.notifications?.create({ type: "basic", iconUrl: "icons/128.png", title, message });
}

const best = async (...a) => enqueue(await order(...a));
async function order(src, title, tab, { audio, container, ...more } = {}) {
  const s = await settings();
  container ||= s.favVideo[0];
  const here = tab && tab.url === src.url ? { fallback: true, page: tab.url, tabId: tab.id, height: Number(s.limit) } : {};
  if (MOBILE) more = { ...more, want: { limit: Number(s.limit) }, title };
  return { src, title, label: audio ? `Audio${container === "best" ? "" : `, ${container.toUpperCase()}`}` : Number(s.limit) ? T`${s.limit}p gacha` : T`Eng yuqori sifat`, ...here, opts: { format: audio ? "ba/b" : bestSpec(s.limit, container), container, ...(audio ? { audioOnly: true } : {}), ...more } };
}

// ---- messages from the popup ----

/** Pictures to save. book: see Work in book.js. */
const enqueueBook = ({ book, title, label }) => enqueue({ src: { url: book.page }, title, label, opts: {}, book: { ...book, total: book.chapters.length } });

const popups = new Set();
function tell(m) { for (const p of popups) p.postMessage(m); }
chrome.runtime.onConnect.addListener((p) => {
  if (p.name === "capture") return onCapture(p);
  if (p.name === "engine") return engineUp?.(p);
  if (p.name === "book") return onBook(p);
  popups.add(p); p.onDisconnect.addListener(() => popups.delete(p)); });

let ruling = Promise.resolve(); // changes to the rules follow each other
const actions = {
  async state({ tabId }) {
    await Promise.all([foundReady, jobsReady]);
    return { found: found[tabId] || [], jobs, build: BUILD };
  },
  hello: () => helper("hello"),
  probe: ({ src, fresh }) => probe(src, fresh),
  subs: async ({ src, lang, auto }) => helper("subs", { ...await access(src), lang, auto }),
  download: ({ req }) => enqueue(req),
  book: enqueueBook,
  /** Open a page in a small window. Resolves with its tab once the page is there. */
  async visit({ id, url }) {
    const job = jobs.find((j) => j.id === id);
    let tab = visits.has(id) ? await chrome.tabs.get(visits.get(id)).catch(() => null) : null;
    if (tab) await chrome.tabs.update(tab.id, { url });
    else {
      if (MOBILE) cameFrom.set(id, (await chrome.tabs.query({ active: true }))[0]?.id);
      tab = chrome.windows?.create && !MOBILE ? (await chrome.windows.create({ url, type: "popup", width: 900, height: 1000 })).tabs[0] : await chrome.tabs.create({ url });
      visits.set(id, tab.id);
      chrome.tabs.update(tab.id, { muted: true }).catch(() => {});
    }
    if (job) { job.note = MOBILE ? K`Sahifalar yangi varaqda o'qilmoqda. Tugaguncha o'sha varaqda turing.` : K`Sahifalar kichik oynada o'qilmoqda. Uni yopmang va ustini to'liq berkitmang.`; changed(); }
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    await wait(400);
    for (let i = 0, asked = false; i < 600; i++) {
      tab = await chrome.tabs.get(tab.id).catch(() => { throw new Error("CLOSED"); });
      const check = CHECKING.test(tab.title || "");
      if (check && !asked) { // only the person can answer this
        asked = true;
        toFront(tab);
        if (job) { job.note = K`Sayt robot emasligingizni tekshirmoqda. Ochilgan sahifada tekshiruvdan o'ting, yuklash o'zi davom etadi.`; changed(); }
      }
      if (!check && (tab.status === "complete" || i > 100)) { await wait(asked ? 1500 : 600); return tab.id; }
      await wait(300);
    }
    throw new Error("CHECK");
  },
  front: async ({ tabId }) => toFront(await chrome.tabs.get(tabId)),
  async leave({ id }) {
    const t = visits.get(id), back = cameFrom.get(id);
    visits.delete(id); cameFrom.delete(id);
    if (!t) return;
    if (back && (await chrome.tabs.get(t).catch(() => null))?.active) await chrome.tabs.update(back, { active: true }).catch(() => {});
    await chrome.tabs.remove(t).catch(() => {});
  },
  async inPage({ tabId, frame, name, args }) {
    const r = await chrome.scripting.executeScript({ target: frame === undefined ? { tabId, allFrames: true } : { tabId, frameIds: [frame] }, func: inPage[name], args });
    return frame === undefined ? r.map((x) => ({ frameId: x.frameId, result: x.result })) : r[0]?.result;
  },
  async cancel({ id }) {
    const j = jobs.find((x) => x.id === id);
    if (j?.state === "queued") { j.state = "cancelled"; changed(true); }
    else if (j?.book) { j.stop = true; bookPort?.postMessage({ cmd: "cancel", id }); }
    else if (j) { j.stop = true; await helper("cancel", { target: id }); }
  },
  async retry({ id, cookies }) {
    const j = jobs.find((x) => x.id === id);
    if (!j) return;
    if (cookies) j.src.cookies = true;
    Object.assign(j, { state: "queued", tries: 0, note: "" });
    changed(true);
    pump();
  },
  /** Many videos at once: addresses the user pasted, or items ticked in a list. */
  async batch({ urls = [], items = urls.map((url) => ({ url, title: "" })), container, audio }) {
    const list = await Promise.all(items.slice(0, 500).map(async ({ url, title }) => ({ ...await order({ url }, title, null, { named: !title || items.filter((x) => x.title === title).length > 1, container, audio }), quiet: items.length > 3,
      // A phone may have to play the video in a tab of its own, see another().
      ...(MOBILE ? { own: true, fallback: true, page: url, height: audio ? 144 : Number((await settings()).limit) } : {}) })));
    await enqueue(...list);
  },
  clearJobs() { jobs = jobs.filter((j) => ["running", "queued", "post"].includes(j.state)); changed(true); },
  open: ({ path, download }) => helper("open", { path }).catch((e) => { if (!download || /^FILE_MISSING/.test(e.message)) throw e; chrome.downloads.show(download); }),
  reveal: ({ path, download }) => helper("reveal", { path }).catch((e) => { if (!download || /^FILE_MISSING/.test(e.message)) throw e; chrome.downloads.show(download); }),
  pickFolder: async () => helper("pickFolder", { folder: (await settings()).folder, title: T`Saqlash papkasi` }),
  update: () => helper("update"),
  /** For net.js: ask this server with the page's address as the referer. */
  pretend: ({ host, referer, origin }) => (ruling = ruling.catch(() => {}).then(async () => {
    const old = await chrome.declarativeNetRequest.getSessionRules(), id = old.find((r) => r.condition.requestDomains[0] === host)?.id || Math.max(0, ...old.map((r) => r.id)) + 1;
    return chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id], addRules: [{ id,
    action: { type: "modifyHeaders", requestHeaders: [{ header: "referer", operation: "set", value: referer }, /^https?:/.test(origin) ? { header: "origin", operation: "set", value: origin } : { header: "origin", operation: "remove" }] },
    condition: { requestDomains: [host], initiatorDomains: [chrome.runtime.id], resourceTypes: ["xmlhttprequest", "image"] } }] });
  })),
  /** Save a finished file and wait until the browser has it. undefined when it has no downloads API. */
  async save({ url, name }) {
    if (!chrome.downloads?.download) return undefined;
    const id = await chrome.downloads.download({ url, filename: name });
    for (let gone = 0, n = 0; id !== undefined; n++) {
      const [d] = await chrome.downloads.search({ id });
      if (d?.state === "complete") return { id, path: await toFolder(d.filename, name) };
      if (d?.state === "interrupted") throw new Error(d.error);
      if (!d && ++gone > 5) return { id, unsure: true };
      await new Promise((r) => setTimeout(r, n < 20 ? 60 : 500));
    }
  },
  addFound: ({ tabId, items }) => Promise.all(items.map((i) => addFound(tabId, i))),
};

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (sender.id === chrome.runtime.id && m.t === "pageBest" && sender.tab) { // the button over a video, see button.js
    const url = /^https?:/.test(m.post) ? m.post : sender.tab.url;
    settings().then((s) => s.button && best({ url }, url === sender.tab.url ? sender.tab.title : "", sender.tab));
    return;
  }
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL("")) || !Object.hasOwn(actions, m.t)) return;
  Promise.resolve().then(() => actions[m.t](m)).then((data) => reply({ data }), (e) => reply({ error: e.message }));
  return true;
});

// ---- shortcuts, context menu ----

/** Runs of f follow each other: two at once would both add what only one may add. */
const inTurn = (f) => { let last = Promise.resolve(); return () => (last = last.then(f, f)); };
const menu = inTurn(async () => {
  if (!chrome.contextMenus) return;
  await settings(); // sets the language
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({ id: "pic", title: T`Rasmni asl sifatda yuklash`, contexts: ["image"] });
  chrome.contextMenus.create({ id: "best", title: T`Eng yuqori sifatda yuklash`, contexts: ["page", "link", "video", "audio"], documentUrlPatterns: ["http://*/*", "https://*/*"] });
});
chrome.runtime.onInstalled.addListener(async () => {
  const old = await chrome.storage.local.get(["settings", "jobs"]);
  // Marks a new user. One with downloads but no settings comes from 1.3, see settings().
  if (!old.settings) await chrome.storage.local.set({ settings: old.jobs ? { folder: "" } : { ui: "auto" } });
  await menu();
  pageButton();
});
chrome.contextMenus?.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "pic") return settings().then(() => enqueueBook({ title: tab?.title || T`Rasm`, label: T`Rasm`, book: { kind: "pics", series: tab?.title || T`Rasm`, folder: T`Rasmlar`, format: "files", as: "orig", page: info.pageUrl, tabId: tab?.id, chapters: [{ n: null, name: "", pages: [{ url: info.srcUrl, more: [], frame: info.frameId }] }] } }));
  const direct = /^https?:/.test(info.srcUrl || "") ? info.srcUrl : "";
  best({ url: info.linkUrl || direct || info.pageUrl, ...(direct && !info.linkUrl ? { referer: info.pageUrl, stream: true } : {}) }, info.linkUrl ? info.linkUrl : tab?.title, tab);
});
chrome.commands?.onCommand.addListener((c, tab) => { if (c === "best" && /^https?:/.test(tab?.url)) best({ url: tab.url }, tab.title, tab); });

const pageButton = inTurn(async () => {
  const { button } = await settings();
  const on = (await chrome.scripting.getRegisteredContentScripts({ ids: ["button"] })).length > 0;
  if (button && !on) await chrome.scripting.registerContentScripts([{ id: "button", js: ["button.js"], matches: ["http://*/*", "https://*/*"], allFrames: true, runAt: "document_idle" }]);
  if (!button && on) await chrome.scripting.unregisterContentScripts({ ids: ["button"] });
});
async function applyPanel() {
  if (!chrome.sidePanel) return;
  const { panel } = await settings();
  await chrome.action.setPopup({ popup: panel ? "" : "popup.html" });
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: panel });
}
applyPanel();
// The popup restarted the extension to finish an update, see open() in popup.js.
chrome.storage.local.get("reopen").then(async (r) => {
  if (!r.reopen) return;
  await chrome.storage.local.remove("reopen");
  if (Date.now() - r.reopen < 15000) await chrome.action.openPopup?.().catch(() => {}); // no focused window
});
chrome.storage.onChanged.addListener((c) => {
  const was = c.settings?.oldValue, now = c.settings?.newValue;
  if (!now) return;
  applyPanel();
  countLanes().then(pump);
  if (was?.button !== now.button) pageButton();
  if (was?.ui !== now.ui) menu();
});
