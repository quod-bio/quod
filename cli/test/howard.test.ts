// The Howard example, and a crate mixing CSV tables with a Newick file, built with the CLI and driven in a
// real browser. If no browser can be launched these tests fail: they never skip.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type FrameLocator, type Page } from "playwright";

const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const howard = fileURLToPath(new URL("../../examples/gpcr-basal-activity", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "quod-howard-"));
const site = join(temp, "site");
const GRAPHS = ["gpcrome-basal", "variant-mechanisms", "structure-positions", "mutational-landscape"];

const run = (...args: string[]) => {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
};
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));

// ---------- A Brassicaceae-style crate: two tables and a species tree ----------

const NEWICK = "((Arabidopsis_thaliana:5,Capsella_rubella:5):12,(Brassica_rapa:8,Brassica_oleracea:8):9);\n";

const TREE_GRAPH = `export const meta = {
  id: 'species-tree', title: 'Species tree', subtitle: 'Leaves of the tree.', caption: 'Genome sizes beside the tree.',
  source: 'Fig. 1', kind: 'svg', inputs: { tables: ['genomes', 'orthogroups'], files: ['species_tree'] },
};
export default async function render({ root, data, theme, width, height, d3, kit, onExportReady }) {
  const tokens = data.files.species_tree.match(/[(),;]|[^(),;]+/g);
  let at = 0;
  const node = () => {
    const out = {};
    if (tokens[at] === '(') {
      out.children = [];
      do { at += 1; out.children.push(node()); } while (tokens[at] === ',');
      at += 1;
    }
    if (!'(),;'.includes(tokens[at])) { out.name = tokens[at].split(':')[0]; at += 1; }
    return out;
  };
  const tree = d3.cluster().size([height - 40, width / 2])(d3.hierarchy(node()));
  const svg = kit.svg('svg', { width, height, viewBox: '0 0 ' + width + ' ' + height });
  for (const link of tree.links()) {
    svg.append(kit.svg('path', { d: 'M' + link.source.y + ',' + link.source.x + 'V' + link.target.x + 'H' + link.target.y, fill: 'none', stroke: theme.tokens.ink }));
  }
  const sizes = new Map(data.tables.genomes.map((row) => [row.species, row.size_mb]));
  for (const leaf of tree.leaves()) {
    const groups = data.tables.orthogroups.filter((row) => row.species === leaf.data.name).length;
    svg.append(kit.svg('text', { x: leaf.y + 6, y: leaf.x + 4, fill: theme.tokens.ink, class: 'leaf' },
      leaf.data.name + ' ' + sizes.get(leaf.data.name) + ' Mb, ' + groups + ' orthogroup'));
  }
  root.append(svg);
  onExportReady({ kind: 'svg', element: root });
}
`;

function writeBrassicaceae(dir: string) {
  const source = json(join(howard, "ro-crate-metadata.json"))["@graph"];
  const rootEntity = source.find((entity: any) => entity["@id"] === "./");
  const write = (path: string, text: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const sources = [{ url: "https://example.org/results.tsv", path: "results.tsv" }];
  const table = (name: string, fields: [string, string][], rows: string[]) => {
    write(`data/${name}.csv`, `${[fields.map(([field]) => field).join(), ...rows].join("\n")}\n`);
    write(`data/${name}.schema.json`, JSON.stringify({
      fields: fields.map(([field, type]) => ({ name: field, type, description: `The ${field}.` })), primaryKey: [fields[0][0]], missingValues: [""],
    }));
    return [
      { "@id": `data/${name}.csv`, "@type": "File", name, encodingFormat: "text/csv", conformsTo: { "@id": `data/${name}.schema.json` }, "quod:tableName": name, "quod:sources": sources },
      { "@id": `data/${name}.schema.json`, "@type": "File", name: `${name} schema`, encodingFormat: "application/json" },
    ];
  };
  const species = ["Arabidopsis_thaliana", "Capsella_rubella", "Brassica_rapa", "Brassica_oleracea"];
  write("data/species_tree.nw", NEWICK);
  const meta = { name: "Species tree", "quod:subtitle": "Leaves of the tree.", "quod:caption": "Genome sizes beside the tree.", "quod:sourceFigure": "Fig. 1", "quod:kind": "svg" };
  const parts = [
    ...table("genomes", [["species", "string"], ["size_mb", "integer"]], species.map((name, i) => `${name},${[120, 135, 280, 490][i]}`)),
    ...table("orthogroups", [["orthogroup", "string"], ["species", "string"]], species.map((name, i) => `OG${i},${name}`)),
    { "@id": "data/species_tree.nw", "@type": "File", name: "Species tree (Newick)", encodingFormat: "text/x-newick", "quod:fileKey": "species_tree", "quod:sources": sources },
    { "@id": "graphs/species-tree.js", "@type": ["File", "SoftwareSourceCode"], ...meta, "quod:inputs": { tables: ["genomes", "orthogroups"], files: ["species_tree"] } },
    { "@id": "preprint.json", "@type": "File", name: "Preprint", encodingFormat: "application/json" },
    { "@id": "PROMPT.md", "@type": "File", name: "Prompt", encodingFormat: "text/markdown" },
  ];
  write("graphs/species-tree.js", TREE_GRAPH);
  write("PROMPT.md", "Explore {{title}}.\n");
  write("preprint.json", readFileSync(join(howard, "preprint.json"), "utf8").replace(/"path": "figures\/[^"]+"/g, '"path": "https://example.org/figure.png"'));
  const root = { ...rootEntity, hasPart: parts.map((entity) => ({ "@id": entity["@id"] })), "quod:slug": "brassicaceae" };
  delete root["quod:fullData"];
  const keep = source.filter((entity: any) => !/^(\.\/$|data\/|graphs\/|preprint\.json|PROMPT\.md|README\.md)/.test(entity["@id"]));
  write("ro-crate-metadata.json", JSON.stringify({ "@context": json(join(howard, "ro-crate-metadata.json"))["@context"], "@graph": [...keep, root, ...parts] }));
}

// ---------- Server and browser ----------

const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png" };
const server = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url!, "http://site").pathname);
  const file = join(site, path.endsWith("/") ? `${path}index.html` : path);
  if (!existsSync(file)) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": MIME[extname(file)] ?? "text/plain; charset=utf-8" }).end(readFileSync(file));
});
let browser: Browser;
let origin: string;

