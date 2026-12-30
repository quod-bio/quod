// `quod-bio init --from-dir` and `--from-doi`: a Quod made from real tables and preprint metadata.
// Everything is fetched, read and checked before the first file is written.
import { copyFileSync, lstatSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fetchPreprint, parseDoi, type Fetched } from "../core/biorxiv.js";
import { inferSchema, normalizeCsv } from "../core/infer.js";
import { checkCrate } from "../core/validate.js";
import { styled } from "../core/ui.js";
import { printReport } from "./check.js";
import { isSlug, json, printCreated, slugify, writeCrate, type Content, type InitOptions } from "./init.js";

const SOURCE_PLACEHOLDER = "https://example.org/replace-with-source-url";
const FINDING_PLACEHOLDER = "Replace this with one verified sentence stating the main finding.";
const LICENSES = {
  cc_by: { "@id": "https://creativecommons.org/licenses/by/4.0/", name: "CC BY 4.0" },
  cc0: { "@id": "https://creativecommons.org/publicdomain/zero/1.0/", name: "CC0 1.0" },
};

interface Imported { name: string; file: string; csv: string; schema: string }

const tableName = (file: string) =>
  file.slice(0, -".csv".length).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

/** Normalizes every CSV in `folder` into `staging` and infers its schema. */
function readTables(folder: string, staging: string): Imported[] {
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`--from-dir ${folder} is not a folder`);
  const entries = readdirSync(folder, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith(".") && /\.csv$/i.test(entry.name))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  const names = new Map<string, string>();
  for (const entry of entries) {
    if (!entry.isFile()) throw new Error(`${entry.name} must be a regular file, not a link or folder`);
    const name = tableName(entry.name);
    if (!name) throw new Error(`${entry.name}: rename it; a table name needs a letter or digit from a-z or 0-9`);
    const other = names.get(name);
    if (other) throw new Error(`${other} and ${entry.name} would both be the table "${name}"; rename one`);
    names.set(name, entry.name);
  }
  if (names.size === 0) throw new Error(`no .csv files in ${folder}`);
  return [...names].map(([name, file]) => {
    const csv = join(staging, `${name}.csv`);
    normalizeCsv(join(folder, file), csv, file);
    return { name, file, csv, schema: json(inferSchema(csv, file)) };
  });
}

/** Cut at a word so that a long title still gives a readable address. */
function titleSlug(title: string): string {
  const slug = slugify(title.normalize("NFKD").replace(/\p{M}/gu, ""));
  if (slug.length <= 60) return slug;
  const cut = slug.slice(0, 61);
  return cut.slice(0, cut.lastIndexOf("-") > 0 ? cut.lastIndexOf("-") : 60);
}

interface Metadata { slug: string; title: string; preprint: Fetched | undefined; tables: Imported[] }

