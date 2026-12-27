import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, sep } from "node:path";
import { loadCredentials, isToken, saveCredentials, secureUrl, type Credentials } from "../core/credentials.js";
import { byId, loadCrate } from "../core/crate.js";
import { buildCrate } from "./build.js";
import type { PublishOptions } from "./publish-options.js";

/** The hosted service's cap on the size of one crate. */
const HOSTED_LIMIT = 50 * 1024 * 1024;
const NOT_SIGNED_IN = "Not signed in. Run quod-bio login first.";

const UPLOADED =
  /^(?:ro-crate-metadata\.json|preprint\.json|manuscript\.md|PROMPT\.md|README\.md|croissant\.json|llms\.txt|data\/[^/]+|graphs\/[^/]+\.js|figures\/[^/]+|assets\/(?!quod-|THIRD-PARTY)[^/]+\.(?:png|jpe?g|gif|webp))$/i;
/** What a build adds for its own page. Never uploaded, and not worth a warning. */
const PAGE_ONLY = /^(?:index\.html|\.quod-build\.json|\.nojekyll|assets\/.*)$/;

const TYPES: Record<string, string> = {
  ".json": "application/json", ".js": "text/javascript", ".csv": "text/csv", ".md": "text/markdown",
  ".txt": "text/plain", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
};

const size = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;

/** Text from a server, made safe to print. */
const clean = (text: unknown) => String(text).replace(/\p{Cc}+/gu, " ").slice(0, 500);

const now = () => Date.now() / 1000;

interface Refresh { url: string; anonKey: string; token: string }

function refreshSettings(credentials: Credentials): Refresh | undefined {
  const base = process.env.QUOD_SUPABASE_URL?.replace(/\/+$/, "");
  const url = base ? `${base}/auth/v1/token` : credentials.token_url;
  const anonKey = process.env.QUOD_SUPABASE_ANON_KEY || credentials.anon_key;
  const token = credentials.refresh_token;
  return url && anonKey && token ? { url, anonKey, token } : undefined;
}

async function post(url: string, init: RequestInit, timeout: number): Promise<{ status: number; body: any }> {
  try {
    // A redirect could carry the token somewhere else, so none is followed.
    const response = await fetch(url, { ...init, method: "POST", redirect: "error", signal: AbortSignal.timeout(timeout) });
    const body = await response.json().catch(() => undefined);
    return { status: response.status, body };
  } catch (error) {
    const { message, cause } = error as Error & { cause?: Error };
    throw new Error(`could not reach ${url}: ${cause?.message || message}`);
  }
}

async function refresh(credentials: Credentials, { url, anonKey, token }: Refresh): Promise<Credentials> {
  const target = new URL(secureUrl(url, "token URL"));
  target.searchParams.set("grant_type", "refresh_token");
  const { status, body } = await post(
    target.href,
    { headers: { apikey: anonKey, "content-type": "application/json" }, body: JSON.stringify({ refresh_token: token }) },
    30_000,
  );
  if (status >= 400 && status < 500 && status !== 429) throw new Error(NOT_SIGNED_IN);
  if (status !== 200 || !isToken(body?.access_token)) throw new Error(`could not refresh the session (HTTP ${status}); try again`);
  const expiresAt = Number(body.expires_at ?? (body.expires_in ? now() + Number(body.expires_in) : NaN));
  const next: Credentials = {
    ...credentials,
    access_token: body.access_token,
    // Refresh tokens are single use, so the new one must be kept.
    refresh_token: isToken(body.refresh_token) ? body.refresh_token : token,
  };
  if (Number.isFinite(expiresAt)) next.expires_at = Math.floor(expiresAt);
  else delete next.expires_at;
  saveCredentials(next);
  return next;
}

const REASONS: Record<number, string> = {
  400: "the server rejected the crate",
  401: "your session was not accepted; run quod-bio login again",
  403: "not allowed: you can only publish under your own handle",
  409: "conflict with an existing publication",
  413: "the crate is larger than the server accepts (50 MB on quod.bio)",
  429: "publication limit reached (25 on quod.bio)",
};

