import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
  credentialsPath, deleteCredentials, isToken, saveCredentials, secureUrl, type Credentials,
} from "../core/credentials.js";
import { mark, paint, styled } from "../core/ui.js";

const AUTH_URL = "https://quod.bio/auth";
const MAX_BODY = 64 * 1024;

export interface LoginOptions { "auth-url"?: string; "no-browser"?: boolean; timeout?: string }

/** The platform command that opens `url`, which must be a serialised http(s) URL. */
export function browserCommand(url: string, platform: NodeJS.Platform = process.platform) {
  if (platform === "win32") {
    // Quoted and passed verbatim, so cmd does not treat the "&" between parameters as a command separator.
    return { command: "cmd", args: ["/d", "/c", "start", '""', `"${url}"`], verbatim: true };
  }
  return { command: platform === "darwin" ? "open" : "xdg-open", args: [url], verbatim: false };
}

function openBrowser(url: string): void {
  const { command, args, verbatim } = browserCommand(url);
  const child = spawn(command, args, { stdio: "ignore", detached: true, windowsVerbatimArguments: verbatim });
  // The URL is already printed, so a missing opener is not an error.
  child.on("error", () => {});
  child.unref();
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("request body is too large");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  const type = request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
  if (type === "application/x-www-form-urlencoded") return Object.fromEntries(new URLSearchParams(text));
  if (type !== "application/json") throw new Error("send JSON or a form-encoded body");
  const data = JSON.parse(text);
  if (!data || typeof data !== "object") throw new Error("the body must be a JSON object");
  return data;
}

const sameState = (given: unknown, expected: string) => {
  const [a, b] = [Buffer.from(typeof given === "string" ? given : ""), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
};

/** Unix seconds, from a number, a numeric string or a date string. */
function expiry(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const number = Number(value);
  const seconds = Number.isFinite(number) ? number : Date.parse(String(value)) / 1000;
  if (!Number.isFinite(seconds)) throw new Error("invalid expires_at");
  return Math.floor(seconds);
}

function credentialsFrom(data: Record<string, unknown>): Credentials {
  const { handle, access_token, refresh_token, publish_url, anon_key } = data;
  const tokenUrl = data.auth_refresh_url ?? data.token_url;
  if (!isToken(access_token)) throw new Error("access_token is missing or invalid");
  if (!isToken(handle)) throw new Error("handle is missing or invalid");
  const expires_at = expiry(data.expires_at);
  return {
    handle,
    access_token,
    ...(isToken(refresh_token) && { refresh_token }),
    ...(expires_at !== undefined && { expires_at }),
    ...(isToken(publish_url) && { publish_url: secureUrl(publish_url, "publish_url") }),
    ...(isToken(tokenUrl) && { token_url: secureUrl(tokenUrl, "auth_refresh_url") }),
    ...(isToken(anon_key) && { anon_key }),
  };
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function reply(
  request: IncomingMessage, response: ServerResponse, status: number, message: string, location?: string,
): void {
  // A redirect's body is only a fallback page, whatever the request asked for.
  const json = !location && [request.headers.accept, request.headers["content-type"]].some((h) => h?.includes("application/json"));
  response.writeHead(status, {
    ...(location && { location }),
    "content-type": `${json ? "application/json" : "text/html"}; charset=utf-8`,
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'",
    connection: "close",
  });
  response.end(
    json
      ? JSON.stringify(status === 200 ? { ok: true, message } : { ok: false, error: message })
      : `<!doctype html><meta charset="utf-8"><title>quod-bio</title><p>${escapeHtml(message)}</p>\n`,
  );
}

/** Waits on 127.0.0.1 for the auth page to send the tokens back, then stores them. */
export async function login(options: LoginOptions): Promise<number> {
  const authUrl = new URL(secureUrl(options["auth-url"] ?? (process.env.QUOD_AUTH_URL || AUTH_URL), "auth URL"));
  const seconds = Number(options.timeout ?? "300");
  if (!(seconds > 0 && seconds <= 86_400)) throw new Error(`invalid --timeout "${options.timeout}"`);
  const state = randomBytes(24).toString("hex");

  let settle!: { done: (credentials: Credentials) => void; fail: (error: Error) => void };
  const signedIn = new Promise<Credentials>((done, fail) => (settle = { done, fail }));
  let finished = false;
  let host = "";

  const server = createServer(async (request, response) => {
    // Rejecting other host names blocks DNS rebinding from web pages.
    if (request.headers.host !== host) return reply(request, response, 403, "forbidden");
    const url = new URL(request.url ?? "/", `http://${host}`);
    if (url.pathname !== "/callback") return reply(request, response, 404, "not found");
    const { origin } = request.headers;
    if (origin !== undefined) {
      if (origin !== authUrl.origin) return reply(request, response, 403, "origin not allowed");
      response.setHeader("access-control-allow-origin", origin);
      response.setHeader("vary", "origin");
    }
    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "access-control-allow-methods": "GET, POST",
        "access-control-allow-headers": "content-type",
        "access-control-allow-private-network": "true",
      });
      return void response.end();
    }
    if (request.method !== "GET" && request.method !== "POST") return reply(request, response, 405, "method not allowed");

    let credentials: Credentials;
    try {
      const data = request.method === "GET" ? Object.fromEntries(url.searchParams) : await readBody(request);
      if (!sameState(data.state, state)) return reply(request, response, 400, "state does not match; start login again");
      credentials = credentialsFrom(data);
    } catch (error) {
      return reply(request, response, 400, (error as Error).message);
    }
    if (finished) return reply(request, response, 409, "already signed in");
    finished = true;
    try {
      saveCredentials(credentials);
    } catch (error) {
      response.once("close", () => settle.fail(error as Error));
      return reply(request, response, 500, "could not store the credentials; see the terminal");
    }
    response.once("close", () => settle.done(credentials));
    const message = `Signed in as @${credentials.handle}. You can close this tab.`;
    // A submitted form leaves the browser on this address, so send it back to the auth page. A script
    // posting JSON reads the answer itself, and could not follow a redirect to another origin.
    const type = request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
    if (request.method !== "POST" || type !== "application/x-www-form-urlencoded") {
      return reply(request, response, 200, message);
    }
    // Built from the auth URL's origin and path alone: no token may end up in a URL.
    const done = new URL(authUrl.pathname, authUrl.origin);
    done.search = new URLSearchParams({ done: "1", handle: credentials.handle }).toString();
    reply(request, response, 303, message, done.href);
  });

  let timer: NodeJS.Timeout | undefined;
  try {
    await new Promise<void>((done, fail) => {
      server.once("error", fail);
      server.listen(0, "127.0.0.1", done);
    });
    host = `127.0.0.1:${(server.address() as { port: number }).port}`;
    const url = new URL(authUrl);
    url.searchParams.set("cli_redirect", `http://${host}/callback`);
    url.searchParams.set("state", state);
    console.log(`Open this URL to sign in:\n  ${paint("lime", url.href)}`);
    if (!options["no-browser"]) openBrowser(url.href);
    timer = setTimeout(() => settle.fail(new Error(`login timed out after ${seconds} seconds`)), seconds * 1000);
    const { handle } = await signedIn;
    console.log(`${styled() ? `${mark("ok")} ` : ""}Signed in as @${handle}`);
    console.log(paint("dim", `Credentials saved to ${credentialsPath()}`));
    return 0;
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}

export function logout(): number {
  const message = deleteCredentials() ? "Signed out." : "Not signed in.";
  console.log(styled() ? `${mark("ok")} ${message}` : message);
  return 0;
}
