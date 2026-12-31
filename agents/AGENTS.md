# Quod Paper Curation & Visualisation Playbook (`agents/AGENTS.md`)

Turn a biology preprint and its open supplementary data into a standalone **Quod Paper Package**: a validated RO-Crate with Frictionless table schemas, cleaned data, verified facts, and custom interactive visualisations that run inside `quod-frame` (`sandbox="allow-scripts"`, `connect-src 'none'`).

The normative rules are [`spec/SPEC.md`](../spec/SPEC.md) and [`spec/schema/`](../spec/schema/); this is the working guide. The standard also allows Quods without `preprint.json` or `graphs/` (SPEC section 1); this playbook covers the full paper package.

## 1. Output Layout

Every paper repository uses a lowercase hyphenated `<slug>` (`^[a-z0-9]+(?:-[a-z0-9]+)*$`) and produces:

```
ro-crate-metadata.json      # Quod RO-Crate 1.3 descriptor (provenance, licence, tables, graphs)
preprint.json               # Verbatim author text & bibliographic metadata (schema: quod-preprint/1)
README.md                   # Human summary: contents, headline finding, provenance, curation notes
PROMPT.md                   # AI-assistant starter prompt with 3 concrete, data-grounded tasks
data/
  <table_name>.csv          # Tidy UTF-8 CSV (LF endings), one observation per row
  <table_name>.parquet      # Or the same table as Parquet, for large ones; never both
  <table_name>.json         # Optional schema-cast twin of a CSV; `quod-bio build` generates/checks it
  <table_name>.schema.json  # Frictionless Table Schema for that table
  <extra_file>.<ext>        # Optional .nw/.nwk/.tre/.cif/.json file; no .schema.json
graphs/
  <graph_slug>.js           # Self-contained ES module per interactive figure (target: 3 graphs)
```

There is no size limit in the standard. Keep the curated tables a browser loads compact so pages render quickly, and link raw or massive originals in `quod:fullData`. Use Parquet when a table is too big to be comfortable as CSV; `check` warns when a graph reads one over 25 MiB. A target host may enforce its own upload limit at publish time.

`preprint.json` (`quod-preprint/1`; unknown keys are rejected):
```json
{ "schema": "quod-preprint/1", "doi": "10.64898/…", "version": "2", "title": "…", "authors": ["Given Family"],
  "datePublished": "YYYY-MM-DD", "license": "cc_by", "abstract": "…",
  "sections": [{ "id": "results", "heading": "Results", "paragraphs": ["…"] }] }
```
Optional: `level`/`subsections` on sections, `figures`, `supplementary`, `references` (shapes in SPEC section 3).

---

## 2. Gate 1 — Licence & Provenance (Stop-the-Line)

Run both checks before curating anything. If either fails, **stop and report a blocker**.

1. **Preprint licence must be `cc_by` or `cc0`** (CC BY-NC or all-rights-reserved is blocked). Query `https://api.biorxiv.org/details/biorxiv/<doi>` and take the **last** entry of `collection`.
   - **The API can return the v1 title for v2.** Always verify title and author order against the latest version's bioRxiv page (`citation_title`), JATS or the Zenodo record, and use that everywhere. `datePublished` is the latest version's date.
2. **Data licence must be permissive:**
   - Preprint supplements, GEO, or SRA → inherit the preprint's `cc_by`/`cc0` (verify the paper's Data Availability statement).
   - GitHub/Zenodo archive → check for an explicit data licence (`LICENSE-DATA`, README data licence, or Zenodo CC BY/CC0 metadata). A repo `LICENSE` of MIT usually covers code only; if data lacks a data licence, **stop and ask**.
   - Pin every source to an immutable reference: exact GitHub commit SHA (40 hex) or exact Zenodo record ID + version (never floating `main` or concept-only DOIs without pinning the record). Record third-party attributions (e.g. PDB, GPCRdb) separately.
   - **Dual GitHub + Zenodo:** verify the Zenodo CC BY covers files identical to the ones you use (compare them; record the result). Watch for third-party model output terms (e.g. AlphaGenome) and for `LICENSE` clauses that exclude result tables; either one blocks those files.
3. **bioRxiv 403 quirk:** bioRxiv blocks scripted `curl`/Python fetches for JATS XML, HTML full text, and supplements (Cloudflare 403). Use a real browser session on the `.full` page first, or an author-hosted copy of the same CC BY PDF, and note the source in curation notes.

---

## 3. Gate 2 — Data Curation & Strict Numerical Verification

