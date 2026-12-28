import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { pagesBase, pagesUrl, parseGitHubRemote } from "../src/core/git.js";

const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "quod-publish-test-"));
after(() => rmSync(temp, { recursive: true, force: true }));

// Isolate from the developer's git config, and turn on the conversion that would corrupt files.
const config = join(temp, "gitconfig");
writeFileSync(config, "[user]\n\tname = Test\n\temail = test@example.com\n[core]\n\tautocrlf = true\n");
const env = { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1" };

const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env });
const git = (cwd: string, ...args: string[]) => {
  const { status, stdout, stderr } = spawnSync("git", args, { cwd, encoding: "utf8", env });
  assert.equal(status, 0, stderr);
  return stdout.trim();
};

/** A committed Quod on main whose origin looks like GitHub but pushes to a local bare repository. */
function setup(name: string, url = "https://github.com/Some-Lab/my-paper.git") {
  const dir = join(temp, name);
  const bare = join(temp, `${name}.git`);
  assert.equal(run("init", dir).status, 0);
  git(temp, "init", "--bare", "--quiet", bare);
  git(dir, "init", "--quiet", "-b", "main");
  mkdirSync(join(dir, "graphs"), { recursive: true });
  git(dir, "add", "-A");
  git(dir, "commit", "--quiet", "-m", "paper");
  git(dir, "remote", "add", "origin", url);
  git(dir, "config", "remote.origin.pushurl", bare);
  // Uncommitted work, both staged and not, that publishing must leave alone.
  writeFileSync(join(dir, "staged.txt"), "staged\n");
  git(dir, "add", "staged.txt");
  writeFileSync(join(dir, "untracked.txt"), "untracked\n");
  return { dir, bare };
}

const snapshot = (dir: string) => ({
  status: git(dir, "status", "--porcelain=v1", "--untracked-files=all"),
  head: git(dir, "symbolic-ref", "HEAD"),
  // A push may move refs/remotes, as any git push does; branches, tags and stashes may not move.
  refs: git(dir, "for-each-ref", "refs/heads", "refs/tags", "refs/stash"),
  index: git(dir, "ls-files", "--stage"),
});

const publish = (dir: string, ...args: string[]) => run("publish", dir, "--to", "github-pages", ...args);

test("GitHub remote URLs give the right base and live URL", () => {
  for (const url of [
    "https://github.com/Some-Lab/my.paper.git",
    "https://github.com/Some-Lab/my.paper",
    "https://user:token@github.com/Some-Lab/my.paper.git",
    "git@github.com:Some-Lab/my.paper.git",
    "ssh://git@github.com/Some-Lab/my.paper",
  ]) {
    const github = parseGitHubRemote(url)!;
    assert.deepEqual(github, { owner: "Some-Lab", repo: "my.paper" }, url);
    assert.equal(pagesBase(github), "/my.paper/");
    assert.equal(pagesUrl(github), "https://some-lab.github.io/my.paper/");
  }
  const site = parseGitHubRemote("git@github.com:Some-Lab/some-lab.github.io.git")!;
  assert.equal(pagesBase(site), "/");
  assert.equal(pagesUrl(site), "https://some-lab.github.io/");
  for (const url of ["https://gitlab.com/a/b.git", "https://github.com.evil.example/a/b", "../bare.git"]) {
    assert.equal(parseGitHubRemote(url), undefined, url);
  }
});

test("--dry-run builds and reports without changing anything", () => {
  const { dir, bare } = setup("dry");
  const before = snapshot(dir);
  const { status, stdout, stderr } = publish(dir, "--dry-run");
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^live URL {4}https:\/\/some-lab\.github\.io\/my-paper\/$/m);
  assert.match(stdout, /^base {8}\/my-paper\/$/m);
  assert.match(stdout, /^ {2}\.nojekyll$/m);
  assert.match(stdout, /^ {2}index\.html$/m);
  assert.match(publish(dir, "--dry-run", "--base", "custom").stdout, /^base {8}\/custom\/$/m);
  assert.deepEqual(snapshot(dir), before);
  assert.equal(git(bare, "for-each-ref"), "");
  assert.ok(!existsSync(join(dir, "dist")));
});

