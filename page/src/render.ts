import { externalFormat, type TableFormat } from "../../cli/src/core/crate.js";
import type { TableSchema } from "../../cli/src/core/csv.js";
import { ABSTRACT, arrange, findSection, type Layout, preprintSections, type TopSection } from "../../cli/src/core/layout.js";
import { Anchors, type Manuscript } from "../../cli/src/core/manuscript.js";
import { httpUrl, html, linkUrl, type Markup, raw, scriptJson } from "./html.js";
import { faviconUrl, icon, quodMark } from "./icons.js";
import { renderManuscript } from "./manuscript.js";
import { CHAT_LINKS, type ChatText } from "./prompt.js";
import { contentsAside, type NavItem, type NavLink, type TocEntry, type TocGroup } from "./toc.js";
import type { DataFile, ExternalTable, FullDataFile, Graph, Overview, Preprint, Section, Table } from "./types.js";

/**
 * The whole Quod as one .zip, which the host makes and serves: where it is, or that it is over the host's limit.
 * Sizes are in bytes.
 */
export type DownloadQuod =
  | { url: string; size?: number; filename?: string }
  | { tooLarge: true; size?: number; limit?: number };

/** A copied file. The pixel size of an image keeps its place on the page until it loads. */
export type Asset = { path: string; size: number; width?: number; height?: number };

export type PageModel = {
  slug: string;
  description: string;
  attribution: string;
  licenseUrl: string;
  canonicalUrl: string | null;
  baseHref: string | null;
  makeOneUrl: string;
  /** Absent where no server makes a .zip: the page then offers none. */
  downloadQuod?: DownloadQuod;
  headJsonLd: unknown[];
  /** Absent in a crate without preprint.json: the page then has an overview header in its place. */
  preprint?: Preprint;
  /** manuscript.md, parsed. A crate has this or a preprint, never both. */
  manuscript?: Manuscript;
  /** From preprint.json, or from the root dataset's `identifier`. */
  doi?: string;
  affiliations: string[];
  dataset: Overview;
  /** Paper figures and supplementary files that were copied into the site, by their preprint.json path. */
  assets: Map<string, Asset>;
  graphs: Graph[];
  tables: Table[];
  files: DataFile[];
  /** Full datasets hosted elsewhere, without a schema here. */
  fullData: FullDataFile[];
  /** Those with one. Graphs cannot read them; the Data section says what they hold and how to load them. */
  external: ExternalTable[];
  /** The author's `quod:layout`, if any. Names it does not find are ignored. */
  layout?: Layout;
  prompt: string;
  chat: ChatText;
};

const LICENSE_NAMES = { cc_by: "CC BY 4.0", cc0: "CC0 1.0" };

/**
 * Whether Data comes before the paper: the author's `focus` is the data, or the figures and some are not in the
 * text. Without a paper there is only Data, under the overview.
 */
function dataFirst({ preprint, manuscript, layout, graphs }: PageModel): boolean {
  if (!preprint && !manuscript) return false;
  return layout?.focus === "data" || (layout?.focus === "figures" && graphs.some(({ id }) => !inText(manuscript).has(id)));
}

/** The graphs that manuscript.md places in its text. */
const inText = (manuscript?: Manuscript) => new Set((manuscript?.figures ?? []).map(({ graph }) => graph));

const findGraph = (graphs: Graph[], wanted: string) => graphs.find(({ id }) => id === wanted);

