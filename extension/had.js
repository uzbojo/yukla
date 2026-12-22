// Remembers what was downloaded before, so that lists can mark it. Kept in this browser only.
const MOST = 5000;

/** One name for the same video or chapter, whatever way its address was written. */
export function place(url) {
  let u;
  try { u = new URL(url); } catch { return ""; }
  const host = u.hostname.replace(/^(www|m|music)\./, "");
  const id = host === "youtu.be" ? u.pathname.slice(1) : host === "youtube.com" && (u.searchParams.get("v") || /^\/(?:shorts|embed|live)\/([\w-]+)/.exec(u.pathname)?.[1]);
  if (id) return `yt:${id}`;
  for (const k of [...u.searchParams.keys()]) if (/^(utm_\w+|fbclid|gclid|si|feature|ref|t)$/.test(k)) u.searchParams.delete(k);
  return `${host}${u.pathname.replace(/\/+$/, "")}${u.searchParams.size ? `?${u.searchParams}` : ""}`;
}
export const readHad = async () => new Set((await chrome.storage.local.get("had")).had || []);
let last = Promise.resolve(); // one after another, or two would overwrite each other
export const addHad = (urls) => (last = last.then(async () => {
  const had = await readHad();
  for (const k of urls.map(place).filter(Boolean)) { had.delete(k); had.add(k); }
  await chrome.storage.local.set({ had: [...had].slice(-MOST) });
}).catch(() => {}));
