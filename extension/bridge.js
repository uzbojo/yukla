// Carries captured media from the page to the extension. The extension ignores tabs it did not start a capture in.
let line = null;
window.addEventListener("message", (e) => {
  const m = e.data;
  if (e.source !== window || m?.yukla !== "page") return;
  if (!line) {
    line = chrome.runtime.connect({ name: "capture" });
    line.onDisconnect.addListener(() => window.postMessage({ yukla: "stop" }, "*"));
  }
  const { yukla, data, ...rest } = m;
  try { line.postMessage(data instanceof ArrayBuffer ? { ...rest, data: new Uint8Array(data).toBase64() } : rest); } catch { /* cancelled */ }
});
