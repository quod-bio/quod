// Builds dist/page: the viewer's assets, everything a page needs with nothing fetched from elsewhere.
//   quod-page.js, quod-page.css     the page
//   quod-parquet.js                 the Parquet decoder, loaded only for a graph that reads a Parquet table
//   quod-frame.js, quod-frame.css   the runtime inside each locked graph iframe
//   quod-libs.js                    Plot, D3 and Three.js, inlined into those iframes
//   quod-fonts.css, fonts/          fonts for the page; quod-frame-fonts.css has them as data: URIs
//   THIRD-PARTY-LICENSES.txt   what these include; dist/cli has its own
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const modules = here("../node_modules/");

const FONTS = [
  { family: "Newsreader", css: "@fontsource-variable/newsreader/opsz.css", frameCss: "@fontsource-variable/newsreader/wght.css", frame: ["latin"] },
  { family: "Schibsted Grotesk", css: "@fontsource-variable/schibsted-grotesk/wght.css", frame: ["latin", "latin-ext", "extra"] },
  { family: "IBM Plex Mono", css: "@fontsource/ibm-plex-mono/400.css", frame: ["latin", "latin-ext"] },
];

/** The @font-face rules of a Fontsource stylesheet, one per subset, under the plain family name. */
async function fontRules(css, family) {
  const text = await readFile(join(modules, css), "utf8");
  return [...text.matchAll(/@font-face\s*\{[^}]*\}/g)].map(([rule]) => {
    const file = /url\(\.\/files\/([^)]+\.woff2)\)/.exec(rule)[1];
    const read = (name) => new RegExp(`${name}:\\s*([^;}]+)`).exec(rule)?.[1].trim();
    return {
      file: join(modules, css, "../files", file),
      name: file,
      face: (url) => `@font-face{font-family:"${family}";font-style:normal;font-weight:${read("font-weight")};font-display:swap;`
        + `src:url("${url}") format("woff2");unicode-range:${read("unicode-range")}}`,
    };
  });
}

async function fonts(outdir) {
  await mkdir(join(outdir, "fonts"), { recursive: true });
  let page = "";
  let frame = "";
  for (const { family, css, frameCss = css, frame: subsets } of FONTS) {
    for (const { file, name, face } of await fontRules(css, family)) {
      await copyFile(file, join(outdir, "fonts", name));
      page += `${face(`fonts/${name}`)}\n`;
    }
    for (const { file, name, face } of await fontRules(frameCss, family)) {
      if (!subsets.some((subset) => new RegExp(`^[a-z-]*${family.split(" ").at(-1).toLowerCase()}-${subset}-(wght|400)`).test(name))) continue;
      frame += `${face(`data:font/woff2;base64,${(await readFile(file)).toString("base64")}`)}\n`;
    }
  }
  await writeFile(join(outdir, "quod-fonts.css"), page);
  await writeFile(join(outdir, "quod-frame-fonts.css"), frame);
}

/** KaTeX's stylesheet and fonts, woff2 only, for manuscripts with math. */
async function katex(outdir) {
  const source = join(modules, "katex/dist");
  const out = join(outdir, "katex");
  await mkdir(join(out, "fonts"), { recursive: true });
  const css = (await readFile(join(source, "katex.min.css"), "utf8")).replace(/,url\(fonts\/[^)]+\.(woff|ttf)\) format\("(woff|truetype)"\)/g, "");
  await writeFile(join(out, "katex.min.css"), css);
  for (const name of await readdir(join(source, "fonts"))) {
    if (name.endsWith(".woff2")) await copyFile(join(source, "fonts", name), join(out, "fonts", name));
  }
}

/** Packages that d3's prebuilt files already contain, so esbuild never sees them as inputs. */
const INLINED = ["delaunator", "internmap", "robust-predicates"];

/**
 * Writes the licence of every package named in `paths` (package names or files under node_modules),
 * and of the Lucide icons copied into src/icons.ts.
 */
export async function writeLicenses(file, paths) {
  const packages = paths
    .map((path) => /^(@[^/]+\/)?[^/]+/.exec(path.split("node_modules/").at(-1))[0]);
  const texts = await Promise.all([...new Set(packages)].sort().map(async (name) => {
    const { version, license } = JSON.parse(await readFile(join(modules, name, "package.json"), "utf8"));
    const licence = (await readdir(join(modules, name))).find((entry) => /^licen[cs]e/i.test(entry));
    return `${name} ${version} (${license})\n\n${licence ? (await readFile(join(modules, name, licence), "utf8")).trim() : "No licence file in the package."}\n`;
  }));
  texts.push(await readFile(here("licenses/lucide.txt"), "utf8"));
  await writeFile(file, texts.join(`\n${"-".repeat(80)}\n\n`));
}

export async function buildPage(outdir) {
  const shared = { metafile: true, bundle: true, minify: true, target: "es2022", legalComments: "none", logLevel: "warning" };
  const [host, scripts] = await Promise.all([
    build({ ...shared, entryPoints: { "quod-page": here("src/host/page.js"), "quod-parquet": here("src/host/parquet.js") }, format: "esm", outdir }),
    build({ ...shared, entryPoints: { "quod-frame": here("src/frame/runtime.js"), "quod-libs": here("src/frame/libs.js") }, format: "iife", outdir }),
    build({ ...shared, entryPoints: { "quod-page": here("src/host/page.css"), "quod-frame": here("src/frame/frame.css") }, outdir }),
    fonts(outdir),
    katex(outdir),
  ]);
  await writeLicenses(join(outdir, "THIRD-PARTY-LICENSES.txt"), [
    ...FONTS.map(({ css }) => css),
    ...INLINED,
    "katex",
    ...[host, scripts].flatMap(({ metafile }) => Object.keys(metafile.inputs)).filter((path) => path.includes("node_modules/")),
  ]);
  // The host inlines these in <script> and <style>, so nothing in them may close the element early.
  for (const name of ["quod-libs.js", "quod-frame.js", "quod-frame.css", "quod-frame-fonts.css"]) {
    if (/<\/(script|style)|<!--/i.test(await readFile(join(outdir, name), "utf8"))) throw new Error(`${name} cannot be inlined`);
  }
}
