import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";

import { fail, mark, paint, styled } from "../core/ui.js";
import { initImport } from "./init-import.js";

export interface InitOptions {
  slug?: string;
  title?: string;
  doi?: string;
  force?: boolean;
  "from-dir"?: string;
  "from-doi"?: string;
}

export const slugify = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
export const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
export const isSlug = (text: string) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(text);

/** A file's text, or the path of one to copy. */
export type Content = string | { copy: string };

/** Writes the files of a new crate. Returns those written, or false, having written nothing, if one is already there. */
export function writeCrate(
  dir: string,
  files: Record<string, Content>,
  force: boolean | undefined,
  copy: (source: string, target: string) => void = copyFileSync,
): string[] | false {
  // An existing repository's own README and git files are kept, not treated as a clash.
  const optional = new Set(["README.md", ".gitattributes", ".gitignore"]);
  const clashes = Object.keys(files).filter((name) => !optional.has(name) && existsSync(join(dir, name)));
  if (clashes.length > 0 && !force) {
    fail(`Not overwriting ${clashes.join(", ")} in ${dir}. Use --force to replace them.`);
    return false;
  }
  const written: string[] = [];
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, name);
    if (optional.has(name) && existsSync(path) && !(force && name === "README.md")) continue;
    mkdirSync(dirname(path), { recursive: true });
    rmSync(path, { force: true });
    if (typeof content === "string") writeFileSync(path, content);
    else copy(content.copy, path);
    written.push(name);
  }
  return written;
}

/** The terminal summary of a new crate: what was written and what to run next. */
export function printCreated(what: string, dir: string, written: string[], notes: string[] = []): void {
  const folder = relative(process.cwd(), dir);
  const cd = folder ? [`cd ${/^[\w./\\:-]+$/.test(folder) ? folder : `"${folder}"`}`] : [];
  console.log(
    [
      `${mark("ok")} Created ${what} in ${paint("bold", dir)}`,
      ...written.map((name) => `  ${paint("dim", "+")} ${name}`),
      "",
      "Next steps",
      ...notes.map((note) => `  ${note}`),
      ...[...cd, "quod-bio check", "quod-bio dev"].map((step) => `  ${paint("lime", step)}`),
    ].join("\n"),
  );
}

const GRAPH = {
  id: "overview",
  title: "Example measurements by group",
  subtitle: "Mean value per sample group. Replace this starter graph with a figure from your paper.",
  caption: "Placeholder data: two groups of three samples each. Bars show the group mean of the measurements in data/example.csv.",
  source: "Table 1 (example)",
  kind: "svg",
  inputs: { tables: ["example"], files: [] as string[] },
};

const graphModule = () => `export const meta = ${JSON.stringify(GRAPH, null, 2)};

export default async function render({ root, data, theme, width, height, compact, embed, kit, onExportReady }) {
  const T = theme.tokens;
  const rows = data.tables.example;
  const groups = [...new Set(rows.map((r) => r.group))];
  const state = { measure: 'mean' };

  const wrap = document.createElement('div');
  Object.assign(wrap.style, { width: width + 'px', height: height + 'px', overflow: 'hidden', fontFamily: T.font });
  root.appendChild(wrap);
  const bar = embed ? null : kit.ui.controlBar(wrap, { hint: 'Switch between the mean and the largest value.', compact });
  const picker = bar && kit.ui.segmented(bar.controlsEl, {
    label: 'Measure',
    options: [{ value: 'mean', label: 'Mean' }, { value: 'max', label: 'Maximum' }],
    value: state.measure,
    onChange: (value) => { state.measure = value; draw(); },
  });
  const svg = kit.svg('svg', { role: 'img', 'aria-label': meta.title });
  wrap.appendChild(svg);
  const add = (tag, attrs, text) => svg.appendChild(kit.svg(tag, attrs, text));

  function draw() {
    const h = height - (bar ? bar.el.offsetHeight : 0);
    for (const [k, v] of Object.entries({ width, height: h, viewBox: '0 0 ' + width + ' ' + h })) svg.setAttribute(k, v);
    svg.replaceChildren();
    const summary = groups.map((group) => {
      const values = rows.filter((r) => r.group === group && r.value !== null).map((r) => r.value);
      const mean = values.reduce((a, b) => a + b, 0) / values.length;
      return { group, value: state.measure === 'mean' ? mean : Math.max(...values) };
    });
    const top = Math.max(...summary.map((s) => s.value), 1);
    const row = Math.min(56, (h - 16) / summary.length);
    const left = 96;
    summary.forEach((s, i) => {
      const y = 8 + i * row;
      const w = Math.max(0, (s.value / top) * (width - left - 72));
      add('text', { x: 8, y: y + row / 2 + 4, fill: T.ink, 'font-size': 13 }, s.group);
      add('rect', { x: left, y: y + 6, width: w, height: Math.max(4, row - 12), fill: theme.categorical[i % 4] });
      add('text', { x: left + w + 8, y: y + row / 2 + 4, fill: T.muted, 'font-size': 13 }, s.value.toFixed(2));
    });
  }

  draw();
  onExportReady({ kind: 'svg', element: svg });

  return {
    reset() { state.measure = 'mean'; picker?.setValue('mean'); draw(); },
    destroy() { wrap.remove(); },
  };
}
`;

