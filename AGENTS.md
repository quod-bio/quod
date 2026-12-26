# Repository conventions

`quod-bio/quod` is the open source Quod standard, CLI and paper page. See `README.md` for
the layout and licences.

## Branches and pull requests

- Work on a feature branch and always open a pull request into `main`. Never push to `main`.
- Before merge, a pull request needs CI green and an independent cross-model review by the
  bot "independent cross-model reviewer", with its findings fixed.
- Before opening a pull request, run `npm run typecheck`, `npm run build` and `npm test`.

## Architecture invariants

- **Standard:** a Quod is an RO-Crate profile (`ro-crate-metadata.json`) that references
  Frictionless table schemas for column types and units.
- **Page:** `page/` is vanilla ES modules. No React.
- **Graph sandbox:** graph code runs only in opaque-origin iframes with exactly
  `sandbox="allow-scripts"` (never add `allow-same-origin`) and a Content Security Policy
  with `connect-src 'none'`. The curated libraries (Observable Plot, D3, Three.js) are bundled
  locally with esbuild; graphs load nothing from the network.
- **Public boundary:** the hosted service lives in the private `a private repository` repo. Never
  commit secrets, private Supabase keys, personal data or content copied from that repo.
