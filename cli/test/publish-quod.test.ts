import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { assertWithinLimits, isHostedPath } from "../src/core/hosted.js";

const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "quod-publish-quod-test-"));
const ANON = "public-anon-key";

/*
 * A stand-in for Supabase Auth, publish-init, signed storage uploads and publish-commit, following
 * their contracts: a token names one account, which owns one handle and its own blobs.
 */
const accessTokens = new Map<string, string>();
const refreshTokens = new Map<string, string>();
interface Entry { path: string; sha256: string; size_bytes: number }
interface Publication { owner: string; visibility: string; version: number; files: string[] }
interface Pending { owner: string; handle: string; slug: string; visibility: string; version: number; files: Entry[] }
const publications = new Map<string, Publication>();
const blobs = new Map<string, Buffer>();
const committed = new Set<string>();
const pending = new Map<string, Pending>();
const signed = new Map<string, { key: string; path: string; contentType: string }>();
let requests: { method: string; path: string; body?: any }[] = [];
let puts: { path: string; type: string; length: string; authorization?: string; bytes: number }[] = [];
/** Answers that replace the normal one, by step, used up in order. */
let forced: Partial<Record<"init" | "put" | "commit", { status: number; error: string; stored?: boolean }[]>> = {};
let origin = "";

const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const TYPES: Record<string, string> = {
  json: "application/json", md: "text/markdown", txt: "text/plain", csv: "text/csv", js: "text/javascript", png: "image/png",
};

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url!, origin);
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const reply = (status: number, data: object) => {
    response.writeHead(status, { "content-type": "application/json", connection: "close" });
    response.end(JSON.stringify(data));
  };
  const fail = (status: number, error: string) => reply(status, { ok: false, error });

  if (url.pathname === "/auth/v1/token") {
    requests.push({ method: request.method!, path: url.pathname });
    const token = JSON.parse(body.toString()).refresh_token;
    const account = refreshTokens.get(token);
    if (!account || request.headers.apikey !== ANON || url.searchParams.get("grant_type") !== "refresh_token") {
      return reply(400, { error: "invalid_grant" });
    }
    refreshTokens.delete(token);
    accessTokens.set(`${account}-access-2`, account);
    refreshTokens.set(`${account}-refresh-2`, account);
    return reply(200, { access_token: `${account}-access-2`, refresh_token: `${account}-refresh-2`, expires_in: 3600 });
  }

  if (url.pathname.startsWith("/storage/")) {
    requests.push({ method: request.method!, path: url.pathname });
    const target = signed.get(url.searchParams.get("token") ?? "");
    puts.push({
      path: target?.path ?? "?",
      type: request.headers["content-type"]!,
      length: request.headers["content-length"]!,
      authorization: request.headers.authorization,
      bytes: body.length,
    });
    if (!target || request.method !== "PUT") return fail(400, "bad signed URL");
    const force = forced.put?.shift();
    if (force) {
      if (force.stored) blobs.set(target.key, body);
      return fail(force.status, force.error);
    }
    if (blobs.has(target.key)) return reply(400, { statusCode: "409", error: "Duplicate", message: "already exists" });
    blobs.set(target.key, body);
    return reply(200, { Key: target.key });
  }

  const data = JSON.parse(body.toString());
  requests.push({ method: request.method!, path: url.pathname, body: data });
  const step = url.pathname === "/functions/v1/publish-init" ? "init" : url.pathname === "/functions/v1/publish-commit" ? "commit" : undefined;
  if (!step) return fail(404, "no such function");
  const force = forced[step]?.shift();
  if (force) return fail(force.status, force.error);
  const account = accessTokens.get(request.headers.authorization?.replace(/^Bearer /, "") ?? "");
  if (!account) return fail(401, "Session is invalid or expired.");

  if (step === "init") {
    const { slug, visibility, handle, files } = data;
    if (handle !== account) return fail(403, "You can only publish under your own handle.");
    const existing = publications.get(`${handle}/${slug}`);
    const wanted = visibility ?? existing?.visibility ?? "public";
    if (existing && wanted !== existing.visibility) return fail(409, `This repository is ${existing.visibility}.`);
    const root = data.crate_metadata["@graph"].find((e: any) => e["@id"] === "./");
    if (visibility === "public" && !root.license) return fail(400, "The root license must be CC BY 4.0 or CC0 1.0.");
    const id = randomUUID();
    const version = (existing?.version ?? 0) + 1;
    pending.set(id, { owner: account, handle, slug, visibility: wanted, version, files });
    const unique = [...new Map((files as Entry[]).map((f) => [f.sha256, f])).values()];
    const upload_urls = unique
      .filter((f) => !blobs.has(`${account}/${f.sha256}`))
      .map((f) => {
        const token = randomUUID();
        const contentType = TYPES[f.path.slice(f.path.lastIndexOf(".") + 1)]!;
        signed.set(token, { key: `${account}/${f.sha256}`, path: f.path, contentType });
        return { sha256: f.sha256, path: f.path, content_type: contentType, signed_url: `${origin}/storage/v1/upload?token=${token}`, token };
      });
    return reply(200, {
      ok: true, upload_id: id, target_bucket: "bucket", next_version: version,
      existing_hashes: unique.map((f) => f.sha256).filter((hash) => committed.has(`${account}/${hash}`)),
      upload_urls,
    });
  }

  const upload = pending.get(data.upload_id);
  if (!upload || upload.owner !== account) return fail(404, "Unknown or already committed upload_id.");
  let uploaded = 0;
  let deduped = 0;
  for (const hash of new Set(upload.files.map((f) => f.sha256))) {
    const key = `${account}/${hash}`;
    const file = upload.files.find((f) => f.sha256 === hash)!;
    const stored = blobs.get(key);
    if (!stored) return fail(409, `${file.path} has not been uploaded.`);
    if (stored.length !== file.size_bytes || sha(stored) !== hash) return fail(409, `${file.path} does not match its sha256.`);
    if (committed.has(key)) deduped++;
    else uploaded++;
    committed.add(key);
  }
  pending.delete(data.upload_id);
  const name = `${upload.handle}/${upload.slug}`;
  const existed = publications.has(name);
  publications.set(name, { owner: account, visibility: upload.visibility, version: upload.version, files: upload.files.map((f) => f.path) });
  const site = `https://quod.bio/${name}`;
  reply(200, {
    ok: true, handle: upload.handle, slug: upload.slug, version: upload.version, visibility: upload.visibility,
    url: site, version_url: `${site}/v/${upload.version}`,
    ...(!existed && upload.visibility === "unlisted" ? { unlisted_url: `${site}?token=secret-token` } : {}),
    deduped_count: deduped, uploaded_count: uploaded,
  });
}

