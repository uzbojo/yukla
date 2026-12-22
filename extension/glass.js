// Liquid glass: bends what is behind an element the way a thick, rounded slab of glass does, with a slight colour fringe.
// The map is drawn once per size and the browser's compositor does the rest, so an idle window costs nothing.

const NS = "http://www.w3.org/2000/svg";
const BEZEL = 18, THICK = 22, INDEX = 1.5; // width of the rounded edge and thickness in px, refractive index
let defs;

/** How far light shifts at each depth of the edge (0 the rim, 1 the flat part), by Snell's law on a squircle profile. Strongest is 1. */
const EDGE = Array.from({ length: 65 }, (_, i) => {
  const at = (t) => (1 - (1 - t) ** 4) ** 0.25;
  const t = Math.max(i / 64, 0.012), slope = ((at(Math.min(t + 0.004, 1)) - at(t - 0.004)) / 0.008) * (THICK / BEZEL);
  const a = Math.atan(slope);
  return (at(t) * THICK + 6) * Math.tan(a - Math.asin(Math.sin(a) / INDEX));
}).map((d, _, all) => d / Math.max(...all));

/** Red and green hold how far each pixel looks sideways and up; 128 means straight through. zoom magnifies the middle. */
function map(w, h, r, bezel, strong, zoom, most) {
  const c = new OffscreenCanvas(w, h), g = c.getContext("2d"), img = g.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const px = x + 0.5 - w / 2, py = y + 0.5 - h / 2;
    const qx = Math.abs(px) - (w / 2 - r), qy = Math.abs(py) - (h / 2 - r);
    const ox = Math.max(qx, 0), oy = Math.max(qy, 0), len = Math.hypot(ox, oy);
    const depth = r - len - Math.min(Math.max(qx, qy), 0); // distance from the rim, inwards
    const bend = depth < bezel ? strong * EDGE[Math.round((Math.max(depth, 0) / bezel) * 64)] : 0;
    const [nx, ny] = len ? [ox / len, oy / len] : qx > qy ? [1, 0] : [0, 1];
    const i = (y * w + x) * 4;
    img.data[i] = 128 - (127 * (bend * nx * Math.sign(px) + px * zoom)) / most;
    img.data[i + 1] = 128 - (127 * (bend * ny * Math.sign(py) + py * zoom)) / most;
    img.data[i + 2] = 128;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return c.convertToBlob().then((b) => new Promise((ok) => { const f = new FileReader(); f.onload = () => ok(f.result); f.readAsDataURL(b); }));
}

async function shape(el, id) {
  const w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight);
  const key = `${w}x${h}`;
  if (!w || !h || el.dataset.lens === key || document.documentElement.dataset.effect !== "liquid") return;
  el.dataset.lens = key;
  const drop = el.classList.contains("lens"); // the moving drop is clear and magnifies; the bars are slightly soft
  const bezel = drop ? Math.min(11, h / 3) : Math.min(BEZEL, h / 2.4);
  const strong = bezel * (drop ? 0.75 : 1.05); // much more than the edge is wide would turn the picture inside out
  const zoom = drop ? 0.13 : 0, most = strong + (Math.max(w, h) / 2) * zoom;
  const href = await map(w, h, Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, h / 2, w / 2), bezel, strong, zoom, most);
  if (el.dataset.lens !== key) return; // resized meanwhile
  defs ||= document.body.appendChild(document.createElementNS(NS, "svg"));
  defs.setAttribute("class", "defs");
  const make = (tag, attrs, ...kids) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); e.append(...kids); return e; };
  const name = `${id}-${key}`;
  // Glass bends blue more than red, so each colour gets its own shift and they are added back together.
  const only = (n) => [0, 1, 2].map((r) => [0, 1, 2, 3, 4].map((c) => (r === n && c === n ? 1 : 0)).join(" ")).join(" ") + " 0 0 0 1 0";
  const colour = (n, out) => [
    make("feDisplacementMap", { in: "soft", in2: "map", scale: 2 * most * (0.92 + n * 0.08), xChannelSelector: "R", yChannelSelector: "G", result: `d${n}` }),
    make("feColorMatrix", { in: `d${n}`, values: only(n), result: out }),
  ];
  const filter = make("filter", { id: name, "color-interpolation-filters": "sRGB", filterUnits: "userSpaceOnUse", x: 0, y: 0, width: w, height: h },
    make("feImage", { href, x: 0, y: 0, width: w, height: h, preserveAspectRatio: "none", result: "map" }),
    make("feGaussianBlur", { in: "SourceGraphic", stdDeviation: drop ? 0.01 : 3.5, result: "soft" }),
    ...colour(0, "r"), ...colour(1, "g"), ...colour(2, "b"),
    make("feBlend", { in: "r", in2: "g", mode: "screen", result: "rg" }), make("feBlend", { in: "rg", in2: "b", mode: "screen" }));
  defs.querySelector(`[id^="${id}-"]`)?.remove();
  defs.append(filter);
  el.style.setProperty("--lens", `url(#${name})`);
}

const watched = new Map();
const sizes = new ResizeObserver((list) => { for (const e of list) shape(e.target, watched.get(e.target)); });
export function glass(...els) {
  for (const el of els) { watched.set(el, `lens${watched.size}`); sizes.observe(el); }
}
/** Call after the effect setting changed. */
export const reshape = () => { for (const [el, id] of watched) shape(el, id); };

// The bright edge turns towards the pointer, as if it held the light.
let lit = 0;
addEventListener("pointermove", (e) => {
  lit ||= requestAnimationFrame(() => {
    lit = 0;
    if (document.documentElement.dataset.effect !== "liquid") return;
    for (const el of watched.keys()) {
      const b = el.getBoundingClientRect();
      const x = b.x + b.width / 2 - e.clientX, y = b.y + b.height / 2 - e.clientY, len = Math.hypot(x, y) || 1;
      el.style.setProperty("--lx", (x / len).toFixed(2));
      el.style.setProperty("--ly", (y / len).toFixed(2));
    }
  });
}, { passive: true });
