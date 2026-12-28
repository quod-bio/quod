import { createHash } from "node:crypto";
import {
  closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync,
  writeFileSync, writeSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import * as page from "virtual:quod-page";
import { compileCroissant, compileLlmsTxt, type ParquetStats, type Schemas } from "../core/compilers.js";
import { byId, externalTables, loadCrate, localTables, refIds } from "../core/crate.js";
import { formatIssue, readTable, type TableSchema } from "../core/csv.js";
import { MANUSCRIPT } from "../core/manuscript.js";
import { emitFallbackPage, type PageInput } from "../core/page.js";
import { parquetRowCount } from "../core/parquet.js";
import { validateCrate } from "../core/validate.js";
import { size } from "../core/hosted.js";
import { fields, mark, styled, warn } from "../core/ui.js";
import { printReport, printWarnings } from "./check.js";

const MANIFEST = ".quod-build.json";

const inside = (parent: string, child: string) => {
  const path = relative(parent, child);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
};

/** Resolves links in the part of the path that already exists. */
const real = (path: string): string =>
  existsSync(path) ? realpathSync(path) : join(real(dirname(path)), relative(dirname(path), path));

function assertSafeOut(dir: string, out: string): void {
  const [source, target] = [real(dir), real(out)];
  if (inside(target, source) || inside(join(source, "data"), target) || inside(join(source, "graphs"), target)) {
    throw new Error(`refusing to build into ${out}: it would overwrite the crate's own files`);
  }
  for (const path of [out, join(out, "data"), join(out, "graphs")]) {
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`refusing to build into ${path}: it is a symbolic link`);
    }
  }
}

/** Deletes only what an earlier build recorded, never other files in the folder. */
function removePreviousBuild(out: string): void {
  let previous: unknown;
  try {
    previous = JSON.parse(readFileSync(join(out, MANIFEST), "utf8"));
  } catch {
    return;
  }
  if (!Array.isArray(previous)) return;
  for (const name of previous) {
    if (typeof name !== "string") continue;
    const path = resolve(out, name);
    // Compare resolved paths so a linked subfolder cannot lead the delete outside.
    if (lstatSync(path, { throwIfNoEntry: false })?.isFile() && inside(real(out), real(path))) rmSync(path);
  }
}

