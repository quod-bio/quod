// The scrollbar as a ruler: thin until pointed at, with a mark where each section starts. The browser still does
// the scrolling, so wheel, trackpad and keys work as ever; this only draws the bar and lets it be dragged.
// Touch screens and forced colours keep the browser's own.
import { glide, stopGlide } from "./glide.js";

const MIN_THUMB = 32;
const REACH = 6;
const drawn = matchMedia("(pointer: fine)").matches && !matchMedia("(forced-colors: active)").matches;

/**
 * `axis` is "x" or "y". `marks()` gives the sections as { name, top } in scroll pixels, for the page only.
 * Returns a function that measures again.
 */
function scrollbar(element, axis, { place, marks } = {}) {
  const page = element === document.documentElement;
  const across = axis === "x";
  const bar = document.createElement("div");
  bar.className = `q-bar q-bar--${axis}${page ? " q-bar--page" : ""}`;
  bar.setAttribute("aria-hidden", "true");
  const thumb = Object.assign(document.createElement("div"), { className: "q-bar__thumb" });
  const name = Object.assign(document.createElement("div"), { className: "q-bar__name" });
  bar.append(thumb);
  if (marks) bar.append(name);
  place(bar);

  const at = () => (across ? element.scrollLeft : element.scrollTop);
  const to = (value) => { if (across) element.scrollLeft = value; else element.scrollTop = value; };
  let length = 0;
  let size = 0;
  let max = 0;
  let sections = [];
  let held = null;
  let moving = 0;
  let queued = false;

  const offset = (value) => (max ? (value / max) * (length - size) : 0);
  const draw = () => { thumb.style.transform = across ? `translateX(${offset(at())}px)` : `translateY(${offset(at())}px)`; };
  const measure = () => {
    queued = false;
    length = across ? element.clientWidth : page ? innerHeight : element.clientHeight;
    const full = across ? element.scrollWidth : element.scrollHeight;
    max = Math.max(0, full - length);
    bar.toggleAttribute("data-has", max > 1 && length > 40);
    if (!page && !across) Object.assign(bar.style, { top: `${element.offsetTop + element.clientTop}px`, height: `${length}px` });
    size = Math.max(MIN_THUMB, (length * length) / Math.max(1, full));
    thumb.style[across ? "width" : "height"] = `${size}px`;
    if (marks) {
      sections = marks().map((mark) => ({ ...mark, top: Math.max(0, Math.min(max, mark.top)) }));
      for (const old of bar.querySelectorAll(".q-bar__mark")) old.remove();
      thumb.before(...sections.map(({ top }) => {
        const mark = Object.assign(document.createElement("i"), { className: "q-bar__mark" });
        mark.style.top = `${offset(top)}px`;
        return mark;
      }));
    }
    draw();
  };
  const later = () => { if (!queued) { queued = true; requestAnimationFrame(measure); } };

  const pointer = (event) => {
    const box = bar.getBoundingClientRect();
    return across ? event.clientX - box.left : event.clientY - box.top;
  };
  const onThumb = (y) => y >= offset(at()) && y <= offset(at()) + size;
  /** Where pressing at `y` leads: to a section within reach, or to that place. */
  const aim = (y) => {
    const [near] = sections.map((mark) => ({ far: Math.abs(offset(mark.top) - y), mark })).sort((a, b) => a.far - b.far);
    return near && near.far <= REACH ? near.mark.top : Math.max(0, Math.min(max, ((y - size / 2) / Math.max(1, length - size)) * max));
  };
  const say = (value, y = offset(at()) + size / 2) => {
    const section = sections.findLast(({ top }) => top <= value + 2);
    name.toggleAttribute("data-on", Boolean(section));
    if (!section) return;
    name.textContent = section.name;
    name.style.transform = `translateY(${Math.max(4, Math.min(length - 34, y - 14))}px)`;
  };

  (page ? window : element).addEventListener("scroll", () => {
    draw();
    bar.dataset.moving = "";
    clearTimeout(moving);
    moving = setTimeout(() => delete bar.dataset.moving, 600);
    if (held) say(at());
  }, { passive: true });
  bar.addEventListener("pointermove", (event) => {
    const y = pointer(event);
    if (held) to(((y - held.grip) / Math.max(1, length - size)) * max);
    else if (onThumb(y)) say(at());
    else say(aim(y), y);
  });
  bar.addEventListener("pointerleave", () => { if (!held) delete name.dataset.on; });
  bar.addEventListener("pointerdown", (event) => {
    if (event.button) return;
    event.preventDefault();
    stopGlide();
    bar.setPointerCapture(event.pointerId);
    const y = pointer(event);
    if (onThumb(y)) {
      held = { grip: y - offset(at()) };
      bar.dataset.held = "";
      say(at());
    } else glide(at, to, aim(y), 240);
  });
  const release = () => {
    held = null;
    delete bar.dataset.held;
    if (!bar.matches(":hover")) delete name.dataset.on;
  };
  bar.addEventListener("pointerup", release);
  bar.addEventListener("pointercancel", release);
  if (!page) {
    bar.addEventListener("wheel", (event) => {
      event.preventDefault();
      if (across) element.scrollLeft += event.deltaX || event.deltaY;
      else element.scrollTop += event.deltaY;
    }, { passive: false });
  }
  new ResizeObserver(later).observe(page ? document.body : element);
  if (page) addEventListener("resize", later);
  else for (const child of element.children) new ResizeObserver(later).observe(child);
  measure();
  return later;
}

/** The page's own bar. Returns a function to call when its sections change. */
export function pageScrollbar(marks) {
  if (!drawn) return () => {};
  document.documentElement.classList.add("q-scrolls");
  return scrollbar(document.documentElement, "y", { place: (bar) => document.body.append(bar), marks });
}

/** Bars for a box that scrolls: one over its right edge, and one in a strip of its own below. */
export function boxScrollbars(element) {
  if (!drawn) return;
  const wrap = Object.assign(document.createElement("div"), { className: "q-bars" });
  element.replaceWith(wrap);
  wrap.append(element);
  element.classList.add("q-scrolls");
  scrollbar(element, "y", { place: (bar) => wrap.append(bar) });
  scrollbar(element, "x", { place: (bar) => wrap.append(bar) });
}
