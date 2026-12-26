// A small read-only MCP server: newline-delimited JSON-RPC 2.0 on stdio.
// Only protocol messages go to stdout.
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import pkg from "../../../package.json" with { type: "json" };
import { authorNames, tableNames } from "../core/compilers.js";
import { byId, entities, loadCrate, type LoadedCrate } from "../core/crate.js";
import { castValue, readTable, schemaProblems, type Row, type TableSchema, type Value } from "../core/csv.js";
import { checkCrate } from "../core/validate.js";

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;
const MAX_ROW_BYTES = 65536;
const MAX_DISTINCT = 10_000;
const MAX_TOP_VALUES = 5;
const MAX_VALUE_CHARS = 200;

function open(dir: string): LoadedCrate {
  const loaded = loadCrate(dir);
  if (!loaded.crate) throw new Error(loaded.issues.map((i) => `${i.file}: ${i.message}`).join("; "));
  return loaded;
}

/** `keys: false` skips the primaryKey check, which holds every key in memory. */
function table(loaded: LoadedCrate, name: string, { keys = true } = {}) {
  const file = (path: string) => loaded.data.find((f) => f.path === path);
  const csv = file(`data/${name}.csv`);
  const schemaFile = file(`data/${name}.schema.json`);
  if (!csv || !schemaFile || !tableNames(loaded.crate).includes(name)) {
    throw new Error(`unknown table "${name}"; tables: ${tableNames(loaded.crate).join(", ")}`);
  }
  const schema: TableSchema = JSON.parse(readFileSync(schemaFile.abs, "utf8"));
  const problems = schemaProblems(schema);
  if (problems.length > 0) throw new Error(`data/${name}.schema.json: ${problems.join("; ")}`);
  return { schema, rows: readTable(csv.abs, keys ? schema : { ...schema, primaryKey: undefined }, csv.path) };
}

function inspectCrate(dir: string) {
  const loaded = open(dir);
  const { crate, preprint } = loaded;
  const root = byId(crate).get("./") ?? {};
  return {
    title: root.name,
    slug: root["quod:slug"],
    doi: preprint?.doi,
    license: root.license?.["@id"],
    headline_finding: root["quod:headlineFinding"],
    attribution: root["quod:attribution"],
    authors: authorNames(crate),
    curation_notes: root["quod:curationNotes"],
    tables: tableNames(crate),
    files: entities(crate)
      .filter((e) => e["quod:fileKey"] !== undefined)
      .map((e) => ({ path: e["@id"], key: e["quod:fileKey"], name: e.name, encoding_format: e.encodingFormat })),
    graphs: loaded.graphs.map((g) => {
      const e = byId(crate).get(g.path) ?? {};
      return { path: g.path, title: e.name, subtitle: e["quod:subtitle"], inputs: e["quod:inputs"] };
    }),
  };
}

function listTables(dir: string) {
  const loaded = open(dir);
  return {
    tables: tableNames(loaded.crate).map((name) => {
      const { schema, rows } = table(loaded, name);
      let count = 0;
      for (const _ of rows) count++;
      return {
        name,
        row_count: count,
        primary_key: schema.primaryKey === undefined ? null : [schema.primaryKey].flat(),
        columns: schema.fields.map(({ name, type, unit, description }) => ({ name, type, unit: unit ?? null, description })),
      };
    }),
  };
}

function integer(value: unknown, fallback: number, minimum: number, label: string): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || (value as number) < minimum) throw new Error(`${label} must be an integer >= ${minimum}`);
  return value as number;
}

