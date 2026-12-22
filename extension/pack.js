// Puts pictures into CBZ, ZIP, PDF and EPUB files. Nothing is encoded again unless the book cannot hold the picture as it is.

const text = new TextEncoder();
const u32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;

/** What kind of picture these bytes are, whatever the server called them. "" when they are none. */
export function sniff(b) {
  const s = String.fromCharCode(...b.subarray(0, 16));
  if (b[0] === 0xff && b[1] === 0xd8) return "jpg";
  if (s.startsWith("\x89PNG")) return "png";
  if (s.startsWith("GIF8")) return "gif";
  if (s.startsWith("RIFF") && s.slice(8, 12) === "WEBP") return "webp";
  if (s.slice(4, 8) === "ftyp" && /avif|avis|mif1/.test(s.slice(8, 16))) return "avif";
  if (s.slice(4, 8) === "ftyp" && /hei[cx]/.test(s.slice(8, 16))) return "heic";
  if (s.startsWith("BM")) return "bmp";
  if (s.startsWith("\xff\x0a") || s.slice(4, 8) === "JXL ") return "jxl";
  if (/^\s*(<\?xml|<svg)/.test(s)) return "svg";
  return "";
}

// ---- zip ----

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1; return n; });
export function crc32(b) { let c = ~0; for (let i = 0; i < b.length; i++) c = (c >>> 8) ^ TABLE[(c ^ b[i]) & 255]; return ~c >>> 0; }

/** A zip file made piece by piece. The pictures are compressed already, so they are stored as they are. */
export class Zip {
  parts = []; list = []; at = 0;
  constructor(when = new Date()) { this.time = [(when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1), ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate()]; }
  add(name, bytes) {
    const n = text.encode(name), v = new DataView(new ArrayBuffer(30)), crc = crc32(bytes);
    if (this.at + bytes.length > 4.2e9 || this.list.length >= 65000) throw new Error("TOOBIG");
    v.setUint32(0, 0x04034b50, true); v.setUint16(4, 20, true); v.setUint16(6, 0x800, true); // names are UTF-8
    v.setUint16(10, this.time[0], true); v.setUint16(12, this.time[1], true);
    v.setUint32(14, crc, true); v.setUint32(18, bytes.length, true); v.setUint32(22, bytes.length, true); v.setUint16(26, n.length, true);
    this.list.push({ n, crc, size: bytes.length, at: this.at });
    this.parts.push(new Blob([v, n, bytes])); // a blob, so that the browser may move it to the disk
    this.at += 30 + n.length + bytes.length;
  }
  finish(type) {
    const dir = this.list.flatMap(({ n, crc, size, at }) => {
      const v = new DataView(new ArrayBuffer(46));
      v.setUint32(0, 0x02014b50, true); v.setUint16(4, 20, true); v.setUint16(6, 20, true); v.setUint16(8, 0x800, true);
      v.setUint16(12, this.time[0], true); v.setUint16(14, this.time[1], true);
      v.setUint32(16, crc, true); v.setUint32(20, size, true); v.setUint32(24, size, true); v.setUint16(28, n.length, true); v.setUint32(42, at, true);
      return [v, n];
    });
    const size = dir.reduce((a, x) => a + x.byteLength, 0), v = new DataView(new ArrayBuffer(22));
    v.setUint32(0, 0x06054b50, true); v.setUint16(8, this.list.length, true); v.setUint16(10, this.list.length, true); v.setUint32(12, size, true); v.setUint32(16, this.at, true);
    return new Blob([...this.parts, ...dir, v], { type });
  }
}

const xml = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
/** What comic readers show about the book. */
export function comicInfo(o) {
  const rows = Object.entries(o).filter(([, v]) => v !== "" && v !== null && v !== undefined);
  return text.encode(`<?xml version="1.0" encoding="utf-8"?>\n<ComicInfo xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n${rows.map(([k, v]) => `  <${k}>${xml(v)}</${k}>`).join("\n")}\n</ComicInfo>\n`);
}

