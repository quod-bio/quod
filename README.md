# Quod Open Source v0.1

An open toolchain for developers and computational researchers: turn a paper and its data
into a validated, machine-readable package with an interactive page. A CLI with a local MCP
server, an open standard and a static viewer.

**Status:** the [standard](spec/SPEC.md) is at v0.1. The CLI commands are placeholders, the
viewer is not yet written and `quod-bio` is not yet on npm.

Full documentation lives on [quod.bio](https://quod.bio).

## Toolchain

| Path | Contents | Licence |
| --- | --- | --- |
| `cli/` | The `quod-bio` command line tool and MCP server | Apache-2.0 |
| `spec/` | [The Quod standard](spec/SPEC.md): an RO-Crate profile with Frictionless table schemas | CC-BY-4.0 |
| `page/` | The static page viewer | Apache-2.0 |
| `examples/` | Example Quods | CC-BY-4.0 |
| `agents/` | Optional [authoring guide for AI agents](agents/AGENTS.md) | Apache-2.0 |

## Planned commands

| Command | Purpose |
| --- | --- |
| `quod-bio init` | Start a new Quod from a paper and its data |
| `quod-bio check` | Validate a Quod against the spec |
| `quod-bio build` | Build the static page |
| `quod-bio dev` | Preview the page locally |
| `quod-bio mcp` | Start a local stdio MCP server for this Quod |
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
