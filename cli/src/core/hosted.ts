// What a version on quod.bio may contain. These rules mirror the server's, byte for byte:
// a path, size or count it would refuse is reported before anything is sent.
export const MAX_FILES = 1000;
/** 5 GiB, the ceiling of a single PUT. */
export const MAX_FILE_BYTES = 5_368_709_120;
/** Descriptors are downloaded and parsed by the server. */
export const MAX_DESCRIPTOR_BYTES = 5_242_880;
/** The largest JSON request the server reads. */
export const MAX_REQUEST_BYTES = 1_048_576;

const EXTENSIONS = new Set([
  "json", "md", "txt", "csv", "tsv", "nw", "nwk", "tre", "cif", "js", "png", "jpg", "jpeg", "webp", "gif", "parquet", "gz",
]);
const ROOT_FILES = /^(?:ro-crate-metadata\.json|preprint\.json|manuscript\.md|PROMPT\.md|README\.md|llms\.txt|croissant\.json)$/;
// No folder admits HTML or SVG.
const FOLDERS: Record<string, string[]> = {
  data: ["csv", "tsv", "json", "txt", "md", "nw", "nwk", "tre", "cif", "parquet", "gz"],
  graphs: ["js", "json"],
  assets: ["png", "jpg", "jpeg", "webp", "gif", "json", "csv", "txt", "md"],
  figures: ["png", "jpg", "jpeg", "webp"],
};
const SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;

/** Whether the server accepts a file at this crate path. The viewer's own assets are never sent. */
export function isHostedPath(path: string): boolean {
  if (path.length > 200 || path.includes("..")) return false;
  const ext = path.slice(path.lastIndexOf(".") + 1);
  if (!ROOT_FILES.test(path)) {
    const [folder, ...rest] = path.split("/");
    if (!rest.length || !rest.every((s) => SEGMENT.test(s))) return false;
    if (!Object.hasOwn(FOLDERS, folder!) || !FOLDERS[folder!]!.includes(ext)) return false;
    if (folder === "assets" && /^(?:quod-|THIRD-PARTY)/.test(rest.at(-1)!)) return false;
  }
  return EXTENSIONS.has(ext);
}

export const size = (bytes: number) =>
  bytes < 1024 ? `${bytes} B`
  : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB`
  : bytes < 1024 ** 3 ? `${(bytes / 1024 ** 2).toFixed(1)} MB`
  : `${(bytes / 1024 ** 3).toFixed(2)} GB`;

/** Throws if the server would refuse the number of files or the size of one. */
export function assertWithinLimits(files: { path: string; size: number }[]): void {
  if (files.length > MAX_FILES) {
    throw new Error(`the crate has ${files.length} files; a version may have at most ${MAX_FILES}. Combine or remove files.`);
  }
  for (const file of files) {
    const max = /^(?:ro-crate-metadata|preprint)\.json$/.test(file.path) ? MAX_DESCRIPTOR_BYTES : MAX_FILE_BYTES;
    if (file.size > max) {
      throw new Error(
        `${file.path} is ${size(file.size)} (${file.size} bytes); the limit for this file is ${size(max)} (${max} bytes). ` +
          "Shrink or split it, or host it elsewhere and list it in quod:fullData.",
      );
    }
  }
}
