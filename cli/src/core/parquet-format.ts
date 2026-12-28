// What a Parquet table may hold and how its values become the same rows a CSV gives. The CLI and the
// page's lazy Parquet chunk share this module, so it must stay free of Node APIs.
import { decompress as unzstd } from "fzstd";
import { snappyUncompress, type FileMetaData, type SchemaElement } from "hyparquet";
// Imported by path: the package's index also instantiates a WebAssembly Snappy decoder, which a page
// would have to loosen its Content Security Policy for.
import { gunzip } from "hyparquet-compressors/src/gzip.js";
import type { Field, FieldType, TableSchema, Value } from "./csv.js";

type Decompress = (input: Uint8Array, length: number) => Uint8Array;

/** The compression codecs a local table may use, all in plain JavaScript. */
export const compressors: Record<"SNAPPY" | "ZSTD" | "GZIP", Decompress> = {
  SNAPPY(input, length) {
    const output = new Uint8Array(length);
    snappyUncompress(input, output);
    return output;
  },
  ZSTD: (input) => unzstd(input),
  GZIP: (input, length) => gunzip(input, new Uint8Array(length)),
};
const CODECS = new Set<string>(["UNCOMPRESSED", ...Object.keys(compressors)]);

// ---------- Schema ----------

export interface ParquetColumn { name: string; element: SchemaElement; nested?: string }

/** The top-level columns. Nested ones are named after what they hold. */
export function parquetColumns({ schema }: FileMetaData): ParquetColumn[] {
  const columns: ParquetColumn[] = [];
  /** The index after the element at `at` and everything below it. */
  const skip = (at: number): number => {
    let next = at + 1;
    for (let i = 0; i < (schema[at]?.num_children ?? 0); i++) next = skip(next);
    return next;
  };
  for (let at = 1; at < schema.length; at = skip(at)) {
    const element = schema[at]!;
    const group = Boolean(element.num_children) || element.type === undefined;
    const kind = element.logical_type?.type ?? element.converted_type;
    const nested = group
      ? { LIST: "list", MAP: "map", MAP_KEY_VALUE: "map", VARIANT: "variant" }[kind as string] ?? "struct"
      : element.repetition_type === "REPEATED" ? "list" : undefined;
    columns.push({ name: element.name, element, ...(nested ? { nested } : {}) });
  }
  return columns;
}

const INTEGERS = new Set(["INT_8", "INT_16", "INT_32", "INT_64", "UINT_8", "UINT_16", "UINT_32", "UINT_64"]);
/** Decimals of up to this many digits survive the trip through a double. */
const MAX_DECIMAL_DIGITS = 15;

/** The column's type as people write it, for messages. */
function describe({ type, logical_type: logical, converted_type: converted }: SchemaElement): string {
  const annotation = logical?.type ?? converted;
  return annotation ? `${type} (${annotation})` : String(type);
}

/** Whether every value of the column can be read as `type`, or a hint about why not. */
function compatible(element: SchemaElement, type: FieldType): true | string {
  const { type: physical, converted_type: converted } = element;
  const logical = element.logical_type?.type;
  const annotated = logical !== undefined || converted !== undefined;
  const integer = (physical === "INT32" || physical === "INT64") && (!annotated || logical === "INTEGER" || INTEGERS.has(converted!));
  switch (type) {
    case "string":
      if (physical === "BYTE_ARRAY" && !annotated) return "it is raw binary; write it with the STRING logical type";
      return physical === "BYTE_ARRAY" && (logical === "STRING" || logical === "ENUM" || converted === "UTF8" || converted === "ENUM") || "";
    case "boolean":
      return physical === "BOOLEAN" || "";
    case "integer":
      return integer || "";
    case "number": {
      if (integer || physical === "FLOAT" || physical === "DOUBLE" || logical === "FLOAT16") return true;
      if (logical !== "DECIMAL" && converted !== "DECIMAL") return "";
      const digits = element.precision ?? (element.logical_type as { precision?: number }).precision ?? Infinity;
      return digits <= MAX_DECIMAL_DIGITS || `a decimal of more than ${MAX_DECIMAL_DIGITS} digits loses precision as a number; write it as a string or a double`;
    }
    case "date":
      return physical === "INT32" && (logical === "DATE" || converted === "DATE") || "";
    case "datetime":
      if (physical === "INT96") return "INT96 is deprecated and has no time zone; write it with the TIMESTAMP logical type";
      return physical === "INT64" && (logical === "TIMESTAMP" || converted === "TIMESTAMP_MILLIS" || converted === "TIMESTAMP_MICROS") || "";
  }
}

