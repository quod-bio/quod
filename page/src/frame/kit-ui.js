// `kit.ui`: the shared graph controls (spec/SPEC.md section 4.3). Styles are in frame.css and follow the
// theme through the --qk-* properties the runtime sets. Every control is marked data-export-ignore, so it
// never reaches the PNG, and no setter calls onChange.

let serial = 0;
const nextId = (name) => `qk-${name}-${(serial += 1)}`;

function el(tag, className, attrs = {}, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const [name, value] of Object.entries(attrs)) {
    if (value !== null && value !== undefined) node.setAttribute(name, value);
  }
  if (text !== null && text !== undefined) node.textContent = text;
  return node;
}

const control = (tag, className, attrs = {}) => el(tag, className, { "data-export-ignore": "", ...attrs });

function chevron() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  for (const [k, v] of [["width", 16], ["height", 16], ["viewBox", "0 0 24 24"], ["aria-hidden", "true"], ["class", "qk-chevron"]]) svg.setAttribute(k, v);
  for (const [k, v] of [["d", "m6 9 6 6 6-6"], ["fill", "none"], ["stroke", "currentColor"], ["stroke-width", 1.75], ["stroke-linecap", "round"], ["stroke-linejoin", "round"]]) path.setAttribute(k, v);
  svg.append(path);
  return svg;
}

/** Fix `menu` beside `anchor`, inside the iframe viewport: below if it fits, else on the roomier side. */
function placeMenu(menu, anchor) {
  const gap = 6;
  const edge = 4;
  Object.assign(menu.style, { left: "0px", top: "0px", maxHeight: "", minWidth: `${anchor.offsetWidth}px`, maxWidth: `${innerWidth - 2 * edge}px` });
  const at = anchor.getBoundingClientRect();
  const wanted = Math.min(menu.offsetHeight, 340);
  const below = innerHeight - at.bottom - gap - edge;
  const above = at.top - gap - edge;
  const up = wanted > below && above > below;
  const height = Math.max(0, Math.min(wanted, up ? above : below));
  menu.style.maxHeight = `${height}px`;
  const left = Math.max(edge, Math.min(at.left, innerWidth - menu.offsetWidth - edge));
  const top = up ? at.top - gap - height : at.bottom + gap;
  // A transformed ancestor moves the origin of position: fixed; subtract where 0,0 landed.
  const origin = menu.getBoundingClientRect();
  menu.style.left = `${left - origin.left}px`;
  menu.style.top = `${top - origin.top}px`;
}

/** Shared by select and search: one highlighted option, announced through aria-activedescendant. */
function highlight(items, index, owner) {
  items.forEach((item, i) => item.classList.toggle("qk-on", i === index));
  const active = items[index];
  if (!active) { owner.removeAttribute("aria-activedescendant"); return; }
  owner.setAttribute("aria-activedescendant", active.id);
  // One block slides between the rows. It is put straight under the first.
  const list = active.parentElement;
  list.style.setProperty("--y", `${active.offsetTop}px`);
  list.style.setProperty("--h", `${active.offsetHeight}px`);
  active.scrollIntoView({ block: "nearest" });
}

function controlBar(root, { hint = "", compact = root.clientWidth < 640 } = {}) {
  const bar = control("div", compact ? "qk-bar qk-compact" : "qk-bar");
  const controlsEl = el("div", "qk-controls");
  const hintEl = el("div", "qk-hint");
  const setHint = (text) => {
    hintEl.textContent = text ?? "";
    hintEl.hidden = !text;
  };
  setHint(hint);
  bar.append(controlsEl, hintEl);
  root.append(bar);
  return { el: bar, controlsEl, setHint };
}

