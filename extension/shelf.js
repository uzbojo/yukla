// The Manga and Pictures tabs of the popup. What they start is done by book.js.
import { T } from "./i18n.js";
import { gather, step, press, rest, grab } from "./gather.js";
import { bigger, chapterList, chaptersOf, deep, isChapter, nameOf, numberOf, pagesOf, parseRange } from "./manga.js";
import { get, pretend } from "./net.js";
import { MOBILE } from "./settings.js";
import { place } from "./had.js";
import { h, ask, goButtons, had, langName, option, render, setting, settings, show, tab, toast, view } from "./popup.js";

export const BOOKS = { cbz: "CBZ", pdf: "PDF", zip: "ZIP", epub: "EPUB", files: () => T`Alohida rasmlar` };
const STRIP = MOBILE ? 5 : 9; // whole pages: a phone has little memory for them
const nameFor = (f) => (typeof BOOKS[f] === "function" ? BOOKS[f]() : BOOKS[f]);

let site = null; // the page being looked at: {url, live, frames, ready}
let book = null; // its series: {name, list, cover, own, busy}. own: the chapter that is open, with its pages
let on = new Set(), lang = "", last = -1, range = "", more = false; // ticked chapters, by address
let pics = null, ticked = new Set(), least = 200;
let walking = ""; // while the page is scrolled through

const inPage = { gather, step, press, rest, grab };
const run = async (name, args, frame) => (await chrome.scripting.executeScript({ target: { tabId: tab.id, ...(frame === undefined ? { allFrames: true } : { frameIds: [frame] }) }, func: inPage[name], args })).map((x) => ({ frameId: x.frameId, result: x.result }));
const net = {
  parse: gather,
  async text(url, init) {
    try { return await (await get(url, { referer: site.url }, init)).text(); } catch (e) {
      if (!site.live) throw e;
      // Some sites answer only their own page.
      const ask = init && { method: init.method, ...(init.body ? { body: String(init.body), headers: { "content-type": "application/x-www-form-urlencoded" } } : {}) };
      const [x] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, args: [url, ask || {}], func: (u, i) => fetch(u, i).then((r) => (r.ok ? r.text() : ""), () => "") }).catch(() => []);
      if (!x?.result) throw e;
      return x.result;
    }
  },
  json: async (url) => JSON.parse(await net.text(url)),
};
const again = (v) => { if (view === v) render(); };
const main = () => site.frames.find((f) => !f.frame) || site.frames[0];

/** Look at a page: the open one, or an address the user gave. Resolves to true when it is clearly a manga. */
export function look(url = tab?.url) {
  const mine = site = { url, live: url === tab?.url, frames: [] };
  book = pics = null; on = new Set(); ticked = new Set(); lang = range = walking = ""; last = -1;
  return (mine.ready = (async () => {
    if (!/^https?:/.test(url)) return false;
    const frames = mine.live ? (await run("gather", [])).filter((x) => x.result).map((x) => ({ ...x.result, frame: x.frameId })) : [gather(await net.text(url), url)];
    if (mine !== site || !frames.length) return false;
    mine.frames = frames;
    const r = pagesOf(frames), page = main();
    return (isChapter(url, page.title) && r.sure) || (/manga|manhwa|manhua|comic|webtoon|toons?\b/i.test(`${url} ${page.title}`) && (page.madara !== "" || chaptersOf(page).length > 4));
  })());
}

/** Go through the open page to its end, for pages that show their pictures only on the way. */
async function walk() {
  const mine = site;
  walking = "0"; render();
  // On phones this window can be a tab of its own. The page draws its pictures only while it is on the screen.
  const self = MOBILE && await chrome.tabs.getCurrent();
  try {
    if (self) await chrome.tabs.update(tab.id, { active: true });
    const frames = await deep(run, { turn: view === "manga", tell: (n) => { walking = String(n); const c = document.getElementById("walked"); if (c) c.textContent = n; }, stop: () => mine !== site });
    if (mine !== site) return;
    mine.frames = frames;
    if (view === "manga") book = null; else pics = null;
  } catch (e) { toast(e.message); }
  if (self) {
    tab.url = (await chrome.tabs.get(tab.id).catch(() => tab)).url; // still the same page, though its address may have moved with the pages
    await chrome.tabs.update(self.id, { active: true }).catch(() => {});
  }
  walking = "";
  render();
}
const waiting = (text, ...kids) => h("div.empty", {}, h("strong", { textContent: text }), h("div.wait"), kids);
const walkingView = () => waiting(T`Sahifa oxirigacha ko'rib chiqilmoqda`, h("p.muted", {}, T`Topilgan rasmlar: `, h("span", { id: "walked", textContent: walking })), h("p.muted", { textContent: T`Bu oynani yopmang.` }));