// ---- pictures ----

/** Draw a picture anew. Transparent parts become white, as on paper, unless the new format can keep them. */
export async function redraw(bytes, type, quality) {
  const pic = await createImageBitmap(new Blob([bytes])), c = new OffscreenCanvas(pic.width, pic.height), keep = type !== "image/jpeg" && type !== "flat", g = c.getContext("2d", { alpha: keep });
  if (!keep) { g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); }
  g.drawImage(pic, 0, 0);
  pic.close();
  return new Uint8Array(await (await c.convertToBlob({ type: type === "flat" ? "image/png" : type, quality })).arrayBuffer());
}

/** Size, colours and rotation of a JPEG. null when it is broken. */
export function readJpeg(b) {
  let turned = false;
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1], len = (b[i + 2] << 8) | b[i + 3];
    if (m === 0xff) { i++; continue; }
    if (m === 0xd8 || m === 1 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    if (m === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78) { // Exif
      const t = i + 10, le = b[t] === 0x49, r16 = (o) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]), dir = t + (le ? r16(t + 4) : r16(t + 6));
      for (let k = 0, n = r16(dir); k < n && k < 64; k++) if (r16(dir + 2 + k * 12) === 0x112) turned = r16(dir + 10 + k * 12) > 1;
    }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8], colors: b[i + 9], bits: b[i + 4], turned };
    i += 2 + len;
  }
  return null;
}
/** The compressed pixels of a PNG, which a PDF can hold unchanged. null when it cannot. */
export function readPng(b) {
  const w = u32(b, 16), h = u32(b, 20), bits = b[24], color = b[25];
  if (b[28] || bits > 8 || ![0, 2, 3].includes(color)) return null; // interlaced, 16 bit or see-through
  const data = [];
  let palette = null;
  for (let i = 8; i + 8 <= b.length;) {
    const len = u32(b, i), kind = String.fromCharCode(...b.subarray(i + 4, i + 8)), body = b.subarray(i + 8, i + 8 + len);
    if (kind === "tRNS") return null;
    if (kind === "PLTE") palette = body;
    if (kind === "IDAT") data.push(body);
    if (kind === "IEND") break;
    i += 12 + len;
  }
  return data.length && (color !== 3 || palette) ? { w, h, bits, color, palette, data } : null;
}

// ---- pdf ----