/** How a Parquet file differs from its table schema: names, order and types. */
export function schemaMismatches(metadata: FileMetaData, { fields }: TableSchema): string[] {
  const columns = parquetColumns(metadata);
  const problems = columns.filter(({ nested }) => nested)
    .map(({ name, nested }) => `column "${name}" is nested (${nested}); tables hold only string, integer, number, boolean, date and datetime columns`);
  const [found, wanted] = [columns.map(({ name }) => name), fields.map(({ name }) => name)];
  if (found.length !== wanted.length || found.some((name, i) => name !== wanted[i])) {
    problems.push(`columns are [${found.join(", ")}] but the schema fields are [${wanted.join(", ")}]`);
    return problems;
  }
  columns.forEach(({ name, element, nested }, i) => {
    const { type } = fields[i]!;
    const fits = nested ? true : compatible(element, type);
    if (fits !== true) problems.push(`column "${name}" is ${describe(element)}, which does not fit type ${type}${fits ? `: ${fits}` : ""}`);
  });
  return problems;
}

/** Problems with how the file is stored, which would keep a browser from reading it. */
export function storageProblems({ row_groups, num_rows }: FileMetaData): string[] {
  const chunks = row_groups.flatMap(({ columns }) => columns);
  const codecs = [...new Set(chunks.flatMap(({ meta_data }) => meta_data?.codec ?? []))].filter((codec) => !CODECS.has(codec));
  const rows = row_groups.reduce((sum, group) => sum + group.num_rows, 0n);
  return [
    ...(codecs.length ? [`uses ${codecs.join(" and ")} compression; use snappy, zstd, gzip or none`] : []),
    ...(chunks.some((chunk) => chunk.file_path) ? ["keeps column data in other files"] : []),
    ...(chunks.some((chunk) => !chunk.meta_data) ? ["has encrypted columns"] : []),
    ...(rows === num_rows ? [] : [`footer says ${num_rows} rows but its row groups hold ${rows}`]),
  ];
}

// ---------- Values ----------

const DAY_MS = 86_400_000;
// Years 0000 to 9999, the ones ISO 8601 writes with four digits.
const FIRST_DAY = -719_528;
const LAST_DAY = 2_932_896;

/** `YYYY-MM-DD`, or undefined outside the years that has room for. */
export const isoDate = (days: number): string | undefined =>
  days >= FIRST_DAY && days <= LAST_DAY ? new Date(days * DAY_MS).toISOString().slice(0, 10) : undefined;

/** ISO 8601 with as many decimals of a second as the value needs, and a `Z` if it is an instant in UTC. */
function isoDatetime(value: bigint, perSecond: bigint, utc: boolean): string | undefined {
  let seconds = value / perSecond;
  let rest = value % perSecond;
  if (rest < 0n) {
    seconds -= 1n;
    rest += perSecond;
  }
  const day = Math.floor(Number(seconds) / 86_400);
  if (day < FIRST_DAY || day > LAST_DAY) return undefined;
  const fraction = rest === 0n ? "" : `.${String(rest).padStart(String(perSecond).length - 1, "0").replace(/0+$/, "")}`;
  return `${new Date(Number(seconds) * 1000).toISOString().slice(0, 19)}${fraction}${utc ? "Z" : ""}`;
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * How the decoder reads this column's dates, times and text. A value with no faithful form comes back
 * `undefined`, which `toValue` then refuses, so nothing is ever silently altered.
 */
export function parsersFor({ logical_type: logical }: SchemaElement) {
  // The older converted types always mean UTC.
  const utc = logical?.type === "TIMESTAMP" ? logical.isAdjustedToUTC : true;
  return {
    dateFromDays: isoDate as (days: number) => any,
    timestampFromMilliseconds: (value: bigint): any => isoDatetime(value, 1_000n, utc),
    timestampFromMicroseconds: (value: bigint): any => isoDatetime(value, 1_000_000n, utc),
    timestampFromNanoseconds: (value: bigint): any => isoDatetime(value, 1_000_000_000n, utc),
    stringFromBytes(bytes: Uint8Array): any {
      try {
        return bytes && utf8.decode(bytes);
      } catch {
        return undefined;
      }
    },
  };
}

/** One decoded value as a row holds it; `undefined` if it does not fit the field. */
export function toValue(raw: unknown, type: FieldType): Value | undefined {
  if (raw === null) return null;
  if (type === "integer" || type === "number") {
    const value = typeof raw === "bigint" ? Number(raw) : raw;
    if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
    // Beyond the exact range an integer would change its digits.
    if ((typeof raw === "bigint" || type === "integer") && !Number.isSafeInteger(value)) return undefined;
    return value === 0 ? 0 : value; // JSON has no -0, and rows must match a CSV's
  }
  return typeof raw === (type === "boolean" ? "boolean" : "string") ? (raw as Value) : undefined;
}

export function valueProblem(raw: unknown, { type }: Pick<Field, "type">): string {
  if (typeof raw === "number" && !Number.isFinite(raw)) return `${raw} is not a finite number; write missing values as null`;
  if (typeof raw === "bigint" || typeof raw === "number") return `${raw} is beyond the exact integer range; write the column as a string`;
  if (type === "string") return "not valid UTF-8";
  return type === "date" || type === "datetime" ? `a ${type} outside the years 0000 to 9999` : `not a valid ${type}`;
}
