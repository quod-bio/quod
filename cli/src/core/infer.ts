// Table schemas inferred from CSV files, for `quod-bio init --from-dir`. Files are read in chunks.
import { closeSync, openSync, writeSync } from "node:fs";
import { BigSet, DataError, parseCsv, readText, type FieldType, type TableSchema } from "./csv.js";

const MISSING = ["", "NA", "NaN", "null", "N/A"];
const BOOLEANS = new Set(["true", "True", "TRUE", "false", "False", "FALSE"]);
// A leading zero ("007") marks an identifier, which a numeric type would rewrite.
const INTEGER = /^[+-]?(0|[1-9]\d*)$/;
const NUMBER = /^[+-]?((0|[1-9]\d*)(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
/** Besides the first column, the names that usually identify a row. */
const KEY_NAME = /^(id|.+_id|sample|gene.*)$/i;

const isInteger = (text: string) => INTEGER.test(text) && Number.isSafeInteger(Number(text));
// An integer too large to hold exactly stays text rather than losing digits as a number.
const isNumber = (text: string) =>
  NUMBER.test(text) && Number.isFinite(Number(text)) && (!INTEGER.test(text) || isInteger(text));

/** Copies a CSV as UTF-8 without a byte order mark and with LF line endings. */
export function normalizeCsv(source: string, target: string, file: string): void {
  const out = openSync(target, "w");
  const write = (text: string) => {
    const bytes = Buffer.from(text);
    for (let done = 0; done < bytes.length; ) done += writeSync(out, bytes, done);
  };
  try {
    let held = "";
    for (const chunk of readText(source)) {
      const text = held + chunk;
      // A final CR may be half of a CRLF that the next chunk completes.
      held = text.endsWith("\r") ? "\r" : "";
      write(text.slice(0, text.length - held.length).replaceAll("\r\n", "\n"));
    }
    write(held);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ERR_ENCODING_INVALID_ENCODED_DATA") {
      throw new DataError({ file, message: "not valid UTF-8; save it as UTF-8 and try again" });
    }
    throw error;
  } finally {
    closeSync(out);
  }
}

interface Column {
  name: string;
  values: number;
  boolean: boolean;
  integer: boolean;
  number: boolean;
  /** Values seen so far, while this column can still be the primary key. */
  keys?: BigSet;
}

/** The tightest type of every column, the missing-value tokens used and a single-column key if one is sure. */
export function inferSchema(path: string, file: string): TableSchema {
  let columns: Column[] | undefined;
  const tokens = new Set<string>();
  let row = 0;
  for (const record of parseCsv(readText(path), file)) {
    row++;
    if (!columns) {
      const names = new Set<string>();
      columns = record.map((name, i) => {
        if (!name) throw new DataError({ file, row, message: `column ${i + 1} has no name` });
        if (names.has(name)) throw new DataError({ file, row, message: `two columns are called "${name}"` });
        names.add(name);
        const candidate = i === 0 || KEY_NAME.test(name);
        return { name, values: 0, boolean: true, integer: true, number: true, ...(candidate ? { keys: new BigSet() } : {}) };
      });
      continue;
    }
    if (record.length !== columns.length) {
      throw new DataError({ file, row, message: `expected ${columns.length} values, found ${record.length}` });
    }
    columns.forEach((column, i) => {
      const text = record[i]!;
      if (MISSING.includes(text)) {
        tokens.add(text);
        column.keys = undefined;
        return;
      }
      column.values++;
      column.boolean &&= BOOLEANS.has(text);
      column.integer &&= isInteger(text);
      column.number &&= isNumber(text);
      // "+1" and "1" are one integer key.
      if (column.keys && !column.keys.add(isInteger(text) ? String(Number(text)) : text)) column.keys = undefined;
    });
  }
  if (!columns) throw new DataError({ file, message: "file is empty; a header row is required" });

  const type = ({ values, boolean, integer, number }: Column): FieldType =>
    values === 0 ? "string" : boolean ? "boolean" : integer ? "integer" : number ? "number" : "string";
  // A measurement that happens to be unique is not an identifier, so only text and integers qualify.
  const key = columns.find((column) => column.keys && column.values > 0 && ["string", "integer"].includes(type(column)));
  return {
    missingValues: ["", ...MISSING.filter((token) => token !== "" && tokens.has(token))],
    ...(key ? { primaryKey: key.name } : {}),
    fields: columns.map((column) => ({
      name: column.name,
      type: type(column),
      description: `Column ${column.name} (replace with description).`,
    })),
  };
}