function segmented(parent, { label, options, value, onChange }) {
  const group = control("div", "qk-seg", { role: "radiogroup", "aria-label": label });
  let current = value;
  const buttons = options.map((option, i) => {
    const button = el("button", "qk-seg-btn", { type: "button", role: "radio" }, option.label);
    button.addEventListener("click", () => pick(i));
    group.append(button);
    return button;
  });
  // One lime block slides to the chosen option.
  const slide = () => {
    const button = buttons.find((one) => one.getAttribute("aria-checked") === "true");
    group.style.setProperty("--x", `${button?.offsetLeft ?? 0}px`);
    group.style.setProperty("--w", `${button?.offsetWidth ?? 0}px`);
  };
  new ResizeObserver(slide).observe(group);
  const sync = () => {
    const at = options.findIndex((option) => option.value === current);
    buttons.forEach((button, i) => {
      button.setAttribute("aria-checked", String(i === at));
      button.tabIndex = i === Math.max(0, at) ? 0 : -1;
    });
    slide();
  };
  const pick = (i) => {
    if (options[i].value === current) return;
    current = options[i].value;
    sync();
    onChange?.(current);
  };
  group.addEventListener("keydown", (event) => {
    const at = buttons.indexOf(event.target);
    const step = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (at < 0 || step === undefined) return;
    event.preventDefault();
    const next = (step + buttons.length) % buttons.length;
    buttons[next].focus();
    pick(next);
  });
  sync();
  parent.append(group);
  return { el: group, setValue(v) { current = v; sync(); } };
}

/** `marker` is a CSS colour (drawn as a small square) or a DOM node (cloned). */
function markerNode(marker) {
  if (marker === null || marker === undefined) return [];
  const slot = el("span", "qk-marker", { "aria-hidden": "true" });
  if (marker instanceof Node) slot.append(marker.cloneNode(true));
  else slot.style.background = String(marker);
  return [slot];
}

function select(parent, { label, options, value, onChange }) {
  const box = control("div", "qk-select");
  const listId = nextId("list");
  const labelId = nextId("label");
  const valueId = nextId("value");
  const trigger = el("button", "qk-select-btn", {
    type: "button", "aria-haspopup": "listbox", "aria-expanded": "false", "aria-controls": listId,
    "aria-labelledby": label ? `${labelId} ${valueId}` : valueId,
  });
  const valueEl = el("span", "qk-value", { id: valueId });
  if (label) trigger.append(el("span", "qk-label", { id: labelId }, label));
  trigger.append(valueEl, chevron());
  const list = el("ul", "qk-list", { id: listId, role: "listbox", tabindex: "-1", "aria-label": label });
  list.hidden = true;
  const items = options.map((option, i) => {
    const item = el("li", "qk-opt", { id: nextId("opt"), role: "option" });
    item.append(...markerNode(option.marker), option.label);
    item.addEventListener("pointermove", () => { if (cursor !== i) move(i); });
    item.addEventListener("click", () => choose(i));
    list.append(item);
    return item;
  });
  let current = value;
  let cursor = -1;
  let typed = "";
  let typedAt = 0;

  const selected = () => options.findIndex((option) => option.value === current);
  const sync = () => {
    const at = selected();
    valueEl.replaceChildren(...(options[at] ? [...markerNode(options[at].marker), options[at].label] : []));
    items.forEach((item, i) => item.setAttribute("aria-selected", String(i === at)));
  };
  const move = (i) => {
    cursor = Math.max(0, Math.min(items.length - 1, i));
    highlight(items, cursor, list);
  };
  const close = (refocus) => {
    if (list.hidden) return;
    list.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    if (refocus) trigger.focus();
  };
  const open = () => {
    if (!items.length) return;
    list.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    placeMenu(list, trigger);
    list.focus({ preventScroll: true });
    move(Math.max(0, selected()));
  };
  const choose = (i) => {
    close(true);
    if (!options[i] || options[i].value === current) return;
    current = options[i].value;
    sync();
    onChange?.(current);
  };
  const typeahead = (key) => {
    typed = performance.now() - typedAt > 600 ? key : typed + key;
    typedAt = performance.now();
    const match = options.findIndex((option) => option.label.toLowerCase().startsWith(typed.toLowerCase()));
    if (match >= 0) move(match);
  };

  trigger.addEventListener("click", () => (list.hidden ? open() : close(true)));
  trigger.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    open();
  });
  list.addEventListener("keydown", (event) => {
    const step = { ArrowDown: cursor + 1, ArrowUp: cursor - 1, Home: 0, End: items.length - 1 }[event.key];
    if (step !== undefined) move(step);
    else if (event.key === "Enter" || event.key === " ") choose(cursor);
    else if (event.key === "Escape") close(true);
    else if (event.key === "Tab") { close(true); return; } // focus moves on from the trigger
    else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) typeahead(event.key);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  const outside = (event) => { if (!box.contains(event.target)) close(false); };
  const leave = () => close(false); // a click on the page around the iframe
  document.addEventListener("pointerdown", outside, true);
  addEventListener("blur", leave);

  sync();
  box.append(trigger, list);
  parent.append(box);
  return {
    el: box,
    setValue(v) { current = v; sync(); },
    destroy() {
      document.removeEventListener("pointerdown", outside, true);
      removeEventListener("blur", leave);
      box.remove();
    },
  };
}

