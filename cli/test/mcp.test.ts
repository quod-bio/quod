import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import pkg from "../../package.json" with { type: "json" };

const root = fileURLToPath(new URL("../../", import.meta.url));
const example = "examples/culex-pipiens-pangenome";
const readJson = (file: string) => JSON.parse(readFileSync(join(root, example, file), "utf8"));
const graph: any[] = readJson("ro-crate-metadata.json")["@graph"];
const dataset = graph.find((e) => e["@id"] === "./");

const server = spawn(process.execPath, ["dist/cli/index.js", "mcp", example], { cwd: root });
after(() => server.kill());
const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();

let id = 0;
async function send(line: string): Promise<any> {
  server.stdin.write(`${line}\n`);
  const { value } = await lines.next();
  return JSON.parse(value!);
}
async function rpc(method: string, params?: object): Promise<any> {
  const reply = await send(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }));
  assert.equal(reply.id, id);
  return reply;
}
async function call(name: string, args: object = {}): Promise<any> {
  const { result } = await rpc("tools/call", { name, arguments: args });
  assert.ok(!result.isError, result.content[0].text);
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  return result.structuredContent;
}

test("initialize and tools/list", async () => {
  const { result } = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
  assert.equal(result.protocolVersion, "2025-06-18");
  assert.deepEqual(result.capabilities, { tools: {} });
  assert.deepEqual(result.serverInfo, { name: "quod-bio", version: pkg.version });
  server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

  const { tools } = (await rpc("tools/list")).result;
  assert.deepEqual(
    tools.map((t: any) => t.name),
    ["quod_inspect_crate", "quod_list_tables", "quod_query_table", "quod_summarize_table", "quod_check", "quod_read_preprint"],
  );
  assert.ok(tools.every((t: any) => t.annotations.readOnlyHint && t.inputSchema.type === "object"));
});

test("quod_inspect_crate and quod_list_tables", async () => {
  const info = await call("quod_inspect_crate");
  assert.equal(info.title, dataset.name);
  assert.equal(info.doi, "10.64898/2026.07.25.740720");
  assert.equal(info.license, "https://creativecommons.org/licenses/by/4.0/");
  assert.equal(info.headline_finding, dataset["quod:headlineFinding"]);
  assert.deepEqual(info.authors, ["Tyler Maire", "Erin Maley", "Theresa Miller", "Kyle Kosinski"]);
  assert.deepEqual(info.curation_notes, dataset["quod:curationNotes"]);
  assert.equal(info.tables.length, 10);
  assert.deepEqual(info.files.map((f: any) => f.key), ["tree_intact_loci", "tree_all_loci"]);
  assert.deepEqual(info.graphs.map((g: any) => g.path), ["graphs/absence-tests.js", "graphs/shared-alleles.js", "graphs/synteny-dotplots.js"].sort());

  const { tables } = await call("quod_list_tables");
  const table = tables.find((t: any) => t.name === "d_statistics");
  const schema = readJson("data/d_statistics.schema.json");
  assert.equal(table.row_count, readJson("data/d_statistics.json").length);
  assert.deepEqual(table.primary_key, ["test", "locus_set", "site_class"]);
  assert.deepEqual(table.columns, schema.fields.map((f: any) => ({ name: f.name, type: f.type, unit: f.unit ?? null, description: f.description })));
});

test("quod_query_table", async () => {
  const rows: any[] = readJson("data/d_statistics.json");
  assert.deepEqual(await call("quod_query_table", { table: "d_statistics", limit: 2, offset: 1 }), {
    table: "d_statistics",
    total_rows: rows.length,
    matched_rows: rows.length,
    offset: 1,
    limit: 2,
    rows: rows.slice(1, 3),
    truncated: false,
    next_offset: 3,
  });
  const filtered = await call("quod_query_table", { table: "d_statistics", filter: { column: "test", equals: "T1" }, columns: ["test", "d"] });
  const t1 = rows.filter((r) => r.test === "T1");
  assert.equal(filtered.matched_rows, t1.length);
  assert.deepEqual(filtered.rows, t1.map((r) => ({ test: r.test, d: r.d })));
  const contains = await call("quod_query_table", { table: "d_statistics", filter: { column: "p3", contains: "MOLEST" } });
  assert.deepEqual(contains.rows, rows.filter((r) => r.p3.includes("molestus")));
  const big = await call("quod_query_table", { table: "gene_positions", limit: 100000 });
  assert.equal(big.limit, 500);
  assert.equal(big.rows.length, 500);

  for (const args of [{ table: "../secrets" }, { table: "d_statistics", columns: ["nope"] }, { table: "d_statistics", filter: { column: "d" } }]) {
    const { result } = await rpc("tools/call", { name: "quod_query_table", arguments: args });
    assert.equal(result.isError, true, JSON.stringify(args));
  }
});

