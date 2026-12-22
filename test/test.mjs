// node test/test.mjs
import assert from "node:assert/strict";
import { parse, convert, merge, FORMATS } from "../extension/subs.js";
import * as m from "../extension/media.js";
import { PRESETS, look, contrast, veilFor } from "../extension/themes.js";
import { TEXTS, T, tr, setLang, uiLang } from "../extension/i18n.js";
import { BUILD, complete } from "../extension/settings.js";
import { place } from "../extension/had.js";
import fs from "node:fs";

const want = [{ start: 1, end: 2.5, text: "Salom & hi" }, { start: 3661.25, end: 3662, text: "ikki\nqator" }];
const src = {
  vtt: "WEBVTT\n\nNOTE x\n\n00:01.000 --> 00:02.500 align:start\n<v Ali>Salom &amp; hi</v>\n\nid7\n01:01:01.250 --> 01:01:02.000\nikki\nqator\n",
  srt: "\uFEFF1\r\n00:00:01,000 --> 00:00:02,500\r\n<i>Salom &amp; hi</i>\r\n\r\n2\r\n01:01:01,250 --> 01:01:02,000\r\nikki\r\nqator\r\n",
  ttml: '<?xml version="1.0"?><tt xmlns="http://www.w3.org/ns/ttml" ttp:tickRate="1000"><body><p begin="1000t" end="2.5s">Salom &amp; hi</p>\n<p xml:id="a" begin="01:01:01.250" dur="750ms">ikki<br/>qator</p></body></tt>',
  srv3: '<timedtext format="3"><body><p t="1000" d="1500"><s>Salom</s> &amp; hi</p><p t="3661250" d="750">ikki\nqator</p></body></timedtext>',
  json3: JSON.stringify({ events: [{ tStartMs: 0, id: 1 }, { tStartMs: 1000, dDurationMs: 1500, segs: [{ utf8: "Salom" }, { utf8: " & hi" }] }, { tStartMs: 3661250, dDurationMs: 750, segs: [{ utf8: "ikki\nqator" }] }] }),
  ass: "[Events]\nDialogue: 0,0:00:01.00,0:00:02.50,D,,0,0,0,,{\\i1}Salom & hi\nDialogue: 0,1:01:01.25,1:01:02.00,D,,0,0,0,,ikki\\Nqator\n",
};
for (const [k, v] of Object.entries(src)) assert.deepEqual(parse(v), want, k);
assert.deepEqual(parse("WEBVTT\n\n1\n00:00:00.000 --> 00:00:00.001\n00:00:01.000 --> 00:00:02.500\nSalom &amp; hi\n"), [want[0]]);
for (const k of ["srt", "vtt", "ass"]) assert.deepEqual(parse(convert(want, k)), want, "round trip " + k);
for (const k in FORMATS) assert.ok(convert([], k) !== undefined);
assert.equal(convert(want, "txt"), "Salom & hi\nikki qator\n");
assert.equal(convert(want, "timed"), "[00:01] Salom & hi\n[01:01:01] ikki qator\n");
assert.equal(convert(want, "lrc").split("\n")[1], "[61:01.25]ikki qator");
assert.match(convert([{ start: 0, end: 1, text: '=1+"a"' }], "csv"), /"'=1\+""a"""/);
assert.deepEqual(parse(JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 5000, segs: [{ utf8: "a" }] }, { tStartMs: 2000, dDurationMs: 1000, segs: [{ utf8: "b" }] }] }))[0].end, 2);

const kind = (...a) => m.classify(...a)?.kind;
assert.equal(kind("https://a.b/x/master.m3u8?t=1"), "hls");
assert.equal(kind("https://a.b/play", "application/vnd.apple.mpegurl"), "hls");
assert.equal(kind("https://a.b/m.mpd"), "dash");
assert.equal(kind("https://a.b/v.mp4", "video/mp4", 5e6), "file");
assert.equal(kind("https://a.b/v.mp4", "video/mp4", 5e3), undefined);
assert.equal(kind("https://a.b/seg-1.ts", "video/mp2t", 5e6), undefined);
assert.equal(kind("https://a.b/en.vtt"), "sub");
assert.equal(kind("https://a.b/thumbnails.vtt"), undefined);
assert.equal(kind("https://a.b/12.vtt"), undefined);
assert.equal(kind("https://a.b/page.html", "text/html"), undefined);
assert.equal(kind("https://a.b/video.mp4", "text/html", 5e6), undefined);

