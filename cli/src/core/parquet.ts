// Reads local Parquet tables a page at a time, so memory use does not grow with the file.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { parquetMetadata, type ColumnMetaData, type FileMetaData } from "hyparquet";
import { parquetHeader, readPage } from "hyparquet/src/column.js";
import { convert, DEFAULT_PARSERS } from "hyparquet/src/convert.js";
import { DataError, keyCheck, type Field, type Issue, type Row, type TableSchema, type Value } from "./csv.js";
import {
  compressors, isoDate, parquetColumns, parsersFor, schemaMismatches, storageProblems, toValue, valueProblem, type ParquetColumn,
} from "./parquet-format.js";

const WINDOW = 1 << 18;
const throwIssue = (issue: Issue): void => {
  throw new DataError(issue);
};

/** Reads `length` bytes at `offset`, or fewer at the end of the file. */
function readAt(fd: number, offset: number, length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  let done = 0;
  for (let n; done < length && (n = readSync(fd, bytes, done, length - done, offset + done)) > 0; ) done += n;
  return bytes.subarray(0, done);
}

const MAGIC = "PAR1";
const ascii = (bytes: Uint8Array) => String.fromCharCode(...bytes);

/** How many bytes the footer takes, from the last 8 bytes of a file of `size` bytes. */
export function footerLength(tail: Uint8Array, size: number): number {
  const magic = ascii(tail.subarray(-4));
  if (magic === "PARE") throw new Error("is encrypted");
  if (tail.length < 8 || magic !== MAGIC) throw new Error("is not a Parquet file (it does not end with PAR1)");
  const length = new DataView(tail.buffer, tail.byteOffset + tail.length - 8, 4).getUint32(0, true) + 8;
  if (length + MAGIC.length > size) throw new Error("has a broken footer: it is longer than the file");
  return length;
}

/** The metadata in the last bytes of a file, from its footer to the end. */
export function parseFooter(bytes: Uint8Array): FileMetaData {
  try {
    return parquetMetadata(bytes, { parsers: { dateFromDays: isoDate as (days: number) => any }, geoparquet: false });
  } catch (error) {
    throw new Error(`has a broken footer: ${(error as Error).message}`);
  }
}

function readFooter(fd: number, size: number): FileMetaData {
  if (ascii(readAt(fd, 0, 4)) !== MAGIC) throw new Error("is not a Parquet file (it does not start with PAR1)");
  const length = footerLength(readAt(fd, Math.max(0, size - 8), 8), size);
  return parseFooter(readAt(fd, size - length, length));
}

/** Runs `use` on an open file, naming the file in anything thrown about its bytes. */
function withFile<T>(path: string, file: string, use: (fd: number) => T): T {
  const fd = openSync(path, "r");
  try {
    return use(fd);
  } catch (error) {
    throw asDataError(error, file);
  } finally {
    closeSync(fd);
  }
}

const asDataError = (error: unknown, file: string): unknown =>
  error instanceof DataError || (error as NodeJS.ErrnoException).syscall ? error : new DataError({ file, message: (error as Error).message });

/** The footer alone: columns, row count and row group statistics, without reading any data. */
export const parquetFooter = (path: string, file: string): FileMetaData => withFile(path, file, (fd) => readFooter(fd, fstatSync(fd).size));

export const parquetRowCount = (path: string, file: string): number => Number(parquetFooter(path, file).num_rows);

type Values = ArrayLike<unknown>;

/** The pages of one column chunk that reach past row `from` of the row group, decoded in order. */
function* columnPages(fd: number, chunk: ColumnMetaData, { name, element }: ParquetColumn, from: number, rows: number): Generator<{ row: number; values: Values }> {
  let offset = Number(chunk.dictionary_page_offset || chunk.data_page_offset);
  const end = offset + Number(chunk.total_compressed_size);
  const root = { count: 0, element: { name: "" }, children: [], path: [] };
  const decoder = {
    ...chunk,
    pathInSchema: [name],
    element,
    schemaPath: [root, { count: 1, element, children: [], path: [name] }],
    compressors,
    parsers: { ...DEFAULT_PARSERS, ...parsersFor(element) },
  };

  let window = new Uint8Array(0);
  let windowAt = 0;
  /** At least `length` bytes from `offset`, short only at the end of the chunk. */
  const bytesAt = (at: number, length: number): Uint8Array<ArrayBuffer> => {
    const want = Math.min(length, end - at);
    if (at < windowAt || at + want > windowAt + window.length) {
      window = readAt(fd, at, Math.min(Math.max(want, WINDOW), end - at));
      windowAt = at;
    }
    return window.subarray(at - windowAt);
  };
  /** A header's length is only known once it is parsed, so a cut-off one is read again with more bytes. */
  const headerAt = (at: number) => {
    for (let length = 1 << 12; ; length *= 8) {
      const bytes = bytesAt(at, length);
      const reader = { view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), offset: 0 };
      try {
        return { header: parquetHeader(reader), length: reader.offset };
      } catch (error) {
        if (length >= end - at) throw error;
      }
    }
  };

  let dictionary: any;
  for (let row = 0; row < rows; ) {
    if (offset >= end) throw new Error(`ends after ${row} of ${rows} values`);
    const { header, length } = headerAt(offset);
    offset += length;
    const size = header.compressed_page_size;
    if (!(size >= 0 && size <= end - offset)) throw new Error("has a page that runs past its end");
    const count = header.data_page_header?.num_values ?? header.data_page_header_v2?.num_values ?? 0;
    if (count > 0 && row + count <= from) {
      row += count; // the whole page is before the wanted rows
      offset += size;
      continue;
    }
    const body = bytesAt(offset, size).subarray(0, size);
    if (body.length < size) throw new Error("is cut short");
    offset += size;
    const reader = { view: new DataView(body.buffer, body.byteOffset, body.byteLength), offset: 0 };
    const { data } = readPage(reader, header, decoder, dictionary, 0);
    if (header.type === "DICTIONARY_PAGE") {
      dictionary = data && convert(data, decoder);
    } else if (data?.length) {
      yield { row, values: data };
      row += data.length;
    }
  }
}

