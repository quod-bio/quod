// Deterministic compilers: the same input always gives the same bytes. No timestamps.
import { byId, entities, externalFormat, externalTables, localTables, refIds, type ExternalTable } from "./crate.js";
import type { TableSchema } from "./csv.js";
import { MANUSCRIPT, parseManuscript } from "./manuscript.js";

/** Table schemas by table name, external tables included. */
export type Schemas = Record<string, TableSchema>;
/** Size and row count of each local Parquet table, whose rows cannot be read off as text. */
export type ParquetStats = Record<string, { size: number; rows: number }>;

const CONTEXT = {
  "@language": "en",
  "@vocab": "https://schema.org/",
  citeAs: "cr:citeAs",
  column: "cr:column",
  conformsTo: "dct:conformsTo",
  cr: "http://mlcommons.org/croissant/",
  data: { "@id": "cr:data", "@type": "@json" },
  dataType: { "@id": "cr:dataType", "@type": "@vocab" },
  dct: "http://purl.org/dc/terms/",
  equivalentProperty: "cr:equivalentProperty",
  examples: { "@id": "cr:examples", "@type": "@json" },
  extract: "cr:extract",
  field: "cr:field",
  fileObject: "cr:fileObject",
  fileProperty: "cr:fileProperty",
  fileSet: "cr:fileSet",
  format: "cr:format",
  includes: "cr:includes",
  isLiveDataset: "cr:isLiveDataset",
  jsonPath: "cr:jsonPath",
  key: "cr:key",
  md5: "cr:md5",
  parentField: "cr:parentField",
  path: "cr:path",
  rai: "http://mlcommons.org/croissant/RAI/",
  recordSet: "cr:recordSet",
  references: "cr:references",
  regex: "cr:regex",
  repeated: "cr:repeated",
  replace: "cr:replace",
  samplingRate: "cr:samplingRate",
  sc: "https://schema.org/",
  separator: "cr:separator",
  source: "cr:source",
  subField: "cr:subField",
  transform: "cr:transform",
};

const DATA_TYPES = {
  string: "sc:Text", integer: "sc:Integer", number: "sc:Float", boolean: "sc:Boolean", date: "sc:Date", datetime: "sc:DateTime",
};

export const authorNames = (crate: any): string[] => {
  const ids = byId(crate);
  return refIds(ids.get("./")?.author).map((id) => ids.get(id)?.name ?? id);
};

/** The DOI in the root dataset's `identifier`, written as "10.…", "doi:10.…" or a doi.org address. */
export function doiFromIdentifier(identifier: unknown): string | undefined {
  for (const value of [identifier].flat()) {
    const doi = typeof value === "string" && /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?(10\.\d{4,9}\/\S+)$/i.exec(value.trim())?.[1];
    if (doi) return doi;
  }
}

/** Names of the tables in `data/`, in hasPart order. */
export const tableNames = (crate: any): string[] => localTables(crate).map(({ name }) => name);

/** The Croissant @id of an external table's file, which has no path in the Quod. */
const externalId = ({ tableName }: ExternalTable) => `external/${tableName}`;

export function compileCroissant(crate: any, schemas: Schemas, hashes: Record<string, string>): object {
  const ids = byId(crate);
  const root = ids.get("./") ?? {};
  const external = externalTables(crate);
  const recordSet = (table: string, file: string) => {
    const schema = schemas[table]!;
    const column = (name: string) => `${table}/${name}`;
    return {
      "@type": "cr:RecordSet",
      "@id": table,
      name: table,
      ...(schema.primaryKey === undefined ? {} : { key: [schema.primaryKey].flat().map((k) => ({ "@id": column(k) })) }),
      field: schema.fields.map((field) => ({
        "@type": "cr:Field",
        "@id": column(field.name),
        name: column(field.name),
        description: field.description,
        dataType: DATA_TYPES[field.type],
        source: { fileObject: { "@id": file }, extract: { column: field.name } },
      })),
    };
  };
  return {
    "@context": CONTEXT,
    "@type": "sc:Dataset",
    conformsTo: "http://mlcommons.org/croissant/1.0",
    name: root.name,
    description: root.description,
    license: root.license?.["@id"],
    citeAs: root["quod:attribution"],
    creator: authorNames(crate).map((name) => ({ "@type": "sc:Person", name })),
    datePublished: root.datePublished,
    distribution: [
      ...refIds(root.hasPart)
        .filter((id) => id.startsWith("data/"))
        .map((id) => ({
          "@type": "cr:FileObject",
          "@id": id,
          name: id,
          contentUrl: id,
          encodingFormat: ids.get(id)?.encodingFormat,
          sha256: hashes[id],
        })),
      ...external.map((table) => ({
        "@type": "cr:FileObject",
        "@id": externalId(table),
        name: table.name,
        contentUrl: table.url,
        contentSize: `${table.contentSize} B`,
        encodingFormat: table.encodingFormat,
        sha256: table.sha256,
      })),
    ],
    recordSet: [
      ...localTables(crate).map(({ name, path }) => recordSet(name, path)),
      ...external.map((table) => recordSet(table.tableName, externalId(table))),
    ],
  };
}

