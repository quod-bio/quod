// Fig. 3c re-expressed (surface expression against cAMP signalling), with the Fig. 3d gate counts printed in the
// regions they come from and the Fig. 3e position view behind a toggle. Classes follow the paper's rule (z < -2).
export const meta = {
  id: "variant-mechanisms",
  title: "Only ten positions out of 528 specifically lose cAMP signalling",
  subtitle: "Each dot is a GPR161 variant. Across: receptor reaching the cell surface. Up: basal cyclic AMP (cAMP) signalling. Both are z-scores, in standard deviations of the silent (synonymous) variants: 0 is a typical silent variant and below −2 is loss of function.",
  caption: "Of 10,927 variants, 1,880 (17.2 %) lose basal cAMP signalling, but 1,543 of those also lose surface expression. The 309 that lose cAMP with expression intact (2.8 %) are the cAMP-specific class; averaged by position, that is 10 of 528.",
  source: "Fig. 3c–e",
  kind: "svg",
  inputs: {"tables": ["gpr161_variants", "gpr161_positions"], "files": []},
};

const CLASS = Object.freeze({
  wt: 'WT-like',
  destab: 'destabilized (low abundance -> low surface)',
  traff: 'trafficking-defective (made, not delivered)',
  surf: 'surface-loss, signaling-intact',
  cre: 'cAMP-specific (expressed, uncoupled)',
  creAbu: 'cAMP and abundance lost, surface intact',
});
const CLASS_ORDER = ['cre', 'destab', 'traff', 'surf', 'creAbu', 'wt'];
const CLASS_LABEL = Object.freeze({
  wt: 'Wild-type-like',
  destab: 'Lost all three: not made',
  traff: 'Made, not delivered',
  surf: 'Surface lost, cAMP intact',
  cre: 'cAMP lost, expression intact',
  creAbu: 'cAMP and abundance lost, surface intact',
});
const CLASS_KEY = Object.fromEntries(Object.entries(CLASS).map(([k, v]) => [v, k]));
function classKey(row) {
  return CLASS_KEY[row.mechanism_class_paper_rule] ?? 'wt';
}

function storyPalette(theme) {
  const t = theme.tokens;
  const [c0, c1, c2, c3] = theme.categorical;
  return {
    coupling: { gs: c0, gi: c1, gq: c2, golf: c3, other: t.muted },
    cls: { cre: t.accent2, destab: c2, traff: c3, surf: c0, creAbu: t.ink, wt: t.ruleStrong },
    loss: t.accent2,
    gain: t.accent3,
    mid: t.surface,
    missing: t.warm,
  };
}

const fmtInt = (n) => (n == null ? 'n/a' : Math.round(Number(n)).toLocaleString('en-US'));

const fmt = (v, d = 2) => (v == null || Number.isNaN(Number(v)) ? 'n/a' : Number(v).toFixed(d));

/** Position lookups and the ten cAMP-specific positions, derived from the data (not typed in). */
function positionIndex(data) {
  const rows = data.tables.gpr161_positions ?? [];
  const byPos = new Map(rows.map((r) => [r.position, r]));
  const posClass = (r) => {
    if (r.abu < -2) return 'destab';
    if (r.surf < -2) return r.cre < -2 ? 'traff' : 'surf';
    if (r.cre < -2) return 'cre';
    return 'wt';
  };
  const tag = new Map(rows.map((r) => [r.position, posClass(r)]));
  const ten = rows.filter((r) => tag.get(r.position) === 'cre');
  return { rows, byPos, posClass: (r) => tag.get(r.position), ten, tenSet: new Set(ten.map((r) => r.position)) };
}

/** 'R125' for a position row. */
const residueLabel = (r) => `${r.wt}${r.position}`;
/** The paper's numbering label: Ballesteros-Weinstein number in a helix, the loop name otherwise (P132 and M133 are ICL2). */
function numberingLabel(r) {
  if (!r) return '';
  if (/^TM\d/.test(r.segment ?? '') && r.bw && /^\d/.test(r.bw)) return r.bw;
  return r.segment ?? '';
}

