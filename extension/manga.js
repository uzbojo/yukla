// What a manga page holds: which pictures are its pages, which links are its chapters. Works from what gather.js saw.
// Nothing here knows particular sites, except MangaDex, whose pages are empty without its public API.

const WORD = "(?:chapters?|chap|ch|episodes?|ep|issue|bob|qism|глава|главы|гл|серия|эпизод|cap[ií]tulo|cap|chapitre|kapitel|b[oö]l[uü]m|ch[uư][oơ]ng|t[aậ]p|الفصل|ตอนที่|ตอน)";
const IN_TEXT = new RegExp(`(?<![\\p{L}])${WORD}[\\s._:#№-]*(\\d+(?:[.,]\\d{1,3})?)`, "iu");
const IN_URL = new RegExp(`(?<![a-zа-я])${WORD}[-_./=]*(\\d+(?:[-_.]\\d{1,2}(?!\\d))?)`, "iu");
const ASIAN = /第?\s*(\d+(?:\.\d+)?)\s*[話话回章화]/;
const plain = (u) => { try { return decodeURIComponent(u); } catch { return u; } };
const pathOf = (url) => { const u = new URL(url); return plain(u.pathname + u.search); };
const num = (s) => Number(String(s).replace(/[-_,]/, "."));

/** The chapter's number, from its name or its address. null when it has none. */
export function numberOf(text, url = "") {
  const t = IN_TEXT.exec(text) || ASIAN.exec(text) || /^\D{0,3}(\d+(?:\.\d+)?)(?!\d)/.exec(text) || (url && IN_URL.exec(pathOf(url)));
  return t ? num(t[1]) : null;
}
export const isChapter = (url, title = "") => IN_URL.test(pathOf(url)) || /[/=]chapters?[/=]/i.test(url) || (IN_TEXT.test(title) && /\d/.test(pathOf(url)));

/** An address without what differs between the chapters of one series. */
function shape(url) {
  const p = pathOf(url), m = IN_URL.exec(p), host = new URL(url).hostname;
  return host + (m ? `${p.slice(0, m.index)}*` : p.replace(/[0-9a-f]{8}-[0-9a-f-]{27}|\d+(?:[-_.]\d+)*/gi, "#"));
}
/** The series' part of an address: its longest piece with letters in it. */
function slug(url) {
  const p = pathOf(url), m = IN_URL.exec(p);
  return (m ? p.slice(0, m.index) : p).split(/[/?&=]/).map((x) => x.replace(/[-_]+$/, "").replace(/^\d+[-_]|[-_.]?[0-9a-f]{6,}$/gi, "")).filter((x) => /\p{L}{3}/u.test(x) && !/^(manga|manhwa|manhua|comics?|series|title|webtoon|read|chapters?|viewer|list)$/i.test(x)).sort((a, b) => b.length - a.length)[0] || "";
}

const DATE = /\s*(?:[•|·-]\s*)?(?:\d+\s+(?:seconds?|minutes?|mins?|hours?|days?|weeks?|months?|years?)\s+ago|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{4}[./-]\d{1,2}[./-]\d{1,2}|new|up)\s*$/i;
const tidy = (s) => { let t = s.replace(/\s+/g, " ").trim(); for (let i = 0; i < 3; i++) t = t.replace(DATE, ""); return t.trim(); };
/** The elements that hold all of these. */
const common = (list) => list.reduce((a, x) => (a ? a.filter((id) => x.up.includes(id)) : x.up), null) || [];
const groupBy = (list, key) => { const g = new Map(); for (const x of list) { const k = key(x); if (g.has(k)) g.get(k).push(x); else g.set(k, [x]); } return [...g.values()]; };
const unique = (list, key) => { const had = new Set(); return list.filter((x) => !had.has(key(x)) && had.add(key(x))); };

