# Quod Open Source v0.1

An open toolchain for developers and computational researchers: turn a paper and its data
into a validated, machine-readable package with an interactive page. A CLI with a local MCP
server, an open standard and a static viewer.

**Status:** v0.1, of both the [standard](spec/SPEC.md) and the `quod-bio` npm package.

[Website](https://quod.bio) · [Documentation](https://docs.quod.bio) ·
[Discord](https://discord.gg/mCPzFCGhs) · [Bluesky](https://bsky.app/profile/quod-bio.bsky.social)

![A built Quod page shown twice: the paper's title, authors, headline finding and abstract on the left, and a live graph of basal activity across human GPCRs on the right](docs/quod-preview.png)

<sub>The page `quod-bio build` makes from [`examples/gpcr-basal-activity`](examples/gpcr-basal-activity/) (CC BY 4.0).</sub>

## Quick start

There are two ways in: the [command line tool](#command-line) to build a Quod's page, and the
[Python library](#python) to read and author Quods from your analysis code.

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

## Writing the paper in Markdown

Put the paper's text in `manuscript.md` and list it in the root `hasPart`. It is GitHub Flavored Markdown with
footnotes and LaTeX math, and `![Caption](graphs/fig1.js)` places a live graph in the text. See
[the spec](spec/SPEC.md#32-manuscriptmd) and
[a complete small example](cli/test/fixtures/markdown-paper/).

## Large tables

A table in `data/` can be Parquet instead of CSV, with the same kind of schema beside it. A graph that reads one
fetches only the columns it lists in `inputs.tableColumns`. A table too large to ship can stay where it is published:
give its `quod:fullData` entry a `tableName`, `schema` and `encodingFormat`, and the page, `llms.txt` and MCP server
describe its columns without downloading it. See [the spec](spec/SPEC.md#21-parquet-tables).

```sh
quod-bio check                                  # offline
quod-bio check --verify-remote                  # also: is each external table there, with this size and schema?
quod-bio check --verify-remote --verify-sha256  # also download each one and compare its checksum
```

## Toolchain

| Path | Contents | Licence |
| --- | --- | --- |
| `cli/` | The `quod-bio` command line tool and MCP server | Apache-2.0 |
| `python/` | [The Python library](python/README.md), `import quod_bio`: read and author Quods | Apache-2.0 |
| `spec/` | [The Quod standard](spec/SPEC.md): an RO-Crate profile with Frictionless table schemas | CC-BY-4.0 |
| `page/` | The static page viewer | Apache-2.0 |
| `examples/` | [Example Quods](examples/README.md) | CC-BY-4.0 |
| `agents/` | Optional [authoring guide for AI agents](agents/AGENTS.md) | Apache-2.0 |

## Commands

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

## Examples

Two real papers as Quods, each runnable from a clone with `npx quod-bio dev <folder>`:

- [`examples/culex-pipiens-pangenome`](examples/culex-pipiens-pangenome/): the pangenome of the
  _Culex pipiens_ mosquito complex.
- [`examples/gpcr-basal-activity`](examples/gpcr-basal-activity/): basal activity across human
  GPCRs and a GPR161 mutational scan.

## Publishing to GitHub Pages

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

## Publishing to quod.bio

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

## Development

Requires Node 20 or later (20.6 or later to run the tests).

```sh
npm ci
npm run typecheck
npm run build
npm test
node dist/cli/index.js --help
```

## Community

- [Discord](https://discord.gg/mCPzFCGhs): questions, help and discussion.
- [Bluesky](https://bsky.app/profile/quod-bio.bsky.social): news and releases.
- [docs.quod.bio](https://docs.quod.bio): guides and reference.

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems
privately, as [`SECURITY.md`](SECURITY.md) describes.

## Contributing & Governance

Contributions to the CLI, viewer, standard, and examples are welcome. See
[`CONTRIBUTING.md`](CONTRIBUTING.md) for local setup, licensing, and PR workflow, and
[`GOVERNANCE.md`](GOVERNANCE.md) for stewardship, the Spec RFC process, versioning, and the
planned v0.2 graduation of `spec/` to `quod-bio/spec`. More on the open-source project at
[quod.bio/open-source](https://quod.bio/open-source). Changes are listed in [`CHANGELOG.md`](CHANGELOG.md).

## Licence

Dual licensed. Code is [Apache-2.0](LICENSE). The standard in [`spec/`](spec/LICENSE) and the
datasets and docs in [`examples/`](examples/LICENSE) are
[CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/).