const server = createServer((request, response) => void handle(request, response));

interface Result { status: number | null; stdout: string; stderr: string }

/** Runs the CLI without blocking the mock server, which lives in this process. */
function start(config: string, args: string[], env: Record<string, string> = {}) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("QUOD_")));
  const child = spawn(process.execPath, [cli, ...args], { env: { ...clean, QUOD_CONFIG_DIR: config, ...env } });
  const result = { status: null as number | null, stdout: "", stderr: "" };
  child.stdout.on("data", (chunk) => (result.stdout += chunk));
  child.stderr.on("data", (chunk) => (result.stderr += chunk));
  const done = new Promise<Result>((resolve) => child.once("close", (status) => resolve({ ...result, status })));
  return { child, result, done };
}

const run = (config: string, args: string[], env?: Record<string, string>) => start(config, args, env).done;
const publish = (config: string, dir: string, ...args: string[]) => run(config, ["publish", dir, "--to", "quod", ...args]);

/** Signs in through the real callback, as the auth page would. */
async function signIn(account: string, extra: Record<string, unknown> = {}): Promise<string> {
  const config = mkdtempSync(join(temp, `${account}-`));
  const { child, result, done } = start(config, ["login", "--no-browser", "--auth-url", `${origin}/auth`]);
  try {
    for (let i = 0; i < 400 && !/state=[0-9a-f]+/.test(result.stdout); i++) await new Promise((r) => setTimeout(r, 50));
    const page = new URL(/^ {2}(http\S+)$/m.exec(result.stdout)![1]!);
    accessTokens.set(`${account}-access`, account);
    refreshTokens.set(`${account}-refresh`, account);
    // A form post, as the auth page sends it.
    const fields = {
      state: page.searchParams.get("state"),
      handle: account,
      access_token: `${account}-access`,
      refresh_token: `${account}-refresh`,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      publish_url: `${origin}/functions/v1/publish-crate`,
      auth_refresh_url: `${origin}/auth/v1/token`,
      anon_key: ANON,
      ...extra,
    };
    const response = await fetch(page.searchParams.get("cli_redirect")!, {
      method: "POST",
      headers: { origin },
      redirect: "manual",
      body: new URLSearchParams(Object.entries(fields).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])),
    });
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), `${origin}/auth?done=1&handle=${account}`);
    assert.equal((await done).status, 0, result.stderr);
  } finally {
    child.kill();
  }
  return config;
}

