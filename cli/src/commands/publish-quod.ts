import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { loadCredentials, isToken, saveCredentials, secureUrl, type Credentials } from "../core/credentials.js";
import { byId, loadCrate } from "../core/crate.js";
import { assertWithinLimits, isHostedPath, MAX_REQUEST_BYTES, size } from "../core/hosted.js";
import { hashFile, uploadFiles, type Upload } from "../core/upload.js";
import { fail, fields, mark, paint, styled, warn } from "../core/ui.js";
import { buildCrate } from "./build.js";
import type { PublishOptions } from "./publish-options.js";

const NOT_SIGNED_IN = "Not signed in. Run quod-bio login first.\n(quod-bio publish --to github-pages needs no account.)";
/** What a build adds for its own page. Never uploaded, and not worth a warning. */
const PAGE_ONLY = /^(?:index\.html|\.quod-build\.json|\.nojekyll|assets\/.*|figures\/.*)$/;
/** Folders read from the crate itself: the build only copies what its page shows. */
const FROM_SOURCE = ["assets", "figures"];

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
  404: "not found: the upload is unknown, or this server has no direct upload",
  409: "conflict with an existing publication, or the upload is incomplete or out of date",
  410: "the upload session expired; publish again",
  413: "larger than the server accepts (a file, the request or your storage quota)",
  429: "publication limit reached, or too many unfinished publishes",
};

interface LocalFile { path: string; abs: string; size: number }

/** Regular files under a folder, as crate paths. Links are never followed. */
function walk(root: string, folder: string): LocalFile[] {
  const dir = join(root, folder);
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    if (entry.name.startsWith(".")) return [];
    if (entry.isDirectory()) return walk(root, path);
    if (!entry.isFile()) {
      warn(`${path} is a link and is not uploaded`);
      return [];
    }
    return [{ path, abs: join(dir, entry.name), size: lstatSync(join(dir, entry.name)).size }];
  });
}

/** The base of the server's functions, from a URL naming the base or any publish function. */
function functionsBase(destination: string): (name: string) => string {
  const url = new URL(secureUrl(destination, "publish URL"));
  const base = url.pathname.replace(/\/+$/, "").replace(/\/publish-(?:crate|init|commit)$/, "");
  return (name) => {
    url.pathname = `${base}/${name}`;
    return url.href;
  };
}

function refused(status: number, body: any): number {
  const reason = REASONS[status] ?? (status >= 500 ? "the server is unavailable; try again later" : "unexpected response");
  const detail = body?.error ? `\n${clean(body.error)}` : "";
  const message = `publish failed (HTTP ${status}): ${reason}${detail}`;
  fail(message, `quod-bio: ${message}`);
  return 1;
}

