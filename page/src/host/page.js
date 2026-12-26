// The browser half of the page. index.html already holds all the content (page/src/render.ts); this adds
// the three-frame navigation, theme, contents list, copy buttons, assistant links and the graphs.
import { CHAT_LINKS, PAGE_URL } from "../prompt.ts";
import { composePng } from "./export-image.js";
import { mountGraph } from "./graph-frame.js";

const root = document.documentElement;
const config = JSON.parse(document.getElementById("quod-config").textContent);
const $ = (selector, scope = document) => scope.querySelector(selector);
const $$ = (selector, scope = document) => [...scope.querySelectorAll(selector)];

// The summary for readers without JavaScript; this page says the same itself.
$("#quod-static")?.remove();

// ---------- Theme ----------

const themeListeners = [];

/** `theme` as graphs receive it (SPEC 4.2), read from the page's own CSS so there is one palette. */
function currentTheme() {
  const css = getComputedStyle(root);
  const read = (name) => css.getPropertyValue(`--q-${name}`).trim();
  const tokens = {
    bg: read("bg"),
    surface: read("surface"),
    subtle: read("subtle"),
    ink: read("ink"),
    muted: read("muted"),
    rule: read("rule"),
    ruleStrong: read("rule-strong"),
    accent: read("accent"),
    accent2: read("accent-2"),
    accent3: read("accent-3"),
    cobalt: read("cobalt"),
    warm: read("warm"),
    font: read("font-sans"),
    fontMono: read("font-mono"),
  };
  return {
    mode: root.dataset.theme,
    tokens,
    categorical: [tokens.accent, tokens.accent2, tokens.accent3, tokens.cobalt],
  };
}

function setTheme(mode) {
  if (root.dataset.theme === mode) return;
  root.dataset.theme = mode;
  for (const listener of themeListeners) listener(currentTheme());
}

const savedTheme = () => { try { return localStorage.getItem("quod-theme"); } catch { return null; } };
$(".q-nav__theme").addEventListener("click", () => {
  const mode = root.dataset.theme === "dark" ? "light" : "dark";
  try { localStorage.setItem("quod-theme", mode); } catch { /* storage blocked: the choice lasts this visit */ }
  setTheme(mode);
});
matchMedia("(prefers-color-scheme: light)").addEventListener("change", (event) => {
  if (!savedTheme()) setTheme(event.matches ? "light" : "dark");
});

// ---------- Frames: one view at a time, chosen by the hash, so any #id on the page is a link ----------

const frames = $$(".q-frame");
const viewListeners = [];
const scrolls = new Map();
let view = null;