async function quod(slug: string): Promise<string> {
  const dir = join(temp, `crate-${slug}`);
  const result = await run(temp, ["init", dir, "--slug", slug]);
  assert.equal(result.status, 0, result.stderr);
  return dir;
}

const EXPECTED = [
  "PROMPT.md", "README.md", "croissant.json", "data/example.csv", "data/example.json", "data/example.schema.json",
  "graphs/overview.js", "llms.txt", "preprint.json", "ro-crate-metadata.json",
];

before(async () => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
beforeEach(() => {
  requests = [];
  puts = [];
  forced = {};
  publications.clear();
  blobs.clear();
  committed.clear();
  pending.clear();
  signed.clear();
  accessTokens.clear();
  refreshTokens.clear();
});
after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(temp, { recursive: true, force: true });
});

const paths = () => requests.map((r) => r.path.replace(/^\/(functions|storage)\/v1\//, ""));
const inits = () => requests.filter((r) => r.path.endsWith("/publish-init")).map((r) => r.body);

/** Turns a starter crate into one with a manuscript and a figure in assets/. */
function addManuscript(dir: string): void {
  rmSync(join(dir, "preprint.json"));
  const path = join(dir, "ro-crate-metadata.json");
  const crate = JSON.parse(readFileSync(path, "utf8"));
  const root = crate["@graph"].find((e: any) => e["@id"] === "./");
  root.hasPart = [...root.hasPart.filter((p: any) => p["@id"] !== "preprint.json"), { "@id": "manuscript.md" }];
  crate["@graph"] = crate["@graph"].filter((e: any) => e["@id"] !== "preprint.json");
  crate["@graph"].push({ "@id": "manuscript.md", "@type": "File", name: "Manuscript", encodingFormat: "text/markdown" });
  writeFileSync(path, JSON.stringify(crate, null, 2));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "assets/plot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  writeFileSync(join(dir, "manuscript.md"), "## Results\n\n![A plot](assets/plot.png)\n");
}

function removeLicence(dir: string): void {
  const path = join(dir, "ro-crate-metadata.json");
  const crate = JSON.parse(readFileSync(path, "utf8"));
  delete crate["@graph"].find((e: any) => e["@id"] === "./").license;
  writeFileSync(path, JSON.stringify(crate, null, 2));
}

test("publish-init, direct uploads and publish-commit; then only what changed is uploaded", { timeout: 120_000 }, async () => {
  const config = await signIn("alice");
  const dir = await quod("paper");
  addManuscript(dir);
  writeFileSync(join(dir, "assets/quod-viewer.json"), "{}");
  writeFileSync(join(dir, "data/big.csv.gz"), Buffer.alloc(3 * 1024 * 1024, 7));
  const meta = join(dir, "ro-crate-metadata.json");
  const crate = JSON.parse(readFileSync(meta, "utf8"));
  crate["@graph"].find((e: any) => e["@id"] === "./").hasPart.push({ "@id": "data/big.csv.gz" });
  const sources = crate["@graph"].find((e: any) => e["@id"] === "data/example.csv")["quod:sources"];
  crate["@graph"].push({ "@id": "data/big.csv.gz", "@type": "File", name: "Big", description: "Big", "quod:sources": sources, "quod:fileKey": "big", encodingFormat: "application/gzip" });
  writeFileSync(meta, JSON.stringify(crate));
  TYPES.gz = "application/gzip";

  const first = await publish(config, dir);
  assert.equal(first.status, 0, first.stderr);
  const [init] = inits();
  const sent: string[] = init.files.map((f: Entry) => f.path);
  for (const path of ["manuscript.md", "assets/plot.png", "data/example.json", "data/big.csv.gz", "croissant.json", "llms.txt"]) {
    assert.ok(sent.includes(path), path);
  }
  assert.ok(!sent.some((path) => /quod-|^index\.html|THIRD-PARTY|^preprint/.test(path)), sent.join());
  assert.equal(init.slug, "paper");
  assert.equal(init.handle, "alice");
  assert.ok(!("visibility" in init));
  assert.ok(init.crate_metadata["@graph"]);
  assert.equal(init.files.find((f: Entry) => f.path === "data/big.csv.gz").sha256, sha(Buffer.alloc(3 * 1024 * 1024, 7)));
  assert.equal(puts.length, sent.length);
  for (const put of puts) {
    assert.equal(Number(put.length), put.bytes, put.path);
    assert.equal(put.authorization, undefined);
  }
  assert.equal(puts.find((p) => p.path === "assets/plot.png")!.type, "image/png");
  assert.equal(paths()[0], "publish-init");
  assert.equal(paths().at(-1), "publish-commit");
  assert.match(first.stdout, new RegExp(`^v1: uploading ${sent.length} new files \\(.*\\), reusing 0 unchanged files$`, "m"));
  assert.match(first.stdout, /^uploaded assets\/plot\.png \(7 B\) \[\d+\/\d+\]$/m);
  assert.match(first.stdout, /^Canonical URL: https:\/\/quod\.bio\/alice\/paper$/m);
  assert.match(first.stdout, /^Version URL: {3}https:\/\/quod\.bio\/alice\/paper\/v\/1$/m);
  assert.match(first.stdout, new RegExp(`^v1 · public · ${sent.length} uploaded, 0 deduped$`, "m"));
  assert.doesNotMatch(first.stdout, /unlisted/);

  puts = [];
  const second = await publish(config, dir);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(puts.length, 0);
  assert.match(second.stdout, new RegExp(`^v2: uploading 0 new files \\(0 B\\), reusing ${sent.length} unchanged files$`, "m"));
  assert.match(second.stdout, new RegExp(`^v2 · public · 0 uploaded, ${sent.length} deduped$`, "m"));

  writeFileSync(join(dir, "assets/plot.png"), "changed");
  const third = await publish(config, dir);
  assert.equal(third.status, 0, third.stderr);
  assert.deepEqual(puts.map((p) => p.path), ["assets/plot.png"]);
});

test("two accounts publish their own crates and cannot write each other's", { timeout: 120_000 }, async () => {
  const [alice, bob] = [await signIn("alice"), await signIn("bob")];
  const [mine, theirs] = [await quod("alices-paper"), await quod("bobs-paper")];
  assert.equal((await publish(alice, mine)).status, 0);
  puts = [];
  // Another account's identical files are not reused.
  assert.equal((await publish(bob, theirs)).status, 0);
  assert.equal(puts.length, EXPECTED.length);
  assert.deepEqual(publications.get("alice/alices-paper")!.files, EXPECTED);
  assert.equal(publications.get("bob/bobs-paper")!.owner, "bob");

  // Bob's session claiming Alice's handle, which only an edited credentials file can do.
  const path = join(bob, "credentials.json");
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), handle: "alice" }));
  const before = structuredClone(publications.get("alice/alices-paper"));
  const copy = join(temp, "bobs-copy");
  assert.equal((await run(temp, ["init", copy, "--slug", "alices-paper"])).status, 0);
  puts = [];
  const attack = await publish(bob, copy);
  assert.equal(attack.status, 1);
  assert.match(attack.stderr, /HTTP 403/);
  assert.match(attack.stderr, /only publish under your own handle/);
  assert.doesNotMatch(attack.stdout, /quod\.bio/);
  assert.equal(puts.length, 0);
  assert.deepEqual(publications.get("alice/alices-paper"), before);
});

