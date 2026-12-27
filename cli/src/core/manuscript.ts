// manuscript.md (spec/SPEC.md section 3.2): GitHub Flavored Markdown with footnotes and LaTeX math,
// parsed once at build time. `check`, `build`, `llms.txt` and `mcp` all read it through this module, so they
// agree on headings, anchors and figures. No Markdown or math code reaches the browser.
import katex from "katex";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";

export const MANUSCRIPT = "manuscript.md";

/** Stable anchor ids: `s-<slug>`, with `-2`, `-3` for repeats. */
export class Anchors {
  private readonly used = new Set<string>();

  add(text: string): string {
    const base = `s-${slugify(text) || "section"}`;
    let id = base;
    for (let n = 2; this.used.has(id); n += 1) id = `${base}-${n}`;
    this.used.add(id);
    return id;
  }
}

/** Letters and digits of any script, so headings that are not English still get readable anchors. */
export const slugify = (text: string): string =>
  text.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");

export type Node = any;

export interface Heading {
  id: string;
  text: string;
  /** 1 for the highest level the manuscript uses, whichever number of `#` that is. */
  level: number;
  /** Position among the top-level blocks. */
  at: number;
}

export interface Figure {
  number: number;
  url: string;
  alt: string;
  /** The graph's file stem, for `graphs/<name>.js`. */
  graph?: string;
  /** The crate path of a static image. */
  image?: string;
}

export interface Manuscript {
  /** Markdown without its frontmatter, with LF line ends. */
  source: string;
  blocks: Node[];
  headings: Heading[];
  figures: Figure[];
  /** Image node to figure, for the images that stand alone and so become figures. */
  figureOf: Map<Node, Figure>;
  definitions: Map<string, { url: string; title?: string }>;
  footnotes: Map<string, Node>;
  /** Plain text of the "Abstract" section, if the manuscript has one. */
  abstract?: string;
  problems: string[];
}

export const plainText = (node: Node): string => {
  if (node.type === "image" || node.type === "imageReference") return node.alt ?? "";
  if (node.type === "footnoteReference") return "";
  if (node.type === "break") return " ";
  if (typeof node.value === "string") return node.value;
  return (node.children ?? []).map(plainText).join(node.type === "root" || node.type === "list" ? " " : "");
};

function walk(node: Node, visit: (node: Node, parent: Node) => void): void {
  for (const child of node.children ?? []) {
    visit(child, node);
    walk(child, visit);
  }
}

/** LaTeX to static HTML and MathML. Throws on invalid input when `strict`. */
export function renderMath(tex: string, display: boolean, strict = false): string {
  // trust stays false, so no \href or \includegraphics; maxSize bounds what a \rule can cover.
  return katex.renderToString(tex, { displayMode: display, throwOnError: strict, strict: "ignore", maxSize: 50, output: "htmlAndMathml" });
}

