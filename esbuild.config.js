import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";
import { buildPage, writeLicenses } from "./page/build.js";

// The CLI uses page/src/compile.ts when it exists and its own minimal page otherwise.
const page = {
  name: "quod-page",
  setup(esbuild) {
    const compile = resolve("page/src/compile.ts");
    esbuild.onResolve({ filter: /^virtual:quod-page$/ }, () =>
      existsSync(compile) ? { path: compile } : { path: "none", namespace: "quod-page" },
    );
    esbuild.onLoad({ filter: /.*/, namespace: "quod-page" }, () => ({ contents: "export const emitPageBundle = null;" }));
  },
};

await rm("dist", { recursive: true, force: true });
const { metafile } = await build({
  metafile: true,
  entryPoints: ["cli/src/index.ts"],
  outfile: "dist/cli/index.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  plugins: [page],
});
await writeLicenses(
  "dist/cli/THIRD-PARTY-LICENSES.txt",
  Object.keys(metafile.inputs).filter((path) => path.includes("node_modules/")),
);
await buildPage("dist/page");
