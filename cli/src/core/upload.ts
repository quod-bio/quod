// Streaming hash and direct-to-storage upload. A file is never held in memory whole.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { secureUrl } from "./credentials.js";
import { size } from "./hosted.js";
import { styled, warn } from "./ui.js";

const CONCURRENCY = 4;
const ATTEMPTS = 3;
/** An attempt is given up when nothing moves for this long. */
const IDLE_TIMEOUT = 5 * 60_000;

export async function hashFile(path: string): Promise<{ sha256: string; size: number }> {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { sha256: hash.digest("hex"), size: bytes };
}

export interface Upload { path: string; abs: string; size: number; url: string; contentType: string }

/** One PUT. Returns the HTTP status and the start of the answer. */
async function put(upload: Upload, url: string, abort: AbortSignal, sent: (bytes: number) => void) {
  const idle = new AbortController();
  const timer = setTimeout(() => idle.abort(new Error("the upload stalled")), IDLE_TIMEOUT);
  const stop = () => idle.abort();
  abort.addEventListener("abort", stop);
  const file = createReadStream(upload.abs);
  async function* body() {
    for await (const chunk of file) {
      timer.refresh();
      sent(chunk.length);
      yield chunk as Buffer;
    }
  }
  try {
    // The signed URL is the whole authorisation: no session token goes to storage.
    const response = await fetch(url, {
      method: "PUT",
      headers: { "content-type": upload.contentType, "content-length": String(upload.size) },
      body: body(),
      duplex: "half",
      redirect: "error",
      signal: idle.signal,
    } as unknown as RequestInit);
    return { status: response.status, text: (await response.text().catch(() => "")).slice(0, 500) };
  } finally {
    clearTimeout(timer);
    abort.removeEventListener("abort", stop);
    file.destroy();
  }
}

async function uploadOne(upload: Upload, abort: AbortSignal, sent: (bytes: number) => void): Promise<void> {
  // Validated, but sent as given: re-serialising could break the signature.
  secureUrl(upload.url, "upload URL");
  for (let attempt = 1; ; attempt++) {
    let counted = 0;
    let failure: string;
    let transient = true;
    try {
      const { status, text } = await put(upload, upload.url, abort, (bytes) => {
        counted += bytes;
        sent(bytes);
      });
      if (status >= 200 && status < 300) return;
      // An earlier attempt arrived but its answer was lost. publish-commit verifies the content.
      if (attempt > 1 && (status === 409 || (status === 400 && /duplicate|already exists/i.test(text)))) return;
      transient = status >= 500 || status === 408 || status === 429;
      failure = `HTTP ${status}${text ? ` ${text.replace(/\p{Cc}+/gu, " ")}` : ""}`;
    } catch (error) {
      const { message, cause } = error as Error & { cause?: Error };
      failure = cause?.message || message;
    }
    sent(-counted);
    if (abort.aborted || !transient || attempt === ATTEMPTS) throw new Error(`could not upload ${upload.path}: ${failure}`);
    warn(`upload of ${upload.path} failed (${failure}); retrying`);
    await new Promise((done) => setTimeout(done, 500 * 2 ** (attempt - 1)));
  }
}

/** Uploads a few files at a time. The first failure stops the rest. */
export async function uploadFiles(uploads: Upload[]): Promise<void> {
  const total = uploads.reduce((sum, u) => sum + u.size, 0);
  // The progress line rewrites itself with escape codes, so plain output gets one line per file.
  const tty = styled();
  let sent = 0;
  let finished = 0;
  let shown = 0;
  const draw = (force: boolean) => {
    if (!tty || (!force && Date.now() - shown < 100)) return;
    shown = Date.now();
    const percent = total ? Math.floor((sent / total) * 100) : 100;
    process.stdout.write(`\r\x1b[Kuploading ${percent}%  ${size(sent)} of ${size(total)}, ${finished}/${uploads.length} files`);
  };

  const abort = new AbortController();
  const queue = [...uploads];
  let failed: Error | undefined;
  const worker = async () => {
    for (let upload; !failed && (upload = queue.shift()); ) {
      try {
        await uploadOne(upload, abort.signal, (bytes) => {
          sent += bytes;
          draw(false);
        });
        finished++;
        if (tty) draw(true);
        else console.log(`uploaded ${upload.path} (${size(upload.size)}) [${finished}/${uploads.length}]`);
      } catch (error) {
        failed ??= error as Error;
        abort.abort();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, uploads.length) }, worker));
  if (tty && uploads.length) process.stdout.write("\n");
  if (failed) throw failed;
}
