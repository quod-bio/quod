// Crates without preprint.json or graphs/, and `init --from-dir` / `--from-doi` against a local stand-in
// for the bioRxiv API.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../dist/cli/index.js", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "quod-flex-"));
after(() => rmSync(temp, { recursive: true, force: true }));

const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
const read = (...path: string[]) => readFileSync(join(...path), "utf8");
const readJson = (...path: string[]) => JSON.parse(read(...path));
const META = "ro-crate-metadata.json";
const root = (dir: string) => readJson(dir, META)["@graph"].find((e: any) => e["@id"] === "./");

function ok(...args: string[]) {
  const result = run(...args);
  assert.equal(result.status, 0, `${args.join(" ")}\n${result.stdout}${result.stderr}`);
  return result;
}

function errors(dir: string): { file: string; message: string }[] {
  const { status, stdout } = run("check", dir, "--json");
  assert.equal(status, 1, stdout);
  return JSON.parse(stdout).errors;
}

function editCrate(dir: string, change: (dataset: any, crate: any) => void) {
  const crate = readJson(dir, META);
  change(crate["@graph"].find((e: any) => e["@id"] === "./"), crate);
  writeFileSync(join(dir, META), JSON.stringify(crate));
}

const without = (dir: string, match: (id: string) => boolean) =>
  editCrate(dir, (dataset, crate) => {
    dataset.hasPart = dataset.hasPart.filter((ref: any) => !match(ref["@id"]));
    crate["@graph"] = crate["@graph"].filter((e: any) => !match(e["@id"]));
  });

/** A folder of CSVs that exercises the inference. */
function csvFolder(name = "csvs"): string {
  const dir = join(temp, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "Plate Reads.csv"),
    "\ufeffwell,sample_id,count,signal,passed,note,big,code,empty\r\n" +
      "A1,s1,1,1.5,true,NA,12345678901234567890,007,\r\n" +
      "A2,s2,-2,2e3,False,hi,1,010,\r\n" +
      'A3,s3,,NaN,TRUE,"two\r\nlines",2,100,\r\n' +
      "A4,s4,4,3,false,null,3,N/A,\r\n",
  );
  writeFileSync(join(dir, "measures.CSV"), "value,group\n1.5,a\n2.5,a\n3.5,b\n");
  writeFileSync(join(dir, "notes.txt"), "not a table");
  return dir;
}

const datasetOnly = join(temp, "dataset-only");
before(() => void ok("init", datasetOnly, "--from-dir", csvFolder()));

describe("init --from-dir", () => {
  test("infers types, missing values and keys, and copies each CSV as LF without a BOM", () => {
    const schema = readJson(datasetOnly, "data/plate_reads.schema.json");
    assert.deepEqual(schema.missingValues, ["", "NA", "NaN", "null", "N/A"]);
    assert.equal(schema.primaryKey, "well");
    assert.deepEqual(
      Object.fromEntries(schema.fields.map((f: any) => [f.name, f.type])),
      { well: "string", sample_id: "string", count: "integer", signal: "number", passed: "boolean", note: "string", big: "string", code: "string", empty: "string" },
    );
    assert.equal(schema.fields[0].description, "Column well (replace with description).");
    const csv = read(datasetOnly, "data/plate_reads.csv");
    assert.ok(csv.startsWith("well,") && !csv.includes("\r"));

    // Unique numbers are measurements, not identifiers.
    assert.equal(readJson(datasetOnly, "data/measures.schema.json").primaryKey, undefined);
  });

  test("makes a dataset-only Quod that checks and builds unedited", () => {
    for (const absent of ["preprint.json", "graphs", "data/example.csv"]) assert.ok(!existsSync(join(datasetOnly, absent)), absent);
    const dataset = root(datasetOnly);
    assert.equal(dataset.isBasedOn, undefined);
    assert.match(read(datasetOnly, META), /replace-with-source-url/);
    assert.match(ok("check", datasetOnly).stdout, /2 tables, 7 rows, 0 other files, 0 graphs/);

    const out = join(temp, "dataset-only-site");
    ok("build", datasetOnly, "--out", out);
    assert.ok(!existsSync(join(out, "preprint.json")));
    assert.equal(readJson(out, "croissant.json").recordSet.length, 2);
    const llms = read(out, "llms.txt");
    assert.ok(llms.includes("## Tables") && !llms.includes("preprint.json"));
    assert.equal(readJson(out, "data/plate_reads.json")[2].signal, null);
    const html = read(out, "index.html");
    assert.ok(!html.includes("undefined") && !html.includes('data-view="preprint"') && !html.includes('data-view="visualise"'));
    assert.ok(html.includes('class="q-col"') && html.includes('id="quod-static"'));
    // Built output is itself a valid crate.
    ok("check", out);
  });

  test("escapes hostile names and values", () => {
    const source = join(temp, "hostile-csv");
    mkdirSync(source);
    writeFileSync(join(source, "t.csv"), '<img src=x>,b\n"</script><script>alert(1)</script>",1\n');
    const dir = join(temp, "hostile");
    ok("init", dir, "--from-dir", source, "--title", "</title><script>alert(1)</script>");
    ok("build", dir);
    const html = read(dir, "dist/index.html");
    assert.ok(!html.includes("<script>alert(1)") && !html.includes("<img src=x>"));
  });

  test("fails clearly and writes nothing on an empty folder, colliding names, a bad CSV or a link", (t) => {
    const fails = (name: string, files: Record<string, string>, message: RegExp) => {
      const source = join(temp, name);
      mkdirSync(source);
      for (const [file, text] of Object.entries(files)) writeFileSync(join(source, file), text);
      const dir = join(temp, `${name}-out`);
      const { status, stderr } = run("init", dir, "--from-dir", source);
      assert.equal(status, 1, stderr);
      assert.match(stderr, message);
      assert.ok(!existsSync(dir), "nothing written");
    };
    fails("none", { "a.tsv": "a\n1\n" }, /no \.csv files/);
    fails("clash", { "My Data.csv": "a\n1\n", "my-data.csv": "a\n1\n" }, /would both be the table "my_data"/);
    fails("ragged", { "a.csv": "a,b\n1\n" }, /expected 2 values, found 1/);
    fails("unnamed", { "a.csv": "a,\n1,2\n" }, /column 2 has no name/);
    fails("blank", { "a.csv": "" }, /file is empty/);

    const source = join(temp, "linked");
    mkdirSync(source);
    try {
      symlinkSync(join(datasetOnly, "data/measures.csv"), join(source, "m.csv"), "file");
    } catch {
      return t.diagnostic("symbolic links are not permitted here");
    }
    assert.match(run("init", join(temp, "linked-out"), "--from-dir", source).stderr, /regular file/);
  });

  test("does not overwrite without --force", () => {
    const { status, stderr } = run("init", datasetOnly, "--from-dir", join(temp, "csvs"));
    assert.equal(status, 1);
    assert.match(stderr, /Not overwriting/);
    ok("init", datasetOnly, "--from-dir", join(temp, "csvs"), "--force");
  });
});