test("quod_check and quod_read_preprint", async () => {
  const cli = spawnSync(process.execPath, ["dist/cli/index.js", "check", example, "--json"], { cwd: root, encoding: "utf8" });
  assert.deepEqual(await call("quod_check"), JSON.parse(cli.stdout));

  const preprint = readJson("preprint.json");
  const overview = await call("quod_read_preprint");
  assert.equal(overview.abstract, preprint.abstract);
  const { id: sectionId } = preprint.sections[0];
  assert.deepEqual(await call("quod_read_preprint", { id: sectionId }), { section: preprint.sections[0] });
});

test("quod_summarize_table on a real table", async () => {
  const rows: any[] = readJson("data/d_statistics.json");
  const summary = await call("quod_summarize_table", { table: "d_statistics" });
  assert.equal(summary.row_count, rows.length);
  const d = summary.columns.find((c: any) => c.name === "d");
  const values = rows.map((r) => r.d).filter((v) => v !== null);
  assert.equal(d.non_null, values.length);
  assert.equal(d.min, Math.min(...values));
  assert.equal(d.max, Math.max(...values));
  assert.ok(Math.abs(d.mean - values.reduce((a, b) => a + b, 0) / values.length) < 1e-12);
  assert.equal(d.distinct_count, new Set(values).size);
  assert.ok(!("top_values" in d));

  for (const args of [{ table: "nope" }, {}]) {
    const { result } = await rpc("tools/call", { name: "quod_summarize_table", arguments: args });
    assert.equal(result.isError, true, JSON.stringify(args));
  }
});

