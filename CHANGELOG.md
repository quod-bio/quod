# Changelog

All notable changes to this project are recorded here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). See the
[versioning policy](GOVERNANCE.md#versioning-policy).

## [Unreleased]

### Changed

- **Viewer:** the page is one document that scrolls from the paper into its data, instead of views that replace each
  other, so browser search and print cover all of it. The sidebar follows the reader through both. With `quod:layout`
  `focus` set to `data`, or to `figures` where some are not in the text, Data comes first, headed by the figures.
- **Figures** are on the page once each. Data lists only those that are not in the paper above it, and the sidebar
  lists them all and leads to each where it is. Links to `#preprint`, `#visualise`, `#data`, sections, graphs and tables
  work as before; `#publication`, `#tables`, `#files`, `#ai`, `#fig-<graph>` and `?view=data` work too.

### Fixed

- Images of the paper keep their place while they load, so a link to a part below them lands on it.

## [0.1.0] - 2026-12-30

### Added

- **Standard (v0.1):** an [RO-Crate 1.3 profile with Frictionless table schemas](spec/SPEC.md) for a paper,
  its data and its graphs, with the paper's text in `manuscript.md` or `preprint.json`.
- **Tables:** CSV and Parquet, each with a table schema, and external tables that are described in the
  Quod and hosted elsewhere.
- **CLI (`quod-bio`):** `init` (blank, `--from-dir` or `--from-doi`), `check` (with optional remote and
  checksum verification), `build`, `dev`, `publish` to GitHub Pages or quod.bio, `login` (with `--paste` where localhost is blocked) and `logout`.
- **Viewer:** a static page with the paper, live sandboxed graphs with PNG and SVG export, and the data
  with its schemas. Builds include Croissant metadata and `llms.txt`.
- **Download Quod:** a host that serves the whole Quod as a `.zip` can pass `downloadQuod` to the viewer, which
  then offers it in the header and the Data view, or says why the Quod is too large for one.
- **MCP server:** `quod-bio mcp`, a local, read-only stdio server to inspect a Quod, list, query and
  summarise its tables, check it and read its paper.
- **Python library (`quod_bio`):** [open and author Quods](python/README.md), load tables into pandas,
  Polars or Arrow, download files with size and checksum verification, and add local and external
  tables.
- **Layout:** optional [`quod:layout`](spec/SPEC.md#23-layout) on the root dataset chooses the opening view, the
  order of sections and figures, and a key figure below the headline finding. `check` rejects unknown names.
- **Examples:** two real papers as Quods, in [`examples/`](examples/README.md).

### Changed

- **RO-Crate 1.3 only:** the standard moves from RO-Crate 1.1 to 1.3 LTS. `@context` is that of 1.3, the
  descriptor's `conformsTo` is `https://w3id.org/ro/crate/1.3`, and the root dataset's `conformsTo` names the Quod
  profile, which has a `["CreativeWork", "Profile"]` entity. `check` and `quod_bio` reject RO-Crate 1.1 and 1.2 metadata.

- **Viewer design:** Quod Design System 1.0. Archivo replaces Schibsted Grotesk, corners are square with `+` marks on
  figures, and every colour, size and time comes from one token file. Quod draws its own controls, tooltips and
  scrollbars, and each figure can be switched between light and dark on its own.
- **Viewer navigation:** the sidebar now leads everywhere, in two groups, Publication and Data, and replaces the
  Paper, Visualise and Data tabs. On a phone it is the Contents drawer. Links to `#preprint`, `#visualise`, `#data`,
  sections, graphs and tables work as before.
- **Figures** have more room inside their frame; graphs keep the sizes of section 4.1 of the standard.
- **`kit.tooltip`** draws at most once per frame, so it keeps up with the pointer over dense marks.
- **Series colours** are now lime, pink, teal and lilac, in that order. `theme.tokens.accent2` is pink (was violet),
  `accent3` is teal (was rose) and `cobalt` is lilac (was blue), so a caption that names a graph's colours may need
  a new word. The loss and gain poles are `accent2` and `accent3`.

### Fixed

- A graph placed in `manuscript.md` shows one caption, the author's, instead of that and the graph's own.
- `build` handles tables whose JSON is too large to hold in one string.
- A graph that fails to load keeps its error message when the theme or window size changes.

[0.1.0]: https://github.com/quod-bio/quod/releases/tag/v0.1.0