test("--visibility is sent, kept when omitted, and the unlisted link is shown once", { timeout: 120_000 }, async () => {
  const config = await signIn("alice");
  const hidden = await quod("hidden");
  const first = await publish(config, hidden, "--visibility", "private");
  assert.equal(first.status, 0, first.stderr);
  assert.equal(inits()[0].visibility, "private");
  assert.match(first.stdout, /^v1 · private · /m);
  const again = await publish(config, hidden);
  assert.equal(again.status, 0, again.stderr);
  assert.ok(!("visibility" in inits()[1]));
  assert.match(again.stdout, /^v2 · private · /m);
  const flip = await publish(config, hidden, "--visibility", "public");
  assert.equal(flip.status, 1);
  assert.match(flip.stderr, /HTTP 409[\s\S]*This repository is private/);

  const shared = await quod("shared");
  const unlisted = await publish(config, shared, "--visibility", "unlisted");
  assert.equal(unlisted.status, 0, unlisted.stderr);
  assert.match(unlisted.stdout, /^Shareable unlisted link \(shown once — save it or rotate later in quod\.bio\/dashboard\): https:\/\/quod\.bio\/alice\/shared\?token=secret-token$/m);
  assert.doesNotMatch((await publish(config, shared)).stdout, /token=/);
});

