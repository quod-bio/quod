// The navigation beside the page, in two groups: Publication, the paper's sections and the figures in its text,
// and Data, everything else, in the order they have on the page. It is plain HTML and links; page.js adds folding
// and the scroll spy.
import { html, type Markup } from "./html.js";
import { icon } from "./icons.js";

export type TocGroup = "main" | "end" | "references";
export type TocEntry =
  | { kind: "section"; id: string; label: string; level: number; group: TocGroup }
  | { kind: "figure"; id: string; label: string };

type TocNode = { entry: TocEntry; children: TocNode[] };

export type NavLink = { label: string; href: string };
/** A part of the Data group and what it lists. `open`: unfolded from the start. */
export type NavItem = NavLink & { links?: NavLink[]; open?: boolean };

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

/** One link, with what is under it. Without JavaScript there is no fold button and nothing is folded. */
function row(link: Markup, label: string, children: Markup[], open = true): Markup {
  if (!children.length) return html`<li><div class="q-toc__row">${link}</div></li>`;
  return html`<li><div class="q-toc__row">${link}<button type="button" class="q-toc__fold q-js" aria-expanded="${open ? "true" : "false"}" aria-label="Toggle ${label}">${icon("fold")}</button></div><ul>${children}</ul></li>`;
}

function branch({ entry, children }: TocNode, depth: number): Markup {
  const link = entry.kind === "figure"
    ? html`<a class="q-toc__fig" href="#${entry.id}">${entry.label}</a>`
    : html`<a class="q-toc__link" data-level="${depth}" href="#${entry.id}">${entry.label}</a>`;
  return row(link, entry.label, children.map((child) => branch(child, depth + 1)));
}

const itemLink = ({ label, href }: NavLink) => html`<a class="q-toc__item" href="${href}">${label}</a>`;

/** The heading of a group is the link to its part of the page. */
const group = (id: string, label: string, href: string, content: (Markup | null)[]) => html`
    <p class="q-toc__group" id="q-toc-${id}"><a href="${href}">${label}</a></p>
    <div class="q-toc__part" role="group" aria-labelledby="q-toc-${id}">${content}</div>`;

/** `entries`: the paper's. Without a paper there are none, and no Publication group. `dataFirst`: Data is above it. */
export function contentsAside(paper: boolean, entries: TocEntry[], data: NavItem[], dataFirst: boolean): Markup {
  // Each group is its own tree, so end matter and references never nest under the last main section.
  const part = (name: TocGroup) => {
    let current: TocGroup = "main";
    return tree(entries.filter((entry) => {
      if (entry.kind === "section") current = entry.group;
      return current === name;
    })).map((node) => branch(node, 1));
  };
  const [main, end, references] = [part("main"), part("end"), part("references")];
  const groups = [
    paper ? group("publication", "Publication", "#preprint", [
      main.length ? html`<ul class="q-toc__tree">${main}</ul>` : null,
      end.length ? html`<details class="q-toc__more"><summary>${icon("fold")}<span>Supplementary information</span></summary><ul class="q-toc__tree">${end}</ul></details>` : null,
      references.length ? html`<ul class="q-toc__tree">${references}</ul>` : null,
    ]) : null,
    group("data", "Data", "#data", [
      html`<ul class="q-toc__tree">${data.map((item) => row(itemLink(item), item.label, (item.links ?? []).map((link) => html`<li><div class="q-toc__row">${itemLink(link)}</div></li>`), item.open))}</ul>`,
    ]),
  ];
  return html`
<aside class="q-toc" aria-label="Contents">
  <button type="button" class="q-toc__toggle" aria-expanded="false" aria-controls="q-toc"><span>Contents</span><span class="q-toc__now"></span>${icon("expand", 20)}</button>
  <nav class="q-toc__body" id="q-toc" aria-label="Contents">
    <span class="q-toc__line q-js" aria-hidden="true"></span>
    ${dataFirst ? groups.reverse() : groups}
    <a class="q-toc__top q-js" href="#top">${icon("sort")}Back to top</a>
  </nav>
</aside>`;
}