const oneLine = (text: unknown) => String(text ?? "").replace(/\s+/g, " ").trim();

/** The abstract and the heading tree of manuscript.md. */
function manuscriptOutline(manuscript: string, root: any): string[] {
  const { abstract, headings } = parseManuscript(manuscript, root.name);
  return [
    "",
    "## Abstract",
    "",
    (abstract ?? String(root.description ?? "")).trim(),
    ...(headings.length ? ["", "## Outline", "", ...headings.map(({ text, level }) => `${"  ".repeat(level - 1)}- ${oneLine(text)}`)] : []),
  ];
}

const counted = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function compileLlmsTxt(crate: any, schemas: Schemas, manuscript?: string, parquet: ParquetStats = {}): string {
  const root = byId(crate).get("./") ?? {};
  const lines = [
    `# ${oneLine(root.name)}`,
    "",
    `> ${oneLine(root["quod:headlineFinding"])}`,
    "",
    `- Licence: ${root.license?.["@id"] ?? "not chosen"}`,
    `- Attribution: ${oneLine(root["quod:attribution"])}`,
    `- Authors: ${authorNames(crate).join(", ")}`,
    "",
    "## Metadata",
    "",
    "- [RO-Crate](ro-crate-metadata.json): provenance, sources and licences",
    ...(refIds(root.hasPart).includes("preprint.json") ? ["- [Preprint](preprint.json): the authors' own text"] : []),
    ...(manuscript === undefined ? [] : [`- [Manuscript](${MANUSCRIPT}): the authors' own text, in Markdown`]),
    "- [Croissant](croissant.json): machine-readable description of the tables",
  ];
  if (manuscript !== undefined) lines.push(...manuscriptOutline(manuscript, root));
  const columns = (table: string) => {
    for (const { name, type, unit, description } of schemas[table]!.fields) {
      lines.push(`- ${name} (${type}${unit ? `, ${oneLine(unit)}` : ""}): ${oneLine(description)}`);
    }
  };
  const local = localTables(crate);
  if (local.length > 0) lines.push("", "## Tables");
  for (const { name, path } of local) {
    const stats = Object.hasOwn(parquet, name) ? parquet[name] : undefined;
    const about = stats ? ` (Parquet, ${counted(stats.rows, "row")}, ${counted(stats.size, "byte")})` : "";
    lines.push("", `### ${name}`, "", `[${path}](${path})${about}`, "");
    columns(name);
  }
  const external = externalTables(crate);
  if (external.length > 0) lines.push("", "## External tables", "", "Hosted elsewhere, not in this Quod. Verify each download against its sha256.");
  for (const table of external) {
    const about = [
      externalFormat(table) === "parquet" ? "Parquet" : "CSV",
      ...(table.rowCount === undefined ? [] : [counted(table.rowCount, "row")]),
      counted(table.contentSize, "byte"),
    ];
    lines.push(
      "", `### ${table.tableName}`, "", `<${table.url}> (${about.join(", ")})`, "",
      `- File: ${oneLine(table.name)}`, `- sha256: ${table.sha256}`, `- Licence: ${oneLine(table.license)}`, `- Schema: [${table.schema}](${table.schema})`,
      "", "Columns:", "",
    );
    columns(table.tableName);
  }
  const others = entities(crate).filter((e) => e["quod:fileKey"] !== undefined);
  if (others.length > 0) {
    lines.push("", "## Other files", "");
    for (const e of others) lines.push(`- [${e["@id"]}](${e["@id"]}): ${oneLine(e.name)} (${e.encodingFormat})`);
  }
  return `${lines.join("\n")}\n`;
}
