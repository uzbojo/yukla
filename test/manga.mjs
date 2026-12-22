// node test/manga.mjs: the parts of the manga and picture downloads that need no browser
import assert from "node:assert/strict";
import { bigger, chapterList, chapterName, chapterPages, chaptersOf, deep, fileName, homeOf, moreOf, nameOf, numberOf, pagesOf, parseRange, turnsOf } from "../extension/manga.js";
import { Pdf, Zip, comicInfo, crc32, cutPlaces, readJpeg, readPng, sniff } from "../extension/pack.js";

const link = (url, text = "", path = "li<ul", up = [1, 2], zone = "", x = {}) => ({ url, text, title: "", option: false, path, up, zone, ...x });
const page = (url, x = {}) => ({ url, title: "", og: "", h1: "", cover: "", lang: "", madara: "", images: [], lists: [], links: [], ...x });
const img = (url, x = {}) => ({ url, more: [], kind: "img", spot: 0, link: "", w: 0, h: 0, y: 0, alt: "", path: "div<body", up: [5, 6], zone: "", ...x });

// numbers
for (const [t, u, n] of [["Chapter 12.5", "", 12.5], ["Ch. 7 - The end", "", 7], ["12-bob", "", 12], ["Глава 101", "", 101], ["第12話", "", 12], ["Vol.3 Ch.21", "", 21], ["Read", "https://a.b/x/chapter-10-5/", 10.5], ["Bölüm 4", "", 4], ["Prologue", "https://a.b/x/prologue", null], ["", "https://a.b/solo-chapter-179", 179], ["Episode 3", "", 3], ["Tập 9", "", 9]]) assert.equal(numberOf(t, u), n, t || u);

// a chapter list: newest first, twice on the page, with dates, other series beside it, a prologue without a number
const S = "https://m.x/manga/solo-max/";
const rows = [...[3, 2.5, 2, 1].map((n) => link(`${S}chapter-${String(n).replace(".", "-")}/`, `Chapter ${n} 3 days ago`)), link(`${S}prologue/`, "Prologue")];
const others = [1, 2, 3, 4, 5, 6].map((n) => link(`https://m.x/manga/other-${n}/chapter-9/`, "Chapter 9", "div<aside", [9]));
const series = page(S, { h1: "Solo Max", links: [link(`${S}chapter-1/`, "Read First", "a<div", [8]), ...rows, ...others] });
assert.deepEqual(chaptersOf(series).map((c) => [c.n, c.name]), [[null, "Prologue"], [1, "Chapter 1"], [2, "Chapter 2"], [2.5, "Chapter 2.5"], [3, "Chapter 3"]]);
const inside = page(`${S}chapter-2/`, { title: "Solo Max - Chapter 2 - MangaX", links: [link(S, "Solo Max", "li<ol", [3], "breadcrumb"), link(`${S}chapter-3/`, "Next"), link(`${S}chapter-1/`, "Prev"), ...others] });
assert.equal(homeOf(inside).url, S);
assert.equal(nameOf(inside), "Solo Max");
assert.equal(nameOf(page("https://m.x/solo-max-chapter-2/", { title: "Read Solo Max Chapter 2 | MangaX" })), "Solo Max");
assert.deepEqual(moreOf(page(S, { links: [link(`${S}?page=2`), link(`${S}?page=3`), link("https://m.x/?page=2")] })), [`${S}?page=2`, `${S}?page=3`]);

// addresses made of ids, as in one page apps
const ids = [1, 2, 3, 4, 5].map((n) => link(`https://n.x/title/80-hero/${1000 + n * 7}-en`, `Ch. ${n}`));
assert.deepEqual(chaptersOf(page("https://n.x/title/80-hero", { links: ids })).map((c) => c.n), [1, 2, 3, 4, 5]);

