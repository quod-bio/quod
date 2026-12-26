export const meta = {
  id: 'shared-alleles',
  title: 'Which forms share derived alleles across the two lineages',
  subtitle: 'Left: tree rooted with Cx. perexiguus (topology only). Right: D statistic for four planned tests; a negative value means the first and third form share more. Lines join those pairs.',
  caption: 'On intact loci, molestus shared more derived alleles with quinquefasciatus than pipiens did, and pallens more with both pipiens forms than quinquefasciatus did.',
  source: 'Fig. 2a, 2d',
  kind: 'svg',
  inputs: { tables: ['d_statistics', 'tree_support'], files: ['tree_intact_loci', 'tree_all_loci'] },
};

const TEST_ORDER = ['T1', 'T2', 'T4', 'T3'];
const TEST_HUE = { T1: 0, T2: 1, T4: 2, T3: 3 };
const ALPHA = 0.05;

// Minimal Newick reader: returns nested arrays of leaf names (lengths and supports dropped).
function parseNewick(text) {
  let i = 0;
  const node = () => {
    let out;
    if (text[i] === '(') {
      const kids = [];
      do { i += 1; kids.push(node()); } while (text[i] === ',');
      i += 1;
      out = kids;
    } else {
      const start = i;
      while (i < text.length && !',():;'.includes(text[i])) i += 1;
      out = text.slice(start, i).replace(/^Cx_/, '');
    }
    while (i < text.length && !',();'.includes(text[i])) i += 1;
    return out;
  };
  return node();
}

const leaves = (n) => (Array.isArray(n) ? n.flatMap(leaves) : [n]);

// Order children so pipiens sits top and the outgroup bottom.
const RANK = { pipiens: 0, molestus: 1, quinquefasciatus: 2, pallens: 3, perexiguus: 9 };
const RANK_ALL = { quinquefasciatus: 0, molestus: 1, pipiens: 2, pallens: 3, perexiguus: 9 };
function arrange(n, allLoci) {
  if (!Array.isArray(n)) return n;
  const rank = allLoci ? RANK_ALL : RANK;
  const kids = n.map((k) => arrange(k, allLoci));
  return kids.sort((a, b) => Math.min(...leaves(a).map((l) => rank[l])) - Math.min(...leaves(b).map((l) => rank[l])));
}

const fmtP = (p) => (p >= 0.001 ? p.toFixed(3)
  : p.toExponential(1).replace(/e-(\d+)/, (_, n) => ` × 10⁻${[...n].map((c) => '⁰¹²³⁴⁵⁶⁷⁸⁹'[c]).join('')}`));
const fmtD = (d) => (d < 0 ? '−' : '') + Math.abs(d).toFixed(3);
const fmtN = (n) => n.toLocaleString('en-US');

