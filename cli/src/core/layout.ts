// `quod:layout` (spec/SPEC.md section 2.3): the order and emphasis an author chose for the page. It never
// hides anything. `check` and the viewer both resolve section names here, so they agree on what a name means.
import { byId } from "./crate.js";
import type { Manuscript, Node } from "./manuscript.js";

export const FOCUS = ["manuscript", "figures", "data"] as const;

export interface Layout {
  focus?: (typeof FOCUS)[number];
  sections?: string[];
  figures?: string[];
  heroFigure?: string;
}

/** A top-level section of the paper, which `sections` may name by its slug or by its exact title. */
export interface TopSection {
  slug: string;
  title: string;
}

/** The layout as far as it is well formed: a build with --skip-check drops the rest. */
export function layoutOf(crate: any): Layout {
  const value = byId(crate).get("./")?.["quod:layout"];
  if (value === null || typeof value !== "object") return {};
  const names = (list: unknown) => (Array.isArray(list) ? list.filter((name): name is string => typeof name === "string" && name !== "") : undefined);
  return {
    focus: FOCUS.find((focus) => focus === value.focus),
    sections: names(value.sections),
    figures: names(value.figures),
    heroFigure: names([value.heroFigure])![0],
  };
}

/** The section a name means: the one with that slug, or else the first with that exact title. */
export const findSection = <T extends TopSection>(sections: T[], name: string): T | undefined =>
  sections.find(({ slug }) => slug === name) ?? sections.find(({ title }) => title === name);

/** The items that `names` lists, in that order, then the others in their own order. Unknown names are skipped. */
export function arrange<T extends object>(items: T[], names: string[] | undefined, find: (items: T[], name: string) => T | undefined): T[] {
  const listed = new Set((names ?? []).map((name) => find(items, name)).filter((item): item is T => item !== undefined));
  return [...listed, ...items.filter((item) => !listed.has(item))];
}

/** manuscript.md cut at its top-level headings. `front` is what comes before the first one. */
export function manuscriptSections({ blocks, headings }: Manuscript): { front: Node[]; sections: (TopSection & { blocks: Node[] })[] } {
  const tops = headings.filter(({ level }) => level === 1);
  return {
    front: blocks.slice(0, tops[0]?.at),
    sections: tops.map(({ id, text, at }, i) => ({ slug: id.slice("s-".length), title: text, blocks: blocks.slice(at, tops[i + 1]?.at) })),
  };
}

const isAbstract = (heading: string) => /^abstract$/i.test(heading.trim());

/** The sections of preprint.json. In a flat list, one with a `level` above 1 belongs to the section before it. */
export function preprintSections<S extends { id: string; heading: string; level?: number }>(
  preprint: { sections: S[] },
): { ownAbstract: boolean; sections: (TopSection & { nodes: S[] })[] } {
  const sections: (TopSection & { nodes: S[] })[] = [];
  for (const node of preprint.sections) {
    if ((node.level ?? 1) > 1 && sections.length) sections.at(-1)!.nodes.push(node);
    else sections.push({ slug: node.id, title: node.heading.trim(), nodes: [node] });
  }
  return { ownAbstract: preprint.sections.some(({ heading }) => isAbstract(heading)), sections };
}

/** The `abstract` field of a preprint.json that has no "Abstract" section. It comes first unless it is listed. */
export const ABSTRACT: TopSection = { slug: "abstract", title: "Abstract" };
