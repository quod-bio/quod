// Deterministic compilers: the same input always gives the same bytes. No timestamps.
import { byId, entities, refIds, tableStem } from "./crate.js";
import type { TableSchema } from "./csv.js";
import { MANUSCRIPT, parseManuscript } from "./manuscript.js";

export type Schemas = Record<string, TableSchema>;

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

const DATA_TYPES = { string: "sc:Text", integer: "sc:Integer", number: "sc:Float", boolean: "sc:Boolean" };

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

/** Table names in hasPart order. */
export const tableNames = (crate: any): string[] =>
  refIds(byId(crate).get("./")?.hasPart).flatMap((id) => tableStem(id) ?? []);

export function compileCroissant(crate: any, schemas: Schemas, hashes: Record<string, string>): object {
  const ids = byId(crate);
  const root = ids.get("./") ?? {};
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
    distribution: refIds(root.hasPart)
      .filter((id) => id.startsWith("data/"))
      .map((id) => ({
        "@type": "cr:FileObject",
        "@id": id,
        name: id,
        contentUrl: id,
        encodingFormat: ids.get(id)?.encodingFormat,
        sha256: hashes[id],
      })),
    recordSet: tableNames(crate).map((table) => {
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
          source: { fileObject: { "@id": `data/${table}.csv` }, extract: { column: field.name } },
        })),
      };
    }),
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

export function compileLlmsTxt(crate: any, schemas: Schemas, manuscript?: string): string {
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
  if (tableNames(crate).length > 0) lines.push("", "## Tables");
  for (const table of tableNames(crate)) {
    lines.push("", `### ${table}`, "", `[data/${table}.csv](data/${table}.csv)`, "");
    for (const { name, type, unit, description } of schemas[table]!.fields) {
      lines.push(`- ${name} (${type}${unit ? `, ${oneLine(unit)}` : ""}): ${oneLine(description)}`);
    }
  }
  const others = entities(crate).filter((e) => e["quod:fileKey"] !== undefined);
  if (others.length > 0) {
    lines.push("", "## Other files", "");
    for (const e of others) lines.push(`- [${e["@id"]}](${e["@id"]}): ${oneLine(e.name)} (${e.encodingFormat})`);
  }
  return `${lines.join("\n")}\n`;
}