test("publishing pushes the built site and leaves the caller's repository alone", () => {
  const { dir, bare } = setup("push");
  mkdirSync(join(dir, "graphs"), { recursive: true });
  const before = snapshot(dir);
  const first = publish(dir);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /live URL: https:\/\/some-lab\.github\.io\/my-paper\//);
  assert.deepEqual(snapshot(dir), before);

  const files = git(bare, "ls-tree", "-r", "--name-only", "gh-pages").split("\n");
  for (const file of [
    ".nojekyll", "index.html", "ro-crate-metadata.json", "croissant.json", "llms.txt",
    "data/example.csv", "data/example.json", "graphs/overview.js",
  ]) {
    assert.ok(files.includes(file), `${file} in ${files.join(", ")}`);
  }
  assert.ok(!files.includes("staged.txt"));
  assert.match(git(bare, "show", "gh-pages:index.html"), /<base href="\/my-paper\/">/);
  const blob = (path: string) => spawnSync("git", ["cat-file", "blob", `gh-pages:${path}`], { cwd: bare, env }).stdout;
  assert.deepEqual(blob("data/example.csv"), readFileSync(join(dir, "data/example.csv")));
  assert.equal(git(bare, "rev-list", "--count", "gh-pages"), "1");

  assert.match(publish(dir).stdout, /already up to date/);
  assert.equal(git(bare, "rev-list", "--count", "gh-pages"), "1");
  assert.equal(publish(dir, "--base", "/").status, 0);
  assert.equal(git(bare, "rev-list", "--count", "gh-pages"), "2");
  assert.deepEqual(snapshot(dir), before);
});

test("a branch quod-bio did not publish is only replaced with --force, keeping its history", () => {
  const { dir, bare } = setup("foreign");
  git(dir, "push", "--quiet", "origin", "main");
  const tip = git(bare, "rev-parse", "main");
  const refused = publish(dir, "--branch", "main");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /did not publish/);
  assert.equal(git(bare, "rev-parse", "main"), tip);
  assert.equal(publish(dir, "--branch", "main", "--force").status, 0);
  assert.equal(git(bare, "rev-parse", "main~1"), tip);
});

test("a custom domain's CNAME survives publishing again, unless the site brings its own", () => {
  const { dir, bare } = setup("cname");
  assert.equal(publish(dir).status, 0);

  // GitHub adds CNAME as a commit on the branch when a custom domain is set.
  const web = join(temp, "cname-web");
  git(temp, "clone", "--quiet", "-b", "gh-pages", bare, web);
  writeFileSync(join(web, "CNAME"), "paper.example.org\n");
  git(web, "add", "CNAME");
  git(web, "commit", "--quiet", "-m", "Create CNAME");
  git(web, "push", "--quiet", "origin", "gh-pages");

  const again = publish(dir);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /live URL: https:\/\/paper\.example\.org\//);
  assert.equal(git(bare, "show", "gh-pages:CNAME"), "paper.example.org");
  assert.doesNotMatch(git(bare, "show", "gh-pages:index.html"), /<base /);
  const count = git(bare, "rev-list", "--count", "gh-pages");
  assert.match(publish(dir).stdout, /already up to date/);
  assert.equal(git(bare, "rev-list", "--count", "gh-pages"), count);
  writeFileSync(join(dir, "data/example.csv"), `${readFileSync(join(dir, "data/example.csv"), "utf8")}s7,treated,9.5\n`);
  assert.equal(publish(dir).status, 0);
  assert.equal(git(bare, "show", "gh-pages:CNAME"), "paper.example.org");

  // A supplementary file named CNAME is how a build comes to hold one.
  writeFileSync(join(dir, "CNAME"), "new.example.org\n");
  const path = join(dir, "preprint.json");
  const preprint = JSON.parse(readFileSync(path, "utf8"));
  preprint.supplementary = [{ id: "cname", label: "CNAME", caption: "Domain", path: "CNAME" }];
  writeFileSync(path, JSON.stringify(preprint));
  const replaced = publish(dir);
  assert.equal(replaced.status, 0, replaced.stderr);
  assert.equal(git(bare, "show", "gh-pages:CNAME"), "new.example.org");
});