test("byte cap and summaries on generated tables", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "quod-mcp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(spawnSync(process.execPath, ["dist/cli/index.js", "init", dir], { cwd: root }).status, 0);
  const meta = JSON.parse(readFileSync(join(dir, "ro-crate-metadata.json"), "utf8"));
  const dataset = meta["@graph"].find((e: any) => e["@id"] === "./");
  const add = (name: string, types: Record<string, string>, csv: string[], extra: object = {}) => {
    dataset.hasPart.push({ "@id": `data/${name}.csv` });
    const fields = Object.entries(types).map(([field, type]) => ({ name: field, type, description: field }));
    writeFileSync(join(dir, `data/${name}.schema.json`), JSON.stringify({ fields, ...extra }));
    writeFileSync(join(dir, `data/${name}.csv`), `${[Object.keys(types).join(","), ...csv].join("\n")}\n`);
  };
  const long = "é".repeat(10_000); // 20,000 bytes of UTF-8
  add("wide", { id: "integer", text: "string" }, Array.from({ length: 10 }, (_, i) => `${i},${long}`));
  add("giant", { id: "integer", text: "string" }, [`1,${"x".repeat(100_000)}`, "2,y", `3,${"x".repeat(100_000)}`]);
  add("mixed", { s: "string", b: "boolean", i: "integer", n: "number", gone: "number" },
    ["b,true,1,0.5,", "a,false,2,,", "b,,,2.5,", "a,true,2,3,", ",true,7,-1,"], { primaryKey: "s", missingValues: [""] });
  add("empty", { s: "string", n: "number" }, []);
  add("many", { s: "string", i: "integer" }, Array.from({ length: 10_050 }, (_, i) => `v${i},${i}`));
  writeFileSync(join(dir, "ro-crate-metadata.json"), JSON.stringify(meta));

  const child = spawn(process.execPath, ["dist/cli/index.js", "mcp", dir], { cwd: root });
  t.after(() => child.kill());
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const ask = async (name: string, args: object): Promise<any> => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })}\n`);
    const { result } = JSON.parse((await replies.next()).value!);
    assert.ok(!result.isError, result.content[0].text);
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    return result.structuredContent;
  };
  const size = (rows: unknown) => Buffer.byteLength(JSON.stringify(rows));

  // Three 20 KB rows fit under 64 KB; following next_offset visits every row once.
  const seen: number[] = [];
  for (let offset: number | null = 0; offset !== null; ) {
    const page: any = await ask("quod_query_table", { table: "wide", offset });
    assert.ok(size(page.rows) <= 65536);
    assert.equal(page.matched_rows, 10);
    assert.equal(page.truncated, page.next_offset !== null);
    seen.push(...page.rows.map((r: any) => r.id));
    if (offset === 0) assert.deepEqual([page.rows.length, page.next_offset], [3, 3]);
    offset = page.next_offset;
  }
  assert.deepEqual(seen, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  // Stopping at `limit` is not truncation, and projecting the long column away lifts the cap.
  const limited = await ask("quod_query_table", { table: "wide", limit: 2 });
  assert.deepEqual([limited.truncated, limited.next_offset], [false, 2]);
  assert.equal((await ask("quod_query_table", { table: "wide", columns: ["id"] })).rows.length, 10);

  // A row over the cap comes alone.
  const giant = await ask("quod_query_table", { table: "giant" });
  assert.deepEqual([giant.rows.length, giant.truncated, giant.next_offset], [1, true, 1]);
  const next = await ask("quod_query_table", { table: "giant", offset: 1 });
  assert.deepEqual([next.rows.length, next.truncated, next.next_offset], [1, true, 2]);
  const last = await ask("quod_query_table", { table: "giant", offset: 2 });
  assert.deepEqual([last.rows.length, last.truncated, last.next_offset], [1, false, null]);
  const past = await ask("quod_query_table", { table: "giant", offset: 3 });
  assert.deepEqual([past.rows.length, past.truncated, past.next_offset], [0, false, null]);

  // The duplicate keys in `mixed` are `check`'s business; a summary does not hold keys in memory.
  const column = (name: string, type: string, non_null: number, distinct_count: number, rest: object) =>
    ({ name, type, unit: null, non_null, null_count: 5 - non_null, distinct_count, distinct_capped: false, ...rest });
  assert.deepEqual(await ask("quod_summarize_table", { table: "mixed" }), {
    table: "mixed",
    row_count: 5,
    columns: [
      column("s", "string", 4, 2, { top_values: [{ value: "a", count: 2 }, { value: "b", count: 2 }] }),
      column("b", "boolean", 4, 2, { top_values: [{ value: true, count: 3 }, { value: false, count: 1 }] }),
      column("i", "integer", 4, 3, { min: 1, max: 7, mean: 3 }),
      column("n", "number", 4, 4, { min: -1, max: 3, mean: 1.25 }),
      column("gone", "number", 0, 0, {}),
    ],
  });

  const empty = await ask("quod_summarize_table", { table: "empty" });
  assert.equal(empty.row_count, 0);
  assert.deepEqual(empty.columns.map((c: any) => [c.non_null, c.null_count, c.distinct_count, c.top_values, c.min]),
    [[0, 0, 0, [], undefined], [0, 0, 0, undefined, undefined]]);

  const many = await ask("quod_summarize_table", { table: "many" });
  assert.equal(many.row_count, 10_050);
  for (const c of many.columns) assert.deepEqual([c.distinct_count, c.distinct_capped, c.non_null], [10_000, true, 10_050]);
  assert.equal(many.columns[0].top_values.length, 5);
  assert.deepEqual([many.columns[1].max, many.columns[1].mean], [10_049, 5024.5]);

  // Long values are previewed, so a summary cannot blow out the context either.
  const [, text] = (await ask("quod_summarize_table", { table: "wide" })).columns;
  assert.deepEqual(text.top_values, [{ value: `${"é".repeat(200)}…`, count: 10, value_truncated: true }]);
  assert.equal(text.distinct_count, 1);
});

test("protocol errors", async () => {
  assert.equal((await rpc("resources/list")).error.code, -32601);
  assert.equal((await rpc("tools/call", { name: "constructor" })).error.code, -32602);
  assert.equal((await send("not json")).error.code, -32700);
  assert.deepEqual((await rpc("ping")).result, {});
});
