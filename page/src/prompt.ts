import type { Graph, Preprint, Table } from "./types.js";

/** Where the page is served is only known in the browser, which fills this in. */
export const PAGE_URL = "{{page_url}}";

/** `query` is the parameter that prefills a chat; without one the reader pastes the copied prompt. */
export const CHAT_LINKS = [
  { name: "Claude", url: "https://claude.ai/new", query: "q" },
  { name: "Codex", url: "https://chatgpt.com/", query: "q" },
  { name: "Gemini", url: "https://gemini.google.com/app", query: null },
];

/** The shorter prompt sent in a chat URL. The browser trims `abstract` to keep the URL within limits. */
export type ChatText = { before: string; abstract: string; after: string };

type Input = { preprint: Preprint; tables: Table[]; graphs: Graph[]; promptMd?: string };

export function buildPrompt({ preprint, tables, graphs, promptMd = "" }: Input): { prompt: string; chat: ChatText } {
  const values: Record<string, string> = {
    title: preprint.title,
    authors: preprint.authors.join(", "),
    doi: preprint.doi,
    abstract: preprint.abstract,
    tables: tables.map(({ name, csv, rows, schema }) => `- ${name} (${rows} rows): ${PAGE_URL}${csv.path}\n  Columns: ${
      schema.fields.map((field) => (field.unit ? `${field.name} (${field.unit})` : field.name)).join(", ")}`).join("\n"),
  };
  const paper = [
    "I want to discuss this paper with you.",
    "",
    `Title: ${values.title}`,
    `Authors: ${values.authors}`,
    `DOI: https://doi.org/${values.doi}`,
    `Page: ${PAGE_URL}`,
    `Metadata (RO-Crate): ${PAGE_URL}ro-crate-metadata.json`,
    "",
    "Abstract (the authors' own text):",
    "",
  ].join("\n");
  const figures = graphs.map(({ title, caption, source }) => `- ${title} (${source}). ${caption}`);
  // PROMPT.md may place these values itself; any other {{placeholder}} is left as written.
  const starter = promptMd.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, name) => (Object.hasOwn(values, name) ? values[name] : whole)).trim();
  const prompt = [
    `${paper}${values.abstract}`,
    ...(values.tables ? [`Tables:\n${values.tables}`] : []),
    ...(figures.length ? [`Interactive graphs on the page:\n${figures.join("\n")}`] : []),
    ...(starter ? ["---", starter] : []),
  ].join("\n\n");
  const after = "\n\nThe metadata file lists every table and its columns. Start with a plain account of what the paper found and how strong the evidence is, then take my questions. Do not invent values that are not in the paper or its tables.";
  return { prompt, chat: { before: paper, abstract: values.abstract, after } };
}
