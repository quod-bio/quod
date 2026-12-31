// quod:layout (spec/SPEC.md section 2.3): the order of the HTML, then the built pages in a real browser. The
// rules `check` applies are in spec/conformance. If no browser can be launched these tests fail: they never skip.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Browser, type BrowserContextOptions, chromium, type Page } from "playwright";
import { loadCrate } from "../src/core/crate.js";
import { validateCrate } from "../src/core/validate.js";
import { follow, landed, outline, sidebar } from "./nav.js";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const cli = join(repo, "dist/cli/index.js");
const temp = mkdtempSync(join(tmpdir(), "quod-layout-"));
const site = join(temp, "site");
after(() => rmSync(temp, { recursive: true, force: true }));

const PAPER = "spec/conformance/valid/layout"; // graphs counts (placed in the text), scores and both
const MARKDOWN = "cli/test/fixtures/markdown-paper";
const PREPRINT = "examples/culex-pipiens-pangenome";

/** A copy of a Quod with this layout, and without the files named in `drop`. */
function variant(name: string, source: string, layout: unknown, drop: string[] = []): string {
  const dir = join(temp, name);
  cpSync(join(repo, source), dir, { recursive: true });
  const file = join(dir, "ro-crate-metadata.json");
  const crate = JSON.parse(readFileSync(file, "utf8"));
  const root = crate["@graph"].find((e: any) => e["@id"] === "./");
  if (layout === undefined) delete root["quod:layout"];
  else root["quod:layout"] = layout;
  root.hasPart = root.hasPart.filter((ref: any) => !drop.includes(ref["@id"]));
  crate["@graph"] = crate["@graph"].filter((e: any) => !drop.includes(e["@id"]));
  for (const path of drop) rmSync(join(dir, path));
  writeFileSync(file, JSON.stringify(crate));
  return dir;
}

function build(name: string, dir: string, ...flags: string[]): string {
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, "build", dir, "--out", join(site, name), ...flags], { encoding: "utf8" });
  assert.equal(status, 0, stdout + stderr);
  return readFileSync(join(site, name, "index.html"), "utf8");
}
const page = (name: string, source: string, layout: unknown, drop?: string[]) => build(name, variant(name, source, layout, drop));

const all = (html: string, pattern: RegExp) => [...html.matchAll(pattern)].map((match) => match[1]);
const headings = (html: string) => all(html, /<h2 class="q-pre__h" id="([^"]+)"/g);
const contents = (html: string) => all(html, /class="q-toc__link" data-level="1" href="#([^"]+)"/g);
const listed = (html: string) => all(html.slice(html.indexOf('id="visualise"')), /<article class="q-graph q-graph--framed" id="([^"]+)"/g);
const messages = (dir: string) => validateCrate(loadCrate(dir)).errors.map(({ message }) => message).join("\n");

