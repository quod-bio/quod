import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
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
    ["quod_inspect_crate", "quod_list_tables", "quod_query_table", "quod_check", "quod_read_preprint"],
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

test("protocol errors", async () => {
  assert.equal((await rpc("resources/list")).error.code, -32601);
  assert.equal((await rpc("tools/call", { name: "constructor" })).error.code, -32602);
  assert.equal((await send("not json")).error.code, -32700);
  assert.deepEqual((await rpc("ping")).result, {});
});
