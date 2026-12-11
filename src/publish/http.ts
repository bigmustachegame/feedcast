// Minimal Graph API client: dry-run logging, token redaction, retries with backoff.

export class GraphError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
    readonly subcode?: number,
  ) {
    super(message);
    this.name = "GraphError";
  }
}

/** Graph codes that mean "try again later" (rate limit / temporary). */
const TRANSIENT_CODES = new Set([1, 2, 4, 17, 32, 613]);

export function isTransient(err: unknown): boolean {
  if (err instanceof GraphError) {
    return err.status === 429 || err.status >= 500 || (err.code !== undefined && TRANSIENT_CODES.has(err.code));
  }
  // Network-level failures (fetch threw) are treated as transient for idempotent reads.
  return err instanceof TypeError;
}

const SECRET_KEYS = new Set(["access_token", "client_secret"]);

/** Hide secret query/body values before logging a URL or params object. */
export function redactUrl(url: string): string {
  const u = new URL(url);
  for (const k of SECRET_KEYS) if (u.searchParams.has(k)) u.searchParams.set(k, "***");
  return u.toString();
}

export function redactParams(params: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(params).map(([k, v]) => [k, SECRET_KEYS.has(k) ? "***" : v]));
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export interface RequestSpec {
  method: "GET" | "POST";
  url: string;
  /** Sent as form-urlencoded body (POST) or query string (GET) is already in url. */
  form?: Record<string, string>;
  /** Bearer token. Never logged. */
  token: string;
  /** Short name for logs, e.g. "create-image-container". */
  label: string;
  /** Max retry count for transient errors. Default 3 (2s, 4s, 8s backoff). */
  retries?: number;
  /** Which errors may be retried. Default isTransient. Non-idempotent calls pass a stricter one. */
  shouldRetry?: (err: unknown) => boolean;
}

export interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
}

export const consoleLogger: Logger = {
  info: (m) => console.log(m),
  warn: (m) => console.warn(m),
};

/**
 * Performs one Graph call. In dry-run mode nothing is sent: the exact request is printed
 * and `dryReply` provides a synthetic response so the caller flow can continue.
 */
export async function graphRequest<T = any>(
  spec: RequestSpec,
  opts: { dryRun: boolean; dryReply: (label: string) => unknown; log: Logger },
): Promise<T> {
  const { method, url, form, token, label } = spec;
  const printable = `${method} ${redactUrl(url)}${form ? ` body=${JSON.stringify(redactParams(form))}` : ""}`;

  if (opts.dryRun) {
    opts.log.info(`[dry-run] ${label}: ${printable}  (Authorization: Bearer ***)`);
    return opts.dryReply(label) as T;
  }

  const retries = spec.retries ?? 3;
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
        },
        body: form ? new URLSearchParams(form).toString() : undefined,
      });
      const text = await res.text();
      let json: any = {};
      try {
        json = text ? JSON.parse(text) : {};
      } catch {
        json = { raw: text };
      }
      if (!res.ok || json.error) {
        const e = json.error ?? {};
        throw new GraphError(
          `${label} failed: HTTP ${res.status} ${e.type ?? ""} code=${e.code ?? "?"} ${e.message ?? text.slice(0, 300)}`,
          res.status,
          e.code,
          e.error_subcode,
        );
      }
      return json as T;
    } catch (err) {
      const retryable = spec.shouldRetry ?? isTransient;
      if (attempt >= retries || !retryable(err)) throw err;
      const wait = 2000 * 2 ** attempt;
      opts.log.warn(`${label}: transient error, retry ${attempt + 1}/${retries} in ${wait / 1000}s (${(err as Error).message})`);
      await sleep(wait);
    }
  }
}
