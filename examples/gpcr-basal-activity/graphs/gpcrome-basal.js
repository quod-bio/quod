// Fig. 1b re-expressed, with Fig. 1c as the hover card and Fig. 1d as the side rail (shown when there is room).
// 901 receptor constructs scored on both sort days, in rank order, coloured by G protein coupling.
export const meta = {
  id: "gpcrome-basal",
  title: "Basal activity across human GPCRs, on one scale",
  subtitle: "Each dot is one of 901 human G protein-coupled receptor (GPCR) constructs, ranked by how strongly it switches on a cyclic AMP (cAMP) reporter with no ligand added. Dot colour is the G protein the receptor couples to.",
  caption: "All of the top 30 receptors (left of the dashed line) are Gs-coupled, and 23 of them have previous reports of ligand-independent activity. Olfactory receptors, 360 of the 727 ranked canonical constructs, score lowest.",
  source: "Fig. 1b–d",
  kind: "svg",
  inputs: {"tables": ["gpcrome_basal"], "files": []},
};

const COUPLING_GROUPS = ['gs', 'gi', 'gq', 'golf', 'other'];
const COUPLING_LABEL = Object.freeze({
  gs: 'Gs-coupled',
  gi: 'Gi',
  gq: 'Gq',
  golf: 'Golf (olfactory)',
  other: 'Other / unassigned',
});
const GS_CLASSES = new Set(['Gs only', 'Gs + other', 'Gs secondary']);

