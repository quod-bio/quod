// Fig. 4a and 4c re-expressed: per-position values on the GPR161-Gs structure (PDB 8SMV), with Fig. 4b as an inset.
// The authors' ChimeraX renders are not deposited, so camera and colour mapping are Quod's; the values are theirs.
export const meta = {
  id: "structure-positions",
  title: "The ten positions sit where the receptor meets the G protein",
  subtitle: "The GPR161–Gs structure (PDB 8SMV), turned to the face that looks into the cell. Pink marks loss of cAMP signalling that is not explained by lost expression.",
  caption: "Signalling-specific effects are concentrated in the G protein binding site: ten of 528 positions, including the DRY motif arginine (R125) and the NPxxY tyrosine (Y324). Expression defects run through the transmembrane domain.",
  source: "Fig. 4a–c",
  kind: "webgl",
  inputs: {"tables": ["gpr161_structure", "gpr161_positions", "gpr161_variants"], "files": []},
};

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

/** Text lines on a canvas with a halo, for three.js sprites; w and h are CSS px. */
function textCanvas(lines, { color, halo, px, pr, font, bold = false, align = 'center' }) {
  const f = `${bold ? '600 ' : '400 '}${px * pr}px ${font}`;
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  g.font = f;
  const pad = 3 * pr;
  const w = Math.ceil(Math.max(...lines.map((l) => g.measureText(l).width))) + pad * 2;
  const lh = Math.round(px * pr * 1.3);
  c.width = w;
  c.height = lh * lines.length + pad * 2;
  g.font = f;
  g.textBaseline = 'middle';
  g.textAlign = align;
  g.lineJoin = 'round';
  g.lineWidth = 3 * pr;
  lines.forEach((l, i) => {
    const x = align === 'center' ? w / 2 : align === 'left' ? pad : w - pad;
    const y = lh * (i + 0.5) + pad;
    if (halo) { g.strokeStyle = halo; g.strokeText(l, x, y); }
    g.fillStyle = color;
    g.fillText(l, x, y);
  });
  return { canvas: c, w: c.width / pr, h: c.height / pr };
}

const REGION_ORDER = ['TM1', 'ICL1', 'TM2', 'ECL1', 'TM3', 'ICL2', 'TM4', 'ECL2', 'TM5', 'TM6', 'ECL3', 'TM7', 'H8'];
const SUB = 6; // spline subdivisions per residue

