// The contents tree beside the page: the paper's sections and figures, then the figures, tables and
// machine-readable files of the whole Quod. It is plain HTML; page.js adds folding and the scroll spy.
import { html, type Markup } from "./html.js";
import { icon } from "./icons.js";

export type TocGroup = "main" | "end" | "references";
export type TocEntry =
  | { kind: "section"; id: string; label: string; level: number; group: TocGroup }
  | { kind: "figure"; id: string; label: string };

type TocNode = { entry: TocEntry; children: TocNode[] };

export type Jump = { label: string; links: { label: string; href: string }[] };

/** Sections nest by level; a figure belongs to the section it follows. */
function tree(entries: TocEntry[]): TocNode[] {
  const roots: TocNode[] = [];
  const open: { level: number; node: TocNode }[] = [];
  for (const entry of entries) {
    const node: TocNode = { entry, children: [] };
    if (entry.kind === "section") {
      while (open.length && open[open.length - 1]!.level >= entry.level) open.pop();
    }
    (open.length ? open[open.length - 1]!.node.children : roots).push(node);
    if (entry.kind === "section") open.push({ level: entry.level, node });
  }
  return roots;
}

function branch({ entry, children }: TocNode, depth: number): Markup {
  const link = entry.kind === "figure"
    ? html`<a class="q-toc__fig" href="#${entry.id}">${entry.label}</a>`
    : html`<a class="q-toc__link" data-level="${depth}" href="#${entry.id}">${entry.label}</a>`;
  if (!children.length) return html`<li><div class="q-toc__row">${link}</div></li>`;
  return html`<li><div class="q-toc__row">${link}<button type="button" class="q-toc__fold q-js" aria-expanded="true" aria-label="Toggle ${entry.label}">${icon("fold")}</button></div><ul>${children.map((child) => branch(child, depth + 1))}</ul></li>`;
}

export function contentsAside(entries: TocEntry[], jumps: Jump[]): Markup {
  // Each group is its own tree, so end matter and references never nest under the last main section.
  const part = (group: TocGroup) => {
    let current: TocGroup = "main";
    return tree(entries.filter((entry) => {
      if (entry.kind === "section") current = entry.group;
      return current === group;
    })).map((node) => branch(node, 1));
  };
  const [main, end, references] = [part("main"), part("end"), part("references")];
  const paper = entries.length > 0;
  return html`
<aside class="q-toc" aria-label="Contents">
  <button type="button" class="q-toc__toggle" aria-expanded="false" aria-controls="q-toc"><span>Contents</span><span class="q-toc__now"></span>${icon("expand", 20)}</button>
  <nav class="q-toc__body" id="q-toc" aria-label="Contents">
    <span class="q-toc__line q-js" aria-hidden="true"></span>
    ${main.length ? html`<ul class="q-toc__tree">${main}</ul>` : null}
    ${end.length ? html`<details class="q-toc__more"><summary>${icon("fold")}<span>Supplementary information</span></summary><ul class="q-toc__tree">${end}</ul></details>` : null}
    ${references.length ? html`<ul class="q-toc__tree">${references}</ul>` : null}
    ${jumps.filter(({ links }) => links.length).map(({ label, links }) => html`<details class="q-toc__jump"${paper ? null : html` open`}><summary>${icon("fold")}<span>${label}</span></summary><ul>${links.map(({ label: text, href }) => html`<li><a href="${href}">${text}</a></li>`)}</ul></details>`)}
    <a class="q-toc__top q-js" href="#top">${icon("sort")}Back to top</a>
  </nav>
</aside>`;
}
