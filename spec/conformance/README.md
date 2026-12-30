# Conformance suite

Small Quods that a reader or validator of the [Quod standard](../SPEC.md) can test itself against, in any
language. `cli/test/conformance.test.ts` runs them against the `quod-bio` CLI.

| Path | What it is |
| --- | --- |
| `cases.json` | Every case and what a validator must say of it |
| `valid/<case>/` | Quods that pass |
| `invalid/<case>/` | Quods that fail, each for one reason |
| `expected/<case>/rows.json` | Rows of each table of a valid Quod, as `{ table: Row[] }` |
| `expected/<case>/croissant.json`, `llms.txt` | What a build of it must write, byte for byte |
| `generate.py` | Writes all of this except the last two |

## Cases

`cases.json` holds `{ "cases": [...] }`. Each case has:

| Key | Meaning |
| --- | --- |
| `path`, `about` | The Quod's folder, and what it tests |
| `ok` | Whether it is valid |
| `summary` | Valid Quods: counts of tables, rows, other files and graphs |
| `errors` | Invalid Quods: every `{ file, rule }` that must be reported. Wording is up to the validator |
| `warnings` | `{ file, rule }` to report without failing. Absent: none |
| `pad` | `{ path, size }`. In a copy of the Quod, first insert zero bytes before the footer of this Parquet file to bring it to `size` bytes. Its columns are unchanged, and no large file has to be kept here |

| Rule | Broken when |
| --- | --- |
| `one-file-per-table` | A table is both a CSV and a Parquet file |
| `missing-schema` | `data/<name>.schema.json` is not there, for a local or an external table |
| `columns` | Column names or their order differ from the schema |
| `column-type` | A Parquet column cannot hold the schema's type |
| `nested-column` | A Parquet column is a list, struct or map |
| `primary-key` | A key is missing or repeated |
| `finite` | A number is NaN or infinite |
| `exact-integer` | An integer is outside ±(2^53 − 1) |
| `cell-type` | A CSV cell does not fit its type |
| `codec` | A Parquet file uses a compression other than snappy, zstd or gzip |
| `not-parquet` | A `.parquet` file is something else |
| `json-path` | A Parquet table has `quod:jsonPath` |
| `table-name-unique` | An external table shares its name with another table |
| `sha256`, `https`, `encoding-format` | That property of an external table is not valid |
| `local-inputs` | A graph names an external table in `quod:inputs` |
| `table-columns` | `tableColumns` names a column its table does not have |
| `layout-focus` | `quod:layout` `focus` is not `manuscript`, `figures` or `data` |
| `layout-graph` | `figures` or `heroFigure` names a graph the Quod does not have |
| `layout-section` | `sections` names a section the paper does not have |
| `layout-same-section` | `sections` names one section by both its slug and its title |
| `layout-unique` | `figures` or `sections` repeats a name |
| `layout-name` | `figures`, `sections` or `heroFigure` has an empty name |
| `layout-no-paper` | `sections` is not empty in a Quod without paper text |
| `layout-property` | `quod:layout` has any other property |
| `context` | `@context` is not that of RO-Crate 1.3 |
| `descriptor-version`, `descriptor-conforms` | The descriptor's `conformsTo` names another RO-Crate version, or is not that one reference |
| `root-conforms`, `root-conforms-value` | The root dataset's `conformsTo` is missing, or does not name the Quod profile |
| `unknown-profile` | A profile the root dataset names has no entity |
| `profile-entity`, `profile-type` | The Quod profile's entity is missing, or is not a `CreativeWork` and `Profile` |
| `large-graph-table` | Warning: a graph reads a Parquet table of more than 25 MiB |

## Changing the suite

```sh
uv run spec/conformance/generate.py                         # the Quods, cases.json and rows.json
npm run build && UPDATE_GOLDENS=1 npx tsx --test cli/test/conformance.test.ts   # croissant.json and llms.txt
```

Review the diff of `expected/` as you would code. All values are synthetic.
