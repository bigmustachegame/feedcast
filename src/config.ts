import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Local runs read .env. Real environment variables win (loadEnvFile does not override).
if (existsSync(resolve(REPO_ROOT, ".env"))) process.loadEnvFile(resolve(REPO_ROOT, ".env"));

const num = (name: string, dflt: number): number => {
  const v = process.env[name];
  return v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : dflt;
};

/** Tunables. Every one can be overridden by an environment variable (also as GitHub Actions vars). */
export const TUNING = {
  /** Items older than this are ignored. */
  maxAgeHours: num("MAX_AGE_HOURS", 8),
  /** A story needs at least this score to be published. Below it, the run publishes nothing. */
  minScore: num("MIN_SCORE", 60),
  /** The second story of one run must be stronger. */
  secondMinScore: num("SECOND_MIN_SCORE", 75),
  maxPerRun: num("MAX_PER_RUN", 2),
  /** Per UTC calendar day. */
  maxPerDay: num("MAX_PER_DAY", 30),
};

export const GEMINI = {
  key: process.env.GEMINI_API_KEY ?? "",
  // `gemini-flash-latest` is Google's alias for the current Flash model. Pin a name here if you prefer.
  model: process.env.GEMINI_MODEL || "gemini-flash-latest",
  // Second model on the same key, tried after an overload (503/429/500) survives one retry.
  fallbackModel: process.env.GEMINI_FALLBACK_MODEL || "gemini-flash-lite-latest",
  retryDelayMs: 5_000,
};

export const CF = {
  accountId: process.env.CF_ACCOUNT_ID ?? "",
  token: process.env.CF_API_TOKEN ?? "",
  model: process.env.CF_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
};

export const IG = {
  // Check https://developers.facebook.com/docs/instagram-platform/changelog for the latest version.
  apiVersion: process.env.IG_API_VERSION ?? "v27.0",
  host: process.env.IG_GRAPH_HOST ?? ((process.env.IG_ACCESS_TOKEN ?? "").startsWith("EAA") ? "https://graph.facebook.com" : "https://graph.instagram.com"),
  userId: process.env.IG_USER_ID ?? "",
  token: process.env.IG_ACCESS_TOKEN ?? "",
};

/** Threads cross-post (optional). The access token may be replaced by a refreshed one from state/threads-token.json. */
export const THREADS = {
  host: process.env.THREADS_GRAPH_HOST ?? "https://graph.threads.net",
  apiVersion: process.env.THREADS_API_VERSION ?? "v1.0",
  userId: process.env.THREADS_USER_ID ?? "",
  token: process.env.THREADS_ACCESS_TOKEN ?? "",
  /** Passphrase that encrypts the refreshed token stored in state/threads-token.json. */
  tokenKey: process.env.THREADS_TOKEN_KEY ?? "",
};

export const GITHUB = {
  mediaRepo: process.env.MEDIA_REPO ?? "",
  mediaRepoToken: process.env.MEDIA_REPO_TOKEN ?? "",
  mediaRepoDeployKey: process.env.MEDIA_REPO_DEPLOY_KEY ?? "",
  mediaBranch: "main",
  mediaUrlStyle: (process.env.MEDIA_URL_STYLE ?? "jsdelivr") as "raw" | "jsdelivr",
};

export const CAPTION_MAX = 2200;
/** Threads text limit. */
export const THREADS_TEXT_MAX = 500;
/** Every post carries this many hashtags (Instagram allows at most 5). */
export const HASHTAG_COUNT = 5;

export type LicenseKind = "CC0" | "PD" | "CC-BY" | "CC-BY-SA";
export const DEFAULT_PHOTO_LICENSES = "CC0,PD,CC-BY,CC-BY-SA";
/** Photo licences the pipeline may use (env PHOTO_LICENSES, comma separated). Read per call so tests can change it. */
export function photoLicenses(): Set<LicenseKind> {
  const known: LicenseKind[] = ["CC0", "PD", "CC-BY", "CC-BY-SA"];
  const want = (process.env.PHOTO_LICENSES || DEFAULT_PHOTO_LICENSES).split(",").map((s) => s.trim().toUpperCase().replace(/_/g, "-"));
  const set = new Set(known.filter((k) => want.includes(k)));
  return set.size ? set : new Set(known);
}
