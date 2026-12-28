// Parquet and external tables on the page, in a real browser. These tests never skip.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Browser, type BrowserContextOptions, chromium } from "playwright";
import { byteRange } from "../src/core/range.js";
import { padParquet } from "./parquet-helpers.js";

const SANDBOX = "allow-scripts";
const CSP = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'";

const root = fileURLToPath(new URL("../../", import.meta.url));
const suite = join(root, "spec/conformance");
const temp = mkdtempSync(join(tmpdir(), "quod-parquet-page-"));
const sites = join(temp, "site");
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".csv": "text/csv", ".woff2": "font/woff2" };

function build(name: string, dir: string) {
  const result = spawnSync(process.execPath, [join(root, "dist/cli/index.js"), "build", dir, "--out", join(sites, name)], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}
/** A copy of a conformance Quod with a graph that shows the tables it was given as JSON. */
function withGraph(name: string, inputs: object) {
  const dir = join(temp, name.replace("/", "-"));
  cpSync(join(suite, name), dir, { recursive: true });
  const source = join(dir, "graphs/values.js");
  cpSync(join(suite, "valid/mixed/graphs"), join(dir, "graphs"), { recursive: true });
  writeFileSync(source, readFileSync(source, "utf8").replace(/"inputs": \{[\s\S]*?\n  \}/, `"inputs": ${JSON.stringify(inputs)}`));
  const path = join(dir, "ro-crate-metadata.json");
  const crate = JSON.parse(readFileSync(path, "utf8"));
  const graph = JSON.parse(readFileSync(join(suite, "valid/mixed/ro-crate-metadata.json"), "utf8"))["@graph"].find((e: any) => e["@id"] === "graphs/values.js");
  crate["@graph"].push({ ...graph, "quod:inputs": inputs });
  crate["@graph"].find((e: any) => e["@id"] === "./").hasPart.push({ "@id": "graphs/values.js" });
  writeFileSync(path, JSON.stringify(crate));
  return dir;
}

/** Every request, as "path range". A path under /norange/ is served by a host that ignores Range. */
const requests: string[] = [];
const server = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url!, "http://x").pathname);
  requests.push(`${path} ${request.headers.range ?? ""}`.trim());
  const ranges = !path.startsWith("/norange/");
  let file = join(sites, path.replace(/^\/norange/, ""));
  try {
    if (statSync(file).isDirectory()) file = join(file, "index.html");
    const body = readFileSync(file);
    const range = ranges ? byteRange(request.headers.range, body.length) : undefined;
    response.writeHead(range ? 206 : 200, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      ...(range ? { "content-range": `bytes ${range[0]}-${range[1] - 1}/${body.length}` } : {}),
    }).end(range ? body.subarray(...range) : body);
  } catch {
    response.writeHead(404).end("not found");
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

before(async () => {
  build("mixed", join(suite, "valid/mixed"));
  build("external", join(suite, "valid/external-tables"));
  build("codecs-static", join(suite, "valid/parquet-only"));
  build("external-graph", withGraph("valid/external-tables", { tables: ["genes"], files: [] }));
  build("codecs", withGraph("valid/parquet-only", { tables: ["with_snappy", "with_zstd", "with_gzip", "with_none"], files: [] }));
  build("dates", withGraph("valid/dates", { tables: ["samples", "visits"], files: [] }));
  build("types", withGraph("valid/types", { tables: ["types"], files: [] }));

  const large = join(temp, "large");
  cpSync(join(suite, "valid/large-graph-table"), large, { recursive: true });
  padParquet(join(large, "data/genes.parquet"), 3_000_000);
  build("large", large);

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
  requests.length = 0;
  await page.goto(`${origin}/${path}`, { waitUntil: "networkidle" });
  return { context, page, problems };
}

/** What the graph's render() was given, once it has drawn. */
async function drawn(path: string) {
  const { context, page, problems } = await open(path);
  await page.locator('.q-graph__canvas[data-state="ready"], .q-graph__canvas[data-state="error"]').waitFor();
  assert.equal(await page.locator(".q-graph__status").textContent(), "");
  const iframe = page.locator("iframe");
  assert.equal(await iframe.getAttribute("sandbox"), SANDBOX);
  assert.ok((await iframe.getAttribute("srcdoc"))!.includes(`content="${CSP}"`));
  const tables = JSON.parse((await page.frameLocator("iframe").locator("svg text").textContent())!);
  assert.deepEqual(problems, []);
  await context.close();
  return { tables, requests: [...requests] };
}
const expected = (name: string) => JSON.parse(readFileSync(join(suite, "expected", name, "rows.json"), "utf8"));
const parquetRequests = (list: string[]) => list.filter((request) => /parquet/i.test(request));

describe("Parquet in the browser", () => {
  test("a page whose graphs read only CSV gets no Parquet code or data", async () => {
    const { tables, requests: seen } = await drawn("external-graph/");
    assert.deepEqual(tables, expected("external-tables"));
    assert.deepEqual(parquetRequests(seen), []);
    // It is not even in the build.
    for (const name of ["external-graph", "external", "codecs-static"]) {
      assert.throws(() => statSync(join(sites, name, "assets/quod-parquet.js")), /ENOENT/, name);
    }
    // Nor would the decoder need a looser policy: it has no WebAssembly.
    assert.ok(!/WebAssembly/.test(readFileSync(join(root, "dist/page/quod-parquet.js"), "utf8")));
  });

  test("tableColumns limits the rows of both formats to the declared columns", async () => {
    const { tables, requests: seen } = await drawn("mixed/");
    const rows = expected("mixed");
    assert.deepEqual(tables, {
      sites: rows.sites.map(({ gene, position }: any) => ({ gene, position })),
      genes: rows.genes.map(({ score }: any) => ({ score })),
    });
    assert.ok(seen.includes("/mixed/assets/quod-parquet.js"));
    assert.equal(seen.filter((request) => request.includes("genes.json")).length, 0);
  });

  test("every codec, type and date gives the rows a CSV would", async () => {
    assert.deepEqual((await drawn("codecs/")).tables, expected("parquet-only"));
    assert.deepEqual((await drawn("types/")).tables, expected("types"));
    assert.deepEqual((await drawn("dates/")).tables, expected("dates"));
  });

  test("a large file is read by range, and whole from a host without ranges", async () => {
    const data = (list: string[]) => list.filter((request) => request.includes("genes.parquet"));
    const ranged = await drawn("large/");
    assert.deepEqual(ranged.tables, expected("large-graph-table"));
    assert.ok(data(ranged.requests).length >= 2);
    const bytes = data(ranged.requests).reduce((sum, request) => {
      const [, start, end] = /bytes=(\d+)-(\d+)$/.exec(request)!;
      return sum + Number(end) - Number(start) + 1;
    }, 0);
    assert.ok(bytes < 1_000_000, `${bytes} bytes read of 3,000,000`);

    const whole = await drawn("norange/large/");
    assert.deepEqual(whole.tables, expected("large-graph-table"));
    assert.equal(data(whole.requests).length, 1);
  });

  test("without graphs, a Parquet table has its statistics and first rows in the HTML", async () => {
    const { context, page, problems } = await open("codecs-static/", { javaScriptEnabled: false });
    const table = page.locator("#t-with_zstd");
    assert.match((await table.textContent())!, /300 rows · 3 columns/);
    assert.equal(await table.locator(".q-col").count(), 3);
    assert.equal(await table.locator(".q-preview tbody tr").count(), 50);
    assert.deepEqual(await table.locator(".q-table__files a").allTextContents().then((all) => all.map((text) => text.trim().split(/\s/)[0])), ["Parquet", "Schema"]);
    assert.deepEqual(problems, []);
    await context.close();
  });
});

describe("external tables in the Data view", () => {
  for (const [name, at] of [["with graphs", "external-graph/"], ["without graphs", "external/"]] as const) {
    test(`${name}: schema, size, checksum, link and snippets, with nothing fetched`, async () => {
      for (const options of [{}, { viewport: { width: 375, height: 812 }, colorScheme: "light" as const }]) {
        const { context, page, problems } = await open(`${at}#t-all_reads`, options);
        const row = page.locator("#t-all_reads");
        const text = (await row.textContent())!;
        assert.match(text, /External Parquet · 48,000,000 rows · 123 MB/);
        assert.match(text, /mapped_atdatetimeWhen it was mapped\.\s*qualityinteger · PhredMapping quality\./);
        assert.match(text, /read_idstring · key/);
        assert.match(text, /123,456,789 bytes/);
        assert.match(text, /[a-f0-9]{64}/);
        assert.ok(await row.locator(".q-fields").isVisible(), "a link to the table opens it");
        const link = row.locator('a[aria-label="Download all_reads from data.example.org"]');
        assert.equal(await link.getAttribute("href"), "https://data.example.org/all_reads.parquet");
        assert.equal(await page.locator("#t-all_reads-py").textContent(),
          `import quod_bio\n\nq = quod_bio.open("${origin}/${at}")\ntable = q.tables["all_reads"]`);
        assert.equal(await page.locator("#t-all_reads-sql").textContent(), "SELECT * FROM read_parquet('https://data.example.org/all_reads.parquet') LIMIT 100;");
        assert.match((await page.locator("#t-all_sites-sql").textContent())!, /read_csv\('https:/);
        // The entry without a schema stays a plain link.
        assert.equal(await page.locator(".q-files", { hasText: "Raw reads (FASTQ)" }).count(), 2);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
        assert.deepEqual(problems, []);
        assert.ok(requests.every((request) => !/all_reads|all_sites/.test(request)));
        await context.close();
      }
    });
  }

  test("a snippet copies as plain code", async () => {
    const { context, page } = await open("external/#t-all_reads", { permissions: ["clipboard-read", "clipboard-write"] });
    await page.locator('#t-all_reads [data-copy="#t-all_reads-py"]').click();
    await page.locator("#t-all_reads [data-copied]").waitFor();
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^import quod_bio\r?\n\r?\nq = quod_bio\.open\("http/);
    await context.close();
  });
});