function template({ slug, title, doi, date }: { slug: string; title: string; doi: string; date: string }) {
  const license = { "@id": "https://creativecommons.org/licenses/by/4.0/" };
  const preprintId = `https://doi.org/${doi}`;
  const finding = "Replace this with one verified sentence stating the main finding of your paper.";
  const abstract = "Replace this with the abstract, verbatim from your preprint.";
  const parts = ["preprint.json", "PROMPT.md", "data/example.csv", "data/example.schema.json", "graphs/overview.js"];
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
        description: abstract,
        datePublished: date,
        license,
        author: [{ "@id": "#author" }],
        publisher: { "@id": "https://quod.bio" },
        isBasedOn: [{ "@id": preprintId }],
        "quod:slug": slug,
        "quod:headlineFinding": finding,
        "quod:attribution": `Author Name. ${title}. ${preprintId} (CC BY 4.0).`,
        "quod:curationNotes": ["Starter crate from `quod-bio init`: every value is a placeholder."],
        hasPart: parts.map((id) => ({ "@id": id })),
      },
      { "@id": "https://quod.bio", "@type": "Organization", name: "Quod" },
      { "@id": "#author", "@type": "Person", name: "Author Name" },
      { "@id": preprintId, "@type": "ScholarlyArticle", name: title, license },
      { "@id": license["@id"], "@type": "CreativeWork", name: "CC BY 4.0" },
      { "@id": "https://quod.bio/spec/v0.1", "@type": ["CreativeWork", "Profile"], name: "Quod Profile v0.1" },
      { "@id": "preprint.json", "@type": "File", name: "Preprint text and metadata", encodingFormat: "application/json" },
      { "@id": "PROMPT.md", "@type": "File", name: "AI assistant starter prompt", encodingFormat: "text/markdown" },
      {
        "@id": "data/example.csv",
        "@type": "File",
        name: "example.csv",
        encodingFormat: "text/csv",
        conformsTo: { "@id": "data/example.schema.json" },
        "quod:tableName": "example",
        "quod:sources": [{ url: preprintId, path: "example.csv", cells: "all rows (placeholder)" }],
      },
      { "@id": "data/example.schema.json", "@type": "File", name: "example.schema.json", encodingFormat: "application/schema+json" },
      {
        "@id": "graphs/overview.js",
        "@type": ["File", "SoftwareSourceCode"],
        name: GRAPH.title,
        encodingFormat: "text/javascript",
        "quod:subtitle": GRAPH.subtitle,
        "quod:caption": GRAPH.caption,
        "quod:sourceFigure": GRAPH.source,
        "quod:kind": GRAPH.kind,
        "quod:inputs": GRAPH.inputs,
      },
    ],
  };
  const preprint = {
    schema: "quod-preprint/1",
    doi,
    version: "1",
    title,
    authors: ["Author Name"],
    datePublished: date,
    license: "cc_by",
    abstract,
    sections: [{ id: "results", heading: "Results", level: 1, paragraphs: ["Replace this with your text."] }],
  };
  const schema = {
    missingValues: ["", "NA"],
    primaryKey: "sample",
    fields: [
      { name: "sample", type: "string", description: "Sample identifier." },
      { name: "group", type: "string", description: "Sample group." },
      { name: "value", type: "number", description: "Measured value.", unit: "arbitrary units" },
    ],
  };
  return {
    "ro-crate-metadata.json": json(crate),
    "preprint.json": json(preprint),
    "README.md": `# ${title}\n\nA [Quod](https://quod.bio): one paper and its data.\n\n\`\`\`sh\nnpx quod-bio check\nnpx quod-bio dev\n\`\`\`\n`,
    "PROMPT.md": `You are helping a reader explore the paper "${title}".\n\nAnswer from \`preprint.json\` and the tables in \`data/\`. Cite the table and row you used, and say when the data does not answer a question.\n`,
    "data/example.csv": "sample,group,value\ns1,control,1.2\ns2,control,1.4\ns3,control,NA\ns4,treated,2.1\ns5,treated,2.6\ns6,treated,2.4\n",
    "data/example.schema.json": json(schema),
    "graphs/overview.js": graphModule(),
    ".gitattributes": "* text=auto eol=lf\n",
    ".gitignore": "dist/\n",
  };
}

export function init(directory: string, options: InitOptions): number | Promise<number> {
  if (options["from-dir"] !== undefined || options["from-doi"] !== undefined) return initImport(directory, options);
  const { slug, title, doi, force } = options;
  const dir = resolve(directory);
  const finalSlug = slug ?? (slugify(basename(dir)) || "my-quod");
  if (!isSlug(finalSlug)) throw new Error(`invalid --slug "${slug}": use a-z, 0-9 and single hyphens`);
  const finalDoi = (doi ?? "10.5555/example").replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:)/i, "");
  if (!/^10\.\d{4,9}\/\S+$/.test(finalDoi)) throw new Error(`invalid --doi "${doi}": expected something like 10.1101/2026.01.01.000000`);
  if (title !== undefined && !title.trim()) throw new Error("--title must not be empty");

  const files = template({ slug: finalSlug, title: title ?? "Untitled Quod", doi: finalDoi, date: new Date().toISOString().slice(0, 10) });
  const written = writeCrate(dir, files, force);
  if (!written) return 1;
  if (styled()) printCreated("a starter Quod", dir, written);
  else console.log(`Created a starter Quod in ${dir}\nNext: quod-bio check, then quod-bio dev`);
  return 0;
}
