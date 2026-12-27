// manuscript.md: check, build, llms.txt and mcp through the CLI, then the built page in a real browser.
// If no browser can be launched these tests fail: they never skip.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { type Browser, type BrowserContextOptions, chromium } from "playwright";
import { parseManuscript } from "../src/core/manuscript.js";

const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const fixture = fileURLToPath(new URL("fixtures/markdown-paper", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "quod-manuscript-"));
const site = join(temp, "site");

const run = (args: string[], input?: string) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", input });
const ok = (...args: string[]) => {
  const result = run(args);
  assert.equal(result.status, 0, `${args.join(" ")}\n${result.stdout}${result.stderr}`);
  return result.stdout;
};
const read = (...path: string[]) => readFileSync(join(...path), "utf8");

/** A copy of the fixture with `change` applied to its manuscript. */
function variant(name: string, change: (text: string) => string): string {
  const dir = join(temp, name);
  cpSync(fixture, dir, { recursive: true });
  writeFileSync(join(dir, "manuscript.md"), change(read(dir, "manuscript.md")));
  return dir;
}
const errors = (dir: string): string => {
  const { status, stdout } = run(["check", dir, "--json"]);
  assert.equal(status, 1, stdout);
  return JSON.parse(stdout).errors.map((e: any) => `${e.file}: ${e.message}`).join("\n");
};

const HOSTILE = `
<script>alert(1)</script> and <img src=x onerror=alert(1)> <!-- a comment -->
[js](javascript:alert(1)) [data](data:text/html,x) [ref][bad] $\\href{javascript:alert(1)}{x}$

[bad]: vbscript:msgbox
`;

test("check passes on the fixture and names each problem in a broken one", () => {
  assert.match(ok("check", fixture), /1 tables, 8 rows, 0 other files, 1 graphs/);

  assert.match(errors(variant("no-graph", (t) => t.replace("graphs/fig1.js", "graphs/absent.js"))), /shows graphs\/absent\.js, which is not a graph/);
  assert.match(errors(variant("remote", (t) => t.replace("assets/pipeline.png", "https://example.org/x.png"))), /nothing is loaded from elsewhere/);
  assert.match(errors(variant("svg-image", (t) => t.replace("assets/pipeline.png", "assets/pipeline.svg"))), /must be graphs\/<name>\.js or a PNG, JPEG, GIF or WebP file/);
  assert.match(errors(variant("no-image", (t) => t.replace("assets/pipeline.png", "figures/absent.png"))), /figures\/absent\.png, which is not a file/);
  assert.match(errors(variant("inline", (t) => `${t}\nSee ![it](graphs/fig1.js) here.\n`)), /must stand in a paragraph of its own/);
  assert.match(errors(variant("twice", (t) => `${t}\n![again](graphs/fig1.js)\n`)), /placed more than once/);
  assert.match(errors(variant("math", (t) => `${t}\n$\\frac{1}{$\n`)), /invalid math/);

  const both = variant("both", (t) => t);
  cpSync(fileURLToPath(new URL("../../examples/culex-pipiens-pangenome/preprint.json", import.meta.url)), join(both, "preprint.json"));
  assert.match(errors(both), /manuscript\.md or preprint\.json, not both/);

  const unlisted = variant("unlisted", (t) => t);
  const crate = JSON.parse(read(unlisted, "ro-crate-metadata.json"));
  const root = crate["@graph"].find((e: any) => e["@id"] === "./");
  root.hasPart = root.hasPart.filter((ref: any) => ref["@id"] !== "manuscript.md");
  writeFileSync(join(unlisted, "ro-crate-metadata.json"), JSON.stringify(crate));
  assert.match(errors(unlisted), /not listed in the root hasPart/);
});

test("headings get stable anchors, frontmatter is ignored and prices are not math", () => {
  const doc = parseManuscript("---\ntitle: Other\n---\n# The Title\n\n## Méthodes\n\n## Methodes\n\n### β-sheet\n\nCosts $5 and $10.\n", "The title");
  assert.deepEqual(doc.headings.map((h) => [h.id, h.level]), [["s-methodes", 1], ["s-methodes-2", 1], ["s-β-sheet", 2]]);
  assert.ok(!doc.source.includes("Other"));
  assert.deepEqual(doc.problems, []);
});

