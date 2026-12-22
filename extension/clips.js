// The videos a page links to (a playlist, a channel, search results), to tick and download together.
import { T } from "./i18n.js";
import { step, videos } from "./gather.js";
import { place } from "./had.js";
import { MOBILE } from "./settings.js";
import { h, ask, goButtons, had, option, render, setting, settings, show, tab, toast, view } from "./popup.js";

let clips = [], on = new Set(), open = false, seeking = false, query = "", last = -1, turn = 0;
const inPage = async (func) => (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func }).catch(() => []))[0]?.result;

export async function findClips() {
  const mine = ++turn;
  clips = []; on = new Set(); open = seeking = false; query = ""; last = -1;
  if (!/^https?:/.test(tab?.url)) return;
  for (const wait of [0, 1500, 2500, 4000]) { // a page that is still being drawn has its list later
    await new Promise((r) => setTimeout(r, wait));
    const list = await inPage(videos) || [];
    if (mine !== turn || seeking) return;
    if (list.length <= clips.length) continue;
    clips = list;
    if (view === "video") render();
  }
}
/** Scroll the page on until no more videos appear in it. */
async function seek() {
  const mine = turn;
  seeking = true; render();
  for (let still = 0, n = 0; still < 5 && n < 400 && seeking && mine === turn; n++) {
    const at = await inPage(step);
    await new Promise((r) => setTimeout(r, 450));
    const known = new Set(clips.map((c) => c.url)), more = (await inPage(videos) || []).filter((c) => !known.has(c.url));
    if (mine !== turn) return;
    still = more.length || (at && !at.end) ? 0 : still + 1; // only the end of the page counts
    if (more.length) { clips = [...clips, ...more]; render(); }
  }
  if (mine === turn) { seeking = false; render(); }
}

export const clipsOpen = () => open;
/** The way into the list. Nothing when the page has no list. */
export const clipsButton = () => clips.length > 2 && h("button.more.clips", { onclick: () => { open = true; render(); } }, h("b", { textContent: T`Sahifadagi videolar: ${clips.length}` }), h("span", { textContent: T`Tanlab yuklash` }));

export function clipsView() {
  const fits = (c) => c.title.toLowerCase().includes(query), old = (c) => had.has(place(c.url));
  const shown = clips.filter(fits), chosen = clips.filter((c) => on.has(c.url)), fresh = shown.filter((c) => !old(c));
  const pick = (list) => { on = new Set(list.map((c) => c.url)); render(); };
  const row = (c, i) => h("label.chapter.clip", {}, h("input", { type: "checkbox", id: `clip-${c.url}`, checked: on.has(c.url), onclick: (e) => {
    const [a, b] = e.shiftKey && last >= 0 ? [Math.min(last, i), Math.max(last, i)] : [i, i];
    for (const x of shown.slice(a, b + 1)) if (e.target.checked) on.add(x.url); else on.delete(x.url);
    last = i;
    render();
  } }), h("i.tick"),
    c.face ||= h("span.face", {}, /^https?:/.test(c.pic) && h("img", { src: c.pic, alt: "", loading: "lazy", decoding: "async", referrerPolicy: "no-referrer", onerror: (e) => e.target.remove() }), c.time && h("small", { textContent: c.time })),
    h("span", { title: c.title }, c.title || c.url, old(c) && h("em", { textContent: T`yuklangan` })));
  const get = (container, audio) => ask("batch", { items: chosen.map(({ url, title }) => ({ url, title })), container, audio }).then(() => { on = new Set(); open = false; show("jobs"); }, (e) => toast(e.message));
  const n = chosen.length, off = !n, name = (c) => (c === "best" ? T`Audio` : c.toUpperCase());
  return [[
    h("div.bar-top.tools", {}, h("button.more", { textContent: T`Orqaga`, onclick: () => { open = false; render(); } }),
      h("input.field", { id: "clipQuery", type: "search", value: query, placeholder: T`Video qidirish`, ariaLabel: T`Video qidirish`, oninput: (e) => { query = e.target.value.toLowerCase(); last = -1; render(); } }),
      h("button.more", { textContent: T`Hammasi`, onclick: () => pick(shown) }),
      fresh.length < shown.length && h("button.more", { textContent: T`Yangilari`, title: T`Hali yuklanmaganlarini belgilash`, disabled: !fresh.length, onclick: () => pick(fresh) }),
      n > 0 && h("button.more", { textContent: T`Tozalash`, onclick: () => pick([]) })),
    h("div.chapters", {}, shown.map(row)),
    !MOBILE && h("button.more", { textContent: seeking ? T`Qidirilmoqda. To'xtatish uchun bosing.` : T`Yana qidirish: sahifa oxirigacha aylantiriladi`, onclick: () => { if (seeking) { seeking = false; render(); } else seek(); } }),
  ], [
    goButtons([[off ? T`Videolarni belgilang` : T`${name(settings.favVideo[0])} yuklash`, off ? "" : T`${n} ta video`, () => get(settings.favVideo[0]), off], [name(settings.favAudio[0]), "", () => get(settings.favAudio[0], true), off]]),
    h("div.extra", {}, h("span", { textContent: T`Sifat` }), h("select", { ariaLabel: T`Sifat`, onchange: (e) => setting("limit", e.target.value) }, [["0", T`Eng yuqori`], ...["2160", "1440", "1080", "720", "480"].map((q) => [q, T`${q}p gacha`])].map(([v, t]) => option(v, t, String(settings.limit)))))]];
}