function crateFiles({ slug, title, preprint, tables }: Metadata): Record<string, Content> {
  const license = LICENSES[preprint?.license ?? "cc_by"];
  const licenseRef = { "@id": license["@id"] };
  const authors = preprint?.authors ?? ["Author Name"];
  const preprintId = preprint && `https://doi.org/${preprint.doi}`;
  const names = authors.length > 10 ? `${authors.slice(0, 3).join(", ")} et al` : authors.join(", ");
  const parts = [
    ...(preprint ? ["preprint.json"] : []),
    "PROMPT.md",
    ...tables.flatMap(({ name }) => [`data/${name}.csv`, `data/${name}.schema.json`]),
  ];
  const crate = {
    "@context": ["https://w3id.org/ro/crate/1.3/context", { quod: "https://quod.bio/ns/v0.1#" }],
    "@graph": [
      {
        "@id": "ro-crate-metadata.json",
        "@type": "CreativeWork",
        conformsTo: { "@id": "https://w3id.org/ro/crate/1.3" },
        about: { "@id": "./" },
      },
      {
        "@id": "./",
        "@type": "Dataset",
        conformsTo: { "@id": "https://quod.bio/spec/v0.1" },
        name: title,
        description: preprint?.abstract ?? "Replace this with a description of the dataset: what was measured, how and why.",
        datePublished: preprint?.datePublished ?? new Date().toISOString().slice(0, 10),
        license: licenseRef,
        author: authors.map((_, i) => ({ "@id": `#author-${i + 1}` })),
        publisher: { "@id": "https://quod.bio" },
        ...(preprintId ? { isBasedOn: [{ "@id": preprintId }] } : {}),
        "quod:slug": slug,
        "quod:headlineFinding": FINDING_PLACEHOLDER,
        "quod:attribution": `${names.replace(/\.$/, "")}. ${title.replace(/\.$/, "")}. ${preprintId ? `${preprintId} ` : ""}(${license.name}).`,
        "quod:curationNotes": [
          ...(preprint
            ? [`Title, authors, abstract, date, version and licence imported from ${preprint.server} by quod-bio init --from-doi. The rest of the paper's text is not included.`]
            : ["Created by quod-bio init --from-dir: the description, authors and licence are placeholders."]),
          ...(tables.length
            ? ["Column types and keys were inferred from the values; column descriptions, units and quod:sources are placeholders to replace."]
            : []),
          "The headline finding is a placeholder to replace.",
        ],
        hasPart: parts.map((id) => ({ "@id": id })),
      },
      { "@id": "https://quod.bio", "@type": "Organization", name: "Quod" },
      ...authors.map((name, i) => ({ "@id": `#author-${i + 1}`, "@type": "Person", name })),
      ...(preprintId ? [{ "@id": preprintId, "@type": "ScholarlyArticle", name: title, license: licenseRef }] : []),
      { "@id": license["@id"], "@type": "CreativeWork", name: license.name },
      { "@id": "https://quod.bio/spec/v0.1", "@type": ["CreativeWork", "Profile"], name: "Quod Profile v0.1" },
      ...(preprint ? [{ "@id": "preprint.json", "@type": "File", name: "Preprint text and metadata", encodingFormat: "application/json" }] : []),
      { "@id": "PROMPT.md", "@type": "File", name: "AI assistant starter prompt", encodingFormat: "text/markdown" },
      ...tables.flatMap(({ name, file }) => [
        {
          "@id": `data/${name}.csv`,
          "@type": "File",
          name: `${name}.csv`,
          encodingFormat: "text/csv",
          conformsTo: { "@id": `data/${name}.schema.json` },
          "quod:tableName": name,
          "quod:sources": [{ url: SOURCE_PLACEHOLDER, path: file, cells: "PLACEHOLDER: replace url with where this table comes from" }],
        },
        { "@id": `data/${name}.schema.json`, "@type": "File", name: `${name}.schema.json`, encodingFormat: "application/schema+json" },
      ]),
    ],
  };
  const from = [preprint ? "`preprint.json`" : "", tables.length ? "the tables in `data/`" : ""].filter(Boolean).join(" and ");
  return {
    "ro-crate-metadata.json": json(crate),
    ...(preprint
      ? {
          "preprint.json": json({
            schema: "quod-preprint/1",
            doi: preprint.doi,
            version: preprint.version,
            title,
            authors,
            datePublished: preprint.datePublished,
            license: preprint.license,
            abstract: preprint.abstract,
            sections: [{ id: "abstract", heading: "Abstract", level: 1, paragraphs: [preprint.abstract] }],
          }),
        }
      : {}),
    "README.md": `# ${title}\n\nA [Quod](https://quod.bio).\n\n\`\`\`sh\nnpx quod-bio check\nnpx quod-bio dev\n\`\`\`\n`,
    "PROMPT.md": `You are helping a reader explore the ${preprint ? "paper" : "dataset"} "${title}".\n\nAnswer from ${from}. Cite the table and row you used, and say when the data does not answer a question.\n`,
    ...Object.fromEntries(tables.flatMap(({ name, csv, schema }) => [
      [`data/${name}.csv`, { copy: csv }],
      [`data/${name}.schema.json`, schema],
    ])),
    ".gitattributes": "* text=auto eol=lf\n",
    ".gitignore": "dist/\n",
  };
}

export async function initImport(directory: string, options: InitOptions): Promise<number> {
  const { slug, title, doi, force } = options;
  if (doi !== undefined) throw new Error("--doi cannot be used with --from-dir or --from-doi; pass the DOI to --from-doi");
  if (title !== undefined && options["from-doi"] !== undefined) throw new Error("--title cannot be used with --from-doi: the preprint's title is used");
  if (title !== undefined && !title.trim()) throw new Error("--title must not be empty");
  if (slug !== undefined && !isSlug(slug)) throw new Error(`invalid --slug "${slug}": use a-z, 0-9 and single hyphens`);
  const dir = resolve(directory);
  if (lstatSync(join(dir, "data"), { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`refusing to write into ${join(dir, "data")}: it is a symbolic link`);
  }

  const staging = mkdtempSync(join(tmpdir(), "quod-init-"));
  let written: string[];
  try {
    const tables = options["from-dir"] === undefined ? [] : readTables(resolve(options["from-dir"]), staging);
    const preprint = options["from-doi"] === undefined ? undefined : await fetchPreprint(parseDoi(options["from-doi"]));
    const name = preprint?.title ?? title ?? "Untitled Quod";
    const files = crateFiles({
      slug: slug ?? ((preprint && titleSlug(preprint.title)) || slugify(basename(dir)) || "my-quod"),
      title: name,
      preprint,
      tables,
    });
    const result = writeCrate(dir, files, force, (source, target) => copyFileSync(source, target));
    if (!result) return 1;
    written = result;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }

  if (!styled()) console.log(`Created a Quod in ${dir}`);
  // Files that were already there can stop the new crate from validating, so say so now.
  const report = checkCrate(dir);
  if (!report.ok) {
    printReport(report);
    return 1;
  }
  const note = "Replace the placeholders in ro-crate-metadata.json and the table schemas.";
  if (styled()) printCreated("a Quod", dir, written, [note]);
  else console.log(`${note}\nNext: quod-bio check, then quod-bio dev`);
  return 0;
}
