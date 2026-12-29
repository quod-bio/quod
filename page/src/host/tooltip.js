// The page's own tooltips, in place of the browser's. A control says what it is in `title`, as before; the
// title is lifted off while its tooltip shows, so that the two never appear together.
const WAIT_MS = 400;
const GAP = 9;
const EDGE = 4;

/** A `title` that repeats text already on the page only shows where that text is cut off. */
const wanted = (node) => {
  const cut = node.querySelector(":scope > .q-nav__title");
  return !cut || cut.scrollWidth > cut.clientWidth + 1;
};

export function startTooltips() {
  const tip = document.createElement("div");
  tip.className = "q-tip";
  tip.setAttribute("aria-hidden", "true"); // the control's own label says the same
  let shown = null;
  let pending = null;
  let timer = 0;
  let left = 0;

  const restore = () => {
    if (shown && !shown.node.title) shown.node.title = shown.text;
    shown = null;
  };
  const hide = () => {
    clearTimeout(timer);
    pending = null;
    if (!shown) return;
    restore();
    left = performance.now();
    delete tip.dataset.on;
  };
  const show = (node, text = node.title) => {
    clearTimeout(timer);
    pending = null;
    if (!text || !node.isConnected || !wanted(node)) { hide(); return; }
    restore();
    shown = { node, text };
    node.title = "";
    tip.textContent = text;
    // A figure may be in the other mode than the page, and its tooltip is the reverse of the figure.
    const scope = node.closest("[data-theme]");
    if (scope && scope !== document.documentElement) tip.dataset.theme = scope.dataset.theme;
    else delete tip.dataset.theme;
    // Only what is inside a full-screen figure is drawn over it.
    (document.fullscreenElement ?? document.body).append(tip);
    const at = node.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = tip;
    const up = at.bottom + GAP + height > innerHeight - EDGE;
    const middle = at.left + at.width / 2;
    const x = Math.max(EDGE, Math.min(document.documentElement.clientWidth - width - EDGE, middle - width / 2));
    tip.toggleAttribute("data-up", up);
    tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(up ? at.top - GAP - height : at.bottom + GAP)}px)`;
    tip.style.setProperty("--stem", `${Math.round(middle - x)}px`);
    tip.dataset.on = "";
  };
  const find = (target) => {
    const node = target instanceof Element ? target.closest("[title]") : null;
    return node && (node.title || node === shown?.node) && !node.closest("iframe") ? node : null;
  };

  document.addEventListener("pointerover", ({ target, pointerType }) => {
    if (pointerType === "touch") return;
    const node = find(target);
    if (!node) { hide(); return; }
    if (node === shown?.node || node === pending) return;
    clearTimeout(timer);
    pending = node;
    // While one is open, or has just closed, its neighbours open at once.
    if (shown || performance.now() - left < 300) show(node);
    else timer = setTimeout(() => show(node), WAIT_MS);
  });
  document.documentElement.addEventListener("pointerleave", hide);
  document.addEventListener("focusin", ({ target }) => {
    const node = find(target);
    if (node && node === target && node.matches(":focus-visible")) show(node);
  });
  document.addEventListener("focusout", hide);
  document.addEventListener("pointerdown", hide, true);
  document.addEventListener("keydown", ({ key }) => { if (key === "Escape") hide(); }, true);
  addEventListener("scroll", hide, { capture: true, passive: true });

  /** Says `text` at a control that has just been pressed, and then its name again. */
  return (node, text, ms) => {
    show(node, text);
    if (!shown) return;
    shown.text = node.getAttribute("aria-label") ?? "";
    const current = shown;
    setTimeout(() => { if (shown === current) hide(); }, ms);
  };
}
