// Functions that run inside a page to find its pictures. chrome.scripting copies only the function itself,
// so each one has to hold everything it needs. gather() also reads the text of a page that was only fetched.

/** Every picture and every chapter-like link of a page. html: the page's text, or nothing to read the live page. */
export function gather(html, address) {
  const live = !html, doc = live ? document : new DOMParser().parseFromString(html, "text/html"), url = live ? location.href : address;
  let base = live ? document.baseURI : address;
  if (!live) try { base = new URL(doc.querySelector("base[href]").getAttribute("href"), address).href; } catch { /* no base */ }
  const abs = (s) => { try { const u = new URL(String(s).trim(), base); return /^(https?|blob):$/.test(u.protocol) ? u.href : ""; } catch { return ""; } };
  // Numbers for elements, the same ones each time this page is looked at.
  const store = live ? (globalThis.yuklaSeen ||= { ids: new WeakMap(), n: 0, spots: new Map() }) : { ids: new WeakMap(), n: 0 };
  const idOf = (e) => { if (!store.ids.has(e)) store.ids.set(e, ++store.n); return store.ids.get(e); };

  const roots = [doc];
  if (live) for (const r of roots) for (const e of r.querySelectorAll("*")) { const s = e instanceof HTMLElement && globalThis.chrome?.dom?.openOrClosedShadowRoot(e); if (s) roots.push(s); }
  const all = (q) => roots.flatMap((r) => [...r.querySelectorAll(q)]);
  const place = (e) => {
    const up = [], names = [];
    let zone = "";
    for (let p = e.parentElement || e.getRootNode().host; p; p = p.parentElement || p.getRootNode().host) {
      up.push(idOf(p)); names.push(p.localName);
      if (up.length <= 6) zone += ` ${p.id} ${p.getAttribute("class") || ""}`;
    }
    return { up, path: names.join("<"), zone: zone.toLowerCase().slice(0, 400) };
  };

  const FILE = /\.(jpe?g|png|webp|avif|gif|bmp|jxl)(?=$|[?#&/:!@])/i;
  const widest = (set) => String(set || "").split(/,\s+|,(?=https?:|\/)/).map((x) => x.trim().split(/\s+/)).filter((x) => x[0]).map(([u, d]) => [abs(u), parseFloat(d) || 1]).sort((a, b) => b[1] - a[1])[0]?.[0] || "";
  const images = [], had = new Set();
  const add = (e, kind, first, more = [], size = {}) => {
    const where = place(e), key = `${where.path} ${first || idOf(e)}`; // the same file can be the cover in one place and a page in another
    if (had.has(key)) return;
    had.add(key);
    const link = e.closest?.("a[href]"), to = link && abs(link.getAttribute("href"));
    const box = live && e.getBoundingClientRect?.();
    let spot = 0;
    if (live && (e instanceof HTMLImageElement || e instanceof HTMLCanvasElement)) { spot = idOf(e); store.spots.set(spot, e); }
    images.push({ url: first, more: [...new Set([to && FILE.test(new URL(to).pathname) ? to : "", ...more])].filter((x) => x && x !== first), kind, spot, link: to || "", w: 0, h: 0, ...size,
      shown: box ? Math.round(box.width) : 0, y: box ? Math.round(box.top + (globalThis.yuklaBox || document.scrollingElement || document.documentElement).scrollTop) : 0, alt: (e.getAttribute?.("alt") || "").slice(0, 80), ...where });
  };

  for (const e of all("img, amp-img, canvas, noscript, image, input[type=image], video[poster]")) {
    const get = (n) => e.getAttribute(n) || "";
    if (e.localName === "canvas") { if (live && e.width > 200 && e.height > 200) add(e, "canvas", "", [], { w: e.width, h: e.height }); continue; }
    if (e.localName === "noscript") { // lazy loaders keep the real picture here
      const src = /<img[^>]+?src=["']([^"']+)/i.exec(e.textContent || e.innerHTML)?.[1];
      if (src && !/facebook\.com\/tr|pixel|analytics/.test(src)) add(e, "img", abs(src.replace(/&amp;/g, "&")));
      continue;
    }
    if (e.localName === "video") { add(e, "poster", abs(get("poster"))); continue; }
    if (e.localName === "image") { add(e, "img", abs(get("href") || get("xlink:href"))); continue; }
    const big = [], lazy = [];
    for (const { name, value } of e.attributes) {
      if (!/^(data-|lazy|original|file$)/.test(name) || !value || /thumb|placeholder|preview|small|low|fallback|error|srcset|sizes/.test(name)) continue;
      const v = value.trim();
      if (!/^(https?:)?\/\/|^\.{0,2}\//.test(v) && !(FILE.test(v) && !/[\s{}<>]/.test(v))) continue;
      if (!FILE.test(v) && !/src|url|orig|image|img/.test(name)) continue;
      const u = abs(v);
      if (u) (/full|orig|large|zoom|hi-?res|big|high|raw/.test(name) ? big : lazy).push(u);
    }
    const sets = [widest(get("data-srcset") || get("data-lazy-srcset")), widest(get("srcset")), ...[...(e.closest("picture")?.querySelectorAll("source") || [])].map((s) => widest(s.getAttribute("srcset") || s.getAttribute("data-srcset")))].filter(Boolean);
    const shownNow = live && e.naturalWidth > 60 && e.naturalHeight > 60;
    const src = abs(live && e.currentSrc ? e.currentSrc : get("src"));
    const blank = !src || /(placeholder|loading|loader|spinner|blank|spacer|lazy|pixel|1x1|transparent)[\w.-]*(\.\w+)?$/i.test(src.split("?")[0]);
    const first = shownNow && src ? src : lazy[0] || big[0] || (blank ? sets[0] : src || sets[0]) || src;
    const inline = !first && live && shownNow; // a data: picture: read from the element itself
    if (!first && !inline) continue;
    const size = shownNow ? { w: e.naturalWidth, h: e.naturalHeight } : { w: first === src || !live ? parseInt(get("width")) || 0 : 0, h: first === src || !live ? parseInt(get("height")) || 0 : 0 };
    add(e, "img", first, [...big, ...sets, ...lazy], size);
  }
  // Backgrounds, and links straight to a picture file.
  if (live) { let n = 0; for (const e of all("div, span, a, li, section, figure, i, p")) { if (++n > 6000) break; if (e.clientWidth < 120 || e.clientHeight < 80) continue; const u = /^url\("(.+?)"\)/.exec(getComputedStyle(e).backgroundImage)?.[1]; if (u && !u.startsWith("data:")) add(e, "back", abs(u), [], {}); } }
  else for (const e of all('[style*="url("]')) { const u = /background[^;]*url\(["']?([^"')]+)/i.exec(e.getAttribute("style"))?.[1]; if (u && !u.startsWith("data:")) add(e, "back", abs(u)); }
  for (const e of all("[data-background-image], [data-bg], [data-background]")) { const u = e.getAttribute("data-background-image") || e.getAttribute("data-bg") || e.getAttribute("data-background"); if (FILE.test(u)) add(e, "back", abs(u.replace(/^url\(["']?|["']?\)$/g, ""))); }
  for (const e of all("a[href]")) { const u = abs(e.getAttribute("href")); if (u && FILE.test(new URL(u).pathname) && !e.querySelector("img")) add(e, "link", u); }

  // Readers often carry the whole list of pages in a script while showing only the first.
  const lists = [];
  for (const s of doc.querySelectorAll("script:not([src])")) {
    if (s.textContent.length < 40) continue;
    const t = s.textContent.replace(/\\+u002f/gi, "/").replace(/\\+u0026/gi, "&").replace(/\\+\//g, "/").replace(/\\+"/g, '"');
    for (const [, re] of [['"', /\[\s*"[^"[\]]*"(?:\s*,\s*"[^"[\]]*")*\s*,?\s*\]/g], ["'", /\[\s*'[^'[\]]*'(?:\s*,\s*'[^'[\]]*')*\s*,?\s*\]/g]]) for (const [x] of t.matchAll(re)) {
      const items = [...x.matchAll(/(["'])(.*?)\1/g)].map((q) => q[2].trim());
      const urls = items.filter((u) => /^(https?:)?\/\//.test(u) || (/^\//.test(u) && FILE.test(u))).map(abs).filter(Boolean);
      if (urls.length && urls.length >= items.length * 0.8 && (urls.length > 1 || FILE.test(urls[0]))) lists.push({ sure: true, urls: [...new Set(urls)] });
    }
    const loose = [...new Set([...t.matchAll(/(?:https?:)?\/\/[^"'`\s\\<>()]+?\.(?:jpe?g|png|webp|avif)(?:\?[^"'`\s\\<>()]*)?(?=["'`\s\\<>()]|$)/gi)].map((x) => abs(x[0])))].filter(Boolean);
    const dirs = new Map();
    for (const u of loose) { const d = u.split("?")[0].replace(/[^/]*$/, ""); dirs.set(d, [...(dirs.get(d) || []), u]); }
    for (const urls of dirs.values()) if (urls.length > 2) lists.push({ sure: false, urls });
  }

  const host = new URL(url).hostname.replace(/^www\./, ""), links = [];
  for (const e of all("a[href], option[value], [data-href], [data-url]")) {
    const raw = e.getAttribute("href") || e.getAttribute("data-href") || e.getAttribute("data-url") || e.getAttribute("value");
    if (!raw || (e.localName === "option" && !/\//.test(raw)) || /^(#|javascript:|mailto:)/i.test(raw)) continue;
    const u = abs(raw);
    if (!u.startsWith("http") || !new URL(u).hostname.endsWith(host.split(".").slice(-2).join("."))) continue;
    const text = (e.textContent || e.getAttribute("title") || "").replace(/\s+/g, " ").trim().slice(0, 140);
    links.push({ url: u.split("#")[0], text, title: (e.getAttribute("title") || "").slice(0, 140), option: e.localName === "option", ...place(e) });
    if (links.length >= 6000) break;
  }
  const meta = (n) => doc.querySelector(`meta[property="${n}"], meta[name="${n}"]`)?.getAttribute("content") || "";
  return { url, title: doc.title || "", og: meta("og:title"), h1: (doc.querySelector("h1")?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 200), cover: abs(meta("og:image")), lang: doc.documentElement.lang || "",
    madara: doc.querySelector("#manga-chapters-holder")?.getAttribute("data-id") || "", images, lists, links };
}

/** Scroll the page, or the box that scrolls instead of it. to: a place, or nothing for one screen down. */
export function step(to) {
  let box = globalThis.yuklaBox;
  if (!box?.isConnected) {
    const page = document.scrollingElement || document.documentElement;
    box = [page, ...[...document.querySelectorAll("div, main, section, article, ul")].filter((e) => e.clientHeight > 300 && e.scrollHeight > e.clientHeight + 300 && /auto|scroll/.test(getComputedStyle(e).overflowY))].sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))[0];
    globalThis.yuklaBox = box;
  }
  for (const i of document.querySelectorAll('img[loading="lazy"]')) i.loading = "eager";
  const from = box.scrollTop;
  box.scrollTo({ top: to ?? from + Math.max(200, box.clientHeight * 0.85), behavior: "instant" });
  return { from, at: box.scrollTop, end: box.scrollTop + box.clientHeight >= box.scrollHeight - 5, url: location.href, hidden: document.hidden };
}

/** Readers with one page on the screen: go to the next one the way a reader would. */
export function press() {
  const to = document.activeElement || document.body;
  for (const type of ["keydown", "keyup"]) to.dispatchEvent(new KeyboardEvent(type, { key: "ArrowRight", code: "ArrowRight", keyCode: 39, which: 39, bubbles: true, cancelable: true }));
  return { url: location.href };
}

/** A pause kept by the page on the screen: the clock of a hidden page runs only once a second. */
export const rest = (ms) => new Promise((r) => setTimeout(() => r(true), ms));
/** A picture only this page can read: blob: addresses, canvases, and files the server keeps for its own page. */
export async function grab(spot, url) {
  const text = (blob) => new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(f.result); f.onerror = () => no(f.error); f.readAsDataURL(blob); });
  if (url) try {
    const r = await fetch(url, { credentials: "include" });
    const b = r.ok && await r.blob();
    if (b?.size > 100 && !/^text\//.test(b.type)) return await text(b);
  } catch { /* then from the screen */ }
  const e = globalThis.yuklaSeen?.spots.get(spot);
  try {
    if (e instanceof HTMLCanvasElement) return e.toDataURL("image/png");
    if (!e?.naturalWidth) return "";
    if (e.currentSrc.startsWith("data:image/") && !e.currentSrc.startsWith("data:image/svg")) return e.currentSrc;
    const c = Object.assign(document.createElement("canvas"), { width: e.naturalWidth, height: e.naturalHeight });
    c.getContext("2d").drawImage(e, 0, 0);
    return c.toDataURL("image/png");
  } catch { return ""; } // drawn from another site: the browser does not let it be read
}

/** The videos this page links to: [{url, title, pic, time}]. A link counts when its address looks like a video's, or when it has a picture with a length on it. */
export function videos() {
  const KNOWN = /\/watch\/?\?(.*&)?v=|\/shorts\/[\w-]{6,}|\/videos?\/[^/?]{3,}|\/video[-_]?\d|\/clips?\/[^/?]{3,}|\/reel\/|\/status\/\d+\/video|^\/v\/[\w-]{5,}|\/lecture\/[\w-]+/i;
  const TIME = /^\D{0,3}((?:\d{1,2}:)?\d{1,2}:\d{2})\D{0,3}$/;
  const youtube = (u) => /(^|\.)youtube\.com$/.test(u.hostname);
  const wanted = youtube(location) && new URL(location.href).searchParams.get("list");
  const idOf = (u) => u.searchParams.get("v") || /^\/shorts\/([\w-]{6,})/.exec(u.pathname)?.[1];
  const name = (u) => { const id = youtube(u) && idOf(u); return id ? `https://www.youtube.com/watch?v=${id}` : u.origin + u.pathname + u.search; };
  const TITLE = "h1, h2, h3, h4, [class*='title' i], [data-testid*='title' i]";
  const pictured = (a) => [...a.querySelectorAll("img, picture, video")].some((e) => !(e.naturalWidth > 8 && e.clientWidth > 0 && e.clientWidth < 80)); // small ones are faces of authors
  const over = (e, pic) => { const a = e.getBoundingClientRect(), b = pic.getBoundingClientRect(); return a.width > 0 && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top; };
  const here = name(new URL(location.href)), keys = new Map(), by = new Map();
  let listed = 0;
  for (const a of document.querySelectorAll("a[href]")) {
    let u;
    try { u = new URL(a.href); } catch { continue; }
    if (!/^https?:$/.test(u.protocol)) continue;
    const known = youtube(u) ? !!idOf(u) : KNOWN.test(u.pathname + u.search), key = name(u);
    if (!known && (youtube(u) || u.hostname !== location.hostname || u.pathname === "/" || !(pictured(a) || a.matches(TITLE) || a.closest(TITLE)))) continue;
    if (key === here && !wanted) continue;
    const inList = !!wanted && u.searchParams.get("list") === wanted;
    const x = by.get(key) || { url: key, known, inList, links: [] };
    if (inList && !x.inList) x.inList = true;
    if (x.inList && !x.links.length) listed++;
    x.links.push(a); keys.set(a, key); by.set(key, x);
    if (by.size >= 3000) break;
  }
  const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
  const out = [];
  for (const x of by.values()) {
    if (listed > 1 && !x.inList) continue; // on a playlist only the playlist, not what is advised beside it
    let card = x.links.find((a) => /[?&]index=\d/.test(a.search)) || x.links[0]; // not the "play all" of a playlist
    for (let i = 0; i < 9 && card.parentElement && card.parentElement !== document.body; i++) { // the largest box that belongs to this video alone
      if ([...card.parentElement.querySelectorAll("a[href]")].some((a) => keys.has(a) && keys.get(a) !== x.url)) break;
      card = card.parentElement;
    }
    const pic = [...card.querySelectorAll("img")].sort((a, b) => b.clientWidth - a.clientWidth)[0];
    let time = "", badge;
    const words = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    for (let n = 0; !time && n < 300 && words.nextNode(); n++) if (!(badge = words.currentNode.parentElement).closest("time")) time = TIME.exec(clean(words.currentNode.data))?.[1] || "";
    // News lists show the hour beside a picture, videos show their length on it.
    if (!x.known && !(time && pic && (x.links.some(pictured) || over(badge, pic)))) continue;
    const head = card.querySelector(`#video-title, ${TITLE}`), texts = x.links.map((a) => clean(a.innerText)).filter((t) => t && !TIME.test(t)).sort((a, b) => b.length - a.length);
    const title = clean(head?.getAttribute("title") || head?.innerText) || x.links.map((a) => clean(a.title)).find(Boolean) || texts[0] || clean(pic?.alt);
    const tail = / · ((?:\d+:)?\d+:\d{2})$/.exec(title); // YouTube writes the length into some names
    if (tail) time ||= tail[1];
    out.push({ url: x.url, title: title.slice(0, tail ? tail.index : 160), pic: pic?.currentSrc || pic?.src || pic?.getAttribute("data-src") || (youtube(new URL(x.url)) ? `https://i.ytimg.com/vi/${idOf(new URL(x.url))}/mqdefault.jpg` : ""), time });
  }
  return out;
}
