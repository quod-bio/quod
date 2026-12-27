import type { TableSchema, Value } from "../../cli/src/core/csv.js";
import type { summarizeRows } from "../../cli/src/core/summary.js";

/** An RO-Crate entity. The CLI validates crates against spec/schema before a build, so reads here are loose. */
export type Entity = { "@id": string; [property: string]: any };
export type Crate = { "@graph": Entity[]; [property: string]: any };

export type Section = { id: string; heading: string; level?: number; paragraphs: string[]; subsections?: Section[] };

/** preprint.json, schema quod-preprint/1 (spec/SPEC.md section 3). */
export type Preprint = {
  doi: string;
  version: string;
  title: string;
  authors: string[];
  datePublished: string;
  license: "cc_by" | "cc0";
  abstract: string;
  sections: Section[];
  figures?: { id: string; label: string; caption: string; path: string }[];
  supplementary?: { id: string; label: string; caption?: string; path?: string }[];
  references?: { id: string; text: string; doi?: string; url?: string }[];
};

export type Table = {
  name: string;
  description: string | null;
  csv: { path: string; size: number };
  json: { path: string; size: number };
  schemaPath: string;
  rows: number;
  schema: TableSchema;
  /** Column statistics and first rows, computed at build time for a crate with no graphs. */
  summary?: { columns: ReturnType<typeof summarizeRows>["columns"]; preview: Value[][] };
};

/** What the root dataset says about a crate that has no preprint.json. */
export type Overview = {
  name: string;
  authors: string[];
  datePublished: string;
  description: string;
  curationNotes: string[];
};

export type DataFile = { key: string; name: string; path: string; size: number };

export type Graph = {
  id: string;
  title: string;
  subtitle: string;
  caption: string;
  source: string;
  kind: "svg" | "webgl";
  path: string;
  tables: string[];
  files: string[];
};

export type FullDataFile = { name: string; contentSize: number; sha256: string; url: string; license: string };