test("only a private or unlisted crate may lack an open licence", { timeout: 120_000 }, async () => {
  const config = await signIn("alice");
  const dir = await quod("draft");
  removeLicence(dir);
  for (const extra of [[], ["--visibility", "public"]]) {
    const result = await publish(config, dir, ...extra);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /license/);
  }
  assert.equal(requests.length, 0);
  for (const visibility of ["private", "unlisted"]) {
    const result = await publish(config, dir, "--visibility", visibility, "--dry-run");
    assert.equal(result.status, 0, result.stderr);
  }
  const sent = await publish(config, dir, "--visibility", "private");
  assert.equal(sent.status, 0, sent.stderr);
});

test("an invalid --visibility, or one for GitHub Pages, is refused", { timeout: 60_000 }, async () => {
  const config = await signIn("alice");
  const dir = await quod("flags");
  const invalid = await publish(config, dir, "--visibility", "secret");
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /invalid --visibility "secret": use public, unlisted or private/);
  const pages = await run(config, ["publish", dir, "--to", "github-pages", "--visibility", "private"]);
  assert.equal(pages.status, 1);
  assert.match(pages.stderr, /--visibility only applies to --to quod/);
  assert.equal(requests.length, 0);
});

test("--dry-run makes no network call, not even a token refresh", { timeout: 60_000 }, async () => {
  const config = await signIn("alice", { expires_at: 1 });
  const dir = await quod("dry");
  const dry = await publish(config, dir, "--dry-run", "--visibility", "unlisted");
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, new RegExp(`^target {6}${origin}/functions/v1/publish-init$`, "m"));
  assert.match(dry.stdout, /^visibility {2}unlisted$/m);
  assert.match(dry.stdout, /^url {9}https:\/\/quod\.bio\/alice\/dry$/m);
  assert.match(dry.stdout, /^files {7}10$/m);
  assert.match(dry.stdout, /^size {8}\d+ bytes/m);
  assert.doesNotMatch(dry.stdout, /index\.html|assets\//);
  assert.equal(requests.length, 0);
});

test("the functions base is found from any publish URL, by login, flag or environment", { timeout: 120_000 }, async () => {
  const dir = await quod("urls");
  for (const name of ["", "/", "/publish-crate", "/publish-init"]) {
    const config = await signIn("alice", { publish_url: `${origin}/functions/v1${name}` });
    requests = [];
    const result = await publish(config, dir);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(paths()[0], "publish-init", name);
    assert.equal(paths().at(-1), "publish-commit", name);
  }
  const config = await signIn("alice", { publish_url: `${origin}/elsewhere/publish-crate` });
  for (const [args, env] of [
    [["--url", `${origin}/functions/v1/publish-crate`], {}],
    [[], { QUOD_PUBLISH_URL: `${origin}/functions/v1` }],
    [[], { QUOD_SUPABASE_URL: origin }],
  ] as const) {
    const result = await run(config, ["publish", dir, "--to", "quod", ...args], env);
    assert.equal(result.status, 0, result.stderr);
  }
  const insecure = await publish(config, dir, "--url", "http://evil.example/publish");
  assert.equal(insecure.status, 1);
  assert.match(insecure.stderr, /must use https/);
});

