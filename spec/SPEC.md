# Quod Standard v0.1

A Quod is one paper, or one dataset, as a folder: a **Quod Profile of
[RO-Crate 1.3](https://w3id.org/ro/crate/1.3)** (`ro-crate-metadata.json`) with
[Frictionless Table Schemas](https://datapackage.org/standard/table-schema/) for column types and units.
Profile URI: `https://quod.bio/spec/v0.1`. Licence of this document: CC-BY-4.0.

MUST, SHOULD and MAY are used as in RFC 2119. Machine-readable rules:
[`schema/quod-crate.schema.json`](schema/quod-crate.schema.json),
[`schema/quod-preprint.schema.json`](schema/quod-preprint.schema.json) and
[`schema/quod-table.schema.json`](schema/quod-table.schema.json) (each `data/<name>.schema.json`).

## 1. Package layout

```
ro-crate-metadata.json     # the descriptor (section 2)
manuscript.md              # the authors' text in Markdown (section 3.2), or
preprint.json              # the authors' text imported from a preprint (section 3.1)
README.md                  # human summary
PROMPT.md                  # starter prompt for an AI assistant
data/<name>.csv            # a table: UTF-8, LF, one observation per row, or
data/<name>.parquet        # the same as Apache Parquet (section 2.1)
data/<name>.schema.json    # Frictionless Table Schema for that table, or for an external one (section 2.2)
data/<name>.json           # optional pre-cast JSON twin of a CSV
data/<file>.<ext>          # optional non-tabular file (.nw, .nwk, .tre, .cif, .json)
graphs/<id>.js             # one self-contained ES module per graph (section 4)
```

- **A table is one file**, `data/<name>.csv` or `data/<name>.parquet`, never both. That file is canonical.
- **JSON twins** are for CSV only. `quod-bio build` generates them and checks any committed ones; authors need
  not commit them. A twin is a JSON array of row objects cast by the table schema, with missing values `null`.
- **No size limit:** the Quod standard imposes no dataset size limit, so any scientific dataset can use the format,
  locally or self-hosted. Originals, and whole tables, MAY be kept outside the package and linked in `quod:fullData`.

*Informative: a host such as `quod.bio` may enforce its own upload limits at publish time.*

Only `ro-crate-metadata.json` and at least one **content part** are required. A content part is
`manuscript.md`, `preprint.json`, a file in `data/` or a graph in `graphs/`, so all of these are Quods: a paper with
its data and figures, a paper's text alone, a figure with its data, or a dataset. A crate MUST NOT have both
`manuscript.md` and `preprint.json`. `check` requires neither `README.md` nor `PROMPT.md`.

## 2. `ro-crate-metadata.json`

```json
"@context": ["https://w3id.org/ro/crate/1.3/context", { "quod": "https://quod.bio/ns/v0.1#" }]
```

v0.1 is strictly RO-Crate 1.3 LTS: a validator MUST reject a crate with the context or `conformsTo` of RO-Crate 1.1,
1.2 or any other version.

`@graph` holds flat entities with unique `@id`s. The structured values of `quod:fullData`, `quod:sources`,
`quod:inputs` and `quod:layout` are the one exception: they stay inline.

**Metadata descriptor:** `@id: "ro-crate-metadata.json"`, `@type: "CreativeWork"`, `about: {"@id": "./"}`,
`conformsTo: {"@id": "https://w3id.org/ro/crate/1.3"}`: that one reference, not an array. The Quod profile does not
go here.

**Profile entity:** as for any [RO-Crate profile](https://w3id.org/ro/crate/1.3), the profile the root dataset
conforms to has its own entity in `@graph`:

```json
{ "@id": "https://quod.bio/spec/v0.1", "@type": ["CreativeWork", "Profile"], "name": "Quod Profile v0.1" }
```

`Profile` is a term of the RO-Crate 1.3 context. `@type` MUST include both values, and `name` MUST NOT be empty.

**Root dataset** (`@id: "./"`, `@type: "Dataset"`), all required unless marked:

| Property | Value |
| --- | --- |
| `conformsTo` | `{"@id": "https://quod.bio/spec/v0.1"}`, the canonical form. A crate that also follows other profiles gives an array that contains it, with an entity for each |
| `name` | The paper's title, verbatim (of the latest preprint version); without a paper, the title of the dataset |
| `description` | Plain text, normally the abstract or a description of the dataset |
| `datePublished` | `YYYY-MM-DD` of the latest preprint version, or of the dataset |
| `license` | `{"@id": "https://creativecommons.org/licenses/by/4.0/"}` or the CC0 1.0 URI |
| `author` | `Person` references in order of authorship |
| `publisher` | Reference to an `Organization` |
| `isBasedOn` | References to the preprint (`ScholarlyArticle`) and every source `Dataset`, each with a licence; source datasets pinned to a commit SHA or record version. Required, and not empty, when the crate has `preprint.json`; otherwise optional and may be empty (original data) |
| `identifier` | Optional: the DOI of this work, as `https://doi.org/10.…`. With `preprint.json`, its `doi` is used instead |
| `quod:slug` | `^[a-z0-9]+(-[a-z0-9]+)*$` |
| `quod:headlineFinding` | One verified sentence, at most 260 characters |
| `quod:attribution` | Footer citation |
| `quod:curationNotes` | Array of strings: the audit trail |
| `quod:fullData` | Optional: `[{name, contentSize (bytes), sha256, url, license}]`, and `encodingFormat`, `tableName`, `schema` and `rowCount` for an external table (section 2.2) |
| `quod:layout` | Optional: what the page starts with, the order of sections and figures, and a key figure (section 2.3) |
| `hasPart` | References to `manuscript.md` or `preprint.json` if present, every `data/` file and every graph (graphs in display order), with at least one of these; `PROMPT.md` if present SHOULD be listed |

**Manuscript** (`manuscript.md`): `@type` `File` with `MediaObject` or `ScholarlyArticle`,
`encodingFormat: "text/markdown"`. As a `ScholarlyArticle` given as a single type it needs a `license`, like any
other.

**Table** (`data/<name>.csv` or `data/<name>.parquet`, `@type: "File"`): `encodingFormat` `"text/csv"` or
`"application/vnd.apache.parquet"` to match, `conformsTo: {"@id": "data/<name>.schema.json"}`,
`quod:tableName: "<name>"` (`snake_case`), `quod:sources`; optional `sha256` (lowercase hex of the file bytes,
filled in and verified by the CLI) and, for CSV only, `quod:jsonPath: "data/<name>.json"`.

**Table schema** (`data/<name>.schema.json`, `@type: "File"`): it MUST NOT have a `quod:fileKey`, and
`encodingFormat` SHOULD be `application/json`. It has `fields[]` of `{name, type, description, unit?}` with `type` one of `string`, `integer`,
`number`, `boolean`, `date`, `datetime` and, for booleans, optional `trueValues` and `falseValues`, plus optional
`primaryKey` and `missingValues`. Field names MUST be unique and `primaryKey` MUST name declared fields. There are
no nested types. A `date` is `YYYY-MM-DD`; a `datetime` is `YYYY-MM-DDThh:mm:ss`, with up to nine decimals of a
second and an optional `Z` or `±hh:mm`. Both are ISO 8601 text in rows, never `Date` objects.

**Non-tabular file** (a `data/` file that is not a table (`.csv` or `.parquet`), table schema or JSON twin): `quod:fileKey` (unique), `encodingFormat`, `quod:sources`,
optional `sha256`; no `conformsTo`.

**`quod:sources`** is a non-empty array. Each item has a `url` and at least one locator: `sheet` + `range`
(spreadsheet), `path` (a file, including TSV, GFF3 or Newick) or `member` (a file inside an archive).
`cells` (which rows or features) and `figure` are optional.

**Graph** (`graphs/<id>.js`, `@type: ["File", "SoftwareSourceCode"]`): `name`, `quod:subtitle` and `quod:caption`
(at most 290 characters each), `quod:sourceFigure`, `quod:kind` (`"svg"` or `"webgl"`) and
`quod:inputs: {"tables": [...], "files": [...]}` naming local tables and file keys. The optional
`quod:inputs.tableColumns`, `{"<table>": ["<column>", ...]}`, limits the rows a graph is given to those columns. Each
key MUST be in `tables`, each list non-empty and without repeats, and each column a field of that table. A table it
does not name comes with every column. Graphs of wide tables SHOULD use it: a Parquet reader then fetches and
decodes only those columns.

**Conformance** is the JSON Schema plus these checks: `@id`s are unique; every `hasPart` reference and
table `conformsTo` resolves to an entity and a file; every profile the root dataset names has an entity; `manuscript.md` or `preprint.json`, if present, and every file in `data/` and `graphs/` are in `hasPart`; table names match file names and no two tables, local or external, share one; graph inputs name local tables,
their columns and file keys; `quod:layout` names sections and graphs that exist; each module's `meta` matches its entity; tables validate against their schemas; twins and
hashes match. Checking MUST NOT need the network: whether an external table is still at its `url`, unchanged, is a
separate check that a validator MAY offer (`quod-bio check --verify-remote`). [`conformance/`](conformance/) holds
Quods to test a validator against.

A validator SHOULD warn, without failing, when a graph reads a Parquet table of more than 25 MiB (26,214,400
bytes): browsers have to decode it.

### 2.1 Parquet tables

A Parquet table gives the same rows as a CSV with the same values, in the file's order. Its columns MUST be the
schema's `fields`, by name and order, and MUST NOT be nested (list, struct or map). Each column's type MUST fit its field:

| Field `type` | Parquet type |
| --- | --- |
| `string` | `BYTE_ARRAY` as `STRING` or `ENUM`, in valid UTF-8 (not raw binary) |
| `integer` | `INT32` or `INT64`, plain or with an integer type; every value within ±(2^53 − 1) |
| `number` | `FLOAT`, `DOUBLE`, `FLOAT16`, any `integer` above, or `DECIMAL` of at most 15 digits |
| `boolean` | `BOOLEAN` |
| `date` | `INT32` as `DATE` |
| `datetime` | `INT64` as `TIMESTAMP` in milliseconds, microseconds or nanoseconds (not `INT96`). Rows have a `Z` if it is adjusted to UTC, and no offset if not |

- **Missing values are nulls.** `missingValues`, `trueValues` and `falseValues` describe CSV text and do not apply.
  NaN and infinities are not valid values. `primaryKey` columns MUST NOT be null or repeat.
- **Compression** is Snappy, Zstandard, gzip or none. The file MUST NOT be encrypted or keep columns in other files.
- **No twin:** `quod:jsonPath` is not allowed and `build` writes none.

### 2.2 External tables

A table too large to ship can stay where it is published. Its `quod:fullData` entry then also has:

| Property | Value |
| --- | --- |
| `tableName` | `snake_case`, different from every other table's name |
| `schema` | `data/<tableName>.schema.json`: the path of its table schema, which is in the package, in `@graph` and in `hasPart` |
| `encodingFormat` | `application/vnd.apache.parquet` or `text/csv` |
| `rowCount` | Optional: its number of rows |

`tableName`, `schema` and `encodingFormat` go together, `rowCount` needs them, and `url` MUST then be `https`.
`contentSize` and `sha256` are those of the file at `url`. An entry without `tableName` is a plain link, in any
format.

A reader can describe an external table from the package alone. Graphs cannot use one: `quod:inputs` MUST NOT name
it. To plot it, put the part that is needed in a local table.

### 2.3 Layout

A Quod MAY say how its page is arranged with `quod:layout` on the root dataset. Every property is optional, and
without `quod:layout` nothing changes.

```json
"quod:layout": { "focus": "manuscript", "sections": ["abstract", "results"], "figures": ["fig2", "fig1"], "heroFigure": "fig2" }
```

| Property | Value |
| --- | --- |
| `focus` | What the page starts with: `"manuscript"`, `"figures"` or `"data"`. Default: `"manuscript"` if there is paper text, else `"figures"` if there are graphs, else `"data"` |
| `sections` | Top-level sections of the paper, in the order to show them |
| `figures` | Graph IDs (`<id>` of `graphs/<id>.js`), in the order to list them |
| `heroFigure` | The ID of one graph to show live directly below the title and headline finding |

Layout only arranges. It MUST NOT hide anything, and it does not change any file, anchor, `llms.txt` or Croissant.
There are no other properties: colours, fonts and other styling belong to the viewer, and validators MUST reject them.

- **`focus`** is a preference. A link to a place on the page (`#…`) wins over it, and a choice with nothing to show is
  replaced by the default; `figures` needs a graph that `manuscript.md` does not place in its text. A viewer that shows
  the Quod as one page puts the paper first and then the data, or for `figures` and `data` the data, headed by the
  figures, and then the paper.
- **`sections`** names each section by its slug or by its exact heading. In `manuscript.md` the slug is that of
  section 3.2 (`results` for the anchor `s-results`) and the top-level headings are those of the highest level used;
  in `preprint.json` it is the `id` of an entry of `sections`. A slug is tried first, then the first equal heading.
  - Sections that are not listed MUST follow the listed ones, in the order of the text. This includes an "Abstract"
    section, so list it first to keep it first.
  - Text before the first heading stays first. So does the `abstract` of a `preprint.json` without an "Abstract"
    section, unless it is listed, as `abstract`. The `figures` of `preprint.json` follow its last main section; its
    supplementary files and references, and the footnotes of `manuscript.md`, stay at the end.
  - Subsections move with their section. Figures keep the numbers that the text cites, and the contents tree follows
    the order shown.
  - With paper text, a name that matches no section, or two names for one section, is an error. Without paper text,
    `sections` MUST be empty or absent.
- **`figures`** and **`heroFigure`** MUST name graphs of the Quod. Graphs that are not listed follow, in `hasPart`
  order.
- **`heroFigure`** runs in the same locked iframe as any graph (section 4.1). If the page starts with the figures or
  the data, and has paper text, it is instead the first of the figures there, before `figures`. A viewer SHOULD NOT run
  a graph twice on one page: where the text places a graph that is shown elsewhere, the caption and a link to it are
  enough.

`focus`, `sections`, `figures` and `heroFigure` are checked by the JSON Schema for type, repeats and empty names; a
validator MUST also check that the names exist.

## 3. The paper's text

A crate MAY carry its paper as `manuscript.md` or as `preprint.json`, never both. A dataset has neither.

### 3.1 `preprint.json` (`quod-preprint/1`)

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

### 3.2 `manuscript.md`

The body of the paper as UTF-8 [GitHub Flavored Markdown](https://github.github.com/gfm/), with footnotes
(`[^1]`) and LaTeX math. It carries prose only: title, authors, DOI, licence, date and headline finding come from
`ro-crate-metadata.json`, which is their single source. A YAML frontmatter block is ignored, and so is a leading
`#` heading that repeats the title. A section headed "Abstract" is read as the abstract; without one,
`description` stands in.

It is compiled to static HTML at build time, so no Markdown or math code runs in the page.

- **Headings** `#` to `####` form the contents tree; the highest level used is the top of the tree. Each has the
  anchor `s-<slug>`: the heading's letters and digits in lower case, without accents, joined by `-`, with `-2`,
  `-3` for repeats. A link to `#<slug>` reaches it too.
- **Math** is inline `$…$` or display `$$…$$`, typeset with KaTeX. Inline math opens before a non-space and closes
  after one, never before a digit, so "$5 and $10" is text; `\$` is always a dollar sign. Invalid LaTeX fails
  `check`.
- **Figures** are images in a paragraph of their own, numbered in order, with the alt text as caption. A graph
  without alt text is captioned by its `quod:caption`.
  `![Caption](graphs/<id>.js)` shows that graph live, in its locked iframe (section 4.1); the crate MUST declare
  it, and it MAY be placed only once. Graphs not placed in the text are listed after it. Any other image MUST be
  a `.png`, `.jpg`, `.jpeg`, `.gif` or `.webp` file directly in `figures/` or `assets/`; names starting
  `assets/quod-` belong to the viewer. SVG is not accepted: opened on its own it could run script on the site. Images from other sites are not allowed.
- **Raw HTML** is shown as text, and comments are dropped. Links may be web or mail addresses, anchors or paths in
  the crate; other schemes are not made into links.

## 4. Runtime: `quod-frame` and `kit`

### 4.1 Sandbox and host

Graph code runs only in an iframe with exactly `sandbox="allow-scripts"` (never `allow-same-origin`) and CSP
`default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'`.
A module MUST NOT use `fetch`, remote URLs or imports; libraries are injected.

The host owns the background (`theme.tokens.bg`), the bundled fonts (Newsreader, Archivo,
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

**SVG export** (graphs of `kind: "svg"`): the same offscreen pass, saved as SVG without the stamp. The graph's
output is untrusted, so the host MUST rebuild it from an allow list before saving: no script, event handler,
`foreignObject` or address outside the file; embedded data is limited to raster images and fonts, and `<use>` to
references inside the file.

### 4.2 `render(...)`

```js
export const meta = { id, title, subtitle, caption, source, kind, inputs: { tables: [], files: [] } }; // and inputs.tableColumns, if used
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
inputs, and only the `tableColumns` of a table that has them; rows are the same whether the table is CSV or Parquet; `data.files[key]` is the file as a UTF-8 string. `reset` restores the first view; `destroy` removes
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
| `kit.ui.segmented(parent, { label?, options: [{ value, label }], value, onChange }) => { el, setValue(v) }` | 1 px border, square corners, lime fill on the active option |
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
| Static HTML | The paper, with math already typeset (or an overview from the root dataset), headline finding, tables with file and schema links, external tables with their columns, and machine-readable files, readable without JavaScript |
| `llms.txt` | Title, headline finding, licence, attribution, links to the crate and any `manuscript.md` or `preprint.json`, a manuscript's abstract and outline, local and external tables with columns and units |
| `sha256` | Lowercase hex of each `data/` file, written into the built crate |

| Croissant | From |
| --- | --- |
| `sc:Dataset` `name`, `description`, `license`, `creator`, `datePublished` | Root dataset (`creator` from `author`) |
| `cr:FileObject` (`contentUrl`, `encodingFormat`, `sha256`) | Each `data/` entity, and each external table as `external/<tableName>` with its `contentSize` |
| `cr:RecordSet` per table, `key` | `quod:tableName` or `tableName`, `primaryKey` |
| `cr:Field` (`name`, `description`, column `source`) | Each schema field |
| `dataType` `sc:Text`, `sc:Integer`, `sc:Float`, `sc:Boolean`, `sc:Date`, `sc:DateTime` | `string`, `integer`, `number`, `boolean`, `date`, `datetime` |