// Control bar: segmented toggles, a listbox dropdown and a hint. Colours come from theme tokens.
const CONTROL_CSS = `
.q-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:2px 2px 10px}
.q-seg,.q-dd-btn{box-sizing:border-box;height:var(--q-h);border:1px solid var(--q-ruleStrong);border-radius:2px;background:var(--q-surface)}
.q-seg{display:inline-flex;padding:2px;gap:2px}
.q-btn,.q-dd-btn{font-family:inherit;color:var(--q-muted);cursor:pointer;font-weight:500;white-space:nowrap}
.q-btn{border:0;border-radius:1px;background:transparent;padding:0 10px;font-size:var(--q-fs)}
.q-btn:hover{color:var(--q-ink);background:var(--q-subtle)}
.q-btn[aria-pressed="true"]{color:var(--q-ink);background:var(--q-subtle);box-shadow:inset 0 -2px 0 var(--q-accent)}
.q-dd{position:relative;display:inline-block}
.q-dd-btn{display:inline-flex;align-items:center;gap:8px;padding:0 10px;color:var(--q-ink);font-size:var(--q-ddfs)}
.q-dd-btn:hover,.q-dd-btn[aria-expanded="true"]{background:var(--q-subtle)}
.q-dd-label{color:var(--q-muted)}
.q-list{position:absolute;top:calc(100% + 4px);left:0;z-index:5;box-sizing:border-box;min-width:100%;margin:0;padding:3px;list-style:none;overflow:auto;background:var(--q-surface);border:1px solid var(--q-ruleStrong);border-radius:2px;box-shadow:0 4px 10px color-mix(in srgb,var(--q-ink) 14%,transparent)}
.q-list[hidden]{display:none}
.q-opt{display:flex;align-items:center;min-height:var(--q-h);padding:0 12px;white-space:nowrap;cursor:pointer;color:var(--q-muted);font-size:var(--q-ddfs)}
.q-opt[aria-selected="true"]{color:var(--q-ink);font-weight:600;box-shadow:inset 2px 0 0 var(--q-accent)}
.q-opt.q-on{color:var(--q-ink);background:var(--q-subtle)}
.q-btn:focus-visible,.q-dd-btn:focus-visible{outline:2px solid var(--q-accent);outline-offset:1px}
.q-list:focus{outline:none}
.q-list:focus-visible{outline:2px solid var(--q-accent);outline-offset:1px}
.q-hint{margin-left:auto;text-align:right;color:var(--q-muted);font-size:var(--q-fs);line-height:1.35}
.q-compact .q-hint{flex-basis:100%;margin-left:0;text-align:left}
`;

function controlBar(wrap, { theme, compact, width, height, kit, id }) {
  const make = (tag, cls, parent, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    if (parent) parent.appendChild(n);
    return n;
  };
  for (const k of ['ink', 'muted', 'surface', 'subtle', 'ruleStrong', 'accent']) wrap.style.setProperty(`--q-${k}`, theme.tokens[k]);
  wrap.style.setProperty('--q-h', compact ? '36px' : '32px');
  wrap.style.setProperty('--q-fs', compact ? '12px' : '13px');
  wrap.style.setProperty('--q-ddfs', compact ? '16px' : '13px');
  wrap.style.position = 'relative';
  make('style', '', wrap, CONTROL_CSS);
  const bar = make('div', compact ? 'q-bar q-compact' : 'q-bar', wrap);
  bar.setAttribute('data-export-ignore', '');
  const cleanups = [];
  let hintEl = null;
  const before = (node) => bar.insertBefore(node, hintEl);

  function segmented(label, options, onPick) {
    const group = make('div', 'q-seg');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
    group.setAttribute('data-export-ignore', '');
    const buttons = options.map(([value, text]) => {
      const b = make('button', 'q-btn', group, text);
      b.type = 'button';
      b.addEventListener('click', () => onPick(value));
      return [value, b];
    });
    before(group);
    return { element: group, sync(current) { for (const [value, b] of buttons) b.setAttribute('aria-pressed', String(value === current)); } };
  }

  function dropdown(label, options, onPick) {
    const box = make('div', 'q-dd');
    box.setAttribute('data-export-ignore', '');
    const trigger = make('button', 'q-dd-btn', box);
    trigger.type = 'button';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    make('span', 'q-dd-label', trigger, label);
    const valueEl = make('span', '', trigger);
    const icon = kit.svg('svg', { width: 10, height: 10, viewBox: '0 0 10 10', 'aria-hidden': 'true' });
    icon.appendChild(kit.svg('path', { d: 'M1.5 3.5L5 7L8.5 3.5', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5 }));
    trigger.appendChild(icon);
    const list = make('ul', 'q-list', box);
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', label);
    list.tabIndex = -1;
    list.hidden = true;
    let current = null;
    let cursor = 0;
    const items = options.map(([value, text], i) => {
      const li = make('li', 'q-opt', list, text);
      li.id = `q-${id}-${i}`;
      li.setAttribute('role', 'option');
      li.addEventListener('pointermove', () => move(i));
      li.addEventListener('click', () => choose(i));
      return li;
    });
    function move(i) {
      cursor = (i + items.length) % items.length;
      items.forEach((li, k) => li.classList.toggle('q-on', k === cursor));
      list.setAttribute('aria-activedescendant', items[cursor].id);
      items[cursor].scrollIntoView({ block: 'nearest' });
    }
    function close(refocus) {
      list.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
      if (refocus) trigger.focus();
    }
    function open() {
      list.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      // Keep the menu inside the fixed-size root.
      const host = wrap.getBoundingClientRect();
      const at = box.getBoundingClientRect();
      list.style.maxHeight = `${Math.floor(height - (at.bottom - host.top) - 8)}px`;
      list.style.left = `${Math.min(0, width - (at.left - host.left) - list.offsetWidth - 2)}px`;
      list.focus();
      move(Math.max(0, options.findIndex(([v]) => v === current)));
    }
    function choose(i) {
      close(true);
      onPick(options[i][0]);
    }
    trigger.addEventListener('click', () => (list.hidden ? open() : close(true)));
    trigger.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); open(); }
    });
    list.addEventListener('keydown', (ev) => {
      const step = { ArrowDown: cursor + 1, ArrowUp: cursor - 1, Home: 0, End: items.length - 1 };
      if (ev.key in step) { ev.preventDefault(); move(step[ev.key]); }
      else if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); choose(cursor); }
      else if (ev.key === 'Escape') { ev.preventDefault(); close(true); }
      else if (ev.key === 'Tab') close(false);
    });
    const outside = (ev) => { if (!box.contains(ev.target)) close(false); };
    document.addEventListener('pointerdown', outside);
    cleanups.push(() => document.removeEventListener('pointerdown', outside));
    before(box);
    return {
      element: box,
      sync(value) {
        current = value;
        valueEl.textContent = options.find(([v]) => v === value)[1];
        items.forEach((li, i) => li.setAttribute('aria-selected', String(options[i][0] === value)));
      },
    };
  }

  hintEl = make('div', 'q-hint', bar);
  return {
    segmented,
    dropdown,
    hint(text) { hintEl.textContent = text; },
    height: () => bar.offsetHeight,
    destroy() { cleanups.forEach((f) => f()); },
  };
}

