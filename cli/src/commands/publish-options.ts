export interface PublishOptions {
  to?: string;
  branch?: string;
  remote?: string;
  base?: string;
  workflow?: boolean;
  "dry-run"?: boolean;
  "skip-check"?: boolean;
  force?: boolean;
  slug?: string;
  url?: string;
  visibility?: string;
}
