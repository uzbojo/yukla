// The tab bar's lens: a drop of glass that springs to the chosen tab, stretches with speed and can be dragged.
// Frames are drawn only while it moves.
import { glass } from "./glass.js";

const still = () => document.documentElement.hasAttribute("data-still"); // set from the motion setting
const STIFF = 300, DAMP = 23; // slightly underdamped, so it overshoots once

/** Turn a <nav> of role="tab" buttons into a tab bar. Returns settle(): call it after the selected tab changed. */
export function tabbar(nav) {
  // Beside the bar, not in it: inside, the glass could only see the bar's own see-through layer and the words would show twice.
  const lens = Object.assign(document.createElement("span"), { className: "lens" });
  nav.after(lens);
  const tabs = () => [...nav.querySelectorAll('[role="tab"]')];
  let x = null, v = 0, to = 0, lift = 0, lv = 0, up = 0, w = 0, last = 0, frame = 0, drag = null;

  function draw() {
    const pull = Math.min(Math.abs(v) / 4200, 0.2);
    lens.style.transform = `translateX(${x}px) scale(${1 + pull + lift * 0.1}, ${1 - pull * 0.6 + lift * 0.24})`;
    lens.style.setProperty("--lift", Math.max(0, Math.min(1, lift)).toFixed(3));
    lens.classList.toggle("up", lift > 0.04);
  }
  function step(now) {
    let dt = Math.min((now - last) / 1000, 0.032);
    last = now;
    for (; dt > 0; dt -= 0.004) {
      const d = Math.min(dt, 0.004);
      v += ((to - x) * STIFF - v * DAMP) * d; x += v * d;
      const rise = up || Math.abs(v) > 260 ? 1 : 0;
      lv += ((rise - lift) * 420 - lv * 26) * d; lift += lv * d;
    }
    const done = !up && Math.abs(to - x) < 0.2 && Math.abs(v) < 4 && Math.abs(lift) < 0.01 && Math.abs(lv) < 0.1;
    if (done) { x = to; v = lift = lv = 0; }
    draw();
    frame = done ? 0 : requestAnimationFrame(step);
  }
  function wake() {
    if (still()) { x = to; v = lift = 0; return draw(); }
    if (!frame) { last = performance.now(); frame = requestAnimationFrame(step); }
  }
  function settle() {
    const on = nav.querySelector('[aria-selected="true"]');
    if (!on?.offsetWidth || drag?.moved) return;
    w = on.offsetWidth;
    Object.assign(lens.style, { width: `${w}px`, height: `${on.offsetHeight}px`, left: `${nav.offsetLeft + nav.clientLeft}px`, top: `${nav.offsetTop + nav.clientTop + on.offsetTop}px` });
    if (to === on.offsetLeft && x !== null) return;
    to = on.offsetLeft;
    x ??= to; // the first time it is simply there
    wake();
  }

  nav.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    drag = { from: e.clientX, moved: false };
    up = 1;
    wake();
  });
  nav.addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (!drag.moved && Math.abs(e.clientX - drag.from) < 5) return;
    if (!drag.moved) { drag.moved = true; nav.setPointerCapture(e.pointerId); }
    const all = tabs(), min = all[0].offsetLeft, max = all.at(-1).offsetLeft;
    const want = e.clientX - nav.getBoundingClientRect().left - w / 2;
    to = want < min ? min + (want - min) * 0.2 : want > max ? max + (want - max) * 0.2 : want; // rubber band at the ends
    wake();
  });
  const drop = (e) => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null; up = 0;
    if (moved) {
      const near = tabs().reduce((a, b) => (Math.abs(b.offsetLeft - to) < Math.abs(a.offsetLeft - to) ? b : a));
      if (e.type === "pointerup" && near.ariaSelected !== "true") near.click();
      settle();
    }
    wake();
  };
  addEventListener("pointerup", drop);
  addEventListener("pointercancel", drop);
  glass(lens);
  new ResizeObserver(settle).observe(nav);
  return settle;
}
