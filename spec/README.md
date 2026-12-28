# spec

The Quod Standard v0.1: a profile of RO-Crate 1.1 (`ro-crate-metadata.json`) that references Frictionless table
schemas for column types and units.

- [`SPEC.md`](SPEC.md): the standard
- [`schema/`](schema/): JSON Schemas (draft 2020-12) for
  [`ro-crate-metadata.json`](schema/quod-crate.schema.json), [`preprint.json`](schema/quod-preprint.schema.json) and
  [table schemas](schema/quod-table.schema.json)
- [`conformance/`](conformance/): small Quods, valid and invalid, to test a validator or reader against
- [`CONTRIBUTING.md`](CONTRIBUTING.md): how to propose changes

## Layout and v0.2 graduation

During **v0.1**, `spec/` lives inside `quod-bio/quod` so the standard, schemas, CLI validator, and
examples are tested atomically. At **v0.2**, `spec/` is planned to graduate into a standalone
`quod-bio/spec` repository with a language-agnostic conformance suite, preserving the canonical
`https://quod.bio/spec/*` URIs. See [`../GOVERNANCE.md`](../GOVERNANCE.md) and
[`../CONTRIBUTING.md`](../CONTRIBUTING.md).

Licensed under [CC-BY-4.0](LICENSE).
