import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { doiFromIdentifier } from "../../cli/src/core/compilers.js";
import { externalTables, fullData, isExternalTable, tableFormat } from "../../cli/src/core/crate.js";
import { layoutOf } from "../../cli/src/core/layout.js";
import { parseManuscript } from "../../cli/src/core/manuscript.js";
import { readJsonArray, readTable, readText, sha256File, type TableSchema, type Value, writeTwin } from "../../cli/src/core/csv.js";
import { parquetRowCount, readParquet } from "../../cli/src/core/parquet.js";
import { summarizeRows } from "../../cli/src/core/summary.js";
import { httpUrl } from "./html.js";
import { imageSize } from "./image-size.js";
import { buildPrompt } from "./prompt.js";
import { type DownloadQuod, type PageModel, renderPage } from "./render.js";
import type { Crate, DataFile, Entity, ExternalTable, Graph, Overview, Preprint, Table } from "./types.js";

/** Rows shown in the preview of each table on a page with no graphs. */
const PREVIEW_ROWS = 50;

export type PageBundleInput = {
  /** The Quod folder. Its data, graphs and paper figures are read from here. */
  crateDir: string;
  /** Parsed ro-crate-metadata.json, written to the site as given (so a build may add hashes first). */
  crate: Crate;
  /** Rows by table name, where the caller has already counted them; other JSON twins are counted here. */
  rowCounts?: Record<string, number>;
  /** Parsed preprint.json, if the crate has one. */
  preprint?: Preprint;
  /** Text of manuscript.md, if the crate has one. */
  manuscript?: string;
  /** Text of PROMPT.md, if the crate has one. */
  promptMd?: string;
  /** JSON-LD for <head>: one object or JSON string, or an array of them. One <script> each. */
  headJsonLd?: unknown;
  /**
   * Where the site will be served: "/", "/<repo>/" or a full URL. Every link in the page is relative, so
   * the same files work at any path. A path also gives the page its <base>, a full URL its canonical link.
   */
  basePath?: string;
  /** Target of "Make your own". Default: https://quod.bio. */
  makeOneUrl?: string;
  /**
   * The "Download Quod" button, for a host that serves the whole Quod as a .zip; this function makes none.
   * `url` is an http(s) URL or a path on the same site. With `tooLarge` the Data section says why there is no .zip.
   */
  downloadQuod?: DownloadQuod;
};

/** dist/page, from the bundled CLI (dist/cli/index.js) or from this source file. */
function assetsDir(): string {
  for (const path of ["../page/", "../../dist/page/"]) {
    const dir = fileURLToPath(new URL(path, import.meta.url));
    if (existsSync(join(dir, "quod-page.js"))) return dir;
  }
  throw new Error("The page assets are missing: run `npm run build`.");
}

