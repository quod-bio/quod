# /// script
# requires-python = ">=3.10,<3.14"
# dependencies = ["pyarrow==21.0.0"]
# ///
"""Writes the Quods under valid/ and invalid/, and cases.json.

    uv run spec/conformance/generate.py

The Parquet files and the expected rows come from Arrow C++ and Python, not from the reader under test. The
other goldens in expected/ are the output of `quod-bio build`; see README.md to update them.
"""

import csv
import io
import json
import math
import shutil
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from hashlib import sha256
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

HERE = Path(__file__).parent
CC_BY = "https://creativecommons.org/licenses/by/4.0/"
PARQUET = "application/vnd.apache.parquet"
UTC = timezone.utc
PROFILE = "https://quod.bio/spec/v0.1"
cases = []


def dump(value):
    return json.dumps(value, indent=2, ensure_ascii=False) + "\n"


def instant(value, kind):
    """ISO 8601, with only the decimals of a second that are needed, and a Z for an instant in UTC."""
    digits = {"s": 0, "ms": 3, "us": 6, "ns": 9}[kind.unit]
    seconds, rest = divmod(value, 10**digits)
    text = (datetime(1970, 1, 1) + timedelta(seconds=seconds)).isoformat()
    fraction = f"{rest:0{digits}d}".rstrip("0") if rest else ""
    return text + (f".{fraction}" if fraction else "") + ("Z" if kind.tz else "")


def rows_of(table):
    """The rows a reader must give: numbers, text, booleans, ISO 8601 dates and times, and null."""
    columns = {}
    for name in table.column_names:
        column = table[name]
        if pa.types.is_timestamp(column.type):
            values = [None if v is None else instant(v, column.type) for v in column.cast(pa.int64()).to_pylist()]
        else:
            values = [v.isoformat() if isinstance(v, date) else float(v) if isinstance(v, Decimal) else v for v in column.to_pylist()]
        columns[name] = values
    return [dict(zip(columns, row)) for row in zip(*columns.values())]