const hex = (s) => `<FEFF${[...Array(s.length)].map((_, i) => s.charCodeAt(i).toString(16).padStart(4, "0")).join("").toUpperCase()}>`;
/** One picture a page, each page as large as its picture. JPEG goes in untouched, everything else without loss. */
export class Pdf {
  parts = []; at = 0; offsets = []; pages = []; marks = [];
  constructor(title) {
    this.title = title;
    this.write(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 10, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 10]));
    this.offsets.length = 4; // 1 catalog, 2 pages, 3 info
  }
  write(...list) { for (const x of list) { const b = typeof x === "string" ? text.encode(x) : x; this.parts.push(b); this.at += b.byteLength; } if (this.parts.length > 300) this.parts = [new Blob(this.parts)]; }
  object(head, data, id = this.offsets.length) {
    this.offsets[id] = this.at;
    if (!data) this.write(`${id} 0 obj\n${head}\nendobj\n`);
    else this.write(`${id} 0 obj\n<<${head}/Length ${data.reduce((a, x) => a + x.byteLength, 0)}>>\nstream\n`, ...data, "\nendstream\nendobj\n");
    return id;
  }
  mark(name) { this.marks.push([name, this.pages.length]); }
  async add(bytes, kind) {
    let j = kind === "jpg" && readJpeg(bytes), p = kind === "png" && readPng(bytes);
    if (j && (![1, 3].includes(j.colors) || j.bits !== 8 || j.turned)) j = null;
    if (!j && !p) p = readPng(await redraw(bytes, "flat"));
    if (!j && !p) throw new Error("PDF");
    const { w, h } = j || p;
    const color = j ? (j.colors === 1 ? "/DeviceGray" : "/DeviceRGB") : p.color === 3 ? `[/Indexed /DeviceRGB ${p.palette.length / 3 - 1} ${`<${[...p.palette].map((x) => x.toString(16).padStart(2, "0")).join("")}>`}]` : p.color ? "/DeviceRGB" : "/DeviceGray";
    const pic = this.object(`/Type/XObject/Subtype/Image/Width ${w}/Height ${h}/BitsPerComponent ${j ? 8 : p.bits}/ColorSpace ${color}${j ? "/Filter/DCTDecode" : `/Filter/FlateDecode/DecodeParms<</Predictor 15/Colors ${p.color === 2 ? 3 : 1}/BitsPerComponent ${p.bits}/Columns ${w}>>`}`, j ? [bytes] : p.data);
    const k = Math.min(0.75, 14400 / Math.max(w, h)), W = +(w * k).toFixed(2), H = +(h * k).toFixed(2); // 14400: the longest page Acrobat opens
    const draw = this.object("", [text.encode(`q ${W} 0 0 ${H} 0 0 cm /P Do Q`)]);
    this.pages.push(this.object(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${W} ${H}]/Resources<</XObject<</P ${pic} 0 R>>>>/Contents ${draw} 0 R>>`));
  }
  finish() {
    let outline = "";
    const marks = this.marks.filter(([, n]) => n < this.pages.length);
    if (marks.length > 1) {
      const root = this.offsets.length;
      this.offsets.length += marks.length + 1;
      marks.forEach(([name, n], i) => this.object(`<</Title ${hex(name)}/Parent ${root} 0 R/Dest[${this.pages[n]} 0 R /Fit]${i ? `/Prev ${root + i} 0 R` : ""}${i < marks.length - 1 ? `/Next ${root + i + 2} 0 R` : ""}>>`, null, root + 1 + i));
      this.object(`<</Type/Outlines/First ${root + 1} 0 R/Last ${root + marks.length} 0 R/Count ${marks.length}>>`, null, root);
      outline = `/Outlines ${root} 0 R/PageMode/UseOutlines`;
    }
    this.object(`<</Type/Catalog/Pages 2 0 R${outline}>>`, null, 1);
    this.object(`<</Type/Pages/Count ${this.pages.length}/Kids[${this.pages.map((n) => `${n} 0 R`).join(" ")}]>>`, null, 2);
    this.object(`<</Title ${hex(this.title)}/Producer(Yukla)>>`, null, 3);
    const start = this.at, n = this.offsets.length;
    if (start > 9.9e9) throw new Error("TOOBIG");
    this.write(`xref\n0 ${n}\n0000000000 65535 f \n${this.offsets.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Size ${n}/Root 1 0 R/Info 3 0 R>>\nstartxref\n${start}\n%%EOF\n`);
    return new Blob(this.parts, { type: "application/pdf" });
  }
}

// ---- epub ----

/** Where to cut a strip that is too long for one screen: at quiet rows (between drawings) when there are any near. */
export function cutPlaces(quiet, w, h, page = Math.round(w * 1.45)) {
  const at = [0];
  while (h - at.at(-1) > page * 1.15) {
    const from = at.at(-1), last = from + page;
    let y = last;
    while (y > from + page * 0.55 && !quiet(y)) y--;
    at.push(quiet(y) ? y : last);
  }
  return [...at, h];
}
/** Rows of a picture where nothing is drawn. */
function quietRows(pic) {
  const k = 24, c = new OffscreenCanvas(k, pic.height), g = c.getContext("2d", { willReadFrequently: true });
  g.fillStyle = "#fff"; g.fillRect(0, 0, k, pic.height);
  g.drawImage(pic, 0, 0, k, pic.height);
  const d = g.getImageData(0, 0, k, pic.height).data;
  return (y) => {
    let lo = 255, hi = 0;
    for (let i = y * k * 4, end = i + k * 4; i < end; i += 4) { const v = (d[i] * 3 + d[i + 1] * 6 + d[i + 2]) / 10; if (v < lo) lo = v; if (v > hi) hi = v; }
    return hi - lo < 10;
  };
}
/** A book for e-readers with one picture on each page. Only the long strips of webtoons are cut, since e-readers cannot scroll. */
export class Epub {
  zip = new Zip(); pages = []; marks = [];
  constructor(title, { rtl, lang } = {}) {
    Object.assign(this, { title, rtl, lang: /^[a-z]{2,3}(-\w+)*$/i.test(lang || "") ? lang : "und" });
    this.put("mimetype", "application/epub+zip"); // has to be the first file
    this.put("META-INF/container.xml", `<?xml version="1.0"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
  }
  put(name, s) { this.zip.add(name, text.encode(s)); }
  mark(name) { this.marks.push([name, this.pages.length]); }
  async add(bytes, kind) {
    const pic = await createImageBitmap(new Blob([bytes])), { width: w, height: h } = pic;
    try {
      if (h / w > 2.6) {
        const at = cutPlaces(quietRows(pic), w, h);
        for (let i = 1; i < at.length; i++) {
          const c = new OffscreenCanvas(w, at[i] - at[i - 1]), g = c.getContext("2d", { alpha: false });
          g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
          g.drawImage(pic, 0, -at[i - 1]);
          this.page(new Uint8Array(await (await c.convertToBlob({ type: "image/jpeg", quality: 0.95 })).arrayBuffer()), "jpg", w, c.height);
        }
      } else if (["jpg", "png", "gif"].includes(kind)) this.page(bytes, kind, w, h);
      else this.page(await redraw(bytes, "image/png"), "png", w, h); // not every reader knows WebP and AVIF
    } finally { pic.close(); }
  }
  page(bytes, ext, w, h) {
    const n = String(this.pages.length + 1).padStart(4, "0");
    this.zip.add(`i/${n}.${ext}`, bytes);
    this.put(`${n}.xhtml`, `<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${n}</title><meta name="viewport" content="width=${w}, height=${h}"/><style>html,body{margin:0;padding:0}img{display:block;width:${w}px;height:${h}px}</style></head><body><img src="i/${n}.${ext}" alt=""/></body></html>`);
    this.pages.push({ n, ext, w, h });
  }
  finish(type) {
    const at = (i) => `${this.pages[i].n}.xhtml`, marks = this.marks.filter(([, i]) => i < this.pages.length), { w, h } = this.pages[0];
    this.put("nav.xhtml", `<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${xml(this.title)}</title></head><body><nav epub:type="toc"><ol>${(marks.length ? marks : [[this.title, 0]]).map(([name, i]) => `<li><a href="${at(i)}">${xml(name)}</a></li>`).join("")}</ol></nav></body></html>`);
    this.put("book.opf", `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:${crypto.randomUUID()}</dc:identifier><dc:title>${xml(this.title)}</dc:title><dc:language>${this.lang}</dc:language><meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+/, "")}</meta><meta property="rendition:layout">pre-paginated</meta><meta property="rendition:spread">none</meta><meta name="cover" content="i0001"/><meta name="fixed-layout" content="true"/><meta name="book-type" content="comic"/><meta name="original-resolution" content="${w}x${h}"/><meta name="primary-writing-mode" content="horizontal-${this.rtl ? "rl" : "lr"}"/></metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${this.pages.map(({ n, ext }, i) => `<item id="i${n}" href="i/${n}.${ext}" media-type="image/${ext === "jpg" ? "jpeg" : ext}"${i ? "" : ' properties="cover-image"'}/><item id="p${n}" href="${n}.xhtml" media-type="application/xhtml+xml"/>`).join("")}</manifest>
<spine page-progression-direction="${this.rtl ? "rtl" : "ltr"}">${this.pages.map(({ n }) => `<itemref idref="p${n}"/>`).join("")}</spine></package>`);
    return this.zip.finish(type);
  }
}
