// `kit`: the shared drawing helpers a graph is given. The contract is spec/SPEC.md section 4.3.
import { ui } from "./kit-ui.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const COMPACT_BELOW = 640;
const fontSize = (compact) => (compact ? 11 : 13);

function svg(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs ?? {})) {
    if (value !== null && value !== undefined) node.setAttribute(name, value);
  }
  if (text !== null && text !== undefined) node.textContent = text;
  return node;
}

function layout({ width, height, compact = width < COMPACT_BELOW }) {
  const margin = compact
    ? { top: 30, right: 16, bottom: 48, left: 46 }
    : { top: 24, right: 20, bottom: 56, left: 64 };
  return {
    ...margin,
    innerW: Math.max(0, width - margin.left - margin.right),
    innerH: Math.max(0, height - margin.top - margin.bottom),
  };
}

function plotStyle(theme, lay) {
  const width = lay.left + lay.innerW + lay.right;
  return {
    width,
    height: lay.top + lay.innerH + lay.bottom,
    marginTop: lay.top,
    marginRight: lay.right,
    marginBottom: lay.bottom,
    marginLeft: lay.left,
    style: {
      background: "transparent",
      color: theme.tokens.ink,
      fontFamily: theme.tokens.font,
      fontSize: `${fontSize(width < COMPACT_BELOW)}px`,
      overflow: "visible",
    },
  };
}

let ruler = null;
/** Axes name their quantity and unit in mono. A title too long for that is set in the narrower sans. */
function axisFont(text, size, room, { font, fontMono }) {
  ruler ??= document.createElement("canvas").getContext("2d");
  ruler.font = `400 ${size}px ${fontMono}`;
  return ruler.measureText(text).width <= room
    ? { "font-family": fontMono, "font-weight": 400 }
    : { "font-family": font, "font-weight": 500 };
}

/** x: centred under the tick labels. y: rotated beside the axis, or set above it when compact. */
function axisTitles(svgEl, { x, y, width, height, lay, theme }) {
  const compact = width < COMPACT_BELOW;
  const size = fontSize(compact);
  const common = (text, room) => ({ ...axisFont(text, size, room, theme.tokens), "font-size": size, fill: theme.tokens.muted });
  if (x) {
    svgEl.append(svg("text", { ...common(x, lay.innerW), x: lay.left + lay.innerW / 2, y: height - 8, "text-anchor": "middle" }, x));
  }
  if (y && compact) {
    svgEl.append(svg("text", { ...common(y, width - 4), x: 2, y: Math.max(size, lay.top - 12), "text-anchor": "start" }, y));
  } else if (y) {
    const middle = lay.top + lay.innerH / 2;
    svgEl.append(svg("text", { ...common(y, lay.innerH), "text-anchor": "middle", transform: `translate(${size + 2},${middle}) rotate(-90)` }, y));
  }
}

function ndMarker(cx, cy, r, theme) {
  return svg("circle", { cx, cy, r, fill: "none", stroke: theme.tokens.warm, "stroke-width": 1.5, "pointer-events": "all" });
}

function labelCanvas(lines, { theme, size = 13, color = theme.tokens.ink, font = "sans", align = "left", pixelRatio = 1 }) {
  const family = font === "mono" ? theme.tokens.fontMono : theme.tokens.font;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  const setFont = () => { context.font = `400 ${size * pixelRatio}px ${family}`; };
  setFont();
  const pad = Math.ceil(2 * pixelRatio);
  const lineHeight = Math.round(size * pixelRatio * 1.35);
  canvas.width = Math.ceil(Math.max(1, ...lines.map((line) => context.measureText(line).width))) + 2 * pad;
  canvas.height = Math.max(1, lineHeight * lines.length) + 2 * pad;
  canvas.style.width = `${canvas.width / pixelRatio}px`;
  canvas.style.height = `${canvas.height / pixelRatio}px`;
  setFont(); // resizing a canvas clears its state
  context.fillStyle = color;
  context.textBaseline = "middle";
  context.textAlign = align;
  const x = { left: pad, center: canvas.width / 2, right: canvas.width - pad }[align];
  lines.forEach((line, i) => context.fillText(line, x, pad + lineHeight * (i + 0.5)));
  return canvas;
}

/**
 * Make hover readouts work by touch. A finger has no hover: the browser sends pointerleave as it lifts,
 * and a tap may send no pointermove. So the touch pointerleave is swallowed, and a tap replays the mouse
 * events a graph already listens for. The readout stays until the next tap elsewhere or a scroll.
 */