function toggle(parent, { label, checked = false, onChange }) {
  const button = control("button", "qk-toggle", { type: "button", role: "switch" });
  button.append(el("span", "qk-switch", { "aria-hidden": "true" }), el("span", "", {}, label));
  let on = Boolean(checked);
  const sync = () => button.setAttribute("aria-checked", String(on));
  button.addEventListener("click", () => {
    on = !on;
    sync();
    onChange?.(on);
  });
  sync();
  parent.append(button);
  return { el: button, setChecked(b) { on = Boolean(b); sync(); } };
}

const MAX_MATCHES = 50;

function search(parent, { placeholder = "Search", options, minChars = 3, onSelect }) {
  const box = control("div", "qk-search");
  const listId = nextId("list");
  const input = el("input", "qk-input", {
    type: "text", role: "combobox", placeholder, "aria-label": placeholder, "aria-autocomplete": "list",
    "aria-expanded": "false", "aria-controls": listId, autocomplete: "off", autocapitalize: "off", spellcheck: "false", enterkeyhint: "search",
  });
  const list = el("ul", "qk-list", { id: listId, role: "listbox", "aria-label": placeholder });
  list.hidden = true;
  let items = [];
  let matches = [];
  let cursor = -1;

  const close = () => {
    list.hidden = true;
    cursor = -1;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  };
  const choose = (i) => {
    const option = matches[i];
    if (!option) return;
    input.value = option.label;
    close();
    onSelect?.(option.value);
  };
  const update = () => {
    const query = input.value.trim().toLowerCase();
    if (query.length < minChars) { close(); return; }
    const starts = [];
    const contains = [];
    for (const option of options) {
      const at = option.label.toLowerCase().indexOf(query);
      if (at === 0) starts.push(option);
      else if (at > 0) contains.push(option);
    }
    const found = [...starts, ...contains];
    matches = found.slice(0, MAX_MATCHES);
    items = matches.map((option, i) => {
      const item = el("li", "qk-opt", { id: nextId("opt"), role: "option", "aria-selected": "false" }, option.label);
      item.addEventListener("pointermove", () => { if (cursor !== i) { cursor = i; highlight(items, i, input); } });
      item.addEventListener("click", () => choose(i));
      return item;
    });
    const more = found.length - matches.length;
    const note = found.length === 0 ? "No match" : more > 0 ? `${more.toLocaleString("en-US")} more; keep typing` : null;
    list.replaceChildren(...items, ...(note ? [el("li", "qk-note", { role: "presentation" }, note)] : []));
    list.hidden = false;
    list.scrollTop = 0;
    input.setAttribute("aria-expanded", "true");
    placeMenu(list, input);
    cursor = items.length ? 0 : -1;
    highlight(items, cursor, input);
  };

  input.addEventListener("input", update);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !list.hidden) close();
    else if (event.key === "Enter") choose(cursor);
    else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && list.hidden) update();
    else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && items.length) {
      cursor = (cursor + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      highlight(items, cursor, input);
    } else return;
    event.preventDefault();
  });
  list.addEventListener("mousedown", (event) => event.preventDefault()); // keep focus in the field
  input.addEventListener("blur", close);
  box.append(input, list);
  parent.append(box);
  return { el: box, clear() { input.value = ""; close(); } };
}

export const ui = Object.freeze({ controlBar, segmented, select, toggle, search });
