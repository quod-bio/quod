import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseCsv, readJsonArray, readTable } from "../src/core/csv.js";

const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const example = fileURLToPath(new URL("../../examples/culex-pipiens-pangenome", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "quod-check-"));
after(() => rmSync(temp, { recursive: true, force: true }));

const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });

const starter = join(temp, "starter");
assert.equal(run("init", starter).status, 0);

let copies = 0;
/** Breaks a copy of the starter crate and returns the check report. */
function broken(change: (dir: string) => void) {
  const dir = join(temp, String(++copies));
  cpSync(starter, dir, { recursive: true });
  change(dir);
  const { status, stdout } = run("check", dir, "--json");
  const report = JSON.parse(stdout);
  assert.equal(status, 1, stdout);
  assert.equal(report.ok, false);
  return report.errors as { file: string; row?: number; column?: string; message: string }[];
}

const edit = (dir: string, file: string, change: (text: string) => string) =>
  writeFileSync(join(dir, file), change(readFileSync(join(dir, file), "utf8")));
const editCrate = (dir: string, change: (entity: (id: string) => any, crate: any) => void) =>
  edit(dir, "ro-crate-metadata.json", (text) => {
    const crate = JSON.parse(text);
    change((id) => crate["@graph"].find((e: any) => e["@id"] === id), crate);
    return JSON.stringify(crate);
  });
const found = (errors: { file: string; message: string }[], file: string, message: RegExp) =>
  assert.ok(errors.some((e) => e.file === file && message.test(e.message)), `${file} ${message}: ${JSON.stringify(errors)}`);

test("the example crate passes with no errors", () => {
  const { status, stdout } = run("check", example, "--json");
  const report = JSON.parse(stdout);
  assert.deepEqual(report.errors, []);
  assert.equal(status, 0);
  assert.deepEqual(report.summary, { tables: 10, rows: 72675, files: 2, graphs: 3 });
});

test("bad CSV types are reported with file, row and column", () => {
  const errors = broken((dir) => edit(dir, "data/example.csv", (t) => t.replace("1.4", "lots")));
  assert.deepEqual(errors, [{ file: "data/example.csv", row: 3, column: "value", message: '"lots" is not a valid number' }]);
  const { stderr } = run("check", join(temp, String(copies)));
  assert.match(stderr, /data\/example\.csv, row 3, column "value"/);
});

test("duplicate and missing primary keys are reported", () => {
  const errors = broken((dir) => edit(dir, "data/example.csv", (t) => t.replace("s2,", "s1,").replace("s3,", ",")));
  assert.equal(errors.length, 2);
  assert.deepEqual([errors[0]!.row, errors[0]!.column], [3, "sample"]);
  assert.match(errors[0]!.message, /duplicate primaryKey \(s1\)/);
  assert.match(errors[1]!.message, /missing value/);
});

test("header, field count and quoting problems are reported", () => {
  found(broken((d) => edit(d, "data/example.csv", (t) => t.replace("group", "arm"))), "data/example.csv", /header is/);
  found(broken((d) => edit(d, "data/example.csv", (t) => `${t}s9,a\n`)), "data/example.csv", /expected 3 values, found 2/);
  found(broken((d) => edit(d, "data/example.csv", (t) => `${t}"s9,a,1\n`)), "data/example.csv", /unterminated/);
  found(broken((d) => writeFileSync(join(d, "data/example.csv"), Buffer.from([0x73, 0xff, 0x0a]))), "data/example.csv", /UTF-8/);
});

test("missing and unlisted files are reported", () => {
  found(broken((d) => rmSync(join(d, "data/example.csv"))), "data/example.csv", /missing/);
  found(broken((d) => rmSync(join(d, "data/example.schema.json"))), "data/example.schema.json", /missing/);
  found(broken((d) => rmSync(join(d, "preprint.json"))), "preprint.json", /missing/);
  found(broken((d) => writeFileSync(join(d, "data/extra.nwk"), "();")), "data/extra.nwk", /hasPart/);
});

test("schema errors in the crate and preprint are reported", () => {
  const errors = broken((dir) => {
    editCrate(dir, (entity) => {
      delete entity("./")["quod:slug"];
      entity("graphs/overview.js")["quod:kind"] = "canvas";
    });
    edit(dir, "preprint.json", (t) => t.replace('"cc_by"', '"cc_by_nc"'));
  });
  found(errors, "ro-crate-metadata.json", /quod:slug/);
  found(errors, "ro-crate-metadata.json", /entity "graphs\/overview\.js" \/quod:kind/);
  found(errors, "preprint.json", /license/);
});