// pages against covers, avatars and advertisements
const strip = [1, 2, 3, 4, 5].map((n) => img(`https://c.x/9/${n}.jpg`, { zone: "reading-content", w: 800, h: 1200 }));
const cards = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => img(`https://c.x/cover/${n}.jpg`, { path: "a<li", up: [7], link: `https://m.x/manga/${n}`, w: 300, h: 400, zone: "related" }));
const got = pagesOf([page(`${S}chapter-2/`, { images: [img("https://c.x/logo.png", { path: "a<header", w: 300 }), ...cards, ...strip] })]);
assert.deepEqual([got.sure, got.pages.map((p) => p.url)], [true, strip.map((p) => p.url)]);
const list = pagesOf([page(`${S}chapter-2/`, { images: [strip[0], ...cards], lists: [{ sure: true, urls: strip.map((p) => p.url) }] })]);
assert.equal(list.pages.length, 5);
assert.equal(pagesOf([page(S, { images: cards })]).sure, false);
const turns = [1, 2, 3].map((n) => link(`https://o.x/r/naruto/5/${n}`, String(n), "option<select", [4], "", { option: true }));
assert.equal(turnsOf(page("https://o.x/r/naruto/5/1", { links: turns })).length, 3);
assert.equal(turnsOf(page("https://o.x/r/naruto/5/1", { links: turns.map((l, i) => ({ ...l, text: `Chapter ${i + 1}` })) })).length, 0);

// the whole list: from a chapter to its series, over a second page; and a page that only a live window shows whole
const site = { [S]: page(S, { h1: "Solo Max", links: [...rows, link(`${S}?page=2`, "2")] }), [`${S}?page=2`]: page(`${S}?page=2`, { links: [4, 5, 6].map((n) => link(`${S}chapter-${n}/`, `Chapter ${n}`)) }) };
const net = { text: async (u) => { if (!site[u]) throw new Error("HTTP Error 404"); return u; }, parse: (u) => site[u], visit: async () => { net.visits = (net.visits || 0) + 1; return [page(`${S}chapter-1/`, { images: strip })]; } };
assert.deepEqual((await chapterList(inside, net)).list.map((c) => c.n), [null, 1, 2, 2.5, 3, 4, 5, 6]);
site[`${S}chapter-1/`] = page(`${S}chapter-1/`, { images: strip.slice(0, 2) });
assert.equal((await chapterPages({ url: `${S}chapter-1/` }, net)).pages.length, 5);
site[`${S}chapter-3/`] = page(`${S}chapter-3/`, { images: strip });
net.visits = 0; delete net.partial;
assert.deepEqual([(await chapterPages({ url: `${S}chapter-3/` }, net)).pages.length, net.visits], [5, 0]);
await assert.rejects(chapterPages({ url: `${S}none/` }, { ...net, visit: async () => [page(S)] }), /NOPAGES/);

// best copies
for (const [a, b] of [
  ["https://pbs.twimg.com/media/A.jpg?name=small", "https://pbs.twimg.com/media/A.jpg?name=orig"],
  ["https://i.pinimg.com/736x/a/b.jpg", "https://i.pinimg.com/originals/a/b.jpg"],
  ["https://a.b/wp-content/uploads/x-300x200.jpg", "https://a.b/wp-content/uploads/x.jpg"],
  ["https://a.b/_next/image?url=https%3A%2F%2Fc.d%2Fp.png&w=640&q=75", "https://c.d/p.png"],
  ["https://a.b/cdn-cgi/image/width=300/img/p.png", "https://a.b/img/p.png"],
  ["https://blogger.googleusercontent.com/img/b/x/s320/1.jpg", "https://blogger.googleusercontent.com/img/b/x/s0/1.jpg"],
  ["https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/X.jpg/300px-X.jpg", "https://upload.wikimedia.org/wikipedia/commons/a/ab/X.jpg"],
  ["https://webtoon-phinf.pstatic.net/1.jpg?type=q90", "https://webtoon-phinf.pstatic.net/1.jpg"],
]) assert.equal(bigger(a)[0], b, a);
assert.deepEqual(bigger("https://a.b/1.jpg"), []);
assert.deepEqual(bigger("https://a.b/1.jpg?w=3&token=x"), []); // a signed address must stay as it is

