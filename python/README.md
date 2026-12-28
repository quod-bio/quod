# quod-bio for Python

Read and author [Quods](https://quod.bio): a paper or dataset as validated, machine-readable files
([the standard](https://github.com/quod-bio/quod/blob/main/spec/SPEC.md)).

```sh
pip install quod-bio                # CSV tables, files and authoring
pip install "quod-bio[pandas]"      # table.to_pandas()
pip install "quod-bio[polars]"      # table.to_polars()
pip install "quod-bio[parquet]"     # Parquet tables and table.to_arrow()
pip install "quod-bio[all]"         # all of the above
```

Python 3.10 or later. This is a library only; the command line tool is `npx quod-bio`.

## Open a Quod

```python
import quod_bio

q = quod_bio.open("handle/slug")                      # on quod.bio
q = quod_bio.open("handle/slug", version=1)           # pinned: the same data after a republish
q = quod_bio.open("https://quod.bio/handle/slug/v/1") # or any static host's URL
q = quod_bio.open("./my-quod")                        # a folder

q.title, q.authors, q.license, q.doi, q.version
q.metadata        # ro-crate-metadata.json as a dict
q.tables          # {name: Table}
q.files           # {fileKey: entity} of non-tabular files in data/
q.full_data       # quod:fullData entries: files hosted elsewhere
q.graphs          # graph entities
```

`q.version` is `None` when nothing says which version this is, such as for a folder.

## Tables

```python
table = q.tables["measurements"]

print(table.describe())       # columns, types, units, descriptions
table.columns                 # ["sample", "value"]
table.units                   # {"value": "nM"}
table.primary_key             # ["sample"] or None
table.row_count               # None if it cannot be told without downloading
table.location, table.format  # "local" or "external", "csv" or "parquet"
table.schema                  # data/measurements.schema.json

df = table.to_pandas()
df = table.to_polars(columns=["sample", "value"])
arrow = table.to_arrow()
```

Types come from the table schema, for CSV and Parquet alike:

| Field type | pandas | Polars |
| --- | --- | --- |
| `string` | `string` | `String` |
| `integer` | `Int64` | `Int64` |
| `number` | `float64` | `Float64` |
| `boolean` | `boolean` | `Boolean` |
| `date` | `datetime64[s]` | `Date` |
| `datetime` | `datetime64`, UTC if the values have a time zone | `Datetime`, likewise |

A CSV column that has datetimes both with and without a time zone is read as UTC, with a warning.
Units and provenance stay on `table` and in `q.metadata`; DataFrames carry no hidden attributes.

## Files

`q.fetch` downloads any file once, checks its size and SHA-256, and returns its path. It takes the
`tableName` or `name` of a `quod:fullData` entry, a table's name, or a file's `quod:fileKey`.

```python
path = q.fetch("reads.h5ad")
path = q.fetch("all_reads")                 # an external table
path = q.fetch("reads.h5ad", refresh=True)  # download again
path = q.fetch("reads.h5ad", verify=False)  # skip the checks
```

Downloads are cached in `cache_dir=`, else `$QUOD_CACHE_DIR`, else `~/.cache/quod-bio/`. A file that
fails its check raises `quod_bio.VerificationError` and is not kept. Redirects from HTTPS to HTTP are
refused. Tables of a remote Quod and external tables use the same cache.

## Private Quods

A token is taken from the first of:

1. `quod_bio.open(..., token="…")`
2. `$QUOD_TOKEN`
3. the login saved by `npx quod-bio login` (`$QUOD_CONFIG_DIR/credentials.json`, else
   `~/.quod/credentials.json`)

`QUOD_TOKEN` and the saved login are sent only to quod.bio (or `base_url=`). A `token=` argument is
sent only to the host of the Quod being opened. Neither is ever sent to the hosts of external files,
or over plain HTTP except to your own machine. An expired login is not renewed here; run
`npx quod-bio login` again.

## Author a Quod

```python
q = quod_bio.init("my-quod", title="Dose response", authors=["Ada Lovelace"])

q.add_table(
    "measurements",
    df,                                  # pandas, Polars, pyarrow, rows, columns, or a file path
    descriptions={"sample": "Sample identifier.", "value": "Measured concentration."},
    units={"value": "nM"},
    primary_key="sample",
    sources={"url": "https://doi.org/10.5281/zenodo.123", "path": "raw.tsv"},
)

# Without any extra package:
q.add_table("groups", [{"sample": "s1", "group": "control"}, {"sample": "s2", "group": "treated"}])

q.add_table("large", df, format="parquet", compression="zstd")   # needs quod-bio[parquet]
q.add_table("imported", "results.csv")                           # types inferred from the text
q.add_table("measurements", df2, overwrite=True)
```

Types are inferred as `string`, `integer`, `number`, `boolean`, `date` or `datetime`. Nested values,
NaN and infinity are refused. A DataFrame's index is not written; call `reset_index()` to keep it.
pandas has no date type: a column of `datetime.date` objects is a `date`, a `datetime64` column is a
`datetime`.

Descriptions, sources and the headline finding start as placeholders for you to replace.

## Large tables hosted elsewhere

Describe a table before or after you upload it to Zenodo, S3, R2 or another HTTPS host:

```python
q.add_external_table(
    "all_reads",
    url="https://zenodo.org/records/123/files/all_reads.parquet",
    license="CC BY 4.0",
    from_path="build/all_reads.parquet",  # size, SHA-256, rows and schema are read from your copy
    descriptions={"read_id": "Read name."},
)
```

Without a local copy, give `sha256=`, `content_size=` and `fields=` instead. Nothing is uploaded.

## Check and publish

```sh
npx quod-bio check my-quod     # the full validator
npx quod-bio dev my-quod       # preview the page
npx quod-bio publish --to quod
```

## Licence

Apache-2.0. The bundled JSON Schemas are copied from the Quod standard, CC-BY-4.0.
