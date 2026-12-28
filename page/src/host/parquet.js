// Decodes Parquet tables for graphs. Built as its own chunk, quod-parquet.js, which the page loads only
// when a graph reads a Parquet table. It runs in the page, never in a graph's iframe: the graph gets rows.
import { cachedAsyncBuffer, parquetMetadataAsync, parquetRead } from "hyparquet";
import { coalesceByteRanges } from "hyparquet/src/plan.js";
import { compressors, parquetColumns, parsersFor, toValue, valueProblem } from "../../../cli/src/core/parquet-format.ts";

/** Unwanted bytes worth reading to save a request. */
const MAX_GAP = 1 << 16;

/**
 * A file read by byte ranges. A server that ignores Range, or answers one wrongly, gets one request for
 * the whole file instead.
 */
function rangeFile(path, byteLength) {
  let whole = null;
  const keep = async (response) => {
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength !== byteLength) throw new Error(`${path} is not the file this page was built with`);
    return bytes;
  };
  return {
    byteLength,
    async slice(start, end = byteLength) {
      if (!whole) {
        const response = await fetch(path, { headers: { range: `bytes=${start}-${end - 1}` } }).catch(() => null);
        if (response?.status === 206) {
          const bytes = await response.arrayBuffer().catch(() => null);
          if (bytes?.byteLength === end - start) return bytes;
        }
        whole ??= response?.status === 200 ? keep(response) : fetch(path).then(keep);
      }
      return (await whole).slice(start, end);
    },
  };
}

const files = new Map();
/** The file and its footer, read once however many graphs use it. */
function open(path, size) {
  if (!files.has(path)) {
    const file = cachedAsyncBuffer(rangeFile(path, size));
    files.set(path, parquetMetadataAsync(file, { geoparquet: false }).then((metadata) => ({ file, metadata })));
  }
  return files.get(path);
}

/** Rows of the table with the given `fields` ({ name, type }), as the JSON text a graph's iframe takes. */
export async function readTableJson({ path, size, fields }) {
  const { file, metadata } = await open(path, size);
  const elements = parquetColumns(metadata).map(({ element }) => element);
  const wanted = fields.map((field) => {
    const index = elements.findIndex(({ name }) => name === field.name);
    if (index < 0) throw new Error(`${path} has no column "${field.name}"`);
    return { ...field, index, parsers: parsersFor(elements[index]) };
  });
  const parts = [];
  let rowStart = 0;
  for (const group of metadata.row_groups) {
    const rowEnd = rowStart + Number(group.num_rows);
    if (rowEnd === rowStart) continue;
    // Neighbouring columns come in one request, which the cache then serves column by column.
    await Promise.all(coalesceByteRanges(wanted.map(({ index }) => {
      const { dictionary_page_offset, data_page_offset, total_compressed_size } = group.columns[index].meta_data;
      const start = Number(dictionary_page_offset || data_page_offset);
      return { startByte: start, endByte: start + Number(total_compressed_size) };
    }), MAX_GAP).map(({ startByte, endByte }) => file.slice(startByte, endByte)));
    // One read per column, because how dates and text are decoded depends on the column.
    const columns = await Promise.all(wanted.map(async ({ name, type, parsers }) => {
      const pages = [];
      await parquetRead({ file, metadata, compressors, columns: [name], rowStart, rowEnd, parsers, onChunk: ({ columnData }) => pages.push(columnData) });
      const values = [];
      for (const page of pages) {
        for (const raw of page) {
          const value = toValue(raw, type);
          if (value === undefined) throw new Error(`${path}, row ${rowStart + values.length + 1}, column "${name}": ${valueProblem(raw, { type })}`);
          values.push(value);
        }
      }
      if (values.length !== rowEnd - rowStart) throw new Error(`${path}: column "${name}" ends early`);
      return values;
    }));
    for (let i = 0; i < rowEnd - rowStart; i++) {
      // fromEntries defines own properties, so a column called __proto__ is just a column.
      parts.push(JSON.stringify(Object.fromEntries(wanted.map(({ name }, c) => [name, columns[c][i]]))));
    }
    rowStart = rowEnd;
  }
  return `[${parts.join(",")}]`;
}