function showView(id) {
  view = id;
  root.dataset.view = id;
  const at = frames.findIndex((frame) => frame.id === id);
  for (const tab of $$(".q-pager__tab")) {
    if (tab.dataset.view === id) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
  for (const step of $$(".q-pager__step")) {
    const to = frames[at + Number(step.dataset.step)];
    step.toggleAttribute("data-off", !to);
    if (!to) { step.removeAttribute("href"); step.setAttribute("aria-hidden", "true"); continue; }
    step.href = `#${to.id}`;
    step.removeAttribute("aria-hidden");
    const label = `${step.dataset.step > 0 ? "Next" : "Previous"}: ${to.getAttribute("aria-label") ?? "Data"}`;
    step.setAttribute("aria-label", label);
    step.title = label;
  }
  for (const listener of viewListeners) listener(id);
}

function route({ focus = true } = {}) {
  let target = null;
  try { target = document.getElementById(decodeURIComponent(location.hash.slice(1))); } catch { /* malformed hash */ }
  const frame = target?.closest(".q-frame") ?? frames[0];
  const changed = frame.id !== view;
  if (changed) showView(frame.id);
  if (target && target !== frame) {
    target.closest("details")?.setAttribute("open", "");
    target.scrollIntoView();
  } else if (changed) scrollTo(0, scrolls.get(frame.id) ?? 0);
  if (changed && focus) ($("[tabindex='-1']", frame) ?? frame).focus({ preventScroll: true });
}

history.scrollRestoration = "manual";
addEventListener("scroll", () => scrolls.set(view, scrollY), { passive: true });
addEventListener("hashchange", () => route());

// ---------- Contents list ----------

if ($(".q-toc")) {
  const toc = $(".q-toc");
  const toggle = $(".q-toc__toggle");
  const more = $(".q-toc__more");
  const items = $$(".q-toc__link").map((link) => ({ link, target: document.getElementById(link.hash.slice(1)) }));
  const order = [...items].sort((a, b) => (a.target.compareDocumentPosition(b.target) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  const setOpen = (open) => {
    toc.toggleAttribute("data-open", open);
    toggle.setAttribute("aria-expanded", String(open));
  };
  let current = null;
  const spy = () => {
    if (view !== "preprint") return;
    const line = innerHeight * 0.3;
    const atEnd = innerHeight + scrollY >= document.body.scrollHeight - 4 && scrollY > 0;
    const passed = order.filter(({ target }) => target.getBoundingClientRect().top <= line);
    const next = atEnd ? order.at(-1) : passed.at(-1) ?? order[0];
    if (!next || next === current) return;
    current?.link.removeAttribute("aria-current");
    current = next;
    current.link.setAttribute("aria-current", "true");
    more?.toggleAttribute("data-current", more.contains(current.link));
    $(".q-toc__now").textContent = current.link.textContent;
    const list = $(".q-toc__body");
    const box = list.getBoundingClientRect();
    const at = current.link.getBoundingClientRect();
    if (at.height && (at.top < box.top || at.bottom > box.bottom)) list.scrollTop += at.top - box.top - box.height / 2;
  };
  toggle.addEventListener("click", () => setOpen(!toc.hasAttribute("data-open")));
  toc.addEventListener("click", (event) => { if (event.target.closest("a")) setOpen(false); });
  addEventListener("scroll", () => requestAnimationFrame(spy), { passive: true });
  viewListeners.push(() => requestAnimationFrame(spy));
}

// ---------- Copying ----------

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* blocked, or not a secure context: try the older route */ }
  const area = document.createElement("textarea");
  area.value = text;
  area.readOnly = true;
  area.style.cssText = "position:fixed;top:0;opacity:0";
  document.body.append(area);
  area.select();
  let copied = false;
  try { copied = document.execCommand("copy"); } catch { /* reported by the caller */ }
  area.remove();
  return copied;
}

for (const button of $$("[data-copy]")) {
  let timer = 0;
  button.addEventListener("click", async () => {
    const source = $(button.dataset.copy);
    if (await copyText(source.textContent)) {
      button.dataset.copied = "";
      clearTimeout(timer);
      timer = setTimeout(() => delete button.dataset.copied, 1800);
    } else {
      source.closest("details")?.setAttribute("open", "");
      getSelection().selectAllChildren(source);
    }
  });
}

// ---------- Assistants ----------

{
  const pageUrl = new URL(".", location.href).href;
  const prompt = $("#prompt");
  prompt.textContent = prompt.textContent.replaceAll(PAGE_URL, pageUrl);
  const { before, abstract, after } = config.chat;
  const MAX_ENCODED = 6000;
  /** The abstract, cut at a sentence if the chat URL would be too long. */
  const short = () => {
    const build = (text) => `${before.replaceAll(PAGE_URL, pageUrl)}${text}${after}`;
    const sentences = abstract.match(/[^.]+(?:\.(?!\s)[^.]*)*\.?\s*/g) ?? [abstract];
    let text = abstract;
    while (sentences.length && encodeURIComponent(build(text)).length > MAX_ENCODED) {
      sentences.pop();
      text = `${sentences.join("").trim()} […]`;
    }
    return build(text);
  };
  const status = $(".q-ai__status");
  for (const { name, url, query } of CHAT_LINKS) {
    const link = $(`[data-chat="${name}"]`);
    if (query) link.href = `${url}?${query}=${encodeURIComponent(short())}`;
    link.addEventListener("click", async () => {
      const copied = await copyText(prompt.textContent);
      if (!copied) status.textContent = "";
      else status.textContent = query ? "The full prompt is copied too, for the data tasks." : `Prompt copied. Paste it into ${name}.`;
    });
  }
}

// ---------- Download menus ----------

document.addEventListener("click", (event) => {
  for (const menu of $$(".q-menu[open]")) {
    if (!menu.contains(event.target) || event.target.closest(".q-menu__list a")) menu.open = false;
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  for (const menu of $$(".q-menu[open]")) {
    menu.open = false;
    $("summary", menu).focus();
  }
});

// ---------- Table previews: filter and sort the rows that are in the page ----------

for (const preview of $$(".q-preview")) {
  const body = $("tbody", preview);
  const rows = $$("tr", body);
  const heads = $$("th", preview);
  const note = $(".q-preview__note", preview);
  const all = note.textContent;
  const filter = Object.assign(document.createElement("input"), { type: "search", className: "q-preview__filter", placeholder: "Filter these rows" });
  filter.setAttribute("aria-label", `Filter the rows shown of ${preview.closest("article").querySelector("h4").textContent}`);
  note.after(filter);
  filter.addEventListener("input", () => {
    const needle = filter.value.toLowerCase();
    let shown = 0;
    for (const row of rows) {
      row.hidden = !row.textContent.toLowerCase().includes(needle);
      if (!row.hidden) shown += 1;
    }
    note.textContent = needle ? `${shown} of the ${rows.length} rows shown match` : all;
  });
  heads.forEach((head, column) => {
    const button = Object.assign(document.createElement("button"), { type: "button", textContent: head.textContent });
    head.replaceChildren(button);
    const numeric = head.dataset.type === "integer" || head.dataset.type === "number";
    button.addEventListener("click", () => {
      const direction = head.getAttribute("aria-sort") === "ascending" ? -1 : 1;
      for (const other of heads) other.removeAttribute("aria-sort");
      head.setAttribute("aria-sort", direction > 0 ? "ascending" : "descending");
      // Missing values stay at the end whichever way the column is sorted.
      body.append(...[...rows].sort((a, b) => {
        const [x, y] = [a.cells[column], b.cells[column]];
        const gap = x.classList.contains("q-null") - y.classList.contains("q-null");
        if (gap) return gap;
        return direction * (numeric ? x.textContent - y.textContent : x.textContent.localeCompare(y.textContent));
      }));
    });
  });
}

// The bar names the dataset only once its own heading is out of view.
{
  const heading = $(".q-over h1");
  if (heading) {
    new IntersectionObserver(([entry]) => root.toggleAttribute("data-heading", entry.isIntersecting)).observe(heading);
  }
}

// ---------- Graphs ----------

const texts = new Map();
/** A file of this site as text, fetched once however many graphs use it. */
function fetchText(path) {
  if (!texts.has(path)) {
    texts.set(path, fetch(path).then((response) => {
      if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
      return response.text();
    }));
  }
  return texts.get(path);
}
const fetchAll = async (paths) => Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([key, path]) => [key, await fetchText(path)])));