/** A small picture of p. What only the page can read is read there. */
function thumb(p, onSize) {
  const img = h("img", { alt: p.alt || "", loading: "lazy", decoding: "async", referrerPolicy: "no-referrer" });
  let asked = false;
  const fromPage = async () => {
    asked = true;
    img.removeAttribute("src"); // no torn picture while the page is asked
    const [x] = site.live ? await run("grab", [p.spot || 0, p.url || ""], p.frame || 0).catch(() => []) : [];
    if (x?.result) img.src = x.result; else onSize?.(0, 0);
  };
  img.onload = () => onSize?.(img.naturalWidth, img.naturalHeight);
  img.onerror = () => (asked ? onSize?.(0, 0) : fromPage());
  if (/^http/.test(p.url)) Promise.resolve(pretend(p.url, { referer: site.url })).then(() => { img.src = p.url; }); else fromPage();
  return img;
}
const slim = ({ url, more, spot, frame }) => ({ url, more: more || [], spot: spot || 0, frame: frame || 0 });
const imageType = () => h("select", { ariaLabel: T`Rasm turi`, onchange: (e) => setting("as", e.target.value) }, [["orig", T`Asl holida, eng yuqori sifat`], ["jpg", "JPG"], ["png", "PNG"]].map(([v, t]) => option(v, t, settings.as)));

// ---- manga ----

async function openBook() {
  const mine = book = { name: "", list: [], cover: "", own: null, busy: true };
  try {
    await site.ready;
    if (mine !== book || !site.frames.length) return;
    const page = main(), inside = isChapter(site.url, page.title), r = pagesOf(site.frames);
    const put = (x) => {
      if (mine !== book) return;
      const known = x.list.find((c) => c.url === site.url || site.url.startsWith(`${c.url}/`));
      Object.assign(mine, { list: x.list, cover: x.cover || mine.cover }, mine.named ? {} : { name: x.name });
      if (known && mine.own?.known) Object.assign(mine.own, known); // its name got better
      else if (known || (!mine.own && (inside || (r.sure && r.pages.length > 1 && !x.list.length)))) {
        if (mine.own) on.delete(mine.own.url);
        const n = numberOf(page.h1 || page.title, site.url);
        mine.own = known ? { ...known, known: true } : { url: site.url, n: inside ? n : null, name: !inside ? T`Shu sahifa` : n === null ? page.h1 || page.title : `Chapter ${n}` };
        Object.assign(mine.own, { pages: r.pages, sure: r.sure });
        on.add(mine.own.url);
      }
      again("manga");
    };
    put({ list: [], name: nameOf(page), cover: page.cover });
    put(await chapterList(page, net, put));
    if (mine.cover && /^http/.test(mine.cover)) await pretend(mine.cover, { referer: site.url });
  } catch (e) { mine.failed = e.message; } finally { mine.busy = false; if (mine === book) again("manga"); }
}

