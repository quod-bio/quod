// Fig. 2c re-expressed (a position x substitution heatmap per assay, drawn on a 2D canvas and placed in the SVG),
// with Fig. 2b (effect distributions) as a side panel when there is room. Unobserved cells are amber, never zero.
export const meta = {
  id: "mutational-landscape",
  title: "The mutational landscape of GPR161",
  subtitle: "Every position (across) and amino-acid substitution (down) of GPR161, scored for whole-cell abundance, surface expression and cAMP signalling. Rose is loss and blue is gain; amber cells, where shown, are variants that were not observed.",
  caption: "Loss is concentrated in the transmembrane helices, while the loops and the two ends are relatively unconstrained.",
  source: "Fig. 2b–c",
  kind: "svg",
  inputs: {"tables": ["gpr161_variants", "gpr161_positions"], "files": []},
};

// Fig. 2b-c order: follows biogenesis to signalling (abundance, surface, cAMP).
const ASSAYS = [
  { key: 'abundance', eff: 'abundance_eff', se: 'abundance_se', z: 'abundance_z', pos: 'abu', label: 'Whole-cell abundance', short: 'Abundance' },
  { key: 'surface', eff: 'surface_eff', se: 'surface_se', z: 'surface_z', pos: 'surf', label: 'Surface expression', short: 'Surface' },
  { key: 'cre', eff: 'cre_eff', se: 'cre_se', z: 'cre_z', pos: 'cre', label: 'cAMP signalling', short: 'cAMP' },
];

/** The authors' row order for Fig. 2c: charged, polar, special, hydrophobic; then the deletion row. */
const AA_ORDER = 'DEKRHNQSTGPAVILMFYWC'.split('');
const ROWS = [...AA_ORDER, 'del0'];
const ROW_LABEL = (m) => (m === 'del0' ? 'Δ' : m);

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
    cls: { cre: t.accent3, destab: c1, traff: c3, surf: c0, creAbu: t.ink, wt: t.ruleStrong },
    loss: t.accent3,
    gain: t.cobalt,
    mid: t.surface,
    missing: t.warm,
  };
}

