// A download button over the video under the pointer. Registered only while the setting is on.
(() => {
  if (window.yuklaButton) return;
  window.yuklaButton = true;
  const host = document.createElement("div");
  host.style.cssText = "all:initial;position:fixed;z-index:2147483647;display:none";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `<style>
    button{all:unset;cursor:pointer;width:38px;height:38px;border-radius:50%;display:grid;place-items:center;color:#fff;background:rgb(20 18 28/.45);backdrop-filter:blur(10px) saturate(1.6);box-shadow:inset 1px 1px 0 rgb(255 255 255/.5),inset -1px -1px 0 rgb(255 255 255/.2),0 4px 14px rgb(0 0 0/.3);transition:scale .25s}
    button:hover{scale:1.1} button:focus-visible{outline:2px solid #fff}
    svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
  </style><button><svg viewBox="0 0 24 24"><path/></svg></button>`;
  const button = root.querySelector("button"), path = root.querySelector("path");
  const ARROW = "M12 4v11M7 10.5l5 5 5-5M5 20h14", TICK = "M5 12.5l4.5 4.5L19 7.5";
  button.title = button.ariaLabel = chrome.i18n.getMessage("best");
  let video, hide, last = 0;
  /** In a feed the page address is not the video's: use the link of the post around it. */
  const post = () => video.closest("article, [role=article]")?.querySelector('a[href*="/status/"], a[href*="/p/"], a[href*="/reel/"], a[href*="/video/"]')?.href || "";
  button.onclick = (e) => {
    e.stopPropagation(); e.preventDefault();
    if (!e.isTrusted) return;
    chrome.runtime.sendMessage({ t: "pageBest", post: post() }).catch(() => {});
    path.setAttribute("d", TICK);
  };
  const over = (e) => {
    if ((e.type === "mousemove" && e.timeStamp - last < 150) || !chrome.runtime?.id) return;
    last = e.timeStamp;
    if (e.target === host) return clearTimeout(hide);
    const hit = document.fullscreenElement ? null : [...document.querySelectorAll("video")].find((v) => {
      const b = v.getBoundingClientRect();
      return b.width >= 200 && b.height >= 110 && e.clientX > b.left && e.clientX < b.right && e.clientY > b.top && e.clientY < b.bottom;
    });
    clearTimeout(hide);
    if (!hit) { host.style.display = "none"; return; }
    if (hit !== video || host.style.display === "none") path.setAttribute("d", ARROW);
    video = hit;
    if (!host.isConnected) document.documentElement.append(host);
    const b = hit.getBoundingClientRect();
    host.style.left = `${Math.max(b.left, 0) + 12}px`; host.style.top = `${Math.max(b.top, 0) + 12}px`; host.style.display = "block";
    hide = setTimeout(() => { host.style.display = "none"; }, e.pointerType === "touch" ? 5000 : 2500);
  };
  addEventListener("mousemove", over, { passive: true, capture: true });
  addEventListener("pointerdown", over, { passive: true, capture: true }); // a tap on a phone

  addEventListener("scroll", () => { host.style.display = "none"; }, { passive: true, capture: true });
})();
