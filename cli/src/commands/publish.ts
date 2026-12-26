import type { PublishOptions } from "./publish-options.js";
import { publishGitHubPages } from "./publish-github-pages.js";

export function publish(dir: string, options: PublishOptions): number | Promise<number> {
  switch (options.to) {
    case "github-pages":
      return publishGitHubPages(dir, options);
    case "quod":
      console.error("quod-bio publish --to quod is not implemented yet.");
      return 1;
    default:
      throw new Error(`${options.to ? `unknown target "${options.to}"` : "--to is required"}: use --to github-pages or --to quod`);
  }
}