test("sections of a manuscript move whole, and the contents tree, footnotes and figure numbers follow", () => {
  const plain = page("plain", PAPER, undefined);
  assert.deepEqual(headings(plain), ["s-abstract", "s-introduction", "s-results", "s-data-availability", "s-footnotes-list"]);

  const html = page("sections", PAPER, { sections: ["results", "Introduction"] });
  const order = ["s-results", "s-introduction", "s-abstract", "s-data-availability", "s-footnotes-list"];
  assert.deepEqual(headings(html), order);
  assert.deepEqual(contents(html), order);
  const at = ["Text before the first heading", 'id="s-results"', 'id="g-counts"', 'id="s-introduction"', 'id="s-aims"', 'id="s-abstract"', 'id="fn-1"'].map((text) => html.indexOf(text));
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
  assert.ok(at.every((position) => position >= 0));
  // Footnotes are numbered as they are now read; both survive, each linked both ways.
  assert.match(html, /<li id="fn-1"><p>Second\.<\/p>[\s\S]*<li id="fn-2"><p>First\.<\/p>/);
  assert.equal(all(html, /id="(fnref-\d)"/g).length, 2);

  const numbered = page("numbers", MARKDOWN, { sections: ["methods", "results"] });
  assert.match(numbered, /id="g-fig1"[\s\S]*?Figure 1</);
  assert.equal(readFileSync(join(site, "numbers/llms.txt"), "utf8").match(/## Outline\n\n- (\w+)/)![1], "Abstract", "llms.txt keeps the order of the text");
});

test("sections of a preprint: ids or headings, anchors unchanged, the abstract first unless listed", () => {
  const preprint = JSON.parse(readFileSync(join(repo, PREPRINT, "preprint.json"), "utf8"));
  const before = page("pre-plain", PREPRINT, undefined);
  const { id, heading } = preprint.sections.at(-1);
  const middle = preprint.sections[2];

  const html = page("pre-moved", PREPRINT, { sections: [heading, middle.id] });
  const anchors = headings(before);
  assert.equal(headings(html)[0], "s-abstract");
  assert.deepEqual(headings(html).slice(1, 3), [`s-${id}`, `s-${middle.id}`].map((anchor) => anchors.find((a) => a === anchor)));
  assert.deepEqual([...headings(html)].sort(), [...anchors].sort(), "nothing is lost or renamed");
  assert.deepEqual(contents(html).slice(0, 3), headings(html).slice(0, 3), "listed end matter joins the main contents");

  assert.deepEqual(headings(page("pre-abstract", PREPRINT, { sections: [middle.id, "abstract"] })).slice(0, 2), [`s-${middle.id}`, "s-abstract"]);
  assert.match(messages(variant("pre-wrong", PREPRINT, { sections: ["refs"] })), /sections names "refs", which is not a top-level section; the sections are abstract, /);
  assert.match(messages(variant("subsection", PAPER, { sections: ["aims"] })), /"aims", which is not a top-level section/);
});

test("figures are ordered, and the rest follow in hasPart order", () => {
  const usual = listed(page("order-plain", PREPRINT, undefined));
  const last = usual.at(-1)!;
  assert.equal(usual.length, 3);
  assert.deepEqual(listed(page("figures", PREPRINT, { figures: [last.slice("g-".length)] })), [last, ...usual.slice(0, -1)]);
});

test("a figure in the text has one caption: the Markdown's, or the graph's if that is empty", () => {
  const own = "Bars show the entropy in bits.";
  const written = "Entropy of each position, computed from the base frequencies in Table 1.";
  const text = (html: string) => /<article class="q-graph q-graph--inline[^"]*"[\s\S]*?<\/article>/.exec(html)![0].match(/<p class="q-graph__caption[^>]*>([^<]*)/g)!.join("\n");
  const html = page("caption", MARKDOWN, undefined);
  assert.ok(text(html).includes(written) && !text(html).includes(own), text(html));

  const same = variant("caption-same", MARKDOWN, undefined);
  const file = join(same, "manuscript.md");
  const caption = "Bars show the entropy in bits. The dashed line marks 2 bits, where all four bases are equally likely.";
  writeFileSync(file, readFileSync(file, "utf8").replace(written, caption));
  const inline = /<article class="q-graph q-graph--inline[^"]*"[\s\S]*?<\/article>/.exec(build("caption-same", same))![0];
  assert.equal(inline.split(caption).length - 1, 1);

  writeFileSync(file, readFileSync(file, "utf8").replace(caption, ""));
  assert.ok(text(build("caption-none", same)).includes(own));
});

test("a build that skips the check ignores what it cannot use", () => {
  const dir = variant("wrong", PAPER, { focus: "x", sections: ["nope", 3, "results"], figures: "scores", heroFigure: "../x", accentColor: "red" });
  const html = build("wrong", dir, "--skip-check");
  assert.equal(headings(html)[0], "s-results");
  assert.ok(!html.includes('class="q-hero') && !html.includes('style="color'));
});