describe("optional preprint.json and graphs/", () => {
  const starter = (name: string) => {
    const dir = join(temp, name);
    ok("init", dir);
    return dir;
  };

  test("a preprint without graphs checks and builds", () => {
    const dir = starter("no-graphs");
    rmSync(join(dir, "graphs"), { recursive: true });
    without(dir, (id) => id.startsWith("graphs/"));
    ok("check", dir);
    ok("build", dir);
    const html = read(dir, "dist/index.html");
    assert.ok(html.includes('data-view="preprint"') && !html.includes('data-view="visualise"') && html.includes('class="q-col"'));
  });

  test("a figure without a preprint checks and builds", () => {
    const dir = starter("no-preprint");
    rmSync(join(dir, "preprint.json"));
    rmSync(join(dir, "PROMPT.md"));
    without(dir, (id) => id === "preprint.json" || id === "PROMPT.md");
    editCrate(dir, (dataset) => (dataset.isBasedOn = []));
    ok("check", dir);
    ok("build", dir);
    const html = read(dir, "dist/index.html");
    assert.ok(!html.includes("undefined") && html.includes('data-view="visualise"') && !html.includes('data-view="preprint"'));
    assert.ok(!html.includes('class="q-col"'), "summaries are for a page with no graphs");
  });

  test("the rules that remain are enforced", () => {
    const unlisted = starter("unlisted");
    without(unlisted, (id) => id === "preprint.json");
    assert.ok(errors(unlisted).some((e) => e.file === "preprint.json" && /hasPart/.test(e.message)));

    const paper = starter("paper-without-basis");
    editCrate(paper, (dataset) => delete dataset.isBasedOn);
    assert.ok(errors(paper).some((e) => /isBasedOn/.test(e.message)));

    const hollow = starter("hollow");
    for (const path of ["preprint.json", "data", "graphs"]) rmSync(join(hollow, path), { recursive: true });
    without(hollow, (id) => id !== "PROMPT.md" && /^(preprint\.json|data\/|graphs\/)/.test(id));
    assert.ok(errors(hollow).some((e) => /a data\/ file or a graphs\/ module/.test(e.message)));

    const unlicensed = starter("unlicensed");
    editCrate(unlicensed, (_, crate) => delete crate["@graph"].find((e: any) => e["@type"] === "ScholarlyArticle").license);
    assert.ok(errors(unlicensed).some((e) => /license/.test(e.message)));

    const broken = starter("broken-preprint");
    writeFileSync(join(broken, "preprint.json"), "{");
    const { status, stderr } = run("build", broken, "--skip-check");
    assert.equal(status, 1);
    assert.match(stderr, /preprint\.json/);
  });

  test("mcp serves a crate with no preprint", () => {
    const call = (id: number, name: string, args: object = {}) =>
      JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
    const input = [
      call(1, "quod_inspect_crate"),
      call(2, "quod_read_preprint"),
      call(3, "quod_check"),
      call(4, "quod_summarize_table", { table: "measures" }),
    ].join("\n");
    const { stdout } = spawnSync(process.execPath, [cli, "mcp", datasetOnly], { input: `${input}\n`, encoding: "utf8" });
    const [info, preprint, check, summary] = stdout.trim().split("\n").map((line) => JSON.parse(line).result);
    assert.ok(!("doi" in info.structuredContent));
    assert.equal(preprint.isError, true);
    assert.equal(preprint.content[0].text, "this crate has no preprint.json");
    assert.equal(check.structuredContent.ok, true);
    assert.equal(summary.structuredContent.row_count, 3);
  });
});

