import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const example = fileURLToPath(new URL("../../examples/culex-pipiens-pangenome", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "quod-build-"));
after(() => rmSync(temp, { recursive: true, force: true }));

const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
const read = (...path: string[]) => readFileSync(join(...path), "utf8");

const first = join(temp, "one");
const second = join(temp, "two");
for (const out of [first, second]) {
  const { status, stderr } = run("build", example, "--out", out);
  assert.equal(status, 0, stderr);
}

test("two builds give identical bytes", () => {
  for (const file of ["croissant.json", "llms.txt", "ro-crate-metadata.json", "index.html", "data/d_statistics.json"]) {
    assert.equal(read(first, file), read(second, file), file);
  }
});

test("the built crate carries a sha256 for every data file and still passes check", () => {
  const crate = JSON.parse(read(first, "ro-crate-metadata.json"));
  const data = crate["@graph"].filter((e: any) => e["@id"].startsWith("data/"));
  assert.equal(data.length, 32);
  for (const e of data) {
    assert.equal(e.sha256, createHash("sha256").update(readFileSync(join(first, e["@id"]))).digest("hex"), e["@id"]);
  }
  const { status, stderr } = run("check", first);
  assert.equal(status, 0, stderr);
});

test("index.html has static JSON-LD for the crate and Croissant, and rel=describedby", () => {
  const html = read(first, "index.html");
  const head = html.slice(0, html.indexOf("</head>"));
  assert.match(head, /<link rel="describedby" href="ro-crate-metadata\.json">/);
  const blocks = [...head.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map((m) => JSON.parse(m[1]!));
  assert.equal(blocks.length, 2);
  assert.deepEqual(blocks[0], JSON.parse(read(first, "ro-crate-metadata.json")));
  assert.deepEqual(blocks[1], JSON.parse(read(first, "croissant.json")));
});

test("the button of a built page leads to the Quod homepage", () => {
  assert.match(read(first, "index.html"), /<a class="[^"]*q-nav__cta" href="https:\/\/quod\.bio"/);
});

test("index.html says what a reader without JavaScript needs", () => {
  const html = read(first, "index.html");
  const preprint = JSON.parse(read(example, "preprint.json"));
  const dataset = JSON.parse(read(example, "ro-crate-metadata.json"))["@graph"].find((e: any) => e["@id"] === "./");
  const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
  assert.match(html.slice(0, html.indexOf("</head>")), /<link rel="alternate" type="text\/markdown" href="llms\.txt">/);

  const main = html.slice(html.indexOf("<main>"), html.indexOf("</main>"));
  const text = main.replace(/<[^>]+>/g, "");
  for (const value of [preprint.title, preprint.authors.join(", "), preprint.doi, preprint.abstract, dataset["quod:headlineFinding"]]) {
    assert.ok(text.includes(escape(value)), value);
  }
  assert.ok(main.includes(`datetime="${preprint.datePublished}"`));
  assert.ok(main.includes(`href="${dataset.license["@id"]}"`));

  const summary = main.slice(main.indexOf('<div id="quod-static"'), main.indexOf('<div class="q-pre__cols q-pre__body">'));
  const tables = dataset.hasPart.map((ref: any) => ref["@id"]).filter((id: string) => id.endsWith(".csv"));
  assert.equal(tables.length, 10);
  for (const csv of tables) {
    const schema = csv.replace(/\.csv$/, ".schema.json");
    for (const path of [csv, schema]) {
      assert.ok(summary.includes(`href="${path}"`), path);
      assert.ok(existsSync(join(first, path)), path);
    }
    for (const { name, unit } of JSON.parse(read(first, schema)).fields) {
      assert.ok(summary.includes(escape(unit ? `${name} (${unit})` : name)), name);
    }
  }
  for (const file of ["ro-crate-metadata.json", "croissant.json", "llms.txt"]) {
    assert.ok(summary.includes(`href="${file}"`) && existsSync(join(first, file)), file);
  }
});

test("hostile text is escaped everywhere in index.html, and builds stay identical", () => {
  const dir = join(temp, "hostile");
  assert.equal(run("init", dir).status, 0);
  const edit = (file: string, change: (json: any) => void) => {
    const json = JSON.parse(read(dir, file));
    change(json);
    writeFileSync(join(dir, file), JSON.stringify(json));
  };
  const title = "<script>alert(1)</script></article>";
  const abstract = "</article><script>alert(1)</script> & \"quoted\"";
  const column = "</td></article><script>alert(1)</script>";
  edit("preprint.json", (p) => {
    p.title = title;
    p.abstract = abstract;
    p.sections.unshift({ id: "abstract", heading: "Abstract", paragraphs: ["The authors' own."] });
  });
  edit("ro-crate-metadata.json", (c) => {
    c["@graph"].find((e: any) => e["@id"] === "./").name = title;
    c["@graph"].find((e: any) => e["@id"] === "data/example.csv").description = column;
  });
  edit("data/example.schema.json", (s) => {
    s.fields[0].description = column;
    s.fields[0].unit = column;
  });
  for (const out of ["a", "b"]) {
    const { status, stderr } = run("build", dir, "--out", join(temp, "hostile-out", out), "--skip-check");
    assert.equal(status, 0, stderr);
  }
  const html = read(temp, "hostile-out", "a", "index.html");
  assert.equal(html, read(temp, "hostile-out", "b", "index.html"));
  assert.ok(!html.includes("<script>alert(1)"));
  assert.equal(html.split("</article>").length - 1, html.split("<article").length - 1);
  const summary = html.slice(html.indexOf('<div id="quod-static"'), html.indexOf('<div class="q-pre__cols q-pre__body">'));
  assert.ok(summary.includes("<h2>Abstract</h2><p>&lt;/article&gt;&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quoted&quot;</p>"));
});

test("Croissant maps files, record sets, keys and types", () => {
  const croissant = JSON.parse(read(first, "croissant.json"));
  assert.equal(croissant["@type"], "sc:Dataset");
  assert.equal(croissant.conformsTo, "http://mlcommons.org/croissant/1.0");
  const file = croissant.distribution.find((f: any) => f["@id"] === "data/d_statistics.csv");
  assert.equal(file.encodingFormat, "text/csv");
  assert.match(file.sha256, /^[a-f0-9]{64}$/);
  const set = croissant.recordSet.find((r: any) => r.name === "d_statistics");
  assert.deepEqual(set.key.map((k: any) => k["@id"]), ["d_statistics/test", "d_statistics/locus_set", "d_statistics/site_class"]);
  const field = set.field.find((f: any) => f["@id"] === "d_statistics/d");
  assert.equal(field.dataType, "sc:Float");
  assert.deepEqual(field.source, { fileObject: { "@id": "data/d_statistics.csv" }, extract: { column: "d" } });
  assert.match(read(first, "llms.txt"), /^- d \(number\): D = /m);
});

test("build generates missing twins and lists them", () => {
  const dir = join(temp, "starter");
  assert.equal(run("init", dir).status, 0);
  assert.equal(run("build", dir, "--base", "quods/starter").status, 0);
  assert.equal(JSON.parse(read(dir, "dist/data/example.json"))[2].value, null);
  const root = JSON.parse(read(dir, "dist/ro-crate-metadata.json"))["@graph"][1];
  assert.ok(root.hasPart.some((ref: any) => ref["@id"] === "data/example.json"));
  assert.match(read(dir, "dist/index.html"), /<base href="\/quods\/starter\/">/);
});

test("build stops on a failing check and never overwrites the crate or unrelated files", () => {
  const dir = join(temp, "copy");
  cpSync(join(temp, "starter"), dir, { recursive: true });
  for (const out of [dir, temp, join(dir, "data/out")]) {
    const { status, stderr } = run("build", dir, "--out", out);
    assert.equal(status, 1);
    assert.match(stderr, /refusing/);
  }

  const out = join(temp, "site");
  assert.equal(run("build", dir, "--out", out).status, 0);
  writeFileSync(join(out, "keep.txt"), "mine");
  writeFileSync(join(dir, "data/example.csv"), "broken\n");
  assert.equal(run("build", dir, "--out", join(temp, "never")).status, 1);
  assert.ok(!existsSync(join(temp, "never")));

  rmSync(join(dir, "data/example.csv"));
  cpSync(join(temp, "starter/data/example.csv"), join(dir, "data/example.csv"));
  rmSync(join(dir, "PROMPT.md"));
  assert.equal(run("build", dir, "--out", out, "--skip-check").status, 0);
  assert.ok(!existsSync(join(out, "PROMPT.md")), "stale output from the previous build is removed");
  assert.equal(read(out, "keep.txt"), "mine");
});