/** Group an exact `coupling` class into one of the five display groups. */
function couplingGroup(coupling) {
  if (GS_CLASSES.has(coupling)) return 'gs';
  if (coupling === 'Gi') return 'gi';
  if (coupling === 'Gq') return 'gq';
  if (coupling === 'Golf') return 'golf';
  return 'other';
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

const fmt = (v, d = 2) => (v == null || Number.isNaN(Number(v)) ? 'n/a' : Number(v).toFixed(d));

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

// Simplified legend: five coupling buckets (see couplingGroup in story.js) plus alternative isoforms.
const LEGEND_LABEL = { gs: 'Gs', gi: 'Gi', gq: 'Gq', golf: 'Golf', other: 'Other' };
const MIN_CHARS = 3;

const PRIOR = new Set(['established', 'reported']);

export default async function render({ root: el, data, theme, width, height, compact: narrow, embed, pixelRatio, d3, kit, onExportReady }) {
  const t = theme.tokens;
  const mk = kit.svg;
  const ctx = { width, height, embed, pixelRatio };
  measureFont = t.font;
  const pal = storyPalette(theme);
  const all = (data.tables.gpcrome_basal ?? []).filter((r) => r.n_replicates === 2 && r.basal_camp_score != null);
  all.sort((a, b) => b.basal_camp_score - a.basal_camp_score);
  all.forEach((r, i) => { r.__rank = i + 1; r.__group = couplingGroup(r.coupling); });
  const N = all.length;
  const canonical = all.filter((r) => r.canonical_rank != null);
  const median = d3.median(all, (r) => r.basal_camp_score);
  const topN = 5;
  const labelled = canonical.filter((r) => r.canonical_rank <= topN).sort((a, b) => a.__rank - b.__rank);
  const top30x = d3.max(canonical.filter((r) => r.canonical_rank <= 30), (r) => r.__rank);

  // Fig. 1d rail: median by exact coupling class, canonical constructs
  const byClass = d3.rollups(canonical.filter((r) => r.coupling), (v) => ({ med: d3.median(v, (r) => r.basal_camp_score), n: v.length }), (r) => r.coupling)
    .map(([k, v]) => ({ k, ...v, group: couplingGroup(k) })).sort((a, b) => b.med - a.med);

  const state = { sel: null, query: '', exact: false };
  const slot = document.createElement('div');
  el.replaceChildren();
  let controlsH = 0;
  let clearSearch = () => {};
  if (!ctx.embed) {
    const bar = kit.ui.controlBar(el, { hint: 'Click a legend entry to isolate a coupling group.', compact: narrow });
    const search = kit.ui.search(bar.controlsEl, {
      placeholder: narrow ? 'Find a receptor' : 'Find a receptor, e.g. GPR161',
      options: [...new Set(all.map((r) => r.symbol))].sort().map((v) => ({ value: v, label: v })),
      minChars: MIN_CHARS,
      onSelect: (v) => { state.query = v; state.exact = true; draw(); },
    });
    // Matches are also ringed while typing, before one is picked from the list.
    search.el.querySelector('input').addEventListener('input', (event) => {
      const v = event.target.value.trim();
      state.query = v.length >= MIN_CHARS ? v : '';
      state.exact = false;
      draw();
    });
    clearSearch = () => search.clear();
    controlsH = Math.ceil(bar.el.getBoundingClientRect().height);
  }
  el.append(slot);
  const tip = kit.tooltip(el, theme);
  const showTip = (lines, ev) => tip.show(ev, lines.map((l) => (typeof l === 'string' ? l : l.text)));

  function draw() {
    const W = Math.max(240, ctx.width);
    const H = Math.max(180, ctx.height - controlsH);
    const compact = W < 640;
    const showRail = W >= 860;
    const railW = showRail ? 250 : 0;
    const fs = compact ? 11 : 12.5;
    const root = createSvgRoot(mk, W, H, t);
    const plotR = W - (showRail ? 16 : 14) - railW;
    const entries = COUPLING_GROUPS.map((k) => ({ k, label: LEGEND_LABEL[k] }));
    entries.push({ k: '_alt', label: 'Alternative isoform' });
    const lgX0 = compact ? 8 : 58;
    let lgx = lgX0; let lgy = 16; const rowH = 22;
    for (const e of entries) {
      e.text = e.label;
      e.w = textWidth(e.text, fs, 600) + 34;
      if (lgx + e.w > plotR && lgx > lgX0) { lgx = lgX0; lgy += rowH; }
      e.x = lgx; e.y = lgy; lgx += e.w;
    }
    const m = { l: compact ? 44 : 58, r: showRail ? 16 : 14, t: lgy + 24 + (compact ? 12 : 12), b: compact ? 46 : 52 };
    const px0 = m.l; const py0 = m.t; const pw = plotR - m.l; const ph = H - m.t - m.b;
    const xs = d3.scaleLinear([1, N], [px0 + 4, px0 + pw - 2]);
    const ys = d3.scaleLinear([0, 1.0], [py0 + ph, py0]);

    // ---- grid and axes
    const g = mk('g');
    for (const v of [0, 0.2, 0.4, 0.6, 0.8, 1.0]) {
      g.append(mk('line', { x1: px0, x2: px0 + pw, y1: ys(v), y2: ys(v), stroke: t.rule, 'stroke-width': 1 }));
      g.append(mk('text', { x: px0 - 8, y: ys(v) + 4, 'text-anchor': 'end', 'font-size': fs - 1, fill: t.muted }, v.toFixed(1)));
    }
    g.append(mk('line', { x1: px0, x2: px0 + pw, y1: ys(0), y2: ys(0), stroke: t.ruleStrong }));
    const xt = compact ? [1, 300, 600, 901] : [1, 200, 400, 600, 800, 901];
    for (const v of xt) {
      if (v > N) continue;
      g.append(mk('line', { x1: xs(v), x2: xs(v), y1: ys(0), y2: ys(0) + 4, stroke: t.ruleStrong }));
      g.append(mk('text', { x: xs(v), y: ys(0) + 17, 'text-anchor': v === 1 ? 'start' : v === N ? 'end' : 'middle', 'font-size': fs - 1, fill: t.muted }, String(v)));
    }
    g.append(mk('text', { x: px0 + pw / 2, y: H - 8, 'text-anchor': 'middle', 'font-size': fs, 'font-weight': 500, fill: t.muted },
      compact ? 'Constructs, ranked by score' : 'Receptor constructs, ranked by basal cAMP score (1 = highest)'));
    g.append(compact
      ? mk('text', { x: 4, y: py0 - 8, 'font-size': fs, 'font-weight': 500, fill: t.muted }, 'Basal cAMP score (0–1)')
      : mk('text', { transform: `translate(14 ${py0 + ph / 2}) rotate(-90)`, 'text-anchor': 'middle', 'font-size': fs, 'font-weight': 500, fill: t.muted }, 'Basal cAMP score (0–1)'));
    root.append(g);

    // ---- median line
    root.append(mk('line', { x1: px0, x2: px0 + pw, y1: ys(median), y2: ys(median), stroke: t.muted, 'stroke-dasharray': '4 4', 'stroke-width': 1 }));
    root.append(mk('text', { x: px0 + pw - 2, y: ys(median) - 5, 'text-anchor': 'end', 'font-size': fs - 1, fill: t.muted }, `median of all constructs ${fmt(median, 2)}`));

    // ---- top-30 marker (Fig. 1c)
    if (top30x) {
      const x30 = xs(top30x) + 3;
      root.append(mk('line', { x1: x30, x2: x30, y1: ys(0.04), y2: ys(0.7), stroke: t.ruleStrong, 'stroke-dasharray': '3 3' }));
    }

    // ---- points
    const sel = state.sel;
    const visible = (r) => !sel || r.__group === sel;
    const R = compact ? 2.1 : 2.6;
    const dotsFilled = mk('g'); const dotsHollow = mk('g');
    for (const r of all) {
      const col = pal.coupling[r.__group];
      const on = visible(r);
      const alt = r.isoform !== 'canonical';
      const c = mk('circle', {
        cx: xs(r.__rank), cy: ys(r.basal_camp_score), r: alt ? R - 0.3 : R,
        fill: alt ? 'none' : col, stroke: alt ? col : t.bg, 'stroke-width': alt ? 1.2 : 0.5,
        'fill-opacity': on ? 0.92 : 0.07, 'stroke-opacity': on ? (alt ? 0.95 : 0.6) : 0.07,
      });
      (alt ? dotsHollow : dotsFilled).append(c);
    }
    root.append(dotsFilled, dotsHollow);

    // ---- top labels with short leaders, stacked just right of the steep start of the curve
    const lineH = compact ? 13 : 15;
    const lbx = xs(Math.round(N * (compact ? 0.1 : 0.05))) + 14;
    const ly0 = ys(0.985) + 4;
    labelled.forEach((r, i) => {
      const x = xs(r.__rank); const y = ys(r.basal_camp_score);
      const ly = ly0 + i * lineH;
      const isGpr161 = r.symbol === 'GPR161';
      root.append(mk('line', { x1: x + 3, y1: y, x2: lbx - 3, y2: ly - 4, stroke: t.ruleStrong, 'stroke-width': 0.8, opacity: visible(r) ? 1 : 0.2 }));
      root.append(mk('text', {
        x: lbx, y: ly, 'text-anchor': 'start', 'font-size': fs - 1, fill: t.ink, 'font-weight': isGpr161 ? 800 : 500, 'text-decoration': isGpr161 ? 'underline' : 'none', opacity: visible(r) ? 1 : 0.25,
      }, `${r.symbol}`));
    });

    // ---- search pins
    const q = state.query.toLowerCase();
    const pins = q ? all.filter((r) => r.symbol.toLowerCase() === q || (!state.exact && r.symbol.toLowerCase().startsWith(q))).slice(0, 8) : [];
    pins.forEach((r, i) => {
      const x = xs(r.__rank); const y = ys(r.basal_camp_score);
      root.append(mk('circle', { cx: x, cy: y, r: R + 4, fill: 'none', stroke: t.ink, 'stroke-width': 1.8 }));
      const side = x > px0 + pw * 0.6 ? -1 : 1;
      const label = `${r.symbol}${r.isoform === 'canonical' ? '' : ' (isoform)'}: ${fmt(r.basal_camp_score, 2)}, rank ${r.__rank}`;
      const ty = Math.min(py0 + ph - 4, Math.max(py0 + 12, y + 18 + i * 14));
      const bg = mk('text', { x: x + side * 8, y: ty, 'text-anchor': side > 0 ? 'start' : 'end', 'font-size': fs - 1, 'font-weight': 600, fill: t.ink, stroke: t.bg, 'stroke-width': 3, 'paint-order': 'stroke' }, label);
      root.append(bg);
    });

    // ---- legend (clickable chips when interactive)
    for (const e of entries) {
      const grp = mk('g', { transform: `translate(${e.x} ${e.y})` });
      if (e.k === '_alt') grp.append(mk('circle', { cx: 6, cy: 0, r: 4, fill: 'none', stroke: t.muted, 'stroke-width': 1.4 }));
      else grp.append(mk('circle', { cx: 6, cy: 0, r: 4.5, fill: pal.coupling[e.k], opacity: !sel || sel === e.k ? 1 : 0.3 }));
      grp.append(mk('text', { x: 16, y: 4, 'font-size': fs, fill: !sel || sel === e.k || e.k === '_alt' ? t.ink : t.muted, 'font-weight': sel === e.k ? 700 : 500 }, e.text));
      if (!ctx.embed && e.k !== '_alt') {
        const hit = mk('rect', { x: -4, y: -12, width: e.w - 6, height: 22, fill: 'transparent', style: 'cursor:pointer' });
        hit.setAttribute('role', 'button'); hit.setAttribute('tabindex', '0');
        hit.setAttribute('aria-label', `Isolate ${e.label}`);
        const toggle = () => { state.sel = state.sel === e.k ? null : e.k; draw(); };
        hit.addEventListener('click', toggle);
        hit.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(); } });
        grp.append(hit);
      }
      root.append(grp);
    }

    // ---- Fig. 1d rail: median score by coupling class
    if (showRail) {
      const rx = plotR + 34; const rw = railW - 90; let ry = py0 + 4;
      root.append(mk('text', { x: rx, y: ry, 'font-size': fs, 'font-weight': 600, fill: t.ink }, 'Median score by coupling class'));
      root.append(mk('text', { x: rx, y: ry + 15, 'font-size': fs - 2, fill: t.muted }, 'canonical receptors, number in brackets'));
      ry += 30;
      const rs = d3.scaleLinear([0, 1], [0, rw]);
      const rh = Math.min(26, (ph - 40) / byClass.length);
      byClass.forEach((c, i) => {
        const y = ry + i * rh;
        const on = !sel || sel === c.group;
        root.append(mk('text', { x: rx, y: y + rh * 0.62 - 3, 'font-size': fs - 1.5, fill: t.ink, opacity: on ? 1 : 0.35 }, `${c.k} (${c.n})`));
        root.append(mk('rect', { x: rx, y: y + rh * 0.62, width: Math.max(1, rs(c.med)), height: 5, rx: 2.5, fill: pal.coupling[c.group], opacity: on ? 0.95 : 0.2 }));
        root.append(mk('text', { x: rx + rw + 26, y: y + rh * 0.62 + 5, 'text-anchor': 'end', 'font-size': fs - 1.5, fill: t.muted }, fmt(c.med, 2)));
      });
    }

    // ---- hover (Fig. 1c details)
    const pts = all.filter(visible);
    const delaunay = d3.Delaunay.from(pts, (r) => xs(r.__rank), (r) => ys(r.basal_camp_score));
    const ring = mk('circle', { r: R + 3, fill: 'none', stroke: t.ink, 'stroke-width': 1.5, 'pointer-events': 'none', visibility: 'hidden' });
    root.append(ring);
    root.addEventListener('pointermove', (ev) => {
      const b = root.getBoundingClientRect();
      const mx = ev.clientX - b.left; const my = ev.clientY - b.top;
      const i = delaunay.find(mx, my);
      const r = pts[i];
      if (!r || Math.hypot(xs(r.__rank) - mx, ys(r.basal_camp_score) - my) > 14) { ring.setAttribute('visibility', 'hidden'); tip.hide(); return; }
      ring.setAttribute('cx', xs(r.__rank)); ring.setAttribute('cy', ys(r.basal_camp_score)); ring.setAttribute('visibility', 'visible');
      const lines = [r.symbol + (r.isoform === 'canonical' ? '' : ' (alternative isoform)')];
      lines.push({ text: `Score ${fmt(r.basal_camp_score, 3)}${r.basal_camp_score_sd != null ? ` ± ${fmt(r.basal_camp_score_sd, 3)} (SD)` : ''}`, bold: false });
      lines.push({ text: `Rank ${r.__rank} of ${N}${r.canonical_rank != null ? ` · canonical rank ${r.canonical_rank}` : ''}`, bold: false });
      lines.push({ text: `Coupling: ${r.coupling ?? 'not annotated'}`, bold: false });
      if (r.ligand_family && r.ligand_family !== 'n/a (non-class-A)') lines.push({ text: `Ligand family: ${r.ligand_family}`, bold: false, muted: true });
      const flags = [r.orphan_curated && 'orphan', r.agonist_in_situ && 'possible agonist made in situ'].filter(Boolean);
      if (flags.length) lines.push({ text: flags.join(' · '), bold: false, muted: true });
      if (r.prior_constitutive_evidence) {
        lines.push({ text: `Prior reports of ligand-independent activity: ${r.prior_constitutive_evidence}${r.prior_evidence_source ? ` (${r.prior_evidence_source})` : ''}`, bold: false, muted: !PRIOR.has(r.prior_constitutive_evidence) });
      }
      showTip(lines, ev);
    });
    root.addEventListener('pointerleave', () => { ring.setAttribute('visibility', 'hidden'); tip.hide(); });
    slot.replaceChildren(root);
  }

  draw();
  onExportReady({ kind: 'svg', element: el });
  return {
    reset() { state.sel = null; state.query = ''; clearSearch(); draw(); },
    destroy() { tip.destroy(); },
  };
}
