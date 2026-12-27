// A graph's SVG comes from untrusted code and is saved to the reader's disk, where opening it could run
// script. It is parsed inertly here and rebuilt from an allow list: drawing elements only, no script, no
// event handlers and no address that leaves the file.

const SVG = "http://www.w3.org/2000/svg";
const XLINK = "http://www.w3.org/1999/xlink";
const MAX_BYTES = 20_000_000;
const ELEMENTS = new Set([
  "svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "tspan", "textPath",
  "defs", "clipPath", "mask", "pattern", "linearGradient", "radialGradient", "stop", "marker", "symbol",
  "use", "image", "title", "desc", "style", "filter", "feBlend", "feColorMatrix", "feComposite", "feFlood",
  "feGaussianBlur", "feMerge", "feMergeNode", "feOffset", "feDropShadow",
]);
/** Raster pictures and fonts only: an SVG given as a data: address would arrive without being cleaned. */
const DATA = String.raw`data:(?:image\/(?:png|jpeg|jpg|webp|gif)|font\/(?:woff2|woff|ttf|otf))[;,]`;
/** In-file references and those embedded files. */
const LOCAL = new RegExp(String.raw`^\s*(?:#|${DATA})`, "i");
/** `<use>` draws what it points at into the document, so it may only point inside this one. */
const FRAGMENT = /^\s*#/;
const OUTSIDE_URL = new RegExp(String.raw`url\((?!\s*['"]?\s*(?:#|${DATA}))(?:"[^"]*"|'[^']*'|[^)"'])*\)`, "gi");
/** Functions that take an address as a bare string, with any strings and one level of brackets inside. */
const STRING_URL = /(?:-webkit-)?(?:image-set|src)\s*\((?:"[^"]*"|'[^']*'|\((?:"[^"]*"|'[^']*'|[^()"'])*\)|[^()"'])*\)/gi;
const NEEDS_CLEANING = /url\(|image-set|src\s*\(|@import|\\/i;

/** CSS with every address that leaves the file removed. Escapes could spell `url` or `@import`, so CSS with any is dropped. */
function safeCss(css) {
  if (css.includes("\\")) return "";
  const out = css.replace(/@import[^;]*;?/gi, "").replace(STRING_URL, "none").replace(OUTSIDE_URL, "none");
  // Anything too tangled to have matched goes altogether.
  return /(?:image-set|src)\s*\(/i.test(out) ? "" : out;
}

function clean(element) {
  for (const child of [...element.children]) {
    if (child.namespaceURI !== SVG || !ELEMENTS.has(child.localName)) child.remove();
    else clean(child);
  }
  const allowed = element.localName === "use" ? FRAGMENT : LOCAL;
  for (const attribute of [...element.attributes]) {
    const { name, localName, namespaceURI, value } = attribute;
    // xml:base would change what an in-file reference points at.
    if (/^on/i.test(localName) || name === "xml:base" || ((localName === "href" || namespaceURI === XLINK) && !allowed.test(value))) {
      element.removeAttributeNode(attribute);
    } else if (NEEDS_CLEANING.test(value)) attribute.value = safeCss(value);
  }
  if (element.localName === "style") element.textContent = safeCss(element.textContent);
}

/** The bytes a frame sent, as a safe SVG document. */
export function sanitizeSvg(bytes) {
  if (bytes.byteLength > MAX_BYTES) throw new Error("the SVG is too large");
  const parsed = new DOMParser().parseFromString(new TextDecoder().decode(bytes), "image/svg+xml");
  const svg = parsed.documentElement;
  if (svg.namespaceURI !== SVG || svg.localName !== "svg" || parsed.getElementsByTagName("parsererror").length) {
    throw new Error("the graph did not give an SVG");
  }
  clean(svg);
  // Serialising the element alone leaves any processing instruction or doctype behind.
  return new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
}
