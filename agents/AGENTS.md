# Quod Paper Curation & Visualisation Playbook (`agents/AGENTS.md`)

Turn a biology preprint and its open supplementary data into a standalone **Quod Paper Package**: a validated RO-Crate with Frictionless table schemas, cleaned data, verified facts, and custom interactive visualisations that run inside `quod-frame` (`sandbox="allow-scripts"`, `connect-src 'none'`).

## 1. Output Layout

Every paper repository uses a lowercase hyphenated `<slug>` (`^[a-z0-9]+(?:-[a-z0-9]+)*$`) and produces:

```
ro-crate-metadata.json      # Quod RO-Crate 1.1 descriptor (provenance, licence, tables, graphs)
preprint.json               # Verbatim author text & bibliographic metadata (schema: quod-preprint/1)
README.md                   # Human summary: contents, headline finding, provenance, curation notes
PROMPT.md                   # AI-assistant starter prompt with 3 concrete, data-grounded tasks
data/
  <table_name>.csv          # Tidy UTF-8 CSV (LF endings), one observation per row
  <table_name>.json         # Schema-cast JSON array matching <table_name>.csv
  <table_name>.schema.json  # Frictionless Table Schema for <table_name>.csv
  <extra_file>.<ext>        # Optional non-tabular file (e.g. species_tree.nw); no .schema.json
graphs/
  <graph_slug>.js           # Self-contained ES module per interactive figure (target: 3 graphs)
```

Minimal `preprint.json` (interim shape until `spec/` formalises `quod-preprint/1`):
```json
{ "schema": "quod-preprint/1", "doi": "10.64898/…", "title": "…", "authors": ["Given Family"], "datePublished": "YYYY-MM-DD",
  "license": "cc_by", "abstract": "…", "sections": [{ "id": "results", "heading": "Results", "paragraphs": ["…"] }] }
```

---

## 2. Gate 1 — Licence & Provenance (Stop-the-Line)

Run both checks before curating anything. If either fails, **stop and report a blocker**.

1. **Preprint licence must be `cc_by` or `cc0`** (CC BY-NC or all-rights-reserved is blocked). Query the bioRxiv API and take the **last** entry of `collection` (latest version; use its exact title and author order everywhere):
   `https://api.biorxiv.org/details/biorxiv/<doi>`
2. **Data licence must be permissive:**
   - Preprint supplements, GEO, or SRA → inherit the preprint's `cc_by`/`cc0` (verify the paper's Data Availability statement).
   - GitHub/Zenodo archive → check for an explicit data licence (`LICENSE-DATA`, README data licence, or Zenodo CC BY/CC0 metadata). A repo `LICENSE` of MIT usually covers code only; if data lacks a data licence, **stop and ask**.
   - Pin every source to an immutable reference: exact GitHub commit SHA (40 hex) or exact Zenodo record ID + version (never floating `main` or concept-only DOIs without pinning the record). Record third-party attributions (e.g. PDB, GPCRdb) separately.
3. **bioRxiv 403 quirk:** bioRxiv blocks scripted `curl`/Python fetches for JATS XML, HTML full text, and supplements (Cloudflare 403). Fetch them via a real browser session or an author-hosted copy of the same CC BY PDF, and note the source in curation notes.

---

## 3. Gate 2 — Data Curation & Strict Numerical Verification

1. **Read the full paper first.** Record the authors' headline finding, target figures, group `n`s, and every quoted number.
2. **Tidy CSVs:** Unpivot wide spreadsheets to one observation per row. Use `snake_case` headers (include units in column names where helpful, e.g. `length_mya`). **Keep authors' exact values, IDs, and units** — never convert units. Keep total curated `data/` ≤ 10 MB zipped; link raw/large unchanged original files (with `bytes` and `sha256`) in `quod:fullData`.
3. **Missing / below-detection values:** Write an empty cell (`""` → `null` when cast) plus a boolean flag column (e.g. `below_detection`, `not_scored`). **Never impute, never write `0`, never invent a detection limit or unit.** Map source `NA`, `n.d.`, `nan`, `-` to empty cells.
4. **Frictionless Table Schema (`data/<name>.schema.json`):** Every CSV table MUST have a sibling schema file:
   ```json
   {
     "missingValues": ["", "NA"],
     "primaryKey": ["id_col"],
     "fields": [
       { "name": "id_col", "type": "string", "description": "Exact meaning and source column." },
       { "name": "score", "type": "number", "description": "What is measured.", "unit": "µmol/g Hb" }
     ]
   }
   ```
   Supported types: `string`, `integer`, `number`, `boolean`. Every field requires a non-empty `description`; omit `unit` if the paper gives none.
