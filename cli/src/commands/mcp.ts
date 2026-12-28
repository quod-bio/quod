// A small read-only MCP server: newline-delimited JSON-RPC 2.0 on stdio.
// Only protocol messages go to stdout.
import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import pkg from "../../../package.json" with { type: "json" };
import { authorNames, doiFromIdentifier, tableNames } from "../core/compilers.js";
import {
  byId, entities, externalFormat, externalTables, fullData, loadCrate, localTables, type CrateFile, type ExternalTable, type LoadedCrate,
  type TableFormat,
} from "../core/crate.js";
import { castValue, readTable, schemaProblems, type Field, type Row, type TableSchema, type Value } from "../core/csv.js";
import { MANUSCRIPT, parseManuscript, sectionSource } from "../core/manuscript.js";
import { excludes, parquetFooter, parquetRowCount, readParquet } from "../core/parquet.js";
import { MAX_DISTINCT, summarizeRows } from "../core/summary.js";
import { checkCrate } from "../core/validate.js";

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;
const MAX_ROW_BYTES = 65536;

function open(dir: string): LoadedCrate {
  const loaded = loadCrate(dir);
  if (!loaded.crate) throw new Error(loaded.issues.map((i) => `${i.file}: ${i.message}`).join("; "));
  return loaded;
}

interface OpenTable { schema: TableSchema; file: CrateFile; format: TableFormat }

function readSchema(loaded: LoadedCrate, path: string): TableSchema {
  const file = loaded.data.find((f) => f.path === path);
  if (!file) throw new Error(`${path} is missing`);
  const schema: TableSchema = JSON.parse(readFileSync(file.abs, "utf8"));
  const problems = schemaProblems(schema);
  if (problems.length > 0) throw new Error(`${path}: ${problems.join("; ")}`);
  return schema;
}

function table(loaded: LoadedCrate, name: string): OpenTable {
  const found = localTables(loaded.crate).find((t) => t.name === name);
  const file = loaded.data.find((f) => f.path === found?.path);
  if (!found || !file) {
    const names = [...tableNames(loaded.crate), ...externalTables(loaded.crate).map((t) => `${t.tableName} (external)`)];
    throw new Error(`unknown table "${name}"; tables: ${names.join(", ")}`);
  }
  return { schema: readSchema(loaded, `data/${name}.schema.json`), file, format: found.format };
}

/** Every row, or of a Parquet table only the columns asked for. The primaryKey check holds every key in memory. */
function allRows({ schema, file, format }: OpenTable, { keys = false, columns }: { keys?: boolean; columns?: string[] } = {}): Iterable<Row> {
  if (format === "parquet") return readParquet(file.abs, schema, file.path, undefined, { columns, keys });
  return readTable(file.abs, keys ? schema : { ...schema, primaryKey: undefined }, file.path);
}

const describeColumns = ({ fields }: TableSchema) =>
  fields.map(({ name, type, unit, description }) => ({ name, type, unit: unit ?? null, description }));
const primaryKey = ({ primaryKey: key }: TableSchema) => (key === undefined ? null : [key].flat());

/** What is known of an external table without fetching it. */
function describeExternal(loaded: LoadedCrate, entry: ExternalTable) {
  const schema = readSchema(loaded, entry.schema);
  return {
    name: entry.tableName,
    location: "external",
    format: externalFormat(entry),
    row_count: entry.rowCount ?? null,
    primary_key: primaryKey(schema),
    columns: describeColumns(schema),
    content_size: entry.contentSize,
    sha256: entry.sha256,
    url: entry.url,
    encoding_format: entry.encodingFormat,
    license: entry.license,
  };
}

/** The answer to a question about an external table's rows: how to get them. This server never does. */
function pointer(loaded: LoadedCrate, name: string): object | undefined {
  const entry = externalTables(loaded.crate).find((t) => t.tableName === name);
  if (!entry || tableNames(loaded.crate).includes(name)) return undefined;
  return {
    table: name,
    ...describeExternal(loaded, entry),
    message: `"${name}" is hosted elsewhere and this server works offline, so it has no rows to read. Load it with the snippet, or download url and verify it against sha256.`,
    snippet: `import quod_bio\n\nq = quod_bio.open(${JSON.stringify(loaded.dir)})\ntable = q.tables[${JSON.stringify(name)}]`,
  };
}

const doiOf = ({ crate, preprint }: LoadedCrate): string | undefined =>
  preprint?.doi ?? doiFromIdentifier(byId(crate).get("./")?.identifier);