class Quod:
    def __init__(self, folder, name, about, **expect):
        self.dir = HERE / folder / name
        self.entities, self.parts, self.full_data, self.rows = [], [], [], {}
        self.name, self.about, self.layout = name, about, None
        # What says which standard the crate follows; a case breaks one of these.
        self.context = "https://w3id.org/ro/crate/1.3/context"
        self.descriptor_conforms = {"@id": "https://w3id.org/ro/crate/1.3"}
        self.root_conforms = {"@id": PROFILE}
        self.profile = {"@id": PROFILE, "@type": ["CreativeWork", "Profile"], "name": "Quod Profile v0.1"}
        self.case = {"path": f"{folder}/{name}", "about": about, "ok": folder == "valid", **expect}

    def write(self, path, content, base=None):
        target = (base or self.dir) / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content if isinstance(content, bytes) else content.encode())

    def add(self, path, **entity):
        self.parts.append(path)
        self.entities.append({"@id": path, "@type": "File", "name": path.split("/")[-1], **entity})

    def schema(self, table, fields, **extra):
        self.write(f"data/{table}.schema.json", dump({"fields": fields, **extra}))
        self.add(f"data/{table}.schema.json", encodingFormat="application/schema+json")

    def table(self, table, extension, encoding, **extra):
        self.add(
            f"data/{table}.{extension}",
            encodingFormat=encoding,
            conformsTo={"@id": f"data/{table}.schema.json"},
            **{"quod:tableName": table, "quod:sources": [{"url": "https://example.org/source", "path": f"{table}.txt"}]},
            **extra,
        )

    def csv(self, table, text, fields=None, **extra):
        cast = {"integer": int, "number": float, "string": str, "date": str, "datetime": str}
        if fields and self.case["ok"]:
            header, *records = csv.reader(io.StringIO(text))
            self.rows[table] = [
                {f["name"]: cast[f["type"]](cell) if cell else None for f, cell in zip(fields, record)} for record in records
            ]
        self.write(f"data/{table}.csv", text)
        self.table(table, "csv", "text/csv")
        if fields:
            self.schema(table, fields, **extra)

    def parquet(self, name, data, fields=None, entity=None, schema=None, **options):
        (self.dir / "data").mkdir(parents=True, exist_ok=True)
        if self.case["ok"]:
            self.rows[name] = rows_of(data)
        pq.write_table(data, self.dir / f"data/{name}.parquet", **{"compression": "snappy", "store_schema": False, **options})
        self.table(name, "parquet", PARQUET, **(entity or {}))
        if fields:
            self.schema(name, fields, **(schema or {}))

    def graph(self, slug, tables, table_columns=None):
        inputs = {"tables": tables, "files": [], **({"tableColumns": table_columns} if table_columns else {})}
        meta = {
            "id": slug, "title": "Values", "subtitle": "One mark per row.", "caption": "Synthetic values.",
            "source": "Fig. 1", "kind": "svg", "inputs": inputs,
        }
        body = (
            "export default async function render({ root, data, width, height, kit, onExportReady }) {\n"
            "  const svg = kit.svg('svg', { width, height });\n"
            "  svg.append(kit.svg('text', { x: 10, y: 20 }, JSON.stringify(data.tables)));\n"
            "  root.append(svg);\n"
            "  onExportReady({ kind: 'svg', element: svg });\n"
            "  return { reset() {}, destroy() {} };\n"
            "}\n"
        )
        self.write(f"graphs/{slug}.js", f"export const meta = {json.dumps(meta, indent=2)};\n\n{body}")
        self.parts.append(f"graphs/{slug}.js")
        self.entities.append({
            "@id": f"graphs/{slug}.js", "@type": ["File", "SoftwareSourceCode"], "name": meta["title"],
            "encodingFormat": "text/javascript", "quod:subtitle": meta["subtitle"], "quod:caption": meta["caption"],
            "quod:sourceFigure": meta["source"], "quod:kind": "svg", "quod:inputs": inputs,
        })

    def manuscript(self, text):
        self.write("manuscript.md", text)
        self.add("manuscript.md", encodingFormat="text/markdown")

    def external(self, table, encoding=PARQUET, **changes):
        entry = {
            "name": f"All {table}", "contentSize": 123456789, "sha256": sha256(table.encode()).hexdigest(),
            "url": f"https://data.example.org/{table}.{'parquet' if encoding == PARQUET else 'csv'}", "license": "CC BY 4.0",
            "encodingFormat": encoding, "tableName": table, "schema": f"data/{table}.schema.json",
        }
        self.full_data.append({**entry, **changes})

    def save(self):
        root = {
            "@id": "./", "@type": "Dataset",
            **({"conformsTo": self.root_conforms} if self.root_conforms else {}),
            "name": f"Conformance: {self.name}", "description": self.about,
            "datePublished": "2026-01-01", "license": {"@id": CC_BY}, "author": [{"@id": "#author"}],
            "publisher": {"@id": "https://quod.bio"}, "quod:slug": self.name,
            "quod:headlineFinding": "Synthetic data that tests one part of the standard.",
            "quod:attribution": f"Quod conformance suite, {self.name} (CC BY 4.0).",
            "quod:curationNotes": ["Synthetic: no value was measured."],
            **({"quod:fullData": self.full_data} if self.full_data else {}),
            **({"quod:layout": self.layout} if self.layout is not None else {}),
            "hasPart": [{"@id": part} for part in self.parts],
        }
        self.write("ro-crate-metadata.json", dump({
            "@context": [self.context, {"quod": "https://quod.bio/ns/v0.1#"}],
            "@graph": [
                {
                    "@id": "ro-crate-metadata.json", "@type": "CreativeWork", "about": {"@id": "./"},
                    "conformsTo": self.descriptor_conforms,
                },
                root,
                {"@id": "#author", "@type": "Person", "name": "Test Author"},
                {"@id": "https://quod.bio", "@type": "Organization", "name": "Quod"},
                *([self.profile] if self.profile else []),
                *self.entities,
            ],
        }))
        if self.rows:
            tables = (f"{json.dumps(name)}: [\n" + ",\n".join(json.dumps(row, ensure_ascii=False) for row in rows) + "\n]"
                      for name, rows in self.rows.items())
            self.write(f"{self.name}/rows.json", "{\n" + ",\n".join(tables) + "\n}\n", HERE / "expected")
        cases.append(self.case)


def field(name, kind, description=None, **extra):
    return {"name": name, "type": kind, "description": description or f"The {name}.", **extra}


GENES = [field("gene", "string", "Gene symbol."), field("count", "integer", "Reads."), field("score", "number", "Effect size.", unit="log2 fold change")]
KEY = {"primaryKey": "gene"}


