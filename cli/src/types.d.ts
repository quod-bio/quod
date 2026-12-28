// Resolved by esbuild.config.js: page/src/compile.ts when it exists, an empty stub otherwise.
declare module "virtual:quod-page" {
  export const emitPageBundle: ((input: import("./core/page.js").PageInput, outDir: string) => { files: string[] }) | null;
}

declare module "hyparquet-compressors/src/gzip.js" {
  export function gunzip(input: Uint8Array, output?: Uint8Array): Uint8Array;
}
