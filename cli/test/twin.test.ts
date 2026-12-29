// Row counts for JSON twins, which may be larger than one string can hold.
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import { emitPageBundle } from "../../page/src/compile.js";

// Enough to span many of the reader's 64 KiB chunks, with multi-byte text to straddle their edges.
const ROWS = 20000;
const temp = fs.mkdtempSync(join(tmpdir(), "quod-twin-"));
const crateDir = join(temp, "crate");
const csv = `name,n\n${Array.from({ length: ROWS }, (_, i) => `"µ ""${i}"", [}",${i}\n`).join("")}`;
const twin = `[\n${Array.from({ length: ROWS }, (_, i) => JSON.stringify({ name: `µ "${i}", [}`, n: i })).join(",\n")}\n]\n`;
const crate = {
  "@context": "https://w3id.org/ro/crate/1.1/context",
  "@graph": [
    { "@id": "./", "@type": "Dataset", name: "Twins", hasPart: [{ "@id": "data/big.csv" }] },
    { "@id": "data/big.csv", "@type": "File", conformsTo: { "@id": "data/big.schema.json" }, "quod:tableName": "big" },
  ],
};

before(() => {
  fs.mkdirSync(join(crateDir, "data"), { recursive: true });
  fs.writeFileSync(join(crateDir, "data/big.csv"), csv);
  fs.writeFileSync(join(crateDir, "data/big.schema.json"), JSON.stringify({
    fields: [{ name: "name", type: "string", description: "A name." }, { name: "n", type: "integer", description: "A number." }],
  }));
});
after(() => fs.rmSync(temp, { recursive: true, force: true }));

/** Builds the page, failing if any data file is read whole. Returns the row count it shows and the twin. */
function emit(out: string, rowCounts?: Record<string, number>) {
  const readFileSync = fs.readFileSync;
  const spy = mock.method(fs, "readFileSync", (...args: Parameters<typeof readFileSync>) => {
    assert.doesNotMatch(String(args[0]), /big\.(json|csv)$/, "a table was read as one string");
    return readFileSync(...args);
  });
  syncBuiltinESMExports();
  try {
    emitPageBundle({ crateDir, crate, rowCounts }, out);
  } finally {
    spy.mock.restore();
    syncBuiltinESMExports();
  }
  const html = fs.readFileSync(join(out, "index.html"), "utf8");
  return { html, twin: fs.readFileSync(join(out, "data/big.json"), "utf8") };
}

const shown = (rows: number) => new RegExp(`\\b${rows.toLocaleString("en-US")} rows\\b`);

test("a missing JSON twin is written and counted row by row", () => {
  const built = emit(join(temp, "missing"));
  assert.equal(built.twin, twin);
  assert.match(built.html, shown(ROWS));
});

test("an existing JSON twin is counted as a stream, unless the caller gives the count", () => {
  fs.writeFileSync(join(crateDir, "data/big.json"), twin);
  assert.match(emit(join(temp, "streamed")).html, shown(ROWS));
  assert.match(emit(join(temp, "given"), { big: 1234 }).html, shown(1234));
});
