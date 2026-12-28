// The Parquet reader, the opt-in remote checks, the dev server's byte ranges and the MCP tools on Parquet tables.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parquetWriteBuffer } from "hyparquet-writer";
import { DataError, type Issue, type TableSchema } from "../src/core/csv.js";
import { assertWithinLimits, isHostedPath, MAX_FILE_BYTES } from "../src/core/hosted.js";
import { readGraphMeta } from "../src/core/meta.js";
import { excludes, parquetFooter, readParquet } from "../src/core/parquet.js";
import { byteRange } from "../src/core/range.js";
import { compressors as writers } from "./parquet-helpers.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const cli = join(root, "dist/cli/index.js");
const suite = join(root, "spec/conformance");
const temp = mkdtempSync(join(tmpdir(), "quod-parquet-"));
after(() => rmSync(temp, { recursive: true, force: true }));

let copies = 0;
/** A copy of a conformance Quod, with its metadata changed. */
function copy(name: string, change: (root: any, crate: any) => void = () => {}): string {
  const dir = join(temp, String(++copies));
  cpSync(join(suite, name), dir, { recursive: true });
  const path = join(dir, "ro-crate-metadata.json");
  const crate = JSON.parse(readFileSync(path, "utf8"));
  change(crate["@graph"].find((e: any) => e["@id"] === "./"), crate);
  writeFileSync(path, JSON.stringify(crate));
  return dir;
}

const field = (name: string, type: string) => ({ name, type, description: name }) as TableSchema["fields"][number];
const SCHEMA: TableSchema = { fields: [field("id", "integer"), field("name", "string"), field("day", "date"), field("long", "string")] };
const ROWS = Array.from({ length: 1000 }, (_, i) => ({
  id: i, name: `n${String(i).padStart(4, "0")}`, day: new Date(i * 86_400_000).toISOString().slice(0, 10), long: i % 9 ? `text ${i} ${"x".repeat(200)}` : null,
}));

/** 10 row groups of 100 rows, several pages each. */
function writeRows(path: string, options: object = {}) {
  const column = (name: keyof (typeof ROWS)[number]) => ROWS.map((row) => row[name]);
  writeFileSync(path, new Uint8Array(parquetWriteBuffer({
    schema: [
      { name: "root", num_children: 4 },
      { name: "id", type: "INT64", repetition_type: "REQUIRED" },
      { name: "name", type: "BYTE_ARRAY", converted_type: "UTF8", logical_type: { type: "STRING" }, repetition_type: "OPTIONAL" },
      { name: "day", type: "INT32", converted_type: "DATE", logical_type: { type: "DATE" }, repetition_type: "OPTIONAL" },
      { name: "long", type: "BYTE_ARRAY", converted_type: "UTF8", repetition_type: "OPTIONAL" },
    ],
    columnData: [
      { name: "id", data: ROWS.map(({ id }) => BigInt(id)) },
      { name: "name", data: column("name") },
      { name: "day", data: ROWS.map(({ day }) => new Date(day)) },
      { name: "long", data: column("long") },
    ],
    rowGroupSize: 100, pageSize: 1000, ...options,
  })));
  return path;
}

test("rows, row ranges and projections agree in every compression", () => {
  for (const codec of ["UNCOMPRESSED", "SNAPPY", "GZIP", "ZSTD"] as const) {
    if (codec === "ZSTD" && !(codec in writers)) continue; // this Node cannot write it; the conformance files cover it
    const file = writeRows(join(temp, `${codec}.parquet`), { codec, compressors: writers });
    const read = (options?: object) => [...readParquet(file, SCHEMA, "t.parquet", undefined, options)];
    assert.deepEqual(read(), ROWS, codec);
    for (const [start, end] of [[0, 1], [99, 101], [250, 640], [555, 556], [990, 5000], [1000, 1001]] as const) {
      assert.deepEqual(read({ start, end }), ROWS.slice(start, end), `${codec} ${start}-${end}`);
    }
    assert.deepEqual(read({ columns: ["day", "id"], start: 420, end: 422 }), ROWS.slice(420, 422).map(({ id, day }) => ({ id, day })));
  }
});

