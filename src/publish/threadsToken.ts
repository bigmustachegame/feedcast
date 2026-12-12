// Threads long-lived tokens last 60 days and can be refreshed (GET /refresh_access_token) once they are 24 h old.
// The refreshed token is stored ENCRYPTED in state/threads-token.json (AES-256-GCM, key = the THREADS_TOKEN_KEY secret),
// so no personal access token with secret-write rights is needed: the weekly workflow commits the file like any other state.
// A stored token is only used while it belongs to the current THREADS_ACCESS_TOKEN secret (fingerprint match), so pasting a
// fresh token into the secret always wins over an older stored one.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const TOKEN_FILE = "threads-token.json";

interface StoredToken {
  version: 1;
  /** Fingerprint of the THREADS_ACCESS_TOKEN secret this refresh chain started from. */
  seed: string;
  refreshedAt: string;
  expiresAt?: string;
  iv: string;
  tag: string;
  data: string;
}

export const fingerprint = (token: string): string => createHash("sha256").update(token).digest("hex").slice(0, 16);
const keyOf = (passphrase: string): Buffer => createHash("sha256").update(`swaps-threads:${passphrase}`).digest();

export function encryptToken(token: string, passphrase: string, seed: string, now = new Date(), expiresInSec?: number): StoredToken {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keyOf(passphrase), iv);
  const data = Buffer.concat([c.update(token, "utf8"), c.final()]);
  return {
    version: 1,
    seed,
    refreshedAt: now.toISOString(),
    ...(expiresInSec ? { expiresAt: new Date(now.getTime() + expiresInSec * 1000).toISOString() } : {}),
    iv: iv.toString("base64"),
    tag: c.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  };
}

export function decryptToken(stored: StoredToken, passphrase: string): string {
  const d = createDecipheriv("aes-256-gcm", keyOf(passphrase), Buffer.from(stored.iv, "base64"));
  d.setAuthTag(Buffer.from(stored.tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(stored.data, "base64")), d.final()]).toString("utf8");
}

export function readStoredToken(stateDir: string): StoredToken | null {
  const p = join(stateDir, TOKEN_FILE);
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as StoredToken) : null;
}

export function writeStoredToken(stateDir: string, stored: StoredToken): void {
  const p = join(stateDir, TOKEN_FILE);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(stored, null, 2) + "\n");
}

/** The token to use: the refreshed one from state when it belongs to the current secret, else the secret itself. */
export function resolveThreadsToken(envToken: string, passphrase: string, stateDir: string): string {
  if (!envToken) return "";
  const stored = readStoredToken(stateDir);
  if (!stored || !passphrase || stored.seed !== fingerprint(envToken)) return envToken;
  try {
    return decryptToken(stored, passphrase);
  } catch {
    return envToken; // wrong key or damaged file: fall back to the secret
  }
}

export interface RefreshResult {
  token: string;
  expiresInSec?: number;
}

/** GET https://graph.threads.net/refresh_access_token?grant_type=th_refresh_token&access_token=... */
export async function refreshThreadsToken(token: string, host = "https://graph.threads.net", f: typeof fetch = fetch): Promise<RefreshResult> {
  const url = `${host}/refresh_access_token?${new URLSearchParams({ grant_type: "th_refresh_token", access_token: token })}`;
  const res = await f(url, { signal: AbortSignal.timeout(30_000) });
  const text = await res.text();
  let json: any = {};
  try {
    json = JSON.parse(text);
  } catch {
    /* handled below */
  }
  if (!res.ok || !json.access_token) throw new Error(`Threads token refresh failed: HTTP ${res.status} ${json.error?.message ?? text.slice(0, 200)}`);
  return { token: json.access_token as string, expiresInSec: json.expires_in as number | undefined };
}
