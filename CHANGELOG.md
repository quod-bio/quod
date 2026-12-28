# Changelog

All notable changes to this project are recorded here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). See the
[versioning policy](GOVERNANCE.md#versioning-policy).

## [0.1.0] - Unreleased

### Added

- **Standard (v0.1):** an [RO-Crate profile with Frictionless table schemas](spec/SPEC.md) for a paper,
  its data and its graphs, with the paper's text in `manuscript.md` or `preprint.json`.
- **Tables:** CSV and Parquet, each with a table schema, and external tables that are described in the
  Quod and hosted elsewhere.
- **CLI (`quod-bio`):** `init` (blank, `--from-dir` or `--from-doi`), `check` (with optional remote and
  checksum verification), `build`, `dev`, `publish` to GitHub Pages or quod.bio, `login` and `logout`.
- **Viewer:** a static page with the paper, live sandboxed graphs with PNG and SVG export, and the data
  with its schemas. Builds include Croissant metadata and `llms.txt`.
- **MCP server:** `quod-bio mcp`, a local, read-only stdio server to inspect a Quod, list, query and
  summarise its tables, check it and read its paper.
- **Python library (`quod_bio`):** [open and author Quods](python/README.md), load tables into pandas,
  Polars or Arrow, download files with size and checksum verification, and add local and external
  tables.
- **Examples:** two real papers as Quods, in [`examples/`](examples/README.md).

[0.1.0]: https://github.com/quod-bio/quod/commits/main
