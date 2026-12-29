// Streaming RFC 4180 reader and Frictionless Table Schema caster.
// Everything reads in chunks, so there is no dataset size limit.
import { createHash } from "node:crypto";
import { closeSync, openSync, readSync, writeSync } from "node:fs";

export type FieldType = "string" | "integer" | "number" | "boolean" | "date" | "datetime";
export interface Field {
  name: string;
  type: FieldType;
  description: string;
  unit?: string;
  trueValues?: string[];
  falseValues?: string[];
}
export interface TableSchema { fields: Field[]; primaryKey?: string | string[]; missingValues?: string[] }
export type Value = string | number | boolean | null;
export type Row = Record<string, Value>;
export interface Issue { file: string; message: string; row?: number; column?: string }

export class DataError extends Error {
  issue: Issue;
  constructor(issue: Issue) {
    super(formatIssue(issue));
    this.issue = issue;
  }
}

export function formatIssue({ file, row, column, message }: Issue): string {
  const at = [file, row === undefined ? "" : `row ${row}`, column === undefined ? "" : `column "${column}"`];
  return `${at.filter(Boolean).join(", ")}: ${message}`;
}

const CHUNK = 1 << 16;

function* readBytes(path: string): Generator<Buffer> {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(CHUNK);
    for (let n; (n = readSync(fd, buffer, 0, CHUNK, null)) > 0; ) yield buffer.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

export function sha256File(path: string): string {
  const hash = createHash("sha256");
  for (const chunk of readBytes(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** UTF-8 text in chunks. Throws on invalid UTF-8; a leading BOM is dropped. */
export function* readText(path: string): Generator<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (const chunk of readBytes(path)) yield decoder.decode(chunk, { stream: true });
  yield decoder.decode();
}

export function* parseCsv(chunks: Iterable<string>, file = "csv"): Generator<string[]> {
  let record: string[] = [];
  let field = "";
  let row = 1;
  // start: at a field boundary; bare: unquoted field; quoted; closed: after a closing quote; cr: after \r
  let state: "start" | "bare" | "quoted" | "closed" | "cr" = "start";
  const fail = (message: string): never => {
    throw new DataError({ file, row, message });
  };
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i]!;
      if (state === "quoted") {
        if (c === '"') state = "closed";
        else field += c;
        continue;
      }
      if (state === "cr" && c !== "\n") fail("carriage return without a line feed");
      if (c === '"') {
        if (state === "closed") field += c;
        else if (state !== "start") fail("quote inside an unquoted field");
        state = "quoted";
      } else if (c === ",") {
        record.push(field);
        field = "";
        state = "start";
      } else if (c === "\n") {
        record.push(field);
        yield record;
        record = [];
        field = "";
        state = "start";
        row++;
      } else if (c === "\r") {
        state = "cr";
      } else {
        if (state === "closed") fail("text after a closing quote");
        field += c;
        state = "bare";
      }
    }
  }
  if (state === "quoted") fail("unterminated quoted field");
  if (state === "cr") fail("carriage return without a line feed");
  if (state !== "start" || record.length > 0) {
    record.push(field);
    yield record;
  }
}

const TYPES = new Set(["string", "integer", "number", "boolean", "date", "datetime"]);

const isStrings = (value: unknown) => Array.isArray(value) && value.every((v) => typeof v === "string");

/** Problems with the table schema itself; spec/schema/quod-table.schema.json states the same rules. */
export function schemaProblems(schema: any): string[] {
  if (!Array.isArray(schema?.fields) || schema.fields.length === 0) return ["`fields` must be a non-empty array"];
  const problems: string[] = [];
  const names = new Set<string>();
  schema.fields.forEach((field: any, i: number) => {
    if (typeof field?.name !== "string" || !field.name) return problems.push(`fields[${i}] needs a name`);
    if (names.has(field.name)) problems.push(`duplicate field "${field.name}"`);
    names.add(field.name);
    if (!TYPES.has(field.type)) problems.push(`field "${field.name}": type must be string, integer, number, boolean, date or datetime`);
    if (typeof field.description !== "string" || !field.description) problems.push(`field "${field.name}" needs a description`);
    if (field.unit !== undefined && typeof field.unit !== "string") problems.push(`field "${field.name}": unit must be a string`);
    for (const key of ["trueValues", "falseValues"]) {
      if (field[key] !== undefined && !isStrings(field[key])) problems.push(`field "${field.name}": ${key} must be an array of strings`);
    }
  });
  const { primaryKey, missingValues } = schema;
  if (primaryKey !== undefined) {
    const keys = [primaryKey].flat();
    if (keys.length === 0) problems.push("primaryKey must not be empty");
    for (const key of keys) if (!names.has(key)) problems.push(`primaryKey names unknown column "${key}"`);
  }
  if (missingValues !== undefined && !isStrings(missingValues)) {
    problems.push("missingValues must be an array of strings");
  }
  return problems;
}

// The Table Schema defaults, used when a boolean field declares no values of its own.
const TRUE = ["true", "True", "TRUE", "1"];
const FALSE = ["false", "False", "FALSE", "0"];

/** `YYYY-MM-DD`, then for a datetime `Thh:mm:ss`, up to nine decimals and an optional `Z` or `±hh:mm`. */
const DATE = /^(\d{4})-(\d{2})-(\d{2})(T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,9})?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)?)?$/;

