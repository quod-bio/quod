import type { PublishOptions } from "./publish-options.js";
import { publishGitHubPages } from "./publish-github-pages.js";
import { publishQuod } from "./publish-quod.js";

const VISIBILITIES = ["public", "unlisted", "private"];

export function publish(dir: string, options: PublishOptions): number | Promise<number> {
  const { to, visibility } = options;
  if (visibility !== undefined) {
    if (to === "github-pages") {
      throw new Error("--visibility only applies to --to quod: a GitHub Pages site has no such setting");
    }
    if (!VISIBILITIES.includes(visibility)) {
      throw new Error(`invalid --visibility "${visibility}": use public, unlisted or private`);
    }
  }
  switch (options.to) {
    case "github-pages":
      return publishGitHubPages(dir, options);
    case "quod":
      return publishQuod(dir, options);
    default:
      throw new Error(`${options.to ? `unknown target "${options.to}"` : "--to is required"}: use --to github-pages or --to quod`);
  }
}