/** The chapters linked from a page, first to last: [{url, n, name}]. */
export function chaptersOf(page) {
  const own = shape(page.url), mine = slug(page.url).toLowerCase();
  const turns = turnLinks(page); // pages of one chapter, not chapters
  const named = page.links.filter((l) => !turns.includes(l)).filter((l) => IN_TEXT.test(l.text) || ASIAN.test(l.text) || IN_URL.test(pathOf(l.url)) || (l.option && /\d/.test(l.text)));
  const groups = groupBy(named, (l) => shape(l.url)).map((g) => {
    const s = shape(g[0].url), n = new Set(g.map((l) => l.url)).size;
    const related = s === own || (mine && s.toLowerCase().includes(mine)) || g.some((l) => l.url === page.url);
    return { g, n, related, score: n * (related ? 5 : 1) };
  }).filter((x) => (x.related ? x.n > 0 : x.n > 4)).sort((a, b) => b.score - a.score);
  if (!groups.length) return [];
  let list = groups[0].g;
  // A prologue has no number and another shape, but stands in the same list.
  if (list.length > 2) for (const rows of groupBy(list, (l) => l.path)) if (rows.length > 2) {
    const inside = common(rows)[0], urls = new Set(list.map((l) => l.url));
    const extra = page.links.filter((l) => l.path === rows[0].path && l.up.includes(inside) && !urls.has(l.url) && l.text && !turnsTo(l.url, page.url));
    if (extra.length <= Math.max(3, rows.length)) list = page.links.filter((l) => urls.has(l.url) || extra.includes(l));
  }
  const byUrl = groupBy(list, (l) => l.url).map((same) => {
    const best = same.map((l) => tidy(l.text) || l.title).map((t) => (/^(first|prev|next|last|latest|read|start|continue|new|след|пред|перв|начать|oldingi|keyingi)|^[«»←→<>\s]+$/i.test(t) && !IN_TEXT.test(t) ? "" : t)).sort((a, b) => IN_TEXT.test(b) - IN_TEXT.test(a) || (a.length < 2) - (b.length < 2) || a.length - b.length)[0] || "";
    const n = same.map((l) => numberOf(tidy(l.text), l.url)).find((x) => x !== null) ?? null;
    return { url: same[0].url, n, name: IN_TEXT.test(best) || ASIAN.test(best) || n === null ? best || plain(new URL(same[0].url).pathname.split("/").filter(Boolean).pop() || "") : `${n}${/^[\d.\s]*$/.test(best) || best.length > 60 ? "" : ` ${best}`}` };
  });
  return inOrder(byUrl);
}
/** First to last. What has no number keeps its place beside its neighbours. */
export function inOrder(list) {
  const nums = list.filter((c) => c.n !== null), down = nums.slice(1).reduce((a, c, i) => a + Math.sign(c.n - nums[i].n), 0) < 0; // most steps go down
  const rows = down ? [...list].reverse() : [...list];
  let prev = -1;
  const place = rows.map((c, i) => ({ c, i, at: c.n ?? prev + 0.0001, was: (prev = c.n ?? prev) }));
  return place.sort((a, b) => a.at - b.at || a.i - b.i).map((x) => x.c);
}

