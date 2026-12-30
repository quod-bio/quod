<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg">
    <img alt="Quod — Living Preprints. Better Open Science." src="assets/banner-light.svg">
  </picture>
</p>

# Quod

Quod is an open-source standard and toolchain for living preprints and structured scientific datasets.
It is built on existing FAIR standards (RO-Crate 1.3 LTS), with zero lock-in. Scientists and open-source
contributors are welcome.

[Website](https://quod.bio) · [Docs](https://docs.quod.bio) ·
[Discord](https://discord.gg/mCPzFCGhs) · [Bluesky](https://bsky.app/profile/quod-bio.bsky.social) ·
[Spec](spec/SPEC.md)

- [x] [Open FAIR standard](spec/SPEC.md): `RO-Crate 1.3`, `Frictionless` and `Croissant`.
- [x] [Typed data tables](spec/SPEC.md#21-parquet-tables): `CSV`, `Parquet` and schema-validated pointers to
  [external tables](spec/SPEC.md#22-external-tables).
- [x] [Sandboxed interactive figures](spec/SPEC.md#41-sandbox-and-host): `SVG` and `WebGL` under
  `sandbox="allow-scripts"`, with PNG export and SVG export for vector figures.
- [x] [Offline-first CLI](https://docs.quod.bio/cli/overview): `npx quod-bio` to `init`, `check`, `dev`,
  `build` and `publish`.
- [x] [Notebook-first Python SDK](python/README.md): `import quod_bio`, then pandas, Polars or Arrow.
- [x] [Local MCP server](https://docs.quod.bio/cli/mcp) (`npx quod-bio mcp`) and `llms.txt` for AI assistants.
- [x] [Versioned hosting](https://docs.quod.bio/publishing/quod-hosted) on `quod.bio`, or
  [self-host on GitHub Pages](https://docs.quod.bio/publishing/github-pages).
- [ ] Web Quod Creator and Auto-Graph Studio *(in progress)*.
- [ ] Executable claim checks *(v0.2 roadmap)*.

## Documentation

Full documentation is at **[docs.quod.bio](https://docs.quod.bio)**.

- [Quickstart](https://docs.quod.bio/quickstart)
- [The Quod standard](spec/SPEC.md) and its [overview](https://docs.quod.bio/standard/overview)
- [Command line](https://docs.quod.bio/cli/overview) and [MCP server](https://docs.quod.bio/cli/mcp)
- [Writing graphs](https://docs.quod.bio/graphs/authoring)
- [Python library](python/README.md)
- [Authoring guide for AI agents](agents/AGENTS.md)

To contribute, start with [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Shared on Quod badge

Published your work on quod.bio? Add the badge to your own repository and link it to your Quod. Replace
`handle/slug` with your Quod's address:

```md
[![Shared on Quod](https://raw.githubusercontent.com/quod-bio/quod/main/assets/shared-on-quod.svg)](https://quod.bio/handle/slug)
```

To match the reader's light or dark theme:

```html
<a href="https://quod.bio/handle/slug">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/quod-bio/quod/main/assets/shared-on-quod-dark.svg">
    <img alt="Shared on Quod" src="https://raw.githubusercontent.com/quod-bio/quod/main/assets/shared-on-quod.svg">
  </picture>
</a>
```

## Community & Support

- [Discord](https://discord.gg/mCPzFCGhs): questions, help and discussion.
- [GitHub Issues](https://github.com/quod-bio/quod/issues): bugs and proposals for the standard.
- [Bluesky](https://bsky.app/profile/quod-bio.bsky.social): news and releases.
- [`SECURITY.md`](SECURITY.md): how to report a security problem privately. Do not open a public issue.

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Quick start

### Command line

With Node 20 or later:

```sh
npx quod-bio init my-paper   # a starter Quod to replace with your paper and data
cd my-paper
npx quod-bio check           # validate it against the standard
npx quod-bio dev             # preview at http://127.0.0.1:4173
npx quod-bio build           # write the static site to dist/
```

A Quod does not need a paper or graphs. To start from your own files:

```sh
npx quod-bio init my-data --from-dir ./csvs          # a dataset Quod, with table schemas inferred
npx quod-bio init my-paper --from-doi 10.1101/...    # a bioRxiv or medRxiv preprint's metadata
```

The two options combine. `--from-doi` uses the bioRxiv API and needs a CC BY 4.0 or CC0 1.0 preprint. Column
descriptions, `quod:sources` and the headline finding are left as placeholders for you to replace.

### Python

With Python 3.10 or later:

```sh
pip install quod-bio              # read and author Quods
pip install "quod-bio[pandas]"    # adds table.to_pandas()
```

```python
import quod_bio

# Open a Quod: a folder, a URL, or "handle/slug" on quod.bio.
q = quod_bio.open("examples/gpcr-basal-activity")       # from a clone of this repository
df = q.tables["gpcrome_basal"].to_pandas()
top = df.nlargest(30, "basal_camp_score")[["symbol", "basal_camp_score"]]

# Start a new Quod and add a table to it.
new = quod_bio.init("my-quod", title="The most active receptors", authors=["Ada Lovelace"])
new.add_table("top_receptors", top, descriptions={"symbol": "Gene symbol."})
```

Check and preview what you wrote with `npx quod-bio check my-quod` and `npx quod-bio dev my-quod`.
The [Python guide](python/README.md) covers Polars, Parquet, external tables and private Quods.

<details>
<summary><b>All commands</b></summary>

| Command | Purpose |
| --- | --- |
| `quod-bio init` | Start a new Quod from a paper and its data |
| `quod-bio check` | Validate a Quod against the spec |
| `quod-bio build` | Build the static page |
| `quod-bio dev` | Preview the page locally |
| `quod-bio mcp` | Start a local stdio MCP server for this Quod |
| `quod-bio login` | Sign in to quod.bio |
| `quod-bio logout` | Sign out of quod.bio |
| `quod-bio publish` | Publish to GitHub Pages or quod.bio |

`quod-bio <command> --help` lists each command's options.

</details>

<details>
<summary><b>Writing the paper in Markdown</b></summary>

Put the paper's text in `manuscript.md` and list it in the root `hasPart`. It is GitHub Flavored Markdown with
footnotes and LaTeX math, and `![Caption](graphs/fig1.js)` places a live graph in the text. See
[the spec](spec/SPEC.md#32-manuscriptmd) and
[a complete small example](cli/test/fixtures/markdown-paper/).

</details>

<details>
<summary><b>Arranging the page</b></summary>

`quod:layout` on the root dataset of `ro-crate-metadata.json` is optional. It chooses the view the page opens on, the
order of sections and figures, and one key figure to show live below the headline finding:

```json
"quod:layout": { "focus": "manuscript", "sections": ["abstract", "results"], "figures": ["fig2", "fig1"], "heroFigure": "fig2" }
```

Sections and figures that are not listed follow in their usual order, and `quod-bio check` reports names that do not
exist. See [the spec](spec/SPEC.md#23-layout).

</details>

<details>
<summary><b>Large tables: Parquet and external files</b></summary>

A table in `data/` can be Parquet instead of CSV, with the same kind of schema beside it. A graph that reads one
fetches only the columns it lists in `inputs.tableColumns`. A table too large to ship can stay where it is published:
give its `quod:fullData` entry a `tableName`, `schema` and `encodingFormat`, and the page, `llms.txt` and MCP server
describe its columns without downloading it. See [the spec](spec/SPEC.md#21-parquet-tables).

```sh
quod-bio check                                  # offline
quod-bio check --verify-remote                  # also: is each external table there, with this size and schema?
quod-bio check --verify-remote --verify-sha256  # also download each one and compare its checksum
```

</details>

<details>
<summary><b>Publishing to GitHub Pages</b></summary>

Run these from a Quod folder inside a git repository:

```sh
quod-bio publish --to github-pages --dry-run   # show the target and live URL, push nothing
quod-bio publish --to github-pages             # build and push to the gh-pages branch
quod-bio publish --to github-pages --workflow  # write a GitHub Actions workflow instead
```

Publishing adds a commit holding only the built site to `gh-pages` (`--branch`) on `origin`
(`--remote`). Your working tree, index and checked-out branch are left alone. A branch that
`quod-bio` did not publish is only replaced with `--force`. The base path is detected from the
remote URL, or is `/` when the branch has a `CNAME` file; set it with `--base`. A custom domain's
`CNAME` file on the branch is kept when you publish again.

In the repository's Settings > Pages, set the source to the `gh-pages` branch, or to GitHub
Actions if you use `--workflow`. The workflow runs `quod-bio` from npm. `--force` overwrites an existing workflow file.

</details>

<details>
<summary><b>Publishing to quod.bio</b></summary>

```sh
quod-bio login                        # sign in through your browser
quod-bio publish --to quod --dry-run  # list what would be uploaded, send nothing
quod-bio publish --to quod
quod-bio publish --to quod --visibility unlisted  # or private, or public
quod-bio logout
```

The page is published under your handle and the Quod's `quod:slug`, at
`https://quod.bio/<handle>/<slug>`. Each publish is a new, immutable version, also pinned at
`https://quod.bio/<handle>/<slug>/v/<n>`.

Files are streamed straight to storage, and only new or changed ones are sent. A file may be up
to 5 GiB (`ro-crate-metadata.json` and `preprint.json` 5 MiB) and a version up to 1000 files;
your account's storage quota also applies.

`--visibility` is `public`, `unlisted` or `private`. Omit it to keep a repository's current
visibility; a new one is public. A first unlisted publish prints a shareable link once. A public
page needs a CC BY 4.0 or CC0 1.0 licence. With `--visibility private` or `unlisted`, the Quod
may leave the licence out while it is a draft; pass the flag on each publish of such a draft.
`quod-bio check` on its own always asks for the licence.

</details>

## How it works

A Quod is a plain folder. You can read it, diff it and host it without any Quod service.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/quod-architecture-dark.svg">
    <img alt="How Quod works: a Quod folder of manuscript, tables, schemas, graphs and ro-crate-metadata.json, built on RO-Crate 1.3, Frictionless Table Schema, Croissant and KaTeX, and used by the static viewer, the Python SDK, the MCP server and llms.txt, and hosting on quod.bio or GitHub Pages." src="docs/quod-architecture-light.svg">
  </picture>
</p>

> If an open standard exists with an open licence, we adopt it rather than inventing a proprietary format.

Where none does, the [standard](spec/SPEC.md) adds a small profile of its own, openly licensed under CC BY 4.0.

- **[RO-Crate 1.3](https://w3id.org/ro/crate/1.3):** `ro-crate-metadata.json` records authors, licence,
  files and provenance.
- **[Frictionless Table Schema](https://datapackage.org/standard/table-schema/):** each table in `data/` has
  column types, units and descriptions.
- **CSV and [Apache Parquet](https://parquet.apache.org/):** the tables themselves, one canonical file each.
- **[GitHub Flavored Markdown](https://github.github.com/gfm/):** `manuscript.md` holds the paper's text. An
  imported preprint uses `preprint.json` instead.
- **[Croissant](https://mlcommons.org/working-groups/data/croissant/):** `quod-bio build` generates dataset
  metadata that machine-learning tools can read.
- **[KaTeX](https://katex.org/):** LaTeX math, typeset when the page is built.
- **Browser sandbox:** each graph in `graphs/` runs in an iframe with `sandbox="allow-scripts"` and no
  network access.
- **[Model Context Protocol](https://modelcontextprotocol.io/) and `llms.txt`:** read-only ways for AI
  assistants to read a Quod.

## Packages and status

Quod is at v0.1.

| Component | What it is | Directory | Licence | Status |
| --- | --- | --- | --- | --- |
| CLI `quod-bio` | Create, check, preview, build and publish | [`cli/`](cli/) | Apache-2.0 | v0.1, unreleased |
| Python SDK `quod_bio` | Read and author Quods | [`python/`](python/README.md) | Apache-2.0 | v0.1, unreleased |
| Quod Standard | RO-Crate profile and JSON Schemas | [`spec/`](spec/SPEC.md) | [CC-BY-4.0](spec/LICENSE) | v0.1 |
| Static viewer | The page for a Quod | [`page/`](page/) | Apache-2.0 | v0.1, unreleased |
| MCP server | `quod-bio mcp`, local and read-only | [`cli/`](cli/) | Apache-2.0 | v0.1, unreleased |
| Examples | Real papers as Quods, runnable from a clone | [`examples/`](examples/README.md) | [CC-BY-4.0](examples/LICENSE) | Two examples |

## Development

Requires Node 20 or later (20.6 or later to run the tests).

```sh
npm ci
npm run typecheck
npm run build
npm test
node dist/cli/index.js --help
```

## Contributing & Governance

Contributions to the CLI, viewer, standard, and examples are welcome. See
[`CONTRIBUTING.md`](CONTRIBUTING.md) for local setup, licensing, and PR workflow, and
[`GOVERNANCE.md`](GOVERNANCE.md) for stewardship, the Spec RFC process, versioning, and the
planned v0.2 graduation of `spec/` to `quod-bio/spec`. More on the open-source project at
[quod.bio/open-source](https://quod.bio/open-source). Changes are listed in [`CHANGELOG.md`](CHANGELOG.md), and
[`RELEASING.md`](RELEASING.md) describes how releases are made.

## Licence

Dual licensed. Code is [Apache-2.0](LICENSE). The standard in [`spec/`](spec/LICENSE) and the
datasets and docs in [`examples/`](examples/LICENSE) are
[CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/).
