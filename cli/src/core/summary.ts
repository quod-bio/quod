// Per-column statistics of a table, for the MCP server and the page's zero-JS summaries.
import { createHash } from "node:crypto";
import type { Row, TableSchema, Value } from "./csv.js";

export const MAX_DISTINCT = 10_000;
const MAX_TOP_VALUES = 5;
const MAX_VALUE_CHARS = 200;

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

export function summarizeRows(schema: TableSchema, rows: Iterable<Row>) {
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