async function launch(): Promise<Browser> {
  const args = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]; // WebGL without a GPU
  const failures: string[] = [];
  for (const channel of ["chrome", "msedge", undefined]) {
    try {
      return await chromium.launch({ channel, args });
    } catch (error) {
      failures.push(`${channel ?? "bundled chromium"}: ${String(error).split("\n")[0]}`);
    }
  }
  throw new Error(`No browser could be launched.\n${failures.join("\n")}`);
}

/** A page that records every console error, failed or outside request. */
async function open(path: string) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark", reducedMotion: "reduce" });
  context.setDefaultTimeout(60000);
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("request", (request) => { if (/^(https?|wss?):/.test(request.url()) && !request.url().startsWith(origin)) problems.push(`outside ${request.url()}`); });
  page.on("response", (response) => { if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`); });
  page.on("requestfailed", (request) => problems.push(`failed ${request.url()}`));
  page.on("console", (message) => { if (message.type() === "error") problems.push(message.text()); });
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto(`${origin}${path}`);
  return { context, page, problems };
}

async function graph(page: Page, id: string): Promise<FrameLocator> {
  await page.locator(`#g-${id}`).scrollIntoViewIfNeeded();
  await page.locator(`#g-${id} [data-state="ready"]`).waitFor();
  return page.frameLocator(`#g-${id} iframe`);
}

/** Download the PNG and count, in the graph area between title and footer, its colours and near-black pixels. */
async function exportPng(page: Page, id: string) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.locator(`#g-${id} [data-action="export"]`).click()]);
  const base64 = readFileSync(await file.path()).toString("base64");
  return page.evaluate(async (base64) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const top = Math.round(image.height * 0.16);
    const { data } = context.getImageData(0, top, image.width, Math.round(image.height * 0.7));
    const colours = new Set<number>();
    let black = 0;
    for (let i = 0; i < data.length; i += 16) {
      colours.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
      if (Math.max(data[i], data[i + 1], data[i + 2]) < 10) black += 1;
    }
    return { width: image.width, colours: colours.size, black: black / (data.length / 16) };
  }, base64);
}

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  assert.match(run("check", howard), /4 tables, 12909 rows, 0 other files, 4 graphs/);
  run("build", howard, "--out", join(site, "howard"));
  const crate = join(temp, "brassicaceae");
  writeBrassicaceae(crate);
  run("check", crate);
  run("build", crate, "--out", join(site, "brassicaceae"));
  browser = await launch();
});

after(async () => {
  await browser?.close();
  server.close();
  rmSync(temp, { recursive: true, force: true });
});

test("the build records figures and assets, so a rebuild removes stale ones", () => {
  const manifest: string[] = json(join(site, "howard", ".quod-build.json"));
  for (const path of ["figures/fig1.png", "assets/quod-page.js", "index.html", "data/gpr161_variants.json"]) assert.ok(manifest.includes(path), path);
  assert.equal(manifest.length, new Set(manifest).size);
  const out = join(temp, "rebuilt");
  run("build", howard, "--out", out);
  writeFileSync(join(out, "figures/old.png"), "stale");
  writeFileSync(join(out, ".quod-build.json"), JSON.stringify([...manifest, "figures/old.png"]));
  writeFileSync(join(out, "figures/mine.png"), "not the build's");
  run("build", howard, "--out", out);
  assert.ok(!existsSync(join(out, "figures/old.png")));
  assert.ok(existsSync(join(out, "figures/mine.png")));
  assert.ok(existsSync(join(out, "figures/fig1.png")));
});

