import type { Graph, Overview, Preprint, Table } from "./types.js";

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

type Input = { preprint?: Preprint; manuscript?: { abstract?: string }; dataset: Overview; tables: Table[]; graphs: Graph[]; promptMd?: string };

export function buildPrompt({ preprint, manuscript, dataset, tables, graphs, promptMd = "" }: Input): { prompt: string; chat: ChatText } {
  const values: Record<string, string> = {
    title: preprint?.title ?? dataset.name,
    authors: (preprint?.authors ?? dataset.authors).join(", "),
    ...(preprint ? { doi: preprint.doi } : {}),
    abstract: preprint?.abstract ?? manuscript?.abstract ?? dataset.description,
    tables: tables.map(({ name, file, rows, schema }) => `- ${name} (${rows} rows): ${PAGE_URL}${file.path}\n  Columns: ${
      schema.fields.map((field) => (field.unit ? `${field.name} (${field.unit})` : field.name)).join(", ")}`).join("\n"),
  };
  const paper = [
    `I want to discuss this ${preprint || manuscript ? "paper" : "dataset"} with you.`,
    "",
    `Title: ${values.title}`,
    `Authors: ${values.authors}`,
    ...(preprint ? [`DOI: https://doi.org/${values.doi}`] : []),
    `Page: ${PAGE_URL}`,
    `Metadata (RO-Crate): ${PAGE_URL}ro-crate-metadata.json`,
    ...(manuscript ? [`Full text (Markdown): ${PAGE_URL}manuscript.md`] : []),
    "",
    preprint || manuscript?.abstract ? "Abstract (the authors' own text):" : "Description:",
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
  const [ask, sources] = preprint || manuscript
    ? ["what the paper found and how strong the evidence is", "the paper or its tables"]
    : ["what the data holds and what it can and cannot show", "its tables"];
  const after = `\n\nThe metadata file lists every table and its columns. Start with a plain account of ${ask}, then take my questions. Do not invent values that are not in ${sources}.`;
  return { prompt, chat: { before: paper, abstract: values.abstract, after } };
}