test("publishing stops on a missing remote, a bad branch, a failing check or an unknown host", () => {
  const { dir, bare } = setup("stops");
  assert.match(publish(dir, "--remote", "nope").stderr, /does not exist/);
  assert.equal(publish(dir, "--branch", "bad..name").status, 1);
  git(dir, "remote", "add", "elsewhere", bare);
  assert.match(publish(dir, "--remote", "elsewhere").stderr, /--base/);
  assert.equal(publish(dir, "--remote", "elsewhere", "--base", "/x/", "--dry-run").status, 0);
  writeFileSync(join(dir, "data/example.csv"), "broken\n");
  assert.equal(publish(dir).status, 1);
  assert.equal(git(bare, "for-each-ref"), "");
});

test("--workflow writes the workflow at the repository root and needs --force to replace it", () => {
  const { dir, bare } = setup("flow");
  const path = join(dir, ".github/workflows/quod-pages.yml");
  assert.equal(publish(dir, "--workflow", "--dry-run").status, 0);
  assert.ok(!existsSync(path));
  const first = publish(dir, "--workflow");
  assert.equal(first.status, 0, first.stderr);
  const yaml = readFileSync(path, "utf8");
  for (const action of ["checkout", "setup-node", "upload-pages-artifact", "deploy-pages"]) {
    assert.match(yaml, new RegExp(`uses: actions/${action}@v\\d+`));
  }
  assert.ok(yaml.includes('- run: "npx --yes quod-bio build --base /${{ github.event.repository.name }}/"'));
  assert.ok(yaml.includes('path: "dist"'));
  assert.ok(yaml.includes("url: ${{ steps.deployment.outputs.page_url }}"));
  assert.equal(git(bare, "for-each-ref"), "");

  writeFileSync(path, "mine\n");
  const second = publish(dir, "--workflow");
  assert.equal(second.status, 1);
  assert.match(second.stderr, /--force/);
  assert.equal(readFileSync(path, "utf8"), "mine\n");
  assert.equal(publish(dir, "--workflow", "--force", "--base", "/", "--skip-check").status, 0);
  assert.ok(readFileSync(path, "utf8").includes("quod-bio build --base / --skip-check"));

  const nested = join(dir, "papers/one");
  assert.equal(run("init", nested).status, 0);
  assert.equal(publish(nested, "--workflow", "--force").status, 0);
  const moved = readFileSync(path, "utf8");
  assert.ok(moved.includes("quod-bio build './papers/one' --base"));
  assert.ok(moved.includes('path: "papers/one/dist"'));
  assert.equal(publish(dir, "--workflow", "--force", "--base", "/${{ secrets.X }}/").status, 1);
});

test("--workflow serves a user site from the root", () => {
  const { dir } = setup("user-site", "git@github.com:Some-Lab/some-lab.github.io.git");
  assert.equal(publish(dir, "--workflow").status, 0);
  assert.ok(readFileSync(join(dir, ".github/workflows/quod-pages.yml"), "utf8").includes('build --base /"'));
});

test("--to is required and --to quod needs a login", () => {
  const quod = spawnSync(process.execPath, [cli, "publish", temp, "--to", "quod"], {
    encoding: "utf8",
    env: { ...env, QUOD_CONFIG_DIR: join(temp, "signed-out") },
  });
  assert.equal(quod.status, 1);
  assert.match(quod.stderr, /Not signed in/);
  assert.match(run("publish", temp).stderr, /--to is required/);
  assert.match(run("publish", temp, "--to", "ftp").stderr, /unknown target/);
  assert.match(run("publish", "--help").stdout, /--to <github-pages\|quod>/);
});

test("in a terminal, a GitHub Pages publish shows the outcome and live URL", () => {
  const { dir } = setup("in-terminal");
  const styled = () =>
    spawnSync(process.execPath, ["--import", "data:text/javascript,process.stdout.isTTY=true", cli, "publish", dir, "--to", "github-pages"], {
      encoding: "utf8",
      env: { ...env, TERM: "xterm", NO_COLOR: "" },
    });
  for (const outcome of ["published to origin/gh-pages", "origin/gh-pages is already up to date"]) {
    const result = styled();
    assert.equal(result.status, 0, result.stderr);
    const text = result.stdout.replace(/\x1b\[[0-9;]*m/g, "");
    assert.ok(text.includes(`✓ ${outcome}\n  Live URL  https://some-lab.github.io/my-paper/\n`), text);
  }
});
