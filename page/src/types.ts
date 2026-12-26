import type { TableSchema } from "../../cli/src/core/csv.js";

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
};

export type DataFile = { key: string; name: string; path: string; size: number };

export type Graph = {
  id: string;
  title: string;
  subtitle: string;
  caption: string;
  source: string;
  path: string;
  tables: string[];
  files: string[];
};

export type FullDataFile = { name: string; contentSize: number; sha256: string; url: string; license: string };
