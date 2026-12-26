import { spawnSync } from "node:child_process";

/** Hides any user or token embedded in a remote URL before it is shown. */
const redact = (text: string) => text.replace(/(\w+:\/\/)[^/@\s]+@/g, "$1");

export function git(cwd: string, args: string[], { input, env }: { input?: string; env?: Record<string, string> } = {}): string {
  const { status, stdout, stderr, error } = spawnSync("git", args, {
    cwd,
    input,
    env: { ...process.env, ...env },
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  if (error) throw new Error(`cannot run git in ${cwd}: ${error.message}`);
  if (status !== 0) throw new Error(`git ${args[0]} failed: ${redact(stderr.trim())}`);
  return stdout.trim();
}

/** The top of the working tree that holds `dir`, or undefined outside one. */
export function repoRoot(dir: string): string | undefined {
  try {
    return git(dir, ["rev-parse", "--show-toplevel"]);
  } catch {
    return undefined;
  }
}

export interface GitHubRepo { owner: string; repo: string }

export function parseGitHubRemote(url: string): GitHubRepo | undefined {
  const match =
    /^(?:https?:\/\/(?:[^/@]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@(?:ssh\.)?github\.com(?::\d+)?\/)([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(url);
  return match ? { owner: match[1]!, repo: match[2]! } : undefined;
}

const userSite = ({ owner, repo }: GitHubRepo) => repo.toLowerCase() === `${owner}.github.io`.toLowerCase();

export const pagesBase = (github: GitHubRepo) => (userSite(github) ? "/" : `/${github.repo}/`);

export const pagesUrl = (github: GitHubRepo) => `https://${github.owner.toLowerCase()}.github.io${pagesBase(github)}`;

/** `pushUrl` is where git sends commits; `github` is undefined when neither URL of the remote is on github.com. */
export function readRemote(root: string, remote: string): { pushUrl: string; github: GitHubRepo | undefined } {
  if (!git(root, ["remote"]).split(/\r?\n/).includes(remote)) {
    throw new Error(`git remote "${remote}" does not exist; add it with git remote add, or pass --remote <name>`);
  }
  const pushUrl = git(root, ["remote", "get-url", "--push", remote]).split(/\r?\n/)[0]!;
  const fetchUrl = git(root, ["remote", "get-url", remote]).split(/\r?\n/)[0]!;
  return { pushUrl, github: parseGitHubRemote(pushUrl) ?? parseGitHubRemote(fetchUrl) };
}
