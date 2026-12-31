// The browser half of the page. index.html already holds all the content (page/src/render.ts); this adds
// gliding to links, the theme, contents tree, copy buttons, assistant links and the graphs. The page is one
// document that scrolls: nothing here hides a part of it, so it can be searched and printed whole.
import { CHAT_LINKS, PAGE_URL } from "../prompt.ts";
import { loadingDots, stoppedDots } from "./dots.js";
import { composePng } from "./export-image.js";
import { glide, glideTime, stopGlide } from "./glide.js";
import { mountGraph } from "./graph-frame.js";
import { boxScrollbars, pageScrollbar } from "./scrollbar.js";
import { startTooltips } from "./tooltip.js";

const root = document.documentElement;
const config = JSON.parse(document.getElementById("quod-config").textContent);
const $ = (selector, scope = document) => scope.querySelector(selector);
const $$ = (selector, scope = document) => [...scope.querySelectorAll(selector)];

// The summary for readers without JavaScript; this page says the same itself.
$("#quod-static")?.remove();
/** The first heading of the page: the title, or that of Data where the author puts it first. */
const pageHeading = $("main h1, main h2");

// ---------- Theme ----------

const themeListeners = [];

/**
 * `theme` as graphs receive it (SPEC 4.2), read from the page's own CSS so there is one palette. A figure may be
 * in the other mode than its page.
 */
function currentTheme(element = root) {
  const css = getComputedStyle(element);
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
    mode: element.dataset.theme ?? root.dataset.theme,
    tokens,
    // The series colours of the design system, in its order: lime, pink, teal, lilac.
    categorical: [tokens.accent, tokens.accent2, tokens.accent3, tokens.cobalt],
  };
}