function queryTable(dir: string, args: any) {
  const { schema, rows } = table(open(dir), String(args.table));
  const field = (name: unknown) => {
    const found = schema.fields.find((f) => f.name === name);
    if (!found) throw new Error(`unknown column "${name}"; columns: ${schema.fields.map((f) => f.name).join(", ")}`);
    return found;
  };
  const limit = Math.min(integer(args.limit, DEFAULT_LIMIT, 1, "limit"), MAX_LIMIT);
  const offset = integer(args.offset, 0, 0, "offset");
  if (args.columns !== undefined && !(Array.isArray(args.columns) && args.columns.length > 0)) {
    throw new Error("columns must be a non-empty array of column names");
  }
  const columns: string[] = args.columns?.map((name: unknown) => field(name).name) ?? schema.fields.map((f) => f.name);

  let matches: (row: Row) => boolean = () => true;
  if (args.filter !== undefined) {
    const { column, equals, contains } = args.filter;
    const found = field(column);
    const { name, type } = found;
    if ((equals === undefined) === (contains === undefined)) throw new Error("filter needs exactly one of equals or contains");
    if (equals !== undefined) {
      const wanted: Value | undefined = typeof equals === "string" && type !== "string" ? castValue(equals, found) : equals;
      matches = (row) => row[name] === wanted;
    } else {
      const needle = String(contains).toLowerCase();
      matches = (row) => row[name] !== null && String(row[name]).toLowerCase().includes(needle);
    }
  }

  const page: Row[] = [];
  let total = 0;
  let matched = 0;
  let bytes = 2; // the enclosing []
  let truncated = false;
  for (const row of rows) {
    total++;
    if (!matches(row)) continue;
    if (matched++ < offset || page.length >= limit || truncated) continue;
    const picked = Object.fromEntries(columns.map((c) => [c, row[c]!]));
    bytes += Buffer.byteLength(JSON.stringify(picked)) + (page.length > 0 ? 1 : 0);
    // The first row always goes in, however big, so paging by next_offset always advances.
    if (page.length > 0 && bytes > MAX_ROW_BYTES) truncated = true;
    else page.push(picked);
  }
  const end = offset + page.length;
  return {
    table: String(args.table), total_rows: total, matched_rows: matched, offset, limit, rows: page,
    truncated, next_offset: end < matched ? end : null,
  };
}

interface ColumnStats {
  nonNull: number;
  nulls: number;
  /** Distinct values and their counts, keyed so that no entry holds a long string. */
  values: Map<Value, { value: Value; count: number }>;
  capped: boolean;
  min: number;
  max: number;
  mean: number;
}

/** A long string is keyed by its hash and kept only as a preview, which bounds memory and the reply. */
function distinctEntry(value: Value): [Value, { value: Value; count: number; value_truncated?: true }] {
  if (typeof value !== "string" || value.length <= MAX_VALUE_CHARS) return [value, { value, count: 0 }];
  const preview = `${value.slice(0, MAX_VALUE_CHARS).replace(/[\ud800-\udbff]$/, "")}…`;
  return [`sha256:${createHash("sha256").update(value).digest("hex")}${preview}`, { value: preview, count: 0, value_truncated: true }];
}

function summarizeTable(dir: string, args: any) {
  const { schema, rows } = table(open(dir), String(args.table), { keys: false });
  const stats: ColumnStats[] = schema.fields.map(() => ({
    nonNull: 0, nulls: 0, values: new Map(), capped: false, min: Infinity, max: -Infinity, mean: 0,
  }));
  let count = 0;
  for (const row of rows) {
    count++;
    schema.fields.forEach(({ name }, i) => {
      const column = stats[i]!;
      const value = row[name]!;
      if (value === null) return void column.nulls++;
      column.nonNull++;
      if (typeof value === "number") {
        column.min = Math.min(column.min, value);
        column.max = Math.max(column.max, value);
        column.mean += (value - column.mean) / column.nonNull;
      }
      const [key, entry] = distinctEntry(value);
      let found = column.values.get(key);
      if (!found) {
        if (column.values.size >= MAX_DISTINCT) return void (column.capped = true);
        column.values.set(key, (found = entry));
      }
      found.count++;
    });
  }
  return {
    table: String(args.table),
    row_count: count,
    columns: schema.fields.map(({ name, type, unit }, i) => {
      const { nonNull, nulls, values, capped, min, max, mean } = stats[i]!;
      const numeric = type === "integer" || type === "number";
      return {
        name, type, unit: unit ?? null,
        non_null: nonNull, null_count: nulls, distinct_count: values.size, distinct_capped: capped,
        ...(numeric && nonNull > 0 ? { min, max, mean } : {}),
        // Ties go to the value that sorts first. Once capped, only the values tracked are ranked.
        ...(numeric ? {} : {
          top_values: [...values.values()]
            .sort((a, b) => b.count - a.count || (String(a.value) < String(b.value) ? -1 : String(a.value) > String(b.value) ? 1 : 0))
            .slice(0, MAX_TOP_VALUES),
        }),
      };
    }),
  };
}

