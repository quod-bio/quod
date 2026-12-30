import { existsSync, lstatSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Ajv2020, type ErrorObject } from "ajv/dist/2020.js";
import formats from "ajv-formats";
import crateSchema from "../../../spec/schema/quod-crate.schema.json" with { type: "json" };
import preprintSchema from "../../../spec/schema/quod-preprint.schema.json" with { type: "json" };
import {
  byId, entities, externalTables, loadCrate, refIds, tableFormat, tableStem, type CrateFile, type LoadedCrate,
} from "./crate.js";
import { DataError, readJsonArray, readTable, readText, schemaProblems, type Issue, type Row, type TableSchema } from "./csv.js";
import { ABSTRACT, findSection, manuscriptSections, preprintSections, type TopSection } from "./layout.js";
import { type Manuscript, MANUSCRIPT, parseManuscript } from "./manuscript.js";
import { readGraphMeta } from "./meta.js";
import { readParquet } from "./parquet.js";

export interface Report {
  ok: boolean;
  errors: Issue[];
  /** Worth fixing, but the Quod is valid with them. */
  warnings: Issue[];
  summary: { tables: number; rows: number; files: number; graphs: number };
}

const MAX_ISSUES_PER_FILE = 25;
const PROFILE = "https://quod.bio/spec/v0.1";
/** The largest Parquet table a page should have to read for a graph: 25 MiB. */
export const MAX_GRAPH_PARQUET_BYTES = 26_214_400;

let validators: ReturnType<typeof compileSchemas> | undefined;
function compileSchemas() {
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, strictTypes: false });
  formats.default(ajv);
  return { crate: ajv.compile(crateSchema), preprint: ajv.compile(preprintSchema) };
}

function schemaIssues(file: string, data: any, errors: ErrorObject[]): Issue[] {
  const messages = errors
    // `if`, a forbidden property and the per-item failures of `contains` only repeat other errors.
    .filter((e) => e.keyword !== "if" && e.keyword !== "false schema" && !e.schemaPath.includes("/contains/"))
    .map((e) => {
      const entity = /^\/@graph\/(\d+)(.*)$/.exec(e.instancePath);
      const id = entity ? data?.["@graph"]?.[Number(entity[1])]?.["@id"] : undefined;
      const where = id === undefined ? e.instancePath || "/" : `entity "${id}"${entity![2] ? ` ${entity![2]}` : ""}`;
      let detail = "";
      if (e.keyword === "additionalProperties") detail = ` "${e.params.additionalProperty}"`;
      if (e.keyword === "const") detail = ` ${JSON.stringify(e.params.allowedValue)}`;
      if (e.keyword === "enum") detail = ` ${JSON.stringify(e.params.allowedValues)}`;
      if (e.keyword === "contains") {
        // Ajv does not return the schema unless verbose, so follow its path.
        const at = e.schemaPath.split("/").slice(1, -1).reduce((schema: any, key) => schema?.[decodeURIComponent(key)], crateSchema as any);
        const wanted = at?.contains;
        detail = ` ${JSON.stringify(wanted?.properties?.["@id"]?.const ?? wanted?.const ?? wanted ?? "")}`;
        // The one `contains` on hasPart asks for content, which a pattern says badly.
        if (e.instancePath.endsWith("/hasPart")) detail = ": manuscript.md, preprint.json, a data/ file or a graphs/ module";
      }
      return `${where}: ${e.message}${detail}`;
    });
  return [...new Set(messages)].map((message) => ({ file, message }));
}

export function checkCrate(dir: string): Report {
  return validateCrate(loadCrate(dir));
}

/** The crate as the schema sees a draft: its root licence, chosen or not, is not judged. */
function withLicence(crate: any): unknown {
  const copy = structuredClone(crate);
  const root = byId(copy).get("./");
  if (root) root.license = { "@id": "https://creativecommons.org/licenses/by/4.0/" };
  return copy;
}

