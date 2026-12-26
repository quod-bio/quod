export const meta = {
  id: 'absence-tests',
  title: 'Most apparent gene absences are annotation transfer artifacts',
  subtitle: 'Each square is one implied absence: a gene group and a form that seems to lack it, tested by gene ID and alignment. Right: share of transferred models with no valid open reading frame.',
  caption: 'Of 792 absences implied by cloud (one-form) groups, 91.4% were artifacts and 2.7% supported an absence. Broken transferred models piled up outside the core.',
  source: 'Fig. 1c, 1d',
  kind: 'svg',
  inputs: { tables: ['absence_events', 'orf_by_compartment'], files: [] },
};

const CALLS = ['clustered_elsewhere', 'unannotated_locus', 'paralog_only', 'absent', 'weak'];
const CALL_TEXT = {
  clustered_elsewhere: 'Same gene, clustered elsewhere (artifact)',
  unannotated_locus: 'Sequence present, no usable model (artifact)',
  paralog_only: 'Only a paralog found (supports absence)',
  absent: 'No hit (supports absence)',
  weak: 'Weak hit, below thresholds',
};
const GROUPS = [
  { key: 'artifact', label: 'Transfer or clustering artifact', short: 'Artifact', calls: ['clustered_elsewhere', 'unannotated_locus'] },
  { key: 'supported', label: 'Supports a real absence', short: 'Supported', calls: ['paralog_only', 'absent'] },
  { key: 'weak', label: 'Weak hit', short: 'Weak', calls: ['weak'] },
];
const FORMS = ['all', 'quinquefasciatus', 'pallens', 'molestus', 'pipiens'];
const COMPARTMENTS = ['core', 'shell', 'cloud', 'unassigned'];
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
  const fs = compact ? 11 : 13;
  const events = data.tables.absence_events;
  const orf = data.tables.orf_by_compartment;
  const COLOR = { artifact: theme.categorical[1], supported: theme.categorical[0], weak: T.ruleStrong };
  const state = { compartment: 'cloud', form: 'all' };
  const tip = kit.tooltip(root, theme);

  const wrap = document.createElement('div');
  Object.assign(wrap.style, { width: `${W}px`, height: `${H}px`, overflow: 'hidden', fontFamily: T.font });
  root.appendChild(wrap);

  let controls = null;
  let groupToggle = null;
  let formMenu = null;
  if (!embed) {
    controls = controlBar(wrap, { theme, compact, width: W, height: H, kit, id: meta.id });
    groupToggle = controls.segmented('Gene group type', [['cloud', 'Cloud groups'], ['shell', 'Shell groups']], (value) => { state.compartment = value; draw(); });
    formMenu = controls.dropdown('Lacking form', FORMS.map((f) => [f, f === 'all' ? 'all four' : f]), (value) => { state.form = value; draw(); });
    controls.hint('Hover a cell to inspect that absence; filter by lacking form.');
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
    groupToggle?.sync(state.compartment);
    formMenu?.sync(state.form);
    sh = H - (controls ? controls.height() : 0);
    for (const [k, v] of [['width', W], ['height', sh], ['viewBox', `0 0 ${W} ${sh}`]]) svg.setAttribute(k, v);
    svg.replaceChildren();
    const leftBox = compact ? { x: 0, y: 0, w: W, h: Math.round(sh * 0.6) } : { x: 0, y: 0, w: Math.round(W * 0.58), h: sh };
    const rightBox = compact
      ? { x: 0, y: leftBox.h + 10, w: W, h: sh - leftBox.h - 10 }
      : { x: leftBox.w + 28, y: 0, w: W - leftBox.w - 28, h: sh };
    const grid = drawUnits(leftBox);
    drawOrf(rightBox, compact ? null : grid);
  }

  function drawUnits(box) {
    const g = add(svg, 'g', { transform: `translate(${box.x},${box.y})` });
    const shown = events.filter((e) => e.compartment === state.compartment && (state.form === 'all' || e.absent_from === state.form));
    const sorted = shown.slice().sort((a, b) => CALLS.indexOf(a.call) - CALLS.indexOf(b.call) || a.absent_from.localeCompare(b.absent_from) || a.orthogroup.localeCompare(b.orthogroup));
    const n = sorted.length;
    const who = state.form === 'all' ? '' : `, lacking in ${state.form}`;
    txt(g, 2, fs + 2, `${fmtN(n)} absences implied by ${state.compartment} groups${who}`, { 'font-weight': 600 });

    let y = fs + 12;
    for (const grp of GROUPS) {
      const c = sorted.filter((e) => grp.calls.includes(e.call)).length;
      y += fs + 8;
      add(g, 'rect', { x: 2, y: y - fs + 1, width: fs - 1, height: fs - 1, fill: COLOR[grp.key] });
      txt(g, fs + 9, y, `${grp.label}`);
      txt(g, Math.min(box.w - 4, compact ? box.w - 4 : 390), y, `${fmtN(c)}  (${n ? (100 * c / n).toFixed(1) : '0.0'}%)`, { 'text-anchor': 'end', 'font-variant-numeric': 'tabular-nums', 'font-weight': 600 });
    }

    const top = y + 14;
    const w = box.w - 4;
    const h = box.h - top - 4;
    const bounds = { top, bottom: top + h };
    if (!n || h < 20) return bounds;
    // Near-square cells that fill the whole area; small filtered sets stay capped.
    let cols = Math.ceil(Math.sqrt((n * w) / h));
    let cw = w / cols;
    let ch = h / Math.ceil(n / cols);
    const cap = compact ? 18 : 26;
    if (cw > cap || ch > cap) {
      cw = cap;
      ch = cap;
      cols = Math.floor(w / cap);
    }
    const cell = Math.min(cw, ch);
    const gap = cell > 8 ? 2 : cell > 4 ? 1 : 0.5;
    const paths = { artifact: '', supported: '', weak: '' };
    sorted.forEach((e, i) => {
      const grp = GROUPS.find((q) => q.calls.includes(e.call)).key;
      const cx = 2 + (i % cols) * cw;
      const cy = top + Math.floor(i / cols) * ch;
      paths[grp] += `M${cx.toFixed(2)},${cy.toFixed(2)}h${(cw - gap).toFixed(2)}v${(ch - gap).toFixed(2)}h${(gap - cw).toFixed(2)}z`;
    });
    for (const grp of GROUPS) if (paths[grp.key]) add(g, 'path', { d: paths[grp.key], fill: COLOR[grp.key] });

    if (embed) return bounds;
    const mark = add(g, 'rect', { width: cw - gap + 2, height: ch - gap + 2, fill: 'none', stroke: T.ink, 'stroke-width': 1.5, visibility: 'hidden' });
    const hit = add(g, 'rect', { x: 2, y: top, width: cols * cw, height: Math.ceil(n / cols) * ch, fill: 'transparent', 'data-export-ignore': '' });
    const show = (ev) => {
      const b = svg.getBoundingClientRect();
      const col = Math.floor((ev.clientX - b.left - box.x - 2) / cw);
      const row = Math.floor((ev.clientY - b.top - box.y - top) / ch);
      const e = sorted[row * cols + col];
      if (!e || col < 0 || col >= cols) { tip.hide(); mark.setAttribute('visibility', 'hidden'); return; }
      mark.setAttribute('x', 2 + col * cw - 1);
      mark.setAttribute('y', top + row * ch - 1);
      mark.setAttribute('visibility', 'visible');
      tip.show(ev, [e.orthogroup, `Lacking in ${e.absent_from}`, CALL_TEXT[e.call]]);
    };
    hit.addEventListener('pointermove', show);
    hit.addEventListener('click', show);
    hit.addEventListener('pointerleave', () => { tip.hide(); mark.setAttribute('visibility', 'hidden'); });
    return bounds;
  }

  function drawOrf(box, grid) {
    const g = add(svg, 'g', { transform: `translate(${box.x},${box.y})` });
    txt(g, 2, fs + 2, 'Transferred models with no valid ORF', { 'font-weight': 600 });
    const shapes = [['pallens', 'circle'], ['molestus', 'square'], ['pipiens', 'diamond']];
    const marker = (parent, kind, cx, cy, r) => {
      const a = { fill: T.bg, stroke: T.ink, 'stroke-width': 1.6 };
      if (kind === 'circle') add(parent, 'circle', { cx, cy, r, ...a });
      else if (kind === 'square') add(parent, 'rect', { x: cx - r, y: cy - r, width: 2 * r, height: 2 * r, ...a });
      else add(parent, 'path', { d: `M${cx},${cy - r * 1.35}L${cx + r * 1.35},${cy}L${cx},${cy + r * 1.35}L${cx - r * 1.35},${cy}z`, ...a });
    };
    let lx = 8;
    for (const [form, kind] of shapes) {
      marker(g, kind, lx, 2 * fs + 8, 4);
      txt(g, lx + 9, 2 * fs + 12, form, { 'font-style': 'italic' });
      lx += compact ? 80 : 94;
    }

    const left = compact ? 74 : 92;
    const right = box.w - 10;
    // On desktop the plot spans the waffle grid: same top, and the axis title ends on the same baseline.
    const top = grid ? grid.top : 2 * fs + 26;
    const bottom = grid ? grid.bottom - (2 * fs + 10) : box.h - (2 * fs + 16);
    const rowH = grid ? (bottom - top) / COMPARTMENTS.length : Math.min(40, (bottom - top) / COMPARTMENTS.length);
    const plotBottom = top + rowH * COMPARTMENTS.length;
    const x = (v) => left + (v / 100) * (right - left);
    for (const v of [0, 25, 50, 75, 100]) {
      add(g, 'line', { x1: x(v), x2: x(v), y1: top, y2: plotBottom, stroke: v === 0 ? T.ruleStrong : T.rule });
      muted(g, x(v), plotBottom + fs + 4, String(v), { 'text-anchor': 'middle' });
    }
    muted(g, (left + right) / 2, plotBottom + 2 * fs + 10, 'Share of kept transferred models (%)', { 'text-anchor': 'middle', 'font-weight': 500 });

    COMPARTMENTS.forEach((c, i) => {
      const cy = top + rowH * (i + 0.5);
      const rs = shapes.map(([f]) => orf.find((r) => r.form === f && r.compartment === c));
      const vals = rs.map((r) => r.pct_invalid_orf);
      const lo = Math.min(...vals);
      const hi = Math.max(...vals);
      const on = c === state.compartment;
      if (on) add(g, 'rect', { x: 0, y: cy - rowH / 2 + 2, width: box.w, height: rowH - 4, fill: T.subtle });
      txt(g, 4, cy + fs * 0.35, c, { 'font-weight': on ? 700 : 400 });
      add(g, 'line', { x1: x(lo), x2: x(hi), y1: cy, y2: cy, stroke: T.muted, 'stroke-width': 2 });
      shapes.forEach(([, kind], k) => marker(g, kind, x(vals[k]), cy + (k - 1) * 7, compact ? 3.5 : 4.5));
      const before = hi > 70;
      txt(g, before ? x(lo) - 10 : x(hi) + 10, cy + fs * 0.35, `${lo.toFixed(1)}–${hi.toFixed(1)}`, { 'text-anchor': before ? 'end' : 'start', 'font-variant-numeric': 'tabular-nums' });
      if (embed) return;
      const hit = add(g, 'rect', { x: 0, y: cy - rowH / 2, width: box.w, height: rowH, fill: 'transparent', 'data-export-ignore': '' });
      const show = (ev) => tip.show(ev, [`${c}: models with no valid ORF`, ...rs.map((r) => `${r.form}: ${fmtN(r.n_invalid_orf)} of ${fmtN(r.n_models)} (${r.pct_invalid_orf.toFixed(1)}%)`)]);
      hit.addEventListener('pointermove', show);
      hit.addEventListener('click', show);
      hit.addEventListener('pointerleave', () => tip.hide());
    });
  }

  draw();
  onExportReady({ kind: 'svg', element: root });

  return {
    reset() { Object.assign(state, { compartment: 'cloud', form: 'all' }); draw(); },
    destroy() { tip.destroy(); controls?.destroy(); wrap.remove(); },
  };
}
