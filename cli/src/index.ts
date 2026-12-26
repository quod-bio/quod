#!/usr/bin/env node
import pkg from "../../package.json" with { type: "json" };

const commands: Record<string, string> = {
  init: "Start a new Quod from a paper and its data",
  check: "Validate a Quod against the spec",
  build: "Build the static page",
  dev: "Preview the page locally",
  mcp: "Start a local stdio MCP server for this Quod",
  login: "Sign in to quod.bio",
  logout: "Sign out of quod.bio",
  publish: "Publish to GitHub Pages or quod.bio",
};

const help = `quod-bio ${pkg.version}

Usage: quod-bio <command> [options]

Commands:
${Object.entries(commands)
  .map(([name, summary]) => `  ${name.padEnd(9)}${summary}`)
  .join("\n")}

Options:
  -h, --help     Show this help
  -v, --version  Show the version

The commands are placeholders and are not implemented yet.`;

function main(args: string[]): number {
  const [first] = args;
  if (first === undefined || args.includes("--help") || args.includes("-h")) {
    console.log(help);
    return 0;
  }
  if (first === "--version" || first === "-v") {
    console.log(pkg.version);
    return 0;
  }
  if (Object.hasOwn(commands, first)) {
    console.error(`quod-bio ${first} is not implemented yet.`);
  } else {
    console.error(`Unknown command: ${first}\nRun quod-bio --help for usage.`);
  }
  return 1;
}

process.exitCode = main(process.argv.slice(2));