export function mangaView() {
  if (walking) return [walkingView()];
  if (!site) return [nothing()];
  if (!book) openBook();
  const { list, own } = book;
  if (!list.length && !own) return [book.busy ? waiting(T`Boblar qidirilmoqda`) : nothing()];
  const langs = [...new Set(list.map((c) => c.lang).filter(Boolean))];
  if (langs.length && !langs.includes(lang)) lang = own?.lang || settings.favLangs.find((l) => langs.includes(l)) || (langs.includes("en") ? "en" : langs[0]);
  const shown = langs.length ? list.filter((c) => c.lang === lang) : list;
  const loose = own && !shown.some((c) => c.url === own.url) ? [own] : [];
  const chosen = [...loose, ...shown].filter((c) => on.has(c.url));
  const pick = (items) => { on = new Set(items.map((c) => c.url)); render(); };
  if (book.faced) document.body.style.setProperty("--cover", `url(${JSON.stringify(book.cover)})`);

  const head = h("div.hero", {}, book.cover && h("span.cover", {}, book.face ||= thumb({ url: book.cover }, (w) => { if (!w) book.cover = ""; else book.faced = true; again("manga"); })),
    h("div", {}, h("input.field.name", { id: "series", value: book.name, ariaLabel: T`Nomi`, title: T`Fayl shu nom bilan saqlanadi`, onchange: (e) => { book.name = e.target.value.trim() || book.name; book.named = true; } }),
      h("p.muted", { textContent: list.length ? T`${shown.length} ta bob` + (book.busy ? `, ${T`ro'yxat to'ldirilmoqda`}` : "") : book.busy ? T`Boblar qidirilmoqda` : T`Faqat shu sahifa topildi` }),
      langs.length > 1 && h("select", { ariaLabel: T`Til`, onchange: (e) => { lang = e.target.value; on = new Set(); render(); } }, langs.map((l) => [l, langName(l)]).sort((a, b) => a[1].localeCompare(b[1])).map(([l, n]) => option(l, n, lang)))));

  const pages = own?.pages || [], size = pages.find((p) => p.w && p.h);
  const strip = own && h("div.open", {}, tickRow(own, T`Ochiq bob: ${own.name}`, (yes) => { if (yes) on.add(own.url); else on.delete(own.url); render(); }),
    // Previews come after the list: they are whole pages and would hold it up.
    h("div.strip", {}, book.busy ? pages.slice(0, STRIP).map(() => h("i")) : book.strip ||= pages.slice(0, STRIP).map((p) => thumb(p)), pages.length > STRIP && h("span", { textContent: `+${pages.length - STRIP}` })),
    h("div.bar-top", {}, h("span", { textContent: pages.length ? T`${pages.length} ta sahifa` + (size ? `, ${size.w}×${size.h}` : "") : T`Sahifalar yuklash paytida topiladi` }),
      site.live && h("button.more", { textContent: T`Oxirigacha tekshirish`, title: T`Sahifa pastga aylantiriladi va kech chiqadigan rasmlar ham topiladi`, onclick: walk })));

  const rows = shown.map((c, i) => tickRow(c, c.name, (yes, e) => {
    const [a, b] = e.shiftKey && last >= 0 ? [Math.min(last, i), Math.max(last, i)] : [i, i];
    for (const x of shown.slice(a, b + 1)) if (yes) on.add(x.url); else on.delete(x.url);
    last = i;
    render();
  }));
  const tools = shown.length > 1 && h("div.bar-top.tools", {},
    h("input.field", { id: "range", value: range, placeholder: T`Boblar: 1-20, 25`, ariaLabel: T`Boblar oralig'i`, inputMode: "text", autocomplete: "off", oninput: (e) => {
      range = e.target.value;
      const fits = parseRange(range);
      if (fits) pick(shown.filter((c) => fits(c.n)));
    } }),
    h("button.more", { textContent: T`Hammasi`, onclick: () => { range = ""; pick(shown); } }),
    shown.some(old) && h("button.more", { textContent: T`Yangilari`, title: T`Hali yuklanmaganlarini belgilash`, disabled: shown.every(old), onclick: () => { range = ""; pick(shown.filter((c) => !old(c))); } }),
    h("button.more", { textContent: T`Tozalash`, disabled: !on.size, onclick: () => { range = ""; pick([]); } }));

  const n = chosen.length;
  const get = (format) => {
    const chapters = chosen.map((c) => ({ url: c.url, n: c.n, name: c.name, lang: c.lang || "", ...(c.url === own?.url ? { pages: pages.map(slim) } : {}) }));
    const label = n === 1 ? `${chosen[0].name}, ${nameFor(format)}` : `${T`${n} ta bob`}, ${nameFor(format)}`;
    return send({ kind: "manga", format, chapters, series: book.name, folder: "Manga", joined: settings.joined && n > 1, rtl: settings.rtl, widest: Math.max(0, ...shown.map((c) => c.n || 0)) }, book.name, label);
  };
  return [[head, strip, tools, h("div.chapters", {}, rows)], buttons("favBook", get, n ? n === 1 ? chosen[0].name.slice(0, 26) : T`${n} ta bob` : "", !n, T`Bob tanlang`,
    [n > 1 && [h("span", { textContent: T`Hammasi bitta faylga` }), h("input", { type: "checkbox", ariaLabel: T`Hammasi bitta faylga`, checked: settings.joined, onchange: (e) => setting("joined", e.target.checked) })],
      h("span", { textContent: T`O'ngdan chapga o'qiladi`, title: T`Yapon mangasi uchun. CBZ va EPUB faylga yoziladi.` }), h("input", { type: "checkbox", ariaLabel: T`O'ngdan chapga o'qiladi`, checked: settings.rtl, onchange: (e) => setting("rtl", e.target.checked) })])];
}
const tickRow = (c, name, onPick) => h("label.chapter", {}, h("input", { type: "checkbox", id: `ch-${c.url}`, checked: on.has(c.url), onclick: (e) => onPick(e.target.checked, e) }), h("i.tick"), h("span", { title: name }, name, old(c) && h("em", { textContent: T`yuklangan` })));
const old = (c) => had.has(place(c.url));
const nothing = () => h("div.empty", {}, h("strong", { textContent: T`Bu sahifada bob topilmadi` }),
  h("p.muted", { textContent: T`Manga yoki manhwa sahifasini, yoki bitta bobni oching. Havolasini yuqoridagi maydonga qo'yish ham mumkin.` }),
  site?.live && h("button.plain", { textContent: T`Sahifani oxirigacha tekshirish`, onclick: walk }),
  h("button.plain", { textContent: T`Rasmlarni o'zim tanlayman`, onclick: () => show("pics") }));

