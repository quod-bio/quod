# Changing the Quod standard

The standard is developed in the open at [`quod-bio/quod`](https://github.com/quod-bio/quod).

## Proposing a change

1. **Small fixes** (wording, examples, schema bugs): open a pull request.
2. **Anything that changes what is a valid Quod** (a new property, a new file type, a change to the runtime
   contract): first open an issue titled `RFC: <change>`. State the paper or dataset that needs it, the proposed
   JSON or API, and what happens to existing Quods.
3. Once agreed, open a pull request that changes [`SPEC.md`](SPEC.md), [`schema/`](schema/), the tests, the
   [agent playbook](../agents/AGENTS.md) and any affected [example](../examples/) together.

## Backwards compatibility

- Within v0.1, only additive or clarifying changes: every Quod that was valid stays valid. A fix that rejects a
  previously accepted crate must say so and explain why it was never intended.
- A breaking change gets a new version: new profile URI (`https://quod.bio/spec/vX.Y`), namespace
  (`https://quod.bio/ns/vX.Y#`) and, for `preprint.json`, a new `schema` value.
- Unknown `quod:` properties are rejected by the schema. Propose them rather than inventing them. Other
  schema.org properties allowed by RO-Crate are fine.

## Schema tests

Every schema rule needs a test in `cli/test/`: the example Quods pass, and a minimal broken input fails.
Run `npm run typecheck`, `npm run build` and `npm test` before opening the pull request.

## Licensing

Contributions to `spec/` are licensed [CC-BY-4.0](LICENSE). By opening a pull request you agree to that.
Do not include private data, keys or text you cannot license.
