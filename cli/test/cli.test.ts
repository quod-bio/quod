import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import pkg from "../../package.json" with { type: "json" };

const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "quod-cli-"));
after(() => rmSync(temp, { recursive: true, force: true }));

const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", cwd: temp });

test("--help lists the v0.1 commands", () => {
  const { status, stdout } = run("--help");
  assert.equal(status, 0);
  for (const name of ["init", "check", "build", "dev", "mcp", "login", "logout", "publish"]) {
    assert.match(stdout, new RegExp(`^  ${name}\\s`, "m"));
  }
  assert.doesNotMatch(stdout, /not implemented/);
  assert.match(run("build", "--help").stdout, /--skip-check/);
  assert.match(run("login", "--help").stdout, /--no-browser/);
  assert.match(run("publish", "--help").stdout, /--slug <slug>.*--url/);
});

test("--version prints the package version", () => {
  const { status, stdout } = run("--version");
  assert.equal(status, 0);
  assert.equal(stdout.trim(), pkg.version);
});

test("a missing target, unknown commands and unknown flags fail", () => {
  assert.equal(run("publish").status, 1);
  assert.equal(run("nope").status, 1);
  assert.equal(run("check", "--nope").status, 1);
});

test("init, check and build work end to end on a fresh folder", () => {
  const dir = join(temp, "My Paper");
  const init = run("init", dir, "--title", `A "quoted" </script> title`, "--doi", "https://doi.org/10.1101/2026.01.01.000001");
  assert.equal(init.status, 0, init.stderr);
  const check = run("check", dir);
  assert.equal(check.status, 0, check.stderr);
  const build = run("build", dir);
  assert.equal(build.status, 0, build.stderr);
  const root = JSON.parse(readFileSync(join(dir, "dist/ro-crate-metadata.json"), "utf8"))["@graph"][1];
  assert.equal(root["quod:slug"], "my-paper");
  assert.equal(JSON.parse(readFileSync(join(dir, "dist/preprint.json"), "utf8")).doi, "10.1101/2026.01.01.000001");
  assert.ok(!readFileSync(join(dir, "dist/index.html"), "utf8").includes("</script> title"));
  assert.equal(run("check", join(dir, "dist")).status, 0);
});

test("init validates its flags and only overwrites with --force", () => {
  const dir = join(temp, "again");
  assert.equal(run("init", dir, "--slug", "Not A Slug").status, 1);
  assert.equal(run("init", dir, "--doi", "nope").status, 1);
  assert.ok(!existsSync(join(dir, "preprint.json")));
  mkdirSync(dir);
  writeFileSync(join(dir, "README.md"), "mine\n");
  assert.equal(run("init", dir).status, 0);
  assert.equal(readFileSync(join(dir, "README.md"), "utf8"), "mine\n");
  const second = run("init", dir);
  assert.equal(second.status, 1);
  assert.match(second.stderr, /--force/);
  assert.equal(run("init", dir, "--force", "--slug", "other").status, 0);
});

const get = (url: string, host?: string) =>
  new Promise<{ status: number; body: string }>((done, fail) => {
    request(url, { headers: host ? { host } : {} }, (response) => {
      let body = "";
      response.on("data", (chunk) => (body += chunk));
      response.on("end", () => done({ status: response.statusCode!, body }));
    })
      .on("error", fail)
      .end();
  });

test("dev serves the build on localhost and rebuilds on change", { timeout: 60_000 }, async () => {
  const dir = join(temp, "dev");
  assert.equal(run("init", dir).status, 0);
  const child = spawn(process.execPath, [cli, "dev", dir, "--port", "0"]);
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const waitFor = async (pattern: RegExp) => {
    for (let i = 0; i < 400; i++) {
      const match = pattern.exec(output);
      if (match) return match;
      await new Promise((done) => setTimeout(done, 50));
    }
    throw new Error(`timed out waiting for ${pattern}:\n${output}`);
  };
  try {
    const [, url] = await waitFor(/serving (http:\/\/127\.0\.0\.1:\d+)/);
    assert.match((await get(url!)).body, /Untitled Quod/);
    assert.equal((await get(`${url}/llms.txt`)).status, 200);
    assert.equal((await get(`${url}/%2e%2e%2f%2e%2e%2fpackage.json`)).status, 404);
    assert.equal((await get(url!, "evil.example")).status, 403);
    // Nothing has changed, so starting to watch (and reading the crate) must not rebuild it.
    await new Promise((done) => setTimeout(done, 1000));
    assert.doesNotMatch(output, /build 2/);

    const csv = join(dir, "data/example.csv");
    writeFileSync(csv, `${readFileSync(csv, "utf8")}s7,treated,9.5\n`);
    await waitFor(/reloaded \(build 2\)/);
    assert.match((await get(`${url}/data/example.json`)).body, /"s7"/);

    writeFileSync(csv, "broken\n");
    await waitFor(/still serving the last good build/);
    assert.match((await get(`${url}/data/example.json`)).body, /"s7"/);
  } finally {
    const exited = new Promise((done) => child.once("exit", done));
    child.kill("SIGINT");
    await exited;
  }
});
