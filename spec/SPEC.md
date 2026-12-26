# Quod Standard v0.1

A Quod is one paper, or one dataset, as a folder: a **Quod Profile of
[RO-Crate 1.1](https://w3id.org/ro/crate/1.1)** (`ro-crate-metadata.json`) with
[Frictionless Table Schemas](https://datapackage.org/standard/table-schema/) for column types and units.
Profile URI: `https://quod.bio/spec/v0.1`. Licence of this document: CC-BY-4.0.

MUST, SHOULD and MAY are used as in RFC 2119. Machine-readable rules:
[`schema/quod-crate.schema.json`](schema/quod-crate.schema.json),
[`schema/quod-preprint.schema.json`](schema/quod-preprint.schema.json) and
[`schema/quod-table.schema.json`](schema/quod-table.schema.json) (each `data/<name>.schema.json`).

## 1. Package layout

```
ro-crate-metadata.json     # the descriptor (section 2)
preprint.json              # the authors' text (section 3)
README.md                  # human summary
PROMPT.md                  # starter prompt for an AI assistant
data/<name>.csv            # canonical tables: UTF-8, LF, one observation per row
data/<name>.schema.json    # Frictionless Table Schema for that CSV
data/<name>.json           # optional pre-cast JSON twin of the CSV
data/<file>.<ext>          # optional non-tabular file (.nw, .nwk, .tre, .cif, .json)
graphs/<id>.js             # one self-contained ES module per graph (section 4)
```

- **CSV is canonical.** `quod-bio build` generates JSON twins and checks any committed ones; authors need
  not commit them. A twin is a JSON array of row objects cast by the table schema, with missing values `null`.
- **No size limit:** the Quod standard imposes no dataset size limit, so any scientific dataset can use the format,
  locally or self-hosted. Originals MAY be kept outside the package and linked in `quod:fullData`.

*Informative: a host such as `quod.bio` may enforce its own upload limits at publish time.*

Only `ro-crate-metadata.json` and at least one **content part** are required. A content part is
`preprint.json`, a file in `data/` or a graph in `graphs/`, so all of these are Quods: a paper with its data and
figures, a paper's text alone, a figure with its data, or a dataset. `check` requires neither `README.md` nor
`PROMPT.md`.

## 2. `ro-crate-metadata.json`

```json
"@context": ["https://w3id.org/ro/crate/1.1/context", { "quod": "https://quod.bio/ns/v0.1#" }]
```

`@graph` holds flat entities with unique `@id`s. The structured values of `quod:fullData`, `quod:sources` and
`quod:inputs` are the one exception: they stay inline.

**Metadata descriptor:** `@id: "ro-crate-metadata.json"`, `@type: "CreativeWork"`, `about: {"@id": "./"}`,
`conformsTo: [{"@id": "https://w3id.org/ro/crate/1.1"}, {"@id": "https://quod.bio/spec/v0.1"}]`.

**Root dataset** (`@id: "./"`, `@type: "Dataset"`), all required unless marked:

| Property | Value |
| --- | --- |
| `name` | Latest preprint title, verbatim; without a preprint, the title of the dataset |
| `description` | Plain text, normally the abstract or a description of the dataset |
| `datePublished` | `YYYY-MM-DD` of the latest preprint version, or of the dataset |
| `license` | `{"@id": "https://creativecommons.org/licenses/by/4.0/"}` or the CC0 1.0 URI |
| `author` | `Person` references in order of authorship |
| `publisher` | Reference to an `Organization` |
| `isBasedOn` | References to the preprint (`ScholarlyArticle`) and every source `Dataset`, each with a licence; source datasets pinned to a commit SHA or record version. Required, and not empty, when the crate has `preprint.json`; otherwise optional and may be empty (original data) |
| `quod:slug` | `^[a-z0-9]+(-[a-z0-9]+)*$` |
| `quod:headlineFinding` | One verified sentence, at most 260 characters |
| `quod:attribution` | Footer citation |
| `quod:curationNotes` | Array of strings: the audit trail |
| `quod:fullData` | Optional: `[{name, contentSize (bytes), sha256, url, license}]` |
| `hasPart` | References to `preprint.json` if present, every `data/` file and every graph (graphs in display order), with at least one of these; `PROMPT.md` if present SHOULD be listed |

**Table** (`data/<name>.csv`, `@type: "File"`): `encodingFormat: "text/csv"`,
`conformsTo: {"@id": "data/<name>.schema.json"}`, `quod:tableName: "<name>"` (`snake_case`), `quod:sources`;
optional `quod:jsonPath: "data/<name>.json"` and `sha256` (lowercase hex of the file bytes, filled in and verified
by the CLI). The schema has `fields[]` of `{name, type, description, unit?}` with `type` one of `string`, `integer`,
`number`, `boolean` and, for booleans, optional `trueValues` and `falseValues`, plus optional `primaryKey` and
`missingValues`. Field names MUST be unique and `primaryKey` MUST name declared fields.

**Non-tabular file** (a `data/` file that is not a table, table schema or JSON twin): `quod:fileKey` (unique), `encodingFormat`, `quod:sources`,
optional `sha256`; no `conformsTo`.

**`quod:sources`** is a non-empty array. Each item has a `url` and at least one locator: `sheet` + `range`
(spreadsheet), `path` (a file, including TSV, GFF3 or Newick) or `member` (a file inside an archive).
`cells` (which rows or features) and `figure` are optional.

**Graph** (`graphs/<id>.js`, `@type: ["File", "SoftwareSourceCode"]`): `name`, `quod:subtitle` and `quod:caption`
(at most 290 characters each), `quod:sourceFigure`, `quod:kind` (`"svg"` or `"webgl"`) and
`quod:inputs: {"tables": [...], "files": [...]}` naming table names and file keys.

**Conformance** is the JSON Schema plus these checks: `@id`s are unique; every `hasPart` and `conformsTo`
reference resolves to an entity and a file; `preprint.json`, if present, and every file in `data/` and `graphs/` are in `hasPart`; table names match file names; graph inputs name declared tables and
file keys; each module's `meta` matches its entity; CSVs validate against their schemas; twins and hashes match.

## 3. `preprint.json` (`quod-preprint/1`)

Optional. When present it MUST match this format.

```json
{ "schema": "quod-preprint/1", "doi": "10.…", "version": "2", "title": "…", "authors": ["Given Family"],
  "datePublished": "YYYY-MM-DD", "license": "cc_by", "abstract": "…",
  "sections": [{ "id": "results", "heading": "Results", "level": 1, "paragraphs": ["…"], "subsections": [] }],
  "figures": [{ "id": "fig1", "label": "Fig. 1", "caption": "…", "path": "figures/fig1.png" }],
  "supplementary": [{ "id": "s1", "label": "Table S1", "caption": "…", "path": "…" }],
  "references": [{ "id": "r1", "text": "…", "doi": "…" }] }
```

`level`, `subsections`, `figures`, `supplementary` and `references` are optional. `license` is `cc_by` or `cc0`.
Text is the authors' own, verbatim. Quod notes never go here; they go in `quod:curationNotes`.

## 4. Runtime: `quod-frame` and `kit`

### 4.1 Sandbox and host

Graph code runs only in an iframe with exactly `sandbox="allow-scripts"` (never `allow-same-origin`) and CSP
`default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'`.
A module MUST NOT use `fetch`, remote URLs or imports; libraries are injected.

The host owns the background (`theme.tokens.bg`), the bundled fonts (Newsreader, Schibsted Grotesk,
IBM Plex Mono) and the container size:

| Pass | `root` size | Notes |
| --- | --- | --- |
| Desktop | height `clamp(320px, calc(100svh - 400px), 640px)` | |
| Compact | `width < 640`; test at `351×640` in a `375×812` viewport | `compact: true` |
| PNG export | `864×500` | `embed: true`, `compact: false`, `pixelRatio: 2.4` |

Graphs lay out from `width` and `height` at any size. Test desktop roots at `1200×750` (viewport `1600×1200`) and
`1280×720` (viewport `1920×1080`), and at the clamp limits of 320 and 640 px height.

**PNG export:** the host renders offscreen, waits for `onExportReady`, then serialises the SVG with inlined
`@font-face` rules and computed styles, or reads the WebGL canvas (`preserveDrawingBuffer: true`). Elements marked
`data-export-ignore` are dropped. The host stamps the title (Newsreader, centred above), 48 px padding, the Quod
mark bottom-left and the DOI bottom-right, so default-view content MUST be inside the SVG or canvas.

### 4.2 `render(...)`

```js
export const meta = { id, title, subtitle, caption, source, kind, inputs: { tables: [], files: [] } };
export default async function render({
  root,          // empty sized element, overflow hidden; never grow it
  data,          // { tables: { name: Row[] }, files: { key: string } }; pre-cast, missing -> null
  theme,         // { mode: 'dark'|'light', tokens, categorical: [c0, c1, c2, c3] }
  width, height, // container CSS px
  compact,       // width < 640
  embed,         // static pass: no controls, no animation
  pixelRatio,    // use instead of window.devicePixelRatio
  Plot, d3, THREE, OrbitControls, RoomEnvironment, // Plot 0.6.16, d3 7.9.0, three 0.169.0
  kit,
  onExportReady, // call once after first paint: ({kind: 'svg', element}) or ({kind: 'webgl', canvas})
}) { return { reset() {}, destroy() {} }; }
```

`meta` `id`, `title`, `subtitle`, `caption`, `source`, `kind`, `inputs` equal the file stem and the entity's `name`,
`quod:subtitle`, `quod:caption`, `quod:sourceFigure`, `quod:kind`, `quod:inputs`. `data` holds only the declared
inputs; `data.files[key]` is the file as a UTF-8 string. `reset` restores the first view; `destroy` removes
listeners and GPU resources. `theme.tokens` has `bg`, `surface`, `subtle`, `ink`, `muted`, `rule`, `ruleStrong`,
`accent`, `accent2`, `accent3`, `cobalt`, `warm`, `font`, `fontMono`.

### 4.3 `kit`

| Member | Contract |
| --- | --- |
| `kit.ND_LABEL` | `"n.d."` |
| `kit.svg(tag, attrs?, text?) => SVGElement` | Namespaced element; `text` is set as `textContent` |
| `kit.layout({ width, height, compact }) => { top, right, bottom, left, innerW, innerH }` | Default margins and inner size |
| `kit.plotStyle(theme, lay) => object` | Observable Plot margin and style defaults, to spread into options |
| `kit.axisTitles(svgEl, { x?, y?, width, height, lay, theme }) => void` | Appends axis titles to the SVG |
| `kit.ndMarker(cx, cy, r, theme) => SVGElement` | Hollow `warm` marker for missing values |
| `kit.labelCanvas(lines, opts) => HTMLCanvasElement` | Transparent text canvas for WebGL overlays; `lines: string[]`, `opts: { theme, size?, color?, font?: 'sans'\|'mono', align?: 'left'\|'center'\|'right', pixelRatio }` |
| `kit.tooltip(root, theme) => { show(event, lines: string[]): void, hide(): void, destroy(): void }` | Pointer and touch-tap; text only |

**`kit.ui`** holds shared, accessible controls styled for the current theme. Graphs SHOULD use them and MUST NOT
ship unstyled native controls. All mark their elements `data-export-ignore`; setters do not fire `onChange`.

| Member | Behaviour |
| --- | --- |
| `kit.ui.controlBar(root, { hint?: string, compact?: boolean }) => { el, controlsEl, setHint(text: string): void }` | One-line hint: right-aligned on desktop; left-aligned below the controls when compact |
| `kit.ui.segmented(parent, { label?, options: [{ value, label }], value, onChange }) => { el, setValue(v) }` | 1 px hairline border, sharp corners, `accent` underline on the active option |
| `kit.ui.select(parent, { label?, options: [{ value, label, marker? }], value, onChange }) => { el, setValue(v), destroy() }` | ARIA listbox: keyboard, Escape, click-outside, no native `<select>`, menu stays in the viewport |
| `kit.ui.toggle(parent, { label, checked, onChange }) => { el, setChecked(b) }` | On/off switch |
| `kit.ui.search(parent, { placeholder, options, minChars?: 3, onSelect }) => { el, clear() }` | Type-ahead over `[{ value, label }]`; `onSelect(value)` |

`parent` is normally `controlBar(...).controlsEl`.

## 5. Build outputs: Croissant and agent readability

`quod-bio build` compiles the crate and table schemas deterministically (same input, same bytes, no timestamps):

| Output | Content |
| --- | --- |
| `<head>` JSON-LD | The RO-Crate, and a [Croissant 1.0](http://mlcommons.org/croissant/1.0) dataset |
| `<link rel="describedby">` | Points to `ro-crate-metadata.json` |
| `<link rel="alternate" type="text/markdown">` | Points to `llms.txt` |
| Static HTML | The paper (or an overview from the root dataset), headline finding, tables with CSV and schema links, and machine-readable files, readable without JavaScript |
| `llms.txt` | Title, headline finding, licence, attribution, links to the crate and any `preprint.json`, tables with columns and units |
| `sha256` | Lowercase hex of each `data/` file, written into the built crate |

| Croissant | From |
| --- | --- |
| `sc:Dataset` `name`, `description`, `license`, `creator`, `datePublished` | Root dataset (`creator` from `author`) |
| `cr:FileObject` (`contentUrl`, `encodingFormat`, `sha256`) | Each `data/` entity |
| `cr:RecordSet` per table, `key` | `quod:tableName`, `primaryKey` |
| `cr:Field` (`name`, `description`, column `source`) | Each schema field |
| `dataType` `sc:Text`, `sc:Integer`, `sc:Float`, `sc:Boolean` | `string`, `integer`, `number`, `boolean` |
