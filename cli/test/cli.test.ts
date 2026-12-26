import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import pkg from "../../package.json" with { type: "json" };

const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));

function run(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
}

test("--help lists the v0.1 commands", () => {
  const { status, stdout } = run("--help");
  assert.equal(status, 0);
  for (const name of ["init", "check", "build", "dev", "mcp", "login", "logout", "publish"]) {
    assert.match(stdout, new RegExp(`^  ${name}\\s`, "m"));
  }
});

test("--version prints the package version", () => {
  const { status, stdout } = run("--version");
  assert.equal(status, 0);
  assert.equal(stdout.trim(), pkg.version);
});

test("unimplemented and unknown commands fail", () => {
  assert.equal(run("init").status, 1);
  assert.equal(run("nope").status, 1);
});