/** Download buttons for the favourite formats, the rest and the options under them. */
function buttons(key, get, small, off, offText, extra) {
  const favs = settings[key], others = Object.keys(BOOKS).filter((f) => !favs.includes(f) && (f !== "epub" || key === "favBook"));
  return [goButtons(favs.map((f, i) => [i ? nameFor(f) : off ? offText : f === "files" ? T`Rasmlarni yuklash` : T`${nameFor(f)} yuklash`, !i && small, () => get(f), off])),
    h("details", { open: more, ontoggle: (e) => { more = e.target.open; } }, h("summary", { textContent: T`Boshqa format va rasm turi` }),
      h("div.extra", {}, others.length > 0 && [h("span", { textContent: T`Format` }), h("div.row", {}, others.map((f) => h("button.plain", { textContent: nameFor(f), disabled: off, onclick: () => get(f) })))],
        h("span", { textContent: T`Rasm turi` }), imageType(), extra))];
}
async function send(work, title, label) {
  await ask("book", { title, label, book: { ...work, as: settings.as, page: site.url, tabId: site.live ? tab.id : 0 } });
  show("jobs");
}

// ---- pictures ----

function openPics() {
  const had = new Set(), list = [];
  for (const f of site.frames) for (const i of f.images) {
    const key = i.url || `${f.frame}:${i.spot}`;
    if (had.has(key)) continue;
    had.add(key);
    list.push({ ...slim(i), key, frame: f.frame || 0, alt: i.alt, w: i.w, h: i.h, ext: /\.(jpe?g|png|webp|avif|gif|svg|bmp)(?=$|[?#/:!@])/i.exec(i.url)?.[1].toUpperCase().replace("JPEG", "JPG") || "" });
  }
  return list;
}
let settle;
export function picsView() {
  if (walking) return [walkingView()];
  if (!site?.frames.length) {
    const mine = site;
    if (!mine || mine.failed || mine.empty) return [none()];
    mine.ready.then(() => { mine.empty = !mine.frames.length; }, (e) => { mine.failed = e.message; }).then(() => { if (mine === site) again("pics"); });
    return [waiting(T`Rasmlar qidirilmoqda`)];
  }
  pics ||= openPics();
  const shown = pics.filter((p) => !p.bad && !(p.w && Math.max(p.w, p.h) < least));
  const chosen = shown.filter((p) => ticked.has(p.key)), use = chosen.length ? chosen : shown;
  const top = h("div.bar-top.tools", {},
    h("select", { ariaLabel: T`Eng kichik o'lcham`, onchange: (e) => { least = Number(e.target.value); render(); } }, [["0", T`Hamma o'lcham`], ...[200, 500, 1000, 2000].map((x) => [String(x), T`${x} px dan katta`])].map(([v, t]) => option(v, t, String(least)))),
    h("span", { textContent: chosen.length ? T`Tanlandi: ${chosen.length}` : T`${shown.length} ta rasm` }),
    chosen.length ? h("button.more", { textContent: T`Tozalash`, onclick: () => { ticked = new Set(); render(); } }) : h("button.more", { textContent: MOBILE ? T`Hammasi` : T`Hammasini belgilash`, onclick: () => { ticked = new Set(shown.map((p) => p.key)); render(); } }));
  for (const p of shown) { p.tile ||= tile(p); p.tile.firstChild.checked = ticked.has(p.key); }
  const deeper = site.live && h("button.more", { textContent: T`Yana qidirish: sahifa oxirigacha aylantiriladi`, onclick: walk });
  const get = (format) => {
    const title = nameOrTitle();
    return send({ kind: "pics", format, joined: false, series: title, folder: T`Rasmlar`, chapters: [{ url: "", n: null, name: title, pages: use.map(slim) }] }, title, `${T`${use.length} ta rasm`}, ${nameFor(format)}`);
  };
  return [[top, shown.length ? h("div.tiles", {}, shown.map((p) => p.tile)) : none(), deeper], buttons("favPics", get, use.length ? (MOBILE && settings.favPics[0] === "files" ? String(use.length) : T`${use.length} ta rasm`) : "", !use.length, T`Rasm yo'q`)];
}
const nameOrTitle = () => (site.live ? tab.title : main().title) || new URL(site.url).hostname;
const none = () => h("div.empty", {}, h("strong", { textContent: T`Rasm topilmadi` }), h("p.muted", { textContent: site?.failed || T`Rasmlari bor sahifani oching yoki havolasini yuqoridagi maydonga qo'ying.` }));
function tile(p) {
  const note = h("small"), say = () => { note.textContent = [p.w && `${p.w}×${p.h}`, p.ext].filter(Boolean).join(" "); };
  const box = h("label.tile", { title: p.alt || p.url }, h("input", { type: "checkbox", onchange: (e) => { if (e.target.checked) ticked.add(p.key); else ticked.delete(p.key); render(); } }), h("i.tick"),
    thumb(p, (w, hh) => {
      const was = p.bad || (p.w && Math.max(p.w, p.h) < least);
      if (!w) p.bad = true; else [p.w, p.h] = [w, hh];
      say();
      const now = p.bad || Math.max(p.w, p.h) < least;
      if (!was !== !now) { clearTimeout(settle); settle = setTimeout(() => again("pics"), 150); } // many load at once
    }), (p.more.length > 0 || (/^http/.test(p.url) && bigger(p.url).length > 0)) && h("b", { textContent: "HD", title: T`Kattaroq nusxasi izlanadi va topilsa, o'sha olinadi` }), note);
  say();
  return box;
}

/** Why a book job stopped, in the user's words. */
export function explainBook(raw) {
  const n = /^SOME (\d+)/.exec(raw)?.[1];
  if (n) return T`${n} ta bob olinmadi. Qayta urinsangiz, faqat o'shalar olinadi.`;
  if (/^NOPAGES/.test(raw)) return T`Bob sahifalari topilmadi. Bobni brauzerda ochib, Manga bo'limida tekshiring.`;
  if (/^CHECK/.test(raw)) return T`Sayt robot tekshiruvini so'radi. Saytni ochib tekshiruvdan o'ting, keyin qayta urining.`;
  if (/^CLOSED/.test(raw)) return T`O'qish oynasi yopildi. Qayta urinsangiz, qolgan joyidan davom etadi.`;
  if (/^TOOBIG/.test(raw)) return T`Fayl 4 GB dan oshdi. Kamroq bob tanlang yoki har bobni alohida faylga yuklang.`;
  if (/^NOTIMAGE/.test(raw)) return T`Sayt rasm o'rniga boshqa narsa qaytardi. Sahifani yangilab, qayta urinib ko'ring.`;
  if (/Error 429/.test(raw)) return T`Sayt so'rovlarni chekladi. Birozdan keyin qayta urinib ko'ring.`;
  if (/Error 4/.test(raw)) return T`Sayt rasmlarni bermadi. Bobni brauzerda ochib, qayta urinib ko'ring.`;
  return T`Yuklab bo'lmadi.`;
}
/** "Chapter 3/20, page 14/32" */
export const bookLine = (j) => [j.book.kind === "manga" && j.at?.chapters > 1 && T`Bob ${j.at.chapter}/${j.at.chapters}`, j.at?.pages ? T`Rasm ${j.at.page}/${j.at.pages}` : T`Sahifalar qidirilmoqda`].filter(Boolean).join(", ");
