// Preprint metadata from the public bioRxiv API, which also serves medRxiv, for `quod-bio init --from-doi`.

const API = "https://api.biorxiv.org";
const LICENSES: Record<string, "cc_by" | "cc0"> = { cc_by: "cc_by", "cc_by_4.0": "cc_by", cc0: "cc0" };

export interface Fetched {
  doi: string;
  version: string;
  title: string;
  authors: string[];
  datePublished: string;
  license: "cc_by" | "cc0";
  abstract: string;
  server: "bioRxiv" | "medRxiv";
}

export function parseDoi(value: string): string {
  const doi = value.trim().replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/i, "");
  if (!/^10\.\d{4,9}\/\S+$/.test(doi) || doi.split("/").some((part) => part === "." || part === "..")) {
    throw new Error(`invalid DOI "${value}": expected something like 10.1101/2026.01.01.000000`);
  }
  return doi;
}

/** "Family, G. H.; Other, A." as ["G. H. Family", "A. Other"]. */
const authorList = (text: string): string[] =>
  text.split(";").flatMap((author) => {
    const [family, given, ...suffix] = author.split(",").map((part) => part.replace(/\s+/g, " ").trim());
    return [[given, family, ...suffix].filter(Boolean).join(" ")].filter(Boolean);
  });

async function getJson(url: string): Promise<any> {
  let response: Response;
  try {
    response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
  } catch (error) {
    const { message, cause } = error as Error & { cause?: Error };
    throw new Error(`could not reach ${url}: ${cause?.message || message}`);
  }
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}; try again later`);
  return response.json().catch(() => {
    throw new Error(`${url} did not answer with JSON; try again later`);
  });
}

/** The latest version of a preprint. Throws if it is unknown or its licence does not allow a Quod. */
export async function fetchPreprint(doi: string): Promise<Fetched> {
  const base = (process.env.QUOD_BIORXIV_API_URL || API).replace(/\/+$/, "");
  const path = doi.split("/").map(encodeURIComponent).join("/");
  for (const server of ["bioRxiv", "medRxiv"] as const) {
    const body = await getJson(`${base}/details/${server.toLowerCase()}/${path}`);
    const latest = Array.isArray(body?.collection) ? body.collection.at(-1) : undefined;
    if (!latest) continue;

    const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
    const license = text(latest.license).toLowerCase();
    if (!Object.hasOwn(LICENSES, license)) {
      throw new Error(
        `${doi} is on ${server} under the licence "${license.replace(/\p{Cc}/gu, "") || "unknown"}". ` +
          "Quod requires a CC BY 4.0 or CC0 1.0 preprint licence, so nothing was written.",
      );
    }
    const fetched: Fetched = {
      doi,
      version: text(latest.version) || String(latest.version ?? ""),
      title: text(latest.title).replace(/\s+/g, " "),
      authors: authorList(text(latest.authors)),
      datePublished: text(latest.date),
      license: LICENSES[license]!,
      abstract: text(latest.abstract),
      server,
    };
    const missing = (["version", "title", "abstract"] as const).filter((key) => !fetched[key]);
    const gaps = [
      ...missing,
      ...(fetched.authors.length ? [] : ["authors"]),
      ...(/^\d{4}-\d{2}-\d{2}$/.test(fetched.datePublished) ? [] : ["date"]),
    ];
    if (gaps.length) throw new Error(`${server}'s record of ${doi} has no usable ${gaps.join(", ")}`);
    return fetched;
  }
  throw new Error(`no preprint with DOI ${doi} was found on bioRxiv or medRxiv`);
}
