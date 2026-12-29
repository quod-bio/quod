// quod-frame: runs one graph inside the locked iframe (spec/SPEC.md section 4).
//
// The iframe has an opaque origin (sandbox="allow-scripts") and a CSP with connect-src 'none', so it can
// only draw what it is sent. The host sends one window message carrying a MessagePort; everything after
// that goes over the port, which a page the graph might navigate to would not have.
//
//   host -> frame  init   { source, tables: { name: json text }, files: { key: text }, theme }
//                  theme  { theme }
//                  reset
//                  leave  the pointer left the iframe
//                  export { id, format: "png" | "svg" }
//   frame -> host  rendered | error { message } | exported { id, bytes } | export-error { id, message }
//
// Resizing needs no message: the host sizes the iframe and the frame watches its own viewport.
import { toPng, toSvg } from "./export.js";
import { kit } from "./kit.js";

const COMPACT_BELOW = 640;
const RESIZE_DEBOUNCE_MS = 150;
const EXPORT_READY_MS = 15000;
const EXPORT_PASS = { width: 864, height: 500, pixelRatio: 2.4 };
const TYPING = "input, select, textarea";

// CSP does not cover WebRTC, the one other way a script here could open a connection.
for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel"]) {
  try { Object.defineProperty(globalThis, name, { value: undefined }); } catch { /* not configurable */ }
}

const libs = globalThis.QuodLibs;
delete globalThis.QuodLibs;

addEventListener("message", function init(event) {
  if (event.source !== parent || event.data?.type !== "init" || !event.ports[0]) return;
  removeEventListener("message", init);
  start(event.ports[0], event.data);
});

