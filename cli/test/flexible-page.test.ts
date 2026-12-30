// The page of a crate without graphs or without a preprint, in a real browser. These tests never skip.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Browser, type BrowserContextOptions, chromium, type Page } from "playwright";

const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "quod-flex-page-"));
const sites = join(temp, "site");
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".csv": "text/csv", ".woff2": "font/woff2" };

const run = (...args: string[]) => {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, `${args.join(" ")}\n${result.stdout}${result.stderr}`);
};

function edit(dir: string, drop: (id: string) => boolean) {
  const file = join(dir, "ro-crate-metadata.json");
  const crate = JSON.parse(readFileSync(file, "utf8"));
  const dataset = crate["@graph"].find((e: any) => e["@id"] === "./");
  dataset.hasPart = dataset.hasPart.filter((ref: any) => !drop(ref["@id"]));
  crate["@graph"] = crate["@graph"].filter((e: any) => !drop(e["@id"]));
  writeFileSync(file, JSON.stringify(crate));
}

const server = createServer((request, response) => {
  let file = join(sites, decodeURIComponent(new URL(request.url!, "http://x").pathname));
  try {
    if (statSync(file).isDirectory()) file = join(file, "index.html");
    const body = readFileSync(file);
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(body);
  } catch {
    response.writeHead(404).end("not found");
  }
});

let browser: Browser;
let origin = "";

/** GitHub's runners ship Chrome and Windows ships Edge, so nothing has to be downloaded. */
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

before(async () => {
  const csvs = join(temp, "csvs");
  mkdirSync(csvs);
  const rows = Array.from({ length: 60 }, (_, i) => `s${i + 1},${i % 3 ? "treated" : "control"},${i === 5 ? "NA" : 60 - i},${i % 2 === 0}`);
  writeFileSync(join(csvs, "reads.csv"), ["sample,group,reads,passed", ...rows, ""].join("\n"));
  run("init", join(temp, "dataset"), "--from-dir", csvs);
  run("build", join(temp, "dataset"), "--out", join(sites, "dataset"));

  run("init", join(temp, "paper"));
  rmSync(join(temp, "paper", "graphs"), { recursive: true });
  edit(join(temp, "paper"), (id) => id.startsWith("graphs/"));
  run("build", join(temp, "paper"), "--out", join(sites, "paper"));

  run("init", join(temp, "figure"));
  rmSync(join(temp, "figure", "preprint.json"));
  edit(join(temp, "figure"), (id) => id === "preprint.json");
  run("build", join(temp, "figure"), "--out", join(sites, "figure"));

  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await launch();
});

after(async () => {
  await browser?.close();
  server.closeAllConnections();
  server.close();
  rmSync(temp, { recursive: true, force: true });
});

async function open(path: string, options: BrowserContextOptions = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto(`${origin}/${path}`, { waitUntil: "networkidle" });
  return { context, page, problems };
}

/** The views the sidebar leads to. */
const views = (page: Page) => page.locator(".q-toc__body a").evaluateAll((links) => links.map((link) => link.getAttribute("href")).filter((href) => ["#preprint", "#visualise", "#data"].includes(href!)));
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
const firstColumn = (page: Page) => page.locator(".q-preview tbody tr:visible td:first-child").first().textContent();

describe("in the browser", () => {
  test("dataset only: overview, column cards, preview and downloads, dark and light", async () => {
    for (const colorScheme of ["dark", "light"] as const) {
      const { context, page, problems } = await open("dataset/", { colorScheme });
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), colorScheme);
      assert.deepEqual(await views(page), ["#data"]);
      assert.equal(await page.locator("#preprint, #visualise, #quod-static").count(), 0);
      assert.ok(await page.locator(".q-over h1").isVisible());
      assert.equal(await page.locator(".q-col").count(), 4);
      const reads = page.locator(".q-col", { hasText: "reads" });
      assert.match((await reads.textContent())!, /Missing\s*1[\s\S]*Range\s*1 – 60/);
      assert.match((await page.locator(".q-col", { hasText: "group" }).textContent())!, /Top\s*treated \(40\), control \(20\)/);
      assert.equal(await page.locator(".q-preview tbody tr").count(), 50);
      assert.equal(await page.locator(".q-table__files a").count(), 3);

      await page.locator(".q-preview th button", { hasText: "reads" }).click();
      assert.equal(await firstColumn(page), "s50", "the smallest number first");
      await page.locator(".q-preview__filter").fill("control");
      assert.equal(await page.locator(".q-preview tbody tr:visible").count(), 17);
      assert.equal(await overflow(page), 0);
      assert.deepEqual(problems, []);
      await context.close();
    }
  });

  test("dataset only, on a phone and without JavaScript", async () => {
    for (const options of [{ viewport: { width: 375, height: 812 } }, { javaScriptEnabled: false }]) {
      const { context, page, problems } = await open("dataset/", options);
      assert.ok(await page.locator(".q-col").first().isVisible());
      assert.ok(await page.locator(".q-preview table").isVisible());
      assert.equal(await overflow(page), 0);
      assert.deepEqual(problems, []);
      await context.close();
    }
  });

  test("a preprint without graphs has a Publication and a Data group", async () => {
    const { context, page, problems } = await open("paper/");
    assert.deepEqual(await views(page), ["#preprint", "#data"]);
    assert.ok(await page.locator("#preprint").isVisible());
    await page.locator('.q-toc__group a[href="#data"]').click();
    await page.locator(".q-col").first().waitFor(); // the view changes on hashchange, after the click returns
    assert.deepEqual(problems, []);
    await context.close();
  });

  test("a figure without a preprint starts on its figures, under the overview, and exports", async () => {
    const { context, page, problems } = await open("figure/");
    assert.deepEqual(await views(page), ["#data", "#visualise"]);
    assert.ok(await page.locator(".q-over h1").isVisible());
    assert.ok(await page.locator("#visualise").isVisible());
    assert.ok(!(await page.locator("#data").isVisible()));
    await page.locator('.q-graph__canvas[data-state="ready"]').waitFor();
    const download = page.waitForEvent("download");
    await page.locator('[data-action="export"]').click();
    assert.equal((await download).suggestedFilename(), "figure-overview.png");
    await page.locator('.q-toc__group a[href="#data"]').click();
    await page.locator("#data").waitFor();
    assert.deepEqual(problems, []);
    await context.close();
  });
});
