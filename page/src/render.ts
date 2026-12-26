import { httpUrl, html, type Markup, raw, scriptJson } from "./html.js";
import { faviconUrl, icon, quodMark } from "./icons.js";
import { CHAT_LINKS, type ChatText } from "./prompt.js";
import type { DataFile, FullDataFile, Graph, Overview, Preprint, Section, Table } from "./types.js";

export type PageModel = {
  slug: string;
  description: string;
  attribution: string;
  licenseUrl: string;
  canonicalUrl: string | null;
  baseHref: string | null;
  makeOneUrl: string;
  headJsonLd: unknown[];
  /** Absent in a crate without preprint.json: the page then has an overview header and no Preprint tab. */
  preprint?: Preprint;
  dataset: Overview;
  /** Paper figures and supplementary files that were copied into the site, by their preprint.json path. */
  assets: Map<string, { path: string; size: number }>;
  graphs: Graph[];
  tables: Table[];
  files: DataFile[];
  fullData: FullDataFile[];
  prompt: string;
  chat: ChatText;
};

const LICENSE_NAMES = { cc_by: "CC BY 4.0", cc0: "CC0 1.0" };
const VIEWS = [["preprint", "Preprint"], ["visualise", "Visualise"], ["data", "Data"]] as const;

/** The frames this crate has something to show in. */
const viewsOf = ({ preprint, graphs }: PageModel) =>
  VIEWS.filter(([id]) => id === "data" || (id === "preprint" ? Boolean(preprint) : graphs.length > 0));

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

