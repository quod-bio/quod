import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export interface Credentials {
  handle: string;
  access_token: string;
  refresh_token?: string;
  /** Unix time in seconds. */
  expires_at?: number;
  publish_url?: string;
  token_url?: string;
  anon_key?: string;
}

const defaultDir = () => join(homedir(), ".quod");
export const configDir = () => resolve(process.env.QUOD_CONFIG_DIR || defaultDir());
export const credentialsPath = () => join(configDir(), "credentials.json");

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

function refuseLink(path: string): void {
  if (stat(path)?.isSymbolicLink()) throw new Error(`refusing to use ${path}: it is a symbolic link`);
}

/** A token or handle: non-empty, with nothing that could break a header or a terminal line. */
export const isToken = (value: unknown): value is string => typeof value === "string" && /^[^\s\p{Cc}]+$/u.test(value);

/** Tokens travel only over HTTPS, or plain HTTP to this machine. */
export function secureUrl(value: string, what: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`invalid ${what} "${value}"`);
  }
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Error(`${what} must use https (http is allowed only for localhost): ${value}`);
  }
  return url.href;
}

export function loadCredentials(): Credentials | undefined {
  refuseLink(configDir());
  const path = credentialsPath();
  refuseLink(path);
  if (!stat(path)) return undefined;
  let data: any;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    data = undefined;
  }
  if (!isToken(data?.handle) || !isToken(data?.access_token)) {
    throw new Error(`${path} is damaged. Run quod-bio login again.`);
  }
  return data;
}

/**
 * Who the saved credentials belong to, for display only: reads the local file, never the network,
 * and never throws. An unusable file, or an expired session that cannot be renewed, is signed out.
 */
export function localAuth(): { handle?: string } | undefined {
  try {
    refuseLink(configDir());
    refuseLink(credentialsPath());
    const data = JSON.parse(readFileSync(credentialsPath(), "utf8"));
    if (!isToken(data?.access_token)) return undefined;
    if (data.expires_at <= Date.now() / 1000 && !data.refresh_token) return undefined;
    return isToken(data.handle) ? { handle: data.handle } : {};
  } catch {
    return undefined;
  }
}

/** Writes to a private temporary file and renames it, so readers never see half a file. */
export function saveCredentials(credentials: Credentials): void {
  const dir = configDir();
  const path = credentialsPath();
  refuseLink(dir);
  refuseLink(path);
  const created = mkdirSync(dir, { recursive: true, mode: 0o700 }) !== undefined;
  // A folder the user chose and already had keeps its permissions; the file is private either way.
  if (created || dir === defaultDir()) chmodSync(dir, 0o700);
  const temp = join(dir, `.credentials-${randomBytes(8).toString("hex")}.tmp`);
  try {
    writeFileSync(temp, `${JSON.stringify(credentials, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

/** Returns false when there was nothing to delete. */
export function deleteCredentials(): boolean {
  refuseLink(configDir());
  const path = credentialsPath();
  if (!stat(path)) return false;
  rmSync(path, { force: true });
  return true;
}