/** manuscript.md has no metadata of its own: it all comes from the crate. */
function readManuscript(loaded: LoadedCrate, id: string | undefined) {
  const root = byId(loaded.crate).get("./") ?? {};
  const parsed = parseManuscript(loaded.manuscript!, root.name);
  if (id !== undefined) {
    const heading = parsed.headings.find((h) => h.id === id || h.id === `s-${id}`);
    if (!heading) throw new Error(`unknown section "${id}"; sections: ${parsed.headings.map((h) => h.id).join(", ")}`);
    return { section: { id: heading.id, heading: heading.text, level: heading.level, markdown: sectionSource(parsed, heading.id) } };
  }
  const doi = doiOf(loaded);
  return {
    format: "text/markdown",
    ...(doi === undefined ? {} : { doi }),
    title: root.name, authors: authorNames(loaded.crate), datePublished: root.datePublished, license: root.license?.["@id"],
    abstract: parsed.abstract ?? root.description,
    sections: parsed.headings.map((h) => ({ id: h.id, heading: h.text, level: h.level })),
    // A manuscript with no headings has no sections to ask for, so it comes whole.
    ...(parsed.headings.length ? {} : { markdown: parsed.source }),
  };
}

function inspectCrate(dir: string) {
  const loaded = open(dir);
  const { crate } = loaded;
  const root = byId(crate).get("./") ?? {};
  return {
    title: root.name,
    slug: root["quod:slug"],
    ...(doiOf(loaded) === undefined ? {} : { doi: doiOf(loaded) }),
    ...(loaded.manuscript === undefined ? {} : { manuscript: MANUSCRIPT }),
    license: root.license?.["@id"],
    headline_finding: root["quod:headlineFinding"],
    attribution: root["quod:attribution"],
    authors: authorNames(crate),
    curation_notes: root["quod:curationNotes"],
    tables: tableNames(crate),
    files: entities(crate)
      .filter((e) => e["quod:fileKey"] !== undefined)
      .map((e) => ({ path: e["@id"], key: e["quod:fileKey"], name: e.name, encoding_format: e.encodingFormat })),
    full_data: fullData(crate).map((e) => ({
      name: e.name, url: e.url, content_size: e.contentSize, sha256: e.sha256, license: e.license,
      ...(e.encodingFormat === undefined ? {} : { encoding_format: e.encodingFormat }),
      ...(e.tableName === undefined ? {} : { table: e.tableName, schema: e.schema, row_count: e.rowCount ?? null }),
    })),
    graphs: loaded.graphs.map((g) => {
      const e = byId(crate).get(g.path) ?? {};
      return { path: g.path, title: e.name, subtitle: e["quod:subtitle"], inputs: e["quod:inputs"] };
    }),
  };
}

function listTables(dir: string) {
  const loaded = open(dir);
  return {
    tables: [
      ...tableNames(loaded.crate).map((name) => {
        const open = table(loaded, name);
        let count = 0;
        if (open.format === "parquet") count = parquetRowCount(open.file.abs, open.file.path);
        else for (const _ of allRows(open, { keys: true })) count++;
        return {
          name, location: "local", format: open.format, row_count: count,
          primary_key: primaryKey(open.schema), columns: describeColumns(open.schema),
        };
      }),
      ...externalTables(loaded.crate).map((entry) => describeExternal(loaded, entry)),
    ],
  };
}

function integer(value: unknown, fallback: number, minimum: number, label: string): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || (value as number) < minimum) throw new Error(`${label} must be an integer >= ${minimum}`);
  return value as number;
}

function fieldOf({ fields }: TableSchema, name: unknown): Field {
  const found = fields.find((f) => f.name === name);
  if (!found) throw new Error(`unknown column "${name}"; columns: ${fields.map((f) => f.name).join(", ")}`);
  return found;
}

function columnNames(schema: TableSchema, columns: unknown): string[] {
  if (!(Array.isArray(columns) && columns.length > 0)) throw new Error("columns must be a non-empty array of column names");
  return columns.map((name) => fieldOf(schema, name).name);
}

interface Filter { field: Field; matches: (row: Row) => boolean; equals?: Value }

/**
 * The rows of `offset` to `offset + limit` that match, and the counts, from as little of a Parquet file as will do:
 * the filter column of the row groups its statistics cannot rule out, then the wanted columns of the matching rows.
 */
function queryParquet({ schema, file }: OpenTable, columns: string[], filter: Filter | undefined, offset: number, limit: number) {
  const metadata = parquetFooter(file.abs, file.path);
  const read = (options: object) => readParquet(file.abs, schema, file.path, undefined, { metadata, keys: false, ...options });
  const total = Number(metadata.num_rows);
  if (!filter) return { total, matched: total, rows: read({ columns, start: offset, end: offset + limit }) };

  const { field, matches, equals } = filter;
  const index = schema.fields.indexOf(field);
  const wanted: number[] = [];
  let matched = 0;
  let start = 0;
  const groups: { start: number; end: number }[] = [];
  for (const group of metadata.row_groups) {
    const end = start + Number(group.num_rows);
    groups.push({ start, end });
    if (!("equals" in filter && excludes(group.columns[index]?.meta_data?.statistics, field, equals))) {
      let at = start;
      for (const row of read({ columns: [field.name], start, end })) {
        if (matches(row) && matched++ >= offset && wanted.length < limit) wanted.push(at);
        at++;
      }
    }
    start = end;
  }
  const rows = function* () {
    let next = 0;
    for (const group of groups) {
      const first = next;
      while (next < wanted.length && wanted[next]! < group.end) next++;
      if (next === first) continue;
      const picked = new Set(wanted.slice(first, next));
      let at = wanted[first]!;
      for (const row of read({ columns, start: at, end: wanted[next - 1]! + 1 })) if (picked.has(at++)) yield row;
    }
  };
  return { total, matched, rows: rows() };
}

