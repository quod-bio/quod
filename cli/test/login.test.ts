import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { browserCommand } from "../src/commands/login.js";

const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "quod-login-test-"));
const children: ReturnType<typeof spawn>[] = [];
after(() => {
  for (const child of children) child.kill();
  rmSync(temp, { recursive: true, force: true });
});

const AUTH = "http://localhost:9999/auth";
const env = (config: string) => ({ ...process.env, QUOD_CONFIG_DIR: config, QUOD_AUTH_URL: AUTH });
const stored = (config: string) => JSON.parse(readFileSync(join(config, "credentials.json"), "utf8"));

/** Starts `login --no-browser` and waits for the URL it prints. */
async function startLogin(config: string, ...args: string[]) {
  const child = spawn(process.execPath, [cli, "login", "--no-browser", ...args], { env: env(config) });
  children.push(child);
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const exit = new Promise<number | null>((done) => child.once("close", done));
  for (let i = 0; i < 400 && !/state=[0-9a-f]+/.test(output); i++) await new Promise((done) => setTimeout(done, 50));
  const url = new URL(/^ {2}(http\S+)$/m.exec(output)![1]!);
  return { url, callback: url.searchParams.get("cli_redirect")!, state: url.searchParams.get("state")!, exit, output: () => output };
}

const postJson = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

test("login completes a JSON callback, rejecting bad requests first", { timeout: 60_000 }, async () => {
  const config = join(temp, "json");
  const login = await startLogin(config);
  assert.equal(login.url.origin + login.url.pathname, AUTH);
  assert.match(login.callback, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  assert.match(login.state, /^[0-9a-f]{48}$/);

  const origin = "http://localhost:9999";
  const payload = {
    access_token: "access-1", refresh_token: "refresh-1", expires_at: 2_000_000_000, handle: "alice", state: login.state,
    publish_url: "https://example.test/publish", auth_refresh_url: "https://example.test/token", anon_key: "public-anon",
  };
  const preflight = await fetch(login.callback, { method: "OPTIONS", headers: { origin } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
  assert.equal(preflight.headers.get("access-control-allow-private-network"), "true");

  for (const state of ["0".repeat(48), "short", undefined]) {
    assert.equal((await postJson(login.callback, { ...payload, state }, { origin })).status, 400);
  }
  assert.equal((await fetch(`${login.callback}?state=wrong&access_token=a&handle=b`)).status, 400);
  const foreign = await postJson(login.callback, payload, { origin: "https://evil.example" });
  assert.equal(foreign.status, 403);
  assert.equal(foreign.headers.get("access-control-allow-origin"), null);
  assert.equal((await postJson(login.callback, { ...payload, access_token: "" })).status, 400);
  assert.equal((await postJson(login.callback, { ...payload, handle: 7 })).status, 400);
  assert.equal((await postJson(login.callback, { ...payload, publish_url: "http://evil.example/x" })).status, 400);
  const rebound = await new Promise<number>((done, fail) => {
    request(login.callback, { headers: { host: "evil.example" } }, (response) => {
      response.resume();
      done(response.statusCode!);
    }).on("error", fail).end();
  });
  assert.equal(rebound, 403);
  assert.ok(!existsSync(join(config, "credentials.json")));

  const response = await postJson(login.callback, payload, { origin });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), origin);
  assert.deepEqual(await response.json(), { ok: true, message: "Signed in as @alice. You can close this tab." });
  assert.equal(await login.exit, 0, login.output());
  assert.match(login.output(), /^Signed in as @alice$/m);
  assert.ok(!login.output().includes("access-1"));

  assert.deepEqual(stored(config), {
    handle: "alice", access_token: "access-1", refresh_token: "refresh-1", expires_at: 2_000_000_000,
    publish_url: "https://example.test/publish", token_url: "https://example.test/token", anon_key: "public-anon",
  });
  assert.deepEqual(readdirSync(config), ["credentials.json"]);
  if (process.platform !== "win32") {
    assert.equal(statSync(config).mode & 0o777, 0o700);
    assert.equal(statSync(join(config, "credentials.json")).mode & 0o777, 0o600);
  }

  const logout = () => spawnSync(process.execPath, [cli, "logout"], { env: env(config), encoding: "utf8" });
  const first = logout();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout.trim(), "Signed out.");
  assert.ok(!existsSync(join(config, "credentials.json")));
  const second = logout();
  assert.equal(second.status, 0);
  assert.equal(second.stdout.trim(), "Not signed in.");
});

test("login accepts form and query callbacks and replaces earlier credentials", { timeout: 60_000 }, async () => {
  const config = join(temp, "other");
  const form = await startLogin(config, "--auth-url", `${AUTH}?from=cli#top`);
  const posted = await fetch(form.callback, {
    method: "POST",
    redirect: "manual",
    body: new URLSearchParams({ access_token: "access-form", handle: "form-user", state: form.state }),
  });
  assert.equal(posted.status, 303);
  // The query and hash of the auth URL are dropped, and no token is in the address.
  assert.equal(posted.headers.get("location"), `${AUTH}?done=1&handle=form-user`);
  assert.equal(posted.headers.get("content-type"), "text/html; charset=utf-8");
  assert.match(await posted.text(), /Signed in as @form-user\. You can close this tab\./);
  assert.equal(await form.exit, 0, form.output());
  assert.equal(stored(config).access_token, "access-form");

  const query = await startLogin(config);
  const got = await fetch(`${query.callback}?${new URLSearchParams({ access_token: "access-get", handle: "get-user", state: query.state })}`);
  assert.equal(got.status, 200);
  assert.equal(await query.exit, 0, query.output());
  assert.deepEqual(stored(config), { handle: "get-user", access_token: "access-get" });
});

test("login times out and validates its flags", { timeout: 60_000 }, async () => {
  const login = await startLogin(join(temp, "timeout"), "--timeout", "1");
  assert.equal(await login.exit, 1);
  assert.match(login.output(), /timed out/);

  const run = (...args: string[]) =>
    spawnSync(process.execPath, [cli, "login", "--no-browser", ...args], { env: env(join(temp, "flags")), encoding: "utf8" });
  assert.match(run("--timeout", "soon").stderr, /invalid --timeout/);
  assert.match(run("--auth-url", "http://evil.example/auth").stderr, /https/);
  assert.match(run("--auth-url", "file:///etc/passwd").stderr, /https/);
});

test("a symbolic link in place of the config folder is refused", () => {
  const real = join(temp, "real");
  const link = join(temp, "link");
  mkdirSync(real);
  writeFileSync(join(real, "credentials.json"), "{}");
  // A junction needs no special rights on Windows and is reported as a link.
  symlinkSync(real, link, process.platform === "win32" ? "junction" : "dir");
  const result = spawnSync(process.execPath, [cli, "logout"], { env: env(link), encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /symbolic link/);
  assert.ok(existsSync(join(real, "credentials.json")));
});

test("the browser command keeps every query parameter", () => {
  const url = "https://quod.bio/auth?cli_redirect=http%3A%2F%2F127.0.0.1%3A5%2Fcallback&state=abc";
  assert.deepEqual(browserCommand(url, "darwin"), { command: "open", args: [url], verbatim: false });
  assert.equal(browserCommand(url, "linux").command, "xdg-open");
  const windows = browserCommand(url, "win32");
  assert.equal(windows.args.at(-1), `"${url}"`);
  assert.ok(windows.verbatim);
});
