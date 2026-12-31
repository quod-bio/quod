# page

The static page viewer: vanilla ES modules, no React, nothing loaded from another site.
Licensed under [Apache-2.0](../LICENSE).

| Path | What it is |
|---|---|
| `src/compile.ts` | `emitPageBundle(input, outDir)`, called by `quod-bio build` to write a Quod's page |
| `src/render.ts` | The page's HTML: the top bar, the paper and the data, one under the other |
| `src/manuscript.ts` | A parsed `manuscript.md` as HTML (the parser is `cli/src/core/manuscript.ts`) |
| `src/toc.ts` | The sidebar: all navigation, in the groups Publication and Data |
| `src/host/` | What runs on the page: navigation, theme, graph iframes, PNG composition |
| `src/tokens.css` | The design tokens, version 1.0: the only place a colour, size or time is set |
| `src/frame/` | What runs inside each graph iframe: libraries, runtime, `kit` and `kit.ui` |
| `src/host/parquet.js` | Reads Parquet tables. Its own chunk, `assets/quod-parquet.js`, built into a page only if a graph reads one |
| `build.js` | Bundles `src/host`, `src/frame` and the fonts into `dist/page` (part of `npm run build`) |

The text is in `index.html` itself, so the paper can be read without JavaScript. All links are relative,
so the same files work at `/` and at `/<repo>/`. Serve the folder over HTTP; `file://` does not work.

## Design tokens

`src/tokens.css` is a copy of the token file of Quod Design System 1.0; change it only by taking a newer copy.
`build.js` puts it at the head of `quod-page.css` and derives the `--q-*` names from it. Those are what graphs
receive as `theme.tokens` and what a host may read. They are literal colours, on `:root` (dark) and
`:root[data-theme="light"]`. The series colours keep their order: `--q-accent` lime, `--q-accent-2` pink,
`--q-accent-3` teal, `--q-cobalt` lilac.

`data-theme` on `<html>` sets the page, and on a figure it sets that figure alone.

## Navigation

The sidebar (a Contents drawer below 1024px) is the only navigation. **Publication** has the paper's sections and the
figures in its text; a Quod without a paper has no such group. **Data** has every figure, the tables, external tables,
machine-readable files, the citation and the AI prompt.

The page is one document that scrolls from the paper into Data, or from Data into the paper if the layout says so.
Nothing is hidden, so browser search and print find all of it, and a host may drop either script. The sidebar has the
groups in the same order and marks what is being read; `data-view` on `<html>` is `preprint` or `data`.

Every part has a link: `#preprint` and `#data` are the two halves and `#visualise` the figures in Data; `#s-…` is a
section, `#g-…` a graph, `#t-…` a table and `#data-…` a part of Data. These are public: do not rename them. The script
also takes `#publication`, `#figures`, `#tables`, `#files`, `#citation`, `#ai`, `#fig-<graph>`, and `#view=…` or
`?view=…` with any of these names. Without JavaScript the sidebar is unfolded.

## Host metadata

A host may describe other versions of a Quod by setting `window.__QUOD_HOST_META__`, or adding
`<script type="application/json" data-quod-versions>`, with
`{ "author": { "handle": "…", "url": "…" }, "versions": [{ "label": "v2", "url": "…", "current": true }] }`.
The page then shows a version menu and the handle under the title. A self-hosted copy shows neither.

## Download Quod

A host that serves a whole Quod as a `.zip` passes `downloadQuod` to `emitPageBundle` (or sets it on `PageModel`).
The page makes no `.zip` itself, so `quod-bio build` passes nothing and shows no button.

- `{ url, size?, filename? }`: a **Download Quod** button in the header and at the top of Data. `url` is an
  http(s) URL or a path on the same site; anything else shows no button. `size` is in bytes, and `filename` defaults
  to `<slug>.zip`. Where there are external tables, Data says that they are hosted elsewhere.
- `{ tooLarge: true, size?, limit? }`: no button, and a note in Data. Sizes are in bytes.

## Layout

`quod:layout` ([spec](../spec/SPEC.md), section 2.3) reaches `renderPage` as `PageModel.layout`, which a host that
builds its own model can fill with `layoutOf(crate)` from `cli/src/core/layout.ts`. Everything is arranged in the
HTML. The paper comes first and Data second; `focus: "data"`, or `focus: "figures"` where some graphs are not in the
text, puts Data first.

Each graph is on the page once, so `#g-<id>` always leads to the graph itself:

- With the paper first, the key figure is below the headline finding, graphs placed in `manuscript.md` are in the text,
  and Data lists the rest under Figures, or has no Figures part if there are none.
- With Data first, Data lists them all: the key figure, then the order of the layout.
- Where the text places a graph that is shown elsewhere, it keeps the caption and a link. The sidebar lists every figure.

A graph starts as it comes near the screen, or at once when a link leads to it.

## Graph sandbox

Without `preprint.json` or `manuscript.md`, an overview from the root dataset heads the page, above Data. Without
graphs, Data gives each table column statistics and its first 50 rows, computed at build time.

Graph code is untrusted. Each graph runs in an iframe with exactly `sandbox="allow-scripts"`, so it has an
opaque origin, and with the Content Security Policy in [the spec](../spec/SPEC.md) (section 4.1).

- The page builds the iframe from one `srcdoc` with the libraries and fonts inline, then sends the graph
  source, its declared inputs and the theme. After that they talk over a `MessagePort`. The page accepts
  only a status, a hover flag, an error text and exported image bytes. SVG is rebuilt from an allow list
  (`src/host/export-svg.js`) before it is saved.
- Neither the sandbox nor `connect-src` stops a frame from navigating itself, which could carry data out in
  a URL. The page's own policy, `frame-src 'none'`, blocks that. If the iframe loads a second document, it is
  removed.
- Parquet is decoded by the page, not in the iframe, in plain JavaScript: the policy allows neither WebAssembly
  nor workers. It is read with HTTP Range requests, or whole from a server without them. The iframe gets rows, as
  it does for CSV.
- WebRTC is not covered by the policy, so its constructors are removed before graph code runs.

`cli/test/page.test.ts` runs hostile graphs against this in a real Chrome. It uses the installed Chrome or
Edge, or one from `npx playwright install chromium`, and fails if there is none.
