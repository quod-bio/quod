import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { git, pagesBase, pagesUrl, readRemote, repoRoot } from "../core/git.js";
import { buildCrate, normalizeBase } from "./build.js";
import { fields, mark, paint, styled, warn } from "../core/ui.js";
import type { PublishOptions } from "./publish-options.js";

/** Written by every build, so its presence shows a branch holds a site we may replace. */
const MARKER = ".quod-build.json";
const WORKFLOW = ".github/workflows/quod-pages.yml";

export async function publishGitHubPages(dir: string, options: PublishOptions): Promise<number> {
  if (options.workflow) return writeWorkflow(dir, options);

  const root = repoRoot(dir);
  if (!root) throw new Error(`${resolve(dir)} is not inside a git repository`);
  const remote = options.remote ?? "origin";
  const branch = options.branch ?? "gh-pages";
  const ref = `refs/heads/${branch}`;
  if (branch.startsWith("-")) throw new Error(`invalid branch name "${branch}"`);
  git(root, ["check-ref-format", ref]);
  const { pushUrl, github } = readRemote(root, remote);
  if (!github && !options.base) {
    throw new Error(`remote "${remote}" is not a github.com repository; pass --base <path> to publish to it anyway`);
  }
  // Looked up before building: a custom domain on the branch changes where the site is served from.
  let published: Published = {};
  try {
    published = readBranch(root, pushUrl, ref);
  } catch (error) {
    // A dry run works offline; a real publish cannot.
    if (!options["dry-run"]) throw error;
    warn(`could not read ${remote}/${branch}: ${(error as Error).message}`);
  }
  const { domain } = published;
  const base = options.base ? normalizeBase(options.base) : domain ? "/" : pagesBase(github!);
  const url = domain ? `https://${domain}/` : github ? pagesUrl(github) : "unknown (not a github.com remote)";

  const temp = mkdtempSync(join(tmpdir(), "quod-publish-"));
  try {
    const site = join(temp, "site");
    if (!(await buildCrate(dir, { out: site, base, skipCheck: options["skip-check"] }))) return 1;
    writeFileSync(join(site, ".nojekyll"), "");
    const files = readdirSync(site, { recursive: true, encoding: "utf8" })
      .filter((name) => lstatSync(join(site, name)).isFile())
      .map((name) => name.split(sep).join("/"))
      .sort();

    if (options["dry-run"]) {
      const rows: [string, string][] = [
        ["repository", github ? `${github.owner}/${github.repo}` : "not on github.com"],
        ["remote", remote],
        ["branch", branch],
        ["base", base],
        ["live URL", paint("lime", url)],
      ];
      console.log(
        [
          styled() ? `${mark("warn")} dry run: nothing was pushed` : "dry run: nothing was pushed",
          styled() ? fields(rows) : rows.map(([label, value]) => `${label.padEnd(12)}${value}`).join("\n"),
          `files (${files.length}):`,
          ...files.map((file) => `  ${file}`),
        ].join("\n"),
      );
      return 0;
    }

    const pushed = commitAndPush({ root, site, files, temp, remote, ref, published, force: options.force });
    const outcome = pushed ? `published to ${remote}/${branch}` : `${remote}/${branch} is already up to date`;
    if (styled()) console.log(`${mark("ok")} ${outcome}\n${fields([["Live URL", paint("lime", url)]])}`);
    else console.log(`${outcome}\nlive URL: ${url}`);
    if (github) console.log(`If the page is missing, set Settings > Pages > Source to the ${branch} branch, folder / (root).`);
    return 0;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

interface Push {
  root: string;
  site: string;
  files: string[];
  temp: string;
  remote: string;
  ref: string;
  published: Published;
  force: boolean | undefined;
}

interface Published {
  /** The commit the remote branch points to, if it exists. */
  parent?: string;
  /** The `ls-tree` entry of the CNAME file at its root. */
  cname?: { mode: string; blob: string };
  /** The custom domain that file names. */
  domain?: string;
}

/** Fetches the remote branch's tip, if there is one, and reads its custom domain. */
function readBranch(root: string, pushUrl: string, ref: string): Published {
  const parent = git(root, ["ls-remote", pushUrl, ref])
    .split(/\r?\n/)
    .map((line) => line.split("\t"))
    .find(([, name]) => name === ref)?.[0];
  if (!parent) return {};
  git(root, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", pushUrl, ref]);
  const entry = /^(100\d{3}) blob ([0-9a-f]+)\t/.exec(git(root, ["ls-tree", parent, "--", "CNAME"]));
  if (!entry) return { parent };
  const cname = { mode: entry[1]!, blob: entry[2]! };
  const domain = git(root, ["cat-file", "blob", cname.blob]).toLowerCase();
  return { parent, cname, ...(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) ? { domain } : {}) };
}

/**
 * Commits `files` with a private index, on top of the remote branch if there is one, and pushes it.
 * The branch's CNAME is kept unless the site has its own, so a custom domain survives.
 * The user's working tree, index and branches are never read or written. Returns false when
 * the remote branch already holds exactly these files.
 */
function commitAndPush({ root, site, files, temp, remote, ref, published, force }: Push): boolean {
  const { parent, cname } = published;
  // hash-object --no-filters keeps the bytes exact whatever autocrlf or attributes say.
  const paths = files.map((file) => join(site, file)).join("\n");
  const blobs = git(root, ["hash-object", "-w", "--no-filters", "--stdin-paths"], { input: `${paths}\n` }).split(/\r?\n/);
  const env = { GIT_INDEX_FILE: join(temp, "index") };
  let entries = files.map((file, i) => `100644 ${blobs[i]}\t${file}\0`).join("");
  if (cname && !files.includes("CNAME")) entries += `${cname.mode} ${cname.blob}\tCNAME\0`;
  git(root, ["update-index", "-z", "--add", "--index-info"], { env, input: entries });
  const tree = git(root, ["write-tree"], { env });

  if (parent) {
    if (git(root, ["rev-parse", `${parent}^{tree}`]) === tree) return false;
    if (!force && !git(root, ["ls-tree", "--name-only", parent, "--", MARKER])) {
      throw new Error(
        `${remote} already has a ${ref.slice("refs/heads/".length)} branch that quod-bio did not publish; ` +
          "pass --force to replace its files (its history is kept), or choose another --branch",
      );
    }
  }
  const commit = git(root, ["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", "Publish Quod page"]);
  git(root, ["push", "--quiet", "--no-follow-tags", remote, `${commit}:${ref}`]);
  return true;
}

/** Anything else could break out of the YAML, the shell command or a ${{ }} expression. */
const SAFE = /^[\w./: -]*$/;

function writeWorkflow(dir: string, options: PublishOptions): number {
  if (options.branch !== undefined) throw new Error("--branch has no effect with --workflow");
  const found = repoRoot(dir);
  // realpath on both sides: git may report a different spelling of the same folder.
  const root = found ? realpathSync.native(found) : resolve(dir);
  const folder = found ? relative(root, realpathSync.native(dir)).split(sep).join("/") : "";

  // The expression follows a repository rename; a user site is served from the root instead.
  let base = "/${{ github.event.repository.name }}/";
  if (options.base) {
    base = normalizeBase(options.base);
    if (!SAFE.test(base) || base.includes(" ")) throw new Error(`--base ${options.base} has characters a workflow cannot hold safely`);
  } else if (found) {
    const remote = options.remote ?? "origin";
    const known = options.remote !== undefined || git(root, ["remote"]).split(/\r?\n/).includes(remote);
    const github = known ? readRemote(root, remote).github : undefined;
    if (github && pagesBase(github) === "/") base = "/";
  }
  if (!SAFE.test(folder)) throw new Error(`folder "${folder}" has characters a workflow cannot hold safely`);

  const source = folder ? ` './${folder}'` : "";
  const skip = options["skip-check"] ? " --skip-check" : "";
  const yaml = `name: Publish Quod page

on:
  push:
    branches: [main, master]
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: pages
  cancel-in-progress: false

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: ${JSON.stringify(`npx --yes quod-bio build${source} --base ${base}${skip}`)}
      - uses: actions/upload-pages-artifact@v5
        with:
          path: ${JSON.stringify(folder ? `${folder}/dist` : "dist")}

  deploy:
    needs: build
    runs-on: ubuntu-latest
    permissions:
      pages: write
      id-token: write
    environment:
      name: github-pages
      url: \${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@v5
`;

  const target = join(root, WORKFLOW);
  if (existsSync(target) && !options.force) throw new Error(`${target} already exists; pass --force to overwrite it`);
  if (options["dry-run"]) {
    console.log(`dry run: would write ${target}\n\n${yaml}`);
    return 0;
  }
  mkdirSync(dirname(target), { recursive: true });
  // Removing first means a link at the target is replaced, not written through.
  rmSync(target, { force: true });
  writeFileSync(target, yaml, { flag: "wx" });
  console.log(`${styled() ? `${mark("ok")} ` : ""}wrote ${target}\nCommit it, then set Settings > Pages > Source to GitHub Actions.`);
  return 0;
}