def genes(gene=("a", "b", "c"), count=(1, 2, None), score=(0.5, None, -1.25)):
    return pa.table({"gene": pa.array(gene, pa.string()), "count": pa.array(count, pa.int64()), "score": pa.array(score, pa.float64())})


# ---------- Valid ----------

q = Quod("valid", "csv-only", "CSV tables alone, as before Parquet was allowed.", summary={"tables": 1, "rows": 3, "files": 0, "graphs": 0})
q.csv("genes", "gene,count,score\na,1,0.5\nb,2,\nc,,-1.25\n", GENES, **KEY)
q.save()

q = Quod("valid", "parquet-only", "The same table in each allowed compression, in several row groups and page versions.",
         summary={"tables": 4, "rows": 1200, "files": 0, "graphs": 0})
many = genes([f"g{i:03d}" for i in range(300)], [None if i % 7 == 0 else i for i in range(300)], [None if i % 5 == 0 else i / 8 for i in range(300)])
q.parquet("with_snappy", many, GENES, schema=KEY, compression="snappy", row_group_size=120)
q.parquet("with_zstd", many, GENES, schema=KEY, compression="zstd", data_page_version="2.0", data_page_size=512)
q.parquet("with_gzip", many, GENES, schema=KEY, compression="gzip", use_dictionary=False, row_group_size=299)
q.parquet("with_none", many, GENES, schema=KEY, compression="none", data_page_size=512, write_batch_size=16)
q.save()

q = Quod("valid", "mixed", "A CSV and a Parquet table side by side, and a graph that reads some columns of each.",
         summary={"tables": 2, "rows": 6, "files": 0, "graphs": 1})
q.csv("sites", "gene,position,note\na,10,first\nb,20,\nc,30,\"last, of three\"\n",
      [field("gene", "string"), field("position", "integer", unit="bp"), field("note", "string")])
q.parquet("genes", genes(), GENES, schema=KEY)
q.graph("values", ["sites", "genes"], {"sites": ["position", "gene"], "genes": ["score"]})
q.save()

q = Quod("valid", "types", "Every physical and logical type that a Parquet column may use for each field type.",
         summary={"tables": 1, "rows": 3, "files": 0, "graphs": 0})
q.parquet("types", pa.table({
    "text": pa.array(["naïve Ünï", "", None], pa.string()),
    "category": pa.array(["x", None, "x"]).dictionary_encode(),
    "small": pa.array([-128, None, 127], pa.int8()),
    "unsigned": pa.array([0, 4294967295, None], pa.uint32()),
    "big": pa.array([9007199254740991, -9007199254740991, None], pa.int64()),
    "single": pa.array([0.5, None, -2.25], pa.float32()),
    "double": pa.array([0.1, 1e300, None], pa.float64()),
    "decimal": pa.array([Decimal("12.34"), None, Decimal("-0.05")], pa.decimal128(15, 2)),
    "whole": pa.array([1, 2, None], pa.int32()),
    "flag": pa.array([True, False, None], pa.bool_()),
}), store_schema=True, fields=[
    field("text", "string"), field("category", "string"), field("small", "integer"), field("unsigned", "integer"),
    field("big", "integer", "The largest exact integers."), field("single", "number"), field("double", "number"),
    field("decimal", "number"), field("whole", "number", "Integers read as numbers."), field("flag", "boolean"),
])
q.save()

q = Quod("valid", "dates", "date and datetime columns, in CSV and in Parquet at each precision.",
         summary={"tables": 2, "rows": 6, "files": 0, "graphs": 0})
q.csv("visits", "day,seen\n2024-02-29,2024-02-29T23:59:59Z\n1969-12-31,1969-12-31T23:59:59.5+02:00\n,2026-01-01T00:00:00\n",
      [field("day", "date"), field("seen", "datetime")])
moments = [datetime(2024, 2, 29, 23, 59, 59), datetime(1969, 12, 31, 23, 59, 59, 500000), None]
q.parquet("samples", pa.table({
    "day": pa.array([date(2024, 2, 29), date(1969, 12, 31), None], pa.date32()),
    "seconds": pa.array([m and m.replace(tzinfo=UTC, microsecond=0) for m in moments], pa.timestamp("ms", tz="UTC")),
    "micros": pa.array([m and m.replace(tzinfo=UTC) for m in moments], pa.timestamp("us", tz="UTC")),
    "local": pa.array(moments, pa.timestamp("us")),
    "nanos": pa.array([1709251199000000001, -1, None], pa.timestamp("ns", tz="UTC")),
}), [
    field("day", "date"), field("seconds", "datetime"), field("micros", "datetime"),
    field("local", "datetime", "Without a time zone."), field("nanos", "datetime"),
])
q.save()

