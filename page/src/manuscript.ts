// The parsed manuscript.md as static HTML. Every string goes through the escaping `html` tag; the only raw
// markup is KaTeX's own output. Raw HTML in the Markdown is shown as text, except comments, which are dropped.
import { arrange, findSection, manuscriptSections } from "../../cli/src/core/layout.js";
import { type Manuscript, type Node, renderMath } from "../../cli/src/core/manuscript.js";
import { html, type Markup, raw } from "./html.js";
import type { TocEntry } from "./toc.js";

export type ManuscriptParts = {
  /** A live graph, by file stem, or undefined when the crate has none of that name. */
  graph(name: string, figure: { number: number; caption: string }): { markup: Markup; title: string } | undefined;
  /** A static image copied into the site, by crate path: where it is, and its element. */
  image(path: string, alt: string): { path: string; markup: Markup } | undefined;
};

/** `order`: the sections to show first (quod:layout). Figures keep the numbers of the text as written. */
export function renderManuscript(doc: Manuscript, parts: ManuscriptParts, order?: string[]): { article: Markup[]; contents: TocEntry[]; math: boolean } {
  const contents: TocEntry[] = [];
  const footnoteOrder: string[] = [];
  const footnoteUses = new Map<string, number>();
  const ids = new Set(doc.headings.map((heading) => heading.id));
  let math = false;

  const tex = (value: string, display: boolean): Markup => {
    math = true;
    return raw(renderMath(value, display));
  };
  const displayMath = (value: string) => html`<div class="q-math">${tex(value, true)}</div>`;

  /** Links to headings, the web, mail and files of this site. Any other scheme is left as plain text. */
  const link = (url: string, title: string | undefined, content: Markup[]): Markup | Markup[] => {
    if (url.startsWith("#")) {
      const slug = url.slice(1);
      return html`<a href="#${!ids.has(slug) && ids.has(`s-${slug}`) ? `s-${slug}` : slug}">${content}</a>`;
    }
    if (/^https?:\/\//i.test(url)) return html`<a href="${url}" title="${title}" target="_blank" rel="noopener noreferrer">${content}</a>`;
    if (/^mailto:/i.test(url)) return html`<a href="${url}">${content}</a>`;
    // Control characters and spaces are removed first: browsers ignore them inside a scheme.
    if (/^([a-z][a-z0-9+.-]*:|[\\/]{2})/i.test(url.replace(/[\u0000-\u0020]/g, ""))) return content;
    return html`<a href="${url}" title="${title}">${content}</a>`;
  };

  const figure = (node: Node): Markup => {
    const entry = doc.figureOf.get(node);
    if (!entry) return html`<p>${node.alt ?? ""}</p>`;
    const { number, alt, graph, image } = entry;
    if (graph) {
      const made = parts.graph(graph, { number, caption: alt });
      if (!made) return html`<p class="q-note">Figure ${number}: the graph ${graph} is not available. ${alt}</p>`;
      contents.push({ kind: "figure", id: `g-${graph}`, label: `Figure ${number}. ${made.title}` });
      return made.markup;
    }
    contents.push({ kind: "figure", id: `fig-${number}`, label: `Figure ${number}${alt ? `. ${alt}` : ""}` });
    const file = parts.image(image!, alt || `Figure ${number}`);
    return html`<figure class="q-pre__fig" id="fig-${number}">${file ? html`<a class="q-pre__img" href="${file.path}" target="_blank" rel="noopener" title="Open the full figure">${file.markup}</a>` : null}
<figcaption><strong>Figure ${number}</strong> ${alt}</figcaption></figure>`;
  };

  const all = (nodes: Node[]): Markup[] => nodes.map(render);
  /** A tight list shows its items' text without paragraphs, as on GitHub. */
  const item = (node: Node, tight: boolean): Markup => {
    const box = node.checked === true || node.checked === false
      ? html`<input type="checkbox" disabled aria-label="${node.checked ? "Done" : "Not done"}"${node.checked ? raw(" checked") : null}> ` : null;
    const content = node.children.map((child: Node) => (tight && child.type === "paragraph" && !child.figures ? html`${all(child.children)}` : render(child)));
    return html`<li${box ? raw(' class="q-task"') : null}>${box}${content}</li>`;
  };

  function render(node: Node): Markup {
    switch (node.type) {
      case "text": return html`${node.value}`;
      case "paragraph": {
        if (node.figures) return html`${node.figures.map(figure)}`;
        const [only] = node.children;
        if (node.children.length === 1 && only.type === "inlineMath" && only.display) return displayMath(only.value);
        return html`<p>${all(node.children)}</p>`;
      }
      case "heading": {
        const tag = raw(`h${Math.min(6, node.level + 1)}`);
        if (!node.anchor) return html`<${tag} class="q-pre__h">${all(node.children)}</${tag}>`;
        if (node.level <= 4) {
          contents.push({ kind: "section", id: node.anchor, label: doc.headings.find((h) => h.id === node.anchor)!.text, level: node.level, group: "main" });
        }
        return html`<${tag} class="q-pre__h" id="${node.anchor}">${all(node.children)}</${tag}>`;
      }
      case "emphasis": return html`<em>${all(node.children)}</em>`;
      case "strong": return html`<strong>${all(node.children)}</strong>`;
      case "delete": return html`<del>${all(node.children)}</del>`;
      case "inlineCode": return html`<code>${node.value}</code>`;
      case "code": return html`<pre class="q-code" tabindex="0"><code${node.lang ? html` data-lang="${node.lang}"` : null}>${node.value}</code></pre>`;
      case "math": return displayMath(node.value);
      case "inlineMath": return tex(node.value, node.display);
      case "break": return raw("<br>");
      case "thematicBreak": return raw("<hr>");
      case "blockquote": return html`<blockquote>${all(node.children)}</blockquote>`;
      case "list": {
        const tight = !node.spread && node.children.every((child: Node) => !child.spread);
        const items = node.children.map((child: Node) => item(child, tight));
        return node.ordered ? html`<ol start="${node.start ?? 1}">${items}</ol>` : html`<ul>${items}</ul>`;
      }
      case "table": {
        const cells = (row: Node, tag: "th" | "td") => row.children.map((cell: Node, i: number) => {
          const align = node.align?.[i];
          return html`<${raw(tag)}${align ? raw(` style="text-align:${["left", "right", "center"].includes(align) ? align : "left"}"`) : null}>${all(cell.children)}</${raw(tag)}>`;
        });
        const [head, ...body] = node.children;
        return html`<div class="q-scroll" tabindex="0" role="region" aria-label="Table"><table class="q-md-table"><thead><tr>${cells(head, "th")}</tr></thead><tbody>${body.map((row: Node) => html`<tr>${cells(row, "td")}</tr>`)}</tbody></table></div>`;
      }
      case "link": return html`${link(node.url, node.title ?? undefined, all(node.children))}`;
      case "linkReference": {
        const definition = doc.definitions.get(node.identifier);
        return html`${definition ? link(definition.url, definition.title, all(node.children)) : all(node.children)}`;
      }
      case "image":
      case "imageReference": return html`${node.alt ?? ""}`;
      case "footnoteReference": {
        if (!doc.footnotes.has(node.identifier)) return html`[^${node.label ?? node.identifier}]`;
        if (!footnoteOrder.includes(node.identifier)) footnoteOrder.push(node.identifier);
        const n = footnoteOrder.indexOf(node.identifier) + 1;
        const use = (footnoteUses.get(node.identifier) ?? 0) + 1;
        footnoteUses.set(node.identifier, use);
        return html`<sup class="q-fnref"><a href="#fn-${n}" id="fnref-${n}${use > 1 ? `-${use}` : ""}" aria-label="Footnote ${n}">${n}</a></sup>`;
      }
      case "html": return /^\s*<!--[\s\S]*?-->\s*$/.test(node.value) ? raw("") : html`${node.value}`;
      // Definitions are read where they are used.
      default: return raw("");
    }
  }

  const { front, sections } = manuscriptSections(doc);
  const article = all([...front, ...arrange(sections, order, findSection).flatMap(({ blocks }) => blocks)]);
  if (footnoteOrder.length) {
    const items: Markup[] = [];
    // A footnote may cite another, which adds to the list while it is walked.
    for (let i = 0; i < footnoteOrder.length; i += 1) {
      const content = all(doc.footnotes.get(footnoteOrder[i]!)!.children);
      items.push(html`<li id="fn-${i + 1}">${content} <a class="q-fnback" href="#fnref-${i + 1}" aria-label="Back to the text">↩</a></li>`);
    }
    contents.push({ kind: "section", id: "s-footnotes-list", label: "Footnotes", level: 1, group: "references" });
    article.push(html`<section class="q-footnotes"><h2 class="q-pre__h" id="s-footnotes-list">Footnotes</h2><ol>${items}</ol></section>`);
  }
  return { article, contents, math };
}
