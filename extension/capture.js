// Runs in the page's own world, and does nothing unless the user just started a capture in this tab.
// Copies the media the player hands to the browser, and moves playback along so the player loads the rest.
(() => {
  let cfg;
  try {
    cfg = JSON.parse(sessionStorage.getItem("yukla-capture"));
    sessionStorage.removeItem("yukla-capture");
  } catch { return; } // sandboxed frames have no storage
  if (!cfg || Date.now() - cfg.at > 60000 || !window.MediaSource) return;

  const post = (m, move = []) => window.postMessage({ yukla: "page", ...m }, "*", move);
  const buffers = new WeakMap(); // SourceBuffer -> {mime, ms, track, init}
  const tracks = []; // {kind, ms}
  let over = false, lastData = Date.now(), lastSeek = 0, locked = false, ends = 0;
  const stop = (m) => { if (!over) { over = true; bar?.remove(); clearInterval(timer); post(m); } };

  const same = (a, b) => a && a.length === b.length && a.every((x, i) => x === b[i]);
  const isInit = (b) => b.length > 8 && ((b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) || (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3));

  const add = MediaSource.prototype.addSourceBuffer;
  MediaSource.prototype.addSourceBuffer = function (mime) {
    const sb = add.call(this, mime);
    buffers.set(sb, { mime, ms: this, track: -1, init: null });
    return sb;
  };
  const change = SourceBuffer.prototype.changeType;
  SourceBuffer.prototype.changeType = function (mime) {
    change.call(this, mime);
    if (buffers.has(this)) buffers.get(this).mime = mime;
  };
  const append = SourceBuffer.prototype.appendBuffer;
  SourceBuffer.prototype.appendBuffer = function (data) {
    append.call(this, data); // first, so a full buffer throws before anything is copied
    const s = buffers.get(this);
    if (over || !s) return;
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data.slice(0)) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
    lastData = Date.now();
    if (isInit(bytes)) {
      const head = bytes.slice(0, 400);
      if (same(s.init, head)) { if (bytes.length < 4000) return; } // players repeat the header after a seek
      else {
        s.init = head;
        s.track = tracks.push({ kind: s.mime.startsWith("audio") ? "audio" : "video", ms: s.ms }) - 1;
        post({ t: "track", track: s.track, mime: s.mime });
      }
    }
    if (s.track >= 0) post({ t: "data", track: s.track, data: bytes.buffer }, [bytes.buffer]);
  };

  document.addEventListener("encrypted", () => tracks.length && stop({ t: "fail", error: "DRM" }), true);
  window.addEventListener("message", (e) => { if (e.source === window && e.data?.yukla === "stop") { over = true; bar?.remove(); clearInterval(timer); } });

  // On a phone the page covers the extension, so the progress stands on the page. The screen must stay on.
  let bar, part = 0;
  function banner() {
    if (bar) { bar.textContent = `${cfg.note} ${Math.floor(part * 100)}%`; return; }
    bar = Object.assign(document.createElement("div"), { style: "all:initial;position:fixed;z-index:2147483647;left:12px;right:12px;bottom:16px;padding:12px 16px;border-radius:18px;background:#1d1a2b;color:#fff;font:15px/1.4 system-ui,sans-serif;box-shadow:0 4px 18px rgb(0 0 0/.4)" });
    document.documentElement.append(bar);
    navigator.wakeLock?.request("screen").catch(() => {});
  }

  const LEVEL = { 4320: "highres", 2160: "hd2160", 1440: "hd1440", 1080: "hd1080", 720: "hd720", 480: "large", 360: "medium", 240: "small", 144: "tiny" };
  const timer = setInterval(() => {
    const yt = document.querySelector("#movie_player, #shorts-player");
    if (yt?.classList.contains("ad-showing")) { lastData = Date.now(); return; }
    const v = [...document.querySelectorAll("video")].filter((x) => x.readyState > 0 && x.src.startsWith("blob:")).sort((a, b) => b.videoWidth - a.videoWidth)[0];
    if (!tracks.length) { // frames without a player stay silent
      if (cfg.mobile) { yt?.mute?.(); yt?.playVideo?.(); const x = document.querySelector("video"); if (x?.paused) { x.muted = true; x.play().catch(() => {}); } } // phones wait for a tap
      return;
    }
    if (cfg.mobile) banner();
    if (Date.now() - lastData > 45000) return stop({ t: "fail", error: "STALLED" });
    if (!v) return;
    if (v.duration === Infinity) return stop({ t: "fail", error: "LIVE" });
    if (!locked) {
      locked = true;
      if (LEVEL[cfg.height]) yt?.setPlaybackQualityRange?.(LEVEL[cfg.height], LEVEL[cfg.height]);
      if (v.currentTime > 0) v.currentTime = 0; // YouTube resumes where the viewer left off
      return;
    }
    v.muted = true;
    if (v.paused) v.play().catch(() => {});
    let end = 0;
    for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 0.3 && v.buffered.end(i) >= v.currentTime) end = v.buffered.end(i);
    post({ t: "progress", at: end, duration: v.duration });
    part = Math.min(1, end / v.duration);
    if (end >= v.duration - 0.7) {
      if (++ends < 3) return; // let the last audio piece arrive
      const last = (kind, ms) => tracks.findLastIndex((x) => x.kind === kind && (!ms || x.ms === ms));
      const video = last("video");
      v.pause();
      return stop({ t: "end", video, audio: last("audio", tracks[video]?.ms), duration: v.duration });
    }
    // Move on only when the player has gone quiet: a seek during a download throws that piece away.
    // The target stays inside the buffer, so no gap is skipped.
    const now = Date.now();
    if (end - v.currentTime > 2 && now - lastData > 700 && (lastData > lastSeek || now - lastSeek > 6000)) { lastSeek = now; v.currentTime = end - 1; }
  }, 400);
})();