function queryTable(dir: string, args: any) {
  const loaded = open(dir);
  const external = pointer(loaded, String(args.table));
  if (external) return external;
  const opened = table(loaded, String(args.table));
  const { schema } = opened;
  const field = (name: unknown) => fieldOf(schema, name);
  const limit = Math.min(integer(args.limit, DEFAULT_LIMIT, 1, "limit"), MAX_LIMIT);
  const offset = integer(args.offset, 0, 0, "offset");
  const columns = args.columns === undefined ? schema.fields.map((f) => f.name) : columnNames(schema, args.columns);

  let matches: (row: Row) => boolean = () => true;
  let filter: Filter | undefined;
  if (args.filter !== undefined) {
    const { column, equals, contains } = args.filter;
    const found = field(column);
    const { name, type } = found;
    if ((equals === undefined) === (contains === undefined)) throw new Error("filter needs exactly one of equals or contains");
    if (equals !== undefined) {
      const wanted: Value | undefined = typeof equals === "string" && type !== "string" ? castValue(equals, found) : equals;
      matches = (row) => row[name] === wanted;
      filter = { field: found, matches, equals: wanted };
    } else {
      const needle = String(contains).toLowerCase();
      matches = (row) => row[name] !== null && String(row[name]).toLowerCase().includes(needle);
      filter = { field: found, matches };
    }
  }

  const page: Row[] = [];
  let total = 0;
  let matched = 0;
  let bytes = 2; // the enclosing []
  let truncated = false;
  /** Adds a row to the page, or marks the page as full. */
  const add = (row: Row) => {
    const picked = Object.fromEntries(columns.map((c) => [c, row[c]!]));
    bytes += Buffer.byteLength(JSON.stringify(picked)) + (page.length > 0 ? 1 : 0);
    // The first row always goes in, however big, so paging by next_offset always advances.
    if (page.length > 0 && bytes > MAX_ROW_BYTES) truncated = true;
    else page.push(picked);
  };
  if (opened.format === "parquet") {
    const found = queryParquet(opened, columns, filter, offset, limit);
    ({ total, matched } = found);
    for (const row of found.rows) {
      add(row);
      if (truncated) break;
    }
  } else {
    for (const row of allRows(opened, { keys: true })) {
      total++;
      if (matches(row) && matched++ >= offset && page.length < limit && !truncated) add(row);
    }
  }
  const end = offset + page.length;
  return {
    table: String(args.table), total_rows: total, matched_rows: matched, offset, limit, rows: page,
    truncated, next_offset: end < matched ? end : null,
  };
}

function summarizeTable(dir: string, args: any) {
  const loaded = open(dir);
  const external = pointer(loaded, String(args.table));
  if (external) return external;
  const opened = table(loaded, String(args.table));
  const { schema } = opened;
  if (args.columns === undefined) return { table: String(args.table), ...summarizeRows(schema, allRows(opened)) };
  const columns = columnNames(schema, args.columns);
  const fields = schema.fields.filter((f) => columns.includes(f.name));
  return { table: String(args.table), ...summarizeRows({ fields }, allRows(opened, { columns })) };
}

function readPreprint(dir: string, { id }: { id?: string }) {
  const loaded = open(dir);
  const { preprint, issues } = loaded;
  if (!preprint && loaded.manuscript !== undefined) return readManuscript(loaded, id);
  if (!preprint) {
    const broken = issues.some((issue) => issue.file === "preprint.json");
    throw new Error(broken ? "preprint.json is not a readable JSON file" : "this crate has no preprint.json");
  }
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
  tool("quod_inspect_crate", "Title, DOI (if it has a preprint), licence, headline finding, authors, curation notes, tables, files, graphs and links to full datasets of this Quod."),
  tool("quod_list_tables", "Every table with its row count, primary key and column schema (name, type, unit, description). Local tables can be queried here; " +
    "external ones are hosted elsewhere and come with their url, size and sha256."),
  tool(
    "quod_query_table",
    `Schema-cast rows of one table (default ${DEFAULT_LIMIT}, at most ${MAX_LIMIT} per call). Rows are capped at ` +
      `${MAX_ROW_BYTES / 1024} KB (truncated: true), always returning at least one; pass next_offset as offset for more. For an external table, returns where and how to load it instead of rows.`,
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
      `and the most frequent text, date and boolean values. Distinct values are counted up to ${MAX_DISTINCT}. ` +
      "For an external table, returns where and how to load it instead.",
    { table: { type: "string" }, columns: { type: "array", items: { type: "string" }, minItems: 1 } },
    ["table"],
  ),
  tool("quod_check", "Validate this Quod exactly as `quod-bio check` does."),
  tool("quod_read_preprint", "Metadata, abstract and section list of the paper (preprint.json or manuscript.md), or one section by id.", { id: { type: "string" } }),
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
        instructions: "Read-only access to one Quod: its tables, provenance and any paper text.",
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