q = Quod("valid", "external-tables", "Files hosted elsewhere: two tables with schemas here, and one plain link.",
         summary={"tables": 1, "rows": 3, "files": 0, "graphs": 0})
q.csv("genes", "gene,count,score\na,1,0.5\nb,2,\nc,,-1.25\n", GENES, **KEY)
q.schema("all_reads", [field("read_id", "string", "Read name."), field("mapped_at", "datetime", "When it was mapped."),
                       field("quality", "integer", "Mapping quality.", unit="Phred")], primaryKey=["read_id"])
q.schema("all_sites", [field("site", "integer", "Position.", unit="bp")])
q.external("all_reads", rowCount=48000000)
q.external("all_sites", "text/csv", name="All sites")
q.full_data.append({"name": "Raw reads (FASTQ)", "contentSize": 5000000000, "sha256": sha256(b"raw").hexdigest(),
                    "url": "https://data.example.org/raw.tar", "license": "CC BY 4.0"})
q.save()

q = Quod("valid", "large-graph-table", "A graph reads a Parquet table of more than 25 MiB, which is allowed but worth a warning.",
         pad={"path": "data/genes.parquet", "size": 26214401}, summary={"tables": 1, "rows": 3, "files": 0, "graphs": 1},
         warnings=[{"file": "data/genes.parquet", "rule": "large-graph-table"}])
q.parquet("genes", genes(), GENES)
q.graph("values", ["genes"])
q.save()

q = Quod("valid", "layout", "A layout that opens on the figures, orders sections and figures, and names a key figure.",
         summary={"tables": 1, "rows": 3, "files": 0, "graphs": 3})
q.manuscript(
    "Text before the first heading.\n\n## Abstract\n\nA synthetic paper.\n\n## Introduction\n\nWhy.[^a]\n\n### Aims\n\nWhat for.\n\n"
    "## Results\n\nWhat.[^b]\n\n![The counts.](graphs/counts.js)\n\n## Data availability\n\nIn this Quod.\n\n[^a]: First.\n[^b]: Second.\n"
)
q.csv("genes", "gene,count,score\na,1,0.5\nb,2,\nc,,-1.25\n", GENES, **KEY)
for slug in ("counts", "scores", "both"):
    q.graph(slug, ["genes"])
q.layout = {"focus": "figures", "sections": ["abstract", "Results"], "figures": ["both"], "heroFigure": "scores"}
q.save()

q = Quod("valid", "layout-fallback", "A focus with nothing to show, which is not an error, and empty lists.",
         summary={"tables": 1, "rows": 1, "files": 0, "graphs": 0})
q.csv("genes", "gene,count,score\na,1,0.5\n", GENES)
q.layout = {"focus": "figures", "sections": [], "figures": []}
q.save()

# ---------- Invalid ----------


def invalid(name, about, *errors):
    return Quod("invalid", name, about, errors=[{"file": file, "rule": rule} for file, rule in errors])


META = "ro-crate-metadata.json"
TABLE = "data/genes.parquet"
SCHEMA = "data/genes.schema.json"

q = invalid("csv-and-parquet", "One table as both a CSV and a Parquet file.", (TABLE, "one-file-per-table"))
q.csv("genes", "gene,count,score\na,1,0.5\n", GENES)
q.parquet("genes", genes())
q.save()

q = invalid("missing-schema", "A Parquet table without its schema file.", (SCHEMA, "missing-schema"))
q.parquet("genes", genes())
q.save()

q = invalid("column-name", "A column that the schema calls something else.", (TABLE, "columns"))
q.parquet("genes", genes(), [field("symbol", "string"), *GENES[1:]])
q.save()

q = invalid("column-order", "The right columns in the wrong order.", (TABLE, "columns"))
q.parquet("genes", genes(), [GENES[1], GENES[0], GENES[2]])
q.save()

q = invalid("column-type", "A number column that the schema calls an integer, and text that it calls a date.",
            (TABLE, "column-type"), (TABLE, "column-type"))
q.parquet("genes", genes(), [field("gene", "date"), GENES[1], field("score", "integer")])
q.save()

