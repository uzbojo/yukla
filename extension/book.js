// Downloads chapters and sets of pictures and packs them. Runs in a page of the extension (book.html, on phones engine.html),
// because the service worker has no DOM to read pages with. background.js starts the work and saves the files.
import { ask, sleep, get, refused } from "./net.js";
import { gather } from "./gather.js";
import { bigger, chapterName, chapterPages, deep, fileName, pad, pagesOf } from "./manga.js";
import { Epub, Pdf, Zip, comicInfo, redraw, sniff } from "./pack.js";
import { T, setLang } from "./i18n.js";

const MIME = { cbz: "application/vnd.comicbook+zip", zip: "application/zip", pdf: "application/pdf", epub: "application/epub+zip", jpg: "image/jpeg", png: "image/png", webp: "image/webp", avif: "image/avif", gif: "image/gif", svg: "image/svg+xml" };
const works = new Map(); // job id -> AbortController

/** Run over a list, a few at a time, in order of the list. */
async function pool(list, n, f) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (next < list.length) { const i = next++; await f(list[i], i); } }));
}
const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
/** For browsers that cannot save into folders. A page is called only 001.jpg, so it takes the name of its folder along. */
const flat = (name) => { const [file, dir] = name.split("/").reverse(); return dir && /^\d+[ .]/.test(file) ? `${dir} ${file}` : file; };
async function area(bytes) {
  try { const p = await createImageBitmap(new Blob([bytes])), a = p.width * p.height; p.close(); return a; } catch { return 0; }
}

class Work {
  constructor(id, book, signal) { Object.assign(this, { id, book, signal, trust: new Map(), tab: 0, bytes: 0, start: Date.now() }); this.net = this.lines(); }
  send(x) { port.postMessage({ id: this.id, ...x }); }
  src(referer) { return { referer: referer || this.book.page }; }

  /** Ask again when the server is busy or the line broke. */
  async patient(f) {
    for (let tries = 0; ;) try { return await f(); } catch (e) {
      if (this.signal.aborted || refused(e) || e.message === "NOTIMAGE" || ++tries > 4) throw e;
      await sleep(Math.min(60, e.wait || 2 ** tries * 0.6) * 1000);
      this.signal.throwIfAborted();
    }
  }
  lines() {
    const text = (url, init) => this.patient(async () => (await get(url, this.src(), { ...init, signal: this.signal })).text());
    return { text, json: async (url) => JSON.parse(await text(url)), parse: gather, visit: (url) => this.visit(url) };
  }
  /** Open the page in a small window and go through it: some readers show their pages only to a real reader. */
  async visit(url) {
    this.tab = await ask("visit", { id: this.id, url });
    let hidden = false;
    const through = () => deep(async (name, args) => { const r = await ask("inPage", { tabId: this.tab, name, args }); if (name === "step") hidden = r.some((x) => x.result?.hidden); return r; }, { turn: true, stop: () => this.signal.aborted });
    let frames = await through();
    this.signal.throwIfAborted();
    if (hidden && !pagesOf(frames).sure) { await ask("front", { tabId: this.tab }); frames = await through(); } // a covered window draws nothing
    this.signal.throwIfAborted();
    return frames;
  }
  async load(url, referer) {
    return this.patient(async () => {
      const b = new Uint8Array(await (await get(url, this.src(referer), { signal: this.signal })).arrayBuffer());
      if (!sniff(b)) throw new Error("NOTIMAGE");
      return b;
    });
  }
  /** One picture in the best copy there is. */
  async picture(p, referer, tab) {
    let base = null, why;
    if (/^http/.test(p.url)) {
      const more = p.more || [], others = [...more.map((u, i) => [u, `m${i}`]), ...bigger(p.url).map((u, i) => [u, `b${i}`]), ...more.flatMap((u, k) => bigger(u).map((x, i) => [x, `m${k}b${i}`]))];
      const host = new URL(p.url).hostname, tried = new Set([p.url]);
      for (const [u, rule] of others) {
        const key = `${host} ${rule}`, sure = this.book.kind === "manga" ? this.trust.get(key) : undefined; // the pages of a chapter are all alike, other pictures are not
        if (sure === false || tried.has(u) || !/^http/.test(u)) continue;
        tried.add(u);
        const b = await this.load(u, referer).catch(() => null);
        this.signal.throwIfAborted();
        if (b && sure) return b;
        base ??= await this.load(p.url, referer).catch((e) => { why = e; return null; });
        const [x, y] = b ? [await area(b), base ? await area(base) : 0] : [0, 1];
        const better = b && (x > y || (x === y && (!base || b.length > base.length)));
        this.trust.set(key, !!better);
        if (better) return b;
      }
      if (base) return base;
      if (!why) try { return await this.load(p.url, referer); } catch (e) { this.signal.throwIfAborted(); why = e; }
    }
    if (tab && (p.spot || p.url)) {
      const data = await ask("inPage", { tabId: tab, frame: p.frame || 0, name: "grab", args: [p.spot || 0, p.url || ""] }).catch(() => "");
      if (data) { const b = new Uint8Array(await (await fetch(data)).arrayBuffer()); if (sniff(b)) return b; }
    }
    throw why || new Error("NOTIMAGE");
  }
  /** All pictures of a chapter: [{blob, ext} or null]. */
  async pictures(pages, referer, tab, at) {
    const got = Array(pages.length).fill(null), as = this.book.as;
    let done = 0, why;
    await pool(pages, 4, async (p, i) => {
      try {
        let b = await this.picture(p, referer, tab), ext = sniff(b);
        this.bytes += b.length;
        if (as !== "orig" && ext !== as && ext !== "svg") { b = await redraw(b, as === "jpg" ? "image/jpeg" : `image/${as}`, 0.96); ext = as; }
        got[i] = { blob: new Blob([b]), ext, name: p.url ? p.url.split("?")[0].split("/").pop() : "" };
      } catch (e) { this.signal.throwIfAborted(); why = e; }
      this.send({ event: "book", ...at, page: ++done, pages: pages.length, done: this.bytes, speed: this.bytes / ((Date.now() - this.start) / 1000) });
    });
    if (!got.some(Boolean)) throw why || new Error("NOPAGES");
    return got;
  }
  async chapter(c, at) {
    if (c.pages && !c.url) return this.pictures(c.pages, "", this.book.tabId, at);
    let r = await chapterPages(c, this.net), got, why;
    try { got = await this.pictures(r.pages, c.url, r.visited ? this.tab : r.pages === c.pages ? this.book.tabId : 0, at); } catch (e) { this.signal.throwIfAborted(); why = e; }
    // The server gives them only to its own page: read them there.
    if (!r.visited && !/mangadex/.test(c.url) && (!got || got.filter((x) => !x).length > got.length * 0.2)) {
      const seen = pagesOf(await this.visit(c.url));
      if (seen.pages.length >= (got?.filter(Boolean).length || 1)) got = await this.pictures(seen.pages, c.url, this.tab, at);
    }
    if (!got) throw why;
    if (r.unsure) got.unsure = true;
    return got;
  }