const FOCUS_DATA = { focus: "data", heroFigure: "scores", figures: ["both"] };
const parts = (html: string) => all(html, /<section class="q-frame [^"]*" id="([^"]+)"/g);
const graphIds = (html: string) => all(html, /<article class="q-graph[^"]*" id="([^"]+)"/g);
const toc = (html: string) => all(html, /<p class="q-toc__group" id="q-toc-([^"]+)"/g);
const inData = (html: string) => all(html.slice(html.indexOf('id="data"')), /<section class="q-data__sec[^"]*" id="([^"]+)"/g);
/** Where the Figures list of the sidebar leads, in its order. */
const figureLinks = (html: string) => all(/<a class="q-toc__item" href="[^"]*">Figures<\/a>[\s\S]*?<\/ul>/.exec(html)![0], /<li><div class="q-toc__row"><a class="q-toc__item" href="#([^"]+)"/g);

test("the paper comes first, then Data, unless the focus is the data or figures outside the text", () => {
  for (const [name, layout, order] of [
    ["o-none", undefined, ["preprint", "data"]], ["o-paper", { focus: "manuscript" }, ["preprint", "data"]],
    ["o-data", { focus: "data" }, ["data", "preprint"]], ["o-figures", { focus: "figures" }, ["data", "preprint"]],
  ] as const) {
    const html = page(name, PAPER, layout);
    assert.deepEqual(parts(html), order, name);
    assert.deepEqual(toc(html), order.map((id) => (id === "preprint" ? "publication" : "data")), `${name}: the sidebar has the same order`);
    assert.match(html, new RegExp(`q-nav__brand" href="#${order[0]}"`));
  }
  assert.deepEqual(parts(page("o-in-text", MARKDOWN, { focus: "figures" })), ["preprint", "data"], "its one figure is in the text");
  assert.deepEqual(parts(page("o-in-text-data", MARKDOWN, { focus: "data" })), ["data", "preprint"]);
  const dataset = page("o-dataset", PAPER, { focus: "data" }, ["manuscript.md"]);
  assert.deepEqual([parts(dataset), toc(dataset)], [["data"], ["data"]]);
});

test("every figure is on the page once, and the sidebar lists them all, each where it is", () => {
  const cases = [
    // The figures of the text and the key figure are above Data, which lists only the others.
    ["f-none", PAPER, undefined, ["g-counts", "g-scores", "g-both"], ["g-counts", "g-scores", "g-both"], ["g-scores", "g-both"]],
    ["f-hero", PAPER, { heroFigure: "scores" }, ["g-scores", "g-counts", "g-both"], ["g-scores", "g-counts", "g-both"], ["g-both"]],
    ["f-order", PAPER, { figures: ["both"] }, ["g-counts", "g-both", "g-scores"], ["g-both", "g-counts", "g-scores"], ["g-both", "g-scores"]],
    ["f-in-text", MARKDOWN, undefined, ["g-fig1"], ["g-fig1", "fig-2"], []],
    ["f-hero-in-text", MARKDOWN, { heroFigure: "fig1" }, ["g-fig1"], ["g-fig1", "fig-2"], []],
    // With Data first they are all there: the key figure, then in the order of the layout.
    ["f-data", PAPER, FOCUS_DATA, ["g-scores", "g-both", "g-counts"], ["g-scores", "g-both", "g-counts"], ["g-scores", "g-both", "g-counts"]],
    ["f-data-in-text", MARKDOWN, { focus: "data" }, ["g-fig1"], ["g-fig1", "fig-2"], ["g-fig1"]],
  ] as const;
  for (const [name, source, layout, onPage, links, listedInData] of cases) {
    const html = page(name, source, layout);
    assert.deepEqual(graphIds(html), onPage, name);
    assert.deepEqual(figureLinks(html), links, `${name}: the sidebar`);
    for (const id of links) assert.equal(html.split(`id="${id}"`).length, 2, `${name}: one #${id}`);
    assert.equal(html.includes('id="visualise"'), listedInData.length > 0, `${name}: no empty Figures heading`);
    if (listedInData.length) assert.deepEqual(listed(html), listedInData, name);
    const rest = ["data-tables", "data-files", "data-citation", "data-ai"];
    assert.deepEqual(inData(html), listedInData.length ? ["visualise", ...rest] : rest, name);
  }
  // Where the text has a figure that is shown above, it keeps the caption and leads there.
  const html = page("f-data-pointer", PAPER, FOCUS_DATA);
  assert.match(html, /<figure class="q-pre__fig q-figref"><figcaption><strong>Figure 1\. [^<]*<\/strong> The counts\. <a href="#g-counts">Shown above, in Data ↑<\/a>/);
  assert.match(html, /id="g-counts"[\s\S]*?<p class="q-graph__number q-label">Figure 1<\/p>/);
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

// Each test has one page open at a time, so no more than three share a small CI runner.
describe("in the browser", { timeout: 180000, concurrency: 3 }, () => {
  before(async () => {
    page("hero", MARKDOWN, { sections: ["results"], heroFigure: "fig1" });
    page("all", PREPRINT, { focus: "figures", sections: ["results-synteny", "Abstract"], figures: ["shared-alleles"], heroFigure: "synteny-dotplots" });
    page("focus-data", PAPER, FOCUS_DATA);
    page("focus-figures", PAPER, { focus: "figures", heroFigure: "scores", figures: ["both"] });
    page("dataset", PAPER, { focus: "figures", heroFigure: "scores", figures: ["both"] }, ["manuscript.md"]);
    page("dataset-data", PAPER, { focus: "data", heroFigure: "scores" }, ["manuscript.md"]);
    page("one-figure", PAPER, { heroFigure: "scores" }, ["manuscript.md", "graphs/counts.js", "graphs/both.js"]);
    page("fallback", MARKDOWN, { focus: "figures" }); // its one graph is in the text
    page("fallback-data", "spec/conformance/valid/layout-fallback", { focus: "manuscript" });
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
    const tab = await context.newPage();
    const problems: string[] = [];
    tab.on("console", (message) => message.type() === "error" && problems.push(message.text()));
    tab.on("pageerror", (error) => problems.push(error.message));
    tab.on("request", (request) => { if (/^https?:/.test(request.url()) && !request.url().startsWith(origin)) problems.push(`outside ${request.url()}`); });
    await tab.goto(`${origin}/${path}`, { waitUntil: "load" }); // a test waits for the graphs it needs
    return { context, tab, problems };
  }
  const graphs = async (tab: Page) => (await outline(tab)).graphs;

  for (const colorScheme of ["dark", "light"] as const) {
    for (const [device, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
      test(`the key figure runs once, locked, under the headline finding: ${colorScheme}, ${device}`, async () => {
        const { context, tab, problems } = await open("hero/", { viewport, colorScheme });
        const hero = tab.locator("#hero");
        await hero.scrollIntoViewIfNeeded();
        await hero.locator('[data-state="ready"]').waitFor();
        assert.deepEqual(await graphs(tab), ["g-fig1"], "the text points to it instead of running it again");
        const iframe = hero.locator("iframe");
        assert.equal(await iframe.getAttribute("sandbox"), "allow-scripts");
        assert.match((await iframe.getAttribute("srcdoc"))!, /content="default-src 'none';[^"]*connect-src 'none'"/);
        const [finding, band, article] = await tab.evaluate(() => [".q-finding", ".q-hero", ".q-pre__article"].map((selector) => document.querySelector(selector)!.getBoundingClientRect()).map(({ top, bottom }) => [top, bottom]));
        assert.ok(finding![1]! <= band![0]! && band![1]! <= article![0]!, "between the finding and the text");
        assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
        assert.equal(await tab.frameLocator("#hero iframe").locator("svg rect").count(), 8);

        const background = () => tab.frameLocator("#hero iframe").locator("body").evaluate((body) => getComputedStyle(body.ownerDocument.documentElement).colorScheme + getComputedStyle(body).color);
        const first = await background();
        await tab.locator(".q-nav__theme").click();
        await tab.waitForFunction((was) => document.documentElement.dataset.theme !== was, colorScheme);
        await hero.locator('[data-state="ready"]').waitFor();
        await tab.waitForTimeout(300);
        assert.notEqual(await background(), first, "the figure follows the theme");
        assert.deepEqual(problems, []);
        await context.close();
      });
    }
  }

  test("a real paper with every property: both themes, desktop and phone, in both parts", async () => {
    const cases = (["dark", "light"] as const).flatMap((colorScheme) => [{ width: 1440, height: 900 }, { width: 390, height: 844 }].map((viewport) => ({ colorScheme, viewport })));
    for (const options of cases) {
      const { context, tab, problems } = await open("all/", options);
      const sound = async (graph: string) => {
        await tab.locator(graph).scrollIntoViewIfNeeded();
        await tab.locator(`${graph} [data-state="ready"]`).waitFor();
        assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
        assert.deepEqual([...new Set(await tab.locator("iframe").evaluateAll((frames) => frames.map((frame) => frame.getAttribute("sandbox"))))], ["allow-scripts"]);
      };
      assert.deepEqual(await outline(tab), { parts: ["data", "preprint"], graphs: ["g-synteny-dotplots", "g-shared-alleles", "g-absence-tests"] });
      assert.equal(await tab.evaluate(() => scrollY), 0);
      await sound("#g-synteny-dotplots");
      await follow(tab, "#g-absence-tests");
      await landed(tab, "#g-absence-tests");
      await sound("#g-absence-tests");
      await follow(tab, "#preprint");
      await landed(tab, "#preprint");
      assert.equal(await tab.locator("#preprint .q-graph").count(), 0);
      assert.deepEqual((await tab.locator("h2.q-pre__h").evaluateAll((nodes) => nodes.map(({ id }) => id))).slice(0, 3), ["s-results-synteny", "s-abstract", "s-introduction"]);
      assert.deepEqual(problems, []);
      await context.close();
    }
  });

  test("the key figure resets and exports, and the text links up to it", async () => {
    const { context, tab, problems } = await open("hero/");
    const pointer = tab.locator(".q-figref");
    assert.match((await pointer.textContent())!, /Figure 1\. Entropy along the motif Entropy of each position/);
    await pointer.locator("a").press("Enter"); // a click may go to the graph iframe that was there a frame ago
    await tab.locator('#hero [data-state="ready"]').waitFor();
    await landed(tab, "#g-fig1");
    for (const [action, extension] of [["export", "png"], ["svg", "svg"]]) {
      const [file] = await Promise.all([tab.waitForEvent("download"), tab.locator(`#hero [data-action="${action}"]`).click()]);
      assert.equal(file.suggestedFilename(), `motif-entropy-fig1.${extension}`);
      assert.ok(statSync(await file.path()).size > 500);
    }
    await tab.locator('#hero [data-action="reset"]').click();
    await tab.locator('#hero [data-state="ready"]').waitFor();
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("the page opens at its top, whatever comes first, and a link wins over that", async () => {
    for (const [path, order, place] of [
      ["focus-data/", ["data", "preprint"], null], ["focus-data/#preprint", ["data", "preprint"], "#preprint"], ["focus-data/#s-results", ["data", "preprint"], "#s-results"],
      ["focus-data/#g-both", ["data", "preprint"], "#g-both"], ["focus-data/#hero", ["data", "preprint"], "#hero"], ["focus-data/#nothing-here", ["data", "preprint"], null],
      ["focus-figures/", ["data", "preprint"], null], ["focus-figures/#visualise", ["data", "preprint"], "#visualise"], ["focus-figures/#t-genes", ["data", "preprint"], "#t-genes"],
      ["fallback/", ["preprint", "data"], null], ["fallback/#visualise", ["preprint", "data"], "#g-fig1"], ["plain/", ["preprint", "data"], null], ["plain/#data", ["preprint", "data"], "#data"],
      ["fallback-data/", ["overview", "data"], null], ["dataset/", ["overview", "data"], null], ["dataset/#data", ["overview", "data"], "#data"], ["dataset-data/#hero", ["overview", "hero", "data"], "#hero"],
    ] as const) {
      const { context, tab, problems } = await open(path);
      const { parts: found, graphs: ids } = await outline(tab);
      assert.deepEqual(found.filter((id) => order.some((part) => part === id)), order, path);
      assert.equal(new Set(ids).size, ids.length, path);
      if (place) await landed(tab, place);
      else assert.equal(await tab.evaluate(() => scrollY), 0, path);
      assert.deepEqual(problems, [], path);
      await context.close();
    }
  });

  test("with Data first the reader scrolls from the figures through the tables to the paper", async () => {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
      const { context, tab, problems } = await open("focus-data/", { viewport });
      assert.equal(await tab.locator("h1, h2").first().textContent(), "Data");
      const marks = await tab.evaluate(async () => {
        const seen: string[] = [];
        for (;;) {
          for (let i = 0; i < 2; i += 1) await new Promise(requestAnimationFrame);
          const mark = `${document.querySelector(".q-toc__group a[data-current]")!.textContent} ${document.querySelector<HTMLAnchorElement>('.q-toc [aria-current="true"]')!.hash}`;
          if (seen.at(-1) !== mark) seen.push(mark);
          if (innerHeight + scrollY >= document.documentElement.scrollHeight - 1) return seen;
          scrollBy(0, 60);
        }
      });
      assert.equal(new Set(marks).size, marks.length, "no mark comes back");
      const wanted = ["Data #visualise", "Data #g-scores", "Data #g-both", "Data #g-counts", "Data #data-tables", "Data #data-files", "Publication #s-abstract", "Publication #s-results"];
      assert.deepEqual(marks.filter((mark) => wanted.includes(mark)), wanted);
      // Every figure of the sidebar, and the one the text names, leads to the figure itself, which runs once.
      for (const id of ["g-counts", "g-both", "g-scores"]) {
        await follow(tab, `#${id}`);
        await landed(tab, `#${id}`);
        await tab.locator(`#${id} [data-state="ready"]`).waitFor();
      }
      // By key: just after the page jumps, Chromium may still send a click to the graph iframe that was there.
      await tab.locator(".q-figref a").press("Enter");
      await landed(tab, "#g-counts");
      assert.equal(await tab.locator("iframe").count(), 3);
      assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      assert.deepEqual(problems, []);
      await context.close();
    }
  });

  test("without a paper the key figure is under the headline finding, and Data has the others", async () => {
    for (const [path, expected] of [
      ["dataset/", ["g-scores", "g-both", "g-counts"]], ["one-figure/", ["g-scores"]], ["dataset-data/", ["g-scores", "g-counts", "g-both"]],
    ] as const) {
      const { context, tab, problems } = await open(path);
      assert.deepEqual(await graphs(tab), expected, path);
      const tops = await tab.evaluate(() => [".q-finding", ".q-hero", "#data", "#data-tables"].map((selector) => document.querySelector(selector)!.getBoundingClientRect().top));
      assert.deepEqual(tops, [...tops].sort((a, b) => a - b));
      await follow(tab, "#g-scores");
      await landed(tab, "#g-scores");
      await tab.locator('#hero [data-state="ready"]').waitFor();
      assert.deepEqual(problems, []);
      await context.close();
    }
  });

  test("the sidebar follows the layout, and a Quod without a paper has no Publication group", async () => {
    const cases = (["dark", "light"] as const).flatMap((colorScheme) => [{ width: 1280, height: 800 }, { width: 390, height: 844 }].map((viewport) => ({ colorScheme, viewport })));
    for (const options of cases) {
      const data = ["Figures", "Data tables", "Machine-readable files", "Citation", "Discuss with AI"];
      const { context, tab, problems } = await open("focus-figures/", options);
      const groups = await sidebar(tab);
      assert.deepEqual(groups, { Data: data, Publication: ["Abstract", "Introduction", "Results", "Data availability", "Footnotes"] });
      assert.deepEqual(Object.keys(groups), ["Data", "Publication"], "in the order of the page");
      const figures = tab.locator(".q-toc__item[href='#visualise']").locator("xpath=ancestor::li[1]/ul//a");
      assert.deepEqual(await figures.evaluateAll((links) => links.map((link) => link.getAttribute("href"))), ["#g-scores", "#g-both", "#g-counts"]);
      assert.equal(await tab.locator('.q-toc__fig[href="#g-counts"]').count(), 1, "a figure in the text is in Publication too");
      for (const href of ["#g-counts", "#s-results", "#g-both", "#preprint", "#data"]) {
        await follow(tab, href);
        await landed(tab, href);
        assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, href);
      }
      assert.deepEqual(problems, []);
      await context.close();

      const other = await open("dataset/", options);
      assert.deepEqual(await sidebar(other.tab), { Data: data });
      for (const href of ["#data", "#g-scores", "#t-genes", "#visualise"]) {
        await follow(other.tab, href);
        await landed(other.tab, href);
        assert.equal(await other.tab.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, href);
      }
      assert.deepEqual(other.problems, []);
      await other.context.close();
    }
  });

  test("without JavaScript every figure is still there once and nothing is hidden", async () => {
    const { context, tab } = await open("hero/", { javaScriptEnabled: false });
    assert.ok(await tab.locator("#hero #g-fig1").isVisible());
    assert.ok(await tab.locator(".q-figref a").isVisible());
    await context.close();
    const other = await open("dataset/", { javaScriptEnabled: false });
    assert.ok(await other.tab.locator("#g-scores").isVisible());
    await other.context.close();
  });
});