const v = { format_id: "137", vcodec: "avc1.64", acodec: "none", width: 1080, height: 1920, fps: 60, tbr: 4500 };
assert.equal(m.quality(v), "1080p60");
assert.equal(m.videoSpec(v, "mp4"), "137+ba[ext=m4a]/137+ba/137");
assert.equal(m.videoSpec(v, "mkv", "uz"), "137+ba[language=uz]/137+ba/137");
assert.equal(m.videoSpec({ ...v, acodec: "mp4a" }, "mp4"), "137");
assert.equal(m.bytes(v, 10), 5625000);
assert.equal(m.bestSpec(0, "mkv"), "bv*+ba/b");
assert.equal(m.bestSpec(720, "mp4"), "bv*[height<=720]+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720]/bv*+ba/b");
const low = { ...v, format_id: "1", width: 720, height: 1280, tbr: 9000 };
assert.deepEqual(m.sortVideo([low, v], "quality").map((f) => f.format_id), ["137", "1"]);
assert.deepEqual(m.sortVideo([v, low], "bitrate").map((f) => f.format_id), ["1", "137"]);
assert.equal(m.preferred([v, low], 720).format_id, "1");
assert.deepEqual(m.chaptersIn("Hi\n0:00 Kirish\n01:05 - Birinchi qism\n(1:02:03) Oxiri\nhttps://a.b", 4000), [{ start_time: 0, title: "Kirish" }, { start_time: 65, title: "Birinchi qism" }, { start_time: 3723, title: "Oxiri" }]);
assert.deepEqual(m.chaptersIn("0:00 a\n0:50 b\n0:20 c", 100), []); // not in order: no chapters
assert.deepEqual(m.chaptersIn("0:00 a\n0:50 b\n2:20 c", 100), []); // longer than the video
assert.equal(place("https://youtu.be/abc?si=1"), place("https://m.youtube.com/watch?list=x&v=abc&t=5s"));
assert.equal(place("https://www.a.b/x/?utm_source=q#z"), place("https://a.b/x"));
assert.notEqual(place("https://a.b/x?id=1"), place("https://a.b/x?id=2"));
assert.equal(m.parseTime("1:02:03"), 3723); assert.equal(m.parseTime("x"), null); assert.equal(m.parseTime(""), "");
assert.equal(m.explain("ERROR: [youtube] x: Sign in to confirm you’re not a bot. Use --cookies").fix, "cookies");
assert.equal(m.explain("Specified native messaging host not found.").fix, "install");
assert.deepEqual(merge([{ start: 0, end: 2, text: "bir\nikki" }, { start: 2, end: 4, text: "uch" }], [{ start: 0.2, end: 2.1, text: "one two" }, { start: 2.1, end: 3, text: "th" }, { start: 3, end: 4, text: "ree" }, { start: 9, end: 10, text: "end" }]).map((c) => c.text),
  ["bir ikki\none two", "uch\nth ree", "end"]);

const job = (x = {}) => ({ src: { url: "https://a.b/v" }, opts: {}, fallback: true, ...x });
const way = (raw, j, x = {}) => m.nextWay(raw, j, x);
assert.equal(way("HTTP Error 403", job(), { stream: {} }), "stream");
assert.equal(way("HTTP Error 403", job({ src: { url: "https://a.b/v", stream: true } }), { stream: {} }), "player");
assert.equal(way("HTTP Error 403", job({ capture: true })), "");
assert.equal(way("HTTP Error 403", job({ opts: { from: 5 } })), "");
assert.equal(way("HTTP Error 403", job({ fallback: false })), "");
assert.equal(way("Sign in to confirm", job(), { session: true }), "session");
assert.equal(way("Sign in to confirm", job({ src: { url: "https://www.youtube.com/watch?v=1" } }), { session: true }), "player");
assert.equal(way("Read timed out", job()), "again");
assert.equal(way("Read timed out", job({ tries: 2 })), "player");
assert.equal(way("This video is DRM protected", job(), { stream: {} }), "");
assert.equal(way("Unable to download video subtitles: 429", job({ opts: { subLang: "uz" } })), "nosubs");