function download(blob, name) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

async function startGraph(section, graph) {
  const canvas = $(".q-graph__canvas", section);
  const status = $(".q-graph__status", section);
  const buttons = $$("[data-action]", section);
  const fail = (message) => {
    canvas.dataset.state = "error";
    status.textContent = message;
    for (const button of buttons) button.disabled = true;
  };
  canvas.dataset.state = "loading";
  try {
    const [source, tables, files] = await Promise.all([fetchText(graph.path), fetchAll(graph.tables), fetchAll(graph.files)]);
    const frame = await mountGraph(canvas, {
      title: graph.title,
      source,
      tables,
      files,
      theme: currentTheme(),
      onRendered() {
        canvas.dataset.state = "ready";
        status.textContent = "";
        for (const button of buttons) button.disabled = false;
      },
      onError: fail,
    });
    themeListeners.push(frame.setTheme);
    const [reset, png] = buttons;
    reset.addEventListener("click", frame.reset);
    png.addEventListener("click", async () => {
      png.disabled = true;
      status.textContent = "";
      const theme = { ...currentTheme(), fontDisplay: getComputedStyle(root).getPropertyValue("--q-font-display").trim() };
      try {
        download(await composePng(await frame.exportPng(), { title: graph.title, doi: config.doi, theme }), `${config.slug}-${graph.id}.png`);
      } catch (error) {
        console.error(error);
        status.textContent = `The PNG could not be made: ${error.message}`;
      } finally {
        png.disabled = canvas.dataset.state !== "ready";
      }
    });
  } catch (error) {
    console.error(error);
    fail(`This graph could not be loaded: ${error.message}`);
  }
}

{
  // Each graph carries its own copy of the libraries, so start one only as it comes near the screen.
  const byId = new Map(config.graphs.map((graph) => [graph.id, graph]));
  const near = new IntersectionObserver((entries) => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting) continue;
      near.unobserve(target);
      startGraph(target, byId.get(target.dataset.graph));
    }
  }, { rootMargin: "800px 0px" });
  for (const section of $$(".q-graph")) near.observe(section);
}

route({ focus: false });