export function validateCrate(loaded: LoadedCrate, { draft = false } = {}): Report {
  const { dir, crate, preprint, data, graphs } = loaded;
  const errors: Issue[] = [...loaded.issues];
  const warnings: Issue[] = [];
  const summary = { tables: 0, rows: 0, files: 0, graphs: graphs.length };
  const fail = (file: string, message: string) => void errors.push({ file, message });
  const done = (): Report => ({ ok: errors.length === 0, errors, warnings, summary });
  validators ??= compileSchemas();

  if (preprint !== undefined && !validators.preprint(preprint)) {
    errors.push(...schemaIssues("preprint.json", preprint, validators.preprint.errors!));
  }
  if (crate === undefined) return done();
  const META = "ro-crate-metadata.json";
  if (!validators.crate(draft ? withLicence(crate) : crate)) errors.push(...schemaIssues(META, crate, validators.crate.errors!));

  const all = entities(crate);
  const ids = byId(crate);
  const seen = new Set<string>();
  for (const e of all) {
    if (seen.has(e["@id"])) fail(META, `duplicate @id "${e["@id"]}"`);
    seen.add(e["@id"]);
  }

  const onDisk = new Map([...data, ...graphs].map((f) => [f.path, f]));
  const exists = (id: string) =>
    onDisk.has(id) || (["preprint.json", MANUSCRIPT, "PROMPT.md", "README.md"].includes(id) && existsSync(join(dir, id)));
  const resolveRef = (from: string, property: string, id: string, needsFile: boolean) => {
    if (!ids.has(id)) fail(META, `${from} ${property} refers to "${id}", which has no entity`);
    if (needsFile && !exists(id)) fail(id, `referenced by ${from} ${property} but the file is missing`);
  };

  const root = ids.get("./") ?? {};
  for (const property of ["author", "publisher", "isBasedOn"]) {
    for (const id of refIds(root[property])) resolveRef("./", property, id, false);
  }
  const parts = new Set(refIds(root.hasPart));
  for (const id of parts) resolveRef("./", "hasPart", id, true);
  for (const path of onDisk.keys()) if (!parts.has(path)) fail(path, "file is not listed in the root hasPart");
  if (!parts.has("preprint.json") && existsSync(join(dir, "preprint.json"))) {
    fail("preprint.json", "file is not listed in the root hasPart");
  }
  const parsed = checkManuscript(loaded, ids, parts, onDisk, fail);
  checkLayout(loaded, root["quod:layout"], parsed, (id) => ids.has(id) && parts.has(id), (message) => fail(META, message));
  for (const e of all) {
    const id = String(e["@id"]);
    if (id !== META) for (const target of refIds(e.hasPart)) if (id !== "./") resolveRef(id, "hasPart", target, true);
    // The root's profiles are web addresses, not files; the schema already asks for the Quod profile's entity.
    if (id !== META) {
      for (const target of refIds(e.conformsTo)) if (id !== "./" || target !== PROFILE) resolveRef(id, "conformsTo", target, id !== "./");
    }
    if (/^(data|graphs)\//.test(id) && !parts.has(id) && !onDisk.has(id)) fail(id, "has an entity but the file is missing");
    const file = onDisk.get(id);
    if (file && id.startsWith("data/") && e.sha256 !== undefined && e.sha256 !== file.sha256) {
      fail(id, `sha256 does not match the file (crate ${e.sha256}, file ${file.sha256})`);
    }
  }

  // Tables, their schemas and JSON twins.
  const tables = new Map<string, string>();
  const companions = new Set<string>();
  /** Column names of every table with a sound schema. */
  const columns = new Map<string, Set<string>>();
  const readSchema = (schemaPath: string, table: string): TableSchema | undefined => {
    const file = onDisk.get(schemaPath);
    if (!file) return void fail(schemaPath, `table schema for ${table} is missing`);
    let schema: TableSchema;
    try {
      schema = JSON.parse(readFileSync(file.abs, "utf8"));
    } catch (error) {
      return void fail(schemaPath, `invalid JSON: ${(error as Error).message}`);
    }
    const problems = schemaProblems(schema);
    for (const problem of problems) fail(schemaPath, problem);
    return problems.length === 0 ? schema : undefined;
  };
  const tablePaths = new Set([...all.map((e) => String(e["@id"])), ...onDisk.keys()].filter((id) => tableStem(id)));
  for (const path of [...tablePaths].sort()) {
    const name = tableStem(path)!;
    const parquet = tableFormat(path) === "parquet";
    const schemaPath = `data/${name}.schema.json`;
    const twinPath = `data/${name}.json`;
    const entity = ids.get(path);
    if (tables.has(name)) {
      fail(path, `table "${name}" is also ${tables.get(name)}; a table is one CSV or one Parquet file, not both`);
      continue;
    }
    tables.set(name, path);
    companions.add(schemaPath);
    if (!parquet) companions.add(twinPath);
    if (entity) {
      if (entity["quod:tableName"] !== name) fail(META, `"${path}" quod:tableName must be "${name}"`);
      if (entity.conformsTo?.["@id"] !== schemaPath) fail(META, `"${path}" conformsTo must be "${schemaPath}"`);
      if (parquet && entity["quod:jsonPath"] !== undefined) {
        fail(META, `"${path}" must not have quod:jsonPath: a Parquet table has no JSON twin`);
      } else if (entity["quod:jsonPath"] !== undefined && entity["quod:jsonPath"] !== twinPath) {
        fail(META, `"${path}" quod:jsonPath must be "${twinPath}"`);
      }
    }
    const file = onDisk.get(path);
    if (!file) continue;
    summary.tables++;
    const schema = readSchema(schemaPath, path);
    if (!schema) continue;
    columns.set(name, new Set(schema.fields.map((field) => field.name)));
    summary.rows += parquet
      ? checkTable((report) => readParquet(file.abs, schema, path, report), path, undefined, errors)
      : checkTable((report) => readTable(file.abs, schema, path, report), path, onDisk.get(twinPath), errors);
  }

  // External tables: described here by a schema, hosted elsewhere. Nothing is fetched.
  const external = new Set<string>();
  for (const { tableName, schema: schemaPath } of externalTables(crate)) {
    const label = `quod:fullData table "${tableName}"`;
    if (tables.has(tableName)) fail(META, `${label} has the same name as ${tables.get(tableName)}`);
    if (external.has(tableName)) fail(META, `duplicate ${label}`);
    external.add(tableName);
    if (schemaPath !== `data/${tableName}.schema.json`) {
      fail(META, `${label} schema must be "data/${tableName}.schema.json"`);
      continue;
    }
    companions.add(schemaPath);
    // A name shared with a local table is one problem, already reported.
    if (!tables.has(tableName)) readSchema(schemaPath, `external table "${tableName}"`);
  }

  // Non-tabular files and graphs.
  const fileKeys = new Set<string>();
  for (const e of all) {
    const key = e["quod:fileKey"];
    if (key === undefined) continue;
    if (fileKeys.has(key)) fail(META, `duplicate quod:fileKey "${key}"`);
    fileKeys.add(key);
  }
  for (const { path } of data) {
    if (tableStem(path) || companions.has(path)) continue;
    summary.files++;
    if (ids.get(path)?.["quod:fileKey"] === undefined) {
      fail(path, "is not a table, table schema or JSON twin, so its entity needs a quod:fileKey");
    }
  }
  const warned = new Set<string>();
  const large = (file: CrateFile | undefined, graph: string) => {
    if (!file || tableFormat(file.path) !== "parquet" || file.size <= MAX_GRAPH_PARQUET_BYTES || warned.has(file.path)) return;
    warned.add(file.path);
    warnings.push({
      file: file.path,
      message: `is ${file.size} bytes, and ${graph} reads it in the browser; above ${MAX_GRAPH_PARQUET_BYTES} bytes (25 MiB) a page may ` +
        "be slow or run out of memory. Give the graph a smaller table and link the full one in quod:fullData",
    });
  };
  for (const graph of graphs) {
    const entity = ids.get(graph.path);
    if (!entity) continue;
    const inputs = entity["quod:inputs"];
    for (const table of new Set([inputs?.tables].flat())) {
      if (typeof table !== "string") continue;
      if (external.has(table) && !tables.has(table)) {
        fail(graph.path, `quod:inputs names "${table}", an external table; graphs read only tables in data/`);
      } else if (!tables.has(table)) fail(graph.path, `quod:inputs names unknown table "${table}"`);
      else large(onDisk.get(tables.get(table)!), graph.path);
    }
    for (const [table, wanted] of Object.entries(inputs?.tableColumns ?? {})) {
      if (![inputs.tables].flat().includes(table)) fail(graph.path, `quod:inputs tableColumns names "${table}", which is not one of its tables`);
      for (const column of [wanted].flat()) {
        if (columns.has(table) && !columns.get(table)!.has(column as string)) {
          fail(graph.path, `quod:inputs tableColumns names unknown column "${column}" of table "${table}"`);
        }
      }
    }
    for (const key of [inputs?.files].flat()) {
      if (typeof key === "string" && !fileKeys.has(key)) fail(graph.path, `quod:inputs names unknown file key "${key}"`);
    }
    const expected: Record<string, unknown> = {
      id: basename(graph.path, ".js"),
      title: entity.name,
      subtitle: entity["quod:subtitle"],
      caption: entity["quod:caption"],
      source: entity["quod:sourceFigure"],
      kind: entity["quod:kind"],
      inputs,
    };
    try {
      const meta = readGraphMeta(readFileSync(graph.abs, "utf8")) as Record<string, unknown>;
      const keys = new Set([...Object.keys(expected), ...Object.keys(meta ?? {})]);
      for (const key of keys) {
        if (!isDeepStrictEqual(meta?.[key], expected[key])) fail(graph.path, `meta.${key} does not match the crate entity`);
      }
    } catch (error) {
      fail(graph.path, (error as Error).message);
    }
  }
  return done();
}

/** manuscript.md: one paper text per crate, listed, and every figure it shows present. */
function checkManuscript(
  { dir, crate, manuscript }: LoadedCrate,
  ids: Map<string, any>,
  parts: Set<string>,
  onDisk: Map<string, unknown>,
  fail: (file: string, message: string) => void,
): Manuscript | undefined {
  if (!existsSync(join(dir, MANUSCRIPT))) return;
  if (existsSync(join(dir, "preprint.json"))) fail(MANUSCRIPT, "a crate has manuscript.md or preprint.json, not both");
  if (!parts.has(MANUSCRIPT)) fail(MANUSCRIPT, "file is not listed in the root hasPart");
  if (manuscript === undefined) return;
  const parsed = parseManuscript(manuscript, byId(crate).get("./")?.name);
  for (const problem of parsed.problems) fail(MANUSCRIPT, problem);
  for (const { graph, image } of parsed.figures) {
    if (graph) {
      const path = `graphs/${graph}.js`;
      if (!onDisk.has(path) || !ids.has(path)) fail(MANUSCRIPT, `shows ${path}, which is not a graph of this crate`);
    } else if (!lstatSync(join(dir, image!), { throwIfNoEntry: false })?.isFile()) {
      fail(MANUSCRIPT, `shows ${image}, which is not a file in the crate`);
    }
  }
  return parsed;
}

/** What JSON Schema cannot say of quod:layout: that its names exist. Wrong types are reported by the schema. */
function checkLayout(
  { dir, preprint }: LoadedCrate,
  layout: any,
  manuscript: Manuscript | undefined,
  isGraph: (path: string) => boolean,
  fail: (message: string) => void,
): void {
  if (layout === null || typeof layout !== "object") return;
  const names = (value: unknown) => new Set([value].flat().filter((name): name is string => typeof name === "string" && name !== ""));
  for (const property of ["figures", "heroFigure"]) {
    for (const id of names(layout[property])) {
      if (!isGraph(`graphs/${id}.js`)) fail(`quod:layout ${property} names "${id}", but graphs/${id}.js is not a graph of this Quod`);
    }
  }
  const wanted = names(layout.sections);
  if (!wanted.size) return;
  if (!existsSync(join(dir, MANUSCRIPT)) && !existsSync(join(dir, "preprint.json"))) {
    fail("quod:layout sections must be empty or left out: this Quod has no manuscript.md or preprint.json");
    return;
  }
  let sections: TopSection[];
  if (manuscript) sections = manuscriptSections(manuscript).sections;
  else if (Array.isArray(preprint?.sections) && preprint.sections.every((s: any) => typeof s?.id === "string" && typeof s.heading === "string")) {
    const own = preprintSections(preprint);
    sections = own.ownAbstract ? own.sections : [ABSTRACT, ...own.sections];
  } else return; // the text itself cannot be read, which is reported already
  const seen = new Map<TopSection, string>();
  for (const name of wanted) {
    const section = findSection(sections, name);
    if (!section) {
      fail(`quod:layout sections names "${name}", which is not a top-level section; the sections are ${sections.map(({ slug }) => slug).join(", ") || "none"}`);
    } else if (seen.has(section)) fail(`quod:layout sections names one section twice, as "${seen.get(section)}" and "${name}"`);
    else seen.set(section, name);
  }
}

/** Reads every row of a table and compares any committed twin row by row. Returns the row count. */
function checkTable(
  read: (report: (issue: Issue) => void) => Iterable<Row>,
  path: string,
  twin: { path: string; abs: string } | undefined,
  errors: Issue[],
): number {
  let found = 0;
  const report = (issue: Issue) => {
    if (++found <= MAX_ISSUES_PER_FILE) errors.push(issue);
  };
  let rows = 0;
  const elements = twin ? readJsonArray(readText(twin.abs)) : undefined;
  let twinError: string | undefined;
  const nextTwin = () => {
    try {
      return elements!.next();
    } catch (error) {
      twinError = `invalid JSON twin: ${(error as Error).message}`;
      return { done: true, value: undefined } as const;
    }
  };
  let comparing = elements !== undefined;
  try {
    for (const row of read(report)) {
      rows++;
      if (!comparing) continue;
      const element = nextTwin();
      if (element.done) {
        twinError ??= `has ${rows - 1} rows; ${path} has more`;
        comparing = false;
      } else if (found === 0 && !isDeepStrictEqual(element.value, row)) {
        twinError = `row ${rows} of the array differs from ${path} row ${rows + 1}`;
        comparing = false;
      }
    }
    if (comparing && !nextTwin().done) twinError = `has more rows than ${path} (${rows})`;
  } catch (error) {
    if (!(error instanceof DataError)) throw error;
    report(error.issue);
    twinError = undefined;
  }
  if (found > MAX_ISSUES_PER_FILE) errors.push({ file: path, message: `${found - MAX_ISSUES_PER_FILE} more problems not shown` });
  // A twin of an invalid CSV cannot be compared meaningfully.
  if (twinError && found === 0) errors.push({ file: twin!.path, message: twinError });
  return rows;
}