describe("init --from-doi", () => {
  const record = (version: string, license: string, extra: object = {}) => ({
    doi: "10.1101/2026.01.01.000001",
    title: `A study of things, version ${version}`,
    authors: "Lovelace, A. B.; Franklin, R.; The Consortium",
    date: `2026-0${version}-05`,
    version,
    license,
    abstract: "We measured things <carefully> & report them.",
    ...extra,
  });
  const records: Record<string, object[]> = {
    "/details/biorxiv/10.1101/2026.01.01.000001": [record("1", "cc_by"), record("2", "cc_by")],
    "/details/medrxiv/10.1101/2026.01.01.000002": [record("1", "cc0")],
    "/details/biorxiv/10.1101/2026.01.01.000003": [record("1", "cc_by_nc_nd")],
  };
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url!);
    const collection = records[request.url!] ?? [];
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ messages: [{ status: collection.length ? "ok" : "no posts found" }], collection }));
  });
  let api = "";
  before(async () => {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => void server.close());

  /** Not spawnSync: the mock server lives in this process. */
  const init = (...args: string[]) =>
    new Promise<{ status: number | null; stderr: string }>((done) => {
      const child = spawn(process.execPath, [cli, "init", ...args], { env: { ...process.env, QUOD_BIORXIV_API_URL: api } });
      let stderr = "";
      child.stderr.on("data", (chunk) => (stderr += chunk));
      child.stdout.resume();
      child.on("close", (status) => done({ status, stderr }));
    });

  test("takes the latest version of a CC BY preprint", async () => {
    const dir = join(temp, "from-doi");
    const { status, stderr } = await init(dir, "--from-doi", "https://doi.org/10.1101/2026.01.01.000001");
    assert.equal(status, 0, stderr);
    const preprint = readJson(dir, "preprint.json");
    assert.deepEqual(preprint.authors, ["A. B. Lovelace", "R. Franklin", "The Consortium"]);
    assert.deepEqual(
      [preprint.version, preprint.datePublished, preprint.license, preprint.sections[0].id],
      ["2", "2026-02-05", "cc_by", "abstract"],
    );
    const dataset = root(dir);
    assert.equal(dataset.name, preprint.title);
    assert.equal(dataset.description, preprint.abstract);
    assert.equal(dataset.datePublished, "2026-02-05");
    assert.deepEqual(dataset.isBasedOn, [{ "@id": "https://doi.org/10.1101/2026.01.01.000001" }]);
    assert.equal(dataset["quod:slug"], "a-study-of-things-version-2");
    assert.match(dataset["quod:attribution"], /A\. B\. Lovelace, R\. Franklin, The Consortium\. .*\(CC BY 4\.0\)/);
    assert.ok(!existsSync(join(dir, "graphs")) && !existsSync(join(dir, "data")));
    ok("check", dir);
    ok("build", dir);
  });

  test("falls back to medRxiv, accepts CC0 and combines with --from-dir", async () => {
    requests.length = 0;
    const dir = join(temp, "both");
    const { status, stderr } = await init(dir, "--from-dir", join(temp, "csvs"), "--from-doi", "doi:10.1101/2026.01.01.000002", "--slug", "my-slug");
    assert.equal(status, 0, stderr);
    assert.deepEqual(requests, ["/details/biorxiv/10.1101/2026.01.01.000002", "/details/medrxiv/10.1101/2026.01.01.000002"]);
    assert.equal(root(dir).license["@id"], "https://creativecommons.org/publicdomain/zero/1.0/");
    assert.equal(root(dir)["quod:slug"], "my-slug");
    assert.match(ok("check", dir).stdout, /2 tables/);
    ok("build", dir);
  });

  test("stops on another licence, an unknown DOI or a bad one, writing nothing", async () => {
    for (const [doi, message] of [
      ["10.1101/2026.01.01.000003", /cc_by_nc_nd.*CC BY 4\.0 or CC0 1\.0/],
      ["10.1101/2026.01.01.999999", /no preprint with DOI/],
      ["not-a-doi", /invalid DOI/],
    ] as const) {
      const dir = join(temp, "rejected");
      const { status, stderr } = await init(dir, "--from-doi", doi, "--from-dir", join(temp, "csvs"));
      assert.equal(status, 1, stderr);
      assert.match(stderr, message);
      assert.ok(!existsSync(dir));
    }
  });
});
