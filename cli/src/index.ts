#!/usr/bin/env node
import { parseArgs, type ParseArgsConfig } from "node:util";
import pkg from "../../package.json" with { type: "json" };
import { build } from "./commands/build.js";
import { check } from "./commands/check.js";
import { dev } from "./commands/dev.js";
import { init } from "./commands/init.js";
import { login, logout } from "./commands/login.js";
import { mcp } from "./commands/mcp.js";
import { publish } from "./commands/publish.js";
import { localAuth } from "./core/credentials.js";
import { fail, forcePlain, header, styled } from "./core/ui.js";

interface Command {
  summary: string;
  usage?: string;
  /** Printed under the summary by `--help`. */
  details?: string;
  options?: NonNullable<ParseArgsConfig["options"]>;
  run: (dir: string, values: any) => number | Promise<number>;
}

const string = { type: "string" } as const;
const boolean = { type: "boolean" } as const;

const commands: Record<string, Command> = {
  init: {
    summary: "Start a new Quod from a paper and its data",
    usage: "init [dir] [--from-dir <folder>] [--from-doi <doi>] [--slug <slug>] [--title <title>] [--doi <doi>] [--force]",
    details: [
      "Without --from-dir or --from-doi, writes a starter Quod of placeholders, offline.",
      "",
      "  --from-dir <folder>  Make a Quod from the .csv files in <folder>, inferring each table schema",
      "  --from-doi <doi>     Fill in a bioRxiv or medRxiv preprint's metadata (CC BY 4.0 or CC0 only; uses the network)",
      "  --slug <slug>        The page's address: a-z, 0-9 and hyphens",
      "  --title <title>      Title (not with --from-doi)",
      "  --doi <doi>          The starter's placeholder DOI (not with --from-dir or --from-doi)",
      "  --force              Replace files that are already there",
    ].join("\n"),
    options: { slug: string, title: string, doi: string, force: boolean, "from-dir": string, "from-doi": string },
    run: init,
  },
  check: {
    summary: "Validate a Quod against the spec",
    usage: "check [dir] [--json] [--verify-remote [--verify-sha256]]",
    details: [
      "Works offline. Warnings do not fail the check.",
      "",
      "  --json           Print { ok, errors, warnings, summary }",
      "  --verify-remote  Also ask the hosts of quod:fullData files for their size, and read the footer of each",
      "                   external Parquet table to compare its columns with the table schema",
      "  --verify-sha256  With --verify-remote, download every quod:fullData file in full to verify its sha256",
    ].join("\n"),
    options: { json: boolean, "verify-remote": boolean, "verify-sha256": boolean },
    run: check,
  },
  build: {
    summary: "Build the static page",
    usage: "build [dir] [--out <dir>] [--base <path>] [--skip-check]",
    options: { out: string, base: string, "skip-check": boolean },
    run: build,
  },
  dev: { summary: "Preview the page locally", usage: "dev [dir] [--port <n>]", options: { port: string }, run: dev },
  mcp: { summary: "Start a local stdio MCP server for this Quod", usage: "mcp [dir]", run: mcp },
  login: {
    summary: "Sign in to quod.bio",
    usage: "login [--paste] [--host <url> | --auth-url <url>] [--no-browser] [--timeout <seconds>]",
    details: [
      "Opens the sign-in page, which sends the login back to a server on 127.0.0.1.",
      "",
      "  --paste              Start no local server: paste a one-time code from the page instead",
      "                       (for SSH, clusters, and browsers that block localhost)",
      "  --host <url>         Sign in to a self-hosted server (default: https://quod.bio)",
      "  --auth-url <url>     The full address of the sign-in page",
      "  --no-browser         Only print the URL",
      "  --timeout <seconds>  How long to wait (default: 300)",
    ].join("\n"),
    options: { "auth-url": string, host: string, "no-browser": boolean, paste: boolean, timeout: string },
    run: (_dir, values) => login(values),
  },
  logout: { summary: "Sign out of quod.bio", usage: "logout", run: logout },
  publish: {
    summary: "Publish to GitHub Pages or quod.bio",
    usage:
      "publish [dir] --to <github-pages|quod> [--dry-run] [--skip-check]\n" +
      "  github-pages: [--branch <name>] [--remote <name>] [--base <path>] [--workflow] [--force]\n" +
      "  quod:         [--slug <slug>] [--visibility <public|unlisted|private>] [--url <publishUrl>]",
    details: [
      "--to quod publishes to https://quod.bio/<handle>/<slug>. Only new or changed files are uploaded.",
      "",
      "  --visibility <v>  public, unlisted or private. Omitted, a repository keeps its visibility and a",
      "                    new one is public. Only unlisted and private may lack an open licence.",
      "  --url <url>       The server's functions URL, for a self-hosted server",
    ].join("\n"),
    options: {
      to: string, branch: string, remote: string, base: string,
      workflow: boolean, "dry-run": boolean, "skip-check": boolean, force: boolean, slug: string, url: string, visibility: string,
    },
    run: publish,
  },
};

const help = `Usage: quod-bio <command> [options]

Commands:
${Object.entries(commands)
  .map(([name, { summary }]) => `  ${name.padEnd(9)}${summary}`)
  .join("\n")}

Options:
  -h, --help     Show this help
  -v, --version  Show the version`;

async function main(args: string[]): Promise<number> {
  const [first, ...rest] = args;
  // Their output is read by programs: no banner and no colour, on either stream.
  if (first === "mcp" || rest.includes("--json")) forcePlain();
  if (first === undefined || first === "--help" || first === "-h") {
    header(pkg.version, undefined, localAuth);
    // The banner already shows the version.
    console.log(styled() ? `\n${help}` : `quod-bio ${pkg.version}\n\n${help}`);
    return 0;
  }
  if (first === "--version" || first === "-v") {
    console.log(pkg.version);
    return 0;
  }
  if (!Object.hasOwn(commands, first)) {
    fail(`Unknown command: ${first}\nRun quod-bio --help for usage.`);
    return 1;
  }
  const { summary, usage, details, options, run } = commands[first]!;
  const { values, positionals } = parseArgs({
    args: rest,
    options: { ...options, help: { type: "boolean", short: "h" } },
    allowPositionals: true,
  });
  header(pkg.version, first, localAuth);
  if (values.help) {
    console.log(`Usage: quod-bio ${usage}\n\n${summary}.${details ? `\n\n${details}` : ""}`);
    return 0;
  }
  if (positionals.length > 1) throw new Error(`too many arguments\nUsage: quod-bio ${usage}`);
  return run(positionals[0] ?? ".", values);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  const message = `quod-bio: ${(error as Error).message}`;
  fail(message);
  process.exitCode = 1;
}
