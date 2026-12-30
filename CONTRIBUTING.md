# Contributing to Quod

Thank you for contributing to `quod-bio/quod`. This repository contains the open-source Quod CLI,
MCP server, static paper viewer, example Quods, and the v0.1 Quod Standard.

Please follow the [Code of Conduct](CODE_OF_CONDUCT.md). Do not report security problems in a public
issue; [`SECURITY.md`](SECURITY.md) says how to report them.

## What lives here and licensing

This repository is dual licensed. Contributions are accepted under the licence of the directory
they modify:

| Path | Contents | Licence |
| --- | --- | --- |
| `cli/` | The `quod-bio` CLI and local stdio MCP server | [Apache-2.0](LICENSE) |
| `page/` | The static paper viewer | [Apache-2.0](LICENSE) |
| `python/` | The `quod-bio` Python library | [Apache-2.0](LICENSE) |
| `agents/` | Optional authoring guide for coding agents | [Apache-2.0](LICENSE) |
| `spec/` | The Quod Standard and JSON Schemas | [CC-BY-4.0](spec/LICENSE) |
| `examples/` | Example Quods and datasets | [CC-BY-4.0](examples/LICENSE) |

Do not contribute private data, secrets, keys, or material you do not have the right to licence
under these terms.

## Local setup and checks

Requires Node 20 or later (Node 20.6 or later to run the test suite).

```sh
npm ci
npm run typecheck
npm run build
npm test
```

All three checks (`typecheck`, `build`, and `test`) run in CI on Node 20 and 24 and must pass
before a pull request is merged.

The Python library needs Python 3.10 or later. Its tests use the built Node CLI to check the Quods it writes:

```sh
npm run build
python -m pip install -e "./python[all]" pytest
python -m pytest python/tests
```

## Workflow

1. Fork the repository or create a feature branch off `main`.
2. Keep pull requests small, focused, and easy to review. Open them against `main`.
3. Follow the repository conventions and architecture invariants in [`AGENTS.md`](AGENTS.md):
   - **Page viewer (`page/`):** vanilla ES modules only. No React.
   - **Graph sandbox:** graph code runs only in opaque-origin iframes with exactly
     `sandbox="allow-scripts"` (never `allow-same-origin`) and a CSP with `connect-src 'none'`.
     Curated libraries are bundled locally with esbuild; graphs load nothing from the network.
   - **Public boundary:** keep a clean boundary from private code, keys, hosted-service internals,
     and personal data.
   - **Naming:** use generic role terms in docs, comments, commits, and PR descriptions.
4. Make sure `npm run typecheck`, `npm run build`, and `npm test` pass locally before opening your
   PR.

## Proposing changes to the standard

Changes to `spec/` follow the lightweight RFC process documented in [`GOVERNANCE.md`](GOVERNANCE.md)
and [`spec/CONTRIBUTING.md`](spec/CONTRIBUTING.md).

- For small wording fixes, clarifications, or obvious schema bugs, open a pull request directly.
- For any change that affects what counts as a valid Quod, open a
  [Quod Standard issue](.github/ISSUE_TEMPLATE/standard-feedback.yml) first so the use case, compatibility
  impact, and standards alignment can be discussed before implementation.

## Ways to contribute right now

- **Report bugs:** use the [tooling bug form](.github/ISSUE_TEMPLATE/tooling-bug.yml) for the CLI, viewer,
  Python library, MCP server or examples.
- **Suggest a feature:** use the [tooling proposal form](.github/ISSUE_TEMPLATE/tooling-feature.yml).
- **Ask a question:** join us on [Discord](https://discord.gg/mCPzFCGhs).
- **Refine the standard:** propose FAIR, RO-Crate 1.3, or Frictionless Table Schema improvements
  via a Spec RFC.
- **Add example Quods:** contribute real papers or datasets with explicit `CC-BY-4.0` or `CC0-1.0`
  licences and verified sources.
- **Improve documentation:** help improve guides and reference docs in
  [`quod-bio/docs`](https://github.com/quod-bio/docs) (published at
  [docs.quod.bio](https://docs.quod.bio)).