function start(port, { source, tables, files, theme }) {
  let graph = null;
  let handle = {};
  let root = null;
  let drawn = { width: 0, height: 0 };
  let resizePending = false;
  let resizeTimer = 0;
  let queue = Promise.resolve();

  const report = (error) => {
    console.error(error);
    port.postMessage({ type: "error", message: String(error?.message ?? error) });
  };
  // One job at a time: a pass never starts while another is still drawing.
  const enqueue = (job) => { queue = queue.then(job).catch(report); };

  const applyTheme = () => {
    const style = document.documentElement.style;
    document.documentElement.dataset.theme = theme.mode; // for the controls (frame.css)
    style.colorScheme = theme.mode;
    for (const [name, value] of Object.entries(theme.tokens)) style.setProperty(`--qk-${name}`, value);
  };

  const makeRoot = ({ width, height }) => {
    const element = document.createElement("div");
    element.className = "quod-root";
    element.style.width = `${width}px`;
    element.style.height = `${height}px`;
    return element;
  };

  // Tables are parsed for each pass, so a graph that sorts or edits its rows cannot affect the next one.
  const pass = async (element, size, { embed, pixelRatio, onExportReady }) => graph.default({
    root: element,
    data: {
      tables: Object.fromEntries(Object.entries(tables).map(([name, json]) => [name, JSON.parse(json)])),
      files: { ...files },
    },
    theme: structuredClone(theme),
    width: size.width,
    height: size.height,
    compact: size.width < COMPACT_BELOW,
    embed,
    pixelRatio,
    ...libs,
    kit,
    onExportReady,
  });

  const destroy = (old) => {
    try { old?.destroy?.(); } catch (error) { console.error(error); }
  };

  const viewport = () => ({ width: document.documentElement.clientWidth, height: document.documentElement.clientHeight });

  async function draw() {
    // A module that failed to load has been reported; drawing again would only replace that with a TypeError.
    if (!graph) return;
    const size = viewport();
    if (!size.width || !size.height) { // hidden: the resize on showing draws it
      drawn = size;
      return;
    }
    destroy(handle);
    handle = {};
    root?.remove();
    root = makeRoot(size);
    document.body.append(root);
    drawn = size;
    handle = (await pass(root, size, { embed: false, pixelRatio: devicePixelRatio, onExportReady() {} })) ?? {};
    port.postMessage({ type: "rendered" });
  }

  // A phone's keyboard resizes the page as a field takes focus. Redrawing then would destroy the field
  // being typed in, so wait until it is left.
  const typing = () => document.hasFocus() && root?.contains(document.activeElement) && document.activeElement.matches(TYPING);
  const onResize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const size = viewport();
      resizePending = false;
      if (!size.width || !size.height) return;
      if (size.width === drawn.width && size.height === drawn.height) return;
      if (typing()) resizePending = true;
      else enqueue(draw);
    }, RESIZE_DEBOUNCE_MS);
  };
  addEventListener("resize", onResize);
  document.addEventListener("focusout", () => { if (resizePending) onResize(); });

  // A pointer that jumps from a mark straight out of the iframe may send no leave event here, which would
  // strand a tooltip. The host sees it go, and says so.
  let hovered = null;
  document.addEventListener("pointerover", (event) => {
    if (event.pointerType !== "mouse") return;
    if (!hovered) port.postMessage({ type: "hover" });
    hovered = event.target;
  }, true);
  document.addEventListener("pointerout", (event) => { if (!event.relatedTarget) hovered = null; }, true);
  const leave = () => {
    const target = hovered;
    hovered = null;
    if (!target?.isConnected) return;
    const at = { clientX: -1, clientY: -1 };
    target.dispatchEvent(new PointerEvent("pointerout", { ...at, bubbles: true, pointerType: "mouse" }));
    target.dispatchEvent(new MouseEvent("mouseout", { ...at, bubbles: true }));
    for (let node = target; node; node = node.parentElement) {
      node.dispatchEvent(new PointerEvent("pointerleave", { ...at, pointerType: "mouse" }));
      node.dispatchEvent(new MouseEvent("mouseleave", at));
    }
  };

  async function exportImage(id, format) {
    const stage = makeRoot(EXPORT_PASS);
    stage.classList.add("quod-stage");
    stage.setAttribute("aria-hidden", "true");
    stage.inert = true;
    document.body.append(stage);
    const ready = withResolvers();
    const timer = setTimeout(() => ready.reject(new Error("the graph never called onExportReady")), EXPORT_READY_MS);
    const passed = pass(stage, EXPORT_PASS, { embed: true, pixelRatio: EXPORT_PASS.pixelRatio, onExportReady: ready.resolve });
    passed.catch(ready.reject);
    try {
      const payload = await ready.promise;
      await document.fonts.ready;
      const bytes = format === "svg" ? toSvg(payload, stage, EXPORT_PASS, theme.tokens.bg) : await toPng(payload, stage, EXPORT_PASS);
      port.postMessage({ type: "exported", id, bytes }, [bytes]);
    } catch (error) {
      console.error(error);
      port.postMessage({ type: "export-error", id, message: String(error?.message ?? error) });
    } finally {
      clearTimeout(timer);
      stage.remove();
      passed.then(destroy, () => {});
    }
  }

  port.onmessage = ({ data: message }) => {
    if (message.type === "theme") {
      enqueue(() => {
        theme = message.theme;
        applyTheme();
        return draw();
      });
    } else if (message.type === "reset") {
      enqueue(() => (typeof handle.reset === "function" ? handle.reset() : draw()));
    } else if (message.type === "leave") {
      leave();
    } else if (message.type === "export") {
      enqueue(() => exportImage(message.id, message.format));
    }
  };

  applyTheme();
  enqueue(async () => {
    // Text is measured while drawing, so the fonts must be in first.
    await Promise.all(['400 13px "Archivo"', '400 13px "IBM Plex Mono"', '400 13px "Newsreader"'].map((font) => document.fonts.load(font)));
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    let loaded;
    try { loaded = await import(url); } finally { URL.revokeObjectURL(url); }
    if (typeof loaded.default !== "function") throw new Error("the graph has no default render() export");
    graph = loaded;
    await draw();
  });
}

/** Promise.withResolvers, for browsers without it. */
function withResolvers() {
  const out = {};
  out.promise = new Promise((resolve, reject) => Object.assign(out, { resolve, reject }));
  return out;
}