/** Headings of end matter, listed under the collapsible group of the contents. */
const END_MATTER = /^(funding|acknowledge?ments?|(declarations? of )?(conflicts?|competing|interests?)\b|author(s['’]?)? (contributions?|information|details)|credit\b|(data|code|materials?|software|resource)\b.*\bavailability|availability\b|ethic|abbreviations|foot ?notes|(electronic )?supplement|supporting information|(figures?|tables?)( and (figures?|tables?))? (legends?|captions?)|extended data)/i;

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export function fileSize(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) { value /= 1000; unit += 1; }
  return `${unit === 0 || value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

export function citation({ authors, datePublished, title, version, doi }: Preprint): string {
  const names = authors.length > 10 ? `${authors.slice(0, 3).join(", ")} et al.` : authors.join(", ");
  const stop = /[.?!]$/.test(title) ? "" : ".";
  return `${names} (${datePublished.slice(0, 4)}). ${title}${stop} Preprint, version ${version}. https://doi.org/${doi}`;
}

const external = (href: string, content: Markup | string, className = "") => html`<a class="${className}" href="${href}" target="_blank" rel="noopener noreferrer">${content}</a>`;

const copyButton = (target: string, label: string, className: string, iconOnly = false) => html`
<button type="button" class="${className} q-js" data-copy="${target}"${iconOnly ? html` aria-label="${label}" title="${label}"` : null}>${iconOnly
    ? html`${icon("copy")}${icon("done")}`
    : html`<span class="q-swap"><span>${icon("copy", 20)}${label}</span><span class="q-swap__done" aria-hidden="true">${icon("done", 20)}Copied</span></span>`}</button>`;

/** An image of the paper. With its size known, the text below it does not move when it loads. */
const image = ({ path, width, height }: Asset, alt: string) => html`<img src="${path}" alt="${alt}"${width && height ? html` width="${width}" height="${height}"` : null} loading="lazy" decoding="async">`;

/** The authors' text as written, with bare web addresses made clickable. */
function prose(text: string): (Markup | string)[] {
  return text.split(/(https?:\/\/[^\s<>"]*[^\s<>"().,;:!?'’”\]])/).map((part, i) => (i % 2 ? external(part, part) : part));
}

// ---------- Preprint ----------

/** A top-level part of the article with its entries in the contents tree, so that both move together. */
type Part = TopSection & { group: TocGroup; markup: Markup[]; contents: TocEntry[] };

function preprintBody({ assets, layout }: PageModel, preprint: Preprint): { article: Markup[]; contents: TocEntry[] } {
  const anchors = new Anchors();
  let contents: TocEntry[] = [];

  /** Parts are made in the order of the text, whatever order they are shown in, so anchors never change. */
  const part = (name: TopSection, group: TocGroup, make: () => Markup[]): Part => {
    contents = [];
    const markup = make();
    return { ...name, group, markup, contents };
  };

  const heading = (id: string, text: string, level: number) => {
    const tag = raw(`h${Math.min(6, level + 1)}`);
    return html`<${tag} class="q-pre__h" id="${id}">${text}</${tag}>`;
  };
  const entry = (id: string, label: string, level: number, group: TocGroup) => {
    if (level <= 3) contents.push({ kind: "section", id, label, level, group });
  };
  const block = (title: string, group: TocGroup, content: () => Markup | Markup[]) => part({ slug: "", title }, group, () => {
    const body = content();
    const id = anchors.add(title);
    entry(id, title, 1, group);
    return [html`<section class="q-pre__sec">${heading(id, title, 1)}${body}</section>`];
  });
  const paragraphs = (texts: string[]) => texts.map((text) => html`<p>${prose(text)}</p>`);
  const section = (node: Section, parentLevel: number, group: TocGroup): Markup => {
    const level = node.level ?? parentLevel + 1;
    const id = anchors.add(node.id);
    entry(id, node.heading, level, group);
    return html`<section class="q-pre__sec" data-level="${Math.min(level, 3)}">${heading(id, node.heading, level)}${paragraphs(node.paragraphs)}${
      (node.subsections ?? []).map((child) => section(child, level, group))}</section>`;
  };
  const isEnd = (node: Section) => END_MATTER.test(node.heading.trim());

  const { ownAbstract, sections } = preprintSections(preprint);
  const abstract = ownAbstract ? undefined : { ...block(ABSTRACT.title, "main", () => paragraphs([preprint.abstract])), ...ABSTRACT };

  const lastMain = sections.map(({ nodes }) => isEnd(nodes[0]!)).lastIndexOf(false);
  const figureBlock = () => (preprint.figures?.length ? block("Figures", "main", () => preprint.figures!.map(({ label, caption, path }, i) => {
      const file = assets.get(path);
      contents.push({ kind: "figure", id: `fig-${i + 1}`, label });
      return html`<figure class="q-pre__fig" id="fig-${i + 1}">${file ? html`<a class="q-pre__img" href="${file.path}" target="_blank" rel="noopener" title="Open the full figure">${image(file, label)}</a>` : null}
<figcaption><strong>${label}</strong> ${prose(caption)}</figcaption></figure>`;
    })) : undefined);
  let figures = lastMain < 0 ? figureBlock() : undefined;
  const parts = sections.map(({ slug, title, nodes }, i) => {
    const group = isEnd(nodes[0]!) ? "end" : "main";
    const made = part({ slug, title }, group, () => nodes.map((node) => section(node, 0, group)));
    if (i === lastMain) figures = figureBlock();
    return made;
  });

  const listed = layout?.sections ?? [];
  const named = (item: Part) => listed.some((name) => findSection(abstract ? [...parts, abstract] : parts, name) === item);
  const shown = arrange(abstract && named(abstract) ? [abstract, ...parts] : parts, listed, findSection);
  // End matter that the author puts among the main sections is listed with them in the contents.
  const last = shown.map(({ group }) => group).lastIndexOf("main");
  for (const item of shown.slice(0, Math.max(last, 0))) {
    if (item.group === "end" && named(item)) for (const line of item.contents) if (line.kind === "section") line.group = "main";
  }
  const all = [
    ...(abstract && !shown.includes(abstract) ? [abstract] : []),
    ...shown.slice(0, last + 1),
    ...(figures ? [figures] : []),
    ...shown.slice(last + 1),
  ];

  if (preprint.supplementary?.length) {
    all.push(block("Supplementary files", "end", () => html`<ul class="q-pre__rows">${preprint.supplementary!.map(({ label, caption, path }) => {
      const file = path ? assets.get(path) : undefined;
      return html`<li><strong>${label}</strong>${caption ? html` ${prose(caption)}` : null}${file ? html` <a class="q-file" href="${file.path}" download>${icon("download")}Download (${fileSize(file.size)})</a>` : null}</li>`;
    })}</ul>`));
  }
  if (preprint.references?.length) {
    all.push(block("References", "references", () => html`<ol class="q-pre__rows q-pre__refs">${preprint.references!.map(({ text, doi, url }) => {
      const href = doi ? `https://doi.org/${doi.replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/i, "")}` : httpUrl(url);
      return html`<li>${prose(text)}${href && !text.includes(href) ? html` ${external(href, html`${doi ? "DOI" : "Link"}${icon("open")}`, "q-file")}` : null}</li>`;
    })}</ol>`));
  }
  return { article: all.flatMap(({ markup }) => markup), contents: all.flatMap((item) => item.contents) };
}

const columnList = ({ fields }: TableSchema) => fields.map(({ name, unit }) => (unit ? `${name} (${unit})` : name)).join(", ");

/**
 * What a reader without JavaScript (curl, a crawler, an LLM) needs and the rest of the page does not say:
 * the headline finding, a short inventory of the tables with their schemas, and the machine-readable files.
 * The abstract is here only when the authors' own "Abstract" section stands in for preprint.json's in the
 * article. page.js removes the whole block, and CSS hides it before then. Without a preprint the
 * overview header already states the finding.
 */
function staticSummary({ preprint, manuscript, description, tables, external: remote }: PageModel): Markup {
  const ownAbstract = preprint?.sections.some((node) => /^abstract$/i.test(node.heading.trim()));
  return html`
<div id="quod-static" class="q-static">
  ${preprint || manuscript ? html`<p><strong>${description}</strong></p>` : null}
  ${preprint && ownAbstract ? html`<section><h2>Abstract</h2><p>${preprint.abstract}</p></section>` : null}
  ${tables.length ? html`<section><h2>Tables</h2>
  ${tables.map(({ name, description: about, format, file, schemaPath, schema }) => html`<section><h3>${name}</h3>
    ${about ? html`<p>${about}</p>` : null}
    <p>Columns: ${columnList(schema)}</p>
    <p><a href="${file.path}">${name}.${format}</a> · <a href="${schemaPath}">${name}.schema.json</a></p>
  </section>`)}
  </section>` : null}
  ${remote.length ? html`<section><h2>External tables</h2>
  ${remote.map(({ tableName, url, schemaPath, columns }) => html`<section><h3>${tableName}</h3>
    <p>Columns: ${columnList(columns)}</p>
    <p><a href="${url}">${url}</a> · <a href="${schemaPath}">${tableName}.schema.json</a></p>
  </section>`)}
  </section>` : null}
  <p>Machine-readable: <a href="ro-crate-metadata.json">ro-crate-metadata.json</a> · <a href="croissant.json">croissant.json</a> · <a href="llms.txt">llms.txt</a></p>
</div>`;
}

/** Filled in by page.js where a host describes other versions of this Quod; empty on a self-hosted copy. */
const hostSlot = html`<div class="q-host q-js" data-quod-host hidden></div>`;

const finding = (text: string) => html`<p class="q-finding"><span class="q-finding__label q-label">Headline finding</span> ${text}</p>`;

const affiliationLine = ({ affiliations }: PageModel) =>
  affiliations.length ? html`<p class="q-pre__affiliations">${affiliations.join(" · ")}</p>` : null;

/** Published, DOI, licence and what is inside, as a ruled strip. `figures` is where the figures start. */
function facts({ preprint, dataset, licenseUrl, doi, tables, external: remote, graphs }: PageModel, figures: string): Markup {
  const date = preprint?.datePublished ?? dataset.datePublished;
  const fact = (label: string, value: Markup | string) => html`<div><dt>${label}</dt><dd class="q-mono">${value}</dd></div>`;
  const all = tables.length + remote.length;
  return html`
    <dl class="q-pre__facts">
      ${fact("Published", html`<time datetime="${date}">${date}</time>${preprint ? ` · version ${preprint.version}` : null}`)}
      ${doi ? fact("DOI", external(`https://doi.org/${doi}`, html`<span id="paper-doi">${doi}</span>`)) : null}
      ${fact("Licence", external(licenseUrl, preprint ? LICENSE_NAMES[preprint.license] : licenceName(licenseUrl)))}
      ${all ? fact("Data", html`<a href="#data">${count(all, "table")}</a>`) : null}
      ${graphs.length ? fact("Figures", html`<a href="${figures}">${count(graphs.length, "live figure")}</a>`) : null}
    </dl>`;
}

/** The button for the whole Quod, or nothing: without a .zip, or with an address that is not a safe link. */
function downloadQuodButton({ downloadQuod, slug }: PageModel): Markup | null {
  if (!downloadQuod || "tooLarge" in downloadQuod) return null;
  const { url, size, filename = `${slug}.zip` } = downloadQuod;
  const href = linkUrl(url);
  return href ? html`<a class="q-btn q-btn--ghost q-zip" href="${href}" download="${filename}">${icon("download", 20)}Download Quod${size === undefined ? null : html` <span class="q-mono q-muted">.zip · ${fileSize(size)}</span>`}</a>` : null;
}

/** At the head of the Data section: the .zip and what it leaves out, or why there is none. */
function wholeQuod(model: PageModel): Markup | null {
  const { downloadQuod, tables, external: remote } = model;
  if (downloadQuod && "tooLarge" in downloadQuod) {
    const { size, limit } = downloadQuod;
    const cap = limit === undefined ? "" : `${fileSize(limit)} `;
    const why = size === undefined
      ? `too large to download as one zip${cap && ` (the limit is ${cap.trim()})`}`
      : `${fileSize(size)} (over the ${cap}zip limit)`;
    return html`<p class="q-note">This Quod is ${why} — download individual ${tables.length ? "tables" : "files"} below or open it with quod-bio.</p>`;
  }
  const button = downloadQuodButton(model);
  return button && html`<div class="q-data__zip">${button}${remote.length ? html`<p class="q-note">External tables are hosted elsewhere and linked individually below.</p>` : null}</div>`;
}

/** What a reader does with the work. Citing it is the one lime button of the header. */
const actions = (model: PageModel) => html`
    <div class="q-pre__actions">${copyButton("#citation", "Copy citation", "q-btn q-btn--primary")}${model.doi ? copyButton("#paper-doi", "Copy DOI", "q-btn q-btn--ghost") : null}<a class="q-btn q-btn--ghost" href="#data">${icon("data", 20)}Open data</a>${downloadQuodButton(model)}</div>`;

const kindPlate = (kind: string, name: "draft" | "file" | "figure" | "data") => html`<p class="q-kind"><span class="q-plate">${icon(name)}${kind}</span></p>`;

/** The paper, from preprint.json or manuscript.md, under its title and provenance. */
function paperFrame(model: PageModel, article: Markup[], hero: Markup | null, figures: string): Markup {
  const { preprint, dataset, description } = model;
  const title = preprint?.title ?? dataset.name;
  return html`
<section class="q-frame q-pre" id="preprint" aria-label="${preprint ? "Preprint" : "Paper"}">
  <header class="q-pre__head"><div class="q-column q-pre__intro">
    ${preprint ? kindPlate("Preprint", "draft") : kindPlate("Paper", "file")}
    <h1 class="q-pre__title" id="paper-title" tabindex="-1">${title}</h1>
    <p class="q-pre__authors">${(preprint?.authors ?? dataset.authors).join(", ")}</p>
    ${preprint ? null : affiliationLine(model)}
    ${hostSlot}${actions(model)}${facts(model, figures)}
    ${finding(description)}
  </div></header>${hero}${staticSummary(model)}
  <div class="q-pre__cols q-pre__body">
    <article class="q-column q-pre__article">${article}</article>
  </div>
</section>`;
}

// ---------- Overview, in place of the preprint ----------

function overview(model: PageModel, hero: Markup | null, figures: string): Markup {
  const { dataset, description, fullData, graphs } = model;
  const { name, authors, curationNotes } = dataset;
  const about = [
    dataset.description === description ? null : html`<p class="q-over__about">${prose(dataset.description)}</p>`,
    curationNotes.length ? html`<section class="q-over__sec"><h2>Curation notes</h2><ul>${curationNotes.map((note) => html`<li>${prose(note)}</li>`)}</ul></section>` : null,
    fullData.length ? html`<section class="q-over__sec"><h2>Full dataset</h2>${fileList(fullData)}</section>` : null,
  ];
  return html`
<header class="q-over q-pre__head" id="overview">
  <div class="q-column q-pre__intro">
    ${graphs.length ? kindPlate("Overview", "figure") : kindPlate("Dataset", "data")}
    <h1 class="q-pre__title" id="paper-title" tabindex="-1">${name}</h1>
    <p class="q-pre__authors">${authors.join(", ")}</p>
    ${affiliationLine(model)}
    ${hostSlot}${actions(model)}${facts(model, figures)}
    ${finding(description)}
    ${hero ? null : about}
  </div>
</header>${hero}${hero && about.some(Boolean) ? html`<div class="q-over q-pre__head"><div class="q-column q-pre__intro">${about}</div></div>` : null}${staticSummary(model)}`;
}

// ---------- Figures ----------

type Figure = { number: number; caption: string };

/**
 * A graph's card. In a manuscript it is a numbered figure whose one caption is the Markdown's own text, or
 * the graph's if the text gives none. `label` is a line above the title, `level` that of its heading. A graph has
 * one card on the page, so `#g-<id>` always leads to it.
 */
function graphPart(model: PageModel, graph: Graph, { figure, label, level = 2 }: { figure?: Figure; label?: string; level?: number } = {}): Markup {
  const anchor = `g-${graph.id}`;
  const { id, title, subtitle, caption, source, kind, tables: tableNames, files: fileKeys } = graph;
  const tool = (action: string, label: string, content: Markup | string) => html`<button type="button" class="q-tool${typeof content === "string" ? " q-tool--text q-mono" : ""}" data-action="${action}" aria-label="${label}" title="${label}" disabled>${content}</button>`;
  const inputs = [
    ...model.tables.filter(({ name }) => tableNames.includes(name)).map(({ name, format, file, schemaPath }) => html`<a class="q-file" href="${file.path}" download>${name}.${format}</a> (<a href="${schemaPath}">schema</a>)`),
    ...model.files.filter(({ key }) => fileKeys.includes(key)).map(({ path }) => html`<a class="q-file" href="${path}" download>${path.split("/").at(-1)}</a>`),
  ];
  const heading = raw(figure ? "p" : `h${level}`);
  return html`
<article class="q-graph${figure ? " q-graph--inline" : ""} q-graph--framed" id="${anchor}" data-graph="${id}" aria-labelledby="${anchor}-title">
  <header class="q-graph__head">
    ${figure || label ? html`<p class="q-graph__number q-label">${figure ? `Figure ${figure.number}` : label}</p>` : null}
    <${heading} class="q-graph__title" id="${anchor}-title">${title}</${heading}>
    <div class="q-graph__tools q-js">${tool("theme", "Switch theme", html`${icon("light")}${icon("dark")}`)}${tool("reset", "Reset view", icon("reset"))}${tool("export", "Download PNG", icon("download"))}${kind === "svg" ? tool("svg", "Download SVG", "SVG") : null}${tool("fullscreen", "Full screen", icon("fullscreen"))}</div>
    <p class="q-graph__subtitle">${subtitle}</p>
  </header>
  <div class="q-graph__box"><div class="q-graph__canvas" data-state="idle"><p class="q-graph__wait">Loading graph…</p></div></div>
  <noscript><p class="q-note">This graph needs JavaScript.</p></noscript>
  <p class="q-graph__status" role="status"></p>
  <p class="q-graph__caption${figure ? " q-graph__caption--text" : ""}">${figure?.caption || caption} <span class="q-graph__source">(Re-expresses ${source}.)</span></p>
  ${inputs.length ? html`<p class="q-graph__data q-mono">Data: ${inputs.map((input, i) => html`${i ? " · " : null}${input}`)}</p>` : null}
</article>`;
}

const HERO = "Key figure";

/** The line above a graph's title: that it is the key figure, and its number in the text. */
const figureLabel = ({ manuscript }: PageModel, { id }: Graph, hero: boolean) => {
  const number = manuscript?.figures.find(({ graph }) => graph === id)?.number;
  return [hero ? HERO : null, number ? `Figure ${number}` : null].filter(Boolean).join(" · ") || undefined;
};

/** `heroFigure`, below the title and headline finding. */
const heroBand = (model: PageModel, graph: Graph) => html`
<section class="q-hero" id="hero" aria-label="${HERO}">${graphPart(model, graph, { label: figureLabel(model, graph, true) })}</section>`;

/** Where the text places a graph that is live elsewhere on the page: its caption, and the way there. */
const figurePointer = ({ id, title, caption }: Graph, figure: Figure, where: string) => html`
<figure class="q-pre__fig q-figref"><figcaption><strong>Figure ${figure.number}. ${title}</strong> ${figure.caption || caption} <a href="#g-${id}">${where} ↑</a></figcaption></figure>`;

/** The figures in Data: all of them if Data comes first, else those that are not already above it. */
const figuresPart = (model: PageModel, graphs: Graph[], hero?: Graph) => html`<section class="q-data__sec q-vis" id="visualise" aria-labelledby="figures-h">
    <div class="q-data__bar"><h3 id="figures-h" tabindex="-1">Figures</h3></div>${graphs.map((graph) => html`${graph === hero ? html`<span id="hero"></span>` : null}${graphPart(model, graph, { level: 4, label: figureLabel(model, graph, graph === hero) })}`)}
  </section>`;

// ---------- Data ----------

const downloadButton = (path: string, name: string) => html`<a class="q-tool" href="${path}" download aria-label="Download ${name}" title="Download ${name}">${icon("download")}</a>`;

const FORMAT_NAMES: Record<TableFormat, string> = { csv: "CSV", parquet: "Parquet" };

/** The files a table can be downloaded as. */
const downloads = ({ format, file, json }: Table): { label: string; path: string; size: number }[] =>
  [{ label: FORMAT_NAMES[format], ...file }, ...(json ? [{ label: "JSON", ...json }] : [])];

function fieldTable(name: string, schema: TableSchema): Markup {
  const key = [schema.primaryKey ?? []].flat();
  return html`<div class="q-scroll" tabindex="0" role="region" aria-label="Fields of ${name}"><table class="q-fields">
        <thead><tr><th scope="col">Field</th><th scope="col">Description</th></tr></thead>
        <tbody>${schema.fields.map((field) => html`<tr><td><span class="q-mono">${field.name}</span><span class="q-fields__type">${[field.type, field.unit, key.includes(field.name) ? "key" : null].filter(Boolean).join(" · ")}</span></td><td>${field.description}</td></tr>`)}</tbody>
      </table></div>`;
}

function tableRow(table: Table): Markup {
  const { name, description, rows, schema } = table;
  return html`
<li class="q-row" id="t-${name}">
  <details class="q-row__main"><summary>${icon("fold")}<span class="q-row__name">${name}</span></summary>
    <div class="q-row__body">
      <p class="q-row__stats q-mono">${count(rows, "row")} · ${count(schema.fields.length, "column")}</p>
      ${description ? html`<p class="q-note">${description}</p>` : null}
      ${fieldTable(name, schema)}
    </div>
  </details>
  <details class="q-menu"><summary class="q-tool" aria-label="Download ${name}" title="Download ${name}">${icon("download")}</summary>
    <div class="q-menu__list">${downloads(table).map(({ label, path, size }) => html`<a href="${path}" download><span>${label}</span><span class="q-muted">${fileSize(size)}</span></a>`)}</div>
  </details>
</li>`;
}

/** Code to copy, with what it is for. */
const snippet = (id: string, label: string, code: Markup | string) => html`
<div class="q-code"><div class="q-code__bar"><span class="q-mono">${label}</span>${copyButton(`#${id}`, `Copy ${label} code`, "q-tool", true)}</div><pre id="${id}" tabindex="0">${code}</pre></div>`;

/** A table hosted elsewhere: its checked schema, its size and checksum, and how to load it. Nothing is fetched. */
function externalRow(table: ExternalTable, canonicalUrl: string | null): Markup {
  const { tableName, name, url, contentSize, sha256, license, rowCount, schemaPath, columns } = table;
  const format = externalFormat(table);
  const rows = rowCount === undefined ? null : count(rowCount, "row");
  const host = new URL(url).host;
  const fact = (label: string, value: Markup | string) => html`<div><dt>${label}</dt><dd>${value}</dd></div>`;
  // The page's own address replaces the one here once a browser knows it.
  const python = html`import quod_bio

q = quod_bio.open("<span data-page-url>${canonicalUrl ? new URL(canonicalUrl).href : "."}</span>")
table = q.tables["${tableName}"]`;
  const duckdb = `SELECT * FROM ${format === "parquet" ? "read_parquet" : "read_csv"}('${url.replaceAll("'", "''")}') LIMIT 100;`;
  return html`
<li class="q-row" id="t-${tableName}">
  <details class="q-row__main"><summary>${icon("fold")}<span class="q-row__name">${tableName}</span><span class="q-row__meta q-mono">External ${FORMAT_NAMES[format]} · ${rows ? `${rows} · ` : ""}${fileSize(contentSize)}</span></summary>
    <div class="q-row__body">
      <p class="q-row__stats q-mono">${rows ? `${rows} · ` : ""}${count(columns.fields.length, "column")}</p>
      <p class="q-note">Hosted at ${host}, not on this page. Its columns are described here:</p>
      ${fieldTable(tableName, columns)}
      <dl class="q-ext__facts">
        ${fact("File", external(url, html`${icon("open")}<span>${name}</span>`, "q-file"))}
        ${fact("Size", html`<span class="q-mono">${contentSize.toLocaleString("en-US")} bytes</span>`)}
        ${fact("SHA-256", html`<code class="q-mono">${sha256}</code>`)}
        ${fact("Licence", licenceName(license))}
        ${fact("Schema", html`<a class="q-file" href="${schemaPath}" download>${tableName}.schema.json</a>`)}
      </dl>
      ${snippet(`t-${tableName}-py`, "Python", python)}
      ${snippet(`t-${tableName}-sql`, "DuckDB", duckdb)}
    </div>
  </details>
  <a class="q-tool" href="${url}" target="_blank" rel="noopener noreferrer" aria-label="Download ${tableName} from ${host}" title="Download ${tableName} from ${host}">${icon("download")}</a>
</li>`;
}

const short = (value: unknown, limit: number) => {
  const text = String(value);
  return text.length > limit ? `${text.slice(0, limit).replace(/[\ud800-\udbff]$/, "")}…` : text;
};

type Column = NonNullable<Table["summary"]>["columns"][number];

function columnCard(column: Column, about: string, key: boolean): Markup {
  const { name, type, unit, non_null, null_count, distinct_count, distinct_capped, min, max, mean, top_values } = column as Column & {
    min?: number; max?: number; mean?: number; top_values?: { value: unknown; count: number }[];
  };
  const fact = (label: string, value: string) => html`<div><dt>${label}</dt><dd>${value}</dd></div>`;
  // The most frequent values say something only when values repeat.
  const top = distinct_count < non_null ? top_values?.slice(0, 3) : undefined;
  return html`
<li class="q-col">
  <p class="q-col__name q-mono">${name}</p>
  <p class="q-col__type q-mono">${[type, unit, key ? "key" : null].filter(Boolean).join(" · ")}</p>
  <p class="q-col__about">${about}</p>
  <dl class="q-col__facts q-mono">
    ${fact("Non-null", non_null.toLocaleString("en-US"))}
    ${fact("Missing", null_count.toLocaleString("en-US"))}
    ${min === undefined ? null : fact("Range", `${min} – ${max}`)}
    ${mean === undefined ? null : fact("Mean", String(Number(mean.toPrecision(4))))}
    ${top_values ? fact("Unique", `${distinct_count.toLocaleString("en-US")}${distinct_capped ? "+" : ""}`) : null}
    ${top?.length ? fact("Top", top.map(({ value, count: n }) => `${short(value, 24)} (${n.toLocaleString("en-US")})`).join(", ")) : null}
  </dl>
</li>`;
}

const numeric = (type: string) => type === "integer" || type === "number";
const cellClass = (value: unknown, type: string) => {
  const names = [value === null ? "q-null" : "", numeric(type) ? "q-num" : ""].filter(Boolean).join(" ");
  return names ? html` class="${names}"` : null;
};

/** A table with its statistics, first rows and downloads, all in the HTML: no script is needed. */
function tableSection(table: Table): Markup {
  const { name, description, schemaPath, rows, schema, summary } = table;
  const key = [schema.primaryKey ?? []].flat();
  const { columns, preview } = summary!;
  const link = (label: string, path: string, size?: number) =>
    html`<a class="q-btn q-btn--ghost" href="${path}" download>${icon("download")}${label}${size === undefined ? null : html` <span class="q-muted">${fileSize(size)}</span>`}</a>`;
  return html`
<article class="q-table" id="t-${name}" aria-labelledby="t-${name}-h">
  <h4 class="q-table__name" id="t-${name}-h">${name}</h4>
  <p class="q-row__stats q-mono">${count(rows, "row")} · ${count(schema.fields.length, "column")}</p>
  ${description ? html`<p class="q-note">${description}</p>` : null}
  <ul class="q-cols">${columns.map((column, i) => columnCard(column, schema.fields[i]!.description, key.includes(column.name)))}</ul>
  ${preview.length ? html`<div class="q-preview">
    <p class="q-preview__note q-note">${preview.length < rows ? `First ${preview.length} of ${count(rows, "row")}` : `All ${count(rows, "row")}`}</p>
    <div class="q-preview__scroll" tabindex="0" role="region" aria-label="Rows of ${name}"><table>
      <thead><tr>${schema.fields.map(({ name: column, type, unit }) => html`<th scope="col" data-type="${type}"${numeric(type) ? raw(' class="q-num"') : null}><span class="q-preview__name">${column}</span><span class="q-preview__unit">${unit}</span></th>`)}</tr></thead>
      <tbody>${preview.map((row) => html`<tr>${row.map((value, i) => html`<td${cellClass(value, schema.fields[i]!.type)}>${value === null ? "missing" : short(value, 120)}</td>`)}</tr>`)}</tbody>
    </table></div>
  </div>` : null}
  <p class="q-table__files">${downloads(table).map(({ label, path, size }) => link(label, path, size))}${link("Schema", schemaPath)}</p>
</article>`;
}

const fileRow = (title: string, path: string, size?: number) => html`
<li class="q-row"><div class="q-row__main q-row__static"><span class="q-row__name">${title}</span><span class="q-row__meta q-mono">${path.split("/").at(-1)}${size === undefined ? null : ` · ${fileSize(size)}`}</span></div>${downloadButton(path, path.split("/").at(-1)!)}</li>`;

/** A licence URL as people write it; anything else unchanged. */
function licenceName(licence: string): string {
  if (/creativecommons\.org\/publicdomain\/zero/.test(licence)) return "CC0 1.0";
  const [, kind, version] = /creativecommons\.org\/licenses\/([a-z-]+)\/([\d.]+)/.exec(licence) ?? [];
  return kind ? `CC ${kind.toUpperCase()} ${version}` : licence;
}

const fileList = (files: FullDataFile[]) => html`<ul class="q-files">${files.map((file) => {
  const href = httpUrl(file.url);
  const name = html`${icon("open")}<span>${file.name}</span>`;
  return html`<li>${href ? external(href, name, "q-file") : file.name}<span class="q-muted">${fileSize(file.contentSize)} · ${licenceName(file.license)}</span></li>`;
})}</ul>`;

function fullDataRow(files: FullDataFile[]): Markup {
  const total = files.reduce((sum, file) => sum + file.contentSize, 0);
  const licences = [...new Set(files.map((file) => licenceName(file.license)))]
    .filter((licence, _, all) => !all.some((other) => other !== licence && other.startsWith(licence)));
  return html`
<li class="q-row"><details class="q-row__main"><summary>${icon("fold")}<span class="q-row__name">Full dataset</span><span class="q-row__meta q-mono">${count(files.length, "file")} · ${fileSize(total)} · ${licences.join(", ")}</span></summary>
  <div class="q-row__body"><p class="q-note">The authors’ original files, hosted by them.</p>
  ${fileList(files)}</div>
</details></li>`;
}

/** The anchors of the parts of Data. */
const DATA = { tables: "data-tables", external: "data-external", files: "data-files", citation: "data-citation", ai: "data-ai" } as const;

function dataFrame(model: PageModel, crateSize: number, figures: Markup | null): Markup {
  const { preprint, manuscript, graphs, tables, files, fullData, external: remote, prompt, attribution } = model;
  const paper = Boolean(preprint || manuscript);
  const cards = graphs.length === 0;
  return html`
<section class="q-frame q-data" id="data" aria-labelledby="data-title">
  <header class="q-data__head"><h2 class="q-data__title" id="data-title" tabindex="-1">Data</h2>
    <p class="q-note">Download each table${tables.every(({ format }) => format === "csv") ? " as CSV or JSON" : ""}, or discuss the ${paper ? "paper" : "dataset"} with an AI assistant.</p>${wholeQuod(model)}</header>
  ${figures}
  ${tables.length ? html`<section class="q-data__sec" id="${DATA.tables}" aria-labelledby="tables-h">
    <div class="q-data__bar"><h3 id="tables-h">Data tables</h3></div>
    ${cards ? tables.map(tableSection) : html`<ul class="q-rows">${tables.map(tableRow)}</ul>`}
  </section>` : null}
  ${remote.length ? html`<section class="q-data__sec" id="${DATA.external}" aria-labelledby="external-h">
    <div class="q-data__bar"><h3 id="external-h">External tables</h3></div>
    <ul class="q-rows">${remote.map((table) => externalRow(table, model.canonicalUrl))}</ul>
  </section>` : null}
  <section class="q-data__sec" id="${DATA.files}" aria-labelledby="files-h">
    <div class="q-data__bar"><h3 id="files-h">Machine-readable files</h3></div>
    <ul class="q-rows">
      ${files.map(({ name, path, size }) => fileRow(name, path, size))}
      ${fileRow("Package metadata (RO-Crate)", "ro-crate-metadata.json", crateSize)}
      ${fileRow("Table metadata (Croissant)", "croissant.json")}
      ${fileRow("Plain-text summary", "llms.txt")}
      ${fullData.length ? fullDataRow(fullData) : null}
    </ul>
  </section>
  <section class="q-data__sec" id="${DATA.citation}" aria-labelledby="cite-h">
    <div class="q-data__bar"><h3 id="cite-h">Citation</h3>${copyButton("#citation", "Copy citation", "q-btn q-btn--ghost")}</div>
    <p class="q-cite" id="citation">${preprint ? citation(preprint) : attribution}</p>
  </section>
  <section class="q-data__sec" id="${DATA.ai}" aria-labelledby="ai-h">
    <div class="q-data__bar"><h3 id="ai-h">Discuss with AI</h3></div>
    <p class="q-note">A prompt with the ${preprint ? "paper’s title, DOI, abstract" : manuscript ? "paper’s title, abstract" : "dataset’s title, description"} and links to its tables. Copy it, or open an assistant.</p>
    <div class="q-ai">${copyButton("#prompt", "Copy prompt", "q-btn q-btn--primary")}${CHAT_LINKS.map(({ name, url }) => html`<a class="q-btn q-btn--ghost" href="${url}" target="_blank" rel="noopener noreferrer" data-chat="${name}">${name}${icon("open")}</a>`)}</div>
    <p class="q-ai__status q-note" role="status"></p>
    <details class="q-prompt"><summary>${icon("fold")}<span>Read the prompt</span></summary><pre id="prompt" tabindex="0">${prompt}</pre></details>
  </section>
  ${preprint ? html`<footer class="q-data__foot"><p>${prose(attribution)}</p></footer>` : null}
</section>`;
}

// ---------- Page ----------

/**
 * Runs before first paint, so nothing flashes: the saved theme, and whether the top bar repeats the title, which it
 * does not while the title itself is on screen. It also drops <base>, which would send #links away from
 * /index.html and break a copy served somewhere else. It is only needed where the address lacks its final slash.
 * It hides nothing: a host may drop either script and the whole page can still be read.
 */
const boot = (titleFirst: boolean) => `(function(d){var t,b=document.querySelector("base");if(b&&new URL(b.href).pathname!==location.pathname+"/")b.remove();
try{t=localStorage.getItem("quod-theme")}catch(e){}
if(t!=="light"&&t!=="dark")t=matchMedia("(prefers-color-scheme: light)").matches?"light":"dark";
d.dataset.theme=t;d.classList.add("js");${titleFirst ? 'if(!location.hash)d.setAttribute("data-heading","")' : ""}})(document.documentElement)`;

export function renderPage(model: PageModel, crateSize: number): string {
  const { preprint, manuscript, dataset, description, headJsonLd, canonicalUrl, baseHref, makeOneUrl, slug, graphs, tables, files, chat, doi, layout } = model;
  const title = preprint?.title ?? dataset.name;
  const paper = Boolean(preprint || manuscript);
  const leads = dataFirst(model);
  const top = leads ? "data" : paper ? "preprint" : "overview";

  // Every graph runs once. With Data first they are all there, the key figure at the head. Otherwise the key figure is
  // under the title, the graphs of the text are in the text, and Data has the rest.
  const heroGraph = layout?.heroFigure === undefined ? undefined : findGraph(graphs, layout.heroFigure);
  const ordered = arrange(graphs, [...(heroGraph ? [heroGraph.id] : []), ...(layout?.figures ?? [])], findGraph);
  const placed = inText(manuscript);
  const listed = leads ? ordered : ordered.filter((graph) => graph !== heroGraph && !placed.has(graph.id));
  /** Where the page finds the rows a graph asks for: a CSV's JSON twin, or the Parquet file and how to read it. */
  const tableInput = (name: string, wanted?: string[]) => {
    const { format, file, json, schema } = tables.find((table) => table.name === name)!;
    const fields = schema.fields.filter((field) => !wanted || wanted.includes(field.name));
    return format === "parquet"
      ? { format, ...file, fields: fields.map(({ name: column, type }) => ({ name: column, type })) }
      : { format, path: json!.path, ...(wanted ? { columns: fields.map((field) => field.name) } : {}) };
  };
  const filePath = new Map(files.map((file) => [file.key, file.path]));
  const config = {
    slug,
    doi,
    chat,
    graphs: graphs.map(({ id, title, path, tables: names, files: keys, tableColumns }) => ({
      id,
      title,
      path,
      tables: Object.fromEntries(names.map((name) => [name, tableInput(name, tableColumns && Object.hasOwn(tableColumns, name) ? tableColumns[name] : undefined)])),
      files: Object.fromEntries(keys.map((key) => [key, filePath.get(key)])),
    })),
  };

  let article: Markup[] = [];
  let contents: TocEntry[] = [];
  let math = false;
  if (preprint) ({ article, contents } = preprintBody(model, preprint));
  else if (manuscript) {
    ({ article, contents, math } = renderManuscript(manuscript, {
      graph: (name, figure) => {
        const graph = graphs.find(({ id }) => id === name);
        const where = leads ? "Shown above, in Data" : graph === heroGraph ? "Shown at the top of the page" : undefined;
        return graph && { markup: where ? figurePointer(graph, figure, where) : graphPart(model, graph, { figure }), title: graph.title };
      },
      image: (path, alt) => {
        const file = model.assets.get(path);
        return file && { path: file.path, markup: image(file, alt) };
      },
    }, layout?.sections));
  }
  // Every figure, wherever it is shown: those the layout names, then the others as they follow on the page.
  const textFigures: NavLink[] = contents.flatMap((entry) => (entry.kind === "figure" ? [{ label: entry.label, href: `#${entry.id}` }] : []));
  const live = ordered.map(({ id, title: label }) => textFigures.find(({ href }) => href === `#g-${id}`) ?? { label, href: `#g-${id}` });
  const figureLinks = arrange([...new Set(leads ? [...live, ...textFigures] : [...textFigures, ...live])],
    [heroGraph?.id ?? "", ...(layout?.figures ?? [])], (links, id) => links.find(({ href }) => href === `#g-${id}`));
  const firstOf = (links: NavLink[]) => (listed.length ? "#visualise" : links[0]?.href ?? "");
  const tableLinks = (names: string[]): NavLink[] => names.map((name) => ({ label: name, href: `#t-${name}` }));
  // Beside a paper the lists start folded, but for a few figures; each opens as its part is read.
  const parts: NavItem[] = [
    { label: "Figures", href: firstOf(figureLinks), links: figureLinks, open: !paper || figureLinks.length <= 8 },
    { label: "Data tables", href: `#${DATA.tables}`, links: tableLinks(tables.map(({ name }) => name)), open: !paper },
    { label: "External tables", href: `#${DATA.external}`, links: tableLinks(model.external.map(({ tableName }) => tableName)), open: !paper },
    {
      label: "Machine-readable files",
      href: `#${DATA.files}`,
      links: ["ro-crate-metadata.json", "croissant.json", "llms.txt"].map((path) => ({ label: path, href: path })),
      open: !paper,
    },
  ].filter(({ links }) => links.length);
  parts.push({ label: "Citation", href: `#${DATA.citation}` }, { label: "Discuss with AI", href: `#${DATA.ai}` });
  const data = dataFrame(model, crateSize, listed.length ? figuresPart(model, listed, heroGraph) : null);
  const hero = heroGraph && !leads ? heroBand(model, heroGraph) : null;
  const main = paper ? [paperFrame(model, article, hero, firstOf(live)), data] : [overview(model, hero, firstOf(live)), data];
  if (leads) main.reverse();
  // frame-src 'none' does not touch the srcdoc graph iframes; it stops a graph navigating its iframe to
  // another site. script-src cannot be set here: the iframes inherit this policy and need inline scripts.
  return `<!doctype html>\n${html`<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
${baseHref ? html`<base href="${baseHref}">\n` : null}<title>${title}</title>
<meta name="description" content="${description}">
<meta property="og:type" content="article">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
${canonicalUrl ? html`<link rel="canonical" href="${canonicalUrl}">` : null}
<link rel="describedby" href="ro-crate-metadata.json">
<link rel="alternate" type="text/markdown" href="llms.txt">
<link rel="icon" href="${faviconUrl}">
<script>${raw(boot(!leads))}</script>
<link rel="stylesheet" href="assets/quod-fonts.css">
<link rel="stylesheet" href="assets/quod-page.css">
${math ? html`<link rel="stylesheet" href="assets/katex/katex.min.css">\n` : null}
<script type="module" src="assets/quod-page.js"></script>
${headJsonLd.map((value) => html`<script type="application/ld+json">${scriptJson(value)}</script>\n`)}</head>
<body>
<header class="q-nav">
  <a class="q-nav__brand" href="#${top}">${quodMark(24)}<span>Quod</span></a>
  <a class="q-nav__paper" href="#${paper ? "preprint" : "overview"}" title="${title}"><span class="q-nav__title">${title}</span>${doi ? html`<span class="q-nav__doi q-mono">${doi}</span>` : null}</a>
  <button type="button" class="q-tool q-nav__theme q-js" aria-label="Switch theme" title="Switch theme">${icon("light", 20)}${icon("dark", 20)}</button>
  <a class="q-btn q-btn--ghost q-nav__cta" href="${makeOneUrl}" aria-label="Make your own Quod"><span class="q-nav__long">Make your own</span>${icon("next", 20)}</a>
</header>
<div class="q-shell">
${contentsAside(paper, contents, parts, leads)}
<main>${main}</main>
</div>
<script type="application/json" id="quod-config">${scriptJson(config)}</script>
</body>
</html>
`.source}`;
}