// names and ranges
assert.equal(fileName('A/B: "C"?..'), "A B C");
assert.equal(fileName("con"), "con_");
assert.equal(chapterName({ n: 7, name: "Chapter 7: The Gate" }), "Ch.007 The Gate");
assert.equal(chapterName({ n: 12.5, name: "Chapter 12.5" }, 1200), "Ch.0012.5");
assert.equal(chapterName({ n: null, name: "Prologue" }), "Prologue");
const fits = parseRange("1-3, 7");
assert.deepEqual([0, 1, 2.5, 3, 4, 7, null].filter(fits), [1, 2.5, 3, 7]);
assert.ok(parseRange("5-")(900)); assert.equal(parseRange("abc"), null); assert.equal(parseRange(""), null);

// files
assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
const zip = new Zip(new Date(2026, 0, 2, 3, 4, 6)); zip.add("001 так.jpg", new Uint8Array([1, 2, 3]));
const z = new DataView(await zip.finish("").arrayBuffer());
assert.equal(z.getUint32(0, true), 0x04034b50); assert.equal(z.getUint32(z.byteLength - 22, true), 0x06054b50); assert.equal(z.getUint16(z.byteLength - 12, true), 1);
assert.match(new TextDecoder().decode(comicInfo({ Title: "A & <b>", Number: 0, Web: "" })), /<Title>A &#38; &#60;b&#62;<\/Title>\n {2}<Number>0<\/Number>\n<\/ComicInfo>/);
assert.equal(sniff(new TextEncoder().encode("<!doctype html><html>")), "");
const jpg = new Uint8Array([255, 216, 255, 224, 0, 4, 0, 0, 255, 192, 0, 17, 8, 0, 50, 0, 40, 3, 1, 34, 0, 2, 17, 1, 3, 17, 1, 255, 217]);
assert.deepEqual([sniff(jpg), readJpeg(jpg)], ["jpg", { h: 50, w: 40, colors: 3, bits: 8, turned: false }]);
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");
assert.deepEqual([readPng(png).w, readPng(png).color, readPng(png).data[0].length], [1, 2, 12]);
const pdf = new Pdf("Ўзбек");
pdf.mark("Ch.1"); await pdf.add(jpg, "jpg"); pdf.mark("Ch.2"); await pdf.add(new Uint8Array(png), "png");
const text = Buffer.from(await pdf.finish().arrayBuffer()).toString("latin1");
for (const [, n, at] of [...text.matchAll(/^(\d{10}) 00000 n $/gm)].map((x, i) => [0, i + 1, Number(x[1])])) assert.ok(text.startsWith(`${n} 0 obj`, at), `object ${n}`);
assert.ok(text.startsWith("xref", Number(/startxref\n(\d+)/.exec(text)[1])) && /\/Count 2/.test(text));

// A reader that shows one page at a time. Its first page is also the cover in the list beside it: it must not be lost.
{
  let n = 1;
  const file = (k) => `https://c.x/2_${k}.jpg`, wait = globalThis.setTimeout;
  const run = async (name) => {
    if (name === "press") n = Math.min(8, n + 1);
    if (name !== "gather") return [{ frameId: 0, result: { end: true, url: "https://m.x/paged/chapter/2" } }];
    return [{ frameId: 0, result: page("https://m.x/paged/chapter/2", { images: [img(file(n), { path: "div<body", w: 1000, h: 1500 }), ...[1, 3, 4].map((k) => img(k === 1 ? file(1) : `https://c.x/${k}_1.jpg`, { path: "a<aside<body", up: [9], w: 1000, h: 1500, link: `https://m.x/s/${k}` }))] }) }];
  };
  globalThis.setTimeout = (f) => wait(f, 0);
  const seen = pagesOf(await deep(run, { turn: true }));
  globalThis.setTimeout = wait;
  assert.deepEqual(seen.pages.map((p) => p.url), [1, 2, 3, 4, 5, 6, 7, 8].map(file));
}
// Long strips are cut between drawings, and nothing is lost
const quiet = (y) => y % 1000 < 40;
const at = cutPlaces(quiet, 800, 5000);
assert.deepEqual([at[0], at.at(-1)], [0, 5000]);
assert.ok(at.slice(1, -1).every(quiet) && at.every((y, i) => !i || (y > at[i - 1] && y - at[i - 1] <= 1160 * 1.15)), String(at));
assert.deepEqual(cutPlaces(() => false, 100, 400), [0, 145, 290, 400]); // no quiet place: cut anyway
console.log("ok");