function isDate(text: string, time: boolean): boolean {
  const [, year, month, day, clock] = DATE.exec(text) ?? [];
  if (year === undefined || (clock !== undefined) !== time) return false;
  // Date rolls 31 February over into March, so a day that is not on the calendar does not come back.
  const date = new Date(`${year}-${month}-${day}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.getUTCDate() === Number(day);
}

/** Casts one cell; `undefined` means the text does not fit the type. Dates and times stay ISO 8601 text. */
export function castValue(text: string, { type, trueValues = TRUE, falseValues = FALSE }: Field): Value | undefined {
  if (type === "string") return text;
  if (type === "date" || type === "datetime") return isDate(text, type === "datetime") ? text : undefined;
  if (type === "boolean") return trueValues.includes(text) ? true : falseValues.includes(text) ? false : undefined;
  if (type === "integer") {
    const n = Number(text);
    return /^[+-]?\d+$/.test(text) && Number.isSafeInteger(n) ? n : undefined;
  }
  const n = Number(text);
  return /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(text) && Number.isFinite(n) ? n : undefined;
}

/** A Set that is not bounded by V8's ~16.7 million entry limit. */
export class BigSet {
  #sets = [new Set<string>()];
  add(key: string): boolean {
    if (this.#sets.some((set) => set.has(key))) return false;
    let last = this.#sets.at(-1)!;
    if (last.size >= 1 << 22) this.#sets.push((last = new Set()));
    last.add(key);
    return true;
  }
}

/** Checks one row at a time that its primary key is there and is new. Undefined for a table without a key. */
export function keyCheck(schema: TableSchema, file: string, report: (issue: Issue) => void): ((values: Row, row: number) => void) | undefined {
  const keys = schema.primaryKey === undefined ? [] : [schema.primaryKey].flat();
  if (keys.length === 0) return undefined;
  const seen = new BigSet();
  return (values, row) => {
    const empty = keys.find((key) => values[key] === null);
    if (empty !== undefined) report({ file, row, column: empty, message: "primaryKey column has a missing value" });
    else if (!seen.add(JSON.stringify(keys.map((key) => values[key])))) {
      report({ file, row, column: keys.join(", "), message: `duplicate primaryKey (${keys.map((key) => values[key]).join(", ")})` });
    }
  };
}

/**
 * Schema-cast rows of a CSV file. Row numbers count records, with the header as row 1.
 * Cell and key problems go to `report` (default: throw); structural problems always throw.
 */
export function* readTable(
  path: string,
  schema: TableSchema,
  file: string,
  report: (issue: Issue) => void = (issue) => {
    throw new DataError(issue);
  },
): Generator<Row> {
  const { fields } = schema;
  const missing = new Set(schema.missingValues ?? [""]);
  const checkKey = keyCheck(schema, file, report);
  let row = 0;
  try {
    for (const record of parseCsv(readText(path), file)) {
      row++;
      if (row === 1) {
        const names = fields.map((f) => f.name);
        if (record.length !== names.length || record.some((name, i) => name !== names[i])) {
          throw new DataError({ file, row, message: `header is [${record.join(", ")}] but the schema fields are [${names.join(", ")}]` });
        }
        continue;
      }
      if (record.length !== fields.length) {
        report({ file, row, message: `expected ${fields.length} values, found ${record.length}` });
        continue;
      }
      // fromEntries defines own properties, so a column called __proto__ is just a column.
      const values = Object.fromEntries(
        fields.map((field, i): [string, Value] => {
          const { name, type } = field;
          const text = record[i]!;
          if (missing.has(text)) return [name, null];
          const value = castValue(text, field);
          if (value !== undefined) return [name, value];
          const hint = type === "integer" && /^[+-]?\d+$/.test(text) ? " (beyond the exact integer range; declare it as a string)" : "";
          report({ file, row, column: name, message: `"${text}" is not a valid ${type}${hint}` });
          return [name, null];
        }),
      );
      checkKey?.(values, row);
      yield values;
    }
  } catch (error) {
    if (error instanceof TypeError && (error as NodeJS.ErrnoException).code === "ERR_ENCODING_INVALID_ENCODED_DATA") {
      throw new DataError({ file, message: "not valid UTF-8" });
    }
    throw error;
  }
  if (row === 0) throw new DataError({ file, message: "file is empty; a header row is required" });
}

/** Elements of a top-level JSON array, parsed one at a time. */
export function* readJsonArray(chunks: Iterable<string>): Generator<unknown> {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let done = false;
  let count = 0;
  let element = "";
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i]!;
      if (inString) {
        element += c;
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') inString = false;
        continue;
      }
      if (depth === 0) {
        if (c === "[" && !done) depth = 1;
        else if (!/\s/.test(c)) throw new SyntaxError("expected a JSON array");
        continue;
      }
      if (depth === 1 && (c === "," || c === "]")) {
        const text = element.trim();
        element = "";
        if (text || c === "," || count > 0) {
          yield JSON.parse(text);
          count++;
        }
        if (c === "]") {
          depth = 0;
          done = true;
        }
        continue;
      }
      if (c === '"') inString = true;
      else if (c === "{" || c === "[") depth++;
      else if (c === "}" || c === "]") depth--;
      element += c;
    }
  }
  if (!done) throw new SyntaxError("unterminated JSON array");
}

/** Writes the JSON twin of a CSV row by row, so no table has to fit in one string. */
export function writeTwin(csv: string, schema: TableSchema, name: string, target: string): { sha256: string; rows: number } {
  const hash = createHash("sha256");
  const fd = openSync(target, "w");
  let pending = "[";
  const flush = () => {
    const bytes = Buffer.from(pending);
    hash.update(bytes);
    for (let done = 0; done < bytes.length; ) done += writeSync(fd, bytes, done);
    pending = "";
  };
  let count = 0;
  try {
    for (const row of readTable(csv, schema, name)) {
      pending += `${count++ ? "," : ""}\n${JSON.stringify(row)}`;
      if (pending.length > 1 << 16) flush();
    }
    pending += "\n]\n";
    flush();
  } finally {
    closeSync(fd);
  }
  return { sha256: hash.digest("hex"), rows: count };
}