test("a failed upload is retried on 503, and a lost answer is not an error", { timeout: 120_000 }, async () => {
  const config = await signIn("alice");
  const dir = await quod("flaky");
  forced.put = [{ status: 503, error: "busy" }];
  const retried = await publish(config, dir);
  assert.equal(retried.status, 0, retried.stderr);
  assert.match(retried.stderr, /warning {2}upload of \S+ failed \(HTTP 503.*; retrying/);
  assert.equal(puts.length, EXPECTED.length + 1);

  blobs.clear();
  committed.clear();
  forced.put = [{ status: 502, error: "lost", stored: true }];
  const lost = await publish(config, dir);
  assert.equal(lost.status, 0, lost.stderr);
});

test("an upload that keeps failing, or is refused, stops before publish-commit", { timeout: 120_000 }, async () => {
  const config = await signIn("alice");
  const dir = await quod("broken");
  for (const [status, attempts] of [[503, 3], [403, 1]] as const) {
    requests = [];
    puts = [];
    forced.put = Array.from({ length: 100 }, () => ({ status, error: "no" }));
    const result = await publish(config, dir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`could not upload \\S+: HTTP ${status}`));
    assert.ok(!paths().includes("publish-commit"));
    for (const { path } of puts) assert.ok(puts.filter((p) => p.path === path).length <= attempts, path);
  }
});

test("publishing without a login, a publish URL or a valid crate fails before any request", { timeout: 60_000 }, async () => {
  const dir = await quod("stops");
  const none = await publish(join(temp, "nobody"), dir);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /Not signed in\. Run quod-bio login first\./);

  const expired = await signIn("alice", { expires_at: 1, refresh_token: undefined });
  assert.match((await publish(expired, dir)).stderr, /Not signed in/);

  const nowhere = await signIn("alice", { publish_url: undefined });
  assert.match((await publish(nowhere, dir)).stderr, /no publish URL/);

  const config = await signIn("alice");
  writeFileSync(join(dir, "data/example.csv"), "broken\n");
  assert.equal((await publish(config, dir)).status, 1);
  assert.equal(requests.length, 0);
});

test("a --slug other than the crate's quod:slug stops before anything is sent", { timeout: 60_000 }, async () => {
  const config = await signIn("alice", { expires_at: 1 });
  const dir = await quod("own-slug");
  for (const extra of [[], ["--dry-run"]]) {
    const result = await publish(config, dir, "--slug", "another", ...extra);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--slug "another" does not match the crate's quod:slug "own-slug"\. Drop --slug/);
  }
  assert.equal(requests.length, 0);
  const same = await publish(config, dir, "--slug", "own-slug", "--dry-run");
  assert.equal(same.status, 0, same.stderr);
});

test("an expired or refused token is refreshed and the new tokens are stored", { timeout: 120_000 }, async () => {
  const config = await signIn("alice", { expires_at: 1 });
  accessTokens.delete("alice-access");
  const dir = await quod("refresh");
  const result = await publish(config, dir);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(paths().slice(0, 2), ["/auth/v1/token", "publish-init"]);
  const stored = JSON.parse(readFileSync(join(config, "credentials.json"), "utf8"));
  assert.equal(stored.access_token, "alice-access-2");
  assert.equal(stored.refresh_token, "alice-refresh-2");
  assert.equal(stored.handle, "alice");
  assert.ok(stored.expires_at > Date.now() / 1000 + 3000);

  // A 401 for a token not yet expired: refreshed once, and the request repeated.
  for (const step of ["init", "commit"] as const) {
    const fresh = await signIn("bob");
    requests = [];
    forced = { [step]: [{ status: 401, error: "expired" }] };
    const retried = await publish(fresh, dir);
    assert.equal(retried.status, 0, retried.stderr);
    assert.equal(paths().filter((p) => p === "/auth/v1/token").length, 1);
    assert.equal(paths().filter((p) => p === `publish-${step}`).length, 2);
  }

  const revoked = await signIn("bob", { expires_at: 1 });
  refreshTokens.clear();
  const failed = await publish(revoked, dir);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /Not signed in/);
});