function readPreprint(dir: string, { id }: { id?: string }) {
  const { preprint } = open(dir);
  if (!preprint) throw new Error("preprint.json is missing or not valid JSON");
  const flatten = (sections: any[]): any[] => (sections ?? []).flatMap((s) => [s, ...flatten(s.subsections)]);
  const sections = flatten(preprint.sections);
  if (id !== undefined) {
    const section = sections.find((s) => s.id === id);
    if (!section) throw new Error(`unknown section "${id}"; sections: ${sections.map((s) => s.id).join(", ")}`);
    return { section };
  }
  const { doi, version, title, authors, datePublished, license, abstract } = preprint;
  return {
    doi, version, title, authors, datePublished, license, abstract,
    sections: sections.map((s) => ({ id: s.id, heading: s.heading, level: s.level ?? 1 })),
  };
}

const tool = (name: string, description: string, properties: object = {}, required: string[] = []) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
  annotations: { readOnlyHint: true, openWorldHint: false },
});

const TOOLS = [
  tool("quod_inspect_crate", "Title, DOI, licence, headline finding, authors, curation notes, tables, files and graphs of this Quod."),
  tool("quod_list_tables", "Every table with its row count, primary key and column schema (name, type, unit, description)."),
  tool(
    "quod_query_table",
    `Schema-cast rows of one table (default ${DEFAULT_LIMIT}, at most ${MAX_LIMIT} per call). Rows are capped at ` +
      `${MAX_ROW_BYTES / 1024} KB (truncated: true), always returning at least one; pass next_offset as offset for more.`,
    {
      table: { type: "string" },
      limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT },
      offset: { type: "integer", minimum: 0 },
      filter: {
        type: "object",
        description: "Exactly one of equals (exact value) or contains (case-insensitive substring).",
        properties: { column: { type: "string" }, equals: { type: ["string", "number", "boolean", "null"] }, contains: { type: "string" } },
        required: ["column"],
        additionalProperties: false,
      },
      columns: { type: "array", items: { type: "string" }, minItems: 1 },
    },
    ["table"],
  ),
  tool(
    "quod_summarize_table",
    "Per-column statistics of one whole table: null and distinct counts, min, max and mean of numbers, " +
      `and the most frequent text and boolean values. Distinct values are counted up to ${MAX_DISTINCT}.`,
    { table: { type: "string" } },
    ["table"],
  ),
  tool("quod_check", "Validate this Quod exactly as `quod-bio check` does."),
  tool("quod_read_preprint", "Preprint metadata, abstract and section list, or one section by id.", { id: { type: "string" } }),
];

const HANDLERS: Record<string, (dir: string, args: any) => object> = {
  quod_inspect_crate: inspectCrate,
  quod_list_tables: listTables,
  quod_query_table: queryTable,
  quod_summarize_table: summarizeTable,
  quod_check: checkCrate,
  quod_read_preprint: readPreprint,
};

class RpcError extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

function handle(dir: string, method: string, params: any): object {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: PROTOCOL_VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "quod-bio", version: pkg.version },
        instructions: "Read-only access to one Quod: a paper's text, tables and provenance.",
      };
    case "ping":
      return {};
    case "tools/list":
      return { tools: TOOLS };
    case "tools/call": {
      const name = String(params?.name);
      if (!Object.hasOwn(HANDLERS, name)) throw new RpcError(-32602, `Unknown tool: ${name}`);
      try {
        const result = HANDLERS[name]!(dir, params.arguments ?? {});
        return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) {
        return { content: [{ type: "text", text: (error as Error).message }], isError: true };
      }
    }
    default:
      throw new RpcError(-32601, `Method not found: ${method}`);
  }
}

export async function mcp(directory: string): Promise<number> {
  const dir = resolve(directory);
  console.log = console.info = console.debug = console.error;
  const send = (message: object) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const failure = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

  const respond = (message: any): object | undefined => {
    if (typeof message?.method !== "string") {
      // Responses from the client are ignored; anything else is malformed.
      return message && ("result" in message || "error" in message) ? undefined : failure(null, -32600, "Invalid request");
    }
    if (message.id === undefined) return undefined; // notification
    try {
      return { jsonrpc: "2.0", id: message.id, result: handle(dir, message.method, message.params) };
    } catch (error) {
      return failure(message.id, error instanceof RpcError ? error.code : -32603, (error as Error).message);
    }
  };

  process.stdout.on("error", () => process.exit(0)); // the client went away
  console.error(`quod-bio mcp: serving ${dir}`);
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      send(failure(null, -32700, "Parse error"));
      continue;
    }
    if (Array.isArray(message)) {
      const replies = message.map(respond).filter(Boolean) as object[];
      if (replies.length > 0) send(replies);
    } else {
      const reply = respond(message);
      if (reply) send(reply);
    }
  }
  return 0;
}