function touchHover(root, hide) {
  const fire = (node, type, at, bubbles) => node.dispatchEvent(new PointerEvent(type, {
    bubbles, clientX: at.clientX, clientY: at.clientY, pointerType: "mouse",
  }));
  // pointerenter and pointerleave do not bubble: send one to the mark and to each ancestor inside root.
  const chain = (node, type, at) => {
    for (let n = node; n && n !== root; n = n.parentNode) fire(n, type, at, false);
  };
  const onGraphic = (target) => root.contains(target) && Boolean(target.closest?.("svg, canvas"));
  let shown = null;
  let start = null;
  const dismiss = (at) => {
    if (shown) chain(shown, "pointerleave", at);
    shown = null;
    hide();
  };
  const listeners = [
    [root, "pointerleave", (event) => {
      if (event.pointerType === "touch" && event.target.closest?.("svg, canvas")) event.stopPropagation();
    }],
    [document, "pointerdown", (event) => {
      if (event.pointerType === "touch") start = { x: event.clientX, y: event.clientY };
    }],
    [document, "pointerup", (event) => {
      if (event.pointerType !== "touch" || !start) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 10) return;
      const at = { clientX: event.clientX, clientY: event.clientY };
      const target = event.target;
      // After the graph's own pointerup and click handlers, which may redraw the mark under the finger.
      setTimeout(() => {
        if (!onGraphic(target) && target.isConnected) { dismiss(at); return; }
        const mark = target.isConnected ? target : document.elementFromPoint(at.clientX, at.clientY);
        if (!mark || !onGraphic(mark)) return;
        if (shown && shown !== mark) dismiss(at);
        shown = mark;
        chain(mark, "pointerenter", at);
        // Entering may redraw too.
        fire(mark.isConnected ? mark : document.elementFromPoint(at.clientX, at.clientY) ?? root, "pointermove", at, true);
      }, 30);
    }],
    [document, "pointercancel", (event) => {
      if (event.pointerType === "touch") dismiss(event);
    }],
  ];
  for (const [node, type, listener] of listeners) node.addEventListener(type, listener, true);
  return () => { for (const [node, type, listener] of listeners) node.removeEventListener(type, listener, true); };
}

/**
 * A graph may call show() and hide() many times between two frames as the pointer crosses dense marks. Only the last
 * call counts, once per frame. The box of `root` is read once per hover, and the tip measured only when its text changes.
 */
function tooltip(root, theme) {
  const { tokens } = theme;
  const tip = document.createElement("div");
  tip.className = "qk-tip";
  tip.setAttribute("role", "tooltip");
  tip.setAttribute("data-export-ignore", "");
  tip.hidden = true;
  Object.assign(tip.style, { background: tokens.ink, color: tokens.bg, fontFamily: tokens.font });
  if (getComputedStyle(root).position === "static") root.style.position = "relative";
  root.append(tip);

  let next = null; // what to show, or null to hide
  let frame = 0;
  let shown = []; // the lines the tip holds
  let size = null;
  let box = null;
  const forget = () => { box = null; };

  const place = (pointer, length, room) => {
    const after = pointer + 14;
    const at = after + length > room - 4 ? pointer - length - 14 : after;
    return Math.max(4, Math.min(at, room - length - 4));
  };
  const draw = () => {
    frame = 0;
    if (!next) {
      tip.hidden = true;
      forget();
      return;
    }
    const { x, y, lines } = next;
    box ??= root.getBoundingClientRect(); // before anything is written
    if (lines.length !== shown.length || lines.some((line, i) => line !== shown[i])) {
      tip.replaceChildren(...lines.map((line) => {
        const row = document.createElement("div");
        row.textContent = line;
        return row;
      }));
      shown = lines;
      size = null;
    }
    if (!tip.isConnected) root.append(tip); // the graph may have cleared root since
    tip.hidden = false;
    size ??= { width: tip.offsetWidth, height: tip.offsetHeight };
    tip.style.transform = `translate(${place(x - box.left, size.width, box.width)}px, ${place(y - box.top, size.height, box.height)}px)`;
  };
  const update = (wanted) => {
    next = wanted;
    frame ||= requestAnimationFrame(draw);
  };
  const hide = () => { if (next || !tip.hidden) update(null); };

  const removeTouch = touchHover(root, hide);
  addEventListener("scroll", forget, { capture: true, passive: true });
  addEventListener("resize", forget);
  return {
    show(event, lines) { update({ x: event.clientX, y: event.clientY, lines: lines.map((line) => String(line ?? "")) }); },
    hide,
    destroy() {
      cancelAnimationFrame(frame);
      removeEventListener("scroll", forget, { capture: true });
      removeEventListener("resize", forget);
      removeTouch();
      tip.remove();
    },
  };
}

export const kit = Object.freeze({
  ND_LABEL: "n.d.",
  svg,
  layout,
  plotStyle,
  axisTitles,
  ndMarker,
  labelCanvas,
  tooltip,
  ui,
});
