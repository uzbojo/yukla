// node mobile/build.mjs <new folder>: puts the Android version together from extension/ and mobile/.
import fs from "node:fs";
import path from "node:path";
const here = import.meta.dirname, out = path.resolve(process.argv[2] || path.join(here, "dist"));
if (fs.existsSync(out)) throw new Error(`${out} already exists. Name a new folder.`);
fs.cpSync(path.join(here, "../extension"), out, { recursive: true });
for (const f of ["engine.html", "engine.js", "lib"]) fs.cpSync(path.join(here, f), path.join(out, f), { recursive: true });
const { side_panel, commands, ...m } = JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8"));
Object.assign(m, {
  minimum_chrome_version: "120",
  permissions: ["tabs", "webRequest", "webNavigation", "downloads", "downloads.open", "storage", "unlimitedStorage", "scripting", "contextMenus", "notifications", "offscreen", "declarativeNetRequestWithHostAccess"],
  content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" },
  key: fs.readFileSync(path.join(here, "key.pub"), "utf8").trim(), // its own ID, so that it can stand next to the desktop version
});
fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify(m, null, 2));
console.log(`${m.version} -> ${out}`);
