// `quod-bio check --verify-remote`: compares the files in quod:fullData with what their hosts serve.
// This is the only part of `check` that uses the network.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { externalFormat, fullData, isExternalTable, type ExternalTable, type FullData, type LoadedCrate } from "./crate.js";
import type { Issue, TableSchema } from "./csv.js";
import { footerLength, parseFooter } from "./parquet.js";
import { schemaMismatches } from "./parquet-format.js";

/** How long a server may stay silent. */
const SILENCE_MS = 60_000;
/** Most footers fit in this, so one request reads them. */
const FOOTER_GUESS = 1 << 16;

interface Reply { response: Response; close: () => void; alive: () => void }

async function request(url: string, method: string, range?: string): Promise<Reply> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new Error(`the server sent nothing for ${SILENCE_MS / 1000} s`)), SILENCE_MS);
  };
  const close = () => {
    clearTimeout(timer);
    controller.abort();
  };
  alive();
  try {
    const response = await fetch(url, {
      method,
      // Compressed in transit, neither the length nor the bytes would be the file's.
      headers: { "accept-encoding": "identity", ...(range ? { range } : {}) },
      signal: controller.signal,
    });
    alive();
    if (url.startsWith("https:") && response.url && !response.url.startsWith("https:")) {
      throw new Error(`redirects to an address that is not https: ${response.url}`);
    }
    return { response, close, alive };
  } catch (error) {
    close();
    const { message, cause } = error as Error;
    throw new Error((cause as Error | undefined)?.message ? `${message}: ${(cause as Error).message}` : message);
  }
}

/** The file's size as its host states it. A host may not answer HEAD, so a one-byte range is tried too. */
async function remoteSize(url: string): Promise<number | undefined> {
  const head = await request(url, "HEAD");
  head.close();
  const stated = head.response.headers.get("content-length");
  if (head.response.ok && stated !== null) return Number(stated);
  const { response, close } = await request(url, "GET", "bytes=0-0");
  close();
  if (response.status !== 200 && response.status !== 206) throw new Error(`HTTP ${response.status}`);
  const total = response.status === 206
    ? /\/(\d+)$/.exec(response.headers.get("content-range") ?? "")?.[1]
    : response.headers.get("content-length");
  return total == null ? undefined : Number(total);
}

/** Bytes from `start` up to `end`, or undefined if the server does not serve ranges. */
async function remoteRange(url: string, start: number, end: number): Promise<Uint8Array | undefined> {
  const { response, close } = await request(url, "GET", `bytes=${start}-${end - 1}`);
  try {
    if (response.status === 200) return undefined;
    if (response.status !== 206) throw new Error(`HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== end - start) throw new Error(`answered a request for ${end - start} bytes with ${bytes.length}`);
    return bytes;
  } finally {
    close();
  }
}

async function remoteFooter(url: string, size: number) {
  const guess = await remoteRange(url, Math.max(0, size - FOOTER_GUESS), size);
  if (!guess) return undefined;
  const length = footerLength(guess, size);
  const footer = length <= guess.length ? guess.slice(-length) : await remoteRange(url, size - length, size);
  return footer && parseFooter(footer);
}

async function remoteHash(url: string): Promise<{ sha256: string; size: number }> {
  const { response, close, alive } = await request(url, "GET");
  try {
    if (response.status !== 200 || !response.body) throw new Error(`HTTP ${response.status}`);
    const hash = createHash("sha256");
    let size = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      alive();
      hash.update(chunk);
      size += chunk.length;
    }
    return { sha256: hash.digest("hex"), size };
  } finally {
    close();
  }
}

async function verify(dir: string, entry: FullData, sha256: boolean, fail: (message: string) => void, warn: (message: string) => void) {
  const { url, contentSize } = entry;
  const size = await remoteSize(url);
  if (size === undefined) warn("the server does not state the file's size, so contentSize was not compared");
  else if (size !== contentSize) return fail(`is ${size} bytes, but contentSize is ${contentSize}`);
  if (isExternalTable(entry) && externalFormat(entry) === "parquet") await verifyTable(dir, entry, fail, warn);
  if (!sha256) return;
  const found = await remoteHash(url);
  if (found.size !== contentSize) fail(`sent ${found.size} bytes, but contentSize is ${contentSize}`);
  if (found.sha256 !== entry.sha256) fail(`sha256 is ${found.sha256}, but the Quod declares ${entry.sha256}`);
}

async function verifyTable(dir: string, { url, contentSize, schema, rowCount }: ExternalTable, fail: (message: string) => void, warn: (message: string) => void) {
  const metadata = await remoteFooter(url, contentSize);
  if (!metadata) return warn("the server does not serve byte ranges, so the table's schema was not compared");
  const wanted: TableSchema = JSON.parse(readFileSync(join(dir, schema), "utf8"));
  for (const problem of schemaMismatches(metadata, wanted)) fail(`does not match ${schema}: ${problem}`);
  if (rowCount !== undefined && metadata.num_rows !== BigInt(rowCount)) fail(`has ${metadata.num_rows} rows, but rowCount is ${rowCount}`);
}

/** Checks every quod:fullData file against its host. The Quod must have passed `validateCrate`. */
export async function checkRemote({ dir, crate }: LoadedCrate, { sha256 = false } = {}): Promise<{ errors: Issue[]; warnings: Issue[] }> {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  for (const entry of fullData(crate)) {
    const add = (issues: Issue[]) => (message: string) => void issues.push({ file: entry.url, message });
    try {
      await verify(dir, entry, sha256, add(errors), add(warnings));
    } catch (error) {
      add(errors)(`could not be verified: ${(error as Error).message}`);
    }
  }
  return { errors, warnings };
}
