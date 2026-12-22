// Pure theme maths: presets, contrast, and the colours the page needs. No DOM here.

/** id: [name, background, second background, text, accent] */
export const PRESETS = {
  light: ["Oq", "#ffffff", "#eceaf3", "#1d1a2b", "#1d1a2b"],
  dark: ["To'q", "#1d1a2b", "#2b2640", "#f3f1fa", "#f3f1fa"],
  black: ["Qora", "#000000", "#0d0c12", "#f5f4fa", "#f5f4fa"],
  yukla: ["Yukla", "#0e0e0e", "#241a0d", "#f8f4ee", "#ff9000"],
  registon: ["Registon", "#0b2342", "#0f5a69", "#ecf8f7", "#3fd0c4"],
  anor: ["Anor", "#35101f", "#7a1a38", "#ffeff0", "#ff9a8b"],
  binafsha: ["Binafsha", "#241645", "#5b3aa8", "#f4efff", "#c7a6ff"],
  tong: ["Tong", "#d5dcff", "#ffdccf", "#2a2350", "#4d3cc4"],
  bahor: ["Bahor", "#e3f2dd", "#fbe0ea", "#20321d", "#2f6b2b"],
  muz: ["Muz", "#d9e8f1", "#f4fafd", "#12303f", "#0a5f7d"],
  okean: ["Okean", "#04263f", "#0b6e8f", "#eaf7fd", "#7fdcff"],
  ormon: ["O'rmon", "#12281d", "#2c5a3c", "#eef8ee", "#a5e08a"],
  shafaq: ["Shafaq", "#2b1746", "#a5384f", "#fff1ec", "#ffb27a"],
  grafit: ["Grafit", "#26282c", "#3b3f46", "#f2f3f5", "#8fb8ff"],
  tun: ["Tungi neon", "#0a0a14", "#1d1140", "#f0eeff", "#5cf2c4"],
  olov: ["Olov", "#2a0f08", "#7a2e0c", "#fff3ea", "#ffc24a"],
  yalpiz: ["Yalpiz", "#d5f3ea", "#eafcf4", "#0f342c", "#0b6b58"],
  lola: ["Lola", "#ffe1e8", "#fff3ee", "#471424", "#b3173f"],
  oltin: ["Oltin", "#fdf0c9", "#fbdfb4", "#3a2706", "#7c4a00"],
  lavanda: ["Lavanda", "#e6dcfa", "#f7eefc", "#2f1f4d", "#6a35b8"],
};

/** Faces shown as samples, when the computer has them. Any other installed font can be picked from the list. */
export const FONTS = ["Segoe UI Variable Text", "Segoe UI Semibold", "Bahnschrift", "Calibri", "Candara", "Corbel", "Trebuchet MS", "Verdana", "Tahoma", "Franklin Gothic Medium", "Century Gothic", "Sitka Text", "Georgia", "Cambria", "Constantia", "Palatino Linotype", "Cascadia Mono", "Consolas", "Comic Sans MS", "Segoe Print", "Segoe Script", "Ink Free"];

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
export function luminance(hex) {
  const [r, g, b] = rgb(hex).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const isHex = (v) => /^#[0-9a-f]{6}$/i.test(v);

/** The active theme as {id, name, bg, bg2, ink, accent, on, dark, low}. low: the worst text contrast when it is hard to read. */
export function look(settings, systemDark) {
  const custom = (settings.themes || []).find((t) => t.id === settings.theme && [t.bg, t.bg2, t.ink, t.accent].every(isHex));
  const id = custom ? custom.id : PRESETS[settings.theme] ? settings.theme : systemDark ? "dark" : "light";
  const [name, bg, bg2, ink, accent] = custom ? [custom.name, custom.bg, custom.bg2, custom.ink, custom.accent] : PRESETS[id];
  const worst = Math.min(contrast(ink, bg), contrast(ink, bg2));
  return { id, name, bg, bg2, ink, accent, custom: !!custom, dark: luminance(bg) < 0.25, low: worst < 4.5 ? worst : 0,
    on: contrast("#ffffff", accent) >= contrast("#14121c", accent) ? "#ffffff" : "#14121c" };
}
/** The least part (in %) of the theme's background to lay over a picture so that text stays readable. tones: its darkest and lightest colour. */
export function veilFor(theme, tones) {
  const mix = (a, b, k) => `#${[1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * k + parseInt(b.slice(i, i + 2), 16) * (1 - k)).toString(16).padStart(2, "0")).join("")}`;
  const need = Math.min(6, contrast(theme.ink, theme.bg)); // above 4.5, because small text is paler than the main text
  for (let v = 0; v < 95; v += 5) if ((tones || ["#000000", "#ffffff"]).every((x) => contrast(theme.ink, mix(theme.bg, x, v / 100)) >= need)) return v;
  return 95;
}