1. **Read the full paper first.** Record the authors' headline finding, target figures, group `n`s, and every quoted number.
2. **Tidy CSVs:** Unpivot wide spreadsheets to one observation per row. Use `snake_case` headers (include units in column names where helpful, e.g. `length_mya`). **Keep authors' exact values, IDs, and units** — never convert units. Link raw or large unchanged originals (with `contentSize` in bytes and `sha256`) in `quod:fullData`.
3. **Missing / below-detection values:** Write an empty cell (`""` → `null` when cast) plus a boolean flag column (e.g. `below_detection`, `not_scored`). **Never impute, never write `0`, never invent a detection limit or unit.** Map source `NA`, `n.d.`, `nan`, `-` to empty cells.
   - **Structural absence is not a missing value.** If a combination cannot exist, omit the row (or leave the cell empty with no flag) and say so in the field description. Flags mean a value that should exist was not measured, not scored or below detection.
4. **Frictionless Table Schema (`data/<name>.schema.json`):** Every table, CSV or Parquet, MUST have a sibling schema file:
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
   Supported types: `string`, `integer`, `number`, `boolean`, `date` (`YYYY-MM-DD`), `datetime` (ISO 8601). Parquet columns must match the fields by name, order and type, with nulls for missing values and no nested columns (SPEC section 2.1). Every field requires a non-empty `description`; omit `unit` if the paper gives none.
5. **Cross-check & recompute:** Verify 100% of cells against any author-supplied tidy table, or spot-check ≥10 cells manually. Recompute **every** headline number from your curated tables (counts, medians, means, correlations, cut-offs, ranks). Log in `quod:curationNotes` which numbers reproduce and which do **not**.
6. **Zero-hallucination rule:** **Never quote an unreproduced or unchecked number** in `headlineFinding`, graph titles/subtitles/captions, or `PROMPT.md`. Keep verbatim prose in `preprint.json` (no editorial notes inside `preprint.json`; put all caveats in `quod:curationNotes`).

---

## 4. `ro-crate-metadata.json` (Quod RO-Crate 1.3 Profile)

Copy the shape of [`examples/culex-pipiens-pangenome`](../examples/culex-pipiens-pangenome/ro-crate-metadata.json); `npm test` validates every example against the schema.
```json
"@context": ["https://w3id.org/ro/crate/1.3/context", { "quod": "https://quod.bio/ns/v0.1#" }]
```
1. **Descriptor** (`@id: "ro-crate-metadata.json"`, `@type: "CreativeWork"`, `about: { "@id": "./" }`, `conformsTo: { "@id": "https://w3id.org/ro/crate/1.3" }`).
2. **Root Dataset** (`./`):
   - `conformsTo: { "@id": "https://quod.bio/spec/v0.1" }`, with its entity in `@graph`: `{ "@id": "https://quod.bio/spec/v0.1", "@type": ["CreativeWork", "Profile"], "name": "Quod Profile v0.1" }`.
   - `name` (verbatim latest title), `description`, `datePublished`, `license` (CC BY 4.0 or CC0 URI), `author` (`Person` list in paper order), `publisher` (`https://quod.bio`, `Organization`, `Quod`).
   - `isBasedOn`: the `ScholarlyArticle` (DOI + licence) and pinned source `Dataset`s (URL/DOI + licence).
   - `quod:slug`; `quod:headlineFinding` (**≤260 chars**, one third-person sentence for a general scientific reader, jargon spelled out, verified numbers only); `quod:attribution` (citation + `"Reformatted by Quod; no values were changed."`); `quod:curationNotes` (numbered audit trail: versions, licence basis, reshapes, renames/drops, missing counts, derived columns, cross-checks, reproduced vs unreproduced); optional `quod:fullData` (`[{ name, contentSize, sha256, url, license }]`). For an original that is a Parquet or CSV table, add `tableName`, `schema` (`data/<tableName>.schema.json`), `encodingFormat` and, if known, `rowCount`, so its columns are described; run `quod-bio check --verify-remote`. Graphs cannot read it.
   - Optional `quod:layout` (`{ focus, sections, figures, heroFigure }`, SPEC section 2.3): what the page starts with (the paper, or its figures and data), the order of sections and figures, and one graph to show below the headline finding. Leave it out unless the default order serves the paper badly; it has no colours or fonts.
   - `hasPart`: `preprint.json`, `PROMPT.md`, every `data/*` file, every `graphs/*.js` (display order).
3. **Tables** (`data/<name>.csv` or `.parquet`): `encodingFormat` `text/csv` or `application/vnd.apache.parquet`, `conformsTo` the schema file, `quod:tableName`, optional `sha256` (CLI-filled) and, for CSV only, `quod:jsonPath`, `quod:sources`.
4. **Non-tabular files** (e.g. `data/species_tree.nw`): `quod:fileKey`, `encodingFormat`, `quod:sources`; no `conformsTo`. Graphs receive them as UTF-8 strings in `data.files[key]`.
5. **`quod:sources`** items have a pinned `url` plus a locator: `sheet` + `range` (spreadsheet), `path` (TSV, GFF3, Newick, other file) or `member` (inside a zip/tar). Add `cells` and `figure` to say which rows and which paper figure.
6. **Graphs** (`@type: ["File", "SoftwareSourceCode"]`): `name`, `quod:subtitle` (≤290), `quod:caption` (≤290, verified paper results only), `quod:sourceFigure`, `quod:kind` (`svg`|`webgl`), `quod:inputs` (`{ tables, files }`, and optional `tableColumns: { <table>: [<column>, …] }` to receive only those columns; use it for wide or Parquet tables). These must equal the module's `meta`.