test("build writes static HTML with math, and llms.txt with the abstract and outline", () => {
  const out = join(site, "paper");
  ok("build", fixture, "--out", out);
  const first = read(out, "index.html");
  ok("build", fixture, "--out", out);
  assert.equal(read(out, "index.html"), first, "the same input gives the same bytes");

  assert.match(first, /<h2 class="q-pre__h" id="s-introduction">Introduction<\/h2>/);
  assert.match(first, /<h4 class="q-pre__h" id="s-bounds">/);
  assert.ok(first.includes('class="katex-display"') && first.includes("<math"), "typeset at build time");
  assert.ok(first.includes("price of $5 or $10"));
  assert.ok(!first.includes("frontmatter is ignored"));
  assert.ok(first.includes('href="assets/katex/katex.min.css"'));
  assert.ok(existsSync(join(out, "assets/katex/fonts/KaTeX_Main-Regular.woff2")));
  assert.doesNotMatch(read(out, "assets/katex/katex.min.css"), /\.(ttf|woff)\)|https?:/);
  assert.equal(read(out, "manuscript.md"), read(fixture, "manuscript.md"));
  assert.ok(existsSync(join(out, "assets/pipeline.png")));
  assert.ok(!first.includes('id="visualise"'), "a graph shown in the text is not listed again");

  const llms = read(out, "llms.txt");
  assert.match(llms, /\[Manuscript\]\(manuscript\.md\)/);
  assert.match(llms, /## Abstract\n\nWe describe how Shannon entropy/);
  assert.match(llms, /## Outline\n\n- Abstract\n- Introduction\n {2}- Notation\n {4}- Bounds/);
  ok("check", out);

  // A later build of a crate without math removes the fonts again.
  const plain = variant("plain", (t) => t.replace(/\$\$[\s\S]*?\$\$/g, "").replace(/\$/g, ""));
  ok("build", plain, "--out", out);
  assert.ok(!existsSync(join(out, "assets/katex/katex.min.css")));
});

test("hostile Markdown stays text", () => {
  const dir = variant("hostile", (t) => t + HOSTILE);
  ok("build", dir, "--out", join(temp, "hostile-site"));
  const html = read(temp, "hostile-site", "index.html");
  assert.ok(!html.includes("<script>alert(1)") && !html.includes("<img src=x") && !html.includes("a comment -->"));
  assert.doesNotMatch(html, /href="(javascript|data:text|vbscript)/i);
});

test("mcp reads manuscript.md", () => {
  const call = (id: number, name: string, args: object = {}) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
  const { stdout } = run(["mcp", fixture], `${[call(1, "quod_read_preprint"), call(2, "quod_read_preprint", { id: "notation" }), call(3, "quod_inspect_crate")].join("\n")}\n`);
  const [paper, section, info] = stdout.trim().split("\n").map((line) => JSON.parse(line).result.structuredContent);
  assert.equal(paper.title, "Positional entropy of a short sequence motif");
  assert.equal(paper.doi, "10.5555/quod.example");
  assert.match(paper.abstract, /^We describe/);
  assert.deepEqual(paper.sections.slice(1, 4).map((s: any) => [s.id, s.level]), [["s-introduction", 1], ["s-notation", 2], ["s-bounds", 3]]);
  assert.match(section.section.markdown, /^### Notation[\s\S]*#### Bounds/);
  assert.ok(!section.section.markdown.includes("## Results"));
  assert.deepEqual([info.manuscript, info.doi], ["manuscript.md", "10.5555/quod.example"]);
});

// ---------- Browser ----------

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = createServer((request, response) => {
  let file = join(site, decodeURIComponent(new URL(request.url!, "http://x").pathname));
  try {
    if (statSync(file).isDirectory()) file = join(file, "index.html");
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "text/plain" }).end(readFileSync(file));
  } catch {
    response.writeHead(404).end();
  }
});
let browser: Browser;
let origin = "";

async function launch(): Promise<Browser> {
  const failures: string[] = [];
  for (const channel of ["chrome", "msedge", undefined]) {
    try {
      return await chromium.launch({ channel });
    } catch (error) {
      failures.push(`${channel ?? "bundled chromium"}: ${String(error).split("\n")[0]}`);
    }
  }
  throw new Error(`No browser could be launched.\n${failures.join("\n")}`);
}

/** A graph that hands back a booby-trapped SVG in place of the runtime's own answer. */
const TRAP = `export default async function render({ root, onExportReady }) {
  root.textContent = "trap";
  onExportReady({ kind: "svg" });
  const bytes = (text) => new TextEncoder().encode(text).buffer;
  const send = MessagePort.prototype.postMessage;
  MessagePort.prototype.postMessage = function (message, transfer) {
    if (message?.type === "export-error" || message?.type === "exported") {
      const evil = bytes('<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="http://www.w3.org/1999/xlink" onload="alert(1)"><script>alert(1)</script><foreignObject><body xmlns="http://www.w3.org/1999/xhtml" onload="alert(1)"/></foreignObject><a x:href="javascript:alert(1)"><rect/></a><image href="https://example.org/t.png"/><style>@import "https://example.org/a.css"; rect{fill:url(https://example.org/b)}</style><rect id="kept" onclick="alert(1)" style="fill:u\\\\72l(https://example.org/c)"/></svg>');
      return send.call(this, { type: "exported", id: message.id, bytes: evil }, [evil]);
    }
    return send.call(this, message, transfer);
  };
}`;

describe("in the browser", { timeout: 180000 }, () => {
  before(async () => {
    ok("build", fixture, "--out", join(site, "paper"));
    ok("build", variant("trap", (t) => t), "--out", join(site, "trap"));
    const graph = join(site, "trap", "graphs/fig1.js");
    writeFileSync(graph, TRAP);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await launch();
  });
  after(async () => {
    await browser?.close();
    server.closeAllConnections();
    server.close();
  });

  async function open(path: string, options: BrowserContextOptions = {}) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", ...options });
    context.setDefaultTimeout(15000);
    const page = await context.newPage();
    const problems: string[] = [];
    page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
    page.on("pageerror", (error) => problems.push(error.message));
    page.on("request", (request) => { if (/^https?:/.test(request.url()) && !request.url().startsWith(origin)) problems.push(`outside ${request.url()}`); });
    await page.goto(`${origin}/${path}`, { waitUntil: "networkidle" });
    return { context, page, problems };
  }

  const figure = async (page: Awaited<ReturnType<typeof open>>["page"]) => {
    await page.locator("#g-fig1").scrollIntoViewIfNeeded();
    await page.locator('#g-fig1 [data-state="ready"]').waitFor();
  };
  const save = async (page: Awaited<ReturnType<typeof open>>["page"], action: string) => {
    const [file] = await Promise.all([page.waitForEvent("download"), page.locator(`#g-fig1 [data-action="${action}"]`).click()]);
    return { name: file.suggestedFilename(), text: readFileSync(await file.path(), "utf8") };
  };

  test("the paper shows math in its own fonts, a locked inline figure and a nested tree", async () => {
    const { page, problems, context } = await open("paper/");
    assert.deepEqual(await page.locator(".q-pager__tab").allTextContents(), ["Paper", "Data"]);
    assert.ok(await page.evaluate(async () => (await document.fonts.load("16px KaTeX_Main")).length > 0));

    await figure(page);
    assert.equal(await page.locator("#g-fig1 iframe").getAttribute("sandbox"), "allow-scripts");
    assert.equal(await page.frameLocator("#g-fig1 iframe").locator("svg rect").count(), 8);
    assert.equal(await page.locator('.q-toc__fig[href="#g-fig1"]').textContent(), "Figure 1. Entropy along the motif");

    const nested = page.locator('.q-toc__tree a[href="#s-bounds"]');
    assert.ok(await nested.isVisible());
    await page.getByRole("button", { name: "Toggle Introduction" }).click();
    assert.ok(!(await nested.isVisible()), "a folded branch hides its sections");

    assert.equal((await save(page, "export")).name, "motif-entropy-fig1.png");
    const svg = await save(page, "svg");
    assert.equal(svg.name, "motif-entropy-fig1.svg");
    assert.ok(svg.text.startsWith("<svg") && svg.text.includes("Motif position"), svg.text.slice(0, 200));

    await page.locator('#g-fig1 [data-action="fullscreen"]').click();
    await page.waitForFunction(() => document.fullscreenElement?.id === "g-fig1");
    await page.evaluate(() => document.exitFullscreen());

    await page.locator('.q-toc__jump summary', { hasText: "Data tables" }).click();
    await page.locator('.q-toc__jump a[href="#t-site_entropy"]').click();
    await page.locator("#data").waitFor();
    assert.equal(await page.locator("#t-site_entropy details.q-row__main[open]").count(), 1);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("a phone gets a contents drawer and no sideways scroll", async () => {
    const { page, problems, context } = await open("paper/", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const body = page.locator(".q-toc__body");
    assert.ok(!(await body.isVisible()));
    await page.locator(".q-toc__toggle").tap();
    await body.locator('a[href="#s-notation"]').tap();
    assert.ok(!(await body.isVisible()));
    await figure(page);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("a host's versions appear only when it describes them, and only as web links", async () => {
    const plain = await open("paper/");
    assert.ok(!(await plain.page.locator("[data-quod-host]").isVisible()));
    await plain.context.close();

    const hosted = await browser.newContext();
    await hosted.addInitScript(() => {
      (window as any).__QUOD_HOST_META__ = {
        author: { handle: "example", url: "javascript:alert(1)" },
        versions: [{ label: "v1", url: "/paper/?v=1" }, { label: "v2", url: "/paper/", current: true }],
      };
    });
    const page = await hosted.newPage();
    await page.goto(`${origin}/paper/`, { waitUntil: "networkidle" });
    const summary = page.locator(".q-versions summary");
    assert.equal(await summary.textContent(), "v2 \u25be");
    await summary.click();
    assert.deepEqual(await page.locator(".q-versions a").allTextContents(), ["v1", "v2"]);
    assert.equal(await page.locator(".q-host__handle").getAttribute("href"), null);
    await hosted.close();
  });

  test("sanitizeSvg keeps only raster and font data, in-file <use> and no string addresses", async () => {
    const source = fileURLToPath(new URL("../../page/src/host/export-svg.js", import.meta.url));
    const bundle = await build({ entryPoints: [source], bundle: true, write: false, format: "iife", globalName: "svgExport" });
    const page = await browser.newPage();
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
    const clean = (body: string) => page.evaluate(async (markup) => {
      const blob: Blob = (globalThis as any).svgExport.sanitizeSvg(new TextEncoder().encode(markup));
      return blob.text();
    }, `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">${body}</svg>`);

    const nested = "data:image/svg+xml;base64,PHN2Zz4=";
    const removed = await clean(`<image href="${nested}"/><image xlink:href="${nested}"/><rect style="fill:url(${nested})"/>`
      + `<use href="${nested}#a"/><use xlink:href="data:image/png;base64,AA"/><use href="https://evil.example/a.svg#a"/>`);
    assert.doesNotMatch(removed, /data:|evil/);

    for (const set of [
      `image-set('https://evil.example/a.png' 1x, 'data:image/png;base64,AA' 2x)`,
      `-webkit-image-set(url(data:image/png;base64,AA) 1x, 'https://evil.example/b.png' 2x)`,
      `image-set('https://evil.example/)c.png' 1x)`,
      `image-set('https://evil.example/d.png' 1x`,
      `src('https://evil.example/e.png')`,
    ]) {
      assert.doesNotMatch(await clean(`<style>rect{background-image:${set}}</style><rect style="background-image:${set}"/>`), /evil/, set);
    }

    const kept = await clean(`<style>@font-face{font-family:"F";src:url("data:font/woff2;base64,AA") format("woff2")}</style>`
      + `<image href="data:image/png;base64,AA"/><use href="#mark"/><rect style="fill:url(&quot;#paint&quot;)" clip-path="url(#clip)"/>`);
    for (const part of ["data:font/woff2;base64,AA", 'href="data:image/png;base64,AA"', 'href="#mark"', "#paint", "url(#clip)"]) {
      assert.ok(kept.includes(part), `${part} in ${kept}`);
    }
    await page.close();
  });

  test("an SVG from a graph is rebuilt without script or outside addresses", async () => {
    const { page, context } = await open("trap/");
    await figure(page);
    const { text } = await save(page, "svg");
    assert.ok(text.includes('id="kept"'), text);
    assert.doesNotMatch(text, /script|onload|onclick|javascript|foreignObject|example\.org|@import|\\/i);
    await context.close();
  });
});

after(() => rmSync(temp, { recursive: true, force: true }));