export default async function render(ctx) {
  const { root, data, theme, width: W, height: H, compact, embed, kit, onExportReady } = ctx;
  const T = theme.tokens;
  const HUES = theme.categorical;
  const fs = compact ? 11 : 13;
  const rows = data.tables.d_statistics;
  const support = data.tables.tree_support;
  const state = { locus: 'intact_loci', site: 'all_sites', test: null };
  const tip = kit.tooltip(root, theme);

  const wrap = document.createElement('div');
  Object.assign(wrap.style, { width: `${W}px`, height: `${H}px`, overflow: 'hidden', fontFamily: T.font });
  root.appendChild(wrap);

  let controls = null;
  const toggles = [];
  if (!embed) {
    controls = controlBar(wrap, { theme, compact, width: W, height: H, kit, id: meta.id });
    for (const [key, label, options] of [
      ['locus', 'Locus set', [['intact_loci', compact ? 'Intact' : 'Intact loci'], ['all_loci', 'All loci']]],
      ['site', 'Codon positions', [['all_sites', 'All sites'], ['third_positions', compact ? '3rd pos.' : '3rd codon positions']]],
    ]) toggles.push([key, controls.segmented(label, options, (value) => { state[key] = value; draw(); })]);
    controls.hint('Hover a test for jackknife SE; toggle loci to see the root shift.');
  }

  let sh = H;
  const svg = kit.svg('svg', { 'font-family': T.font, 'font-size': fs, role: 'img', 'aria-label': meta.title });
  wrap.appendChild(svg);

  const add = (parent, tag, attrs, text) => {
    const n = kit.svg(tag, attrs, text);
    parent.appendChild(n);
    return n;
  };
  const txt = (parent, x, y, s, attrs = {}) => add(parent, 'text', { x, y, fill: T.ink, ...attrs }, s);
  const muted = (parent, x, y, s, attrs = {}) => txt(parent, x, y, s, { fill: T.muted, ...attrs });

  function draw() {
    tip.hide();
    for (const [key, t] of toggles) t.sync(state[key]);
    sh = H - (controls ? controls.height() : 0);
    for (const [k, v] of [['width', W], ['height', sh], ['viewBox', `0 0 ${W} ${sh}`]]) svg.setAttribute(k, v);
    svg.replaceChildren();
    const sel = TEST_ORDER.map((t) => rows.find((r) => r.test === t && r.locus_set === state.locus && r.site_class === state.site));
    // Desktop: both panels share one block, centred in the space under the controls.
    const blockH = compact ? sh : Math.min(sh - 8, 580);
    const blockY = Math.round((sh - blockH) / 2);
    const treeBox = compact ? { x: 0, y: 0, w: W, h: Math.round(sh * 0.42) } : { x: 0, y: blockY, w: Math.round(W * 0.42), h: blockH };
    const forestBox = compact
      ? { x: 0, y: treeBox.h + 4, w: W, h: sh - treeBox.h - 4 }
      : { x: treeBox.w + 16, y: blockY, w: W - treeBox.w - 16, h: blockH };
    drawTree(treeBox, sel);
    drawForest(forestBox, sel);
  }

  function drawTree(box, sel) {
    const allLoci = state.locus === 'all_loci';
    const parsed = parseNewick(allLoci ? data.files.tree_all_loci : data.files.tree_intact_loci);
    // The Newick files list the outgroup inside the basal trichotomy; root the drawing on it.
    const ingroup = parsed.filter((k) => k !== 'perexiguus');
    const tree = arrange([ingroup.length === 1 ? ingroup[0] : ingroup, 'perexiguus'], allLoci);
    const g = add(svg, 'g', { transform: `translate(${box.x},${box.y})` });
    txt(g, 2, fs + 2, allLoci ? 'Tree from all loci' : 'Tree from intact loci', { 'font-weight': 600 });
    muted(g, 2, 2 * fs + 6, allLoci ? 'root moves to quinquefasciatus' : 'two pairs of lineages');

    const tips = leaves(tree);
    const top = 2 * fs + 28;
    const noteH = allLoci ? 8 : fs + 14;
    const step = Math.min(compact ? 34 : 96, (box.h - top - noteH) / (tips.length - 1));
    const y0 = top + Math.max(0, (box.h - top - noteH - step * (tips.length - 1)) / 2);
    const labelW = compact ? 100 : 118;
    const arcW = compact ? 90 : Math.min(150, box.w * 0.3);
    const xTip = Math.max(70, box.w - labelW - arcW - 8);
    const depth = (n) => (Array.isArray(n) ? 1 + Math.max(...n.map(depth)) : 0);
    const D = depth(tree);
    const xOf = (n) => (Array.isArray(n) ? 4 + (xTip - 4) * (1 - depth(n) / D) : xTip);
    const yPos = Object.fromEntries(tips.map((t, i) => [t, y0 + i * step]));
    const active = sel.find((r) => r.test === state.test);
    const inPair = (name) => active && (name === active.p3 || name === (active.d < 0 ? active.p1 : active.p2));

    const walk = (n) => {
      if (!Array.isArray(n)) return yPos[n];
      const x = xOf(n);
      const ys = n.map((k) => {
        const y = walk(k);
        add(g, 'path', { d: `M${x},${y}H${xOf(k)}`, stroke: T.ink, 'stroke-width': 1.5, fill: 'none' });
        return y;
      });
      add(g, 'path', { d: `M${x},${Math.min(...ys)}V${Math.max(...ys)}`, stroke: T.ink, 'stroke-width': 1.5, fill: 'none' });
      const y = (Math.min(...ys) + Math.max(...ys)) / 2;
      const clade = leaves(n).slice().sort().join('+');
      const s = !allLoci && support.find((r) => r.clade === clade);
      if (s) {
        muted(g, x + 4, y - 3, `${s.gcf.toFixed(1)}`, { 'font-size': fs - 2 });
        muted(g, x + 4, y + fs - 1, `${s.scf.toFixed(1)}`, { 'font-size': fs - 2 });
      }
      return y;
    };
    walk(tree);

    for (const name of tips) {
      txt(g, xTip + 6, yPos[name] + fs * 0.35, name === 'perexiguus' ? 'perexiguus (out)' : name, {
        'font-style': 'italic',
        fill: name === 'perexiguus' ? T.muted : T.ink,
        'font-weight': inPair(name) ? 700 : 400,
      });
    }

    // Right-angle brackets. Shorter spans take inner lanes; tip order keeps them nested, so none cross.
    const xa = xTip + labelW + 2;
    const links = sel.filter((r) => r.p_bonferroni < ALPHA).map((r) => {
      const [top1, bottom1] = [r.d < 0 ? r.p1 : r.p2, r.p3].sort((u, v) => yPos[u] - yPos[v]);
      return { r, top: top1, bottom: bottom1, y: {} };
    });
    links.sort((u, v) => (yPos[u.bottom] - yPos[u.top]) - (yPos[v.bottom] - yPos[v.top]));
    links.forEach((l, i) => { l.lane = i; });
    for (const name of tips) {
      const up = links.filter((l) => l.bottom === name);
      const down = links.filter((l) => l.top === name).reverse();
      const slots = [...up, ...down];
      slots.forEach((l, i) => { l.y[name] = yPos[name] + (i - (slots.length - 1) / 2) * 7; });
    }
    const laneW = (arcW - 6) / Math.max(1, links.length);
    for (const l of links) {
      const hue = HUES[TEST_HUE[l.r.test]];
      const x1 = xa + laneW * (l.lane + 1);
      const on = state.test === l.r.test;
      const dim = state.test && !on;
      add(g, 'path', { d: `M${xa},${l.y[l.top]}H${x1}V${l.y[l.bottom]}H${xa}`, fill: 'none', stroke: hue, 'stroke-width': on ? 2.5 : 1.5, 'stroke-opacity': dim ? 0.25 : 1 });
      for (const end of [l.top, l.bottom]) add(g, 'circle', { cx: xa, cy: l.y[end], r: 2.5, fill: hue, 'fill-opacity': dim ? 0.25 : 1 });
    }
    if (!allLoci) muted(g, 2, Math.min(box.h - 4, y0 + step * (tips.length - 1) + fs + 18), 'Node labels: gene, then site concordance (%)', { 'font-size': fs - 1 });
  }

  function drawForest(box, sel) {
    const g = add(svg, 'g', { transform: `translate(${box.x},${box.y})` });
    const nLoci = sel[0].n_loci;
    txt(g, 2, fs + 2, `D statistic, ${fmtN(nLoci)} ${state.locus === 'all_loci' ? 'loci' : 'intact loci'}`, { 'font-weight': 600 });
    muted(g, 2, 2 * fs + 6, state.site === 'all_sites' ? 'all codon positions, 95% CI' : 'third codon positions, 95% CI');

    const labelW = compact ? 0 : Math.min(250, box.w * 0.42);
    const left = compact ? 10 : labelW + 8;
    const right = box.w - (compact ? 10 : 18);
    const top = 2 * fs + 16;
    const bottom = box.h - (2 * fs + 16);
    const rowH = Math.min(compact ? 70 : 118, (bottom - top) / sel.length);
    const plotBottom = top + rowH * sel.length;
    const x = (d) => left + ((d + 0.85) / 1.05) * (right - left);

    for (const v of [-0.8, -0.6, -0.4, -0.2, 0, 0.2]) {
      add(g, 'line', { x1: x(v), x2: x(v), y1: top, y2: plotBottom, stroke: v === 0 ? T.ruleStrong : T.rule, 'stroke-width': v === 0 ? 1.5 : 1 });
      muted(g, x(v), plotBottom + fs + 4, v === 0 ? '0' : fmtD(v).slice(0, -2), { 'text-anchor': 'middle' });
    }
    muted(g, (left + right) / 2, plotBottom + 2 * fs + 10, compact ? 'D (negative: P1 and P3 share more)' : 'D  (negative: P1 and P3 share more; 0: no excess)', { 'text-anchor': 'middle', 'font-weight': 500 });

    sel.forEach((r, i) => {
      const yTop = top + i * rowH;
      const cy = yTop + rowH * (compact ? 0.72 : 0.5);
      const significant = r.p_bonferroni < ALPHA;
      const hue = HUES[TEST_HUE[r.test]];
      const row = add(g, 'g', { opacity: state.test && state.test !== r.test ? 0.35 : 1 });
      const other = r.d < 0 ? r.p1 : r.p2;
      const finding = significant ? `${other} + ${r.p3}` : 'no significant excess';
      const formula = `D(${r.p1}, ${r.p2}; ${r.p3})`;
      if (compact) {
        txt(row, 2, yTop + fs + 2, finding, { 'font-weight': 600, 'font-style': significant ? 'italic' : 'normal' });
        muted(row, 2, yTop + 2 * fs + 4, formula.replace('quinquefasciatus', 'quinq.').replace('quinquefasciatus', 'quinq.'), { 'font-size': fs - 1 });
      } else {
        txt(row, 2, cy - 3, finding, { 'font-weight': 600, 'font-style': significant ? 'italic' : 'normal' });
        muted(row, 2, cy + fs + 1, `D(${r.p1.replace('quinquefasciatus', 'quinq.')}, ${r.p2.replace('quinquefasciatus', 'quinq.')}; ${r.p3.replace('quinquefasciatus', 'quinq.')})`, { 'font-size': fs - 1 });
      }
      const lo = x(r.d - 1.96 * r.se);
      const hi = x(r.d + 1.96 * r.se);
      add(row, 'line', { x1: lo, x2: hi, y1: cy, y2: cy, stroke: hue, 'stroke-width': 3, 'stroke-linecap': 'round' });
      add(row, 'circle', { cx: x(r.d), cy, r: compact ? 5 : 6, fill: significant ? hue : T.bg, stroke: hue, 'stroke-width': 2 });
      const labelX = r.d < -0.45 ? hi + 8 : lo - 8;
      txt(row, labelX, cy + fs * 0.35, fmtD(r.d), { 'text-anchor': r.d < -0.45 ? 'start' : 'end', 'font-variant-numeric': 'tabular-nums' });

      const hit = add(g, 'rect', { x: 0, y: yTop, width: box.w, height: rowH, fill: 'transparent', 'data-export-ignore': '' });
      const show = (ev) => {
        if (embed) return;
        tip.show(ev, [
          formula,
          `D = ${fmtD(r.d)} (SE ${r.se.toFixed(3)}), Z = ${r.z.toFixed(1).replace('-', '−')}`,
          `Corrected P = ${fmtP(r.p_bonferroni)}`,
          `ABBA ${fmtN(r.abba)} · BABA ${fmtN(r.baba)}`,
          `${fmtN(r.n_loci)} loci · ${fmtN(r.n_sites)} sites`,
        ]);
      };
      hit.addEventListener('pointerenter', (ev) => {
        if (embed || state.test === r.test) { show(ev); return; }
        state.test = r.test;
        draw();
        show(ev);
      });
      hit.addEventListener('pointermove', show);
      hit.addEventListener('click', (ev) => { state.test = r.test; draw(); show(ev); });
    });
  }

  const leave = () => { tip.hide(); if (state.test) { state.test = null; draw(); } };
  svg.addEventListener('pointerleave', leave);

  draw();
  onExportReady({ kind: 'svg', element: root });

  return {
    reset() { Object.assign(state, { locus: 'intact_loci', site: 'all_sites', test: null }); draw(); },
    destroy() { svg.removeEventListener('pointerleave', leave); tip.destroy(); controls?.destroy(); wrap.remove(); },
  };
}
