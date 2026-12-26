import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "quod-publish-quod-test-"));
const ANON = "public-anon-key";

/* A stand-in for Supabase Auth and publish-crate: a token names one account, which owns one handle. */
const accessTokens = new Map<string, string>();
const refreshTokens = new Map<string, string>();
const publications = new Map<string, { owner: string; files: string[] }>();
let requests: { path: string; fields: Record<string, string>; files: Map<string, string> }[] = [];
let forced: { status: number; error: string } | undefined;
let origin = "";

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url!, origin);
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const reply = (status: number, data: object) => {
    response.writeHead(status, { "content-type": "application/json", connection: "close" });
    response.end(JSON.stringify(data));
  };

  if (url.pathname === "/auth/v1/token") {
    requests.push({ path: url.pathname, fields: {}, files: new Map() });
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

  const form = await new Response(body, { headers: { "content-type": request.headers["content-type"]! } }).formData();
  const fields: Record<string, string> = {};
  const files = new Map<string, string>();
  for (const [name, value] of form) {
    if (typeof value === "string") fields[name] = value;
    else files.set(name, await value.text());
  }
  requests.push({ path: url.pathname, fields, files });
  if (forced) return reply(forced.status, { ok: false, error: forced.error });

  const account = accessTokens.get(request.headers.authorization?.replace(/^Bearer /, "") ?? "");
  if (!account) return reply(401, { ok: false, error: "invalid token" });
  const owner = fields.handle ?? account;
  if (owner !== account) return reply(403, { ok: false, error: `handle @${owner} belongs to another account` });
  if (!fields.slug || !files.has("ro-crate-metadata.json")) return reply(400, { ok: false, error: "incomplete crate" });
  const key = `${owner}/${fields.slug}`;
  const existed = publications.has(key);
  publications.set(key, { owner: account, files: [...files.keys()].sort() });
  const size = [...files.values()].reduce((sum, text) => sum + Buffer.byteLength(text), 0);
  reply(existed ? 200 : 201, {
    ok: true, url: `https://quod.bio/p/${key}`, handle: owner, slug: fields.slug, size_bytes: size,
    updated_at: new Date().toISOString(),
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
  forced = undefined;
  publications.clear();
  accessTokens.clear();
  refreshTokens.clear();
});
after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(temp, { recursive: true, force: true });
});

test("two accounts publish their own crates and cannot write each other's", { timeout: 120_000 }, async () => {
  const [alice, bob] = [await signIn("alice"), await signIn("bob")];
  const [mine, theirs] = [await quod("alices-paper"), await quod("bobs-paper")];

  for (const [config, dir, key] of [[alice, mine, "alice/alices-paper"], [bob, theirs, "bob/bobs-paper"]] as const) {
    const first = await publish(config, dir);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, new RegExp(`^published to https://quod\\.bio/p/${key}$`, "m"));
    assert.match(first.stdout, /^new publication, /m);
    const second = await publish(config, dir);
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /^updated, /m);
    assert.deepEqual(publications.get(key)!.files, EXPECTED);
  }
  for (const { fields, files } of requests) {
    assert.deepEqual(Object.keys(fields).sort(), ["handle", "slug"]);
    for (const name of files.keys()) assert.ok(!/^(index\.html|assets\/|\.quod-build\.json|\.nojekyll)/.test(name), name);
  }
  const root = JSON.parse(requests[0]!.files.get("ro-crate-metadata.json")!)["@graph"].find((e: any) => e["@id"] === "./");
  assert.ok(root.hasPart.some((part: any) => part["@id"] === "data/example.json"));

  // Bob's session claiming Alice's handle, which only an edited credentials file can do.
  const path = join(bob, "credentials.json");
  const forged = { ...JSON.parse(readFileSync(path, "utf8")), handle: "alice" };
  writeFileSync(path, JSON.stringify(forged));
  const before = structuredClone(publications.get("alice/alices-paper"));
  const copy = join(temp, "bobs-copy");
  assert.equal((await run(temp, ["init", copy, "--slug", "alices-paper"])).status, 0);
  const attack = await publish(bob, copy);
  assert.equal(attack.status, 1);
  assert.match(attack.stderr, /HTTP 403/);
  assert.match(attack.stderr, /handle @alice belongs to another account/);
  assert.doesNotMatch(attack.stdout, /published/);
  assert.deepEqual(publications.get("alice/alices-paper"), before);
  assert.equal(publications.get("alice/alices-paper")!.owner, "alice");
});