assert.deepEqual(m.sortAudio([{ vcodec: "none", acodec: "?", language: "uz", language_preference: 9 }, { vcodec: "none", acodec: "opus", abr: 139, language: "uz" }, { vcodec: "none", acodec: "?", language: "en" }]).map((f) => f.abr), [139, undefined]);
const rows = [["1080", "avc1", 4000], ["1080", "vp9", 2000], ["720", "avc1", 1500]].map(([h, vcodec, tbr]) => ({ height: +h, vcodec, acodec: "none", tbr }));
assert.deepEqual(m.compact(rows, "mp4").map((f) => f.tbr), [4000, 1500]);
assert.deepEqual(m.compact(rows, "webm").map((f) => f.tbr), [2000, 1500]);

for (const id in PRESETS) { // every shipped theme is readable, buttons included
  const t = look({ theme: id }, false);
  assert.equal(t.low, 0, id);
  assert.ok(contrast(t.on, t.accent) >= 4.5, id + " button");
}
assert.equal(look({ theme: "system" }, true).id, "dark");
assert.equal(look({ theme: "gone" }, false).id, "light");
assert.ok(look({ theme: "x", themes: [{ id: "x", name: "X", bg: "#888888", bg2: "#777777", ink: "#999999", accent: "#ff0000" }] }).low);

const proxy = "https://www.coursera.org/api/subtitleAssetProxy.v1/-U7Frg5iR7eOxa4OYne3mA?expiry=1&fileExtension=";
assert.equal(kind(proxy + "vtt", "text/plain"), "sub");
assert.equal(kind(proxy + "vtt", "text/vtt"), "sub");
assert.equal(kind("https://a.b/captions/app.js", "text/plain"), undefined);
assert.equal(kind("https://a.b/api/captions/12", "application/json"), undefined);
assert.equal(kind("https://a.b/x?format=json", "text/plain"), undefined);
const yt = m.fromYouTube({ videoDetails: { title: "T", author: "A", lengthSeconds: "60" }, streamingData: { adaptiveFormats: [
  { itag: 137, mimeType: 'video/mp4; codecs="avc1.64"', height: 1080, width: 1920, fps: 30, qualityLabel: "1080p", averageBitrate: 4e6 },
  { itag: 248, mimeType: 'video/webm; codecs="vp9"', height: 1080, width: 1920, fps: 30, qualityLabel: "1080p", averageBitrate: 2e6 },
  { itag: 251, mimeType: 'audio/webm; codecs="opus"', averageBitrate: 13e4 }] },
  captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ languageCode: "uz", kind: "asr", name: { simpleText: "Uzbek" } }] } } });