Do not invent `quod:` properties; the schema rejects them.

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

`quod-frame` is the locked-iframe runtime in `page/`. Preview graphs with `quod-bio dev`, which runs them under the sandbox and CSP with the exact `render(...)` signature below.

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
  kit,           // shared helpers and controls, below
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

### `kit` API (exact; same as SPEC 4.3)

```js
kit.ND_LABEL                                   // "n.d."
kit.svg(tag, attrs?, text?)                    // => SVGElement; text is textContent
kit.layout({ width, height, compact })         // => { top, right, bottom, left, innerW, innerH }
kit.plotStyle(theme, lay)                      // => Observable Plot style defaults
kit.axisTitles(svgEl, { x, y, width, height, lay, theme })   // x, y optional
kit.ndMarker(cx, cy, r, theme)                 // => SVGElement, hollow amber
kit.labelCanvas(lines, { theme, size, color, font, align, pixelRatio })  // => HTMLCanvasElement
kit.tooltip(root, theme)                       // => { show(event, lines), hide(), destroy() }; handles touch taps
kit.ui.controlBar(root, { hint, compact })     // => { el, controlsEl, setHint(text) }
kit.ui.segmented(parent, { label, options: [{ value, label }], value, onChange })      // => { el, setValue(v) }
kit.ui.select(parent, { label, options: [{ value, label, marker }], value, onChange }) // => { el, setValue(v), destroy() }
kit.ui.toggle(parent, { label, checked, onChange })                                    // => { el, setChecked(b) }
kit.ui.search(parent, { placeholder, options, minChars: 3, onSelect })                 // => { el, clear() }
```
Prefer `kit.ui`: put controls in `controlBar(...).controlsEl`, give one terse hint (right-aligned on desktop, below the controls when compact), and call `select.destroy()` in `destroy()`. **Never ship bare browser `<select>`/`<button>` styling.** A preview harness must implement these signatures. Self-made controls (as in the Culex example, written before `kit.ui`) must match the same behaviour and carry `data-export-ignore`.

### Host: sizing, background, fonts, export
- The host paints the background (`theme.tokens.bg`), bundles the fonts and sizes `root`. Do not paint a page background or load fonts.
- Desktop height is `clamp(320px, calc(100svh - 400px), 640px)`; `compact` means `width < 640` (test `351×640` in a `375×812` viewport). Also test roots of `1200×750` (viewport `1600×1200`) and `1280×720` (viewport `1920×1080`), and heights 320 and 640.
- PNG export calls `render()` offscreen at `864×500`, `embed: true`, `pixelRatio: 2.4`, then serialises the SVG (with inlined `@font-face` and computed styles) or reads the WebGL canvas. It drops `data-export-ignore` elements and adds the title, 48 px padding, Quod mark and DOI itself.

### Mandatory Runtime Rules
1. **First paint = final screenshot:** no entrance animations, no unseeded jitter or force layouts, no click needed to see the message.
2. **No `fetch()`, CDN or relative imports:** read `data.tables.<name>` and `data.files.<key>`. Dense heatmaps may draw to an offscreen canvas and embed it as `<image href="data:...">`.
3. **SVG:** default-view text, axis titles, legends and annotations live inside `<svg>`, never in HTML overlays. No control bar when `embed`.
4. **WebGL:** `new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })`, `setPixelRatio(pixelRatio)`, fixed default camera, labels and legends inside the canvas (orthographic overlay scene with `kit.labelCanvas()` + `CanvasTexture`), and `dispose()` + `forceContextLoss?.()` in `destroy()`.
5. **Responsive:** derive margins, row heights, panel orientation (side by side vs stacked) and label abbreviations from `(width, height)`.
6. **Tooltips:** always `kit.tooltip`; wrap long tokens (`overflowWrap: 'anywhere'`).
7. **Security:** data text only via `textContent` or `kit.svg`. **Never `innerHTML` with data.**
8. **Observable Plot:** `label: null` on axes plus `kit.axisTitles`; `Plot.ruleX` rather than `tickX` for floor ticks; explicit `domain` when adding a below-detection floor.

---

## 7. Design System Tokens & Anti-Slop Rules

**Never hardcode hex colours in `graphs/*.js`** — always read from `theme.tokens` and `theme.categorical`. Both dark and light themes are deliberately designed:

| Token (`theme.tokens.*`) | Dark | Light | Role |
|---|---|---|---|
| `bg` / `surface` / `subtle` | `#121418` / `#121418` / `#191c21` | `#ffffff` / `#ffffff` / `#eeeff0` | Canvas background, cards, insets |
| `ink` / `muted` | `#eeeff0` / `#9ba1ad` | `#0a0b0d` / `#4a4e57` | Primary and secondary text (both ≥4.5:1) |
| `rule` / `ruleStrong` | `#2c2f36` / `#4a4e57` | `#c9cbd0` / `#9ba1ad` | Gridlines / axes and context marks |
| `accent` (`categorical[0]`) | `#c5f82a` (lime) | `#7d9a05` (deep lime) | Series 1 |
| `accent2` (`categorical[1]`) | `#eb4d74` (pink) | `#b8244b` (pink) | Series 2 / diverging **loss** pole |
| `accent3` (`categorical[2]`) | `#22b8b6` (teal) | `#009594` (teal) | Series 3 / diverging **gain** pole |
| `cobalt` (`categorical[3]`) | `#f59bff` (lilac) | `#bf55cd` (lilac) | Series 4 (the name is historical) |
| `warm` | `#ffb81c` (amber) | `#8a5200` (dark amber) | **RESERVED: missing / below detection only** |

- **Palette discipline:** Use the series in order: lime, pink, teal, lilac. Never skip ahead or repeat. Max 4 categorical hues per view (`theme.categorical`); beyond 4, facet or group into `muted`. Diverging scales run `accent2` (loss) → `surface` (neutral) → `accent3` (gain). **Never use `warm` for a data series.** Missing/below-detection values use hollow amber markers or amber gap tiles and never connect lines through nulls.
- **Never colour alone:** pair each series with a shape (circle, square, triangle, diamond) or a line style (solid, long dash, dots, dash and dot), or label it directly. Name colours in a caption only if the name is true in both themes.
- **Typography:** Display titles = `Newsreader` (400, never >500; owned by host frame). Chart labels, ticks, legends, controls = `Archivo` (`theme.tokens.font`, 13 px desktop / 11 px `compact`, normal width only). Mono (`theme.tokens.fontMono`, IBM Plex Mono, `tabular-nums`) = axis titles with units, DOIs, counts, identifiers.
- **Axis titles:** Real titles with units from the schema, `muted`, in mono where they fit (`kit.axisTitles` does this). Centred under x; rotated `-90°` left of y (≥64 px left margin), or set horizontally above the y-axis when `compact`. Never duplicate the frame title inside the chart.
- **Anti-slop — never include:** pill chips or rounded corners (`border-radius`) on controls or metadata, glowing `box-shadow` halos, gradient backgrounds/cards, `01 / 02 / 03` numbering, emoji/hand-drawn UI icons, decorative 3D, placeholder text, or unverified claims.

---

## 8. Pre-Release Refinement

Do this pass after the graphs work, before handoff:
1. **Controls:** terse right-aligned interaction hint; a dropdown rather than a sprawling button row or slider. Hide disabled or irrelevant controls until they apply.
2. **Panels:** align panel heights; same axis and tick sizes; generous gap between panels; symmetric panel titles; centre content vertically when it is shorter than the frame.
3. **Marks:** thin straight connectors rather than curves where they stay clean.
4. **Copy:** no figure-letter prefixes (`C/D/E`); do not repeat a statistic in both key and chart; no "Quod note" in `preprint.json`; legend words must be true in both themes ("stronger", not "darker").
5. **Stability:** lock axis scales across toggles and filters; use dedicated transparent hit layers for hover.
6. **Screenshots:** Playwright captures of **every interaction state, every open dropdown and every tree rooting**, not just the first paint.

---

## 9. Pre-Handoff Verification Checklist

- [ ] Licence gate passed (`cc_by`/`cc0` preprint + explicit permissive data licence, sources pinned to commit SHA / Zenodo version); title checked against the latest version page.
- [ ] Crate and `preprint.json` validate against `spec/schema/`.
- [ ] Every table validates against its table schema (and a CSV matches any JSON twin), has zero imputed zeros, and traces to source file and cells; browser-loaded tables are compact and raw or massive originals are linked in `quod:fullData`.
- [ ] Every number in `headlineFinding`, titles, subtitles, captions and `PROMPT.md` was recomputed from `data/`; unreproduced numbers are logged in `quod:curationNotes` and never quoted.
- [ ] Every graph is self-contained (no `fetch()`, imports, `innerHTML` with data or hex), calls `onExportReady`, cleans up in `destroy()`.
- [ ] Refinement pass done; inspected in **both themes** at **`1600×1200`, `1920×1080`, `375×812`** plus exported PNGs (non-blank, no clipped labels, legible null marks, no console errors).