function createSvgRoot(mk, width, height, t) {
  const svg = mk('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img' });
  Object.assign(svg.style, {
    display: 'block', width: `${width}px`, height: `${height}px`, maxWidth: '100%',
    fontFamily: t.font, color: t.ink, overflow: 'hidden', userSelect: 'none',
  });
  return svg;
}

let measureCtx = null;
let measureFont = 'sans-serif';
/** Width in px of `text` at `size` px in the page font (works before the SVG is attached). */
function textWidth(text, size, weight = 500) {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  measureCtx.font = `${weight} ${size}px ${measureFont}`;
  return measureCtx.measureText(String(text)).width;
}

// Plain-language class names (the shared story.js labels are used by other parts and left alone).
const LABEL = {
  cre: 'cAMP lost, surface kept',
  destab: 'Not made (low abundance)',
  traff: 'Made, not delivered',
  surf: 'Surface lost, cAMP kept',
  creAbu: 'cAMP and abundance lost, surface kept',
  wt: 'Wild-type-like',
};
const MINUS = (v) => String(v).replace('-', '−');

/** Word-wrap `text` into lines that fit within `maxW` px at `size`/`weight` (balanced for 2-line wraps). */
function wrapLines(text, maxW, size, weight = 600) {
  const s = String(text);
  if (textWidth(s, size, weight) <= maxW) return [s];
  const words = s.split(/\s+/);
  let best = null;
  for (let i = 1; i < words.length; i += 1) {
    const a = words.slice(0, i).join(' ');
    const b = words.slice(i).join(' ');
    const wa = textWidth(a, size, weight);
    const wb = textWidth(b, size, weight);
    if (wa <= maxW && wb <= maxW) {
      const score = Math.abs(wa - wb) - (a.endsWith(',') ? 80 : 0);
      if (!best || score < best.score) best = { lines: [a, b], score };
    }
  }
  if (best) return best.lines;
  const lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && textWidth(next, size, weight) > maxW) {
      lines.push(cur);
      cur = w;
    } else {
      cur = next;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

export default async function render({ root: el, data, theme, width, height, compact: narrow, embed, pixelRatio, d3, kit, onExportReady }) {
  const t = theme.tokens;
  const mk = kit.svg;
  const ctx = { width, height, embed, pixelRatio };
  measureFont = t.font;
  const pal = storyPalette(theme);
  const variants = data.tables.gpr161_variants ?? [];
  const pidx = positionIndex(data);
  const vpts = variants.map((r) => ({
    r, x: r.surface_z, y: r.cre_z, k: classKey(r), ring: classKey(r) === 'cre' && pidx.tenSet.has(r.position),
  }));
  const ppts = pidx.rows.map((r) => ({ r, x: r.surf, y: r.cre, k: pidx.posClass(r), ring: false }));
  const nV = vpts.length;
  const count = (pts, f) => pts.filter(f).length;
  const cls = (pts) => Object.fromEntries(CLASS_ORDER.map((k) => [k, count(pts, (p) => p.k === k)]));
  const countV = cls(vpts);
  const loseCre = count(vpts, (p) => p.y < -2);
  // axis domains fit the data (all variants); ticks every 2 z
  const xExt = d3.extent(vpts, (p) => p.x); const yExt = d3.extent(vpts, (p) => p.y);
  const dom = { x: [Math.floor(xExt[0]) - 0.5, Math.ceil(xExt[1]) + 0.5], y: [Math.floor(yExt[0]) - 0.5, Math.ceil(yExt[1]) + 0.5] };
  // regions of the scatter (below -2 on an axis = loss)
  const REG = {
    ll: (p) => p.x < -2 && p.y < -2, ul: (p) => p.x < -2 && p.y >= -2,
    lr: (p) => p.x >= -2 && p.y < -2, ur: (p) => p.x >= -2 && p.y >= -2,
  };
  const regCount = (pts) => Object.fromEntries(Object.entries(REG).map(([k, f]) => [k, count(pts, f)]));
  const regV = regCount(vpts); const regP = regCount(ppts); const countP = cls(ppts);

  const state = { view: 'variants', sel: null };
  const slot = document.createElement('div');
  el.replaceChildren();
  let controlsH = 0;
  let levels = null;
  if (!ctx.embed) {
    const bar = kit.ui.controlBar(el, { hint: narrow ? '' : 'Hover a count to highlight where it comes from; click a key entry to isolate it.', compact: narrow });
    levels = kit.ui.segmented(bar.controlsEl, {
      label: 'Level of detail',
      options: [{ value: 'variants', label: `Variants (${fmtInt(nV)})` }, { value: 'positions', label: `Positions (${fmtInt(ppts.length)})` }],
      value: state.view,
      onChange: (v) => { state.view = v; draw(); },
    });
    controlsH = Math.ceil(bar.el.getBoundingClientRect().height);
  }
  el.append(slot);
  const tip = kit.tooltip(el, theme);
  const showTip = (lines, ev) => tip.show(ev, lines.map((l) => (typeof l === 'string' ? l : l.text)));

  function draw() {
    const W = Math.max(240, ctx.width);
    const H = Math.max(180, ctx.height - controlsH);
    const compact = W < 640;
    const tight = !compact && W < 820;
    const fs = compact ? 10.5 : (tight ? 11.5 : 12.5);
    const posView = state.view === 'positions';
    const pts = posView ? ppts : vpts;
    const counts = posView ? countP : countV;
    const reg = posView ? regP : regV;
    const root = createSvgRoot(mk, W, H, t);

    // key entries: colour classes (top-aligned on desktop) + Ringed marker style (bottom-aligned)
    const colourKeys = ['cre', 'destab', 'traff', 'surf', ...(posView ? [] : ['creAbu'])];
    const entries = [...colourKeys.map((k) => ({ k, label: LABEL[k] })),
      { k: 'wt', label: LABEL.wt, g: 1 },
      ...(posView ? [] : [{ k: '_ring', label: 'Ringed: at the ten cAMP-specific positions' }])];

    // Desktop (!compact): right-hand single-column key matching Part 1's right-rail width (216px content, 16px outer margin).
    // Mobile (compact): stacked/wrapped key above the plot so the scatter keeps full width.
    const outerR = compact || tight ? 14 : 16;
    const keyColW = compact ? 0 : (tight ? 186 : (W < 1000 ? 206 : 216));
    const keyGap = compact ? 0 : (tight ? 16 : (W < 1000 ? 22 : 28));
    const wrapBracketLbl = !compact && W < 1100;
    const bracketW = compact ? 0 : (tight ? 102 : (wrapBracketLbl ? 114 : 148));
    const kx = W - outerR - keyColW;
    const plotR = compact ? W - outerR : kx - keyGap - bracketW;

    let mTop = 24;
    const compactPlaced = [];
    if (compact) {
      const x0 = 6;
      let lx = x0; let ly = 14; const rowH = 19;
      for (const e of entries) {
        const w = textWidth(e.label, fs, 600) + 28;
        if (e.g && lx > x0) {
          lx = x0; ly += rowH;
        } else if (lx + w > plotR && lx > x0) { lx = x0; ly += rowH; }
        compactPlaced.push({ ...e, x: lx, y: ly, w });
        lx += w + 4;
      }
      mTop = ly + 10 + 24;
    }

    const m = { l: compact ? 40 : (tight ? 52 : 56), r: outerR, t: mTop, b: compact ? 44 : 50 };
    const px0 = m.l; const py0 = m.t; const pw = plotR - m.l; const ph = H - m.t - m.b;
    const xs = d3.scaleLinear(dom.x, [px0, px0 + pw]);
    const ys = d3.scaleLinear(dom.y, [py0 + ph, py0]);
    const sel = state.sel;
    const narrowPlot = compact || pw < 520;

    // Render key: top-placed on mobile; right-hand single column (classes top-aligned, Ringed bottom-aligned) on desktop.
    const drawKeyEntry = (p, x, y, lines, hitW, lineH) => {
      const grp = mk('g', { transform: `translate(${x} ${y})` });
      const special = p.k === '_ring';
      const cx = compact ? 5 : 6;
      const tx0 = compact ? 14 : 16;
      if (p.k === '_ring') { grp.append(mk('circle', { cx, cy: 0, r: 2.5, fill: pal.cls.cre })); grp.append(mk('circle', { cx, cy: 0, r: 5, fill: 'none', stroke: t.ink, 'stroke-width': 0.9 })); }
      else grp.append(mk('circle', { cx, cy: 0, r: 4.5, fill: pal.cls[p.k], opacity: !sel || sel === p.k ? 1 : 0.3, stroke: p.k === 'wt' ? t.muted : 'none' }));
      const txt = mk('text', { x: tx0, y: 4, 'font-size': fs, fill: !sel || sel === p.k || p.k === '_ring' ? t.ink : t.muted, 'font-weight': sel === p.k ? 700 : 500 });
      if (lines.length === 1) {
        txt.textContent = lines[0];
      } else {
        lines.forEach((l, i) => txt.append(mk('tspan', { x: tx0, dy: i ? lineH : 0 }, l)));
      }
      grp.append(txt);
      if (!ctx.embed && !special) {
        const hitH = (lines.length - 1) * lineH + 20;
        const hit = mk('rect', { x: -4, y: -11, width: hitW, height: hitH, fill: 'transparent', style: 'cursor:pointer' });
        hit.setAttribute('role', 'button'); hit.setAttribute('tabindex', '0'); hit.setAttribute('aria-label', `Isolate ${p.label}`);
        const toggle = () => { state.sel = state.sel === p.k ? null : p.k; draw(); };
        hit.addEventListener('click', toggle);
        hit.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(); } });
        grp.append(hit);
      }
      root.append(grp);
    };

    if (compact) {
      for (const p of compactPlaced) drawKeyEntry(p, p.x, p.y, [p.label], p.w, 16);
    } else {
      const keyLineH = Math.round(fs * 1.32);
      const itemGap = ph < 340 ? 7 : 10;
      const maxTextW = keyColW - 18;
      const topEntries = entries.filter((e) => e.k !== '_ring');
      const bottomEntries = entries.filter((e) => e.k === '_ring');
      let cy = py0 + 6;
      for (const e of topEntries) {
        const lines = wrapLines(e.label, maxTextW, fs, 700);
        drawKeyEntry(e, kx, cy, lines, keyColW + 4, keyLineH);
        cy += (lines.length - 1) * keyLineH + fs + itemGap;
      }
      const topBottomY = cy - itemGap;
      // Bottom-aligned entries (Ringed), anchored flush with the bottom of the plot (py0 + ph)
      let by = py0 + ph - 1;
      for (let i = bottomEntries.length - 1; i >= 0; i -= 1) {
        const e = bottomEntries[i];
        const lines = wrapLines(e.label, maxTextW, fs, 600);
        const entryY = Math.max(topBottomY + 14, by - 4 - (lines.length - 1) * keyLineH);
        drawKeyEntry(e, kx, entryY, lines, keyColW + 4, keyLineH);
        by = entryY - itemGap;
      }
    }

    // loss regions (below -2 on an axis) get a faint tint so the thresholds read as regions, not a centre
    root.append(mk('rect', { x: px0, y: ys(-2), width: pw, height: py0 + ph - ys(-2), fill: t.accent2, 'fill-opacity': 0.05 }));
    root.append(mk('rect', { x: px0, y: py0, width: xs(-2) - px0, height: ph, fill: t.accent2, 'fill-opacity': 0.05 }));

    // grid + axes
    const g = mk('g');
    for (const v of d3.range(Math.ceil(dom.x[0] / 2) * 2, dom.x[1] + 0.01, 2)) {
      g.append(mk('line', { x1: xs(v), x2: xs(v), y1: py0, y2: py0 + ph, stroke: t.rule }));
      g.append(mk('text', { x: xs(v), y: py0 + ph + 16, 'text-anchor': 'middle', 'font-size': fs - 1, fill: t.muted }, MINUS(v)));
    }
    for (const v of d3.range(Math.ceil(dom.y[0] / 2) * 2, dom.y[1] + 0.01, 2)) {
      g.append(mk('line', { x1: px0, x2: px0 + pw, y1: ys(v), y2: ys(v), stroke: t.rule }));
      g.append(mk('text', { x: px0 - 7, y: ys(v) + 4, 'text-anchor': 'end', 'font-size': fs - 1, fill: t.muted }, MINUS(v)));
    }
    // zero = typical synonymous variant
    g.append(mk('line', { x1: xs(0), x2: xs(0), y1: py0, y2: py0 + ph, stroke: t.ruleStrong, 'stroke-width': 1 }));
    g.append(mk('line', { x1: px0, x2: px0 + pw, y1: ys(0), y2: ys(0), stroke: t.ruleStrong, 'stroke-width': 1 }));
    const xTitle = posView
      ? (narrowPlot ? 'Surface expression, position mean (z-score)' : 'Surface expression, mean over the position’s variants (z-score vs synonymous)')
      : (narrowPlot ? 'Surface expression (z-score)' : 'Surface expression (z-score vs synonymous variants)');
    const yTitle = posView
      ? (compact ? 'cAMP (position mean z)' : 'cAMP signalling, position mean (z-score vs synonymous)')
      : (compact ? 'cAMP signalling (z-score)' : 'cAMP signalling (z-score vs synonymous variants)');
    g.append(mk('text', { x: px0 + pw / 2, y: H - 8, 'text-anchor': 'middle', 'font-size': fs, 'font-weight': 500, fill: t.muted }, xTitle));
    g.append(compact
      ? mk('text', { x: 4, y: py0 - 6, 'font-size': fs, 'font-weight': 500, fill: t.muted }, yTitle)
      : mk('text', { transform: `translate(14 ${py0 + ph / 2}) rotate(-90)`, 'text-anchor': 'middle', 'font-size': fs, 'font-weight': 500, fill: t.muted }, yTitle));
    root.append(g);

    // points
    const sizeR = compact ? 1.5 : 1.9;
    const order = ['wt', 'creAbu', 'surf', 'traff', 'destab', 'cre'];
    const pathFor = (list) => list.map((p) => `M${xs(p.x).toFixed(1)} ${ys(p.y).toFixed(1)}h0`).join('');
    const base = mk('g'); const baseOp = (k) => (!sel || sel === k ? (k === 'wt' ? 0.5 : 0.8) : 0.06);
    for (const k of order) {
      base.append(mk('path', {
        d: pathFor(pts.filter((p) => p.k === k)), stroke: pal.cls[k], 'stroke-width': (k === 'cre' ? 1.35 : 1) * sizeR * 2,
        'stroke-linecap': 'round', fill: 'none', opacity: baseOp(k),
      }));
    }
    root.append(base);
    const over = mk('g', { 'pointer-events': 'none' });
    root.append(over);
    if (!posView) {
      for (const p of pts) {
        if (!p.ring || (sel && sel !== 'cre')) continue;
        root.append(mk('circle', { cx: xs(p.x), cy: ys(p.y), r: sizeR + 2.2, fill: 'none', stroke: t.ink, 'stroke-width': 0.7, opacity: 0.8, 'pointer-events': 'none' }));
      }
    }
    // hovering a count lifts the dots it counts and fades the rest
    const focus = (rk) => {
      over.replaceChildren();
      base.setAttribute('opacity', rk ? 0.18 : 1);
      if (!rk) return;
      for (const k of order) {
        const list = pts.filter((p) => p.k === k && REG[rk](p));
        if (list.length) over.append(mk('path', { d: pathFor(list), stroke: pal.cls[k], 'stroke-width': (k === 'cre' ? 1.35 : 1) * sizeR * 2.2, 'stroke-linecap': 'round', fill: 'none', opacity: 1 }));
      }
    };

    // -2 threshold lines, labelled
    const dash = '5 4';
    root.append(mk('line', { x1: xs(-2), x2: xs(-2), y1: py0, y2: py0 + ph, stroke: t.ink, 'stroke-dasharray': dash, 'stroke-width': 1, opacity: 0.75 }));
    root.append(mk('line', { x1: px0, x2: px0 + pw, y1: ys(-2), y2: ys(-2), stroke: t.ink, 'stroke-dasharray': dash, 'stroke-width': 1, opacity: 0.75 }));
    root.append(mk('text', { x: xs(-2), y: py0 - 5, 'text-anchor': 'middle', 'font-size': fs - 1, 'font-weight': 600, fill: t.ink }, compact ? '−2' : '−2: surface loss left of this'));
    const halo = { stroke: t.bg, 'stroke-width': 3, 'paint-order': 'stroke' };
    if (!compact) {
      // gate bracket: everything below the cAMP threshold
      const bx = plotR + 10;
      if (wrapBracketLbl) {
        const thLbl = mk('text', { x: bx, y: ys(-2) - 5 - (fs + 1), 'font-size': fs - 1, 'font-weight': 600, fill: t.ink });
        thLbl.append(mk('tspan', { x: bx, dy: 0 }, '−2: cAMP loss'));
        thLbl.append(mk('tspan', { x: bx, dy: fs + 1 }, 'below this'));
        root.append(thLbl);
      } else {
        root.append(mk('text', { x: bx, y: ys(-2) - 5, 'font-size': fs - 1, 'font-weight': 600, fill: t.ink }, '−2: cAMP loss below this'));
      }
      root.append(mk('path', { d: `M${bx} ${ys(-2) + 2}h6v${py0 + ph - ys(-2) - 4}h-6`, fill: 'none', stroke: t.ink, 'stroke-width': 1.2 }));
      const my = (ys(-2) + py0 + ph) / 2;
      const lines = posView
        ? [`${fmtInt(reg.ll + reg.lr)} of ${fmtInt(ppts.length)}`, 'positions', 'lose cAMP']
        : [`${fmtInt(loseCre)} variants`, `(${fmt((100 * loseCre) / nV, 1)} %)`, 'lose cAMP'];
      const tx = mk('text', { x: bx + 14, y: my - fs, 'font-size': fs, 'font-weight': 700, fill: t.ink });
      lines.forEach((l, i) => tx.append(mk('tspan', { x: bx + 14, dy: i ? fs + 2 : 0, 'font-weight': i ? 500 : 700 }, l)));
      root.append(tx);
    }

    // region labels: where each gate count comes from
    const qlab = (rk, x, y, anchor, lines, strong) => {
      const grp = mk('g', { style: ctx.embed ? '' : 'cursor:default' });
      const tx = mk('text', { x, y, 'text-anchor': anchor, 'font-size': fs - 0.5, fill: strong ? pal.cls.cre : t.ink, ...halo });
      lines.forEach((l, i) => tx.append(mk('tspan', { x, dy: i ? fs + 1 : 0, 'font-weight': i === 0 ? 700 : 500, 'fill-opacity': i === 0 ? 1 : 0.85 }, l)));
      grp.append(tx);
      root.append(grp);
      if (!ctx.embed) {
        grp.addEventListener('pointerenter', () => focus(rk));
        grp.addEventListener('pointerleave', () => focus(null));
      }
    };
    const n = fmtInt;
    const subV = {
      ll: `${n(counts.destab)} not made, ${n(counts.traff)} made but not delivered`,
      lr: `plus ${n(counts.creAbu)} that also lose abundance`,
    };
    const qPad = compact ? 4 : 8;
    if (posView) {
      if (narrowPlot) {
        qlab('ll', px0 + qPad, py0 + ph - 14, 'start', [`${n(reg.ll)} positions`, 'surface and cAMP lost']);
        qlab('ul', px0 + qPad, py0 + 12, 'start', [`${n(reg.ul)} positions`, 'surface lost, cAMP kept']);
        qlab('lr', px0 + pw - qPad, py0 + ph - 14, 'end', [`${n(reg.lr)} positions`, 'cAMP lost, surface kept'], true);
      } else {
        qlab('ll', px0 + 8, py0 + ph - 12, 'start', [`${n(reg.ll)} positions: surface and cAMP both lost`]);
        qlab('ul', px0 + 8, py0 + 14, 'start', [`${n(reg.ul)} positions: surface lost, cAMP kept`]);
        qlab('lr', px0 + pw - 8, py0 + ph - 12, 'end', [`${n(reg.lr)} of ${n(ppts.length)} positions: cAMP lost, surface kept`], true);
      }
      qlab('ur', px0 + pw - qPad, py0 + 14, 'end', [`${n(reg.ur)} positions`, 'wild-type-like']);
    } else if (narrowPlot) {
      qlab('ll', px0 + qPad, py0 + ph - 26, 'start', [`${n(reg.ll)} variants`, 'surface and cAMP', 'both lost']);
      qlab('ul', px0 + qPad, py0 + 12, 'start', [`${n(reg.ul)} variants`, 'surface lost, cAMP kept']);
      qlab('lr', px0 + pw - qPad, py0 + ph - 26, 'end', [`${n(counts.cre)} variants`, 'cAMP lost, surface kept', '10 of 528 positions'], true);
      qlab('ur', px0 + pw - qPad, py0 + 12, 'end', [`${n(reg.ur)} variants`, 'wild-type-like']);
    } else {
      qlab('ll', px0 + 8, py0 + ph - 26, 'start', [`${n(reg.ll)} variants: surface and cAMP both lost`, subV.ll]);
      qlab('ul', px0 + 8, py0 + 14, 'start', [`${n(reg.ul)} variants: surface lost, cAMP kept`]);
      qlab('lr', px0 + pw - 8, py0 + ph - 40, 'end', [`${n(counts.cre)} variants: cAMP lost, surface kept`, 'averaged by position: only 10 of 528 positions', subV.lr], true);
      qlab('ur', px0 + pw - 8, py0 + 14, 'end', [`${n(reg.ur)} variants: wild-type-like`, `(including ${n(count(vpts, (p) => p.r.type === 'synonymous'))} synonymous)`]);
    }

    // position view: label the ten with residue and numbering
    if (posView) {
      const ten = ppts.filter((p) => p.k === 'cre').sort((a, b) => a.y - b.y);
      const rawColX = xs(Math.max(...ten.map((p) => p.x)) + (compact ? 0.9 : 1.2));
      const maxLabW = d3.max(ten, (o) => textWidth(compact ? residueLabel(o.r) : `${residueLabel(o.r)} (${numberingLabel(o.r)})`, fs - 1, 600)) ?? 80;
      const colX = Math.min(rawColX, px0 + pw - maxLabW - 6);
      const bottomCeil = py0 + ph - (narrowPlot ? 32 : 24);
      const minGap = Math.min(fs + 3, Math.max(fs - 0.5, (bottomCeil - (ys(-2) + 8)) / Math.max(1, ten.length - 1)));
      let prev = -1e9;
      const ordered = ten.map((p) => ({ p, ty: ys(p.y) }));
      ordered.sort((a, b) => a.ty - b.ty);
      for (const o of ordered) { o.ty = Math.max(o.ty, prev + minGap); prev = o.ty; }
      const overflow = prev - bottomCeil;
      if (overflow > 0) ordered.forEach((o) => { o.ty -= overflow; });
      ordered.forEach((o) => {
        const pos = o.p.r;
        const lab = compact ? residueLabel(pos) : `${residueLabel(pos)} (${numberingLabel(pos)})`;
        root.append(mk('line', { x1: xs(o.p.x) + 3, y1: ys(o.p.y), x2: colX - 3, y2: o.ty - 3, stroke: t.ruleStrong, 'stroke-width': 0.8 }));
        root.append(mk('text', { x: colX, y: o.ty, 'font-size': fs - 1, fill: t.ink, 'font-weight': 600, ...halo }, lab));
        root.append(mk('circle', { cx: xs(o.p.x), cy: ys(o.p.y), r: 4, fill: 'none', stroke: t.ink, 'stroke-width': 1.2 }));
      });
    }

    // hover
    const hov = pts.filter((p) => !sel || p.k === sel);
    const delaunay = d3.Delaunay.from(hov, (p) => xs(p.x), (p) => ys(p.y));
    const ring = mk('circle', { r: 5, fill: 'none', stroke: t.ink, 'stroke-width': 1.5, 'pointer-events': 'none', visibility: 'hidden' });
    root.append(ring);
    root.addEventListener('pointermove', (ev) => {
      const b = root.getBoundingClientRect();
      const mx = ev.clientX - b.left; const my = ev.clientY - b.top;
      if (mx < px0 || mx > px0 + pw || my < py0 || my > py0 + ph || !hov.length) { ring.setAttribute('visibility', 'hidden'); tip.hide(); return; }
      const p = hov[delaunay.find(mx, my)];
      if (!p || Math.hypot(xs(p.x) - mx, ys(p.y) - my) > 12) { ring.setAttribute('visibility', 'hidden'); tip.hide(); return; }
      ring.setAttribute('cx', xs(p.x)); ring.setAttribute('cy', ys(p.y)); ring.setAttribute('visibility', 'visible');
      const r = p.r;
      if (posView) {
        showTip([
          `${residueLabel(r)}${numberingLabel(r) ? ` (${numberingLabel(r)})` : ''}`,
          { text: `${r.segment || 'segment n/a'} · ${r.n} missense variants`, bold: false, muted: true },
          { text: `Mean z: surface ${fmt(r.surf)}, cAMP ${fmt(r.cre)}, abundance ${fmt(r.abu)}`, bold: false },
          { text: LABEL[p.k], bold: false, muted: true },
        ], ev);
      } else {
        const id = `${r.wildtype}${r.position}${r.type === 'deletion' ? 'Δ' : r.mutation}`;
        showTip([
          `${id}${r.type === 'synonymous' ? ' (synonymous)' : r.type === 'deletion' ? ' (deletion)' : ''}`,
          { text: `z: surface ${fmt(r.surface_z)}, cAMP ${fmt(r.cre_z)}, abundance ${fmt(r.abundance_z)}`, bold: false },
          { text: `Effect ± SE: surface ${fmt(r.surface_eff)} ± ${fmt(r.surface_se)}, cAMP ${fmt(r.cre_eff)} ± ${fmt(r.cre_se)}`, bold: false, muted: true },
          { text: LABEL[p.k], bold: false, muted: true },
        ], ev);
      }
    });
    root.addEventListener('pointerleave', () => { ring.setAttribute('visibility', 'hidden'); tip.hide(); });
    slot.replaceChildren(root);
  }

  draw();
  onExportReady({ kind: 'svg', element: el });
  return {
    reset() { state.view = 'variants'; state.sel = null; levels?.setValue(state.view); draw(); },
    destroy() { tip.destroy(); },
  };
}