assert.deepEqual(yt.formats.map((f) => [f.format_id, m.kbps(f)]), [["137", 4000], ["248", 2000], ["251", 130]]);
assert.equal(yt.autoSubs[0].lang, "uz");
assert.deepEqual(yt.formats.map((f) => m.codec(m.isAudio(f) ? f.acodec : f.vcodec)), ["H.264", "VP9", "OPUS"]);
assert.ok(m.videoSpec(yt.formats[1], "mp4").startsWith("248+ba[ext=m4a]/248+ba/248/bv*[height=1080][vcodec^=vp9]+ba[ext=m4a]/"));
assert.ok(/^[A-Za-z0-9_(][\w\-.+[\]<>=/()*:,!^$~|{} @]*$/.test(m.videoSpec(yt.formats[1], "mp4"))); // what the helper lets through

// Playlists read in the popup
const hls = m.fromHls(`#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="x",URI="a.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=5000000,AVERAGE-BANDWIDTH=4000400,RESOLUTION=1920x1080,FRAME-RATE=50.000,CODECS="avc1.640028,mp4a.40.2",AUDIO="a"
hi.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360
lo.m3u8`);
assert.deepEqual(hls.formats.map((f) => [m.quality(f), m.kbps(f), f.acodec]), [["1080p50", 4000.4, "none"], ["360p", 900, ""]]);
assert.equal(hls.formats[0].format_id, "bv*[height=1080][tbr>3999][tbr<4001]");
assert.equal(m.fromHls("#EXTM3U\n#EXTINF:4.5,\na.ts\n#EXTINF:5.5,\nb.ts\n#EXT-X-ENDLIST").duration, 10);
assert.equal(m.fromHls("<html>"), null);
assert.ok(m.fromHls('#EXTM3U\n#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,URI="skd://x"\n#EXT-X-STREAM-INF:BANDWIDTH=9\na').formats[0].has_drm);
const dash = m.fromDash('<MPD mediaPresentationDuration="PT1M2.5S"><AdaptationSet mimeType="video/mp4" frameRate="30000/1001"><Representation codecs="avc1.4d" width="1280" height="720" bandwidth="2000000"/></AdaptationSet><AdaptationSet contentType="audio" lang="uz"><Representation bandwidth="128000"/></AdaptationSet></MPD>');
assert.deepEqual([dash.duration, dash.formats.map((f) => [m.isAudio(f), m.kbps(f), f.language])], [62.5, [[false, 2000, undefined], [true, 128, "uz"]]]);
assert.ok(m.beats(hls, dash) && !m.beats(dash, hls));

// Settings of any age are completed, whoever reads them
assert.equal(BUILD, JSON.parse(fs.readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf8")).version);
const aged = complete({ subFormat: "vtt", container: "mkv", font: "serif" }, "en");
assert.deepEqual([aged.ui, aged.motion, aged.font, aged.size, aged.favSubs, aged.favVideo, aged.favLangs], ["uz", "on", "Sitka Text", 14, ["vtt"], ["mkv"], ["uz", "en", "ru"]]);
assert.deepEqual([complete({}, "ru").ui, complete({}, "ru").favLangs], ["auto", ["ru", "en"]]);

// Subtitles ticked by the user
const subs = [{ key: "m:uz", lang: "uz" }, { key: "m:en", lang: "en" }, { key: "u1", lang: "ru" }];
const keys = (...a) => m.chosenSubs(...a).map((s) => s.key);
assert.deepEqual(keys(subs, undefined, subs.slice(0, 2)), ["m:uz", "m:en"]);
assert.deepEqual(keys(subs, new Map([["m:en", "en"]]), subs), ["m:en"]);
assert.deepEqual(keys(subs, new Map(), subs), []);
assert.deepEqual(keys(subs, new Map([["a:ru-orig", "ru-orig"], ["gone", undefined]]), subs), ["u1"]); // the list was loaded again under other names

// Every text on screen has an English and a Russian version, with the same values in it.
const used = new Set([...Object.values(PRESETS).map((x) => x[0]), ...Object.values(FORMATS).map((x) => x[0]).filter((x) => x !== x.toUpperCase())]);
const read = (f) => fs.readFileSync(new URL(`../extension/${f}`, import.meta.url), "utf8");
/** The text of a template literal that starts at i, with ${...} turned into {n}. */
function template(s, i) {
  let out = "", n = 0;
  while (s[i] !== "`") {
    if (!s.startsWith("${", i)) { out += s[i++]; continue; }
    out += `{${n++}}`;
    let depth = 1;
    for (i += 2; depth; i++) if (s[i] === "`") i = template(s, i + 1)[1]; else depth += { "{": 1, "}": -1 }[s[i]] || 0;
  }
  return [out, i];
}
for (const f of ["popup.js", "shelf.js", "clips.js", "book.js", "media.js", "background.js", "../mobile/engine.js"]) { const s = read(f); for (const x of s.matchAll(/\b[TK]`/g)) used.add(template(s, x.index + 2)[0]); }
for (const x of read("popup.html").matchAll(/(?:title|aria-label|placeholder)="([^"]+)"|>\s*([^<>\s][^<>]*?)\s*</g)) used.add(x[1] || x[2]);
const holes = (s) => [...s.matchAll(/\{\d\}/g)].map(String).sort().join();
for (const x of used) { assert.ok(TEXTS[x]?.length === 2, `no translation: ${x}`); for (const y of TEXTS[x]) assert.equal(holes(y), holes(x), x); }
for (const x in TEXTS) assert.ok(used.has(x), `not used any more: ${x}`);
setLang("ru"); assert.equal(T`${5} ta til`, "языков: 5"); assert.equal(tr("Mening mavzuim"), "Mening mavzuim");
setLang("uz"); assert.equal(T`${5} ta til`, "5 ta til");
assert.deepEqual([uiLang("auto", "ru-RU"), uiLang("auto", "de"), uiLang("uz", "en"), uiLang(undefined, "uz")], ["ru", "en", "uz", "uz"]);

const dark = look({ theme: "dark" });
assert.equal(veilFor(dark, ["#000000", "#101010"]), 0);
assert.ok(veilFor(dark, ["#000000", "#ffffff"]) > 50);
console.log("ok");