test("--dry-run sends nothing, and --url and QUOD_PUBLISH_URL override the target", { timeout: 60_000 }, async () => {
  const config = await signIn("alice", { expires_at: 1 });
  const dir = await quod("dry");
  const dry = await publish(config, dir, "--dry-run");
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, new RegExp(`^target {2}${origin}/functions/v1/publish-crate$`, "m"));
  assert.match(dry.stdout, /^handle {2}alice$/m);
  assert.match(dry.stdout, /^slug {4}dry$/m);
  assert.match(dry.stdout, /^files {3}10$/m);
  assert.match(dry.stdout, /^size {4}\d+ bytes/m);
  assert.doesNotMatch(dry.stdout, /index\.html|assets\//);
  assert.equal(requests.length, 0);

  const fresh = await signIn("bob");
  assert.equal((await publish(fresh, dir, "--url", `${origin}/by-flag`)).status, 0);
  assert.equal((await run(fresh, ["publish", dir, "--to", "quod"], { QUOD_PUBLISH_URL: `${origin}/by-env` })).status, 0);
  assert.deepEqual(requests.map((r) => r.path), ["/by-flag", "/by-env"]);
  const insecure = await publish(fresh, dir, "--url", "http://evil.example/publish");
  assert.equal(insecure.status, 1);
  assert.match(insecure.stderr, /must use https/);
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

test("an expired token is refreshed and the new tokens are stored", { timeout: 60_000 }, async () => {
  const config = await signIn("alice", { expires_at: 1 });
  accessTokens.delete("alice-access");
  const dir = await quod("refresh");
  const result = await publish(config, dir);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(requests.map((r) => r.path), ["/auth/v1/token", "/functions/v1/publish-crate"]);
  const stored = JSON.parse(readFileSync(join(config, "credentials.json"), "utf8"));
  assert.equal(stored.access_token, "alice-access-2");
  assert.equal(stored.refresh_token, "alice-refresh-2");
  assert.equal(stored.handle, "alice");
  assert.ok(stored.expires_at > Date.now() / 1000 + 3000);

  const revoked = await signIn("bob", { expires_at: 1 });
  refreshTokens.clear();
  const failed = await publish(revoked, dir);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /Not signed in/);
});

test("server errors are reported clearly", { timeout: 60_000 }, async () => {
  const config = await signIn("alice");
  const dir = await quod("errors");
  for (const [status, message] of [
    [400, /rejected the crate/],
    [401, /run quod-bio login again/],
    [409, /conflict/],
    [413, /larger than the server accepts/],
    [429, /publication limit reached \(25/],
    [502, /server is unavailable/],
    [503, /server is unavailable/],
  ] as const) {
    forced = { status, error: `server says ${status}` };
    const result = await publish(config, dir);
    assert.equal(result.status, 1, String(status));
    assert.match(result.stderr, message);
    assert.match(result.stderr, new RegExp(`server says ${status}`));
  }
});

test("a crate over 50 MB stops before upload unless the server was named", { timeout: 120_000 }, async () => {
  const config = await signIn("alice");
  const dir = await quod("large");
  mkdirSync(join(dir, "figures"));
  writeFileSync(join(dir, "figures/huge.png"), Buffer.alloc(51 * 1024 * 1024));
  const preprint = JSON.parse(readFileSync(join(dir, "preprint.json"), "utf8"));
  preprint.figures = [{ id: "fig1", label: "Fig. 1", caption: "Huge", path: "figures/huge.png" }];
  writeFileSync(join(dir, "preprint.json"), JSON.stringify(preprint));

  const refused = await publish(config, dir);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /at most 50 MB/);
  assert.equal(requests.length, 0);

  forced = { status: 413, error: "too large" };
  const sent = await publish(config, dir, "--url", `${origin}/functions/v1/publish-crate`);
  assert.equal(sent.status, 1);
  assert.match(sent.stderr, /warning {2}the crate is 51\.\d MB/);
  assert.match(sent.stderr, /HTTP 413/);
  assert.ok(requests[0]!.files.has("figures/huge.png"));
});
