// Turns an export pass into a PNG or an SVG inside the iframe. The host treats both as untrusted.

/** Computed properties copied onto the SVG clone, so it draws the same away from this document's CSS. */
const STYLE_PROPS = [
  "display", "visibility", "opacity", "color",
  "fill", "fill-opacity", "fill-rule",
  "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray", "stroke-dashoffset",
  "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "paint-order",
  "stop-color", "stop-opacity", "mix-blend-mode", "shape-rendering", "vector-effect",
  "font-family", "font-size", "font-weight", "font-style", "font-variant-numeric",
  "letter-spacing", "text-anchor", "dominant-baseline", "text-decoration",
];

/** The @font-face rules (data: URIs) for the families named in `text`. */
function fontFaces(text) {
  const css = document.getElementById("quod-fonts").textContent;
  return (css.match(/@font-face\s*\{[^}]*\}/g) ?? [])
    .filter((rule) => text.includes(/font-family:\s*"([^"]+)"/.exec(rule)?.[1] ?? "\0"))
    .join("");
}

function serialise(svg, rect, scale) {
  const clone = svg.cloneNode(true);
  const sources = [svg, ...svg.querySelectorAll("*")];
  const copies = [clone, ...clone.querySelectorAll("*")];
  sources.forEach((source, i) => {
    const computed = getComputedStyle(source);
    for (const name of STYLE_PROPS) copies[i].style.setProperty(name, computed.getPropertyValue(name));
  });
  for (const node of clone.querySelectorAll("[data-export-ignore]")) node.remove();
  if (!clone.getAttribute("viewBox")) clone.setAttribute("viewBox", `0 0 ${rect.width} ${rect.height}`);
  // Sized in output pixels, so browsers that rasterise an SVG image at its own size stay sharp.
  for (const [name, size] of [["width", rect.width * scale], ["height", rect.height * scale]]) {
    clone.setAttribute(name, String(size));
    clone.style.setProperty(name, `${size}px`, "important");
  }
  clone.style.setProperty("max-width", "none", "important");
  const markup = new XMLSerializer().serializeToString(clone);
  const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
  style.textContent = fontFaces(markup.replaceAll("&quot;", '"'));
  clone.prepend(style);
  return new XMLSerializer().serializeToString(clone);
}

async function loadSvg(markup) {
  const url = URL.createObjectURL(new Blob([markup], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The outermost visible SVGs of what the graph passed to onExportReady (an <svg>, or an element holding some). */
function outerSvgs(element) {
  if (element.closest("svg")) return [element.closest("svg")];
  return [...element.querySelectorAll("svg")].filter((svg) => !svg.parentElement.closest("svg")
    && !svg.closest("[data-export-ignore]") && svg.getClientRects().length > 0);
}

/**
 * Draw the ready `payload` of a pass rendered into `stage` ({ width, height } CSS px) and return PNG bytes.
 * The background stays transparent: the host paints it.
 */
export async function toPng(payload, stage, { width, height, pixelRatio }) {
  const out = document.createElement("canvas");
  out.width = Math.round(width * pixelRatio);
  out.height = Math.round(height * pixelRatio);
  const context = out.getContext("2d");
  const origin = stage.getBoundingClientRect();
  const draw = (source, rect) => context.drawImage(
    source,
    (rect.left - origin.left) * pixelRatio, (rect.top - origin.top) * pixelRatio,
    rect.width * pixelRatio, rect.height * pixelRatio,
  );
  if (payload?.kind === "webgl") {
    if (!(payload.canvas instanceof HTMLCanvasElement)) throw new Error("onExportReady gave no canvas");
    draw(payload.canvas, payload.canvas.getBoundingClientRect());
  } else {
    const svgs = payload?.element instanceof Element ? outerSvgs(payload.element) : [];
    if (!svgs.length) throw new Error("onExportReady gave no visible <svg>");
    for (const svg of svgs) {
      const rect = svg.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const image = await loadSvg(serialise(svg, rect, pixelRatio));
      draw(image, rect);
    }
  }
  const blob = await new Promise((resolve) => out.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("the PNG could not be encoded");
  return blob.arrayBuffer();
}

const SVG = "http://www.w3.org/2000/svg";

/** The visible SVGs of the pass as one SVG document of `width` x `height`, on `background`. */
export function toSvg(payload, stage, { width, height }, background) {
  const svgs = payload?.element instanceof Element ? outerSvgs(payload.element) : [];
  if (payload?.kind === "webgl" || !svgs.length) throw new Error("this graph has no SVG to export");
  const origin = stage.getBoundingClientRect();
  const out = document.createElementNS(SVG, "svg");
  for (const [name, value] of Object.entries({ width, height, viewBox: `0 0 ${width} ${height}` })) out.setAttribute(name, value);
  const paper = document.createElementNS(SVG, "rect");
  for (const [name, value] of Object.entries({ width, height, fill: background })) paper.setAttribute(name, value);
  out.append(paper);
  for (const svg of svgs) {
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const part = new DOMParser().parseFromString(serialise(svg, rect, 1), "image/svg+xml").documentElement;
    part.setAttribute("x", rect.left - origin.left);
    part.setAttribute("y", rect.top - origin.top);
    out.append(document.importNode(part, true));
  }
  return new TextEncoder().encode(new XMLSerializer().serializeToString(out)).buffer;
}