const turnsTo = (url, page) => { const a = new URL(url), b = new URL(page); return a.pathname.replace(/\/page\/\d+\/?$/, "/").replace(/\/$/, "") === b.pathname.replace(/\/page\/\d+\/?$/, "/").replace(/\/$/, "") && (/[?&](page|p)=\d+/.test(url) || /\/page\/\d+/.test(url)); };
/** Further pages of a long chapter list. */
export const moreOf = (page) => [...new Set(page.links.filter((l) => turnsTo(l.url, page.url)).map((l) => l.url))];
/** Old readers put every picture on a page of its own and list those pages in a menu. */
export const turnsOf = (page) => [...new Set(turnLinks(page).map((l) => l.url))];
function turnLinks(page) {
  for (const g of groupBy(page.links.filter((l) => l.option), (l) => l.up[0])) {
    const urls = [...new Set(g.map((l) => l.url))], n = g.map((l) => Number(/^\D{0,12}(\d+)(?:\s*\/\s*\d+)?\s*$/.exec(l.text)?.[1]));
    if (urls.length > 1 && !g.some((l) => IN_TEXT.test(l.text)) && n.every((x, i) => x === n[0] + i % urls.length) && n[0] <= 1 && urls.every((u) => shape(u) === shape(urls[0]) || u.startsWith(urls[0].replace(/\/?(1|1\.html?)?$/, "")))) return g;
  }
  return [];
}
/** The address of the series a chapter belongs to. */
export function homeOf(page) {
  const here = new URL(page.url), own = here.pathname.replace(/\/$/, ""), name = slug(page.url).toLowerCase();
  const fits = page.links.filter((l) => !l.option && !isChapter(l.url)).map((l) => ({ l, p: new URL(l.url).pathname.replace(/\/$/, "") })).filter(({ p }) => p.length > 1 && p !== own);
  const above = fits.filter(({ p }) => own.startsWith(`${p}/`) && p.split("/").length > 2 && (!name || plain(p).toLowerCase().includes(name))).sort((a, b) => b.p.length - a.p.length)[0];
  const same = name.length > 3 && fits.filter(({ p }) => plain(p).toLowerCase().split("/").some((x) => x === name || x.replace(/^\d+[-_]|[-_.]?[0-9a-f]{6,}$/g, "") === name)).sort((a, b) => a.p.length - b.p.length)[0];
  const crumb = fits.filter(({ l }) => /breadcrumb|allc|series-?title|manga-?title|comic-?title/.test(l.zone) && l.text.length > 2 && !/^(home|manga|manhwa|comics?|главная|series)$/i.test(l.text)).at(-1);
  return (above || same || crumb)?.l || null;
}
/** Other links that may lead to the full list, when homeOf() was no help. Only a page that lists this chapter counts. */
function maybeHomes(page) {
  const LIST = /all (chapters|episodes)|chapter list|episodes?|contents?|index|archive|series|web(comic|toon)s?|comics?|manga|manhwa|главы|оглавление|содержание|boblar|bölümler|cap[ií]tulos|chapitres/i;
  const here = new URL(page.url).pathname, near = (u) => { const p = new URL(u).pathname; let i = 0; while (i < p.length && p[i] === here[i]) i++; return i; };
  const list = unique(page.links.filter((l) => !l.option && l.url !== page.url && !isChapter(l.url) && LIST.test(`${l.text} ${new URL(l.url).pathname}`)), (l) => l.url);
  return list.sort((a, b) => near(b.url) - near(a.url) || a.url.length - b.url.length).slice(0, 4).map((l) => l.url);
}
/** The series' name as people write it. */
export function nameOf(page) {
  const chapter = isChapter(page.url, page.title), home = chapter && homeOf(page);
  if (home && home.text.length > 2 && home.text.length < 120 && !/^(back|info|home|all chapters?|chapters?|manga info|details|series|return)\b/i.test(home.text) && !IN_TEXT.test(home.text)) return home.text;
  const clean = (s) => {
    let t = s.split(/\s+[|»–—•]\s+|\s+-\s+(?=[^-]*$)/).find((x) => x.replace(IN_TEXT, "").trim().length > 1) || s;
    const m = IN_TEXT.exec(t) || ASIAN.exec(t);
    if (m && m.index > 2) t = t.slice(0, m.index);
    return t.replace(/^\s*(read|читать|o'qish)\s+/i, "").replace(/^\s*(?:(?:manga|manhwa|manhua|webtoon|мангу|манхву|маньхуа|онлайн)\s+)+/i, "").replace(/\s+(manga|manhwa|manhua|webtoon|online|онлайн|free)\s*$/i, "").replace(/[\s,:;|~–—-]+$/, "").trim();
  };
  return (!chapter && page.h1.length > 1 && !/^(chapters?|home|manga)$/i.test(page.h1) && clean(page.h1)) || clean(page.og) || clean(page.title) || new URL(page.url).hostname;
}

// ---- which pictures are the pages ----

const GOOD = /read|chapter|page-?break|viewer|comic|manga|webtoon|manhwa|episode|content|strip/;
const POOR = /avatar|logo|icon|related|recommend|comment|footer|header|sidebar|widget|banner|advert|\bads?\b|thumb|cover|slider|popular|trending|emoji|menu|\bnav/;
const middle = (list) => [...list].sort((a, b) => a - b)[list.length >> 1] || 0;
/** Are the files numbered one after another? */
function numbered(urls) {
  const n = urls.map((u) => Number(/(\d{1,5})\D*$/.exec(plain(u.split("?")[0]).replace(/\.\w+$/, ""))?.[1] ?? NaN));
  const up = n.slice(1).filter((x, i) => x > n[i] && x - n[i] < 4).length;
  return urls.length > 2 && up >= (urls.length - 1) * 0.7;
}
/** frames: what gather.js returned for each frame. {pages, sure}: sure is false when it is only a guess. */
export function pagesOf(frames) {
  const found = [];
  for (const f of frames) {
    for (const g of groupBy(f.images.filter((i) => i.kind !== "poster" && i.kind !== "link"), (i) => `${i.kind} ${i.path}`)) {
      const n = g.length, wide = middle(g.map((i) => i.w).filter(Boolean)), tall = middle(g.map((i) => i.h).filter(Boolean)), cards = new Set(g.map((i) => i.link).filter((l) => l && !/\.(jpe?g|png|webp)([?#]|$)/i.test(l))).size > Math.max(2, n / 2);
      const good = GOOD.test(g[0].zone), poor = POOR.test(g[0].zone) || /\/(covers?|thumbs?|thumbnails?|avatars?|logos?|icons?)\//i.test(g[0].url), line = numbered(g.map((i) => i.url));
      if ((wide && wide < 250) || cards) continue;
      found.push({ n, pages: g, frame: f, score: n * (good ? 2 : 1) * (poor ? 0.1 : 1) * (line ? 2 : 1) * (wide >= 480 ? 2 : 1) * (tall >= 700 ? 1.5 : 1), sure: !poor && ((n > 1 && (good || line)) || (n > 2 && wide >= 480) || (wide >= 480 && tall >= 700)) });
    }
    for (const l of f.lists) {
      const line = numbered(l.urls), poor = l.urls.filter((u) => /cover|thumb|avatar|logo|icon|banner/i.test(u)).length > l.urls.length / 2;
      if (poor || (!l.sure && !line)) continue;
      found.push({ n: l.urls.length, list: true, frame: f, pages: l.urls.map((url) => ({ url, more: [], spot: 0, w: 0, h: 0, ...f.images.find((i) => i.url === url) })), score: l.urls.length * (l.sure ? 4 : 2) * (line ? 2 : 1), sure: l.urls.length > 1 && (l.sure || line) });
    }
  }
  found.sort((a, b) => b.score - a.score);
  let best = found[0];
  if (!best) return { pages: [], sure: false };
  // The elements know sizes and can be read from the screen, so prefer them when they show just as much.
  if (best.list) best = found.find((x) => !x.list && x.n >= best.n && x.pages.some((p) => best.pages.some((q) => q.url === p.url))) || best;
  let pages = best.pages;
  if (!best.list && pages.length > 2) { // a first page wrapped differently from the rest
    const inside = common(pages)[0], dirs = new Set(pages.map((p) => p.url.replace(/[^/]*$/, ""))), have = new Set(pages);
    const near = best.frame.images.filter((i) => !have.has(i) && i.kind === pages[0].kind && i.up.includes(inside) && dirs.has(i.url.replace(/[^/]*$/, "")) && i.url);
    if (near.length < 4) pages = best.frame.images.filter((i) => have.has(i) || near.includes(i));
  }
  return { pages: unique(pages, (p) => p.url || p.spot).map((p) => ({ ...p, frame: best.frame.frame || 0 })), sure: best.sure };
}

/**
 * Go through a live page to its end and collect what appears on the way.
 * run(name, args): runs a function of gather.js in every frame and gives [{frameId, result}].
 */
export async function deep(run, { turn = false, tell = () => {}, stop = () => false } = {}) {
  const sleep = (ms) => {
    const own = new Promise((r) => setTimeout(r, ms));
    return globalThis.document?.hidden ? Promise.race([own, run("rest", [ms]).catch(() => own)]) : own;
  };
  const seen = new Map(); // frame -> Map key -> picture
  let frames = [];
  const look = async () => {
    frames = (await run("gather", [])).filter((x) => x.result).map((x) => ({ ...x.result, frame: x.frameId }));
    let fresh = 0;
    for (const f of frames) {
      if (!seen.has(f.frame)) seen.set(f.frame, new Map());
      const had = seen.get(f.frame);
      for (const i of f.images) { const k = `${i.path} ${i.url || i.spot}`; if (!had.has(k)) fresh++; had.set(k, { ...had.get(k), ...i, w: i.w || had.get(k)?.w || 0, h: i.h || had.get(k)?.h || 0, order: had.get(k)?.order ?? had.size }); }
    }
    tell([...seen.values()].reduce((a, x) => a + x.size, 0));
    return fresh;
  };
  /** Pictures that left the page again go back to where they were on it. */
  const whole = () => frames.map((f) => {
    const had = [...seen.get(f.frame).values()];
    return { ...f, images: had.length > f.images.length ? had.sort((a, b) => (turn ? 0 : a.y - b.y) || a.order - b.order) : f.images };
  });
  await run("step", [0]);
  await sleep(300);
  await look();
  for (let i = 0, still = 0; i < 600 && still < 3 && !stop(); i++) {
    const at = await run("step", [null]);
    await sleep(i % 3 ? 160 : 260);
    const end = at.every((x) => !x.result || x.result.end);
    if (end) await sleep(700);
    const fresh = (end || i % 2) && await look();
    still = end && !fresh ? still + 1 : 0;
  }
  if (turn && pagesOf(whole()).pages.length < 4) {
    const start = frames.find((f) => !f.frame)?.url;
    for (let i = 0, still = 0; i < 500 && still < 3 && !stop(); i++) {
      const at = await run("press", []);
      let fresh = 0;
      for (let t = 0; t < 8 && !fresh; t++) { await sleep(250); fresh = await look(); }
      still = fresh ? 0 : still + 1;
      if (at[0]?.result && start && shape(at[0].result.url) === shape(start) && numberOf("", at[0].result.url) !== numberOf("", start)) break; // already the next chapter
    }
  }
  return whole();
}

// ---- the best copy of a picture ----

/** Addresses under which a bigger copy of this picture usually stands, best first. */
export function bigger(url) {
  const out = [], u = new URL(url), h = u.hostname, put = (x) => { if (x && x !== url && !out.includes(x)) out.push(x); };
  const inner = /\/_next\/image|\/_vercel\/image|\/_ipx\//.test(u.pathname) || /^(wsrv\.nl|images\.weserv\.nl)$/.test(h) ? u.searchParams.get("url") : "";
  if (inner) put(new URL(/^[\w.-]+\.\w+\//.test(inner) ? `https://${inner}` : inner, url).href);
  const cf = /\/cdn-cgi\/image\/[^/]+\/(.+)$/.exec(u.pathname + u.search)?.[1];
  if (cf) put(new URL(/^https?:/.test(cf) ? cf : `/${cf}`, url).href);
  if (/(^|\.)twimg\.com$/.test(h) && /\/media\//.test(u.pathname)) { const x = new URL(url); x.searchParams.set("name", "orig"); put(x.href); }
  if (/pinimg\.com$/.test(h)) put(url.replace(/\/\d+x\d*(_\w+)?\//, "/originals/"));
  if (/(googleusercontent|ggpht|blogspot)\.com$/.test(h)) { put(url.replace(/\/(?:[swh]\d+(?:-[\w-]+)?)\/(?=[^/]+$)/, "/s0/")); put(url.replace(/=(?:[swh]\d+)[\w-]*$/, "=s0")); }
  if (h === "preview.redd.it") put(`https://i.redd.it${u.pathname}`);
  if (/wikimedia\.org$/.test(h)) put(url.replace(/\/thumb(\/.+)\/[^/]+$/, "$1"));
  if (/ytimg\.com$/.test(h)) put(url.replace(/\/(?:hq|mq|sd)?default(?:_\w+)?\.(jpg|webp).*$/, "/maxresdefault.$1"));
  if (/(media-amazon|ssl-images-amazon)\.com$/.test(h)) put(url.replace(/\._[^/]+_(?=\.\w+$)/, ""));
  if (/shopify\.com$|\/cdn\/shop\//.test(h + u.pathname)) put(url.replace(/_(?:\d+x\d*|\d*x\d+|small|medium|large|grande)(?:_crop_\w+)?(?=\.\w+(\?|$))/, ""));
  if (/-\d{2,4}x\d{2,4}(?=\.\w+$)/.test(u.pathname) && /wp-content|uploads/.test(u.pathname)) put(url.replace(/-\d{2,4}x\d{2,4}(?=\.\w+([?#]|$))/, ""));
  const less = new URL(url);
  for (const k of [...less.searchParams.keys()]) if (/^(w|h|width|height|resize|fit|quality|q|size|sz|crop|dpr|strip|ssl)$/i.test(k) || (k === "type" && /pstatic\.net$/.test(h))) less.searchParams.delete(k);
  if (less.searchParams.size !== u.searchParams.size && !inner && !/X-Amz-|[?&](sig|signature|token|hash|hmac|expires|s)=/i.test(url)) put(less.href);
  return out;
}

// ---- names ----

/** A name Windows and Android accept. */
export const fileName = (s, max = 110) => String(s || "").replace(/[\\/:*?"<>|~\x00-\x1f\u200b-\u200f\u202a-\u202e]+/g, " ").replace(/\s+/g, " ").replace(/^[. ]+/, "").slice(0, max).replace(/[. ]+$/, "").replace(/^(con|prn|aux|nul|com\d|lpt\d)$/i, "$1_");
export const pad = (n, width) => { const [a, b] = String(n).split("."); return a.padStart(width, "0") + (b ? `.${b}` : ""); };
/** Name of a chapter's file: readers such as Komga and Kavita understand it. */
export function chapterName(c, widest = 0) {
  const width = Math.max(3, String(Math.floor(widest)).length);
  if (c.n === null || c.n === undefined) return fileName(c.name, 70) || "Oneshot";
  const rest = String(c.name || "").replace(IN_TEXT, "").replace(ASIAN, "").replace(/^[\d.]+(?=\s|$)/, "").replace(/^(?:\s*(?:vol(?:ume)?|v|том)\.?\s*\d+)?[\s:.,–—-]*/i, "").trim();
  return `Ch.${pad(c.n, width)}${rest.length > 2 && rest.length < 60 ? ` ${fileName(rest, 60)}` : ""}`;
}
/** "1-20, 25": which chapters. null when it cannot be read. */
export function parseRange(text) {
  const parts = text.split(/[,;\s]+(?![-–])/).map((x) => x.trim()).filter(Boolean).map((x) => /^(\d+(?:\.\d+)?)?\s*([-–])?\s*(\d+(?:\.\d+)?)?$/.exec(x));
  if (!parts.length || parts.some((p) => !p || (!p[1] && !p[3]))) return null;
  const spans = parts.map(([, a, dash, b]) => (dash ? [a ? Number(a) : 0, b ? Number(b) : Infinity] : [Number(a), Number(a)]));
  return (n) => n !== null && spans.some(([a, b]) => n >= a && n <= b);
}

// ---- finding the chapters and their pages ----

const DEX = /^https:\/\/(?:www\.)?mangadex\.org\/(title|chapter)\/([0-9a-f-]{36})/;
const API = "https://api.mangadex.org";
/** net: {text(url, init), json(url), parse(html, url)}. tell(found so far). */
export async function chapterList(page, net, tell = () => {}) {
  const dex = DEX.exec(page.url);
  if (dex) return dexList(dex, net, tell);
  let name = nameOf(page);
  let list = chaptersOf(page), cover = page.cover;
  const inside = isChapter(page.url, page.title);
  let home = inside ? homeOf(page)?.url : page.url;
  tell({ name, list, cover });
  const read = async (url) => net.parse(await net.text(url), url);
  const join = (more) => { const have = new Set(list.map((c) => c.url)), names = new Map(more.map((c) => [c.url, c])); list = list.map((c) => (IN_TEXT.test(c.name) ? c : names.get(c.url) || c)); /* "Next" gets its real name */ const fresh = more.filter((c) => !have.has(c.url)); if (fresh.length) list = inOrder(inOrder(list.concat(fresh))); return fresh.length; };
  try {
    let first = inside ? home && await read(home).catch(() => null) : page;
    const lists = (p) => p && (p.madara || chaptersOf(p).some((c) => c.url === page.url));
    if (inside && !lists(first)) for (const url of maybeHomes(page)) {
      const p = await read(url).catch(() => null);
      if (!lists(p) || (first && chaptersOf(p).length <= chaptersOf(first).length)) continue;
      first = p; home = url;
      name = nameOf(p);
      break;
    }
    if (!first) return { name, list, cover };
    if (inside) { cover = first.cover || cover; const its = chaptersOf(first); if (its.length >= list.length) { const old = list; list = its; join(old.filter((c) => c.url === page.url)); } else join(its); }
    if (first.madara && list.length < 3) { // the Madara theme loads its list separately
      const html = await net.text(`${home.split("?")[0].replace(/\/$/, "")}/ajax/chapters/`, { method: "POST" }).catch(() => net.text(new URL("/wp-admin/admin-ajax.php", home).href, { method: "POST", body: new URLSearchParams({ action: "manga_get_chapters", manga: first.madara }) }));
      join(chaptersOf(net.parse(html, home)));
    }
    tell({ name, list, cover });
    const todo = moreOf(first), done = new Set([home, `${home}${home.includes("?") ? "&" : "?"}page=1`]);
    for (let i = 0; i < todo.length && i < 80; i++) {
      if (done.has(todo[i])) continue;
      done.add(todo[i]);
      const next = await read(todo[i]);
      if (join(chaptersOf({ ...next, url: home }))) for (const u of moreOf(next)) if (!todo.includes(u)) todo.push(u);
      tell({ name, list, cover });
    }
  } catch { /* what the page itself shows stays */ }
  return { name, list, cover };
}
async function dexList([, kind, id], net, tell) {
  const title = (m) => { const t = m.attributes?.title || {}; return t.en || Object.values(t)[0] || "MangaDex"; };
  let manga = id;
  if (kind === "chapter") manga = (await net.json(`${API}/chapter/${id}`)).data.relationships.find((r) => r.type === "manga").id;
  const m = (await net.json(`${API}/manga/${manga}?includes[]=cover_art`)).data, art = m.relationships.find((r) => r.type === "cover_art")?.attributes?.fileName;
  const out = { name: title(m), cover: art ? `https://uploads.mangadex.org/covers/${manga}/${art}` : "", list: [] };
  for (let offset = 0, total = 1; offset < total; offset += 500) {
    const r = await net.json(`${API}/manga/${manga}/feed?limit=500&offset=${offset}&order[chapter]=asc&includes[]=scanlation_group`);
    total = r.total;
    for (const c of r.data) {
      const a = c.attributes, n = a.chapter === null ? null : Number(a.chapter);
      if (a.externalUrl || !a.pages || out.list.some((x) => x.n === n && x.lang === a.translatedLanguage && n !== null)) continue; // read elsewhere, or a second translation
      out.list.push({ url: `https://mangadex.org/chapter/${c.id}`, n, lang: a.translatedLanguage, name: [a.volume && `Vol.${a.volume}`, a.chapter !== null && `Ch.${a.chapter}`, a.title].filter(Boolean).join(" ") || "Oneshot" });
    }
    tell(out);
  }
  return out;
}

/** The pages of one chapter. net as above, and visit(url): goes through the page in a window of its own. */
export async function chapterPages(c, net) {
  const dex = DEX.exec(c.url);
  if (dex) {
    const r = await net.json(`${API}/at-home/server/${dex[2]}`);
    return { pages: r.chapter.data.map((f) => ({ url: `${r.baseUrl}/data/${r.chapter.hash}/${f}`, more: [] })) };
  }
  let best = { pages: c.pages || [], sure: !!c.pages?.length };
  try {
    const page = net.parse(await net.text(c.url), c.url), r = pagesOf([page]), turns = turnsOf(page);
    if (turns.length > Math.max(2, r.pages.length)) {
      const list = [];
      for (const u of turns) list.push(...(u === c.url ? r : pagesOf([net.parse(await net.text(u), u)])).pages.slice(0, 1));
      if (list.length === turns.length) return { pages: unique(list, (p) => p.url) };
    }
    if (r.sure && r.pages.length > 1 && r.pages.length >= best.pages.length) {
      // Some sites put only the first few pages into the text. A short chapter is checked in a window, once for the whole job.
      if (net.whole || (r.pages.length > 4 && !net.partial)) return { pages: r.pages };
      best = { pages: r.pages, sure: true, plain: true };
    } else if (r.sure && best.pages.length) net.partial = true;
  } catch (e) { if (/abort/i.test(e.name)) throw e; /* a site that refuses plain requests: open it properly */ }
  let seen, unsure = false;
  try { seen = pagesOf(await net.visit(c.url)); } catch (e) { if (!best.sure || /abort/i.test(e.name)) throw e; seen = { pages: [] }; unsure = true; }
  if (seen.pages.length > best.pages.length || (seen.pages.length && !best.sure)) { net.partial ||= !!best.plain; return { ...seen, visited: true }; }
  if (!best.pages.length) throw new Error("NOPAGES");
  if (best.plain && !net.partial && !unsure) net.whole = true;
  return { pages: best.pages, unsure };
}