export async function publishQuod(dir: string, options: PublishOptions): Promise<number> {
  let credentials = loadCredentials();
  const refreshing = credentials && refreshSettings(credentials);
  const expiresAt = credentials?.expires_at;
  if (!credentials || (expiresAt !== undefined && expiresAt <= now() && !refreshing)) {
    fail(NOT_SIGNED_IN);
    return 1;
  }

  const supabase = process.env.QUOD_SUPABASE_URL?.replace(/\/+$/, "");
  const destination =
    options.url || process.env.QUOD_PUBLISH_URL || (supabase ? `${supabase}/functions/v1` : credentials.publish_url);
  if (!destination) {
    throw new Error("no publish URL: run quod-bio login again, or pass --url (or set QUOD_PUBLISH_URL)");
  }
  const endpoint = functionsBase(destination);

  // quod.bio only accepts the crate's own slug, so a different one is refused before building or sending.
  const source = loadCrate(dir).crate;
  const declared = source ? byId(source).get("./")?.["quod:slug"] : undefined;
  if (options.slug !== undefined && typeof declared === "string" && options.slug !== declared) {
    throw new Error(
      `--slug "${options.slug}" does not match the crate's quod:slug "${declared}". ` +
        "Drop --slug, or change quod:slug in ro-crate-metadata.json.",
    );
  }

  // Refused here, before a build copies a file that could never be sent.
  const own = FROM_SOURCE.flatMap((folder) => walk(dir, folder));
  assertWithinLimits([...own, ...walk(dir, "data"), ...walk(dir, "graphs")].filter((f) => isHostedPath(f.path)));

  // A repository that is not public may not have chosen an open licence yet.
  const draft = options.visibility === "private" || options.visibility === "unlisted";

  const temp = mkdtempSync(join(tmpdir(), "quod-publish-"));
  try {
    const site = join(temp, "site");
    if (!(await buildCrate(dir, { out: site, skipCheck: options["skip-check"], draft }))) {
      if (!draft && source && !byId(source).get("./")?.license) console.error("A draft without an open licence can be published with --visibility private or unlisted.");
      return 1;
    }

    const built: LocalFile[] = readdirSync(site, { recursive: true, encoding: "utf8" })
      .filter((name) => lstatSync(join(site, name)).isFile())
      .map((name) => {
        const path = name.split(sep).join("/");
        return { path, abs: join(site, name), size: lstatSync(join(site, name)).size };
      });
    for (const { path } of built) {
      if (!isHostedPath(path) && !PAGE_ONLY.test(path)) warn(`${path} is not uploaded to quod.bio`);
    }
    for (const { path } of own) {
      if (!isHostedPath(path) && !/\/(?:quod-|THIRD-PARTY)[^/]*$/.test(path)) {
        warn(`${path} is not uploaded to quod.bio`);
      }
    }
    const files = [...built.filter((f) => !FROM_SOURCE.includes(f.path.split("/")[0]!)), ...own]
      .filter((f) => isHostedPath(f.path))
      .sort((a, b) => (a.path < b.path ? -1 : 1));
    assertWithinLimits(files);

    const crate = JSON.parse(readFileSync(join(site, "ro-crate-metadata.json"), "utf8"));
    const slug = byId(crate).get("./")?.["quod:slug"] ?? options.slug;
    if (typeof slug !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) {
      throw new Error(slug === undefined ? "the crate has no quod:slug; pass --slug" : `invalid slug "${slug}": use a-z, 0-9 and single hyphens`);
    }
    const total = files.reduce((sum, f) => sum + f.size, 0);

    if (options["dry-run"]) {
      const url = `https://quod.bio/${credentials.handle}/${slug}`;
      const rows: [string, string][] = [
        ["target", endpoint("publish-init")],
        ["handle", credentials.handle],
        ["slug", slug],
        ["visibility", options.visibility ?? `unchanged (a new Quod is public)`],
        ["url", paint("lime", url)],
        ["files", String(files.length)],
        ["size", `${total} bytes (${size(total)})`],
      ];
      console.log(
        [
          styled() ? `${mark("warn")} dry run: nothing was sent` : "dry run: nothing was sent",
          styled() ? fields(rows) : rows.map(([label, value]) => `${label.padEnd(12)}${value}`).join("\n"),
          ...files.map((f) => `  ${f.path}  ${paint("dim", size(f.size))}`),
        ].join("\n"),
      );
      return 0;
    }

    const manifest: { path: string; sha256: string; size_bytes: number }[] = [];
    const byHash = new Map<string, LocalFile>();
    for (const file of files) {
      const hashed = await hashFile(file.abs);
      manifest.push({ path: file.path, sha256: hashed.sha256, size_bytes: hashed.size });
      byHash.set(hashed.sha256, { ...file, size: hashed.size });
    }
    const request = JSON.stringify({
      slug,
      visibility: options.visibility,
      handle: credentials.handle,
      files: manifest,
      crate_metadata: crate,
    });
    if (Buffer.byteLength(request) > MAX_REQUEST_BYTES) {
      throw new Error(
        `the file list and ro-crate-metadata.json come to ${size(Buffer.byteLength(request))}; ` +
          `quod.bio accepts at most ${size(MAX_REQUEST_BYTES)}. Use fewer files or a smaller descriptor.`,
      );
    }

    /** POSTs as the signed-in user, refreshing an expired or refused session once. */
    const call = async (name: string, json: string) => {
      let refreshed = false;
      const renew = async () => {
        refreshed = true;
        credentials = await refresh(credentials!, refreshSettings(credentials!)!);
      };
      // Refresh a minute early, so the token does not run out on the way.
      if (credentials!.expires_at !== undefined && credentials!.expires_at <= now() + 60 && refreshing) await renew();
      for (;;) {
        const result = await post(
          endpoint(name),
          { headers: { authorization: `Bearer ${credentials!.access_token}`, "content-type": "application/json" }, body: json },
          10 * 60_000,
        );
        if (result.status !== 401 || refreshed || !refreshing) return result;
        await renew();
      }
    };

    const init = await call("publish-init", request);
    const { upload_id, next_version, existing_hashes, upload_urls } = init.body ?? {};
    if (init.status !== 200 || init.body?.ok !== true) return refused(init.status, init.body);
    if (typeof upload_id !== "string" || !Array.isArray(existing_hashes) || !Array.isArray(upload_urls)) {
      throw new Error("publish-init sent an unexpected response");
    }

    const uploads: Upload[] = upload_urls.map((entry: any) => {
      const file = byHash.get(entry?.sha256);
      if (!file || typeof entry.signed_url !== "string" || typeof entry.content_type !== "string") {
        throw new Error("publish-init asked for a file that is not in the crate");
      }
      return { path: file.path, abs: file.abs, size: file.size, url: entry.signed_url, contentType: entry.content_type };
    });
    const existing = new Set(existing_hashes);
    const reused = manifest.filter((f) => existing.has(f.sha256)).length;
    const bytes = uploads.reduce((sum, u) => sum + u.size, 0);
    const plural = (n: number) => (n === 1 ? "" : "s");
    console.log(
      `v${clean(next_version)}: uploading ${uploads.length} new file${plural(uploads.length)} (${size(bytes)}), ` +
        `reusing ${reused} unchanged file${plural(reused)}`,
    );
    await uploadFiles(uploads);

    const commit = await call("publish-commit", JSON.stringify({ upload_id }));
    const result = commit.body;
    if (commit.status !== 200 || result?.ok !== true) return refused(commit.status, result);
    const summary =
      `v${clean(result.version)} · ${clean(result.visibility)} · ` +
      `${clean(result.uploaded_count)} uploaded, ${clean(result.deduped_count)} deduped`;
    if (styled()) {
      const urls: [string, string][] = [
        ["Live URL", paint("lime", clean(result.url))],
        ["Version URL", clean(result.version_url)],
      ];
      console.log(`${mark("ok")} Published ${summary}\n${fields(urls)}`);
    } else {
      console.log(`Canonical URL: ${clean(result.url)}\nVersion URL:   ${clean(result.version_url)}\n${summary}`);
    }
    if (result.unlisted_url) {
      console.log(
        "\nShareable unlisted link (shown once — save it or rotate later in quod.bio/dashboard): " +
          clean(result.unlisted_url),
      );
    }
    return 0;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
