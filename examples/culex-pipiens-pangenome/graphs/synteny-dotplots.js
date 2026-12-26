export const meta = {
  id: 'synteny-dotplots',
  title: 'Gene order is conserved across the three chromosomes',
  subtitle: 'Each dot is a gene shared by two assemblies, at its position in both (chr1 to chr3 end to end). Colour: chromosome on the x axis. Dots off the diagonal are on a different chromosome.',
  caption: 'Between 12,809 and 15,259 shared genes per pair lay on homologous chromosomes, and 83.1–88.1% of them were collinear.',
  source: 'Fig. 4',
  kind: 'svg',
  inputs: { tables: ['gene_positions', 'synteny_pairs', 'inversions'], files: [] },
};

const CHR = [1, 2, 3];
const fmtN = (n) => n.toLocaleString('en-US');
const mb = (v) => `${(v / 1e6).toFixed(2)} Mb`;
const short = (s) => s.replace('quinquefasciatus', 'quinq.');

function lisLength(seq) {
  const tails = [];
  for (const v of seq) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (tails[m] < v) lo = m + 1; else hi = m;
    }
    tails[lo] = v;
  }
  return tails.length;
}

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
  const { root, data, theme, width: W, height: H, compact, embed, pixelRatio, kit, onExportReady } = ctx;
  const T = theme.tokens;
  const fs = compact ? 11 : 13;
  const HUES = theme.categorical;
  const pairs = data.tables.synteny_pairs;
  const inversions = data.tables.inversions;
  const tip = kit.tooltip(root, theme);
  const state = { pair: null, inv: true };

  // form -> gene -> [chr, midpoint], plus chromosome lengths (last gene midpoint).
  const pos = {};
  const len = {};
  for (const r of data.tables.gene_positions) {
    if (!pos[r.form]) { pos[r.form] = new Map(); len[r.form] = [0, 0, 0]; }
    pos[r.form].set(r.gene_id, [r.chr, r.mid_bp]);
    len[r.form][r.chr - 1] = Math.max(len[r.form][r.chr - 1], r.mid_bp);
  }
  const offsets = (form) => [0, len[form][0], len[form][0] + len[form][1]];
  const total = (form) => len[form][0] + len[form][1] + len[form][2];

  const cache = new Map();
  function points(p) {
    const key = `${p.sample1}|${p.sample2}`;
    if (cache.has(key)) return cache.get(key);
    const A = pos[p.sample1];
    const B = pos[p.sample2];
    const shared = [];
    for (const [g, a] of A) {
      const b = B.get(g);
      if (b) shared.push({ g, cx: a[0], x: a[1], cy: b[0], y: b[1] });
    }
    // A chromosome deposited in the opposite orientation is reversed (longest increasing vs decreasing run).
    const flip = CHR.map((c) => {
      const q = shared.filter((s) => s.cx === c && s.cy === c).sort((u, v) => u.x - v.x).map((s) => s.y);
      return lisLength(q.map((v) => -v)) > lisLength(q);
    });
    const ox = offsets(p.sample1);
    const oy = offsets(p.sample2);
    for (const s of shared) {
      s.gx = ox[s.cx - 1] + s.x;
      s.gy = oy[s.cy - 1] + (flip[s.cy - 1] ? len[p.sample2][s.cy - 1] - s.y : s.y);
    }
    const out = { shared, flip };
    cache.set(key, out);
    return out;
  }

  const wrap = document.createElement('div');
  Object.assign(wrap.style, { width: `${W}px`, height: `${H}px`, overflow: 'hidden', fontFamily: T.font });
  root.appendChild(wrap);

  let controls = null;
  let pairMenu = null;
  let invToggle = null;
  if (!embed) {
    controls = controlBar(wrap, { theme, compact, width: W, height: H, kit, id: meta.id });
    pairMenu = controls.dropdown('Pair', [[-1, 'All six pairs'], ...pairs.map((p, i) => [i, `${p.sample1} × ${p.sample2}`])],
      (value) => { state.pair = value === -1 ? null : value; draw(); });
    invToggle = controls.segmented('Inversions', [['on', 'Mark inversions']], () => { state.inv = !state.inv; draw(); });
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

  function scatter(parent, p, box, radius) {
    const { shared } = points(p);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(box.w * pixelRatio));
    canvas.height = Math.max(1, Math.round(box.h * pixelRatio));
    const c = canvas.getContext('2d');
    c.scale(pixelRatio, pixelRatio);
    const sx = box.w / total(p.sample1);
    const sy = box.h / total(p.sample2);
    for (const chr of CHR) {
      c.fillStyle = HUES[chr - 1];
      for (const s of shared) {
        if (s.cx !== chr) continue;
        c.fillRect(s.gx * sx - radius, box.h - s.gy * sy - radius, 2 * radius, 2 * radius);
      }
    }
    add(parent, 'image', { x: box.x, y: box.y, width: box.w, height: box.h, href: canvas.toDataURL('image/png'), preserveAspectRatio: 'none' });
  }

  function frame(parent, p, box) {
    add(parent, 'rect', { x: box.x, y: box.y, width: box.w, height: box.h, fill: 'none', stroke: T.ruleStrong });
    const ox = offsets(p.sample1);
    const oy = offsets(p.sample2);
    for (const i of [1, 2]) {
      const x = box.x + (ox[i] / total(p.sample1)) * box.w;
      const y = box.y + box.h - (oy[i] / total(p.sample2)) * box.h;
      add(parent, 'line', { x1: x, x2: x, y1: box.y, y2: box.y + box.h, stroke: T.rule });
      add(parent, 'line', { x1: box.x, x2: box.x + box.w, y1: y, y2: y, stroke: T.rule });
    }
  }

  function legend(y) {
    let x = 4;
    CHR.forEach((c) => {
      add(svg, 'rect', { x, y: y - 9, width: 10, height: 10, fill: HUES[c - 1] });
      txt(svg, x + 15, y, `chr${c}`);
      x += compact ? 62 : 72;
    });
    if (!compact) muted(svg, x + 8, y, 'numbered after Cx. quinquefasciatus; reversed chromosomes are flipped');
  }

  function drawOverview() {
    const cols = compact ? 2 : 3;
    const rowsN = Math.ceil(pairs.length / cols);
    const legendH = fs + 12;
    const cw = W / cols;
    const ch = (sh - legendH) / rowsN;
    legend(fs + 2);
    pairs.forEach((p, i) => {
      const x0 = (i % cols) * cw;
      const y0 = legendH + Math.floor(i / cols) * ch;
      const g = add(svg, 'g', {});
      const headH = compact ? 3 * fs + 8 : 2 * fs + 12;
      if (compact) {
        txt(g, x0 + 14, y0 + fs + 1, `x: ${short(p.sample1)}`, { 'font-style': 'italic', 'font-weight': 600 });
        txt(g, x0 + 14, y0 + 2 * fs + 3, `y: ${short(p.sample2)}`, { 'font-style': 'italic', 'font-weight': 600 });
        muted(g, x0 + 14, y0 + 3 * fs + 5, `${p.pct_collinear.toFixed(1)}% collinear`);
      } else {
        txt(g, x0 + 22, y0 + fs + 2, `${short(p.sample1)} × ${short(p.sample2)}`, { 'font-style': 'italic', 'font-weight': 600 });
        muted(g, x0 + 22, y0 + 2 * fs + 6, `${p.pct_collinear.toFixed(1)}% collinear · ${p.n_inversions} inversions`);
      }
      const side = Math.max(20, Math.min(cw - 28, ch - headH - 10));
      const bw = Math.max(20, Math.min(cw - 28, side * 1.35));
      const box = { x: x0 + (compact ? 14 : 22), y: y0 + headH, w: bw, h: side };
      scatter(g, p, box, compact ? 0.45 : Math.max(0.55, side / 420));
      frame(g, p, box);
      if (embed) return;
      const hit = add(g, 'rect', { x: x0, y: y0, width: cw, height: ch, fill: 'transparent', cursor: 'pointer', 'data-export-ignore': '' });
      hit.addEventListener('click', () => { state.pair = i; draw(); });
      hit.addEventListener('pointerenter', () => { g.querySelector('rect[fill="none"]').setAttribute('stroke', T.ink); });
      hit.addEventListener('pointerleave', () => { g.querySelector('rect[fill="none"]').setAttribute('stroke', T.ruleStrong); });
    });
  }

  function drawDetail(p) {
    const { shared, flip } = points(p);
    txt(svg, 4, fs + 2, `${p.sample1} × ${p.sample2}`, { 'font-style': 'italic', 'font-weight': 600 });
    muted(svg, 4, 2 * fs + 7, compact
      ? `${p.pct_collinear.toFixed(1)}% collinear · ${p.n_inversions} inversions`
      : `${fmtN(p.n_anchors)} genes on homologous chromosomes, ${p.pct_collinear.toFixed(1)}% collinear · ${fmtN(p.n_other_chromosome)} on other chromosomes (${p.pct_other_chromosome.toFixed(1)}%) · ${p.n_inversions} inversions`);
    legend(3 * fs + 14);
    const top = 3 * fs + 26;
    const invH = 18;
    const left = compact ? 54 : 64;
    const box = { x: left, y: top, w: W - left - 10, h: sh - top - invH - 3 * fs - 18 };
    if (!compact) {
      const side = Math.min(box.w, box.h * 1.6);
      box.x = left + (box.w - side) / 2;
      box.w = side;
    }
    const sx = box.w / total(p.sample1);
    const sy = box.h / total(p.sample2);
    scatter(svg, p, box, compact ? 0.7 : Math.max(0.9, box.h / 480));
    frame(svg, p, box);
    const ox = offsets(p.sample1);
    const oy = offsets(p.sample2);
    CHR.forEach((c, i) => {
      const xm = box.x + (ox[i] + len[p.sample1][i] / 2) * sx;
      const ym = box.y + box.h - (oy[i] + len[p.sample2][i] / 2) * sy;
      muted(svg, xm, box.y + box.h + invH + fs + 2, `chr${c}`, { 'text-anchor': 'middle' });
      muted(svg, box.x - 6, ym + 4, `chr${c}`, { 'text-anchor': 'end' });
    });
    muted(svg, box.x + box.w / 2, box.y + box.h + invH + 2 * fs + 8, `Position in ${p.sample1}`, { 'text-anchor': 'middle', 'font-weight': 500 });
    muted(svg, 0, 0, `Position in ${p.sample2}`, { 'text-anchor': 'middle', 'font-weight': 500, transform: `translate(${Math.max(fs, box.x - 48)},${box.y + box.h / 2}) rotate(-90)` });

    const marks = state.inv ? inversions.filter((v) => v.sample1 === p.sample1 && v.sample2 === p.sample2) : [];
    for (const v of marks) {
      const x = box.x + (ox[v.chr - 1] + v.start_bp) * sx;
      add(svg, 'rect', { x, y: box.y + box.h + 3, width: Math.max(1.5, v.span_bp * sx), height: invH - 8, fill: T.ink, 'fill-opacity': v.n_pairs_in_cluster > 1 ? 1 : 0.4 });
    }
    if (state.inv) muted(svg, compact ? box.x + box.w : box.x + box.w, box.y - 5, compact ? 'bars below: inversions' : 'Bars below the plot: inversions (stronger if also seen in another pair)', { 'text-anchor': 'end', 'font-size': fs - 1 });

    if (embed) return;
    const dot = add(svg, 'circle', { r: 5, fill: 'none', stroke: T.ink, 'stroke-width': 1.5, visibility: 'hidden' });
    const hit = add(svg, 'rect', { x: box.x, y: box.y, width: box.w, height: box.h + invH, fill: 'transparent', 'data-export-ignore': '' });
    const hide = () => { tip.hide(); dot.setAttribute('visibility', 'hidden'); };
    const show = (ev) => {
      const b = svg.getBoundingClientRect();
      const mx = ev.clientX - b.left;
      const my = ev.clientY - b.top;
      if (my > box.y + box.h) {
        const bp = (mx - box.x) / sx;
        const near = marks.map((v) => {
          const a = ox[v.chr - 1] + v.start_bp;
          return { v, d: Math.max(a - bp, bp - a - v.span_bp, 0) * sx };
        }).sort((u, w) => u.d - w.d)[0];
        dot.setAttribute('visibility', 'hidden');
        if (!near || near.d > 6) { tip.hide(); return; }
        const v = near.v;
        tip.show(ev, [`Inversion on chr${v.chr}`, `${mb(v.start_bp)} to ${mb(v.end_bp)} in ${p.sample1}`, `Span ${mb(v.span_bp)}, ${v.n_genes} genes`, `Seen in ${v.n_pairs_in_cluster} genome pair${v.n_pairs_in_cluster > 1 ? 's' : ''}`]);
        return;
      }
      let best = null;
      let bd = 100;
      for (const s of shared) {
        const dx = box.x + s.gx * sx - mx;
        const dy = box.y + box.h - s.gy * sy - my;
        const d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = s; }
      }
      if (!best) { hide(); return; }
      dot.setAttribute('cx', box.x + best.gx * sx);
      dot.setAttribute('cy', box.y + box.h - best.gy * sy);
      dot.setAttribute('visibility', 'visible');
      tip.show(ev, [best.g.replace(/^gene-/, ''), `${p.sample1}: chr${best.cx}, ${mb(best.x)}`, `${p.sample2}: chr${best.cy}, ${mb(best.y)}${flip[best.cy - 1] ? ' (plotted reversed)' : ''}`]);
    };
    hit.addEventListener('pointermove', show);
    hit.addEventListener('click', show);
    hit.addEventListener('pointerleave', hide);
  }

  function draw() {
    tip.hide();
    if (controls) {
      const overview = state.pair === null;
      pairMenu.sync(overview ? -1 : state.pair);
      invToggle.element.style.display = overview ? 'none' : '';
      invToggle.sync(state.inv ? 'on' : null);
      controls.hint(overview ? 'Click any pair to zoom and inspect inversions.' : 'Hover genes or bottom bars to inspect inversions.');
    }
    sh = H - (controls ? controls.height() : 0);
    for (const [k, v] of [['width', W], ['height', sh], ['viewBox', `0 0 ${W} ${sh}`]]) svg.setAttribute(k, v);
    svg.replaceChildren();
    if (state.pair === null) drawOverview(); else drawDetail(pairs[state.pair]);
  }

  draw();
  onExportReady({ kind: 'svg', element: root });

  return {
    reset() { Object.assign(state, { pair: null, inv: true }); draw(); },
    destroy() { tip.destroy(); controls?.destroy(); wrap.remove(); },
  };
}
