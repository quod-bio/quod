// Terminal output: the framed banner and one-line prefix on a TTY, and plain text everywhere else.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import pkg from "../../package.json" with { type: "json" };

const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "quod-ui-"));
after(() => rmSync(temp, { recursive: true, force: true }));

// Children see pipes, so a preload makes them believe they have a terminal.
const script = (code: string) => `data:text/javascript,${encodeURIComponent(code)}`;
const TTY = script("process.stdout.isTTY = true; process.stderr.isTTY = true;");
// Any request or connection fails, to show that a command needs neither.
const OFFLINE = script(`
  import net from "node:net";
  const refuse = () => { throw new Error("network used"); };
  globalThis.fetch = refuse;
  net.Socket.prototype.connect = refuse;
`);

const clean = { ...process.env };
for (const name of ["NO_COLOR", "FORCE_COLOR", "TERM", "COLORTERM"]) delete clean[name];
const signedOut = join(temp, "signed-out");
const env = (extra: Record<string, string> = {}) => ({ ...clean, QUOD_CONFIG_DIR: signedOut, ...extra });

interface Options { tty?: boolean; offline?: boolean; env?: Record<string, string>; input?: string }

function run(args: string[], { tty = true, offline = false, env: extra, input }: Options = {}) {
  const preload = [...(tty ? ["--import", TTY] : []), ...(offline ? ["--import", OFFLINE] : [])];
  return spawnSync(process.execPath, [...preload, cli, ...args], { encoding: "utf8", cwd: temp, env: env(extra), input });
}

const strip = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");
const PREFIX = `+ Quod v${pkg.version} · `;

function signIn(name: string, credentials: object): string {
  const config = join(temp, name);
  mkdirSync(config);
  writeFileSync(join(config, "credentials.json"), JSON.stringify(credentials));
  return config;
}

/** The framed banner: every line within 80 columns, a `+` in each corner. */
function assertBanner(stdout: string): string[] {
  const lines = strip(stdout).split("\n");
  const end = lines.findIndex((line, i) => i > 0 && line.startsWith("+-"));
  const frame = lines.slice(0, end + 1);
  assert.ok(frame.length >= 7 && frame.length <= 9, stdout);
  for (const line of frame) assert.equal(line.length, frame[0]!.length, line);
  assert.ok(frame[0]!.length <= 80);
  assert.match(frame[0]!, /^\+-+\+$/);
  assert.equal(frame.at(-1), frame[0]);
  for (const line of frame.slice(1, -1)) assert.match(line, /^\|.*\|$/);
  assert.ok(frame.some((line) => line.includes(`v${pkg.version} · quod.bio`)));
  return frame;
}

test("the bare command and --help print the framed banner and the signed-out status", () => {
  for (const args of [[], ["--help"], ["-h"]]) {
    const { status, stdout } = run(args);
    assert.equal(status, 0);
    assert.ok(stdout.includes("\x1b["));
    const frame = assertBanner(stdout).join("\n");
    assert.match(frame, /Signed out · local commands work offline/);
    assert.match(frame, /\(run quod-bio login to publish to quod\.bio\)/);
    for (const line of strip(stdout).split("\n")) assert.ok(line.length <= 80, line);
    assert.match(strip(stdout), /^ {2}publish\s/m);
  }
});

test("the banner uses truecolor when the terminal has it, and 16 colours otherwise", () => {
  assert.ok(run([], { env: { COLORTERM: "truecolor" } }).stdout.includes("\x1b[38;2;197;248;42m+"));
  assert.ok(run([]).stdout.includes("\x1b[92m+"));
});

test("the banner names the saved handle, clipping a long one, without the network", () => {
  const signed = (name: string, credentials: object) => {
    const result = run([], { offline: true, env: { QUOD_CONFIG_DIR: signIn(name, credentials) } });
    assert.equal(result.status, 0, result.stderr);
    return assertBanner(result.stdout).join("\n");
  };
  assert.match(signed("alice", { handle: "alice", access_token: "t" }), /Signed in as @alice /);
  assert.match(signed("nameless", { access_token: "t" }), /Signed in {2,}/);
  assert.match(signed("long", { handle: "a".repeat(100), access_token: "t" }), /Signed in as @a+…\|/);
  assert.match(signed("expired", { handle: "bob", access_token: "t", expires_at: 1 }), /Signed out/);
  assert.match(signed("damaged", "nonsense" as unknown as object), /Signed out/);
});

test("init prints the banner, the files it created and the next steps", () => {
  const { status, stdout, stderr } = run(["init", "banner-init"]);
  assert.equal(status, 0, stderr);
  assertBanner(stdout);
  const text = strip(stdout);
  assert.match(text, /^✓ Created a starter Quod in /m);
  assert.match(text, /^ {2}\+ ro-crate-metadata\.json$/m);
  assert.match(text, /^Next steps\n {2}cd banner-init\n {2}quod-bio check\n {2}quod-bio dev$/m);
});

