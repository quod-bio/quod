# Governance

`quod-bio/quod` is in early v0.1 open development. This document describes how the project is
stewarded, how the standard evolves, and how versioning works—kept intentionally lightweight so it
matches the project's stage.

## Stewardship and open principles

`quod-bio/quod` is stewarded by Quod under dual open licences: [Apache-2.0](LICENSE) for code
(`cli/`, `page/`, `agents/`) and [CC-BY-4.0](spec/LICENSE) for the standard (`spec/`) and
examples (`examples/`).

We make a **no-lock-in commitment**:

- The Quod Standard composes existing open-science specifications—[RO-Crate 1.3](https://w3id.org/ro/crate/1.3),
  [Frictionless Table Schema](https://datapackage.org/standard/table-schema/), and
  [Croissant](https://mlcommons.org/working-groups/data/croissant/)—rather than inventing a closed
  format.
- Any Quod can be created, validated, viewed, and self-hosted with the open-source CLI and static
  viewer without using the hosted `quod.bio` service.
- Standard URIs and schemas remain public and versioned so published Quods stay readable over time.

## Spec RFC process

Changes to `spec/` follow three steps (see [`spec/CONTRIBUTING.md`](spec/CONTRIBUTING.md) for
schema and test details):

1. **Open a Spec RFC issue** using the [Quod Standard form](.github/ISSUE_TEMPLATE/standard-feedback.yml).
   Explain the scientific or tooling use case, backwards-compatibility impact, and alignment with
   RO-Crate, Frictionless, and FAIR principles.
2. **Community discussion and maintainer review.** Once the project is public, non-trivial spec
   changes target a **7-day comment window** so researchers, tool authors, and maintainers can
   weigh in before agreement.
3. **Implement in a single PR.** Update `spec/SPEC.md`, the JSON Schemas in `spec/schema/`,
   conformance tests in `cli/test/`, and any affected examples together.

Small editorial fixes, clarifications, and obvious schema bugs may go straight to a pull request
without an RFC.

## Decision making

At v0.1, maintainers appointed by Quod review pull requests and make final calls on merges,
seeking consensus through public GitHub issues and PR reviews. Decisions and rationale are recorded
in the issue or PR thread. As the contributor base grows, governance will expand to reflect active
community maintainers.

## Versioning policy

How a release is made is described in [`RELEASING.md`](RELEASING.md).

- **CLI and viewer (`quod-bio` npm package):** semantic versioning (`0.1.x` for bug fixes and
  compatible improvements). While on `0.x`, minor versions (`0.2.0`, `0.3.0`) may introduce
  breaking changes with clear release notes.
- **The Quod Standard (`spec/`):** conservative, versioned profile URIs
  (`https://quod.bio/spec/v0.1`, `https://quod.bio/spec/v0.2`, `https://quod.bio/spec/v1.0`) and
  matching namespaces (`https://quod.bio/ns/vX.Y#`).
  - Within a version (such as `v0.1`), changes are additive or clarifying so previously valid Quods
    remain valid.
  - Breaking changes require a new version URI and namespace so already-published Quods remain
    valid against the version they declare.

## Planned v0.2 graduation of `spec/`

During **v0.1**, `spec/` lives inside `quod-bio/quod/spec/` so that the standard, JSON Schemas,
CLI validator, viewer, and examples can be changed and tested atomically in a single repository.

At **v0.2**—alongside multi-language implementations such as a Python SDK and Parquet support—the
plan is to graduate `spec/` into its own standalone **`quod-bio/spec`** repository with a
language-agnostic conformance test suite. Canonical `https://quod.bio/spec/*` URIs will be
preserved across the move so existing Quods and references continue to resolve without change.