function longDate(iso: string): string {
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? iso
    : date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export function citation({ authors, datePublished, title, version, doi }: Preprint): string {
  const names = authors.length > 10 ? `${authors.slice(0, 3).join(", ")} et al.` : authors.join(", ");
  const stop = /[.?!]$/.test(title) ? "" : ".";
  return `${names} (${datePublished.slice(0, 4)}). ${title}${stop} Preprint, version ${version}. https://doi.org/${doi}`;
}

const external = (href: string, content: Markup | string, className = "") => html`<a class="${className}" href="${href}" target="_blank" rel="noopener noreferrer">${content}</a>`;

const copyButton = (target: string, label: string, className: string, iconOnly = false) => html`
<button type="button" class="${className} q-js" data-copy="${target}"${iconOnly ? html` aria-label="${label}" title="${label}"` : null}>${icon("copy", 14)}${icon("check", 14)}${iconOnly ? null : html`<span>${label}</span>`}</button>`;

/** The authors' text as written, with bare web addresses made clickable. */
function prose(text: string): (Markup | string)[] {
  return text.split(/(https?:\/\/[^\s<>"]*[^\s<>"().,;:!?'’”\]])/).map((part, i) => (i % 2 ? external(part, part) : part));
}

// ---------- Preprint ----------

type Entry = { id: string; heading: string; level: number; group: "main" | "end" | "references" };

class Anchors {
  private readonly used = new Set<string>();

  add(text: string): string {
    const base = `s-${text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "section"}`;
    let id = base;
    for (let n = 2; this.used.has(id); n += 1) id = `${base}-${n}`;
    this.used.add(id);
    return id;
  }
}

function preprintBody({ assets }: PageModel, preprint: Preprint): { article: Markup[]; contents: Entry[] } {
  const anchors = new Anchors();
  const contents: Entry[] = [];
  const article: Markup[] = [];

  const heading = (id: string, text: string, level: number) => {
    const tag = raw(`h${Math.min(6, level + 1)}`);
    return html`<${tag} class="q-pre__h" id="${id}">${text}</${tag}>`;
  };
  const block = (title: string, group: Entry["group"], content: Markup | Markup[]) => {
    const id = anchors.add(title);
    contents.push({ id, heading: title, level: 1, group });
    article.push(html`<section class="q-pre__sec">${heading(id, title, 1)}${content}</section>`);
  };
  const paragraphs = (texts: string[]) => texts.map((text) => html`<p>${prose(text)}</p>`);
  const section = (node: Section, parentLevel: number, group: Entry["group"]): Markup => {
    const level = node.level ?? parentLevel + 1;
    const id = anchors.add(node.id);
    contents.push({ id, heading: node.heading, level, group });
    return html`<section class="q-pre__sec" data-level="${Math.min(level, 3)}">${heading(id, node.heading, level)}${paragraphs(node.paragraphs)}${
      (node.subsections ?? []).map((child) => section(child, level, group))}</section>`;
  };
  const isEnd = (node: Section) => END_MATTER.test(node.heading.trim());

  if (!preprint.sections.some((node) => /^abstract$/i.test(node.heading.trim()))) {
    block("Abstract", "main", paragraphs([preprint.abstract]));
  }

  // A flat list may mark subsections with `level`; they stay with the section above them.
  const groups: Entry["group"][] = [];
  for (const node of preprint.sections) {
    groups.push((node.level ?? 1) > 1 && groups.length ? groups[groups.length - 1] : isEnd(node) ? "end" : "main");
  }
  const lastMain = groups.lastIndexOf("main");
  const figures = () => {
    if (!preprint.figures?.length) return;
    block("Figures", "main", preprint.figures.map(({ label, caption, path }) => {
      const file = assets.get(path);
      return html`<figure class="q-pre__fig">${file ? html`<a class="q-pre__img" href="${file.path}" target="_blank" rel="noopener" title="Open the full figure"><img src="${file.path}" alt="${label}" loading="lazy" decoding="async"></a>` : null}
<figcaption><strong>${label}</strong> ${prose(caption)}</figcaption></figure>`;
    }));
  };
  if (lastMain < 0) figures();
  preprint.sections.forEach((node, i) => {
    article.push(section(node, 0, groups[i]));
    if (i === lastMain) figures();
  });

  if (preprint.supplementary?.length) {
    block("Supplementary files", "end", html`<ul class="q-pre__rows">${preprint.supplementary.map(({ label, caption, path }) => {
      const file = path ? assets.get(path) : undefined;
      return html`<li><strong>${label}</strong>${caption ? html` ${prose(caption)}` : null}${file ? html` <a class="q-file" href="${file.path}" download>${icon("download", 12)}Download (${fileSize(file.size)})</a>` : null}</li>`;
    })}</ul>`);
  }
  if (preprint.references?.length) {
    block("References", "references", html`<ol class="q-pre__rows q-pre__refs">${preprint.references.map(({ text, doi, url }) => {
      const href = doi ? `https://doi.org/${doi.replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/i, "")}` : httpUrl(url);
      return html`<li>${prose(text)}${href && !text.includes(href) ? html` ${external(href, html`${doi ? "DOI" : "Link"}${icon("external-link", 12)}`, "q-file")}` : null}</li>`;
    })}</ol>`);
  }
  return { article, contents };
}

/**
 * What a reader without JavaScript (curl, a crawler, an LLM) needs and the rest of the page does not say:
 * the headline finding, a short inventory of the tables with their schemas, and the machine-readable files.
 * The abstract is here only when the authors' own "Abstract" section stands in for preprint.json's in the
 * article. page.js removes the whole block, and CSS hides it before then. Without a preprint the
 * overview header already states the finding.
 */
function staticSummary({ preprint, description, tables }: PageModel): Markup {
  const ownAbstract = preprint?.sections.some((node) => /^abstract$/i.test(node.heading.trim()));
  return html`
<div id="quod-static" class="q-static">
  ${preprint ? html`<p><strong>${description}</strong></p>` : null}
  ${preprint && ownAbstract ? html`<section><h2>Abstract</h2><p>${preprint.abstract}</p></section>` : null}
  ${tables.length ? html`<section><h2>Tables</h2>
  ${tables.map(({ name, description: about, csv, schemaPath, schema }) => html`<section><h3>${name}</h3>
    ${about ? html`<p>${about}</p>` : null}
    <p>Columns: ${schema.fields.map(({ name: column, unit }) => (unit ? `${column} (${unit})` : column)).join(", ")}</p>
    <p><a href="${csv.path}">${name}.csv</a> · <a href="${schemaPath}">${name}.schema.json</a></p>
  </section>`)}
  </section>` : null}
  <p>Machine-readable: <a href="ro-crate-metadata.json">ro-crate-metadata.json</a> · <a href="croissant.json">croissant.json</a> · <a href="llms.txt">llms.txt</a></p>
</div>`;
}

function preprintFrame(model: PageModel, preprint: Preprint): Markup {
  const { licenseUrl } = model;
  const { article, contents } = preprintBody(model, preprint);
  const links = (group: Entry["group"]) => contents.filter((entry) => entry.group === group && entry.level <= 2)
    .map(({ id, heading, level }) => html`<li><a class="q-toc__link" data-level="${level}" href="#${id}">${heading}</a></li>`);
  const [main, end, references] = [links("main"), links("end"), links("references")];
  const doiUrl = `https://doi.org/${preprint.doi}`;
  return html`
<section class="q-frame q-pre" id="preprint" aria-label="Preprint">
  <header class="q-pre__head"><div class="q-pre__cols">
    <div class="q-pre__intro">
      <h1 class="q-pre__title" id="paper-title" tabindex="-1">${preprint.title}</h1>
      <p class="q-pre__authors">${preprint.authors.join(", ")}</p>
    </div>
    <dl class="q-pre__facts">
      <div><dt>Published</dt><dd class="q-mono"><time datetime="${preprint.datePublished}">${longDate(preprint.datePublished)}</time> · version ${preprint.version}</dd></div>
      <div><dt>DOI</dt><dd class="q-pre__doi">${external(doiUrl, html`<span id="paper-doi">${preprint.doi}</span>${icon("external-link", 12)}`, "q-mono q-plain")}${copyButton("#paper-doi", "Copy DOI", "q-tool q-tool--small", true)}</dd></div>
      <div><dt>Licence</dt><dd>${external(licenseUrl, LICENSE_NAMES[preprint.license], "q-badge")}</dd></div>
    </dl>
  </div></header>${staticSummary(model)}
  <div class="q-pre__cols q-pre__body">
    <aside class="q-toc" aria-label="Contents">
      <button type="button" class="q-toc__toggle" aria-expanded="false" aria-controls="q-toc"><span>Contents</span><span class="q-toc__now q-mono"></span>${icon("chevron-down", 14)}</button>
      <nav class="q-toc__body" id="q-toc" aria-label="Contents">
        <ul>${main}</ul>
        ${end.length ? html`<details class="q-toc__more"><summary>${icon("chevron-right", 13)}<span>Supplementary information</span></summary><ul>${end}</ul></details>` : null}
        ${references.length ? html`<ul>${references}</ul>` : null}
      </nav>
    </aside>
    <article class="q-pre__article">${article}</article>
  </div>
</section>`;
}

// ---------- Overview, in place of the preprint ----------

function overview(model: PageModel): Markup {
  const { dataset, description, licenseUrl, fullData, graphs } = model;
  const { name, authors, datePublished, curationNotes } = dataset;
  return html`
<header class="q-over q-pre__head" id="overview">
  <div class="q-pre__cols">
    <div class="q-pre__intro">
      <p class="q-over__kind q-mono">${graphs.length ? "Overview" : "Dataset"}</p>
      <h1 class="q-pre__title" id="paper-title">${name}</h1>
      <p class="q-pre__authors">${authors.join(", ")}</p>
      <p class="q-over__finding">${description}</p>
      ${dataset.description === description ? null : html`<p class="q-over__about">${prose(dataset.description)}</p>`}
      ${curationNotes.length ? html`<section class="q-over__sec"><h2>Curation notes</h2><ul>${curationNotes.map((note) => html`<li>${prose(note)}</li>`)}</ul></section>` : null}
      ${fullData.length ? html`<section class="q-over__sec"><h2>Full dataset</h2>${fileList(fullData)}</section>` : null}
    </div>
    <dl class="q-pre__facts">
      <div><dt>Published</dt><dd class="q-mono"><time datetime="${datePublished}">${longDate(datePublished)}</time></dd></div>
      <div><dt>Licence</dt><dd>${external(licenseUrl, licenceName(licenseUrl), "q-badge")}</dd></div>
    </dl>
  </div>
</header>${staticSummary(model)}`;
}

// ---------- Visualise ----------

function graphPart({ id, title, subtitle, caption, source }: Graph): Markup {
  const tool = (action: string, name: "rotate-ccw" | "download", label: string) => html`<button type="button" class="q-tool" data-action="${action}" aria-label="${label}" title="${label}" disabled>${icon(name)}</button>`;
  return html`
<article class="q-graph" id="g-${id}" data-graph="${id}" aria-labelledby="g-${id}-title">
  <header class="q-graph__head">
    <h2 class="q-graph__title" id="g-${id}-title">${title}</h2>
    <div class="q-graph__tools q-js">${tool("reset", "rotate-ccw", "Reset view")}${tool("export", "download", "Download PNG")}</div>
    <p class="q-graph__subtitle">${subtitle}</p>
  </header>
  <div class="q-graph__box"><div class="q-graph__canvas" data-state="idle"><p class="q-graph__wait">Loading graph…</p></div></div>
  <noscript><p class="q-note">This graph needs JavaScript.</p></noscript>
  <p class="q-graph__status" role="status"></p>
  <p class="q-graph__caption">${caption} <span class="q-graph__source">(Re-expresses ${source}.)</span></p>
</article>`;
}

const visualiseFrame = ({ graphs }: PageModel) => html`
<section class="q-frame q-vis" id="visualise" aria-label="Visualise" tabindex="-1">
  ${graphs.map(graphPart)}
</section>`;

// ---------- Data ----------

const downloadButton = (path: string, name: string) => html`<a class="q-tool" href="${path}" download aria-label="Download ${name}" title="Download ${name}">${icon("download", 15)}</a>`;

function tableRow({ name, description, csv, json, rows, schema }: Table): Markup {
  const key = [schema.primaryKey ?? []].flat();
  return html`
<li class="q-row">
  <details class="q-row__main"><summary>${icon("chevron-right", 14)}<span class="q-row__name">${name}</span></summary>
    <div class="q-row__body">
      <p class="q-row__stats q-mono">${count(rows, "row")} · ${count(schema.fields.length, "column")}</p>
      ${description ? html`<p class="q-note">${description}</p>` : null}
      <div class="q-scroll" tabindex="0" role="region" aria-label="Fields of ${name}"><table class="q-fields">
        <thead><tr><th scope="col">Field</th><th scope="col">Description</th></tr></thead>
        <tbody>${schema.fields.map((field) => html`<tr><td><span class="q-mono">${field.name}</span><span class="q-fields__type">${[field.type, field.unit, key.includes(field.name) ? "key" : null].filter(Boolean).join(" · ")}</span></td><td>${field.description}</td></tr>`)}</tbody>
      </table></div>
    </div>
  </details>
  <details class="q-menu"><summary class="q-tool" aria-label="Download ${name}" title="Download ${name}">${icon("download", 15)}</summary>
    <div class="q-menu__list">${[["CSV", csv], ["JSON", json]].map(([label, file]) => {
      const { path, size } = file as Table["csv"];
      return html`<a href="${path}" download><span>${label as string}</span><span class="q-muted">${fileSize(size)}</span></a>`;
    })}</div>
  </details>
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

/** A table with its statistics, first rows and downloads, all in the HTML: no script is needed. */
function tableSection({ name, description, csv, json, schemaPath, rows, schema, summary }: Table): Markup {
  const key = [schema.primaryKey ?? []].flat();
  const { columns, preview } = summary!;
  const link = (label: string, path: string, size?: number) =>
    html`<a class="q-btn q-btn--ghost" href="${path}" download>${icon("download", 13)}${label}${size === undefined ? null : html` <span class="q-muted">${fileSize(size)}</span>`}</a>`;
  return html`
<article class="q-table" id="t-${name}" aria-labelledby="t-${name}-h">
  <h4 class="q-table__name" id="t-${name}-h">${name}</h4>
  <p class="q-row__stats q-mono">${count(rows, "row")} · ${count(schema.fields.length, "column")}</p>
  ${description ? html`<p class="q-note">${description}</p>` : null}
  <ul class="q-cols">${columns.map((column, i) => columnCard(column, schema.fields[i]!.description, key.includes(column.name)))}</ul>
  ${preview.length ? html`<div class="q-preview">
    <p class="q-preview__note q-note">${preview.length < rows ? `First ${preview.length} of ${count(rows, "row")}` : `All ${count(rows, "row")}`}</p>
    <div class="q-preview__scroll" tabindex="0" role="region" aria-label="Rows of ${name}"><table>
      <thead><tr>${schema.fields.map(({ name: column, type }) => html`<th scope="col" data-type="${type}">${column}</th>`)}</tr></thead>
      <tbody>${preview.map((row) => html`<tr>${row.map((value) => (value === null ? html`<td class="q-null">—</td>` : html`<td>${short(value, 120)}</td>`))}</tr>`)}</tbody>
    </table></div>
  </div>` : null}
  <p class="q-table__files">${link("CSV", csv.path, csv.size)}${link("JSON", json.path, json.size)}${link("Schema", schemaPath)}</p>
</article>`;
}

const fileRow = (title: string, path: string, size: number) => html`
<li class="q-row"><div class="q-row__main q-row__static"><span class="q-row__name">${title}</span><span class="q-row__meta q-mono">${path.split("/").at(-1)} · ${fileSize(size)}</span></div>${downloadButton(path, path.split("/").at(-1)!)}</li>`;

/** A licence URL as people write it; anything else unchanged. */
function licenceName(licence: string): string {
  if (/creativecommons\.org\/publicdomain\/zero/.test(licence)) return "CC0 1.0";
  const [, kind, version] = /creativecommons\.org\/licenses\/([a-z-]+)\/([\d.]+)/.exec(licence) ?? [];
  return kind ? `CC ${kind.toUpperCase()} ${version}` : licence;
}

const fileList = (files: FullDataFile[]) => html`<ul class="q-files">${files.map((file) => {
  const href = httpUrl(file.url);
  const name = html`${icon("external-link", 12)}<span>${file.name}</span>`;
  return html`<li>${href ? external(href, name, "q-file") : file.name}<span class="q-muted">${fileSize(file.contentSize)} · ${licenceName(file.license)}</span></li>`;
})}</ul>`;

function fullDataRow(files: FullDataFile[]): Markup {
  const total = files.reduce((sum, file) => sum + file.contentSize, 0);
  const licences = [...new Set(files.map((file) => licenceName(file.license)))]
    .filter((licence, _, all) => !all.some((other) => other !== licence && other.startsWith(licence)));
  return html`
<li class="q-row"><details class="q-row__main"><summary>${icon("chevron-right", 14)}<span class="q-row__name">Full dataset</span><span class="q-row__meta q-mono">${count(files.length, "file")} · ${fileSize(total)} · ${licences.join(", ")}</span></summary>
  <div class="q-row__body"><p class="q-note">The authors’ original files, hosted by them.</p>
  ${fileList(files)}</div>
</details></li>`;
}

function dataFrame(model: PageModel, crateSize: number): Markup {
  const { preprint, graphs, tables, files, fullData, prompt, attribution } = model;
  const cards = graphs.length === 0;
  return html`
<section class="q-frame q-data" id="data" aria-labelledby="data-title">
  <header class="q-data__head"><h2 class="q-data__title" id="data-title" tabindex="-1">Data</h2>
    <p class="q-note">Download each table as CSV or JSON, or discuss the ${preprint ? "paper" : "dataset"} with an AI assistant.</p></header>
  <section class="q-data__sec" aria-labelledby="cite-h">
    <div class="q-data__bar"><h3 id="cite-h">Citation</h3>${copyButton("#citation", "Copy citation", "q-btn q-btn--ghost")}</div>
    <p class="q-cite" id="citation">${preprint ? citation(preprint) : attribution}</p>
  </section>
  <section class="q-data__sec" aria-labelledby="tables-h">
    <div class="q-data__bar"><h3 id="tables-h">Data and schema</h3></div>
    ${cards ? tables.map(tableSection) : null}
    <ul class="q-rows">
      ${cards ? null : tables.map(tableRow)}
      ${files.map(({ name, path, size }) => fileRow(name, path, size))}
      ${fileRow("Package metadata (RO-Crate)", "ro-crate-metadata.json", crateSize)}
      ${fullData.length ? fullDataRow(fullData) : null}
    </ul>
  </section>
  <section class="q-data__sec" aria-labelledby="ai-h">
    <div class="q-data__bar"><h3 id="ai-h">Discuss with AI</h3></div>
    <p class="q-note">A prompt with the ${preprint ? "paper’s title, DOI, abstract" : "dataset’s title, description"} and links to its tables. Copy it, or open an assistant.</p>
    <div class="q-ai">${copyButton("#prompt", "Copy prompt", "q-btn q-btn--primary")}${CHAT_LINKS.map(({ name, url }) => html`<a class="q-btn q-btn--ghost" href="${url}" target="_blank" rel="noopener noreferrer" data-chat="${name}">${name}${icon("external-link", 13)}</a>`)}</div>
    <p class="q-ai__status q-note" role="status"></p>
    <details class="q-prompt"><summary>${icon("chevron-right", 14)}<span>Read the prompt</span></summary><pre id="prompt" tabindex="0">${prompt}</pre></details>
  </section>
  ${preprint ? html`<footer class="q-data__foot"><p>${prose(attribution)}</p></footer>` : null}
</section>`;
}

// ---------- Page ----------

/**
 * Runs before first paint: the saved theme, and which frame to show, so nothing flashes. It also drops
 * <base>, which would send #links away from /index.html and break a copy served somewhere else. It is
 * only needed where the address lacks its final slash.
 */
const boot = (views: string[]) => `(function(d){var t,b=document.querySelector("base");if(b&&new URL(b.href).pathname!==location.pathname+"/")b.remove();
try{t=localStorage.getItem("quod-theme")}catch(e){}
if(t!=="light"&&t!=="dark")t=matchMedia("(prefers-color-scheme: light)").matches?"light":"dark";
d.dataset.theme=t;d.classList.add("js");
var h=location.hash,a=${JSON.stringify(views)},v=h==="#visualise"||h.indexOf("#g-")===0?"visualise":h==="#data"?"data":"preprint";
d.dataset.view=a.indexOf(v)<0?a[0]:v})(document.documentElement)`;

export function renderPage(model: PageModel, crateSize: number): string {
  const { preprint, dataset, description, headJsonLd, canonicalUrl, baseHref, makeOneUrl, slug, graphs, tables, files, chat } = model;
  const title = preprint?.title ?? dataset.name;
  const views = viewsOf(model);
  const home = `#${views[0]![0]}`;
  const tablePath = new Map(tables.map((table) => [table.name, table.json.path]));
  const filePath = new Map(files.map((file) => [file.key, file.path]));
  const config = {
    slug,
    doi: preprint?.doi,
    chat,
    graphs: graphs.map(({ id, title, path, tables: names, files: keys }) => ({
      id,
      title,
      path,
      tables: Object.fromEntries(names.map((name) => [name, tablePath.get(name)])),
      files: Object.fromEntries(keys.map((key) => [key, filePath.get(key)])),
    })),
  };
  const step = (target: number, name: "arrow-left" | "arrow-right") => html`<a class="q-tool q-pager__step" href="#" data-step="${target}">${icon(name)}</a>`;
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
<script>${raw(boot(views.map(([id]) => id)))}</script>
<link rel="stylesheet" href="assets/quod-fonts.css">
<link rel="stylesheet" href="assets/quod-page.css">
<script type="module" src="assets/quod-page.js"></script>
${headJsonLd.map((value) => html`<script type="application/ld+json">${scriptJson(value)}</script>\n`)}</head>
<body${views.length === 1 ? raw(' class="q-solo"') : null}>
<header class="q-nav">
  <a class="q-nav__brand" href="${home}">${quodMark(22)}<span>Quod</span></a>
  <a class="q-nav__paper" href="${home}" title="${title}"><span class="q-nav__title">${title}</span>${preprint ? html`<span class="q-nav__doi q-mono">${preprint.doi}</span>` : null}</a>
  <button type="button" class="q-tool q-nav__theme q-js" aria-label="Switch theme" title="Switch theme">${icon("sun")}${icon("moon")}</button>
  <a class="q-btn q-btn--ghost q-nav__cta" href="${makeOneUrl}" aria-label="Make one for your paper"><span class="q-nav__long">Make one for your paper</span><span class="q-nav__short" aria-hidden="true">Make one</span>${icon("arrow-right", 14)}</a>
</header>
<main>${preprint ? preprintFrame(model, preprint) : overview(model)}${graphs.length ? visualiseFrame(model) : null}${dataFrame(model, crateSize)}</main>
${views.length > 1 ? html`<nav class="q-pager" aria-label="Frames">
  ${step(-1, "arrow-left")}
  <ul>${views.map(([id, label]) => html`<li><a class="q-pager__tab" data-view="${id}" href="#${id}">${label}</a></li>`)}</ul>
  ${step(1, "arrow-right")}
</nav>
` : null}<script type="application/json" id="quod-config">${scriptJson(config)}</script>
</body>
</html>
`.source}`;
}