5. **Cross-check & recompute:** Verify 100% of cells against any author-supplied tidy table, or spot-check ≥10 cells manually. Recompute **every** headline number from your curated tables (counts, medians, means, correlations, cut-offs, ranks). Log in `quod:curationNotes` which numbers reproduce and which do **not**.
6. **Zero-hallucination rule:** **Never quote an unreproduced or unchecked number** in `headlineFinding`, graph titles/subtitles/captions, or `PROMPT.md`. Keep verbatim prose in `preprint.json` (no editorial notes inside `preprint.json`; put all caveats in `quod:curationNotes`).

---

## 4. `ro-crate-metadata.json` (Quod RO-Crate 1.1 Profile)

Use standard RO-Crate 1.1 JSON-LD with `@graph` containing:
1. Metadata descriptor (`@id: "ro-crate-metadata.json"`, `conformsTo: { "@id": "https://w3id.org/ro/crate/1.1" }`, `about: { "@id": "./" }`).
2. Root Dataset (`@id: "./"`, `@type: "Dataset"`):
   - `name`: exact latest preprint title (verbatim, never shortened).
   - `description`, `datePublished`, `license` (`https://creativecommons.org/licenses/by/4.0/` or CC0), `author` (`Person` list in paper order), `publisher` (`{ "@id": "https://quod.bio", "@type": "Organization", "name": "Quod" }`).
   - `isBasedOn`: array of `ScholarlyArticle` (preprint DOI + licence) and `Dataset` (pinned source-data URLs/DOIs + data licence).
   - `quod:slug`, `quod:headlineFinding` (one clear third-person sentence for a general scientific reader; spell out jargon on first use; verified numbers only), `quod:attribution` (footer citation + `"Reformatted by Quod; no values were changed."`), `quod:curationNotes` (numbered audit trail: commits/versions, licence basis, reshapes, renames/drops, missing counts, derived columns, cross-checks, reproduced vs unreproduced numbers), `quod:fullData` (`[{ name, contentSize, sha256, url, license }]`).
   - `hasPart`: references to `preprint.json`, `PROMPT.md`, every `data/*` file, and every `graphs/*.js` module (in display order).
3. **Data entities:** Each `data/<name>.csv` (`@type: "File"`) specifies `encodingFormat: "text/csv"`, `conformsTo: { "@id": "data/<name>.schema.json" }`, `quod:tableName: "<name>"`, `quod:jsonPath: "data/<name>.json"`, and `quod:sources` (pinned URL + sheet + cell range + paper figure). Non-tabular files (e.g. `data/species_tree.nw`) specify `quod:fileKey: "species_tree"` and omit `conformsTo`.
4. **Graph entities:** Each `graphs/<slug>.js` (`@type: ["File", "SoftwareSourceCode"]`) declares:
   - `name` (figure title), `quod:subtitle` (1 short plain-language paragraph, ≤290 chars), `quod:caption` (1–2 sentences stating only verified paper results, ≤290 chars), `quod:sourceFigure` (e.g. `"Fig. 1b–d"`), `quod:kind` (`"svg"` or `"webgl"`), and `quod:inputs` (`{ "tables": ["..."], "files": ["..."] }` — every table/file key `quod-frame` must preload and inject).

---

## 5. Selecting Figures (Visualise)

Target **3 interactive graphs** (2 only if no third passes; 4 only with explicit owner approval; never ship filler):
- **(a) Faithful:** Re-expresses a named paper figure; **zero new scientific claims** (no `"suggests"` of your own).
- **(b) Verified:** Backed by licensed data in `data/`; all quoted numbers reproduce.
- **(c) Static-first:** Legible with zero interaction at `1600×1200`, `1920×1080`, and `375×812` (mobile).
- **(d) Meaningful interaction:** At least one interaction that earns its place (filter/isolate, hover/tap readout, linked highlight, scrub, or 3D orbit).
- **(e) 3D discipline:** Use `kind: "webgl"` (Three.js) **only** when the paper genuinely shows a 3D object (structure, surface, landscape). Pure 2D papers use `kind: "svg"` for every graph.