test("server errors are reported clearly", { timeout: 120_000 }, async () => {
  const config = await signIn("alice", { refresh_token: undefined });
  const dir = await quod("errors");
  for (const step of ["init", "commit"] as const) {
    for (const [status, message] of [
      [400, /rejected the crate/],
      [401, /run quod-bio login again/],
      [409, /conflict/],
      [413, /larger than the server accepts/],
      [429, /publication limit reached/],
      [503, /server is unavailable/],
    ] as const) {
      forced = { [step]: [{ status, error: `server says ${status}` }] };
      const result = await publish(config, dir);
      assert.equal(result.status, 1, `${step} ${status}`);
      assert.match(result.stderr, message);
      assert.match(result.stderr, new RegExp(`server says ${status}`));
      assert.doesNotMatch(result.stdout, /Canonical URL/);
    }
  }
});

test("limits and paths match the server's, and are checked before anything is sent", { timeout: 60_000 }, async () => {
  const file = (path: string, size = 1) => ({ path, size });
  assert.doesNotThrow(() => assertWithinLimits([file("data/a.parquet", 5_368_709_120), file("preprint.json", 5_242_880)]));
  assert.throws(() => assertWithinLimits([file("data/a.parquet", 5_368_709_121)]), /data\/a\.parquet is 5\.00 GB.*limit/);
  assert.throws(() => assertWithinLimits([file("ro-crate-metadata.json", 5_242_881)]), /limit for this file is 5\.0 MB/);
  assert.throws(() => assertWithinLimits(Array.from({ length: 1001 }, (_, i) => file(`data/${i}.csv`))), /at most 1000/);
  for (const path of ["manuscript.md", "assets/a/b.png", "data/a.csv.gz", "figures/f.webp", "graphs/g.js"]) assert.ok(isHostedPath(path), path);
  for (const path of ["index.html", "assets/a.svg", "assets/a.PNG", "assets/quod-page.js", "assets/quod-x.json", "assets/THIRD-PARTY.txt", "data/.env", "data/../x.csv"]) {
    assert.ok(!isHostedPath(path), path);
  }

  const config = await signIn("alice");
  const dir = await quod("limits");
  mkdirSync(join(dir, "assets"));
  for (let i = 0; i < 1001; i++) writeFileSync(join(dir, `assets/${i}.txt`), "");
  const result = await publish(config, dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /at most 1000/);
  assert.equal(requests.length, 0);
});

test("in a terminal, publishing draws progress and the live URL; NO_COLOR stays plain", { timeout: 120_000 }, async () => {
  const config = await signIn("alice");
  const terminal = { NODE_OPTIONS: "--import data:text/javascript,process.stdout.isTTY=true", TERM: "xterm", NO_COLOR: "" };
  const args = (dir: string) => ["publish", dir, "--to", "quod"];

  const styled = await run(config, args(await quod("in-terminal")), terminal);
  assert.equal(styled.status, 0, styled.stderr);
  assert.ok(styled.stdout.includes("\r\x1b[Kuploading 100%"));
  const text = styled.stdout.replace(/\x1b\[[0-9;]*m/g, "");
  assert.match(text, /^\+ Quod v\S+ · publish$/m);
  assert.match(text, /^✓ Published v1 · public · \d+ uploaded, \d+ deduped\n {2}Live URL {5}https:\/\/quod\.bio\/alice\/in-terminal\n {2}Version URL {2}\S+\/v\/1$/m);

  const plain = await run(config, args(await quod("no-color")), { ...terminal, NO_COLOR: "1" });
  assert.equal(plain.status, 0, plain.stderr);
  assert.ok(!plain.stdout.includes("\x1b"));
  assert.match(plain.stdout, /^Canonical URL: https:\/\/quod\.bio\/alice\/no-color$/m);
});
