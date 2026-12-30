import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import formats from "ajv-formats";
import { schemaProblems } from "../src/core/csv.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, strictTypes: false });
formats.default(ajv);
const crateSchema = ajv.compile(readJson(join(root, "spec/schema/quod-crate.schema.json")));
const preprintSchema = ajv.compile(readJson(join(root, "spec/schema/quod-preprint.schema.json")));

const tableSchema = ajv.compile(readJson(join(root, "spec/schema/quod-table.schema.json")));

const examples = readdirSync(join(root, "examples"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => join(root, "examples", entry.name));

for (const dir of examples) {
  const name = basename(dir);
  const crate = readJson(join(dir, "ro-crate-metadata.json"));
  const preprint = readJson(join(dir, "preprint.json"));
  const entities: any[] = crate["@graph"];
  const byId = new Map(entities.map((e) => [e["@id"], e]));

  test(`${name}: crate and preprint match the schemas`, () => {
    assert.ok(crateSchema(crate), ajv.errorsText(crateSchema.errors));
    assert.ok(preprintSchema(preprint), ajv.errorsText(preprintSchema.errors));
  });

  test(`${name}: references, inputs and graph meta are consistent`, async () => {
    assert.equal(byId.size, entities.length, "duplicate @id");
    const dataset = byId.get("./");
    for (const ref of [...dataset.author, dataset.publisher, ...dataset.isBasedOn]) {
      assert.ok(byId.has(ref["@id"]), `missing entity ${ref["@id"]}`);
    }
    const parts = new Set<string>(dataset.hasPart.map((ref: any) => ref["@id"]));
    for (const id of parts) assert.ok(byId.has(id) && existsSync(join(dir, id)), `hasPart ${id}`);
    for (const folder of ["data", "graphs"]) {
      for (const file of readdirSync(join(dir, folder))) assert.ok(parts.has(`${folder}/${file}`), `not in hasPart: ${folder}/${file}`);
    }
    const tables = new Set<string>();
    const files = new Set<string>();
    for (const e of entities) {
      if (e["quod:tableName"]) {
        assert.equal(e["@id"], `data/${e["quod:tableName"]}.csv`);
        assert.equal(e.conformsTo["@id"], `data/${e["quod:tableName"]}.schema.json`);
        assert.ok(parts.has(e.conformsTo["@id"]), e.conformsTo["@id"]);
        tables.add(e["quod:tableName"]);
      }
      if (e["quod:fileKey"]) {
        assert.ok(!files.has(e["quod:fileKey"]), `duplicate fileKey ${e["quod:fileKey"]}`);
        files.add(e["quod:fileKey"]);
      }
    }
    for (const e of entities.filter((entity) => entity["@id"].startsWith("graphs/"))) {
      const inputs = e["quod:inputs"];
      for (const table of inputs.tables) assert.ok(tables.has(table), `${e["@id"]}: table ${table}`);
      for (const file of inputs.files) assert.ok(files.has(file), `${e["@id"]}: file ${file}`);
      const { meta } = await import(pathToFileURL(join(dir, e["@id"])).href);
      assert.deepEqual(meta, {
        id: basename(e["@id"], ".js"),
        title: e.name,
        subtitle: e["quod:subtitle"],
        caption: e["quod:caption"],
        source: e["quod:sourceFigure"],
        kind: e["quod:kind"],
        inputs,
      });
    }
  });
}

test("every example table schema matches quod-table.schema.json", () => {
  for (const dir of examples) {
    const files = readdirSync(join(dir, "data")).filter((file) => file.endsWith(".schema.json"));
    assert.ok(files.length > 0, dir);
    for (const file of files) {
      const schema = readJson(join(dir, "data", file));
      assert.ok(tableSchema(schema), `${file}: ${ajv.errorsText(tableSchema.errors)}`);
      assert.deepEqual(schemaProblems(schema), [], file);
    }
  }
});

test("quod-table.schema.json and `check` reject the same broken table schemas", () => {
  const field = { name: "a", type: "string", description: "A." };
  const valid = [
    { fields: [field] },
    { fields: [{ ...field, type: "boolean", unit: "", trueValues: ["y"], falseValues: ["n"] }], primaryKey: "a", missingValues: [] },
    { fields: [{ ...field, type: "date" }, { ...field, name: "b", type: "datetime" }] },
    { fields: [field], primaryKey: ["a"], title: "Other Frictionless properties are ignored" },
  ];
  for (const schema of valid) {
    assert.ok(tableSchema(schema), ajv.errorsText(tableSchema.errors));
    assert.deepEqual(schemaProblems(schema), []);
  }
  const invalid: unknown[] = [
    {},
    { fields: [] },
    { fields: {} },
    { fields: [{ type: "string", description: "A." }] },
    { fields: [{ ...field, name: "" }] },
    { fields: [{ ...field, type: "duration" }] },
    { fields: [{ ...field, type: "list" }] },
    { fields: [{ name: "a", type: "string" }] },
    { fields: [{ ...field, description: "" }] },
    { fields: [{ ...field, unit: 1 }] },
    { fields: [{ ...field, trueValues: "yes" }] },
    { fields: [{ ...field, falseValues: [0] }] },
    { fields: [field], primaryKey: [] },
    { fields: [field], primaryKey: 1 },
    { fields: [field], missingValues: "NA" },
    { fields: [field], missingValues: [null] },
  ];
  for (const schema of invalid) {
    assert.equal(tableSchema(schema), false, JSON.stringify(schema));
    assert.notDeepEqual(schemaProblems(schema), [], JSON.stringify(schema));
  }
});

test("the crate schema takes Parquet tables, external tables and tableColumns, and rejects broken ones", () => {
  const crate = readJson(join(root, "spec/conformance/valid/mixed/ro-crate-metadata.json"));
  const external = readJson(join(root, "spec/conformance/valid/external-tables/ro-crate-metadata.json"));
  assert.ok(crateSchema(crate), ajv.errorsText(crateSchema.errors));
  assert.ok(crateSchema(external), ajv.errorsText(crateSchema.errors));
  const check = (from: any, id: string, ok: boolean, change: (entity: any) => void) => {
    const copy = structuredClone(from);
    change(copy["@graph"].find((e: any) => e["@id"] === id));
    assert.equal(crateSchema(copy), ok, `${id}: ${change}`);
  };

  const parquet = "data/genes.parquet";
  check(crate, parquet, false, (e) => (e.encodingFormat = "text/csv"));
  check(crate, parquet, false, (e) => (e["quod:jsonPath"] = "data/genes.json"));
  check(crate, parquet, false, (e) => delete e.conformsTo);
  check(crate, parquet, false, (e) => (e["@id"] = "data/Genes.parquet"));
  check(crate, "data/sites.csv", false, (e) => (e.encodingFormat = "application/vnd.apache.parquet"));
  // A Parquet file is always a table, never a file with a key.
  check(crate, parquet, false, (e) => {
    delete e["quod:tableName"];
    delete e.conformsTo;
    e["quod:fileKey"] = "genes";
  });

  const inputs = (change: (inputs: any) => void) => (e: any) => change(e["quod:inputs"]);
  check(crate, "graphs/values.js", true, inputs((i) => delete i.tableColumns));
  check(crate, "graphs/values.js", false, inputs((i) => (i.tableColumns = { genes: [] })));
  check(crate, "graphs/values.js", false, inputs((i) => (i.tableColumns = { genes: ["score", "score"] })));
  check(crate, "graphs/values.js", false, inputs((i) => (i.tableColumns = { genes: "score" })));
  check(crate, "graphs/values.js", false, inputs((i) => (i.tableColumns = ["score"])));

  const entry = (ok: boolean, change: (entry: any) => void) => check(external, "./", ok, (e) => change(e["quod:fullData"][0]));
  entry(true, (e) => delete e.rowCount);
  entry(true, (e) => (e.encodingFormat = "text/csv"));
  entry(false, (e) => (e.encodingFormat = "application/x-hdf5"));
  entry(false, (e) => delete e.encodingFormat);
  entry(false, (e) => delete e.schema);
  entry(false, (e) => delete e.tableName);
  entry(false, (e) => (e.tableName = "All-Reads"));
  entry(false, (e) => (e.schema = "all_reads.schema.json"));
  entry(false, (e) => (e.rowCount = -1));
  entry(false, (e) => (e.rowCount = 1.5));
  entry(false, (e) => (e.url = "http://data.example.org/all_reads.parquet"));
  entry(false, (e) => (e.sha256 = "abc"));
  // Without a table name it is a plain link, whose format is free and whose address may be any URL.
  entry(true, (e) => {
    for (const key of ["tableName", "schema", "rowCount"]) delete e[key];
    e.encodingFormat = "application/gzip";
    e.url = "http://data.example.org/reads.fastq.gz";
  });
});

test("the schemas reject broken input", () => {
  const dir = join(root, "examples/culex-pipiens-pangenome");
  const crate = readJson(join(dir, "ro-crate-metadata.json"));
  const broken = (id: string, change: (entity: any) => void) => {
    const copy = structuredClone(crate);
    change(copy["@graph"].find((e: any) => e["@id"] === id));
    assert.equal(crateSchema(copy), false, `${id}: ${change}`);
  };
  broken("./", (e) => delete e["quod:slug"]);
  broken("./", (e) => (e["quod:headlineFinding"] = "x".repeat(261)));
  broken("./", (e) => (e.license = { "@id": "https://creativecommons.org/licenses/by-nc/4.0/" }));
  broken("./", (e) => (e["quod:invented"] = 1));
  broken("ro-crate-metadata.json", (e) => (e.conformsTo = { "@id": "https://w3id.org/ro/crate/1.1" }));
  broken("ro-crate-metadata.json", (e) => (e.conformsTo = [e.conformsTo]));
  broken("./", (e) => delete e.conformsTo);
  broken("./", (e) => (e.conformsTo = [{ "@id": "https://example.org/profile" }]));
  broken("https://quod.bio/spec/v0.1", (e) => (e["@type"] = "CreativeWork"));
  broken("https://quod.bio/spec/v0.1", (e) => delete e.name);
  // The root may name other profiles beside the Quod one.
  const profiles = structuredClone(crate);
  const dataset = profiles["@graph"].find((e: any) => e["@id"] === "./");
  dataset.conformsTo = [dataset.conformsTo, { "@id": "https://example.org/profile" }];
  assert.ok(crateSchema(profiles), ajv.errorsText(crateSchema.errors));
  broken("data/d_statistics.csv", (e) => delete e.conformsTo);
  broken("data/d_statistics.csv", (e) => delete e["quod:sources"][0].path);
  broken("data/d_statistics.csv", (e) => (e["quod:sources"][0].sheet = "S1"));
  broken("data/tree_all_loci.nwk", (e) => delete e["quod:fileKey"]);
  broken("https://doi.org/10.5281/zenodo.23460827", (e) => delete e.license);
  broken("graphs/absence-tests.js", (e) => (e["quod:caption"] = "x".repeat(291)));
  broken("graphs/absence-tests.js", (e) => (e["quod:kind"] = "canvas"));

  const preprint = readJson(join(dir, "preprint.json"));
  assert.equal(preprintSchema({ ...preprint, quodNote: "x" }), false);
  assert.equal(preprintSchema({ ...preprint, license: "cc_by_nc" }), false);
});
