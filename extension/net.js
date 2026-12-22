// Network for the extension's own pages: ask a server the way the page did.
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function ask(t, data) {
  const r = await chrome.runtime.sendMessage({ t, ...data });
  if (r?.error) throw new Error(r.error);
  return r?.data;
}

const known = new Map(); // host -> {key, ready}
/** Many servers want the page's address in the referer. */
export function pretend(url, src) {
  if (!/^https?:/.test(url)) return undefined;
  const host = new URL(url).hostname, key = `${src.referer || ""} ${src.origin || ""}`;
  // shortcut: one referer per host at a time, enough unless two sites share a server and are downloaded together
  if (src.referer && known.get(host)?.key !== key) known.set(host, { key, ready: ask("pretend", { host, referer: src.referer, origin: src.origin }).catch(() => {}) });
  return known.get(host)?.ready;
}
export async function get(url, src, init = {}) {
  await pretend(url, src);
  const r = await fetch(url, { credentials: "include", ...init });
  if (!r.ok) throw Object.assign(new Error(`HTTP Error ${r.status}`), { wait: Number(r.headers.get("retry-after")) || 0 });
  return r;
}
export const refused = (e) => /HTTP Error 4(?!08|29)/.test(e.message);