test("damaged files are reported by name, never thrown raw", () => {
  const good = readFileSync(writeRows(join(temp, "good.parquet")));
  const damaged = (name: string, bytes: Uint8Array, message: RegExp) => {
    const file = join(temp, name);
    writeFileSync(file, bytes);
    assert.throws(() => [...readParquet(file, SCHEMA, "t.parquet")], (error) => {
      assert.ok(error instanceof DataError, String(error));
      assert.equal(error.issue.file, "t.parquet");
      assert.match(error.issue.message, message);
      return true;
    }, name);
  };
  damaged("empty", new Uint8Array(0), /does not start with PAR1/);
  damaged("tiny", Buffer.from("PAR1"), /broken footer|does not end/);
  damaged("cut", good.subarray(0, good.length - 100), /does not end with PAR1/);
  damaged("encrypted", Buffer.concat([good.subarray(0, -4), Buffer.from("PARE")]), /encrypted/);
  const long = Buffer.from(good);
  long.writeUInt32LE(0xffffff, long.length - 8);
  damaged("footer-length", long, /longer than the file/);
  const zeroed = Buffer.from(good);
  zeroed.fill(0, 4, 5000);
  damaged("pages", zeroed, /column "\w+" cannot be read/);
});

test("statistics rule out row groups only when they are sure to", () => {
  const { row_groups } = parquetFooter(join(temp, "good.parquet"), "t.parquet");
  const stats = (column: number, group: number) => row_groups[group]!.columns[column]!.meta_data!.statistics;
  const left = (column: number, wanted: any) => row_groups.flatMap((_, group) => (excludes(stats(column, group), SCHEMA.fields[column]!, wanted) ? [] : [group]));
  assert.deepEqual(left(0, 250), [2]);
  assert.deepEqual(left(0, -1), []);
  assert.deepEqual(left(1, "n0999"), [9]);
  assert.deepEqual(left(2, "1970-01-02"), [0]);
  assert.deepEqual(left(0, null), []);
  assert.equal(left(3, null).length, 10);
  assert.equal(left(0, undefined).length, 10);
  // Byte order and JavaScript's string order differ beyond ASCII, so those bounds are not used.
  assert.equal(excludes({ min_value: "a", max_value: "é" }, field("s", "string"), "z"), false);
  assert.equal(excludes({ min_value: "2024-01-01T00:00:00Z", max_value: "2024-01-01T00:00:00Z" }, field("s", "datetime"), "2025-01-01T00:00:00Z"), false);
  assert.equal(excludes({ min_value: NaN, max_value: NaN }, field("n", "number"), 1), false);
  assert.equal(excludes(undefined, field("n", "number"), 1), false);
});

test("problems carry their row and column, and a bad schema stops the read", () => {
  const issues: Issue[] = [];
  const file = join(suite, "invalid/not-finite/data/genes.parquet");
  const schema = JSON.parse(readFileSync(join(suite, "invalid/not-finite/data/genes.schema.json"), "utf8"));
  const rows = [...readParquet(file, schema, "g.parquet", (issue) => void issues.push(issue))];
  assert.deepEqual(rows.map((row) => row.score), [null, 1, null]);
  assert.deepEqual(issues.map(({ row, column }) => [row, column]), [[1, "score"], [3, "score"]]);
  assert.throws(() => [...readParquet(file, SCHEMA, "g.parquet")], /columns are \[gene, count, score\]/);
});

test("meta.inputs.tableColumns is checked without running the module", () => {
  const meta = (inputs: string) => () => readGraphMeta(`export const meta = { inputs: ${inputs} };`);
  assert.deepEqual(meta(`{ tables: ["a"], files: [], tableColumns: { a: ["x", "y"] } }`)(), { inputs: { tables: ["a"], files: [], tableColumns: { a: ["x", "y"] } } });
  for (const columns of ["[]", "null", `{ b: ["x"] }`, "{ a: [] }", `{ a: "x" }`, `{ a: ["x", "x"] }`, "{ a: [1] }"]) {
    assert.throws(meta(`{ tables: ["a"], files: [], tableColumns: ${columns} }`), /tableColumns/, columns);
  }
});

test("quod.bio takes Parquet files of up to 5 GiB", () => {
  assert.ok(isHostedPath("data/genes.parquet"));
  assert.doesNotThrow(() => assertWithinLimits([{ path: "data/genes.parquet", size: MAX_FILE_BYTES }]));
  assert.throws(() => assertWithinLimits([{ path: "data/genes.parquet", size: MAX_FILE_BYTES + 1 }]), /quod:fullData/);
  assert.equal(MAX_FILE_BYTES, 5 * 1024 ** 3);
});

// ---------- check --verify-remote ----------