function setTheme(mode) {
  if (root.dataset.theme === mode) return;
  root.dataset.theme = mode;
  for (const listener of themeListeners) listener();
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

// ---------- Links: every #id on the page is a place to scroll to ----------

/** Other names for the parts of the page, in links from elsewhere. */
const PLACES = {
  publication: "preprint", paper: "preprint", manuscript: "preprint",
  figures: "visualise", tables: "data-tables", files: "data-files", citation: "data-citation", ai: "data-ai",
};

/** The element a hash names: by its id, or as `#tables`, `#fig-<graph>` or `#view=data`. */
function placeOf(hash) {
  let name;
  try { name = decodeURIComponent(hash.slice(1)).replace(/^view=/, ""); } catch { return null; } // malformed
  const id = Object.hasOwn(PLACES, name) ? PLACES[name] : name;
  return document.getElementById(id) ?? document.getElementById(id.replace(/^fig-/, "g-"))
    ?? (id === "visualise" ? $(".q-graph") : null); // Data has no Figures part: the first one above it
}

/** Whether `hash`, which led to `target`, is its id and not another name for it. */
const namesItself = (target, hash) => decodeURIComponent(hash) === `#${target.id}`;

/** Where the page stands with `target` just below its sticky bars. */
function restingPlace(target) {
  const margin = Number.parseFloat(getComputedStyle(root).scrollPaddingTop) + Number.parseFloat(getComputedStyle(target).scrollMarginTop);
  return Math.round(Math.max(0, Math.min(root.scrollHeight - innerHeight, scrollY + target.getBoundingClientRect().top - margin)));
}

/** Leaves the keyboard at `target`, or at the heading of a part. It need not be a control. */
function focusOn(target) {
  const place = (target.matches(".q-frame, .q-vis") && $("h1, h2, h3", target)) || target;
  if (!place.matches("a, button, input, [tabindex]")) place.tabIndex = -1;
  place.focus({ preventScroll: true });
}

/** Opens whatever hides `target`, and says whether anything did. */
function reveal(target) {
  const outer = target.closest("details:not([open])");
  outer?.setAttribute("open", "");
  // A table listed as a row opens to show what the link named.
  target.querySelector(":scope > details.q-row__main")?.setAttribute("open", "");
  return Boolean(outer);
}

/** Called with the target and the time as the page leaves for it, then with null as it stops. */
const glideListeners = [];

/** The contents mark what a link named, if the page is there: Back returns to where the reader was instead. */
function arrived(target) {
  if (Math.abs(restingPlace(target) - scrollY) > 8) return;
  for (const listener of glideListeners) { listener(target, 0); listener(null); }
}

/** The address as the page is opened: `#…`, or `?view=…`. The reader may have scrolled before the fonts came. */
function openAddress() {
  const target = placeOf(location.hash || `#${new URLSearchParams(location.search).get("view") ?? ""}`);
  if (!target) return;
  reveal(target);
  startAt(target);
  // A reload, or Back from another site, returns to where the reader was.
  if (["reload", "back_forward"].includes(performance.getEntriesByType("navigation")[0]?.type)) return;
  target.scrollIntoView();
  arrived(target);
  let still = true;
  const moved = () => { still = false; };
  for (const type of ["wheel", "touchstart", "keydown", "pointerdown", "popstate", "hashchange"]) addEventListener(type, moved, { once: true, passive: true });
  document.fonts.ready.then(() => {
    if (!still) return;
    target.scrollIntoView();
    arrived(target);
  });
}

// The browser goes to an id by itself, and on Back to where the reader was. It cannot find another name, or what is folded.
addEventListener("hashchange", () => {
  const target = placeOf(location.hash);
  if (!target) return;
  startAt(target);
  if (reveal(target) || !namesItself(target, location.hash)) target.scrollIntoView();
  arrived(target);
});
addEventListener("popstate", stopGlide);

// A link to somewhere on the page glides there, and leaves the keyboard at what it named.
document.addEventListener("click", (event) => {
  const link = event.target.closest?.('a[href^="#"]');
  if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const top = link.classList.contains("q-toc__top");
  const target = top ? pageHeading : placeOf(link.hash);
  if (!target) return;
  event.preventDefault();
  if (!top) {
    reveal(target);
    startAt(target);
    const hash = namesItself(target, link.hash) ? link.hash : `#${target.id}`;
    if (location.hash !== hash) history.pushState(null, "", hash);
  }
  const goal = top ? 0 : restingPlace(target);
  const ms = glideTime(Math.abs(goal - scrollY));
  for (const listener of glideListeners) listener(top ? null : target, ms);
  glide(() => scrollY, (y) => scrollTo(0, y), goal, ms, () => {
    focusOn(target);
    for (const listener of glideListeners) listener(null);
  });
});

// ---------- Contents tree ----------

{
  const toc = $(".q-toc");
  const toggle = $(".q-toc__toggle");
  const title = $("#paper-title");
  const frames = $$(".q-frame");
  const targetOf = (link) => (link.getAttribute("href").startsWith("#") ? placeOf(link.hash) : null);
  // The paper's sections are followed in the paper, and what Data lists in Data: a figure in the text is listed there
  // too, but reading the paper stays in Publication. A key figure under the title of a dataset is outside both.
  const items = $$(".q-toc__link, .q-toc__item").map((link) => ({ link, target: targetOf(link) })).filter(({ target }) => target)
    .map((item) => ({ ...item, view: item.target.closest(".q-frame")?.id ?? "data" }))
    .filter(({ link, view: at }) => link.matches(".q-toc__link") === (at === "preprint"));
  const order = [...items].sort((a, b) => (a.target.compareDocumentPosition(b.target) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  const setOpen = (open) => {
    toc.toggleAttribute("data-open", open);
    toggle.setAttribute("aria-expanded", String(open));
  };
  const list = $(".q-toc__body");
  const line = $(".q-toc__line");
  const folds = $$(".q-toc__fold");
  // A long paper, and a list that starts folded, open only at what is being read, and where the reader opens them.
  const long = items.filter(({ view: at }) => at === "preprint").length > 15;
  const folded = new Set(folds.filter((fold) => fold.getAttribute("aria-expanded") === "false" || (long && $(":scope > .q-toc__link", fold.parentElement))));
  let current = null;
  let gliding = false;
  let aimed = null;
  let placed = -1;

  /** The dark line beside the current section, or beside what is folded over it. */
  const drawLine = () => {
    let mark = current?.link;
    while (mark && !mark.offsetHeight) mark = mark.closest("ul")?.closest("li")?.querySelector(":scope > .q-toc__row > a");
    line.style.setProperty("--s", mark ? mark.offsetHeight / 100 : 0);
    if (mark) line.style.setProperty("--y", `${mark.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientTop + list.scrollTop}px`);
  };
  const setCurrent = (next, ms) => {
    if (next === current) return;
    current?.link.removeAttribute("aria-current");
    for (const parent of $$("[data-parent]", toc)) parent.removeAttribute("data-parent");
    current = next;
    const names = [];
    if (current) {
      current.link.setAttribute("aria-current", "true");
      names.push(current.link.textContent);
      for (let item = current.link.closest("ul").closest("li"); item; item = item.parentElement.closest("li")) {
        const link = $(":scope > .q-toc__row > a", item);
        link?.setAttribute("data-parent", "");
        if (link) names.unshift(link.textContent);
      }
    }
    for (const group of $$("details", toc)) group.toggleAttribute("data-current", Boolean(current && group.contains(current.link)));
    for (const fold of folded) fold.setAttribute("aria-expanded", String(Boolean(current && fold.closest("li").contains(current.link))));
    $(".q-toc__now").textContent = names.length > 1 ? `${names[0]} / ${names.at(-1)}` : names[0] ?? "";
    line.style.setProperty("--ms", ms ? `${ms}ms` : "");
    drawLine();
    if (!current) return;
    const box = list.getBoundingClientRect();
    const at = current.link.getBoundingClientRect();
    // The group headings stay at the edges of the list.
    const edge = $(".q-toc__group", list).offsetHeight;
    if (at.height && (at.top < box.top + edge || at.bottom > box.bottom - edge)) list.scrollTop += at.top - box.top - box.height / 2;
  };
  /** The group being read, Publication or Data, also as `data-view` on <html>. */
  const setView = (id) => {
    if (root.dataset.view === id) return;
    root.dataset.view = id;
    for (const link of $$(".q-toc__group a", toc)) {
      const on = link.hash === `#${id}`;
      link.toggleAttribute("data-current", on);
      if (on) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    }
  };
  const spy = () => {
    root.toggleAttribute("data-deep", scrollY > 0 && pageHeading.getBoundingClientRect().bottom < 0);
    // The top bar names the paper while its title is off the screen.
    const { top, bottom } = title.getBoundingClientRect();
    root.toggleAttribute("data-heading", bottom > $(".q-nav").offsetHeight && top < innerHeight);
    if (gliding || (placed >= 0 && Math.abs(scrollY - placed) < 8)) return;
    placed = -1;
    // What is being read starts above a line at 30% of the screen. Over the last stretch of the page, where the
    // sections left cannot rise to it, the line moves down to meet them.
    const max = root.scrollHeight - innerHeight;
    const stretch = Math.min(max, innerHeight * 0.7);
    const limit = innerHeight * (0.3 + 0.7 * (stretch > 0 ? Math.max(0, 1 - (max - scrollY) / stretch) : 0));
    const passed = (target) => target.getBoundingClientRect().top <= limit;
    const frame = frames.findLast(passed) ?? frames[0];
    setView(frame.id);
    // The rows of a list of tables are too short to follow: one is marked only when it is chosen.
    const here = order.filter((item) => item.view === frame.id && !item.target.matches(".q-row"));
    setCurrent(here.findLast(({ target }) => passed(target)) ?? here[0] ?? null);
  };
  // On a click the line goes straight to its target in the time the page takes, past the sections between.
  glideListeners.push((target, ms) => {
    gliding = ms !== undefined;
    if (gliding) {
      aimed = items.find((one) => one.target === target) ?? null;
      if (aimed) {
        setView(aimed.view);
        setCurrent(aimed, ms);
      }
      return;
    }
    // A short last section cannot reach the top, so what was chosen stays marked until the reader scrolls.
    placed = aimed ? scrollY : -1;
    spy();
  });
  const resized = new ResizeObserver(drawLine);
  for (const part of $$(".q-toc__part", list)) resized.observe(part);
  toggle.addEventListener("click", () => setOpen(!toc.hasAttribute("data-open")));
  toc.addEventListener("click", (event) => {
    const fold = event.target.closest(".q-toc__fold");
    if (fold) {
      folded.delete(fold);
      fold.setAttribute("aria-expanded", String(fold.getAttribute("aria-expanded") !== "true"));
      drawLine();
    } else if (event.target.closest("a")) setOpen(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && toc.hasAttribute("data-open")) {
      setOpen(false);
      toggle.focus();
    }
  });
  for (const group of $$("details", toc)) group.addEventListener("toggle", drawLine);
  for (const type of ["scroll", "resize"]) addEventListener(type, () => requestAnimationFrame(spy), { passive: true });
  spy();

  // The same sections, figures and tables are the marks of the page's scrollbar.
  const linked = [...new Map($$(".q-toc__group a, .q-toc__row > a", list).map((link) => [targetOf(link), link.textContent]))]
    .map(([target, name]) => ({ name, target })).filter(({ target }) => target);
  pageScrollbar(() => {
    const above = Number.parseFloat(getComputedStyle(root).scrollPaddingTop);
    return linked.filter(({ target }) => target.checkVisibility()).map(({ name, target }) => ({ name, top: scrollY + target.getBoundingClientRect().top - above })).sort((a, b) => a.top - b.top);
  });
}
for (const box of $$(".q-scroll, .q-preview__scroll")) boxScrollbars(box);

// ---------- Versions, where a host describes them ----------

// A host such as quod.bio sets window.__QUOD_HOST_META__, or adds
// <script type="application/json" data-quod-versions>, with
// { author: { handle, url }, versions: [{ label, url, current }] }. A self-hosted copy has neither.
{
  let meta = window.__QUOD_HOST_META__;
  const block = $('script[type="application/json"][data-quod-versions]');
  if (!meta && block) {
    try { meta = JSON.parse(block.textContent); } catch (error) { console.warn("data-quod-versions is not JSON", error); }
  }
  /** Web addresses only, so host data can never make a javascript: link. */
  const anchor = (text, url) => {
    const node = document.createElement("a");
    node.textContent = String(text);
    try {
      const target = new URL(String(url), location.href);
      if (["http:", "https:"].includes(target.protocol)) node.href = target.href;
    } catch { /* no link */ }
    return node;
  };
  const versions = Array.isArray(meta?.versions) ? meta.versions.filter((version) => version?.label) : [];
  const handle = meta?.author?.handle;
  for (const slot of meta && (versions.length || handle) ? $$("[data-quod-host]") : []) {
    if (versions.length) {
      const current = versions.find((version) => version.current) ?? versions.at(-1);
      const menu = document.createElement("details");
      menu.className = "q-menu q-versions";
      const summary = document.createElement("summary");
      summary.className = "q-plate";
      const arrow = $(".q-icon--expand").cloneNode(true);
      for (const side of ["width", "height"]) arrow.setAttribute(side, 16);
      summary.append(String(current.label), arrow);
      summary.setAttribute("aria-label", `Version ${current.label}. Show all versions`);
      const list = document.createElement("div");
      list.className = "q-menu__list";
      list.append(...versions.map((version) => {
        const link = anchor(version.label, version.url);
        if (version === current) link.setAttribute("aria-current", "true");
        return link;
      }));
      menu.append(summary, list);
      slot.append(menu);
    }
    if (handle) slot.append(Object.assign(anchor(`@${String(handle).replace(/^@/, "")}`, meta.author.url), { className: "q-host__handle q-mono" }));
    slot.hidden = false;
  }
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

// Python snippets open this page by its address, which only the browser knows.
if (/^https?:$/.test(location.protocol)) {
  for (const slot of $$("[data-page-url]")) slot.textContent = new URL(".", location.href).href;
}

const say = startTooltips();
const COPIED_MS = 1600;
const spoken = Object.assign(document.createElement("p"), { className: "q-sr" });
spoken.setAttribute("role", "status");
document.body.append(spoken);

for (const button of $$("[data-copy]")) {
  let timer = 0;
  button.addEventListener("click", async () => {
    const source = $(button.dataset.copy);
    if (await copyText(source.textContent)) {
      button.dataset.copied = "";
      clearTimeout(timer);
      timer = setTimeout(() => {
        delete button.dataset.copied;
        spoken.textContent = "";
      }, COPIED_MS);
      spoken.textContent = "Copied";
      if (button.matches(".q-tool")) say(button, "Copied", COPIED_MS);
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

for (const menu of $$(".q-menu")) {
  menu.addEventListener("keydown", (event) => {
    const links = $$(".q-menu__list a", menu);
    const at = links.indexOf(document.activeElement);
    const next = { ArrowDown: at + 1, ArrowUp: at < 0 ? links.length - 1 : at - 1, Home: 0, End: links.length - 1 }[event.key];
    if (next === undefined || !links.length) return;
    event.preventDefault();
    menu.open = true;
    links[(next + links.length) % links.length].focus();
  });
  menu.addEventListener("focusout", ({ relatedTarget }) => { if (relatedTarget && !menu.contains(relatedTarget)) menu.open = false; });
}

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
    const button = Object.assign(document.createElement("button"), { type: "button" });
    button.append(...head.childNodes);
    head.append(button);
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
/**
 * A table as the JSON text of its rows. A Parquet table is decoded here, on the page, by a chunk that
 * only then loads. `columns` limits the rows to the columns the graph declares.
 */
const tableTexts = new Map();
function fetchTable(table) {
  const key = JSON.stringify(table);
  if (!tableTexts.has(key)) {
    const { path, format, columns } = table;
    tableTexts.set(key, format === "parquet"
      ? import(new URL("quod-parquet.js", import.meta.url).href).then(({ readTableJson }) => readTableJson(table))
      : columns
        ? fetchText(path).then((text) => JSON.stringify(JSON.parse(text).map((row) => Object.fromEntries(columns.map((name) => [name, row[name]])))))
        : fetchText(path));
  }
  return tableTexts.get(key);
}
const fetchAll = async (entries, read) => Object.fromEntries(await Promise.all(Object.entries(entries).map(async ([key, entry]) => [key, await read(entry)])));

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
  const wait = $(".q-graph__wait", section);
  const fail = (message) => {
    canvas.dataset.state = "error";
    wait.replaceChildren(stoppedDots(), $(".q-graph__data", section) ? "This figure stopped. Its data is still here, below." : "This figure stopped.");
    status.textContent = message;
    for (const button of buttons) button.disabled = true;
  };
  wait.prepend(loadingDots());
  canvas.dataset.state = "loading";
  try {
    const [source, tables, files] = await Promise.all([fetchText(graph.path), fetchAll(graph.tables, fetchTable), fetchAll(graph.files, fetchText)]);
    const frame = await mountGraph(canvas, {
      title: graph.title,
      source,
      tables,
      files,
      theme: currentTheme(section),
      onRendered() {
        canvas.dataset.state = "ready";
        $(".q-graph__dots", wait)?.remove();
        status.textContent = "";
        for (const button of buttons) button.disabled = false;
      },
      onError: fail,
    });
    // The page's switch sets every figure; a figure's own button sets that figure until then.
    themeListeners.push(() => {
      delete section.dataset.theme;
      frame.setTheme(currentTheme(section));
    });
    const action = (name) => $(`[data-action="${name}"]`, section);
    action("theme").addEventListener("click", () => {
      const mode = (section.dataset.theme ?? root.dataset.theme) === "dark" ? "light" : "dark";
      if (mode === root.dataset.theme) delete section.dataset.theme;
      else section.dataset.theme = mode;
      frame.setTheme(currentTheme(section));
    });
    action("reset").addEventListener("click", frame.reset);
    const saves = (kind, make) => action(kind === "png" ? "export" : "svg")?.addEventListener("click", async ({ currentTarget: button }) => {
      button.disabled = true;
      status.textContent = "";
      try {
        download(await make(), `${config.slug}-${graph.id}.${kind}`);
      } catch (error) {
        console.error(error);
        status.textContent = `The ${kind.toUpperCase()} could not be made: ${error.message}`;
      } finally {
        button.disabled = canvas.dataset.state !== "ready";
      }
    });
    saves("png", async () => {
      const theme = { ...currentTheme(section), fontDisplay: getComputedStyle(root).getPropertyValue("--q-font-display").trim() };
      return composePng(await frame.exportPng(), { title: graph.title, doi: config.doi, theme });
    });
    saves("svg", () => frame.exportSvg());
    const full = action("fullscreen");
    if (!section.requestFullscreen) full.hidden = true;
    full.addEventListener("click", () => {
      if (document.fullscreenElement === section) document.exitFullscreen();
      else section.requestFullscreen().catch((error) => { status.textContent = `Full screen is not available: ${error.message}`; });
    });
  } catch (error) {
    console.error(error);
    fail(`This graph could not be loaded: ${error.message}`);
  }
}

// Each graph carries its own copy of the libraries, so one starts only as it comes near the screen, or as a link leads
// to it. Those that a glide passes on its way elsewhere are looked at again where it stops.
const graphs = new Map(config.graphs.map((graph) => [graph.id, graph]));
const idle = new Set($$(".q-graph"));
let near = null;

function start(section) {
  if (!idle.delete(section)) return;
  near?.unobserve(section);
  startGraph(section, graphs.get(section.dataset.graph));
}

/** Starts the figure that `target` is, or that heads it. */
function startAt(target) {
  const figure = target.matches(".q-graph") ? target : target.matches(".q-vis, .q-hero") ? $(".q-graph", target) : null;
  if (figure) start(figure);
}

if ("IntersectionObserver" in window) {
  let gliding = false;
  near = new IntersectionObserver((entries) => {
    if (!gliding) for (const { isIntersecting, target } of entries) if (isIntersecting) start(target);
  }, { rootMargin: "800px 0px" });
  glideListeners.push((_, ms) => {
    gliding = Boolean(ms);
    if (!gliding) for (const section of idle) { near.unobserve(section); near.observe(section); }
  });
  for (const section of idle) near.observe(section);
} else for (const section of [...idle]) start(section);
addEventListener("beforeprint", () => { for (const section of [...idle]) start(section); });

openAddress();
