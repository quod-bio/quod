// The host side of quod-frame: one locked iframe per graph (spec/SPEC.md section 4.1).
//
// Everything a graph sends back is untrusted. The iframe can only reply over the MessagePort it was given,
// and the host reads nothing from it but a status, a hover flag, an error string and exported image bytes.
// PNG bytes are only drawn as a picture; SVG is rebuilt from an allow list (export-svg.js) before saving.

import { sanitizeSvg } from "./export-svg.js";

/** Exactly this, and never allow-same-origin: the graph must keep an opaque origin. */
const SANDBOX = "allow-scripts";
const CSP = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'";
const EXPORT_TIMEOUT_MS = 30000;
const MAX_MESSAGE = 300;

const assetText = async (name) => {
  const response = await fetch(new URL(name, import.meta.url));
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
  return response.text();
};

let documentPromise = null;
/** The iframe document, the same for every graph: CSP first, then styles, libraries and runtime, all inline. */
function frameDocument() {
  documentPromise ??= Promise.all(["quod-frame-fonts.css", "quod-frame.css", "quod-libs.js", "quod-frame.js"].map(assetText))
    .then(([fonts, css, libs, runtime]) => `<!doctype html><html lang="en"><head><meta charset="utf-8">`
      + `<meta http-equiv="Content-Security-Policy" content="${CSP}">`
      + `<meta name="viewport" content="width=device-width,initial-scale=1">`
      + `<style id="quod-fonts">${fonts}</style><style>${css}</style></head><body>`
      + `<script>${libs}</script><script>${runtime}</script></body></html>`);
  return documentPromise;
}

/**
 * Run `source` (a graph module's text) in a locked iframe inside `box`.
 * Returns { setTheme(theme), reset(), exportPng(): Promise<Blob>, exportSvg(): Promise<Blob> }.
 */
export async function mountGraph(box, { title, source, tables, files, theme, onRendered, onError }) {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", SANDBOX);
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.title = title;
  iframe.className = "q-graph__iframe";
  iframe.srcdoc = await frameDocument();

  const { port1: port, port2 } = new MessageChannel();
  const exports = new Map();
  let nextExport = 1;
  let stopped = null;
  let hovered = false;

  const settle = (id, act) => {
    const waiting = exports.get(id);
    if (!waiting) return;
    exports.delete(id);
    clearTimeout(waiting.timer);
    act(waiting);
  };
  const text = (value) => String(value).slice(0, MAX_MESSAGE);

  port.onmessage = ({ data }) => {
    if (data?.type === "rendered") onRendered();
    else if (data?.type === "hover") hovered = true;
    else if (data?.type === "error") onError(`This graph could not be drawn: ${text(data.message)}`);
    else if (data?.type === "exported" && data.bytes instanceof ArrayBuffer) {
      settle(data.id, ({ resolve }) => resolve(data.bytes));
    } else if (data?.type === "export-error") settle(data.id, ({ reject }) => reject(new Error(text(data.message))));
  };

  let loads = 0;
  iframe.addEventListener("load", () => {
    loads += 1;
    if (loads === 1) {
      // An opaque origin cannot be named, so the target is "*". The port goes only to this document.
      iframe.contentWindow.postMessage({ type: "init", source, tables, files, theme }, "*", [port2]);
      return;
    }
    // A second load means the graph navigated its own iframe away. Nothing it shows can be trusted now.
    stopped = "This graph tried to leave its sandbox and was stopped.";
    port.close();
    iframe.remove();
    for (const id of [...exports.keys()]) settle(id, ({ reject }) => reject(new Error(stopped)));
    onError(stopped);
  });
  // The page gets no event when the pointer crosses the iframe's edge, only its own next move.
  document.addEventListener("pointermove", (event) => {
    if (!hovered || event.pointerType !== "mouse") return;
    hovered = false;
    port.postMessage({ type: "leave" });
  });
  box.append(iframe);

  const exportImage = (format) => {
    if (stopped) return Promise.reject(new Error(stopped));
    return new Promise((resolve, reject) => {
      const id = nextExport++;
      const timer = setTimeout(() => settle(id, (waiting) => waiting.reject(new Error("the graph did not answer"))), EXPORT_TIMEOUT_MS);
      exports.set(id, { resolve, reject, timer });
      port.postMessage({ type: "export", id, format });
    });
  };

  return {
    setTheme(next) { port.postMessage({ type: "theme", theme: next }); },
    reset() { port.postMessage({ type: "reset" }); },
    exportPng: async () => new Blob([await exportImage("png")], { type: "image/png" }),
    exportSvg: async () => sanitizeSvg(await exportImage("svg")),
  };
}
