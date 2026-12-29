import { writeFileSync } from "node:fs";
import { join } from "node:path";

export interface PageInput {
  crateDir: string;
  crate: any;
  /** Data rows by table name, for the JSON twins the build has just written. */
  rowCounts?: Record<string, number>;
  /** Absent in a crate without preprint.json. */
  preprint?: any;
  /** Text of manuscript.md, if the crate has one. */
  manuscript?: string;
  promptMd: string | undefined;
  /** JSON-LD strings, already safe to place inside a script element. */
  headJsonLd: string[];
  basePath: string;
  makeOneUrl: string;
}

const escapeHtml = (text: unknown) =>
  String(text ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Minimal static page, used until page/src/compile.ts provides the full viewer. */
export function emitFallbackPage({ crate, preprint, headJsonLd, basePath }: PageInput, outDir: string): void {
  const root = crate["@graph"].find((e: any) => e["@id"] === "./");
  const files: string[] = root.hasPart.map((ref: any) => ref["@id"]).filter((id: string) => id.startsWith("data/"));
  const html = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    ...(basePath === "/" ? [] : [`<base href="${escapeHtml(basePath)}">`]),
    `<title>${escapeHtml(root.name)}</title>`,
    `<meta name="description" content="${escapeHtml(root["quod:headlineFinding"])}">`,
    '<link rel="describedby" href="ro-crate-metadata.json">',
    '<link rel="alternate" type="text/markdown" href="llms.txt">',
    ...headJsonLd.map((json) => `<script type="application/ld+json">${json}</script>`),
    "</head>",
    "<body>",
    `<h1>${escapeHtml(root.name)}</h1>`,
    `<p><strong>${escapeHtml(root["quod:headlineFinding"])}</strong></p>`,
    `<p>${escapeHtml(preprint?.abstract ?? root.description)}</p>`,
    "<h2>Data</h2>",
    "<ul>",
    ...files.map((id) => `<li><a href="${escapeHtml(id)}">${escapeHtml(id)}</a></li>`),
    "</ul>",
    `<p>${escapeHtml(root["quod:attribution"])}</p>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
  writeFileSync(join(outDir, "index.html"), html);
}
