// The language-neutral suite in spec/conformance, run against the built CLI.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { localTables } from "../src/core/crate.js";
import { readTable } from "../src/core/csv.js";
import { readParquet } from "../src/core/parquet.js";
import { padParquet } from "./parquet-helpers.js";

interface Finding { file: string; rule: string }
interface Case {
  path: string; about: string; ok: boolean; summary?: object; errors?: Finding[]; warnings?: Finding[]; pad?: { path: string; size: number };
}

const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const suite = fileURLToPath(new URL("../../spec/conformance/", import.meta.url));
const { cases } = JSON.parse(readFileSync(join(suite, "cases.json"), "utf8")) as { cases: Case[] };
const temp = mkdtempSync(join(tmpdir(), "quod-conformance-"));
after(() => rmSync(temp, { recursive: true, force: true }));

/** How this validator words each rule. */
const WORDING: Record<string, RegExp> = {
  "one-file-per-table": /one CSV or one Parquet file, not both/,
  "missing-schema": /table schema for .* is missing/,
  columns: /columns are \[.*\] but the schema fields are \[/,
  "column-type": /does not fit type/,
  "nested-column": /is nested \((list|struct|map)\)/,
  "primary-key": /primaryKey/,
  finite: /not a finite number/,
  "exact-integer": /beyond the exact integer range/,
  "cell-type": /is not a valid (date|datetime)/,
  codec: /compression; use snappy, zstd, gzip or none/,
  "not-parquet": /is not a Parquet file/,
  "json-path": /must not have quod:jsonPath/,
  "table-name-unique": /has the same name as|duplicate quod:fullData table/,
  sha256: /\/sha256: must match pattern/,
  https: /\/url: must match pattern "\^https:/,
  "encoding-format": /\/encodingFormat: must be equal to one of/,
  "local-inputs": /an external table; graphs read only tables in data\//,
  "table-columns": /tableColumns names unknown column/,
  "layout-focus": /quod:layout\/focus: must be equal to one of the allowed values/,
  "layout-graph": /quod:layout (figures|heroFigure) names "absent", but graphs\/absent\.js is not a graph/,
  "layout-section": /quod:layout sections names "introducton", which is not a top-level section; the sections are introduction, results/,
  "layout-same-section": /quod:layout sections names one section twice/,
  "layout-unique": /quod:layout\/(figures|sections): must NOT have duplicate items/,
  "layout-name": /quod:layout\/sections\/1: must NOT have fewer than 1 characters/,
  "layout-no-paper": /quod:layout sections must be empty or left out/,
  "layout-property": /quod:layout: must NOT have additional properties "accentColor"/,
  context: /\/@context\/0: must be equal to constant "https:\/\/w3id\.org\/ro\/crate\/1\.3\/context"/,
  "descriptor-version": /"ro-crate-metadata\.json" \/conformsTo\/@id: must be equal to constant "https:\/\/w3id\.org\/ro\/crate\/1\.3"/,
  "descriptor-conforms": /"ro-crate-metadata\.json" \/conformsTo: must be object/,
  "root-conforms": /entity "\.\/": must have required property 'conformsTo'/,
  "root-conforms-value": /entity "\.\/" \/conformsTo\/@id: must be equal to constant "https:\/\/quod\.bio\/spec\/v0\.1"/,
  "unknown-profile": /\.\/ conformsTo refers to ".*", which has no entity/,
  "profile-entity": /\/@graph: must contain .*"https:\/\/quod\.bio\/spec\/v0\.1"/,
  "profile-type": /"https:\/\/quod\.bio\/spec\/v0\.1" \/@type: must (be array|contain .*"Profile")/,
  "large-graph-table": /above 26214400 bytes \(25 MiB\)/,
};

const run = (...args: string[]) => new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
  const child = spawn(process.execPath, [cli, ...args]);
  let [stdout, stderr] = ["", ""];
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  child.on("close", (status) => done({ status, stdout, stderr }));
});

/** Every expected finding is reported, and nothing else is, bar follow-on errors about the same missing file. */
function matches(found: { file: string; message: string }[], expected: Finding[] = []) {
  const left = [...found];
  for (const { file, rule } of expected) {
    const at = left.findIndex((issue) => issue.file === file && WORDING[rule]!.test(issue.message));
    assert.ok(at >= 0, `${rule} not reported for ${file}: ${JSON.stringify(found)}`);
    left.splice(at, 1);
  }
  const rest = expected.some(({ rule }) => rule === "missing-schema") ? left.filter(({ message }) => !/no entity|file is missing/.test(message)) : left;
  assert.deepEqual(rest, []);
}

test("the suite covers its folders and rules", () => {
  const folders = ["valid", "invalid"].flatMap((folder) => readdirSync(join(suite, folder)).map((name) => `${folder}/${name}`));
  assert.deepEqual(cases.map(({ path }) => path).sort(), folders.sort());
  const rules = new Set(cases.flatMap(({ errors = [], warnings = [] }) => [...errors, ...warnings]).map(({ rule }) => rule));
  assert.deepEqual([...rules].sort(), Object.keys(WORDING).sort());
});

describe("spec/conformance", { concurrency: 4 }, () => {
  for (const { path, about, ok, summary, errors, warnings, pad } of cases) {
    test(`${path}: ${about}`, async () => {
      let dir = join(suite, path);
      if (pad) {
        cpSync(dir, join(temp, basename(path)), { recursive: true });
        dir = join(temp, basename(path));
        padParquet(join(dir, pad.path), pad.size);
      }
      const { status, stdout } = await run("check", dir, "--json");
      const report = JSON.parse(stdout);
      assert.deepEqual([report.ok, status], [ok, ok ? 0 : 1], stdout);
      matches(report.errors, errors);
      matches(report.warnings, warnings);
      if (!ok) return;
      assert.deepEqual(report.summary, summary);

      const crate = JSON.parse(readFileSync(join(dir, "ro-crate-metadata.json"), "utf8"));
      const expected = join(suite, "expected", basename(path));
      const rows = Object.fromEntries(localTables(crate).map(({ name, path: file, format }) => {
        const schema = JSON.parse(readFileSync(join(dir, `data/${name}.schema.json`), "utf8"));
        return [name, [...(format === "parquet" ? readParquet : readTable)(join(dir, file), schema, file)]];
      }));
      assert.deepEqual(rows, JSON.parse(readFileSync(join(expected, "rows.json"), "utf8")));

      const out = join(temp, `${basename(path)}-site`);
      const built = await run("build", dir, "--out", out);
      assert.equal(built.status, 0, built.stderr);
      for (const { name, format } of localTables(crate)) {
        assert.equal(existsSync(join(out, `data/${name}.json`)), format === "csv", `JSON twin of ${name}`);
      }
      if (pad) return; // its hash is of the padded file
      for (const name of ["croissant.json", "llms.txt"]) {
        const text = readFileSync(join(out, name), "utf8");
        if (process.env.UPDATE_GOLDENS) writeFileSync(join(expected, name), text);
        assert.equal(text, readFileSync(join(expected, name), "utf8"), name);
      }
    });
  }
});