---

## 6. Custom Graph Authoring Contract (`graphs/*.js`)

Graphs execute inside a locked `quod-frame` iframe (`sandbox="allow-scripts"`, CSP `connect-src 'none'`). **Network `fetch()`, CDN imports, and relative file imports are forbidden.** Each `graphs/<slug>.js` MUST be a single self-contained ES module.

`quod-frame` is the locked-iframe runtime that belongs in `page/` (not built yet). Until it is, preview graphs in a local harness that calls the exact `render(...)` signature below under the same sandbox and CSP.

```js
export const meta = {
  id: 'gpcr-basal-rank',
  title: 'Basal activity across human GPCRs, on one scale',
  subtitle: 'Plain-language guide to axes, encoding, and n (<= 290 chars).',
  caption: 'Verified paper finding only (<= 290 chars).',
  source: 'Fig. 1b–d',
  kind: 'svg', // 'svg' | 'webgl'
  inputs: { tables: ['gpcrome_basal'], files: [] },
};

export default async function render({
  root,          // Empty sized <div> (overflow: hidden). Never grow it.
  data,          // { tables: { [name]: Row[] }, files: { [key]: string } } — pre-cast; missing -> null
  theme,         // { mode: 'dark'|'light', tokens: { ... }, categorical: [c0,c1,c2,c3] }
  width,         // Container CSS px width
  height,        // Container CSS px height
  compact,       // Boolean: width < 640 (phones / narrow embeds)
  embed,         // Boolean: static/export mode -> omit interactive controls & intro animations
  pixelRatio,    // Numeric DPR for WebGL/Canvas (use instead of window.devicePixelRatio)
  Plot,          // @observablehq/plot 0.6.16 (injected)
  d3,            // d3 7.9.0 (injected)
  THREE,         // three 0.169.0 (injected)
  OrbitControls, // three/addons OrbitControls (injected)
  kit,           // { svg(tag,attrs,text), layout({width,height}), plotStyle(theme,lay),
                 //   axisTitles(svgEl,{x,y,width,height,lay,theme}), ndMarker(cx,cy,r,theme),
                 //   tooltip(root,theme), labelCanvas(lines,opts), ND_LABEL }
  onExportReady, // Call once first paint is ready: onExportReady({ kind, element | canvas })
}) {
  // 1. Draw synchronously / deterministically from data + theme + width/height.
  // 2. Call onExportReady({ kind: 'svg', element: root }) or ({ kind: 'webgl', canvas }).
  return {
    reset() { /* restore default state & redraw */ },
    destroy() { /* remove listeners, tip.destroy(), cancel RAF, dispose WebGL */ },
  };
}
```

### Mandatory Runtime & Export Rules
1. **First paint = final screenshot:** No entrance animations, no random jitter/force layouts without a deterministic seed, no state requiring a click to reveal the main message.
2. **No `fetch()` or external URLs:** Read tables from `data.tables.<name>` and secondary text files (e.g. Newick `.nw`) from `data.files.<key>`. High-density heatmaps may render to an offscreen `<canvas>` and embed `canvas.toDataURL('image/png')` inside `<svg><image href="data:..."/>`.
3. **PNG export fidelity:** `quod-frame` exports by calling `render()` offscreen at desktop size (`864×500`, `embed: true`, `pixelRatio: 2.4`) and stamping the title + Quod logo + `doi:...` footer externally.
   - **SVG graphs:** Keep all default-view text, axis titles, legends, and annotations inside `<svg>` (never in floating HTML overlays). Hide interactive control bars when `embed === true` and mark them `data-export-ignore` using native `<button>`/`<select>`/`<input>`.
   - **WebGL graphs:** Create `new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })`, set `renderer.setPixelRatio(pixelRatio)`, use a fixed default camera, draw all default-view labels/legends/insets inside the WebGL canvas (e.g. a second `THREE.OrthographicCamera` overlay scene with `kit.labelCanvas()` + `CanvasTexture`), and call `renderer.dispose()` + `renderer.forceContextLoss?.()` in `destroy()`.