const GRAPH_URL = /^(?:\.\/)?graphs\/([^/?#]+)\.js$/;
/** Raster only: an SVG opened on its own would run its scripts on the site's origin. */
const IMAGE_URL = /^(?:\.\/)?((?:figures|assets)\/[^/\\?#]+\.(?:png|jpe?g|gif|webp))$/i;
/** Names the viewer writes into assets/ itself. */
const VIEWER_ASSET = /^assets\/quod-/i;

const decoded = (url: string) => {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
};

/** YAML frontmatter is dropped unread: ro-crate-metadata.json is the only source of metadata. */
const withoutFrontmatter = (text: string) => text.replace(/^---[ \t]*\n(?:[\s\S]*?\n)??(?:---|\.\.\.)[ \t]*(?:\n|$)/, "");

/** `title`: the crate's name. A leading level-1 heading that repeats it is dropped. */
export function parseManuscript(text: string, title?: string): Manuscript {
  const source = withoutFrontmatter(text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n"));
  const tree: Node = fromMarkdown(source, {
    extensions: [gfm(), math()],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  });
  const problems: string[] = [];
  const definitions: Manuscript["definitions"] = new Map();
  const footnotes: Manuscript["footnotes"] = new Map();
  const line = (node: Node) => `line ${node.position?.start.line}`;

  // As in Pandoc, `$` opens math only before a non-space and closes it only after one, never before a digit,
  // so that "$5 and $10" stays prose.
  walk(tree, (node) => {
    if (node.type === "definition") definitions.set(node.identifier, node);
    if (node.type === "footnoteDefinition") footnotes.set(node.identifier, node);
    if (node.type === "inlineMath") {
      const raw = source.slice(node.position.start.offset, node.position.end.offset);
      const display = raw.startsWith("$$");
      if (!display && (/^\$\s|\s\$$/.test(raw) || /\d/.test(source[node.position.end.offset] ?? ""))) {
        Object.assign(node, { type: "text", value: raw });
      } else node.display = display;
    }
    if (node.type === "math" || node.type === "inlineMath") {
      try {
        renderMath(node.value, node.type === "math" || node.display, true);
      } catch (error) {
        problems.push(`${line(node)}: invalid math: ${(error as Error).message}`);
      }
    }
  });

  let blocks: Node[] = tree.children;
  const first = blocks[0];
  if (first?.type === "heading" && first.depth === 1 && title && slugify(plainText(first)) === slugify(title)) {
    blocks = blocks.slice(1);
  }

  const depths = blocks.filter((node) => node.type === "heading").map((node) => node.depth);
  const top = Math.min(...depths, 6);
  const anchors = new Anchors();
  const headings: Heading[] = blocks.flatMap((node, at) => {
    if (node.type !== "heading") return [];
    const label = plainText(node).trim();
    node.anchor = anchors.add(label);
    node.level = node.depth - top + 1;
    return [{ id: node.anchor, text: label, level: node.level, at }];
  });

  const urlOf = (node: Node): string | undefined => (node.type === "image" ? node.url : definitions.get(node.identifier)?.url);
  const isImage = (node: Node) => node.type === "image" || node.type === "imageReference";
  const figures: Figure[] = [];
  const figureOf: Manuscript["figureOf"] = new Map();
  const graphsSeen = new Set<string>();
  const addImage = (node: Node, alone: boolean) => {
    const url = decoded(urlOf(node) ?? "");
    const graph = GRAPH_URL.exec(url)?.[1];
    const image = IMAGE_URL.exec(url)?.[1];
    if (!graph && (!image || VIEWER_ASSET.test(image))) {
      problems.push(`${line(node)}: image "${url}" must be graphs/<name>.js or a PNG, JPEG, GIF or WebP file in figures/ or assets/; nothing is loaded from elsewhere`);
      return;
    }
    if (graph && !alone) problems.push(`${line(node)}: graph "${url}" must stand in a paragraph of its own`);
    if (!alone) return;
    if (graph && graphsSeen.has(graph)) return void problems.push(`${line(node)}: graph "${url}" is placed more than once`);
    if (graph) graphsSeen.add(graph);
    const figure: Figure = { number: figures.length + 1, url, alt: node.alt ?? "", ...(graph ? { graph } : { image }) };
    figures.push(figure);
    figureOf.set(node, figure);
  };

  const placed = new Set<Node>();
  for (const block of blocks) {
    if (block.type !== "paragraph") continue;
    const content = block.children.filter((child: Node) => child.type !== "break" && !(child.type === "text" && !child.value.trim()));
    if (!content.length || !content.every(isImage)) continue;
    block.figures = content;
    for (const child of content) {
      placed.add(child);
      addImage(child, true);
    }
  }
  walk(tree, (node) => {
    if (isImage(node) && !placed.has(node)) addImage(node, false);
  });

  let abstract: string | undefined;
  const start = headings.find((heading) => /^abstract$/i.test(heading.text));
  if (start) {
    const end = headings.find((heading) => heading.at > start.at && heading.level <= start.level)?.at ?? blocks.length;
    abstract = blocks.slice(start.at + 1, end).filter((node) => node.type === "paragraph" && !node.figures)
      .map((node) => plainText(node).replace(/\s+/g, " ").trim()).join("\n\n") || undefined;
  }

  return { source, blocks, headings, figures, figureOf, definitions, footnotes, abstract, problems };
}

/** The Markdown of one section, with its subsections. */
export function sectionSource({ source, blocks, headings }: Manuscript, id: string): string | undefined {
  const start = headings.find((heading) => heading.id === id);
  if (!start) return undefined;
  const next = headings.find((heading) => heading.at > start.at && heading.level <= start.level);
  return source.slice(blocks[start.at].position.start.offset, next ? blocks[next.at].position.start.offset : undefined).trim();
}