/** Writes the twin row by row and returns its sha256. */
function writeTwin(csv: string, schema: TableSchema, name: string, target: string): string {
  const hash = createHash("sha256");
  const fd = openSync(target, "w");
  let pending = "[";
  const flush = () => {
    const bytes = Buffer.from(pending);
    hash.update(bytes);
    for (let done = 0; done < bytes.length; ) done += writeSync(fd, bytes, done);
    pending = "";
  };
  try {
    let count = 0;
    for (const row of readTable(csv, schema, name)) {
      pending += `${count++ ? "," : ""}\n${JSON.stringify(row)}`;
      if (pending.length > 1 << 16) flush();
    }
    pending += "\n]\n";
    flush();
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

const scriptSafe = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

export interface BuildOptions {
  out: string;
  base?: string;
  skipCheck?: boolean;
  /** Accept a crate that has no open licence yet. */
  draft?: boolean;
}

/** Returns the files written, or false when the crate fails validation. */
export async function buildCrate(dir: string, { out, base = "/", skipCheck, draft }: BuildOptions): Promise<string[] | false> {
  const loaded = loadCrate(dir);
  if (!skipCheck) {
    const report = validateCrate(loaded, { draft });
    if (!report.ok) {
      printReport(report);
      return false;
    }
    printWarnings(report);
  }
  const { crate: source, preprint } = loaded;
  const { manuscript } = loaded;
  // The paper's text is optional, but one that is there and cannot be read is never silently left out.
  const unread = loaded.issues.find((issue) =>
    (issue.file === "preprint.json" && preprint === undefined) || (issue.file === MANUSCRIPT && manuscript === undefined))?.file;
  if (!source || unread || !byId(source).get("./")) {
    for (const issue of loaded.issues) console.error(`error  ${formatIssue(issue)}`);
    throw new Error(`cannot build without a readable ro-crate-metadata.json${unread ? ` and ${unread}` : ""}`);
  }
  for (const issue of loaded.issues) warn(formatIssue(issue), "skipped");

  const outDir = resolve(out);
  assertSafeOut(loaded.dir, outDir);
  mkdirSync(outDir, { recursive: true });
  removePreviousBuild(outDir);

  const written: string[] = [];
  // Removing first means a link planted in the output folder is replaced, not written through.
  const target = (name: string) => {
    const path = join(outDir, name);
    mkdirSync(dirname(path), { recursive: true });
    rmSync(path, { force: true });
    written.push(name);
    return path;
  };
  const put = (name: string, content: string) => writeFileSync(target(name), content);

  for (const name of ["preprint.json", MANUSCRIPT, "PROMPT.md", "README.md"]) {
    if (lstatSync(join(loaded.dir, name), { throwIfNoEntry: false })?.isFile()) {
      copyFileSync(join(loaded.dir, name), target(name));
    }
  }
  const hashes: Record<string, string> = {};
  for (const file of [...loaded.data, ...loaded.graphs]) {
    copyFileSync(file.abs, target(file.path));
    hashes[file.path] = file.sha256;
  }

  const crate = structuredClone(source);
  const ids = byId(crate);
  const root = ids.get("./");
  const schemas: Schemas = {};
  const parquet: ParquetStats = {};
  const present = new Map(loaded.data.map((f) => [f.path, f]));
  // Only names found by listing data/ are ever turned into output paths.
  const readSchema = (table: string, needs: string[]): TableSchema => {
    if (needs.some((path) => !present.has(path))) throw new Error(`table "${table}" needs ${needs.join(" and ")}`);
    if (Object.hasOwn(schemas, table)) throw new Error(`there is more than one table "${table}"`);
    return (schemas[table] = JSON.parse(readFileSync(join(outDir, needs.at(-1)!), "utf8")));
  };
  for (const { tableName, schema } of externalTables(crate)) readSchema(tableName, [schema]);
  for (const { name: table, path, format } of localTables(crate)) {
    const schema = readSchema(table, [path, `data/${table}.schema.json`]);
    if (format === "parquet") {
      // Parquet is typed already, so it is served as it is, with no JSON twin.
      const { size, abs } = present.get(path)!;
      parquet[table] = { size, rows: parquetRowCount(abs, path) };
      continue;
    }
    const twin = `data/${table}.json`;
    hashes[twin] = writeTwin(join(outDir, path), schema, path, target(twin));
    ids.get(path)["quod:jsonPath"] = twin;
    if (!ids.has(twin)) {
      const entity = { "@id": twin, "@type": "File", name: `${table}.json`, encodingFormat: "application/json" };
      crate["@graph"].push(entity);
      ids.set(twin, entity);
    }
    const parts = refIds(root.hasPart);
    if (!parts.includes(twin)) root.hasPart.splice(parts.indexOf(path) + 1, 0, { "@id": twin });
  }
  for (const [path, entity] of ids) if (path.startsWith("data/") && hashes[path]) entity.sha256 = hashes[path];

  const croissant = compileCroissant(crate, schemas, hashes);
  put("ro-crate-metadata.json", `${JSON.stringify(crate, null, 2)}\n`);
  put("croissant.json", `${JSON.stringify(croissant, null, 2)}\n`);
  put("llms.txt", compileLlmsTxt(crate, schemas, manuscript, parquet));

  const input: PageInput = {
    crateDir: loaded.dir,
    crate,
    preprint: preprint ?? undefined,
    manuscript,
    promptMd: loaded.promptMd,
    headJsonLd: [scriptSafe(crate), scriptSafe(croissant)],
    basePath: base,
    makeOneUrl: "https://quod.bio",
  };
  rmSync(join(outDir, "index.html"), { force: true });
  // The viewer also copies figures and assets; record them so the next build can remove stale ones.
  if (typeof page.emitPageBundle === "function") written.push(...page.emitPageBundle(input, outDir).files);
  else emitFallbackPage(input, outDir);
  written.push("index.html");

  const files = [...new Set(written)].sort();
  writeFileSync(target(MANIFEST), `${JSON.stringify(files)}\n`);
  return files;
}

export function normalizeBase(base: string): string {
  if (!base.endsWith("/")) base += "/";
  return base.startsWith("/") || /^https?:\/\//.test(base) ? base : `/${base}`;
}

export async function build(dir: string, options: { out?: string; base?: string; "skip-check"?: boolean }): Promise<number> {
  const out = options.out ?? join(dir, "dist");
  const base = normalizeBase(options.base ?? "/");
  const files = await buildCrate(dir, { out, base, skipCheck: options["skip-check"] });
  if (!files) return 1;
  if (!styled()) {
    console.log(`built ${resolve(out)}`);
    return 0;
  }
  const bytes = files.reduce((sum, name) => sum + (lstatSync(join(out, name), { throwIfNoEntry: false })?.size ?? 0), 0);
  console.log(`${mark("ok")} built\n${fields([["output", resolve(out)], ["files", `${files.length} (${size(bytes)})`], ["base", base]])}`);
  return 0;
}