function isInside(dir: string, file: string): boolean {
  const path = relative(dir, file);
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

/** Resolve a crate path, refusing anything that leaves the crate, by `..`, an absolute path or a link. */
function crateFile(crateDir: string, path: string): string {
  const root = realpathSync(crateDir);
  if (!existsSync(resolve(root, path))) throw new Error(`${path} is listed in the crate but is not in ${crateDir}`);
  const file = realpathSync(resolve(root, path));
  if (!isInside(root, file)) throw new Error(`${path} is outside the crate`);
  return file;
}

const urlPath = (path: string) => path.replaceAll("\\", "/").split("/").filter((part) => part && part !== ".").map(encodeURIComponent).join("/");

/** Elements in a JSON array file, read as a stream: a table may be larger than one string can hold. */
function countElements(path: string): number {
  let count = 0;
  for (const _ of readJsonArray(readText(path))) count++;
  return count;
}

/**
 * Write the static page for one Quod into `outDir`: index.html, the crate files it links to, and the
 * viewer in assets/. Expects a crate that passed validation. A data file already in `outDir` that matches
 * its sha256 in the crate is kept; other files of the same name are replaced, and the rest left alone.
 * Returns the paths written, relative to `outDir`.
 */
export function emitPageBundle(input: PageBundleInput, outDir: string): { files: string[] } {
  const { crateDir, crate, preprint, promptMd } = input;
  const assets = assetsDir();
  const written = new Set<string>();

  const target = (path: string) => {
    const file = resolve(outDir, path);
    if (!isInside(resolve(outDir), file)) throw new Error(`${path} is outside the output folder`);
    mkdirSync(dirname(file), { recursive: true });
    written.add(path);
    return file;
  };
  // Removing first replaces a link left in the output folder instead of writing through it.
  const write = (path: string, content: string) => {
    const file = target(path);
    rmSync(file, { force: true });
    writeFileSync(file, content);
    return { path: urlPath(path), size: Buffer.byteLength(content) };
  };
  const entities = new Map(crate["@graph"].map((entity) => [entity["@id"], entity]));
  /** `quod-bio build` hashes the data files it has written, so those exact bytes must stay. */
  const isBuilt = (path: string) => {
    const sha256 = entities.get(path)?.sha256;
    const file = join(outDir, path);
    return Boolean(sha256) && existsSync(file) && sha256File(file) === sha256;
  };
  const copy = (path: string) => {
    const built = isBuilt(path);
    const source = built ? "" : crateFile(crateDir, path);
    const file = target(path);
    // Building into the crate itself must not remove the file it is about to copy.
    if (!built && !(existsSync(file) && realpathSync(file) === source)) {
      rmSync(file, { force: true });
      copyFileSync(source, file);
    }
    return { path: urlPath(path), size: statSync(file).size };
  };

  const root = entities.get("./");
  if (!root) throw new Error('The crate has no root dataset ("./").');
  const parts = (root.hasPart as { "@id": string }[]).map((ref) => entities.get(ref["@id"])).filter((entity): entity is Entity => Boolean(entity));

  if (preprint) write("preprint.json", `${JSON.stringify(preprint, null, 2)}\n`);
  if (input.manuscript !== undefined) write("manuscript.md", input.manuscript);
  if (promptMd !== undefined) write("PROMPT.md", promptMd);
  const crateJson = write("ro-crate-metadata.json", `${JSON.stringify(crate, null, 2)}\n`);

  const tables: Table[] = [];
  const files: DataFile[] = [];
  const graphs: Graph[] = [];
  for (const entity of parts) {
    const path = entity["@id"];
    if (!path.startsWith("data/") && !path.startsWith("graphs/")) continue;
    const { size } = copy(path);
    if (entity["quod:fileKey"]) {
      files.push({ key: entity["quod:fileKey"], name: entity.name ?? path, path: urlPath(path), size });
    } else if (entity["quod:tableName"]) {
      const name: string = entity["quod:tableName"];
      const schema: TableSchema = JSON.parse(readFileSync(crateFile(crateDir, entity.conformsTo["@id"]), "utf8"));
      const format = tableFormat(path);
      const twin: string = entity["quod:jsonPath"] ?? `data/${name}.json`;
      let json: Table["json"];
      let rows: number;
      if (format === "parquet") {
        rows = parquetRowCount(crateFile(crateDir, path), path);
      } else if (isBuilt(twin) || existsSync(join(crateDir, twin))) {
        json = copy(twin);
        rows = input.rowCounts?.[name] ?? countElements(join(outDir, twin));
      } else {
        const source = crateFile(crateDir, path);
        const file = target(twin);
        rmSync(file, { force: true });
        rows = writeTwin(source, schema, path, file).rows;
        json = { path: urlPath(twin), size: statSync(file).size };
      }
      const schemaPath = urlPath(entity.conformsTo["@id"]);
      tables.push({ name, description: entity.description ?? null, format, file: { path: urlPath(path), size }, json, schemaPath, rows, schema });
    } else if (path.startsWith("graphs/")) {
      graphs.push({
        id: path.slice("graphs/".length).replace(/\.js$/, ""),
        title: entity.name,
        subtitle: entity["quod:subtitle"],
        caption: entity["quod:caption"],
        source: entity["quod:sourceFigure"],
        kind: entity["quod:kind"],
        path: urlPath(path),
        tables: entity["quod:inputs"].tables,
        files: entity["quod:inputs"].files,
        tableColumns: entity["quod:inputs"].tableColumns,
      });
    }
  }
  for (const graph of graphs) {
    const known = [new Set(tables.map((table) => table.name)), new Set(files.map((file) => file.key))];
    const unknown = [...graph.tables.filter((name) => !known[0].has(name)), ...graph.files.filter((key) => !known[1].has(key))];
    if (unknown.length) throw new Error(`graphs/${graph.id}.js: unknown input ${unknown.join(", ")}`);
  }

  // Without graphs the tables are the content, so each gets its statistics and first rows.
  if (graphs.length === 0) {
    for (const table of tables) {
      const path = `data/${table.name}.${table.format}`;
      const { fields } = table.schema;
      const file = crateFile(crateDir, path);
      const all = table.format === "parquet"
        ? readParquet(file, table.schema, path, undefined, { keys: false })
        : readTable(file, { ...table.schema, primaryKey: undefined }, path);
      const preview: Value[][] = [];
      const rows = function* () {
        for (const row of all) {
          if (preview.length < PREVIEW_ROWS) preview.push(fields.map(({ name }) => row[name]!));
          yield row;
        }
      };
      table.summary = { columns: summarizeRows(table.schema, rows()).columns, preview };
    }
  }

  const external = externalTables(crate).map((entry): ExternalTable => ({
    ...entry,
    schemaPath: urlPath(entry.schema),
    columns: JSON.parse(readFileSync(crateFile(crateDir, entry.schema), "utf8")),
  }));

  const dataset: Overview = {
    name: root.name ?? "",
    authors: [root.author ?? []].flat().map((ref) => entities.get(ref["@id"])?.name ?? ref["@id"]),
    datePublished: root.datePublished ?? "",
    description: root.description ?? "",
    curationNotes: root["quod:curationNotes"] ?? [],
  };

  const manuscript = input.manuscript === undefined ? undefined : parseManuscript(input.manuscript, dataset.name);
  const doi = preprint?.doi ?? doiFromIdentifier(root.identifier);
  const affiliations = [root.author ?? []].flat().flatMap((ref) => [entities.get(ref["@id"])?.affiliation ?? []].flat())
    .map((ref: any) => (typeof ref === "string" ? ref : entities.get(ref["@id"])?.name)).filter(Boolean) as string[];

  const paperFiles: PageModel["assets"] = new Map();
  const copyPaperFile = (path: string) => paperFiles.set(path, { ...copy(path), ...imageSize(readFileSync(join(outDir, path))) });
  for (const { path } of [...(preprint?.figures ?? []), ...(preprint?.supplementary ?? [])]) {
    // A remote path is not fetched or embedded: the page loads nothing from another site.
    if (path && !/^[a-z][a-z0-9+.-]*:|^\/\//i.test(path)) copyPaperFile(path);
  }
  for (const { image } of manuscript?.figures ?? []) {
    // A missing image is reported by `check`; a build that skipped it leaves the caption alone.
    if (image && existsSync(join(crateDir, image))) copyPaperFile(image);
  }

  // Math fonts are only copied for a manuscript that may use them.
  const math = manuscript !== undefined && manuscript.source.includes("$");
  // The Parquet decoder likewise: only for a graph that reads a Parquet table.
  const parquet = graphs.some((graph) => tables.some(({ name, format }) => format === "parquet" && graph.tables.includes(name)));
  const wanted = (path: string) =>
    (math || !/[\\/]katex([\\/]|$)/.test(path.slice(assets.length - 1))) && (parquet || !/[\\/]quod-parquet\.js$/.test(path));
  cpSync(assets, join(outDir, "assets"), { recursive: true, filter: wanted });
  // Each file by name, so a later build can remove exactly what this one added.
  for (const entry of readdirSync(assets, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && wanted(join(entry.parentPath, entry.name))) written.add(`assets/${relative(assets, join(entry.parentPath, entry.name)).replaceAll("\\", "/")}`);
  }

  const { basePath = "/" } = input;
  const base = httpUrl(basePath);
  write("index.html", renderPage({
    slug: root["quod:slug"],
    description: root["quod:headlineFinding"],
    attribution: root["quod:attribution"],
    licenseUrl: root.license?.["@id"] ?? "",
    canonicalUrl: base && (base.endsWith("/") ? base : `${base}/`),
    baseHref: basePath !== "/" && basePath.startsWith("/") ? basePath : null,
    makeOneUrl: httpUrl(input.makeOneUrl) ?? "https://quod.bio",
    downloadQuod: input.downloadQuod,
    headJsonLd: [input.headJsonLd ?? []].flat().map((value) => (typeof value === "string" ? JSON.parse(value) : value)),
    preprint,
    manuscript,
    doi,
    affiliations: [...new Set(affiliations)],
    dataset,
    assets: paperFiles,
    graphs,
    tables,
    files,
    fullData: fullData(crate).filter((entry) => !isExternalTable(entry)),
    external,
    layout: layoutOf(crate),
    ...buildPrompt({ preprint, manuscript, dataset, tables, graphs, promptMd }),
  }, crateJson.size));
  return { files: [...written].sort() };
}