const remoteFile = readFileSync(join(suite, "valid/parquet-only/data/with_snappy.parquet"));
const remoteSchema = readFileSync(join(suite, "valid/parquet-only/data/with_snappy.schema.json"), "utf8");
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Serves `remoteFile`, misbehaving as the first part of the path says. */
const requests: string[] = [];
function host({ url, method, headers }: IncomingMessage, response: ServerResponse) {
  const mode = url!.split("/")[1]!;
  requests.push(`${mode} ${method} ${headers.range ?? "whole"}`);
  if (mode === "gone") return response.writeHead(404).end();
  if (mode === "nohead" && method === "HEAD") return response.writeHead(405).end();
  if (mode === "moved") return response.writeHead(302, { location: "/plain/reads.parquet" }).end();
  const range = mode === "norange" ? undefined : byteRange(headers.range, remoteFile.length);
  const body = remoteFile.subarray(...(range ?? [0]));
  response.writeHead(range ? 206 : 200, {
    "content-length": body.length, ...(range ? { "content-range": `bytes ${range[0]}-${range[1] - 1}/${remoteFile.length}` } : {}),
  });
  response.end(method === "HEAD" ? undefined : body);
}
const server = createServer(host);
// The CLI only follows https, so its fetch is pointed at the test server for one https host.
const shim = join(temp, "shim.mjs");
before(async () => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  writeFileSync(shim, `
const real = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const { host, pathname } = new URL(url);
  if (host !== "data.example.org") throw new Error("unexpected request to " + url);
  const response = await real("http://127.0.0.1:${(server.address() as AddressInfo).port}" + pathname, init);
  if (pathname.startsWith("/moved/")) return response; // its address is http
  return new Proxy(response, { get: (target, key) => {
    const value = key === "url" ? url : Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
};`);
});
after(() => {
  server.closeAllConnections();
  server.close();
});

async function verify(entry: object, flags = ["--verify-remote"], schema = remoteSchema) {
  const dir = copy("valid/external-tables", (dataset, crate) => {
    dataset["quod:fullData"] = [{ ...dataset["quod:fullData"][0], contentSize: remoteFile.length, sha256: sha(remoteFile), rowCount: 300, ...entry }];
    // The other table's schema is no longer used by anything.
    const kept = (e: any) => e["@id"] !== "data/all_sites.schema.json";
    dataset.hasPart = dataset.hasPart.filter(kept);
    crate["@graph"] = crate["@graph"].filter(kept);
  });
  rmSync(join(dir, "data/all_sites.schema.json"));
  writeFileSync(join(dir, "data/all_reads.schema.json"), schema);
  requests.length = 0;
  const child = spawn(process.execPath, ["--import", pathToFileURL(shim).href, cli, "check", dir, "--json", ...flags]);
  let stdout = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  const status = await new Promise((done) => child.on("close", done));
  const { ok, errors, warnings } = JSON.parse(stdout);
  assert.deepEqual([ok, status], errors.length ? [false, 1] : [true, 0]);
  return { errors: errors.map((e: Issue) => e.message), warnings: warnings.map((w: Issue) => w.message), requests: [...requests] };
}
const at = (mode: string) => `https://data.example.org/${mode}/reads.parquet`;

test("check is offline unless asked, and --verify-sha256 needs --verify-remote", async () => {
  assert.deepEqual(await verify({ url: at("gone") }, []), { errors: [], warnings: [], requests: [] });
  const { status, stderr } = spawnSync(process.execPath, [cli, "check", join(suite, "valid/csv-only"), "--verify-sha256"], { encoding: "utf8" });
  assert.equal(status, 1);
  assert.match(stderr, /--verify-sha256 needs --verify-remote/);
});

test("--verify-remote compares size, columns and rows without downloading the file", async () => {
  const good = await verify({ url: at("plain") });
  assert.deepEqual([good.errors, good.warnings], [[], []]);
  assert.deepEqual(good.requests.map((r) => r.split(" ")[1]), ["HEAD", "GET"]);
  assert.ok(good.requests.every((r) => r.includes("HEAD") || r.includes("bytes=")));

  assert.deepEqual((await verify({ url: at("nohead") })).errors, []);
  assert.match((await verify({ url: at("plain"), contentSize: 12 })).errors[0], /is \d+ bytes, but contentSize is 12/);
  assert.match((await verify({ url: at("plain"), rowCount: 301 })).errors[0], /has 300 rows, but rowCount is 301/);
  assert.match((await verify({ url: at("plain") }, undefined, remoteSchema.replace('"count"', '"reads"'))).errors[0], /does not match data\/all_reads\.schema\.json: columns are/);
  assert.match((await verify({ url: at("gone") })).errors[0], /could not be verified: HTTP 404/);
  assert.match((await verify({ url: at("moved") })).errors[0], /not https/);
  // What cannot be checked is said, not passed over.
  const norange = await verify({ url: at("norange") });
  assert.deepEqual(norange.errors, []);
  assert.match(norange.warnings[0], /does not serve byte ranges/);
});

