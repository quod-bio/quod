# Repository conventions

`quod-bio/quod` is the open source Quod standard, CLI and paper page. See `README.md` for
the layout and licences.

## Branches and pull requests

- Work on a feature branch and always open a pull request into `main`. Never push to `main`.
- Before merge, a pull request needs CI green and an independent cross-model review, with its
  findings fixed.
- Before opening a pull request, run `npm run typecheck`, `npm run build` and `npm test`.

## Naming

- Never include personal bot names or internal AI model/vendor names in repository files, code
  comments, docs, or commit/PR text (including `Co-Authored-By` trailers). Use generic role
  terms (`builder`, `architect`, `independent cross-model reviewer`, `coding agent`) instead.
  Legitimate user-facing AI assistant links and buttons, standard tool discovery shims such as
  `CLAUDE.md`, and scientific content inside `examples/` are exempt.

## Architecture invariants

- **Standard:** a Quod is an RO-Crate profile (`ro-crate-metadata.json`) that references
  Frictionless table schemas for column types and units.
- **Page:** `page/` is vanilla ES modules. No React.
- **Graph sandbox:** graph code runs only in opaque-origin iframes with exactly
  `sandbox="allow-scripts"` (never add `allow-same-origin`) and a Content Security Policy
  with `connect-src 'none'`. The curated libraries (Observable Plot, D3, Three.js) are bundled
  locally with esbuild; graphs load nothing from the network.
- **Public boundary:** keep a clean boundary from private code and keys. Never commit
  secrets, private Supabase keys, personal data or content copied from private code.