test("other commands print one line first, then aligned results", () => {
  assert.equal(run(["init", "work"]).status, 0);
  const check = run(["check", "work"]);
  assert.equal(check.status, 0, check.stderr);
  assert.ok(strip(check.stdout).startsWith(`${PREFIX}check\n✓ check passed  1 tables, 6 rows`));

  const build = run(["build", "work"]);
  assert.equal(build.status, 0, build.stderr);
  assert.match(strip(build.stdout), /✓ built\n {2}output {2}.+\n {2}files {3}\d+ \(.+\)\n {2}base {4}\/$/m);
  assert.ok(strip(build.stdout).startsWith(`${PREFIX}build\n`));

  const workflow = run(["publish", "work", "--to", "github-pages", "--workflow"]);
  assert.equal(workflow.status, 0, workflow.stderr);
  assert.ok(strip(workflow.stdout).startsWith(`${PREFIX}publish\n✓ wrote `));

  assert.ok(strip(run(["logout"]).stdout).startsWith(`${PREFIX}logout\n✓ Not signed in.`));
  const login = run(["login", "--no-browser", "--timeout", "0.1"]);
  assert.ok(strip(login.stdout).startsWith(`${PREFIX}login\n`));

  writeFileSync(join(temp, "work/data/example.csv"), "broken\n");
  const failed = run(["check", "work"]);
  assert.equal(failed.status, 1);
  assert.match(strip(failed.stderr), /^✗ data\/example\.csv.*  \S/m);
  assert.match(strip(failed.stderr), /check failed: \d+ problems?\nFix these/);
});

test("dev shows the preview address in a terminal", { timeout: 60_000 }, async () => {
  assert.equal(run(["init", "preview"]).status, 0);
  const child = spawn(process.execPath, ["--import", TTY, cli, "dev", "preview", "--port", "0"], { cwd: temp, env: env() });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  try {
    for (let i = 0; i < 400 && !/Watching/.test(output); i++) await new Promise((done) => setTimeout(done, 50));
    assert.ok(strip(output).startsWith(`${PREFIX}dev\n✓ built\n`), output);
    assert.match(strip(output), /Local preview {2}http:\/\/127\.0\.0\.1:\d+\n {2}Watching for changes/);
  } finally {
    const exited = new Promise((done) => child.once("exit", done));
    child.kill("SIGINT");
    await exited;
  }
});

/** No escape codes and no banner or prefix, on either stream. */
function assertPlain(result: { stdout: string; stderr: string }, what: string): void {
  for (const text of [result.stdout, result.stderr]) {
    assert.ok(!text.includes("\x1b"), `${what}: ${JSON.stringify(text)}`);
    assert.doesNotMatch(text, /^\+|Quod v\d|Signed (in|out) ·/m, what);
  }
}

test("piped output, NO_COLOR and TERM=dumb are plain, with no banner", () => {
  assert.equal(run(["init", "plain"]).status, 0);
  const cases: [string, Options][] = [
    ["piped", { tty: false }],
    ["NO_COLOR", { env: { NO_COLOR: "1" } }],
    ["TERM=dumb", { env: { TERM: "dumb" } }],
  ];
  for (const [name, options] of cases) {
    for (const args of [[], ["--help"], ["init", `plain-${name}`], ["check", "plain"], ["build", "plain"], ["logout"]]) {
      const result = run(args, options);
      assert.equal(result.status, 0, result.stderr);
      assertPlain(result, `${name} ${args.join(" ")}`);
    }
    assertPlain(run(["publish", "plain", "--to", "quod"], options), name);
    assert.ok(run([], options).stdout.startsWith(`quod-bio ${pkg.version}\n\nUsage:`));
  }
  // An empty NO_COLOR is not set.
  assert.ok(run([], { env: { NO_COLOR: "" } }).stdout.includes("\x1b["));
});

test("--json prints only the report, even in a terminal", () => {
  assert.equal(run(["init", "report"]).status, 0);
  const result = run(["check", "report", "--json"]);
  assert.equal(result.status, 0);
  assertPlain(result, "--json");
  assert.equal(JSON.parse(result.stdout).ok, true);
});

test("mcp writes only JSON-RPC to stdout, even in a terminal", () => {
  assert.equal(run(["init", "served"]).status, 0);
  const request = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "quod_check" } });
  const result = run(["mcp", "served"], { input: `${request}\nnot json\n`, env: { COLORTERM: "truecolor" } });
  assert.equal(result.status, 0, result.stderr);
  assertPlain(result, "mcp");
  const lines = result.stdout.trimEnd().split("\n");
  assert.equal(lines.length, 2);
  for (const line of lines) assert.equal(JSON.parse(line).jsonrpc, "2.0");
  assertPlain(run(["mcp", "--help"]), "mcp --help");
});

test("local commands work with no credentials and no network", () => {
  const options = { offline: true, tty: false };
  for (const args of [
    ["init", "offline"],
    ["check", "offline"],
    ["build", "offline"],
    ["publish", "offline", "--to", "github-pages", "--workflow"],
  ]) {
    const result = run(args, options);
    assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
  }
  const mcp = run(["mcp", "offline"], { ...options, input: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' });
  assert.equal(mcp.status, 0, mcp.stderr);
  assert.ok(JSON.parse(mcp.stdout).result.tools.length > 0);
});

test("publish --to quod when signed out says to run quod-bio login", () => {
  assert.equal(run(["init", "unsigned"]).status, 0);
  for (const tty of [true, false]) {
    const result = run(["publish", "unsigned", "--to", "quod"], { offline: true, tty });
    assert.equal(result.status, 1);
    assert.match(strip(result.stderr), /Not signed in\. Run quod-bio login first\./);
    assert.match(strip(result.stderr), /publish --to github-pages needs no account/);
  }
});