q = invalid("binary-column", "Raw binary is not text.", (TABLE, "column-type"))
q.parquet("genes", pa.table({"gene": pa.array([b"a"], pa.binary())}), [GENES[0]])
q.save()

for kind, values, arrow in [
    ("list", [["x"], None], pa.list_(pa.string())),
    ("struct", [{"x": 1}, None], pa.struct([("x", pa.int32())])),
    ("map", [[("k", 1)], None], pa.map_(pa.string(), pa.int32())),
    ("fixed-size-list", [[1.0, 2.0], [3.0, 4.0]], pa.list_(pa.float32(), 2)),
]:
    q = invalid(f"nested-{kind}", f"A nested column ({kind}).", (TABLE, "nested-column"))
    q.parquet("genes", pa.table({"gene": pa.array(["a", "b"]), "extra": pa.array(values, arrow)}), [GENES[0], field("extra", "string")])
    q.save()

q = invalid("duplicate-key", "Two rows with one primary key.", (TABLE, "primary-key"))
q.parquet("genes", genes(gene=["a", "b", "a"]), GENES, schema=KEY, row_group_size=2)
q.save()

q = invalid("missing-key", "A row without a primary key.", (TABLE, "primary-key"))
q.parquet("genes", genes(gene=["a", None, "b"]), GENES, schema=KEY)
q.save()

q = invalid("not-finite", "NaN and infinity are not values; missing is null.", (TABLE, "finite"), (TABLE, "finite"))
q.parquet("genes", genes(score=[math.nan, 1.0, math.inf]), GENES)
q.save()

q = invalid("unsafe-integer", "An integer that a double cannot hold exactly.", (TABLE, "exact-integer"))
q.parquet("genes", genes(count=[1, 2**53, 3]), GENES)
q.save()

q = invalid("codec", "A compression that a browser is not asked to support.", (TABLE, "codec"))
q.parquet("genes", genes(), GENES, compression="brotli")
q.save()

q = invalid("not-parquet", "Something else with a .parquet name.", (TABLE, "not-parquet"))
q.write(TABLE, "gene,count,score\na,1,0.5\n")
q.table("genes", "parquet", PARQUET)
q.schema("genes", GENES)
q.save()

q = invalid("json-path", "quod:jsonPath on a Parquet table.", (META, "json-path"))
q.parquet("genes", genes(), GENES, entity={"quod:jsonPath": "data/genes.json"})
q.save()

q = invalid("bad-date", "CSV cells that are not on the calendar or not ISO 8601.", *[("data/visits.csv", "cell-type")] * 3)
q.csv("visits", "day,seen\n2023-02-29,2024-01-01T00:00:00Z\n01/02/2024,2024-01-01T00:00:00Z\n2024-01-01,2024-01-01\n",
      [field("day", "date"), field("seen", "datetime")])
q.save()


def with_external(name, about, *errors, graph=(), columns=None, **changes):
    result = invalid(name, about, *errors)
    result.csv("genes", "gene,count,score\na,1,0.5\n", GENES)
    if changes.get("tableName") != "genes" and "schema" not in changes:
        result.schema("reads", [field("read_id", "string")])
    result.external("reads", **changes)
    if graph:
        result.graph("values", list(graph), columns)
    return result


with_external("external-name-taken", "An external table with the name of a local one.", (META, "table-name-unique"),
              tableName="genes", schema="data/genes.schema.json").save()

q = with_external("external-name-twice", "Two external tables with one name.", (META, "table-name-unique"))
q.external("reads", name="Again")
q.save()

with_external("external-sha256", "A checksum that is not SHA-256 in lower-case hex.", (META, "sha256"), sha256="ABC123").save()
with_external("external-http", "An external table served without TLS.", (META, "https"), url="http://data.example.org/reads.parquet").save()
with_external("external-format", "An external table that is neither Parquet nor CSV.", (META, "encoding-format"), encodingFormat="application/json").save()

q = with_external("external-no-schema", "An external table whose schema file is not there.", ("data/missing.schema.json", "missing-schema"),
                  tableName="missing", schema="data/missing.schema.json")
q.save()

with_external("external-in-graph", "A graph that asks for an external table.", ("graphs/values.js", "local-inputs"), graph=["genes", "reads"]).save()

q = invalid("table-columns", "A graph that asks for a column its table does not have.", ("graphs/values.js", "table-columns"))
q.parquet("genes", genes(), GENES)
q.graph("values", ["genes"], {"genes": ["score", "pvalue"]})
q.save()


