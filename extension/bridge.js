// Carries captured media from the page to the extension. The extension ignores tabs it did not start a capture in.
const base64 = (b) => { if (b.toBase64) return b.toBase64(); let s = ""; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(s); }; // browsers before Chrome 140
let line = null;
window.addEventListener("message", (e) => {
  const m = e.data;
  if (e.source !== window || m?.yukla !== "page") return;
  if (!line) {
    line = chrome.runtime.connect({ name: "capture" });
    line.onDisconnect.addListener(() => window.postMessage({ yukla: "stop" }, "*"));
  }
  const { yukla, data, ...rest } = m;
  try { line.postMessage(data instanceof ArrayBuffer ? { ...rest, data: base64(new Uint8Array(data)) } : rest); } catch { /* cancelled */ }
});
