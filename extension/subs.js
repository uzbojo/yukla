// Subtitle parsing and conversion. Every parser returns cues {start, end, text} in seconds.

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", lrm: "\u200e", rlm: "\u200f" };
const code = (n) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "");
const decode = (s) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (m, h, d, n) => (h ? code(parseInt(h, 16)) : d ? code(+d) : NAMED[n.toLowerCase()] ?? m));
const clean = (s) => decode(s.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]*>/g, "")).split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
const clock = (t) => t.replace(",", ".").split(":").reduce((s, x) => s * 60 + Number(x), 0);
const attr = (tag, name) => (new RegExp(`(?:^|[\\s:])${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag) || [])[1];

function json3(text) {
  const cues = (JSON.parse(text).events || []).filter((e) => e.segs).map((e) => ({
    start: (e.tStartMs || 0) / 1000,
    end: ((e.tStartMs || 0) + (e.dDurationMs || 0)) / 1000,
    text: e.segs.map((s) => s.utf8 || "").join("").trim(),
  })).filter((c) => c.text);
  // Auto captions overlap because two lines scroll on screen; end each at the next start.
  cues.forEach((c, i) => { const n = cues[i + 1]; if (n && c.end > n.start && n.start > c.start) c.end = n.start; });
  return cues;
}

// WebVTT and SubRip share the arrow line; everything up to the next blank line is text.
function arrows(text) {
  const cues = [];
  const time = "((?:\\d+:)?\\d{1,2}:\\d{2}[.,]\\d{1,3})";
  for (const block of text.split(/\n[ \t]*\n/)) {
    if (/^\s*(NOTE|STYLE|REGION)\b/.test(block)) continue;
    const lines = block.split("\n");
    const i = lines.findLastIndex((l) => l.includes("-->")); // TED puts a dummy timing above the real one
    const m = i >= 0 && new RegExp(`${time}\\s*-->\\s*${time}`).exec(lines[i]);
    const body = m && clean(lines.slice(i + 1).join("\n"));
    if (body) cues.push({ start: clock(m[1]), end: clock(m[2]), text: body });
  }
  return cues;
}

function ttml(text) {
  const root = (/<(?:\w+:)?tt\b[^>]*>/i.exec(text) || [""])[0];
  const tick = Number(attr(root, "tickRate")) || 1;
  const fps = Number(attr(root, "frameRate")) || 30;
  const time = (v) => {
    if (!v) return NaN;
    const o = /^([\d.]+)(ms|h|m|s|f|t)$/.exec(v);
    if (o) return o[1] * { ms: 0.001, h: 3600, m: 60, s: 1, f: 1 / fps, t: 1 / tick }[o[2]];
    const p = v.split(":");
    const frames = p.length === 4 ? Number(p.pop()) / fps : 0;
    return clock(p.join(":")) + frames;
  };
  return [...text.matchAll(/<((?:\w+:)?p)\b([^>]*)>([\s\S]*?)<\/\1>/gi)].map(([, , a, body]) => {
    const start = time(attr(a, "begin"));
    const end = attr(a, "end") ? time(attr(a, "end")) : start + time(attr(a, "dur"));
    return { start, end, text: clean(body.replace(/\s*\n\s*/g, " ")) };
  }).filter((c) => c.text && c.start >= 0 && c.end >= c.start);
}

// YouTube XML: <p t="ms" d="ms"> or the older <text start="s" dur="s">.
function timedtext(text) {
  const ms = /<p\b[^>]*\bt=/.test(text);
  return [...text.matchAll(ms ? /<p\b([^>]*)>([\s\S]*?)<\/p>/g : /<text\b([^>]*)>([\s\S]*?)<\/text>/g)].map(([, a, body]) => {
    const start = Number(attr(a, ms ? "t" : "start")) / (ms ? 1000 : 1);
    return { start, end: start + Number(attr(a, ms ? "d" : "dur") || 0) / (ms ? 1000 : 1), text: clean(decode(body)) };
  }).filter((c) => c.text);
}

function ass(text) {
  return [...text.matchAll(/^Dialogue:\s*(.*)$/gm)].map(([, l]) => {
    const p = l.split(",");
    return { start: clock(p[1]), end: clock(p[2]), text: clean(p.slice(9).join(",").replace(/\{[^}]*\}/g, "").replace(/\\[Nn]/g, "\n").replace(/\\h/g, " ")) };
  }).filter((c) => c.text).sort((a, b) => a.start - b.start);
}

/** Parse any supported subtitle body, chosen by its content and not by its URL. */
export function parse(raw) {
  const t = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (/^\s*\{/.test(t) && /"events"/.test(t)) return json3(t);
  if (/^\s*\{/.test(t) && /"body"/.test(t)) return JSON.parse(t).body.map((c) => ({ start: c.from, end: c.to, text: c.content })); // bilibili
  if (/<(\w+:)?tt[\s>]/i.test(t)) return ttml(t);
  if (/<(timedtext|transcript)\b/i.test(t)) return timedtext(t);
  if (/^Dialogue:/m.test(t)) return ass(t);
  return arrows(t);
}

function stamp(s, sep, digits = 3) {
  const unit = 10 ** digits;
  const n = Math.round(Math.max(0, s) * unit);
  const p = (v, w = 2) => String(v).padStart(w, "0");
  const sec = Math.floor(n / unit);
  return { h: p(Math.floor(sec / 3600)), m: p(Math.floor(sec / 60) % 60), s: p(sec % 60), f: sep + p(n % unit, digits), total: sec };
}
const hms = (s, sep, d) => { const t = stamp(s, sep, d); return `${t.h}:${t.m}:${t.s}${t.f}`; };
const short = (s) => { const t = stamp(s, ".", 0); return t.h === "00" ? `${t.m}:${t.s}` : `${t.h}:${t.m}:${t.s}`; };
const oneLine = (t) => t.replace(/\n/g, " ");
const csv = (v) => `"${String(v).replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`; // the quote stops Excel running it as a formula

/** key: [label, extension, mime, writer] */
export const FORMATS = {
  srt: ["SRT", "srt", "application/x-subrip", (c) => c.map((x, i) => `${i + 1}\n${hms(x.start, ",")} --> ${hms(x.end, ",")}\n${x.text}\n`).join("\n")],
  vtt: ["VTT", "vtt", "text/vtt", (c) => "WEBVTT\n\n" + c.map((x) => `${hms(x.start, ".")} --> ${hms(x.end, ".")}\n${x.text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}\n`).join("\n")],
  txt: ["Matn", "txt", "text/plain", (c) => c.map((x) => oneLine(x.text)).filter((t, i, a) => t !== a[i - 1]).join("\n") + "\n"],
  timed: ["Matn + vaqt", "txt", "text/plain", (c) => c.map((x) => `[${short(x.start)}] ${oneLine(x.text)}`).join("\n") + "\n"],
  ass: ["ASS", "ass", "text/x-ssa", (c) => `[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,58,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,3,1,2,60,60,54,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
` + c.map((x) => `Dialogue: 0,${hms(x.start, ".", 2).slice(1)},${hms(x.end, ".", 2).slice(1)},Default,,0,0,0,,${x.text.replace(/\n/g, "\\N")}`).join("\n") + "\n"],
  lrc: ["LRC", "lrc", "text/plain", (c) => c.map((x) => { const t = stamp(x.start, ".", 2); return `[${String(Math.floor(t.total / 60)).padStart(2, "0")}:${t.s}${t.f}]${oneLine(x.text)}`; }).join("\n") + "\n"],
  csv: ["CSV", "csv", "text/csv", (c) => "\uFEFFstart,end,text\r\n" + c.map((x) => `${hms(x.start, ".")},${hms(x.end, ".")},${csv(x.text)}`).join("\r\n") + "\r\n"],
  json: ["JSON", "json", "application/json", (c) => JSON.stringify(c, null, 2)],
};
export const convert = (cues, format) => FORMATS[format][3](cues);

/** Two languages in one file: the second goes under the first. A line of b belongs to the line of a it overlaps most. */
export function merge(a, b) {
  const out = a.map((c) => ({ ...c, text: c.text.replace(/\n/g, " "), under: [] })), alone = [];
  for (const c of b) {
    let best = null, most = 0;
    for (const o of out) {
      const shared = Math.min(o.end, c.end) - Math.max(o.start, c.start);
      if (shared > most) { most = shared; best = o; }
    }
    if (best) best.under.push(c.text.replace(/\n/g, " "));
    else alone.push({ ...c });
  }
  return [...out.map(({ under, ...c }) => ({ ...c, text: [c.text, under.join(" ")].filter(Boolean).join("\n") })), ...alone].sort((x, y) => x.start - y.start);
}