4. **Responsive layout (`width`, `height`, `compact`):** Compute margins, row heights, panel orientation (side-by-side desktop vs stacked `compact`), and label abbreviations from `(width, height)` so `1600×1200`, `1920×1080`, and `375×812` never clip or overlap.
5. **Tooltips & touch:** Always use `kit.tooltip(root, theme)` (which maps touch taps to hover events). Wrap long tokens (`overflowWrap: 'anywhere'`).
6. **Security:** Insert all data text via `textContent` or `kit.svg(tag, attrs, text)`. **Never use `innerHTML` with data.**
7. **Observable Plot gotchas:** Pass `label: null` on axes and use `kit.axisTitles(...)` (never Plot's default arrows); use `Plot.ruleX` instead of `tickX` for floor ticks; pass explicit `domain` when adding a below-detection floor.

---

## 7. Design System Tokens & Anti-Slop Rules

**Never hardcode hex colours in `graphs/*.js`** — always read from `theme.tokens` and `theme.categorical`. Both dark and light themes are deliberately designed:

| Token (`theme.tokens.*`) | Dark | Light | Role |
|---|---|---|---|
| `bg` / `surface` / `subtle` | `#08090c` / `#0f1015` / `#16171f` | `#f6f6f8` / `#ffffff` / `#ededf1` | Canvas background, cards, controls |
| `ink` / `muted` | `#eef0f8` / `#a3a9bf` | `#0b0c12` / `#4a5069` | Primary text (≥4.5:1 muted contrast) |
| `rule` / `ruleStrong` | `#22242e` / `#3a3f55` | `#e2e3ea` / `#c4c7d6` | Gridlines / axes & control borders |
| `accent` (`categorical[0]`) | `#c5f82a` (lime) | `#5f8500` (olive-lime) | Series 1 (readable on light) |
| `accent2` (`categorical[1]`) | `#7c62f0` (violet) | `#4f3cc9` (violet) | Series 2 |
| `accent3` (`categorical[2]`) | `#eb4d74` (rose) | `#a81f44` (rose) | Series 3 / diverging **loss** pole |
| `cobalt` (`categorical[3]`) | `#3fc1e8` (blue) | `#1593c2` (blue) | Series 4 / diverging **gain** pole |
| `warm` | `#ff9e45` (amber) | `#b36b00` (amber) | **RESERVED: missing / below detection only** |

- **Palette discipline:** Max 4 categorical hues per view (`theme.categorical`); beyond 4, facet or group into `muted`. Diverging scales run `accent3` (loss) → `surface` (neutral) → `cobalt` (gain). **Never use `warm` for a data series.** Missing/below-detection values use hollow amber markers or amber gap tiles and never connect lines through nulls.
- **Typography:** Display titles = `Newsreader` (400–450, never >500; owned by host frame). Chart labels, ticks, legends, controls = `Schibsted Grotesk` (`theme.tokens.font`, 13 px desktop / 11 px `compact`). Mono (`IBM Plex Mono`, `tabular-nums`) = DOIs, counts, identifiers only.
- **Axis titles:** Real titles with units from the schema, weight 500, `muted`. Centred under x; rotated `-90°` left of y (≥64 px left margin), or set horizontally above the y-axis when `compact`. Never duplicate the frame title inside the chart.
- **Anti-slop — never include:** pill chips (`border-radius: 999px`) on controls or metadata, glowing `box-shadow` halos, gradient backgrounds/cards, tracked uppercase micro-labels, `01 / 02 / 03` numbering, emoji/hand-drawn UI icons, decorative 3D, placeholder text, or unverified claims.

---

## 8. Pre-Handoff Verification Checklist

- [ ] Licence gate passed (`cc_by`/`cc0` preprint + explicit permissive data licence, sources pinned to commit SHA / Zenodo version).
- [ ] Every CSV validates against its `data/<name>.schema.json`, matches its `data/<name>.json`, has zero imputed zeros, and traces every column to source file/sheet/cells.
- [ ] Every number in `headlineFinding`, titles, subtitles, captions, and `PROMPT.md` was recomputed from `data/`; non-reproduced numbers are logged in `quod:curationNotes` and never quoted.
- [ ] Every `graphs/*.js` is self-contained (zero `fetch()`, zero CDN/relative imports, zero `innerHTML` with data, zero hardcoded hex), calls `onExportReady`, and cleans up in `destroy()`.
- [ ] Visually inspected every graph in **both dark and light** themes at **`1600×1200`, `1920×1080`, and `375×812`** plus exported PNGs (non-blank, zero clipped labels, legible null marks, zero console errors).
