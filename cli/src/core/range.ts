/**
 * The one byte range a request asks for, as [start, end). Undefined means the whole file, which is also
 * the right answer to a header that is malformed or asks for several ranges; null means none of it exists.
 */
export function byteRange(header: string | undefined, size: number): [number, number] | null | undefined {
  const [, first, last] = /^bytes=(\d*)-(\d*)$/.exec(header ?? "") ?? [];
  if (first === undefined || last === undefined || (!first && !last)) return undefined;
  if (first && last && Number(first) > Number(last)) return undefined;
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(Number(last) + 1, size) : size;
  return start < end ? [start, end] : null;
}
