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

/**
 * A link a host may give: an http(s) URL or a path on the same site, as given, else null. Protocol-relative
 * addresses are refused, and so are spaces and backslashes, which a browser may read as part of one.
 */
export function linkUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value || /[\u0000-\u0020\u007f\\]/.test(value) || value.startsWith("//")) return null;
  return /^[a-z][a-z0-9+.-]*:/i.test(value) ? httpUrl(value) : value;
}

/** An http(s) URL as given, or null: crate values must never become javascript: links. */
export function httpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    return ["https:", "http:"].includes(new URL(value).protocol) ? value : null;
  } catch {
    return null;
  }
}