export default async function render({ root: el, data, theme, width, height, compact: narrow, embed, pixelRatio, d3, THREE, OrbitControls, kit, onExportReady }) {
  const t = theme.tokens;
  const mk = kit.svg;
  const ctx = { width, height, embed, pixelRatio };
  const pal = storyPalette(theme);
  const W = Math.max(240, ctx.width);
  const compact = W < 640;
  const pidx = positionIndex(data);
  const struct = data.tables.gpr161_structure ?? [];
  const R = struct.filter((r) => r.chain === 'R').sort((a, b) => a.position - b.position);
  const A = struct.filter((r) => r.chain === 'A').sort((a, b) => a.position - b.position);
  const variants = data.tables.gpr161_variants ?? [];

  const coarse = matchMedia('(pointer: coarse)').matches;
  const state = { mode: 'cre', mask: true };
  const slot = document.createElement('div');
  el.replaceChildren();
  let controlsH = 0;
  slot.style.position = 'relative';
  let setControls = () => {};
  if (!ctx.embed) {
    const bar = kit.ui.controlBar(el, {
      hint: coarse ? 'Drag to orbit · two fingers to pan and zoom · tap a residue' : 'Drag to orbit · middle-drag to pan · scroll to zoom · hover a residue',
      compact,
    });
    const mode = kit.ui.segmented(bar.controlsEl, {
      label: 'Colouring',
      options: [{ value: 'cre', label: 'cAMP-specific (Fig. 4c)' }, { value: 'surface', label: 'Surface effect (Fig. 4a)' }],
      value: state.mode,
      onChange: (v) => { state.mode = v; setControls(); recolour(); },
    });
    const grey = kit.ui.toggle(bar.controlsEl, { label: 'Grey out surface-affected', checked: state.mask, onChange: (v) => { state.mask = v; recolour(); } });
    setControls = () => {
      mode.setValue(state.mode);
      grey.setChecked(state.mask);
      grey.el.style.display = state.mode === 'cre' ? '' : 'none';
    };
    controlsH = Math.ceil(bar.el.getBoundingClientRect().height);
  }
  el.append(slot);
  const H = Math.max(180, ctx.height - controlsH);
  const tip = kit.tooltip(el, theme);
  const showTip = (lines, ev) => tip.show(ev, lines.map((l) => (typeof l === 'string' ? l : l.text)));

  // ---------------------------------------------------------------- renderer, scene, camera
  const dpr = ctx.embed ? ctx.pixelRatio : Math.min(ctx.pixelRatio, 2);
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(dpr);
  renderer.setSize(W, H);
  renderer.setClearColor(new THREE.Color(t.bg), 1);
  renderer.autoClear = false;
  const canvas = renderer.domElement;
  canvas.style.display = 'block';
  canvas.style.touchAction = 'none';
  slot.append(canvas);

  const scene = new THREE.Scene();
  // Both lights keep their default white.
  const ambient = new THREE.AmbientLight();
  ambient.intensity = 1.55;
  scene.add(ambient);
  const sun = new THREE.DirectionalLight();
  sun.intensity = 1.1;
  scene.add(sun);
  const camera = new THREE.PerspectiveCamera(24, W / H, 1, 3000);

  // geometry frame: centre on the receptor, "up" the long axis of the helix data, camera on the G protein side
  const P = R.map((r) => new THREE.Vector3(r.x, r.y, r.z));
  const centre = P.reduce((a, p) => a.add(p), new THREE.Vector3()).multiplyScalar(1 / P.length);
  const cov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of P) {
    const d = [p.x - centre.x, p.y - centre.y, p.z - centre.z];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i][j] += d[i] * d[j];
  }
  const power = (M, deflate) => {
    let v = new THREE.Vector3(1, 0.7, 0.3).normalize();
    for (let k = 0; k < 60; k++) {
      const n = new THREE.Vector3(
        M[0][0] * v.x + M[0][1] * v.y + M[0][2] * v.z, M[1][0] * v.x + M[1][1] * v.y + M[1][2] * v.z, M[2][0] * v.x + M[2][1] * v.y + M[2][2] * v.z,
      );
      if (deflate) n.addScaledVector(deflate, -n.dot(deflate));
      v = n.normalize();
    }
    return v;
  };
  const axis1 = power(cov);
  const axis2 = power(cov, axis1);
  const gCentre = A.length ? A.reduce((a, r) => a.add(new THREE.Vector3(r.x, r.y, r.z)), new THREE.Vector3()).multiplyScalar(1 / A.length) : centre.clone().add(axis1);
  const toG = gCentre.clone().sub(centre);
  const normal = axis1.clone().multiplyScalar(Math.sign(toG.dot(axis1)) || 1);
  const radius = Math.max(...P.map((p) => p.distanceTo(centre))) * 0.8;
  const home = () => {
    const fov = THREE.MathUtils.degToRad(camera.fov);
    const aspect = W / H;
    const dist = (radius * (compact ? 1.4 : 1.02)) / Math.tan((fov / 2) * Math.min(1, aspect * 0.95));
    camera.position.copy(centre).addScaledVector(normal.clone().applyAxisAngle(axis2, 0.62), dist);
    camera.up.copy(axis2);
    camera.lookAt(centre);
    controls.target.copy(centre);
    controls.update();
  };
  if (compact) camera.setViewOffset(W, H, -44, 0, W, H); // phone: leave room on the left for the labels
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = false;
  controls.enablePan = true;
  controls.screenSpacePanning = true;
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
  controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
  controls.minDistance = radius * 0.6;
  controls.maxDistance = radius * 6;

  // ---------------------------------------------------------------- colour
  const neutral = mix(t.ruleStrong, t.muted, 0.35);
  const dim = mix(t.bg, t.ruleStrong, 0.3);
  const residColour = (pos) => {
    const r = pidx.byPos.get(pos);
    if (!r) return neutral;
    if (state.mode === 'surface') return mix(neutral, pal.loss, Math.pow(Math.min(1, Math.max(0, -r.surf) / 5), 0.8));
    if (state.mask && r.surf < -2) return dim;
    return mix(neutral, pal.loss, Math.pow(Math.min(1, Math.max(0, -r.resid) / 3.8), 0.85));
  };

  // ---------------------------------------------------------------- backbone: cartoon approximated from C-alpha only
  // Helices are coiled flat ribbons (the "telephone cord"); loops are thin round tubes. One spline per unbroken chain stretch.
  const tubes = [];
  const segments = [];
  let cur = [R[0]];
  for (let i = 1; i < R.length; i++) {
    const d = Math.hypot(R[i].x - R[i - 1].x, R[i].y - R[i - 1].y, R[i].z - R[i - 1].z);
    if (R[i].position - R[i - 1].position === 1 && d < 4.5) cur.push(R[i]); else { segments.push(cur); cur = [R[i]]; }
  }
  segments.push(cur);
  const PROF = 10; // points around the cross-section (plus one seam duplicate)
  const LOOP_R = 0.5; // loop tube radius
  const RIB_W = 1.7; // ribbon half-width (along the helix axis)
  const RIB_T = 0.32; // ribbon half-thickness
  const helixFlags = (pts) => {
    const n = pts.length;
    const f = new Array(n).fill(0);
    for (let i = 0; i + 4 < n; i++) {
      const d3_ = pts[i].distanceTo(pts[i + 3]); const d4 = pts[i].distanceTo(pts[i + 4]);
      if (d3_ > 4.6 && d3_ < 6.0 && d4 > 5.6 && d4 < 6.9) for (let k = i; k <= i + 4; k++) f[k] = 1;
    }
    // drop helices shorter than 6 residues
    for (let i = 0; i < n;) {
      if (!f[i]) { i++; continue; }
      let e = i; while (e < n && f[e]) e++;
      if (e - i < 6) for (let k = i; k < e; k++) f[k] = 0;
      i = e;
    }
    return f;
  };
  const tN = new THREE.Vector3(); const tT = new THREE.Vector3(); const tB = new THREE.Vector3(); const tW = new THREE.Vector3(); const tP = new THREE.Vector3(); const tS = new THREE.Vector3();
  for (const seg of segments) {
    const n = seg.length;
    if (n < 2) continue;
    const pts = seg.map((r) => new THREE.Vector3(r.x, r.y, r.z));
    const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
    const flag = helixFlags(pts);
    // outward radial vector per residue: CA(i) minus the midpoint of its neighbours (points away from the helix axis)
    const rad = pts.map((p, i) => (i > 0 && i < n - 1 ? p.clone().sub(pts[i - 1]).add(p.clone().sub(pts[i + 1])) : new THREE.Vector3()));
    const rings = (n - 1) * SUB + 1;
    const pos = new Float32Array(rings * (PROF + 1) * 3);
    const nor = new Float32Array(rings * (PROF + 1) * 3);
    let prevW = null;
    for (let k = 0; k < rings; k++) {
      const u = k / (rings - 1);
      const fi = k / SUB; const i0 = Math.min(n - 2, Math.floor(fi)); const fr = fi - i0;
      curve.getPoint(u, tP);
      curve.getTangent(u, tT).normalize();
      // helical weight, smoothed between residues so ribbon and tube blend into each other
      const hw0 = flag[i0] * (1 - fr) + flag[i0 + 1] * fr;
      const hw = hw0 * hw0 * (3 - 2 * hw0);
      tW.copy(rad[i0]).multiplyScalar(1 - fr).addScaledVector(rad[i0 + 1], fr);
      tW.addScaledVector(tT, -tW.dot(tT));
      if (tW.lengthSq() < 1e-6) tW.copy(prevW ?? tS.set(0, 1, 0).cross(tT)); // no curvature (chain ends): carry on
      tW.normalize();
      if (prevW && prevW.dot(tW) < 0 && hw < 0.5) tW.negate();
      prevW = (prevW ?? new THREE.Vector3()).copy(tW);
      tB.crossVectors(tT, tW).normalize(); // binormal: lies along the helix axis
      const a = LOOP_R + (RIB_W - LOOP_R) * hw; // extent along the binormal (axis)
      const b = LOOP_R + (RIB_T - LOOP_R) * hw; // extent along the radial direction
      for (let j = 0; j <= PROF; j++) {
        const th = (j / PROF) * Math.PI * 2;
        const c = Math.cos(th); const sn = Math.sin(th);
        const o = (k * (PROF + 1) + j) * 3;
        pos[o] = tP.x + a * c * tB.x + b * sn * tW.x;
        pos[o + 1] = tP.y + a * c * tB.y + b * sn * tW.y;
        pos[o + 2] = tP.z + a * c * tB.z + b * sn * tW.z;
        tN.set(0, 0, 0).addScaledVector(tB, c / a).addScaledVector(tW, sn / b).normalize();
        nor[o] = tN.x; nor[o + 1] = tN.y; nor[o + 2] = tN.z;
      }
    }
    const idx = [];
    for (let k = 0; k < rings - 1; k++) {
      for (let j = 0; j < PROF; j++) {
        const p0 = k * (PROF + 1) + j; const p1 = p0 + 1; const p2 = p0 + PROF + 1; const p3 = p2 + 1;
        idx.push(p0, p2, p1, p1, p2, p3);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(rings * (PROF + 1) * 3), 3));
    geo.setIndex(idx);
    const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    scene.add(mesh);
    tubes.push({ seg, geo, rings });
  }
  const tmp = new THREE.Color();
  function recolour() {
    for (const { seg, geo, rings } of tubes) {
      const col = geo.attributes.color;
      for (let i = 0; i < rings; i++) {
        const idx = Math.min(seg.length - 1, Math.round(i / SUB));
        tmp.set(residColour(seg[idx].position));
        for (let j = 0; j <= PROF; j++) col.setXYZ(i * (PROF + 1) + j, tmp.r, tmp.g, tmp.b);
      }
      col.needsUpdate = true;
    }
    drawOverlay();
    paint();
  }

  // G alpha-s as a faint context trace
  const gAlpha = [];
  let run = [];
  const nearReceptor = (a) => P.some((p) => p.distanceTo(a) < 30); // context only: the part of G alpha-s that meets the receptor
  for (let i = 0; i < A.length; i++) {
    const v = new THREE.Vector3(A[i].x, A[i].y, A[i].z);
    if (!nearReceptor(v) || (run.length && v.distanceTo(run[run.length - 1]) > 5)) { if (run.length) gAlpha.push(run); run = []; }
    if (nearReceptor(v)) run.push(v);
  }
  if (run.length) gAlpha.push(run);
  const gMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(t.muted), transparent: true, opacity: theme.mode === 'dark' ? 0.22 : 0.14, depthWrite: false });
  for (const pts of gAlpha) {
    if (pts.length < 2) continue;
    scene.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, false, 'centripetal'), (pts.length - 1) * 2, 0.4, 5, false), gMat));
  }

  // the ten positions as spheres
  const ten = pidx.ten.map((r) => ({ r, p: P[R.findIndex((x) => x.position === r.position)] })).filter((o) => o.p);
  const sphereGeo = new THREE.SphereGeometry(1.45, 20, 14);
  const sphereMat = new THREE.MeshLambertMaterial({ color: new THREE.Color(pal.cls.cre) });
  for (const o of ten) { const m = new THREE.Mesh(sphereGeo, sphereMat); m.position.copy(o.p); scene.add(m); }

  // picking: invisible spheres on every modelled residue
  const pickGeo = new THREE.SphereGeometry(1.9, 6, 4);
  const pick = new THREE.InstancedMesh(pickGeo, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }), R.length);
  const mtx = new THREE.Matrix4();
  R.forEach((r, i) => { mtx.setPosition(r.x, r.y, r.z); pick.setMatrixAt(i, mtx); });
  pick.instanceMatrix.needsUpdate = true;
  scene.add(pick);
  const hoverMesh = new THREE.Mesh(new THREE.SphereGeometry(2.3, 16, 12), new THREE.MeshBasicMaterial({ color: new THREE.Color(t.ink), wireframe: true, transparent: true, opacity: 0.9 }));
  hoverMesh.visible = false;
  scene.add(hoverMesh);

  // ---------------------------------------------------------------- overlay: labels, legend, counts, Fig. 4b inset (pixel space)
  const oscene = new THREE.Scene();
  const ocam = new THREE.OrthographicCamera(0, W, H, 0, -10, 10);
  const textTex = (lines, opts) => {
    const { canvas: c, w, h } = textCanvas(lines, { font: t.font, pr: dpr, halo: t.bg, ...opts });
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    return { tex, w, h };
  };
  const addSprite = (tex, w, h, x, y, anchor = 'tl') => {
    // x, y in CSS px from the top-left; anchor chooses which corner of the sprite sits there
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
    s.scale.set(w, h, 1);
    const ax = anchor.includes('r') ? -w / 2 : anchor.includes('l') ? w / 2 : 0;
    const ay = anchor.includes('b') ? h / 2 : anchor.includes('t') ? -h / 2 : 0;
    s.position.set(x + ax, H - y + ay, 0);
    oscene.add(s);
    return s;
  };
  const px = compact ? 10 : 12;
  const labels = ten.map((o) => {
    const lab = compact ? residueLabel(o.r) : `${residueLabel(o.r)} · ${numberingLabel(o.r)}`;
    const { tex, w, h } = textTex([lab], { color: t.ink, px, bold: true });
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
    s.scale.set(w, h, 1);
    oscene.add(s);
    return { o, s, w, h };
  });
  const leaders = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: new THREE.Color(t.muted), transparent: true, opacity: 0.7 }));
  oscene.add(leaders);

  let dynamic = []; // legend and counts that depend on the mode
  function drawOverlay() {
    for (const d of dynamic) { oscene.remove(d); d.material.map?.dispose(); d.material.dispose(); }
    dynamic = [];
    const keep = (s) => { dynamic.push(s); return s; };
    const nPos = pidx.rows.length;
    const title = state.mode === 'cre' ? 'Colour: cAMP-specific effect (Fig. 4c)' : 'Colour: effect on surface expression (Fig. 4a)';
    const a = textTex([title], { color: t.ink, px: compact ? 11 : 13, bold: true, align: 'left' });
    keep(addSprite(a.tex, a.w, a.h, 10, 8, 'tl'));
    const b = textTex(compact ? [`${ten.length} of ${fmtInt(nPos)} positions`, 'lose cAMP signalling,', 'expression intact'] : [`${ten.length} of ${fmtInt(nPos)} positions lose cAMP signalling`, 'with expression intact (pink spheres)'], { color: t.muted, px: compact ? 10 : 12, align: 'left' });
    keep(addSprite(b.tex, b.w, b.h, 10, 8 + a.h + 2, 'tl'));
    // gradient legend, bottom left
    const gw = compact ? 90 : 120; const gh = 9;
    const gc = document.createElement('canvas');
    gc.width = gw * dpr; gc.height = gh * dpr;
    const g = gc.getContext('2d');
    const gr = g.createLinearGradient(0, 0, gc.width, 0);
    gr.addColorStop(0, neutral); gr.addColorStop(1, t.accent2);
    g.fillStyle = gr; g.fillRect(0, 0, gc.width, gc.height);
    const gt = new THREE.CanvasTexture(gc); gt.colorSpace = THREE.SRGBColorSpace;
    const ly = H - 34;
    keep(addSprite(gt, gw, gh, 10, ly, 'tl'));
    const lo = textTex(['neutral'], { color: t.muted, px: 10.5, align: 'left' });
    const hi = textTex([state.mode === 'cre' ? 'loss of cAMP signalling' : 'loss of surface expression'], { color: t.muted, px: 10.5, align: 'left' });
    keep(addSprite(lo.tex, lo.w, lo.h, 8, ly + gh + 1, 'tl'));
    const gl = textTex(['faint trace: Gαs (G protein), for context'], { color: t.muted, px: 10.5, align: 'left' });
    keep(addSprite(gl.tex, gl.w, gl.h, 8, ly - (state.mode === 'cre' && state.mask ? 36 : 17), 'tl'));
    keep(addSprite(hi.tex, hi.w, hi.h, 10 + gw + 6, ly - 3, 'tl'));
    if (state.mode === 'cre' && state.mask) {
      const sc = document.createElement('canvas'); sc.width = 10 * dpr; sc.height = 10 * dpr;
      const sg = sc.getContext('2d'); sg.fillStyle = dim; sg.fillRect(0, 0, sc.width, sc.height); sg.strokeStyle = t.muted; sg.lineWidth = dpr; sg.strokeRect(0.5, 0.5, sc.width - 1, sc.height - 1);
      const st = new THREE.CanvasTexture(sc); st.colorSpace = THREE.SRGBColorSpace;
      keep(addSprite(st, 10, 10, 10, ly - 17, 'tl'));
      const sw = textTex(['masked: surface expression also affected'], { color: t.muted, px: 10.5, align: 'left' });
      keep(addSprite(sw.tex, sw.w, sw.h, 24, ly - sw.h - 2, 'tl'));
    }
    // Fig. 4b inset: mean surface effect by region
    if (W >= 860) {
      const byRegion = new Map();
      for (const r of variants) {
        if (r.type !== 'missense') continue;
        const pr = pidx.byPos.get(r.position);
        if (!pr || !pr.modeled || !pr.segment) continue;
        (byRegion.get(pr.segment) ?? byRegion.set(pr.segment, []).get(pr.segment)).push(r.surface_eff);
      }
      const bars = REGION_ORDER.filter((k) => byRegion.has(k)).map((k) => ({ k, v: d3.mean(byRegion.get(k)) }));
      const cw = 270; const ch = 150;
      const bc = document.createElement('canvas');
      bc.width = cw * dpr; bc.height = ch * dpr;
      const c2 = bc.getContext('2d');
      c2.scale(dpr, dpr);
      c2.fillStyle = t.ink; c2.font = `600 12px ${t.font}`; c2.textAlign = 'left';
      c2.fillText('Surface effect by region (Fig. 4b)', 0, 12);
      c2.fillStyle = t.muted; c2.font = `400 10.5px ${t.font}`;
      c2.fillText('mean missense effect, modelled positions', 0, 26);
      const x0 = 30; const bw = (cw - x0) / bars.length; const top = 44; const base = 50; // base: y of zero line
      const vmin = Math.min(...bars.map((d) => d.v), -0.8); const vmax = Math.max(...bars.map((d) => d.v), 0.1);
      const sc = (ch - top - 34) / (vmax - vmin);
      const y0 = top + vmax * sc;
      c2.strokeStyle = t.ruleStrong; c2.lineWidth = 1; c2.beginPath(); c2.moveTo(x0, y0); c2.lineTo(cw, y0); c2.stroke();
      c2.fillStyle = t.muted; c2.font = `400 9.5px ${t.font}`; c2.textAlign = 'right';
      for (const v of [0, -0.5]) {
        const yy = y0 - v * sc;
        if (yy > ch - 30) continue;
        c2.fillText(v === 0 ? '0' : '−0.5', x0 - 4, yy + 3);
        c2.strokeStyle = t.rule; c2.beginPath(); c2.moveTo(x0, yy); c2.lineTo(cw, yy); c2.stroke();
      }
      bars.forEach((d, i) => {
        const x = x0 + i * bw + bw * 0.18;
        const hh = d.v * sc;
        c2.fillStyle = d.v < 0 ? pal.loss : t.muted;
        c2.fillRect(x, hh < 0 ? y0 : y0 - hh, bw * 0.64, Math.max(1, Math.abs(hh)));
        c2.save(); c2.translate(x + bw * 0.32 + 3, ch - 30); c2.rotate(-Math.PI / 2);
        c2.fillStyle = t.muted; c2.font = `400 9.5px ${t.font}`; c2.textAlign = 'right'; c2.fillText(d.k, 0, 0); c2.restore();
      });
      void base;
      const bt = new THREE.CanvasTexture(bc); bt.colorSpace = THREE.SRGBColorSpace;
      keep(addSprite(bt, cw, ch, W - cw - 10, H - ch - 10, 'tl'));
    }
  }

  // label placement: project the ten, push apart vertically per side, draw leaders
  const v3 = new THREE.Vector3();
  function placeLabels() {
    const pts = labels.map((l) => {
      v3.copy(l.o.p).project(camera);
      return { l, x: (v3.x * 0.5 + 0.5) * W, y: (-v3.y * 0.5 + 0.5) * H };
    });
    const med = d3.median(pts, (p) => p.x);
    const left = pts.filter((p) => p.x < med).sort((a, b) => a.y - b.y);
    const right = pts.filter((p) => p.x >= med).sort((a, b) => a.y - b.y);
    const verts = [];
    const cross = (a, b, c, d) => {
      const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
      return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
    };
    const stack = (arr, side) => {
      const gap = px + 6;
      const slotsFor = () => {
        let prev = (compact ? 70 : 62) - gap;
        const ys = arr.map((p) => { const y = Math.max(p.y, prev + gap); prev = y; return y; });
        const over = prev - (H - (compact ? 48 : 40));
        return over > 0 ? ys.map((y) => y - over) : ys;
      };
      const slots = slotsFor();
      const ex = (p) => (side === 'l' ? 10 + p.l.w + 2 : W - 10 - p.l.w - 2);
      // un-cross leaders: swap neighbouring label slots while it removes an intersection
      for (let pass = 0; pass < arr.length; pass++) {
        let swapped = false;
        for (let i = 0; i + 1 < arr.length; i++) {
          const a = arr[i]; const b = arr[i + 1];
          if (cross([a.x, a.y], [ex(a), slots[i]], [b.x, b.y], [ex(b), slots[i + 1]])) {
            arr[i] = b; arr[i + 1] = a; swapped = true;
          }
        }
        if (!swapped) break;
      }
      arr.forEach((p, i) => {
        p.ty = slots[i];
        const lx = side === 'l' ? 10 + p.l.w / 2 : W - 10 - p.l.w / 2;
        p.l.s.position.set(lx, H - p.ty, 1);
        verts.push(ex(p), H - p.ty, 0, p.x, H - p.y, 0);
      });
    };
    stack(left, 'l'); stack(right, 'r');
    leaders.geometry.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    leaders.geometry.attributes.position.needsUpdate = true;
  }

  // labels fade out (0.2 s) while the structure is being moved and back in once it has been still for a moment
  const FADE = 0.2; const SETTLE = 160;
  let labelA = 1; let labelTarget = 1; let fadeRaf = 0; let fadeLast = 0; let settleTimer = 0;
  const applyLabelAlpha = () => {
    for (const l of labels) l.s.material.opacity = labelA;
    leaders.material.opacity = 0.7 * labelA;
    leaders.visible = labelA > 0.003;
  };
  const fadeStep = (now) => {
    const dt = Math.max(0, Math.min(0.05, (now - fadeLast) / 1000)); fadeLast = now;
    const step = dt / FADE;
    labelA = labelTarget > labelA ? Math.min(labelTarget, labelA + step) : Math.max(labelTarget, labelA - step);
    paint();
    fadeRaf = labelA === labelTarget ? 0 : requestAnimationFrame(fadeStep);
  };
  const fadeTo = (v) => {
    labelTarget = v;
    if (!fadeRaf && labelA !== v) { fadeLast = performance.now(); fadeRaf = requestAnimationFrame(fadeStep); }
  };
  const onMoving = () => {
    fadeTo(0);
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => fadeTo(1), SETTLE);
  };

  function paint() {
    applyLabelAlpha();
    sun.position.copy(camera.position).add(new THREE.Vector3(30, 40, 20));
    placeLabels();
    renderer.clear();
    renderer.render(scene, camera);
    renderer.clearDepth();
    renderer.render(oscene, ocam);
  }

  // ---------------------------------------------------------------- hover
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const onMove = (ev) => {
    const b = canvas.getBoundingClientRect();
    ndc.set(((ev.clientX - b.left) / b.width) * 2 - 1, -((ev.clientY - b.top) / b.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObject(pick)[0];
    if (!hit) { if (hoverMesh.visible) { hoverMesh.visible = false; paint(); } tip.hide(); return; }
    const rr = R[hit.instanceId];
    const pr = pidx.byPos.get(rr.position);
    hoverMesh.position.set(rr.x, rr.y, rr.z); hoverMesh.visible = true; paint();
    const isTen = pidx.tenSet.has(rr.position);
    showTip([
      `${residueLabel(pr)}${numberingLabel(pr) ? ` (${numberingLabel(pr)})` : ''}`,
      { text: `${pr.segment || 'segment n/a'}${isTen ? ' · one of the ten cAMP-specific positions' : ''}`, bold: isTen, muted: !isTen },
      { text: `Mean z over ${pr.n} missense variants: surface ${fmt(pr.surf)}, cAMP ${fmt(pr.cre)}, abundance ${fmt(pr.abu)}`, bold: false },
      { text: `cAMP-specific residual ${fmt(pr.resid)}${pr.surf < -2 ? ' (surface expression also affected: greyed in Fig. 4c)' : ''}`, bold: false, muted: true },
      ...(pr.dist_gs != null ? [{ text: `${fmt(pr.dist_gs, 1)} Å from the G protein`, bold: false, muted: true }] : []),
    ], ev);
  };
  const onLeave = () => { hoverMesh.visible = false; tip.hide(); paint(); };
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerleave', onLeave);
  const onTouchTap = (ev) => { if (ev.pointerType === 'touch') onMove(ev); };
  const onMid = (ev) => { if (ev.button === 1) ev.preventDefault(); }; // no browser autoscroll on middle-drag
  const onCtx = (ev) => ev.preventDefault(); // right-drag pans too
  const onStart = () => { tip.hide(); onMoving(); };
  canvas.addEventListener('pointerdown', onTouchTap);
  canvas.addEventListener('pointerdown', onMid);
  canvas.addEventListener('auxclick', onMid);
  canvas.addEventListener('contextmenu', onCtx);
  controls.addEventListener('change', paint);
  controls.addEventListener('change', onMoving);
  controls.addEventListener('start', onStart);

  home();
  recolour();
  onExportReady({ kind: 'webgl', canvas });
  return {
    reset() {
      state.mode = 'cre'; state.mask = true; setControls(); home();
      clearTimeout(settleTimer); cancelAnimationFrame(fadeRaf); fadeRaf = 0; labelA = labelTarget = 1;
      recolour();
    },
    destroy() {
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerleave', onLeave);
      controls.removeEventListener('change', paint);
      controls.removeEventListener('change', onMoving);
      controls.removeEventListener('start', onStart);
      canvas.removeEventListener('pointerdown', onTouchTap);
      canvas.removeEventListener('pointerdown', onMid);
      canvas.removeEventListener('auxclick', onMid);
      canvas.removeEventListener('contextmenu', onCtx);
      clearTimeout(settleTimer); cancelAnimationFrame(fadeRaf);
      controls.dispose();
      tip.destroy();
      for (const s of [scene, oscene]) s.traverse((o) => { o.geometry?.dispose?.(); const m = o.material; if (m) { (Array.isArray(m) ? m : [m]).forEach((x) => { x.map?.dispose?.(); x.dispose(); }); } });
      renderer.dispose();
      renderer.forceContextLoss?.();
    },
  };
}