test("broken cross-references are reported", () => {
  const errors = broken((dir) =>
    editCrate(dir, (entity, crate) => {
      entity("./").author.push({ "@id": "#nobody" });
      entity("data/example.csv")["quod:tableName"] = "other";
      entity("graphs/overview.js")["quod:inputs"] = { tables: ["ghost"], files: ["gone"] };
      crate["@graph"].push({ "@id": "#author", "@type": "Person", name: "Twice" });
    }),
  );
  found(errors, "ro-crate-metadata.json", /#nobody/);
  found(errors, "ro-crate-metadata.json", /duplicate @id "#author"/);
  found(errors, "ro-crate-metadata.json", /quod:tableName must be "example"/);
  found(errors, "graphs/overview.js", /unknown table "ghost"/);
  found(errors, "graphs/overview.js", /unknown file key "gone"/);
  found(errors, "graphs/overview.js", /meta\.inputs/);
});

test("graph meta is compared without running the module", () => {
  const marker = join(temp, "ran");
  const errors = broken((dir) =>
    edit(dir, "graphs/overview.js", (t) =>
      `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "x");\n${t.replace("Table 1", "Table 2")}`,
    ),
  );
  found(errors, "graphs/overview.js", /meta\.source/);
  assert.throws(() => readFileSync(marker));
  found(broken((d) => edit(d, "graphs/overview.js", () => "export const meta = build();")), "graphs/overview.js", /literal/);
});

test("JSON twins and sha256 values must match", () => {
  const twin = (value: number) => (dir: string) => {
    writeFileSync(join(dir, "data/example.json"), JSON.stringify([{ sample: "s1", group: "control", value }]));
    editCrate(dir, (entity, crate) => {
      crate["@graph"].push({ "@id": "data/example.json", "@type": "File", encodingFormat: "application/json" });
      entity("./").hasPart.push({ "@id": "data/example.json" });
    });
  };
  found(broken(twin(99)), "data/example.json", /row 1 of the array differs/);
  found(broken(twin(1.2)), "data/example.json", /has 1 rows/);
  found(broken((d) => editCrate(d, (entity) => (entity("data/example.csv").sha256 = "0".repeat(64)))), "data/example.csv", /sha256/);
});

test("the CSV reader handles RFC 4180 quoting across chunk boundaries", () => {
  const text = 'a,b\r\n"x, y","line\nbreak"\r\n"say ""hi""",\n';
  const expected = [["a", "b"], ["x, y", "line\nbreak"], ['say "hi"', ""]];
  assert.deepEqual([...parseCsv([text])], expected);
  assert.deepEqual([...parseCsv(text.split(""))], expected);
  assert.throws(() => [...parseCsv(['a"b\n'])], /quote inside/);
  assert.throws(() => [...parseCsv(['"a"b\n'])], /after a closing quote/);
});

test("cells are cast by type and missingValues", () => {
  const path = join(temp, "cast.csv");
  writeFileSync(path, "\ufeffi,n,b,s\n-3,1.5e-3,True,NA\n,NA,false,\n");
  const schema = {
    missingValues: ["", "NA"],
    fields: ([["i", "integer"], ["n", "number"], ["b", "boolean"], ["s", "string"]] as const).map(([name, type]) => ({ name, type, description: name })),
  };
  assert.deepEqual([...readTable(path, schema, "cast.csv")], [
    { i: -3, n: 0.0015, b: true, s: null },
    { i: null, n: null, b: false, s: null },
  ]);
  for (const bad of ["1.5,1,true,x", "9007199254740993,1,true,x", "1,Infinity,true,x", "1,0x10,true,x", "1,1,yes,x"]) {
    writeFileSync(path, `i,n,b,s\n${bad}\n`);
    assert.throws(() => [...readTable(path, schema, "cast.csv")], /not a valid/, bad);
  }
});

test("the JSON array reader yields one element at a time", () => {
  const text = ' [ {"a":"],}"}, [1,2], "\\"", 3 ] ';
  assert.deepEqual([...readJsonArray(text.split(""))], JSON.parse(text));
  assert.deepEqual([...readJsonArray(["[]"])], []);
  for (const bad of ["{}", "[1,]", "[1", "[1] 2"]) assert.throws(() => [...readJsonArray([bad])], SyntaxError, bad);
});
