import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import formats from "ajv-formats";

const root = fileURLToPath(new URL("../../", import.meta.url));
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, strictTypes: false });
formats.default(ajv);
const crateSchema = ajv.compile(readJson(join(root, "spec/schema/quod-crate.schema.json")));
const preprintSchema = ajv.compile(readJson(join(root, "spec/schema/quod-preprint.schema.json")));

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
  broken("ro-crate-metadata.json", (e) => e.conformsTo.pop());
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