test("--verify-sha256 hashes the whole file", async () => {
  const both = ["--verify-remote", "--verify-sha256"];
  const good = await verify({ url: at("plain") }, both);
  assert.deepEqual(good.errors, []);
  assert.equal(good.requests.at(-1), "plain GET whole");
  assert.match((await verify({ url: at("plain"), sha256: "0".repeat(64) }, both)).errors[0], /sha256 is [a-f0-9]{64}, but the Quod declares 0{64}/);
  assert.deepEqual((await verify({ url: at("plain"), sha256: "0".repeat(64) })).errors, [], "not checked without the flag");
});

// ---------- dev ----------

test("byte ranges", () => {
  assert.deepEqual(byteRange("bytes=0-9", 100), [0, 10]);
  assert.deepEqual(byteRange("bytes=90-", 100), [90, 100]);
  assert.deepEqual(byteRange("bytes=-8", 100), [92, 100]);
  assert.deepEqual(byteRange("bytes=-800", 100), [0, 100]);
  assert.deepEqual(byteRange("bytes=50-5000", 100), [50, 100]);
  for (const none of ["bytes=100-", "bytes=-0"]) assert.equal(byteRange(none, 100), null, none);
  for (const whole of [undefined, "", "bytes=-", "bytes=5-2", "bytes=0-1,4-5", "items=0-1"]) assert.equal(byteRange(whole, 100), undefined, whole);
});

test("the dev server serves Parquet by byte range", async (t) => {
  const child = spawn(process.execPath, [cli, "dev", join(suite, "valid/mixed"), "--port", "0"]);
  t.after(() => child.kill());
  let origin = "";
  for await (const line of createInterface({ input: child.stdout })) if ((origin = /http:\S+/.exec(line)?.[0] ?? "")) break;
  const bytes = readFileSync(join(suite, "valid/mixed/data/genes.parquet"));
  const url = `${origin}/data/genes.parquet`;

  const whole = await fetch(url);
  assert.deepEqual([whole.status, whole.headers.get("content-type"), whole.headers.get("accept-ranges")], [200, "application/vnd.apache.parquet", "bytes"]);
  assert.ok(bytes.equals(Buffer.from(await whole.arrayBuffer())));
  const tail = await fetch(url, { headers: { range: "bytes=-8" } });
  assert.deepEqual([tail.status, tail.headers.get("content-range")], [206, `bytes ${bytes.length - 8}-${bytes.length - 1}/${bytes.length}`]);
  assert.ok(bytes.subarray(-8).equals(Buffer.from(await tail.arrayBuffer())));
  const beyond = await fetch(url, { headers: { range: `bytes=${bytes.length}-` } });
  assert.deepEqual([beyond.status, beyond.headers.get("content-range")], [416, `bytes */${bytes.length}`]);
  const head = await fetch(url, { method: "HEAD" });
  assert.equal(Number(head.headers.get("content-length")), bytes.length);
});

// ---------- mcp ----------