  async save(blob, name) {
    const url = URL.createObjectURL(blob);
    let r;
    try { r = await ask("save", { url, name }).catch((e) => { if (!/filename/i.test(e.message)) throw e; return ask("save", { url, name: flat(name) }); }); } catch (e) { throw /USER_CANCELED/.test(e.message) ? new Error("CANCELLED") : e; }
    if (!r) { // no downloads API here: a link does the same
      const a = Object.assign(document.createElement("a"), { href: url, download: flat(name) });
      document.body.append(a); a.click(); a.remove();
      await sleep(Math.min(60000, 3000 + blob.size / 1e4));
    }
    if (r && !r.unsure) URL.revokeObjectURL(url);
    Object.assign(this.last ||= { files: 0, size: 0 }, { file: r?.path || name, download: r?.id, files: this.last.files + 1, size: this.last.size + blob.size });
  }

  async run() {
    const { chapters, format, joined, kind, series, folder, rtl } = this.book, paged = format === "pdf" || format === "epub", name = fileName(series) || "Yukla", total = this.book.total || chapters.length;
    const widest = Math.max(this.book.widest || 0, ...chapters.map((c) => c.n || 0)), missing = [], failed = [], doubts = [], lostWhole = new Set();
    const first = total - chapters.length, dir = kind === "manga" ? `${folder}/${name}` : folder;
    const newBook = (title) => (format === "pdf" ? new Pdf(title) : format === "epub" ? new Epub(title, { rtl, lang: chapters[0].lang }) : new Zip());
    const whole = joined && format !== "files" ? newBook(name) : null;
    let kept = 0;
    for (const [i, c] of chapters.entries()) {
      this.signal.throwIfAborted();
      const at = { chapter: first + i + 1, chapters: total }, label = kind === "manga" ? chapterName(c, widest) : name;
      this.send({ event: "book", ...at, page: 0, pages: 0 });
      let got;
      try { got = await this.chapter(c, at); } catch (e) {
        this.signal.throwIfAborted();
        if (chapters.length === 1 || /^(CHECK|CLOSED)/.test(e.message)) throw e;
        failed.push(`${label}: ${e.message}`);
        lostWhole.add(c);
        continue;
      }
      const book = whole || newBook(kind === "manga" ? `${name} ${label}` : name), width = Math.max(3, String(got.length).length), under = whole && chapters.length > 1 ? `${label}/` : "";
      const lost = [];
      if (got.unsure) doubts.push(label);
      if (whole && paged) whole.mark(label);
      let pages = 0;
      const one = async (x, k) => {
        if (!x) return lost.push(k + 1);
        const own = kind === "pics" ? fileName(decode(x.name).replace(/\.\w+$/, ""), 60) : "", file = `${pad(k + 1, width)}${/\p{L}{3}/u.test(own) ? ` ${own}` : ""}.${x.ext}`;
        if (format === "files") { await this.save(x.blob.slice(0, x.blob.size, MIME[x.ext] || "application/octet-stream"), `${dir}/${kind === "manga" ? label : name}/${file}`); return pages++; }
        const bytes = new Uint8Array(await x.blob.arrayBuffer());
        if (paged) try { await book.add(bytes, x.ext); } catch (e) { if (e.message === "TOOBIG") throw e; return lost.push(k + 1); } else book.add(under + file, bytes);
        return pages++;
      };
      if (format === "files" && kind === "pics" && got.length === 1) { const [x] = got; await this.save(x.blob.slice(0, x.blob.size, MIME[x.ext]), `${dir}/${fileName(decode(x.name).replace(/\.\w+$/, ""), 60) || name}.${x.ext}`); pages = 1; }
      else if (format === "files") await pool(got, 4, one); else for (const [k, x] of got.entries()) await one(x, k);
      if (lost.length) lostWhole.add(c); // not marked as downloaded
      if (lost.length) missing.push(`${kind === "manga" ? `${label}: ` : ""}${lost.sort((a, b) => a - b).slice(0, 12).join(", ")}${lost.length > 12 ? "..." : ""}`);
      if (!whole && format !== "files") {
        if (!pages) { failed.push(`${label}: NOPAGES`); continue; }
        if (format === "cbz") book.add("ComicInfo.xml", comicInfo({ Title: kind === "manga" ? c.name : name, Series: kind === "manga" ? series : "", Number: c.n ?? "", PageCount: pages, LanguageISO: c.lang || "", Web: c.url || this.book.page, Manga: rtl ? "YesAndRightToLeft" : "" }));
        this.send({ event: "book", ...at, page: got.length, pages: got.length, post: true });
        await this.save(book.finish(MIME[format]), kind === "manga" ? `${dir}/${name} ${label}.${format}` : `${dir}/${name}.${format}`);
      }
      kept += pages;
      if (!whole) this.send({ event: "chapter", url: c.url, short: lost.length > 0 });
      if (chapters.length > 1) await sleep(250); // be gentle with the site
    }
    if (whole) {
      if (!kept) throw new Error(failed[0]?.replace(/^.*?: /, "") || "NOPAGES");
      if (format === "cbz") whole.add("ComicInfo.xml", comicInfo({ Title: name, Series: series, PageCount: kept, Web: this.book.page, Manga: rtl ? "YesAndRightToLeft" : "" }));
      this.send({ event: "book", chapter: total, chapters: total, page: 1, pages: 1, post: true });
      const nums = chapters.map((c) => c.n).filter((n) => n !== null && n !== undefined);
      await this.save(whole.finish(MIME[format]), `${dir}/${name}${nums.length > 1 ? ` Ch.${pad(Math.min(...nums), 3)}-${pad(Math.max(...nums), 3)}` : ""}.${format}`);
      this.send({ event: "had", urls: chapters.filter((c) => !lostWhole.has(c)).map((c) => c.url) });
      if (failed.length) missing.push(...failed);
    } else if (failed.length) throw new Error(`SOME ${failed.length} ${failed.slice(0, 5).join("; ")}`);
    return { ...this.last, warning: [missing.length && T`olinmagan sahifalar: ${missing.slice(0, 8).join("; ")}`, doubts.length && T`to'liqligi tekshirilmadi: ${doubts.slice(0, 8).join(", ")}`].filter(Boolean).join(". ") };
  }
}

const port = chrome.runtime.connect({ name: "book" });
port.onMessage.addListener(async ({ cmd, id, book, lang }) => {
  if (cmd === "cancel") return works.get(id)?.abort();
  const stop = new AbortController(), work = new Work(id, book, stop.signal);
  works.set(id, stop);
  const beat = setInterval(() => work.send({ event: "alive" }), 20000); // keeps the service worker awake
  try {
    setLang(lang); // hidden pages have no access to the settings
    work.send({ ok: true, result: await work.run() });
  } catch (e) { work.send({ ok: false, error: stop.signal.aborted ? "CANCELLED" : e.message, result: work.last }); } finally {
    clearInterval(beat);
    works.delete(id);
    ask("leave", { id }).catch(() => {});
  }
});
port.onDisconnect.addListener(() => { for (const w of works.values()) w.abort(); });
