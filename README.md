# Quod Open Source v0.1

The open access format for Quod's repository: turn a paper and its data into a public
Quod page with custom graphs.

**Status:** early scaffold. The CLI commands are placeholders and `quod-bio` is not yet on npm.

## Layout

| Path | Contents | Licence |
| --- | --- | --- |
| `spec/` | The Quod standard (RO-Crate profile with Frictionless table schemas) | CC-BY-4.0 |
| `cli/` | The `quod-bio` command line tool | Apache-2.0 |
| `page/` | The static page viewer | Apache-2.0 |
| `agents/` | Instructions for coding agents | Apache-2.0 |
| `examples/` | Example datasets and docs | CC-BY-4.0 |

## Planned commands

| Command | Purpose |
| --- | --- |
| `quod-bio init` | Start a new Quod from a paper and its data |
| `quod-bio check` | Validate a Quod against the spec |
| `quod-bio build` | Build the static page |
| `quod-bio dev` | Preview the page locally |
| `quod-bio login` / `logout` | Sign in to or out of quod.bio |
| `quod-bio publish` | Publish to GitHub Pages or quod.bio |

## Development

Requires Node 20 or later (20.6 or later to run the tests).

```sh
npm ci
npm run typecheck
npm run build
npm test
node dist/cli/index.js --help
```

## Licence

Dual licensed. Code is [Apache-2.0](LICENSE). The standard in [`spec/`](spec/LICENSE) and the
datasets and docs in [`examples/`](examples/LICENSE) are
[CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/).
