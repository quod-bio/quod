/** Markup that is already safe. Only `html` and `raw` make it, so plain strings always get escaped. */
export class Markup {
  constructor(readonly source: string) {}
}

type Value = Markup | string | number | null | undefined | false | Value[];

export const escapeHtml = (text: string): string => text
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");

export const raw = (source: string): Markup => new Markup(source);

const flatten = (value: Value): string => {
  if (value === null || value === undefined || value === false) return "";
  if (value instanceof Markup) return value.source;
  if (Array.isArray(value)) return value.map(flatten).join("");
  return escapeHtml(String(value));
};

/** Template tag: every interpolated string is escaped, for text and for quoted attributes alike. */
export function html(strings: TemplateStringsArray, ...values: Value[]): Markup {
  return new Markup(strings.reduce((out, part, i) => out + flatten(values[i - 1]) + part));
}

/** JSON for a <script> element: no `<`, so the content cannot close the element or open a comment. */
export const scriptJson = (value: unknown): Markup => new Markup(JSON.stringify(value).replaceAll("<", "\\u003c"));

/** An http(s) URL as given, or null: crate values must never become javascript: links. */
export function httpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    return ["https:", "http:"].includes(new URL(value).protocol) ? value : null;
  } catch {
    return null;
  }
}