test("the MCP tools read Parquet tables and describe external ones, offline", async (t) => {
  const dir = copy("valid/external-tables", (dataset, crate) => {
    dataset.hasPart.push({ "@id": "data/rows.parquet" }, { "@id": "data/rows.schema.json" });
    crate["@graph"].push({ "@id": "data/rows.parquet", "@type": "File", encodingFormat: "application/vnd.apache.parquet" });
  });
  writeRows(join(dir, "data/rows.parquet"));
  writeFileSync(join(dir, "data/rows.schema.json"), JSON.stringify({ ...SCHEMA, primaryKey: "id" }));
  const child = spawn(process.execPath, [cli, "mcp", dir]);
  t.after(() => child.kill());
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const ask = async (name: string, args: object = {}): Promise<any> => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })}\n`);
    const { result } = JSON.parse((await replies.next()).value!);
    assert.ok(!result.isError, result.content[0].text);
    return result.structuredContent;
  };

  const { full_data, tables: names } = await ask("quod_inspect_crate");
  assert.deepEqual(names, ["genes", "rows"]);
  assert.deepEqual(full_data.map((f: any) => [f.table, f.schema, f.row_count, f.content_size]), [
    ["all_reads", "data/all_reads.schema.json", 48000000, 123456789], ["all_sites", "data/all_sites.schema.json", null, 123456789],
    [undefined, undefined, undefined, 5000000000],
  ]);

  const { tables } = await ask("quod_list_tables");
  assert.deepEqual(tables.map((x: any) => [x.name, x.location, x.format, x.row_count]), [
    ["genes", "local", "csv", 3], ["rows", "local", "parquet", 1000], ["all_reads", "external", "parquet", 48000000], ["all_sites", "external", "csv", null],
  ]);
  const reads = tables[2];
  assert.deepEqual(reads.columns[2], { name: "quality", type: "integer", unit: "Phred", description: "Mapping quality." });
  assert.deepEqual([reads.url, reads.encoding_format, reads.license, reads.content_size, reads.sha256.length],
    ["https://data.example.org/all_reads.parquet", "application/vnd.apache.parquet", "CC BY 4.0", 123456789, 64]);

  const query = (args: object) => ask("quod_query_table", { table: "rows", ...args });
  assert.deepEqual(await query({ limit: 2, offset: 99 }), {
    table: "rows", total_rows: 1000, matched_rows: 1000, offset: 99, limit: 2, rows: ROWS.slice(99, 101), truncated: false, next_offset: 101,
  });
  assert.deepEqual((await query({ columns: ["day", "id"], offset: 998 })).rows, ROWS.slice(998).map(({ id, day }) => ({ day, id })));
  const one = await query({ filter: { column: "name", equals: "n0512" }, columns: ["id"] });
  assert.deepEqual([one.total_rows, one.matched_rows, one.rows, one.next_offset], [1000, 1, [{ id: 512 }], null]);
  assert.deepEqual((await query({ filter: { column: "id", equals: "512" }, columns: ["name"] })).rows, [{ name: "n0512" }]);
  const nulls = ROWS.filter((row) => row.long === null);
  const page = await query({ filter: { column: "long", equals: null }, columns: ["id"], limit: 5, offset: 10 });
  assert.deepEqual([page.matched_rows, page.rows, page.next_offset], [nulls.length, nulls.slice(10, 15).map(({ id }) => ({ id })), 15]);
  const contains = await query({ filter: { column: "name", contains: "99" }, columns: ["id"], limit: 500 });
  assert.deepEqual(contains.rows, ROWS.filter((row) => row.name.includes("99")).map(({ id }) => ({ id })));
  assert.deepEqual((await query({ filter: { column: "id", equals: 5000 } })).rows, []);
  const big = await query({ limit: 100000 });
  assert.equal(big.limit, 500);
  assert.ok(big.truncated && Buffer.byteLength(JSON.stringify(big.rows)) <= 65536);
  assert.equal(big.next_offset, big.rows.length);

  const summary = await ask("quod_summarize_table", { table: "rows", columns: ["id", "long"] });
  assert.deepEqual(summary.columns.map((c: any) => [c.name, c.null_count, c.max]), [["id", 0, 999], ["long", nulls.length, undefined]]);
  assert.equal((await ask("quod_summarize_table", { table: "rows" })).columns.length, 4);

  for (const tool of ["quod_query_table", "quod_summarize_table"]) {
    const external = await ask(tool, { table: "all_reads" });
    assert.deepEqual([external.location, external.url, external.columns.length, "rows" in external], ["external", reads.url, 3, false]);
    assert.match(external.snippet, /q = quod_bio\.open\(.*\)\ntable = q\.tables\["all_reads"\]/);
  }

  // Row counts and pages come from the footer and the pages needed, so damage elsewhere goes unnoticed.
  const file = join(dir, "data/rows.parquet");
  const bytes = readFileSync(file);
  const meta = parquetFooter(file, "rows").row_groups[0]!.columns[0]!.meta_data!;
  bytes.fill(0xff, Number(meta.data_page_offset), Number(meta.data_page_offset + meta.total_compressed_size));
  writeFileSync(file, bytes);
  assert.equal((await ask("quod_list_tables")).tables[1].row_count, 1000);
  assert.deepEqual((await query({ offset: 500, limit: 1 })).rows, [ROWS[500]]);
  assert.deepEqual((await query({ filter: { column: "id", equals: 700 }, columns: ["id"] })).rows, [{ id: 700 }]);
});
