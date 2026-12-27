import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { sha256File, type Issue } from "./csv.js";

export interface CrateFile { path: string; abs: string; sha256: string }
export interface LoadedCrate {
  dir: string;
  crate: any;
  preprint: any;
  /** Text of manuscript.md, if the crate has one. */
  manuscript?: string;
  promptMd?: string;
  readme?: string;
  data: CrateFile[];
  graphs: CrateFile[];
  issues: Issue[];
}

export const entities = (crate: any): any[] =>
  Array.isArray(crate?.["@graph"]) ? crate["@graph"].filter((e: any) => e && typeof e === "object") : [];

export const byId = (crate: any): Map<string, any> => new Map(entities(crate).map((e) => [e["@id"], e]));

/** `@id`s of a reference or a list of references. */
export const refIds = (value: unknown): string[] =>
  [value].flat().flatMap((ref: any) => (typeof ref?.["@id"] === "string" ? [ref["@id"]] : []));

/** A table's name from its CSV path, or undefined. */
export const tableStem = (path: string): string | undefined => /^data\/([^/]+)\.csv$/.exec(path)?.[1];

/**
 * Reads a crate folder. Problems are collected, not thrown. Symbolic links are never followed,
 * so building or serving a crate cannot pull in files from outside it.
 */
export function loadCrate(directory: string): LoadedCrate {
  const dir = resolve(directory);
  const issues: Issue[] = [];
  const problem = (file: string, message: string) => void issues.push({ file, message });

  const readFile = (name: string, required: boolean): string | undefined => {
    const path = join(dir, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) {
      if (required) problem(name, "file is missing");
      return undefined;
    }
    if (!stat.isFile()) return void problem(name, "must be a regular file, not a link or folder");
    return readFileSync(path, "utf8");
  };
  const readJson = (name: string, required = true): any => {
    const text = readFile(name, required);
    if (text === undefined) return undefined;
    try {
      return JSON.parse(text);
    } catch (error) {
      problem(name, `invalid JSON: ${(error as Error).message}`);
    }
  };
  const list = (folder: string): CrateFile[] => {
    const path = join(dir, folder);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return [];
    if (!stat.isDirectory()) {
      problem(folder, "must be a folder, not a link or file");
      return [];
    }
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => !entry.name.startsWith("."))
      .sort((a, b) => (a.name < b.name ? -1 : 1))
      .flatMap((entry) => {
        const name = `${folder}/${entry.name}`;
        if (!entry.isFile()) {
          problem(name, "must be a regular file, not a link or folder");
          return [];
        }
        const abs = join(path, entry.name);
        return [{ path: name, abs, sha256: sha256File(abs) }];
      });
  };

  if (!existsSync(dir)) problem(".", `no such folder: ${dir}`);
  return {
    dir,
    crate: readJson("ro-crate-metadata.json"),
    // Optional: a dataset-only Quod has none.
    preprint: readJson("preprint.json", false),
    manuscript: readFile("manuscript.md", false),
    promptMd: readFile("PROMPT.md", false),
    readme: readFile("README.md", false),
    data: list("data"),
    graphs: list("graphs"),
    issues,
  };
}
