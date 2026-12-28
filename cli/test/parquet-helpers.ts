import { readFileSync, writeFileSync } from "node:fs";
import * as zlib from "node:zlib";

/** Compressors for hyparquet-writer, which brings only Snappy. Node 20 has no Zstandard. */
export const compressors: Record<string, (bytes: Uint8Array) => Uint8Array> = {
  UNCOMPRESSED: (bytes) => bytes,
  GZIP: (bytes) => new Uint8Array(zlib.gzipSync(bytes)),
  ...("zstdCompressSync" in zlib ? { ZSTD: (bytes: Uint8Array) => new Uint8Array((zlib as any).zstdCompressSync(bytes)) } : {}),
};

/** Brings a Parquet file to `size` bytes with zeros before its footer, which no offset in it refers to. */
export function padParquet(path: string, size: number): void {
  const bytes = readFileSync(path);
  const footer = bytes.length - 8 - bytes.readUInt32LE(bytes.length - 8);
  writeFileSync(path, Buffer.concat([bytes.subarray(0, footer), Buffer.alloc(size - bytes.length), bytes.subarray(footer)]));
}