/** Linear blend of two token colours, u in [0, 1]. */
function mix(a, b, u) {
  // A theme token (six-digit hex) or the 'rgb(r,g,b)' an earlier mix returned.
  const rgb = (c) => {
    if (c.startsWith('rgb')) return c.slice(c.indexOf('(') + 1, -1).split(',').map(Number);
    const n = parseInt(c.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const A = rgb(a); const B = rgb(b);
  const k = Math.max(0, Math.min(1, u));
  return `rgb(${A.map((x, i) => Math.round(x + (B[i] - x) * k)).join(',')})`;
}

/** Diverging effect colour: negative = loss (rose), positive = gain (cobalt), zero = surface; saturates at +/-lim. */
function effectColour(v, lim, pal) {
  if (v == null || Number.isNaN(v)) return pal.missing;
  return v < 0 ? mix(pal.mid, pal.loss, Math.min(1, -v / lim)) : mix(pal.mid, pal.gain, Math.min(1, v / lim) * 0.85);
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

/** Segment runs along the sequence: [{ segment, start, end }] from gpr161_positions. */
function segmentRuns(rows) {
  const runs = [];
  for (const r of rows) {
    const s = r.segment || '';
    const last = runs[runs.length - 1];
    if (last && last.segment === s) last.end = r.position;
    else runs.push({ segment: s, start: r.position, end: r.position });
  }
  return runs;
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

const LIM = 1.2; // colour saturation in effect units, as the authors' maps

export default async function render({ root: el, data, theme, width, height, compact: narrow, embed, pixelRatio, d3, kit, onExportReady }) {
  const t = theme.tokens;
  const mk = kit.svg;
  const ctx = { width, height, embed, pixelRatio };
  measureFont = t.font;
  const pal = storyPalette(theme);
  const variants = data.tables.gpr161_variants ?? [];
  const pidx = positionIndex(data);
  const positions = pidx.rows;
  const runs = segmentRuns(positions);
  const pMin = positions[0].position; const pMax = positions[positions.length - 1].position;
  const nPos = pMax - pMin + 1;
  const byKey = new Map(variants.map((r) => [`${r.position}|${r.mutation}`, r]));
  const rowIndex = new Map(ROWS.map((m, i) => [m, i]));

  const state = { assay: 'all' };
  const slot = document.createElement('div');
  el.replaceChildren();
  let controlsH = 0;
  let assayControl = null;
  if (!ctx.embed) {
    const bar = kit.ui.controlBar(el, { hint: narrow ? '' : 'Hover a cell for the variant’s three scores.', compact: narrow });
    assayControl = kit.ui.segmented(bar.controlsEl, {
      label: 'Assay',
      options: [{ value: 'all', label: 'All three' }, ...ASSAYS.map((a) => ({ value: a.key, label: a.short }))],
      value: state.assay,
      onChange: (v) => { state.assay = v; draw(); },
    });
    controlsH = Math.ceil(bar.el.getBoundingClientRect().height);
  }
  el.append(slot);
  const tip = kit.tooltip(el, theme);
  const showTip = (lines, ev) => tip.show(ev, lines.map((l) => (typeof l === 'string' ? l : l.text)));

  const canvases = new Map();
  function heatCanvas(assay) {
    const key = assay.key;
    if (canvases.has(key)) return canvases.get(key);
    const S = 4;
    const c = document.createElement('canvas');
    c.width = nPos * S; c.height = ROWS.length * S;
    const g = c.getContext('2d');
    ROWS.forEach((m, j) => {
      for (let p = pMin; p <= pMax; p++) {
        const r = byKey.get(`${p}|${m}`);
        g.fillStyle = r ? effectColour(r[assay.eff], LIM, pal) : pal.missing;
        g.fillRect((p - pMin) * S, j * S, S, S);
      }
    });
    const url = c.toDataURL('image/png');
    canvases.set(key, url);
    return url;
  }

  function kde(vals, xs0, bw) {
    return xs0.map((x) => d3.sum(vals, (v) => Math.exp(-0.5 * ((x - v) / bw) ** 2)) / (vals.length * bw * Math.sqrt(2 * Math.PI)));
  }

  function draw() {
    const W = Math.max(240, ctx.width);
    const H = Math.max(180, ctx.height - controlsH);
    const compact = W < 640;
    const fs = compact ? 11.5 : 13;
    const root = createSvgRoot(mk, W, H, t);
    const showDens = W >= 900;
    const densW = showDens ? 150 : 0;
    const mL = compact ? 36 : 40; const mR = 12 + densW;
    const px0 = mL; const pw = W - mL - mR;
    const xs = d3.scaleLinear([pMin - 0.5, pMax + 0.5], [px0, px0 + pw]);

    // ---- legend row: colour bar, missing swatch
    const gid = `q4grad-${Math.random().toString(36).slice(2, 7)}`;
    const defs = mk('defs');
    const grad = mk('linearGradient', { id: gid, x1: 0, x2: 1, y1: 0, y2: 0 });
    for (const [o, c] of [[0, pal.loss], [0.5, pal.mid], [1, pal.gain]]) grad.append(mk('stop', { offset: o, 'stop-color': c }));
    defs.append(grad); root.append(defs);
    let y = 6;
    const barW = compact ? 90 : 130;
    const lw = textWidth(`−${LIM} loss`, fs - 1) + 6;
    root.append(mk('text', { x: px0, y: y + 9, 'font-size': fs - 1, fill: t.muted }, `−${LIM} loss`));
    root.append(mk('rect', { x: px0 + lw, y: y + 1, width: barW, height: 10, rx: 2, fill: `url(#${gid})`, stroke: t.rule }));
    root.append(mk('text', { x: px0 + lw + barW / 2, y: y + 9.5, 'text-anchor': 'middle', 'font-size': 8, fill: t.ink, stroke: t.bg, 'stroke-width': 2, 'paint-order': 'stroke' }, '0'));
    root.append(mk('text', { x: px0 + lw + barW + 5, y: y + 9, 'font-size': fs - 1, fill: t.muted }, `+${LIM} gain`));
    const mx = px0 + lw + barW + 5 + textWidth(`+${LIM} gain`, fs - 1) + 22;
    root.append(mk('rect', { x: mx, y: y + 1, width: 10, height: 10, rx: 2, fill: pal.missing }));
    root.append(mk('text', { x: mx + 15, y: y + 9, 'font-size': fs - 1, fill: t.muted }, 'not observed'));
    y += 20;

    // ---- the ten cAMP-specific positions (Fig. 3/4) and the segment track
    const lf = compact ? 9.5 : 11; // residue-name label size
    const zoneH = compact ? 44 : 52;
    const trackH = compact ? 13 : 16;
    const trackY = y + zoneH;
    const tenXs = pidx.ten.map((r) => ({ r, x: xs(r.position) })).sort((a, b) => a.x - b.x);
    // dodge the labels sideways so neighbouring names never overlap
    const sp = lf + 2;
    tenXs.forEach((d, i) => { d.lx = i ? Math.max(d.x, tenXs[i - 1].lx + sp) : d.x; });
    for (let i = tenXs.length - 1; i >= 0; i--) {
      const lim = i === tenXs.length - 1 ? px0 + pw - 2 : tenXs[i + 1].lx - sp;
      if (tenXs[i].lx > lim) tenXs[i].lx = lim;
    }
    for (const d of tenXs) {
      root.append(mk('rect', { x: d.x - 1.25, y: trackY - 9, width: 2.5, height: 9 + trackH, fill: pal.cls.cre }));
      root.append(mk('path', { d: `M${d.x} ${trackY - 9}L${d.lx} ${trackY - 14}`, stroke: pal.cls.cre, 'stroke-width': 1, fill: 'none' }));
      root.append(mk('text', { transform: `translate(${(d.lx + lf * 0.35).toFixed(1)} ${trackY - 16}) rotate(-90)`, 'font-size': lf, 'font-weight': 700, fill: pal.cls.cre }, residueLabel(d.r)));
    }
    root.append(mk('text', { x: px0 + pw, y: y + lf, 'text-anchor': 'end', 'font-size': lf, 'font-weight': 700, fill: pal.cls.cre }, compact ? '10 cAMP-specific' : 'the ten cAMP-specific positions'));
    y = trackY;
    const segTexts = [];
    runs.forEach((rn, i) => {
      const x0 = xs(rn.start - 0.5); const x1 = xs(rn.end + 0.5);
      const helix = /^TM\d|^H8$/.test(rn.segment);
      root.append(mk('rect', { x: x0, y, width: Math.max(0.5, x1 - x0 - 0.6), height: trackH, fill: helix ? t.ruleStrong : t.rule, opacity: helix ? 1 : 0.7 }));
      const segLab = [rn.segment, /^TM\d$/.test(rn.segment) ? rn.segment.slice(2) : null].find((l) => l && x1 - x0 > textWidth(l, fs - 2, 400) + 4);
      if (segLab) segTexts.push(mk('text', { x: (x0 + x1) / 2, y: y + trackH - 3.5, 'text-anchor': 'middle', 'font-size': fs - 2, fill: t.ink, stroke: helix ? t.ruleStrong : t.bg, 'stroke-width': 2.5, 'paint-order': 'stroke' }, segLab));
    });
    // re-draw the ten markers across the track so they stay on top of it
    for (const d of tenXs) root.append(mk('rect', { x: d.x - 1.25, y, width: 2.5, height: trackH, fill: pal.cls.cre }));
    for (const tx of segTexts) root.append(tx);
    y += trackH + 8;
    const bandTop = y;
    const colW = pw / nPos;
    const band = (y0, h) => {
      for (const d of tenXs) {
        const cx = d.x;
        if (colW >= 3) {
          root.append(mk('rect', { x: cx - colW / 2, y: y0, width: colW, height: h, fill: 'none', stroke: t.ink, 'stroke-width': 1, opacity: 0.8 }));
        } else {
          root.append(mk('line', { x1: cx, x2: cx, y1: y0, y2: y0 + h, stroke: t.ink, 'stroke-width': 1.4, opacity: 0.8 }));
        }
      }
    };
    const axisH = compact ? 48 : 40;
    const availH = H - y - axisH;

    const axis = (yy) => {
      const ticks = [pMin, ...d3.range(100, pMax - (compact ? 60 : 20), 100), pMax];
      for (const v of ticks) {
        root.append(mk('line', { x1: xs(v), x2: xs(v), y1: yy, y2: yy + 4, stroke: t.ruleStrong }));
        root.append(mk('text', { x: xs(v), y: yy + 17, 'text-anchor': v === pMin ? 'start' : v === pMax ? 'end' : 'middle', 'font-size': fs - 0.5, fill: t.muted }, String(v)));
      }
      root.append(mk('text', { x: px0 + pw / 2, y: yy + (compact ? 33 : 35), 'text-anchor': 'middle', 'font-size': fs, 'font-weight': 500, fill: t.muted }, 'Position in GPR161 (residues 2–529)'));
    };

    const hoverCells = [];
    // ---- heatmaps
    const assays = state.assay === 'all' ? ASSAYS : ASSAYS.filter((a) => a.key === state.assay);
    const gap = 10; const nA = assays.length;
    const blockH = (availH - gap * (nA - 1)) / nA;
    const mapH = blockH - 14; const rh = mapH / ROWS.length;
    assays.forEach((a, ai) => {
      const y0 = y + ai * (blockH + gap) + 14;
      root.append(mk('text', { x: px0, y: y0 - 4, 'font-size': fs, 'font-weight': 600, fill: t.ink }, a.label));
      const img = mk('image', { x: px0, y: y0, width: pw, height: mapH, preserveAspectRatio: 'none', href: heatCanvas(a) });
      img.setAttribute('image-rendering', 'auto');
      root.append(img);
      root.append(mk('rect', { x: px0, y: y0, width: pw, height: mapH, fill: 'none', stroke: t.rule }));
      const letterFs = Math.min(11, rh - 1);
      ROWS.forEach((m, j) => {
        if (letterFs >= 6.2) root.append(mk('text', { x: px0 - 5, y: y0 + (j + 0.5) * rh + letterFs * 0.35, 'text-anchor': 'end', 'font-size': letterFs, fill: t.muted }, ROW_LABEL(m)));
      });
      band(y0, mapH);
      hoverCells.push({ y0, h: mapH, rh, a });

      // Fig. 2b: effect distributions
      if (showDens) {
        const dx0 = px0 + pw + 38; const dw = densW - 50;
        const vals = (ty) => variants.filter((r) => r.type === ty).map((r) => r[a.eff]);
        const ext = d3.extent(variants, (r) => r[a.eff]);
        const grid = d3.range(ext[0] - 0.1, ext[1] + 0.1, 0.03);
        const curves = [['missense', pal.gain, 1], ['synonymous', t.muted, 1], ['deletion', pal.loss, 1]].map(([ty, col]) => ({ ty, col, d: kde(vals(ty), grid, 0.07) }));
        const dmax = d3.max(curves, (c) => d3.max(c.d));
        const dys = d3.scaleLinear([ext[0] - 0.1, ext[1] + 0.1], [y0 + mapH, y0]);
        const dxs = d3.scaleLinear([0, dmax], [dx0, dx0 + dw]);
        root.append(mk('line', { x1: dx0, x2: dx0, y1: y0, y2: y0 + mapH, stroke: t.rule }));
        root.append(mk('line', { x1: dx0, x2: dx0 + dw, y1: dys(0), y2: dys(0), stroke: t.rule, 'stroke-dasharray': '2 3' }));
        for (const c of curves) {
          const line = d3.line().x((d, i) => dxs(d)).y((d, i) => dys(grid[i]))(c.d);
          root.append(mk('path', { d: line, fill: 'none', stroke: c.col, 'stroke-width': 1.4, opacity: c.ty === 'missense' ? 1 : 0.85 }));
        }
        root.append(mk('text', { transform: `translate(${dx0 - 30} ${y0 + mapH / 2}) rotate(-90)`, 'text-anchor': 'middle', 'font-size': fs - 2, fill: t.muted }, 'effect (up = gain)'));
        for (const v of d3.ticks(ext[0], ext[1], 4)) {
          if (dys(v) < y0 + 2 || dys(v) > y0 + mapH - 2) continue;
          root.append(mk('line', { x1: dx0 - 3, x2: dx0, y1: dys(v), y2: dys(v), stroke: t.ruleStrong }));
          root.append(mk('text', { x: dx0 - 5, y: dys(v) + 3, 'text-anchor': 'end', 'font-size': fs - 3, fill: t.muted }, `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}`));
        }
        if (ai === 0) {
          root.append(mk('text', { x: dx0, y: y0 - 4, 'font-size': fs - 1, 'font-weight': 600, fill: t.ink }, 'Fig. 2b: effects'));
          curves.forEach((c, i) => {
            root.append(mk('line', { x1: dx0 + dw - 60, x2: dx0 + dw - 48, y1: y0 + mapH - 30 + i * 13, y2: y0 + mapH - 30 + i * 13, stroke: c.col, 'stroke-width': 2 }));
            root.append(mk('text', { x: dx0 + dw - 44, y: y0 + mapH - 27 + i * 13, 'font-size': fs - 2, fill: t.muted }, c.ty));
          });
        }
      }
    });
  axis(y + availH + 4);

    // ---- hover
    const hl = mk('rect', { fill: 'none', stroke: t.ink, 'stroke-width': 1.4, 'pointer-events': 'none', visibility: 'hidden' });
    root.append(hl);
    root.addEventListener('pointermove', (ev) => {
      const b = root.getBoundingClientRect();
      const mxp = ev.clientX - b.left; const myp = ev.clientY - b.top;
      const blk = hoverCells.find((c) => myp >= c.y0 && myp <= c.y0 + c.h);
      if (!blk || mxp < px0 || mxp > px0 + pw) { hl.setAttribute('visibility', 'hidden'); tip.hide(); return; }
      const p = Math.max(pMin, Math.min(pMax, Math.round(xs.invert(mxp))));
      const pr = pidx.byPos.get(p);
      const j = Math.max(0, Math.min(ROWS.length - 1, Math.floor((myp - blk.y0) / blk.rh)));
      const m = ROWS[j];
      const r = byKey.get(`${p}|${m}`);
      hl.setAttribute('x', xs(p - 0.5)); hl.setAttribute('y', blk.y0 + j * blk.rh);
      hl.setAttribute('width', Math.max(2, xs(p + 0.5) - xs(p - 0.5))); hl.setAttribute('height', blk.rh); hl.setAttribute('visibility', 'visible');
      const name = `${pr.wt}${p}${m === 'del0' ? 'Δ' : m}`;
      if (!r) { showTip([name, { text: 'Not observed (a gap, not zero)', bold: false, muted: true }], ev); return; }
      showTip([
        `${name}${r.type === 'synonymous' ? ' (synonymous)' : r.type === 'deletion' ? ' (deletion)' : ''}${pr.segment ? ` · ${pr.segment}` : ''}`,
        ...ASSAYS.map((a) => ({ text: `${a.short}: effect ${fmt(r[a.eff])} ± ${fmt(r[a.se])} (z ${fmt(r[a.z])})`, bold: false })),
        { text: CLASS_LABEL[classKey(r)], bold: false, muted: true },
      ], ev);
    });
    root.addEventListener('pointerleave', () => { hl.setAttribute('visibility', 'hidden'); tip.hide(); });
    slot.replaceChildren(root);
  }

  draw();
  onExportReady({ kind: 'svg', element: el });
  return {
    reset() { state.assay = 'all'; assayControl?.setValue(state.assay); draw(); },
    destroy() { tip.destroy(); },
  };
}