describe("in the browser", { timeout: 600000 }, () => {
  test("Howard: four graphs, their controls, the theme toggle and PNG export", async () => {
    const { page, problems, context } = await open("/howard/#visualise");

    for (const id of GRAPHS) {
      await graph(page, id);
      const png = await exportPng(page, id);
      assert.equal(png.width, 2304, id);
      assert.ok(png.colours > 30, `${id}: the PNG looks blank (${png.colours} colours)`);
    }

    const ranking = await graph(page, "gpcrome-basal");
    const input = ranking.locator(".qk-input");
    await input.fill("GP");
    assert.equal(await ranking.locator(".qk-list").isVisible(), false);
    assert.equal(await ranking.getByText(/, rank \d+$/).count(), 0);
    await input.fill("GPR");
    assert.equal(await ranking.getByText(/, rank \d+$/).count(), 8);
    await input.fill("GPR161");
    await input.press("Enter");
    await ranking.getByText(/^GPR161: 0\.\d\d, rank \d+$/).waitFor();
    assert.ok(await ranking.getByText(/^GPR/).filter({ hasText: /, rank/ }).evaluateAll((all) => all.every((node) => /^GPR161\b/.test(node.textContent!))), "only the picked receptor stays ringed");
    await ranking.locator("svg circle").first().hover({ force: true });
    await ranking.locator(".qk-tip").getByText(/^Rank \d+ of 901/).waitFor();

    const mechanisms = await graph(page, "variant-mechanisms");
    await mechanisms.getByText("309 variants: cAMP lost, surface kept").waitFor();
    await mechanisms.getByRole("radio", { name: "Positions (528)" }).click();
    await mechanisms.getByText("10 of 528 positions: cAMP lost, surface kept").waitFor();

    const structure = await graph(page, "structure-positions");
    assert.equal(await structure.locator("canvas").count(), 1);
    // Orbit: a drag turns the structure. Hover: some point across it names a residue.
    const canvas = structure.locator("canvas");
    const box = (await canvas.boundingBox())!;
    const home = await canvas.screenshot();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 160, box.y + box.height / 2 + 60, { steps: 5 });
    await page.mouse.up();
    assert.ok(!home.equals(await canvas.screenshot()), "dragging did not turn the structure");
    await page.locator('#g-structure-positions [data-action="reset"]').click();
    let named = false;
    for (let step = 0; step < 60 && !named; step += 1) {
      await page.mouse.move(box.x + box.width * (0.3 + 0.007 * step), box.y + box.height * (0.35 + 0.005 * step));
      named = await structure.locator(".qk-tip").isVisible();
    }
    assert.ok(named, "hovering the structure never named a residue");
    const grey = structure.getByRole("switch", { name: "Grey out surface-affected" });
    await grey.click();
    assert.equal(await grey.getAttribute("aria-checked"), "false");
    await structure.getByRole("radio", { name: "Surface effect (Fig. 4a)" }).click();
    assert.equal(await grey.isVisible(), false);

    const landscape = await graph(page, "mutational-landscape");
    assert.equal(await landscape.locator("svg image").count(), 3);
    await landscape.getByRole("radio", { name: "cAMP" }).click();
    await landscape.locator("svg image").nth(1).waitFor({ state: "detached" });
    assert.equal(await landscape.locator("svg image").count(), 1);

    await page.setViewportSize({ width: 1000, height: 800 });
    for (const id of GRAPHS) {
      const frame = await graph(page, id);
      const drawn = frame.locator(id === "structure-positions" ? "canvas" : "svg[role=img]");
      const room = (await page.locator(`#g-${id} iframe`).boundingBox())!.width;
      for (let tries = 0; Math.abs(((await drawn.boundingBox())?.width ?? 0) - room) > 1; tries += 1) {
        assert.ok(tries < 100, `${id} did not follow a resize`);
        await page.waitForTimeout(100);
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.locator(".q-nav__theme").click();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    for (const id of GRAPHS) {
      const frame = await graph(page, id);
      await frame.locator('html[style*="--qk-bg: #ffffff"]').waitFor();
      const png = await exportPng(page, id);
      assert.ok(png.colours > 30, `${id}: the light PNG looks blank`);
      // On the light theme a mostly black ribbon would mean the colour blending broke.
      if (id === "structure-positions") assert.ok(png.black < 0.03, `${png.black} of the 3D view is black`);
    }

    assert.deepEqual(problems, []);
    await context.close();
  });

  test("a graph reads two tables and a Newick file inside the locked iframe", async () => {
    const { page, problems, context } = await open("/brassicaceae/#visualise");
    const frame = await graph(page, "species-tree");
    assert.equal(await page.locator("#g-species-tree iframe").getAttribute("sandbox"), "allow-scripts");
    assert.match((await frame.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content"))!, /connect-src 'none'/);
    assert.deepEqual((await frame.locator("text.leaf").allTextContents()).sort(), [
      "Arabidopsis_thaliana 120 Mb, 1 orthogroup",
      "Brassica_oleracea 490 Mb, 1 orthogroup",
      "Brassica_rapa 280 Mb, 1 orthogroup",
      "Capsella_rubella 135 Mb, 1 orthogroup",
    ]);
    assert.deepEqual(problems, []);
    await context.close();
  });
});