def with_layout(result, layout, text="## Introduction\n\nWhy.\n\n## Results\n\nWhat.\n"):
    if text:
        result.manuscript(text)
    result.csv("genes", "gene,count,score\na,1,0.5\n", GENES)
    result.graph("counts", ["genes"])
    result.graph("scores", ["genes"])
    result.layout = layout
    result.save()


with_layout(invalid("layout-focus", "A focus that is not a view.", (META, "layout-focus")), {"focus": "preprint"})
with_layout(invalid("layout-hero-unknown", "A key figure that is not in the Quod.", (META, "layout-graph")), {"heroFigure": "absent"})
with_layout(invalid("layout-figures-unknown", "An order of figures with one that is not in the Quod.", (META, "layout-graph")),
            {"figures": ["scores", "absent"]})
with_layout(invalid("layout-figures-twice", "A figure listed twice.", (META, "layout-unique")), {"figures": ["scores", "scores"]})
with_layout(invalid("layout-sections-unknown", "A misspelt section.", (META, "layout-section")), {"sections": ["results", "introducton"]})
with_layout(invalid("layout-sections-twice", "A section listed twice.", (META, "layout-unique")), {"sections": ["results", "results"]})
with_layout(invalid("layout-sections-same", "One section by its slug and by its title.", (META, "layout-same-section")), {"sections": ["results", "Results"]})
with_layout(invalid("layout-sections-empty", "An empty section name.", (META, "layout-name")), {"sections": ["results", ""]})
with_layout(invalid("layout-no-paper", "An order of sections without a paper.", (META, "layout-no-paper")), {"sections": ["results"]}, text=None)
with_layout(invalid("layout-property", "A colour: the layout has no styling.", (META, "layout-property")), {"accentColor": "#ff0000"})


def versioned(name, about, *errors, **changes):
    result = invalid(name, about, *errors)
    result.csv("genes", "gene,count,score\na,1,0.5\n", GENES)
    for key, value in changes.items():
        setattr(result, key, value)
    result.save()


OLD_CONTEXT = "https://w3id.org/ro/crate/1.1/context"
OLD_CONFORMS = [{"@id": "https://w3id.org/ro/crate/1.1"}, {"@id": PROFILE}]

versioned("ro-crate-1-1", "A whole RO-Crate 1.1 crate, which is no longer accepted.",
          (META, "context"), (META, "descriptor-conforms"), (META, "root-conforms"), (META, "profile-type"),
          context=OLD_CONTEXT, descriptor_conforms=OLD_CONFORMS, root_conforms=None,
          profile={"@id": PROFILE, "@type": "CreativeWork", "name": "Quod Profile v0.1"})
versioned("context-1-1", "The RO-Crate 1.1 context.", (META, "context"), context=OLD_CONTEXT)
versioned("context-1-2", "The RO-Crate 1.2 context.", (META, "context"), context="https://w3id.org/ro/crate/1.2/context")
versioned("descriptor-1-1", "A descriptor that says it follows RO-Crate 1.1.", (META, "descriptor-version"),
          descriptor_conforms={"@id": "https://w3id.org/ro/crate/1.1"})
versioned("profile-in-descriptor", "The Quod profile on the descriptor, not on the root dataset.",
          (META, "descriptor-conforms"), (META, "root-conforms"), descriptor_conforms=OLD_CONFORMS, root_conforms=None)
versioned("root-conforms-missing", "A root dataset that names no profile.", (META, "root-conforms"), root_conforms=None)
versioned("root-conforms-wrong", "A root dataset that names RO-Crate where the Quod profile belongs.", (META, "root-conforms-value"),
          (META, "unknown-profile"), root_conforms={"@id": "https://w3id.org/ro/crate/1.3"})
versioned("profile-entity-missing", "A profile that has no entity of its own.", (META, "profile-entity"), profile=None)
versioned("profile-entity-type", "A profile entity that is not typed as a Profile.", (META, "profile-type"),
          profile={"@id": PROFILE, "@type": ["CreativeWork"], "name": "Quod Profile v0.1"})


if __name__ == "__main__":
    wanted = {case["path"] for case in cases}
    for folder in ("valid", "invalid"):
        for path in (HERE / folder).iterdir():
            if f"{folder}/{path.name}" not in wanted:
                shutil.rmtree(path)
    (HERE / "cases.json").write_bytes(dump({"cases": cases}).encode())
    print(f"{len(cases)} cases")