export async function publishQuod(dir: string, options: PublishOptions): Promise<number> {
  let credentials = loadCredentials();
  const refreshing = credentials && refreshSettings(credentials);
  const expiresAt = credentials?.expires_at;
  // Refresh a minute early, so the token does not run out during the upload.
  const stale = expiresAt !== undefined && expiresAt <= now() + 60;
  if (!credentials || (expiresAt !== undefined && expiresAt <= now() && !refreshing)) {
    console.error(NOT_SIGNED_IN);
    return 1;
  }

  const supabase = process.env.QUOD_SUPABASE_URL?.replace(/\/+$/, "");
  const override =
    options.url || process.env.QUOD_PUBLISH_URL || (supabase ? `${supabase}/functions/v1/publish-crate` : undefined);
  const destination = override || credentials.publish_url;
  if (!destination) {
    throw new Error("no publish URL: run quod-bio login again, or pass --url (or set QUOD_PUBLISH_URL)");
  }
  const target = secureUrl(destination, "publish URL");

  // quod.bio only accepts the crate's own slug, so a different one is refused before building or sending.
  const source = loadCrate(dir).crate;
  const declared = source ? byId(source).get("./")?.["quod:slug"] : undefined;
  if (options.slug !== undefined && typeof declared === "string" && options.slug !== declared) {
    throw new Error(
      `--slug "${options.slug}" does not match the crate's quod:slug "${declared}". ` +
        "Drop --slug, or change quod:slug in ro-crate-metadata.json.",
    );
  }

  const temp = mkdtempSync(join(tmpdir(), "quod-publish-"));
  try {
    const site = join(temp, "site");
    if (!(await buildCrate(dir, { out: site, skipCheck: options["skip-check"] }))) return 1;

    const built = readdirSync(site, { recursive: true, encoding: "utf8" })
      .filter((name) => lstatSync(join(site, name)).isFile())
      .map((name) => name.split(sep).join("/"))
      .sort();
    const files = built.filter((name) => UPLOADED.test(name));
    for (const name of built) {
      if (!UPLOADED.test(name) && !PAGE_ONLY.test(name)) console.error(`warning  ${name} is not uploaded to quod.bio`);
    }

    const crate = JSON.parse(readFileSync(join(site, "ro-crate-metadata.json"), "utf8"));
    const slug = byId(crate).get("./")?.["quod:slug"] ?? options.slug;
    if (typeof slug !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) {
      throw new Error(slug === undefined ? "the crate has no quod:slug; pass --slug" : `invalid slug "${slug}": use a-z, 0-9 and single hyphens`);
    }

    const total = files.reduce((sum, name) => sum + lstatSync(join(site, name)).size, 0);
    if (total > HOSTED_LIMIT) {
      const message = `the crate is ${size(total)}; quod.bio accepts at most 50 MB`;
      // A server named by the user may allow more, so let it decide.
      if (!override) throw new Error(`${message}. For a self-hosted server with a higher limit, pass --url.`);
      console.error(`warning  ${message}`);
    }

    if (options["dry-run"]) {
      console.log(
        [
          "dry run: nothing was sent",
          `target  ${target}`,
          `handle  ${credentials.handle}`,
          `slug    ${slug}`,
          `files   ${files.length}`,
          `size    ${total} bytes (${size(total)})`,
          ...files.map((file) => `  ${file}`),
        ].join("\n"),
      );
      return 0;
    }

    if (stale && refreshing) credentials = await refresh(credentials, refreshing);

    const form = new FormData();
    form.append("slug", slug);
    form.append("handle", credentials.handle);
    for (const name of files) {
      const type = TYPES[extname(name).toLowerCase()] ?? "application/octet-stream";
      form.append(name, new Blob([readFileSync(join(site, name))], { type }), basename(name));
    }
    const { status, body } = await post(
      target,
      { headers: { authorization: `Bearer ${credentials.access_token}` }, body: form },
      10 * 60_000,
    );

    if ((status === 200 || status === 201) && body?.ok === true) {
      console.log(`published to ${clean(body.url ?? `https://quod.bio/p/${credentials.handle}/${slug}`)}`);
      console.log(`${status === 201 ? "new publication" : "updated"}, ${size(Number(body.size_bytes ?? total))}`);
      return 0;
    }
    const reason = REASONS[status] ?? (status >= 500 ? "the server is unavailable; try again later" : "unexpected response");
    const detail = body?.error ? `\n${clean(body.error)}` : "";
    console.error(`quod-bio: publish failed (HTTP ${status}): ${reason}${detail}`);
    return 1;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
