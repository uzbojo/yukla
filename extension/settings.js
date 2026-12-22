// The user's settings. The popup and the service worker both read them here, so neither depends on what the other knows.
import { setLang, uiLang } from "./i18n.js";

/** Same as the version in manifest.json. Chrome can go on running the old worker after the files were replaced; this tells. */
export const BUILD = "1.7.0";

/** The phone build has no native helper: mobile/engine.js does its work. */
export const MOBILE = !!globalThis.chrome?.runtime?.getManifest && !chrome.runtime.getManifest().permissions.includes("nativeMessaging");

const DEFAULTS = {
  ui: "auto", theme: "system", themes: [], effect: "liquid", motion: "auto", font: "", size: MOBILE ? 15.5 : 14, back: "cover", blur: 6, veil: 40, tones: null, button: MOBILE,
  favSubs: ["srt"], favVideo: ["mp4"], favAudio: ["mp3", "best"], favBook: ["cbz", "pdf"], favPics: MOBILE ? ["files", "zip"] : ["zip", "files"], as: "orig", joined: false, rtl: false,
  limit: 0, sort: "quality", allRows: true, folder: "", metadata: true, withSubs: false, session: false, panel: false, author: false, sponsor: false, rate: "0",
};

/** Fill in what is missing and bring over the names older versions used. Also sets the interface language. */
export function complete(stored, browserLang) {
  const old = { ...stored };
  // Up to 1.2 there was one format of each kind.
  if (!old.favSubs && old.subFormat) old.favSubs = [old.subFormat];
  if (!old.favVideo && old.container) old.favVideo = [old.container];
  // Up to 1.3 a font was one of four names.
  old.font = { system: "", bahn: "Bahnschrift", serif: "Sitka Text", mono: "Cascadia Mono" }[old.font] ?? old.font ?? "";
  // Up to 1.3 there was only Uzbek: whoever has settings from then keeps it, and gets the motion they asked for.
  if (Object.keys(stored).length && !old.ui) Object.assign(old, { ui: "uz", motion: "on" });
  const s = { ...DEFAULTS, ...old };
  const lang = setLang(uiLang(s.ui, browserLang));
  s.favLangs ||= { uz: ["uz", "en", "ru"], ru: ["ru", "en"], en: ["en"] }[lang];
  return s;
}
export const readSettings = async () => complete((await chrome.storage.local.get("settings")).settings || {}, chrome.i18n.getUILanguage());
