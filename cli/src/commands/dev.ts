import { createReadStream, lstatSync, mkdtempSync, rmSync, statSync, watch, type FSWatcher } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { buildCrate } from "./build.js";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

const ROOT_FILES = new Set(["ro-crate-metadata.json", "preprint.json", "PROMPT.md", "README.md", "data", "graphs"]);

export async function dev(directory: string, { port = "4173" }: { port?: string }): Promise<number> {
  const number = Number(port);
  if (!Number.isInteger(number) || number < 0 || number > 65535) throw new Error(`invalid --port "${port}"`);
  const dir = resolve(directory);
  statSync(dir);

  // Each build goes to a fresh folder, so a failed rebuild keeps serving the last good one.
  const temp = mkdtempSync(join(tmpdir(), "quod-dev-"));
  let current: string | undefined;
  let builds = 0;
  async function rebuild(): Promise<void> {
    const out = join(temp, String(++builds));
    try {
      if (await buildCrate(dir, { out })) {
        const previous = current;
        current = out;
        console.log(`reloaded (build ${builds}); refresh the browser`);
        if (previous) rmSync(previous, { recursive: true, force: true });
        return;
      }
    } catch (error) {
      console.error(`error  ${(error as Error).message}`);
    }
    console.error(current ? "build failed; still serving the last good build" : "build failed; fix the problems above");
  }

  const server = createServer((request, response) => {
    const reply = (status: number, text: string) => {
      response.writeHead(status, { "content-type": TYPES[".txt"] });
      response.end(text);
    };
    // Rejecting other host names blocks DNS rebinding from web pages.
    const host = request.headers.host?.replace(/:\d+$/, "");
    if (host !== "127.0.0.1" && host !== "localhost") return reply(403, "forbidden");
    if (!current) return reply(503, "The crate does not build yet. See the terminal.");
    let path: string;
    try {
      path = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
    } catch {
      return reply(400, "bad request");
    }
    let file = resolve(current, `.${path}`);
    if (file !== current && !file.startsWith(current + sep)) return reply(404, "not found");
    let stat = statSync(file, { throwIfNoEntry: false });
    if (stat?.isDirectory()) stat = statSync((file = join(file, "index.html")), { throwIfNoEntry: false });
    if (!stat?.isFile()) return reply(404, "not found");
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
    createReadStream(file).on("error", () => response.destroy()).pipe(response);
  });

  let timer: NodeJS.Timeout | undefined;
  let queue = Promise.resolve();
  const changed = () => {
    clearTimeout(timer);
    timer = setTimeout(() => (queue = queue.then(rebuild)), 100);
  };
  // Folders, not files, are watched: editors often save by renaming over the file.
  const folders = new Map<string, FSWatcher>();
  const watchFolders = () => {
    for (const name of ["data", "graphs"]) {
      const path = join(dir, name);
      const exists = lstatSync(path, { throwIfNoEntry: false })?.isDirectory();
      if (exists && !folders.has(name)) {
        const watcher = watch(path, changed);
        watcher.on("error", () => {
          watcher.close();
          folders.delete(name);
        });
        folders.set(name, watcher);
      } else if (!exists) {
        folders.get(name)?.close();
        folders.delete(name);
      }
    }
  };
  const rootWatcher = watch(dir, (_event, name) => {
    if (name && !ROOT_FILES.has(name.toString())) return;
    watchFolders();
    changed();
  });
  watchFolders();

  try {
    await rebuild();
    await new Promise<void>((done, fail) => {
      server.once("error", fail);
      server.listen(number, "127.0.0.1", done);
    });
    console.log(`serving http://127.0.0.1:${(server.address() as { port: number }).port}  (Ctrl+C to stop)`);
    await new Promise<void>((done) => {
      process.once("SIGINT", done);
      process.once("SIGTERM", done);
    });
  } finally {
    clearTimeout(timer);
    rootWatcher.close();
    for (const watcher of folders.values()) watcher.close();
    server.closeAllConnections();
    server.close();
    await queue;
    rmSync(temp, { recursive: true, force: true });
  }
  return 0;
}
