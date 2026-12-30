import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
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

/** A server whose exchange endpoint accepts only "quod_login_good". */
async function mockHost() {
  const seen: { method?: string; url?: string; type?: string; body: { code: string; state: string } }[] = [];
  const server = createServer(async (incoming, response) => {
    let text = "";
    for await (const chunk of incoming) text += chunk;
    const body = JSON.parse(text);
    seen.push({ method: incoming.method, url: incoming.url, type: incoming.headers["content-type"], body });
    const good = body.code === "quod_login_good";
    response.writeHead(good ? 200 : 401, { "content-type": "application/json", connection: "close" });
    response.end(JSON.stringify(good
      ? { access_token: "access-paste", refresh_token: "refresh-paste", expires_at: 2_000_000_000, handle: "paste-user", email: "p@example.test" }
      : { error: `bad code ${body.code}` }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  after(() => void server.close());
  return { host: `http://127.0.0.1:${(server.address() as { port: number }).port}`, server, seen };
}

/** Runs `login --paste`, writing `input` to its stdin once the prompt is up. */
async function paste(config: string, host: string, input: string, end = true) {
  const child = spawn(process.execPath, [cli, "login", "--paste", "--no-browser", "--host", host], { env: env(config) });
  children.push(child);
  let stdout = "";
  let stderr = "";
  let sent = false;
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
    if (sent || !stderr.includes("Paste the one-time code")) return;
    sent = true;
    child.stdin.write(input);
    if (end) child.stdin.end();
  });
  const status = await new Promise<number | null>((done) => child.once("close", done));
  return { status, stdout, stderr };
}

test("login --paste exchanges a pasted code and stores the login", { timeout: 60_000 }, async () => {
  const { host, seen } = await mockHost();
  const config = join(temp, "paste");
  // Stdin stays open, as a terminal does after one line.
  const result = await paste(config, host, "  quod_login_good \n", false);
  assert.equal(result.status, 0, result.stderr);
  const url = new URL(/^ {2}(http\S+)$/m.exec(result.stdout)![1]!);
  assert.equal(url.origin + url.pathname, `${host}/auth`);
  assert.deepEqual([...url.searchParams.keys()], ["cli_paste", "state"]);
  assert.equal(url.searchParams.get("cli_paste"), "1");
  const state = url.searchParams.get("state")!;
  assert.match(state, /^[0-9a-f]{48}$/);
  assert.ok(result.stderr.includes(`Paste the one-time code from ${host}/auth: `));
  assert.deepEqual(seen, [{
    method: "POST", url: "/api/auth/cli-exchange", type: "application/json", body: { code: "quod_login_good", state },
  }]);
  assert.match(result.stdout, /^Signed in as @paste-user$/m);
  assert.doesNotMatch(result.stdout + result.stderr, /quod_login_|access-paste|refresh-paste/);
  assert.deepEqual(stored(config), {
    handle: "paste-user", access_token: "access-paste", refresh_token: "refresh-paste", expires_at: 2_000_000_000,
  });
});

test("login --paste keeps the earlier login when it fails", { timeout: 60_000 }, async () => {
  const { host, server } = await mockHost();
  const config = join(temp, "paste-fail");
  assert.equal((await paste(config, host, "quod_login_good")).status, 0); // no newline before end of input
  const before = readFileSync(join(config, "credentials.json"), "utf8");
  const failure = async (input: string, message: RegExp) => {
    const result = await paste(config, host, input);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stdout + result.stderr, /quod_login_/);
    assert.equal(readFileSync(join(config, "credentials.json"), "utf8"), before);
  };
  await failure("quod_login_replayed\n", /code was not accepted \(HTTP 401\).*expired or already used/);
  await failure("\n", /no code was entered/);
  await failure("", /no code was entered/);
  await new Promise((done) => server.close(done));
  await failure("quod_login_good\n", /could not reach/);
});

test("login points to --paste, also when 127.0.0.1 cannot be bound", { timeout: 60_000 }, async () => {
  const config = join(temp, "tip");
  const normal = await startLogin(config, "--timeout", "1");
  assert.equal(await normal.exit, 1);
  assert.match(normal.output(), /run quod-bio login --paste/);

  const refuse = `import { Server } from "node:net";
Server.prototype.listen = function () {
  process.nextTick(() => this.emit("error", new Error("listen EPERM")));
  return this;
};`;
  const blocked = spawnSync(
    process.execPath,
    ["--import", `data:text/javascript,${encodeURIComponent(refuse)}`, cli, "login", "--no-browser"],
    { env: env(config), encoding: "utf8" },
  );
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /could not listen on 127\.0\.0\.1: listen EPERM[\s\S]*quod-bio login --paste/);

  const both = spawnSync(
    process.execPath, [cli, "login", "--paste", "--host", "https://quod.bio", "--auth-url", AUTH],
    { env: env(config), encoding: "utf8" },
  );
  assert.match(both.stderr, /either --host or --auth-url/);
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