/** One column's values, one at a time, from row `from` of the row group. */
function columnReader(pages: Generator<{ row: number; values: Values }>, name: string, from: number): () => unknown {
  let values: Values = [];
  let at = 0;
  let started = false;
  return () => {
    while (at >= values.length) {
      try {
        const page = pages.next();
        if (page.done) throw new Error("ends early");
        ({ values } = page.value);
        at = started ? 0 : from - page.value.row;
        started = true;
      } catch (error) {
        throw new Error(`column "${name}" cannot be read: ${(error as Error).message}`);
      }
    }
    return values[at++];
  };
}

export interface ReadOptions {
  /** Read only these columns. Default: all of the schema's. */
  columns?: string[];
  /** Row range, the first row being 0. Row groups and pages outside it are not decoded. */
  start?: number;
  end?: number;
  /** The file's footer, if it was already read. */
  metadata?: FileMetaData;
  /** Check the primary key, which holds every key in memory. Default: only when reading everything. */
  keys?: boolean;
}

/**
 * Rows of a Parquet table, the same as `readTable` gives for a CSV. Row numbers in problems count from 1.
 * Schema, cell and key problems go to `report` (default: throw); a file that cannot be read always throws.
 */
export function* readParquet(
  path: string, schema: TableSchema, file: string, report: (issue: Issue) => void = throwIssue, options: ReadOptions = {},
): Generator<Row> {
  const fd = openSync(path, "r");
  try {
    const metadata = options.metadata ?? readFooter(fd, fstatSync(fd).size);
    const problems = [...storageProblems(metadata), ...schemaMismatches(metadata, schema)];
    for (const message of problems) report({ file, message });
    if (problems.length) return;

    const { start = 0, end = Infinity, columns: wanted } = options;
    const columns = parquetColumns(metadata);
    const picked = schema.fields.flatMap((field, i) => (!wanted || wanted.includes(field.name) ? [{ field, index: i }] : []));
    const checkKey = options.keys ?? (!wanted && start === 0 && end === Infinity) ? keyCheck(schema, file, report) : undefined;
    let groupStart = 0;
    for (const group of metadata.row_groups) {
      const rows = Number(group.num_rows);
      const [from, to] = [Math.max(0, start - groupStart), Math.min(rows, end - groupStart)];
      if (from < to) {
        const readers = picked.map(({ field, index }) => {
          const chunk = group.columns[index]!.meta_data!;
          return { field, next: columnReader(columnPages(fd, chunk, columns[index]!, from, rows), field.name, from) };
        });
        for (let i = from; i < to; i++) {
          const row = groupStart + i + 1;
          // fromEntries defines own properties, so a column called __proto__ is just a column.
          const values: Row = Object.fromEntries(readers.map(({ field, next }): [string, Value] => {
            const raw = next();
            const value = toValue(raw, field.type);
            if (value === undefined) report({ file, row, column: field.name, message: valueProblem(raw, field) });
            return [field.name, value ?? null];
          }));
          checkKey?.(values, row);
          yield values;
        }
      }
      groupStart += rows;
    }
  } catch (error) {
    throw asDataError(error, file);
  } finally {
    closeSync(fd);
  }
}

// ---------- Row group pruning ----------

const ASCII = /^[\0-\x7f]*$/;

/**
 * Whether the footer's statistics prove that no row of a group has `field` equal to `wanted`. Only
 * orderings that agree with JavaScript's are trusted: numbers, dates and plain ASCII text.
 */
export function excludes(statistics: ColumnMetaData["statistics"], { type }: Field, wanted: Value | undefined): boolean {
  if (!statistics || wanted === undefined) return false;
  if (wanted === null) return statistics.null_count !== undefined && Number(statistics.null_count) === 0;
  const [min, max] = [statistics.min_value, statistics.max_value].map((bound) => (typeof bound === "bigint" ? Number(bound) : bound));
  if (type === "integer" || type === "number") {
    return typeof wanted === "number" && typeof min === "number" && typeof max === "number" && (wanted < min || wanted > max);
  }
  if (type !== "string" && type !== "date") return false;
  const texts = [wanted, min, max].map((text: unknown) => (typeof text === "string" && ASCII.test(text) ? text : undefined));
  const [text, low, high] = texts;
  return text !== undefined && low !== undefined && high !== undefined && (text < low || text > high);
}
