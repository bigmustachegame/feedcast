// Minimal Kaggle REST client for the k9 face job (scripts/tp-faces-kaggle.ts): a PRIVATE dataset (the queued FM source faces) and a PRIVATE GPU script kernel.
// Endpoints and JSON field names come from the official kaggle-api sources (kagglesdk: blobs/datasets/kernels *_api_service.py; the REST path of every request
// class is its endpoint(), the JSON names are the camelCase FieldMetadata names). Auth: `Authorization: Bearer <KGAT_ token>` against https://www.kaggle.com/api/v1.
//   POST /blobs/upload                                  start a blob upload {type:"DATASET", name, contentLength, lastModifiedEpochSeconds, contentType} -> {token, createUrl}
//   PUT  <createUrl>                                    the file bytes (no Kaggle auth header: the URL is signed)
//   POST /datasets/create/new                           {ownerSlug, slug, title, licenseName, isPrivate, files:[{token}], ...} -> {ref, status, error}
//   POST /datasets/create/version/{owner}/{slug}        {versionNotes, files:[{token}], deleteOldVersions, ...}
//   GET  /datasets/status/{owner}/{slug}                "ready" | ...        GET /datasets/view/{owner}/{slug} -> {isPrivate, ...}
//   POST /kernels/push                                  {slug, newTitle, text, language, kernelType, isPrivate, enableGpu, enableInternet, datasetDataSources, machineShape, ...}
//   GET  /kernels/status?userName&kernelSlug            {status: "queued"|"running"|"complete"|"error"|..., failureMessage}
//   GET  /kernels/output?userName&kernelSlug&pageSize&pageToken   {files:[{fileName,url,size}], log, nextPageToken}
//   GET  /kernels/pull?userName&kernelSlug              {metadata:{isPrivate, enableGpu, datasetDataSources, ...}, blob}
//   GET  /kernels/quota                                 {gpuQuota:{timeUsed,totalTimeAllowed}} (seconds)
// Everything here takes an injectable fetch so the tests never touch the network. The token is only ever put in the Authorization header, never in a URL, a log or an error.

import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";

export const KAGGLE_BASE = "https://www.kaggle.com/api/v1";

export class KaggleError extends Error {
  constructor(message: string, readonly status: number, readonly body: string = "") {
    super(message);
  }
}

export interface KaggleConfig {
  token: string;
  username: string;
  base?: string;
  fetchFn?: typeof fetch;
}

/** The credentials from the environment (KAGGLE_API_TOKEN secret, KAGGLE_USERNAME variable), or null when either is missing. */
export function kaggleConfigFromEnv(env: NodeJS.ProcessEnv = process.env): KaggleConfig | null {
  const token = env.KAGGLE_API_TOKEN?.trim();
  const username = env.KAGGLE_USERNAME?.trim();
  return token && username ? { token, username } : null;
}

/** True when an error means "Kaggle will not run this now" (quota, rate limit, no GPU, auth refused, server down): the job logs it and exits 0. */
export function isKaggleRefusal(err: unknown): boolean {
  if (!(err instanceof KaggleError)) return false;
  return err.status === 429 || err.status === 401 || err.status === 403 || err.status >= 500 || /quota|capacity|unavailable|not available|too many/i.test(`${err.message} ${err.body}`);
}

// --- pure payload builders -----------------------------------------------------------------------------------------------------------

export const QUEUE_DATASET = "k9-queue";
export const QUEUE_KERNEL = "k9-faces-job";

export interface BlobStart {
  type: "DATASET";
  name: string;
  contentLength: number;
  lastModifiedEpochSeconds: number;
  contentType: string;
}
export const buildBlobStart = (name: string, size: number, contentType: string, mtimeMs: number): BlobStart => ({ type: "DATASET", name, contentLength: size, lastModifiedEpochSeconds: Math.floor(mtimeMs / 1000), contentType });

/** First version of the queue dataset: PRIVATE, one blob token per file. */
export function buildCreateDataset(owner: string, slug: string, tokens: string[]) {
  return {
    ownerSlug: owner,
    slug,
    title: slug,
    licenseName: "other",
    isPrivate: true,
    subtitle: "Private work queue, not for use or redistribution",
    description: "Private work queue of the TransferPacks portrait job. Overwritten and emptied after every run.",
    files: tokens.map((token) => ({ token })),
    categoryIds: [] as string[],
  };
}

/** A new version of the queue dataset; the old versions (and the faces in them) are deleted by Kaggle. */
export const buildDatasetVersion = (notes: string, tokens: string[]) => ({ versionNotes: notes, files: tokens.map((token) => ({ token })), deleteOldVersions: true, categoryIds: [] as string[] });

export interface KernelPushOptions {
  owner: string;
  slug: string;
  script: string;
  datasetSources: string[];
  /** Kaggle machine shape; the free GPU is NvidiaTeslaT4. */
  machineShape?: string;
  timeoutSeconds?: number;
}

/** A PRIVATE GPU script kernel with internet (the model is downloaded from Hugging Face) that reads only the given (private) dataset sources. */
export function buildKernelPush(o: KernelPushOptions) {
  return {
    slug: `${o.owner}/${o.slug}`,
    newTitle: o.slug,
    text: o.script,
    language: "python",
    kernelType: "script",
    isPrivate: true,
    enableGpu: true,
    enableTpu: false,
    enableInternet: true,
    datasetDataSources: o.datasetSources,
    competitionDataSources: [] as string[],
    kernelDataSources: [] as string[],
    modelDataSources: [] as string[],
    categoryIds: [] as string[],
    machineShape: o.machineShape ?? "NvidiaTeslaT4",
    ...(o.timeoutSeconds ? { sessionTimeoutSeconds: o.timeoutSeconds } : {}),
  };
}

export type KernelState = "queued" | "running" | "complete" | "error" | "cancelled" | "unknown";

/** Maps the status string of kernels/status (any case, enum-style names too) to a state; a new unknown value stays "unknown" and is polled again. */
export function parseKernelStatus(j: unknown): { state: KernelState; failure: string } {
  const o = (j ?? {}) as { status?: unknown; failureMessage?: unknown };
  const s = String(o.status ?? "").toLowerCase().replace(/^kernelworkerstatus[._]?/, "");
  const failure = typeof o.failureMessage === "string" ? o.failureMessage : "";
  if (s === "complete" || s === "completed") return { state: "complete", failure };
  if (s === "error" || s === "failed") return { state: "error", failure };
  if (s.startsWith("cancel")) return { state: "cancelled", failure };
  if (s === "running") return { state: "running", failure };
  if (s === "queued" || s === "new_script" || s === "newscript" || s === "starting") return { state: "queued", failure };
  return { state: "unknown", failure };
}

export interface OutputFile {
  fileName: string;
  url: string;
  size?: number;
}

/** The files of one kernels/output page plus the next page token. Entries without a name or url are dropped. */
export function parseOutputPage(j: unknown): { files: OutputFile[]; next: string; log: string } {
  const o = (j ?? {}) as { files?: unknown; nextPageToken?: unknown; log?: unknown };
  const files: OutputFile[] = [];
  for (const f of Array.isArray(o.files) ? o.files : []) {
    const x = f as { fileName?: unknown; url?: unknown; size?: unknown };
    if (typeof x.fileName === "string" && typeof x.url === "string" && x.fileName && x.url) files.push({ fileName: x.fileName, url: x.url, size: typeof x.size === "number" ? x.size : Number(x.size) || undefined });
  }
  return { files, next: typeof o.nextPageToken === "string" ? o.nextPageToken : "", log: typeof o.log === "string" ? o.log : "" };
}

/**
 * The raw portraits among the output files: `<uid>.<try>.png` (also under a folder such as out/), and only for uids that were queued. Anything else
 * (logs, a notebook, a name that tries to leave the folder, an unknown uid) is ignored. Returns uid -> files sorted by try (t1 first).
 */
export function matchRawOutputs(files: OutputFile[], queued: Iterable<string>): Map<string, { try: string; file: OutputFile }[]> {
  const want = new Set(queued);
  const out = new Map<string, { try: string; file: OutputFile }[]>();
  for (const file of files) {
    const m = /^(?:out\/)?(\d+)\.(t\d)\.png$/.exec(file.fileName);
    if (!m || !want.has(m[1])) continue;
    const l = out.get(m[1]) ?? [];
    l.push({ try: m[2], file });
    out.set(m[1], l);
  }
  for (const l of out.values()) l.sort((a, b) => a.try.localeCompare(b.try));
  return out;
}

/** GPU seconds left this week from kernels/quota; null when the answer has no usable numbers (then the job just tries). */
export function gpuSecondsLeft(j: unknown): number | null {
  const q = (j as { gpuQuota?: { timeUsed?: { seconds?: unknown }; totalTimeAllowed?: { seconds?: unknown } } } | null)?.gpuQuota;
  const used = Number(q?.timeUsed?.seconds ?? NaN);
  const total = Number(q?.totalTimeAllowed?.seconds ?? NaN);
  return Number.isFinite(used) && Number.isFinite(total) && total > 0 ? Math.max(0, total - used) : null;
}

// --- the client -----------------------------------------------------------------------------------------------------------------------

export class KaggleClient {
  private readonly base: string;
  private readonly fetchFn: typeof fetch;
  constructor(private readonly cfg: KaggleConfig) {
    this.base = cfg.base ?? KAGGLE_BASE;
    this.fetchFn = cfg.fetchFn ?? fetch;
  }

  get username(): string {
    return this.cfg.username;
  }

  private async call(method: string, path: string, o: { query?: Record<string, string | number | undefined>; body?: unknown } = {}): Promise<any> {
    const q = Object.entries(o.query ?? {}).filter(([, v]) => v !== undefined && v !== "");
    const url = `${this.base}${path}${q.length ? `?${q.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&")}` : ""}`;
    const res = await this.fetchFn(url, {
      method,
      headers: { Authorization: `Bearer ${this.cfg.token}`, ...(o.body !== undefined ? { "Content-Type": "application/json" } : {}), Accept: "application/json" },
      body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
      signal: AbortSignal.timeout(120_000),
    });
    const text = await res.text();
    if (!res.ok) throw new KaggleError(`Kaggle ${method} ${path}: HTTP ${res.status} ${text.slice(0, 300)}`, res.status, text.slice(0, 2000));
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  quota = () => this.call("GET", "/kernels/quota");
  datasetStatus = async (slug: string): Promise<string> => String(await this.call("GET", `/datasets/status/${this.username}/${slug}`)).replace(/^"|"$/g, "").toLowerCase();
  /** The dataset's metadata, or null when it does not exist. */
  async datasetView(slug: string): Promise<{ isPrivate: boolean; currentVersionNumber?: number } | null> {
    try {
      const j = await this.call("GET", `/datasets/view/${this.username}/${slug}`);
      return { isPrivate: j?.isPrivate === true, currentVersionNumber: j?.currentVersionNumber };
    } catch (e) {
      if (e instanceof KaggleError && (e.status === 404 || (e.status === 403 && /datasets\.get.*denied/i.test(e.body)))) return null; // a dataset that does not exist answers 403 "Permission datasets.get was denied"
      throw e;
    }
  }
  deleteDataset = (slug: string) => this.call("DELETE", `/dataset/${this.username}/${slug}/delete`);

  /** Uploads one local file as a blob (two steps: start, then PUT to the signed URL) and returns its token. */
  async uploadBlob(path: string, contentType = "application/octet-stream", name = basename(path)): Promise<string> {
    const st = statSync(path);
    const start = await this.call("POST", "/blobs/upload", { body: buildBlobStart(name, st.size, contentType, st.mtimeMs) });
    if (!start?.token || !start?.createUrl) throw new KaggleError(`Kaggle blob upload for ${name}: no token / createUrl in the answer`, 0);
    const put = await this.fetchFn(start.createUrl, { method: "PUT", headers: { "Content-Type": contentType, "Content-Length": String(st.size) }, body: readFileSync(path), signal: AbortSignal.timeout(300_000) });
    if (put.status !== 200 && put.status !== 201) throw new KaggleError(`Kaggle blob PUT for ${name}: HTTP ${put.status}`, put.status, (await put.text()).slice(0, 500));
    return String(start.token);
  }

  async createDataset(slug: string, tokens: string[]): Promise<void> {
    const r = await this.call("POST", "/datasets/create/new", { body: buildCreateDataset(this.username, slug, tokens) });
    if (r?.error) throw new KaggleError(`Kaggle dataset create: ${r.error}`, 400, String(r.error));
  }
  async createDatasetVersion(slug: string, notes: string, tokens: string[]): Promise<void> {
    const r = await this.call("POST", `/datasets/create/version/${this.username}/${slug}`, { body: buildDatasetVersion(notes, tokens) });
    if (r?.error) throw new KaggleError(`Kaggle dataset version: ${r.error}`, 400, String(r.error));
  }

  async pushKernel(o: Omit<KernelPushOptions, "owner">): Promise<{ ref: string; versionNumber?: number }> {
    const r = await this.call("POST", "/kernels/push", { body: buildKernelPush({ ...o, owner: this.username }) });
    if (r?.error) throw new KaggleError(`Kaggle kernel push: ${r.error}`, 400, String(r.error));
    if (r?.invalidDatasetSources?.length) throw new KaggleError(`Kaggle kernel push: dataset source refused (${JSON.stringify(r.invalidDatasetSources)})`, 400, JSON.stringify(r));
    return { ref: String(r?.ref ?? ""), versionNumber: typeof r?.versionNumber === "number" ? r.versionNumber : undefined };
  }
  /** Status of the latest run, or of the run of `version` (versionLabel "v<N>"). */
  kernelStatus = async (slug: string, version?: number) => parseKernelStatus(await this.call("GET", "/kernels/status", { query: { userName: this.username, kernelSlug: slug, versionLabel: version ? `v${version}` : undefined } }));
  /** Settings of a kernel as stored on Kaggle (kernels/pull; the listing does not carry isPrivate), or null when it does not exist yet. */
  async kernelMeta(slug: string): Promise<{ isPrivate: boolean; enableGpu: boolean; datasetDataSources: string[] } | null> {
    try {
      const j = await this.call("GET", "/kernels/pull", { query: { userName: this.username, kernelSlug: slug } });
      const m = j?.metadata;
      return m ? { isPrivate: m.isPrivate === true, enableGpu: m.enableGpu === true, datasetDataSources: Array.isArray(m.datasetDataSources) ? m.datasetDataSources : [] } : null;
    } catch (e) {
      if (e instanceof KaggleError && (e.status === 404 || e.status === 403)) return null;
      throw e;
    }
  }

  /** Every output file of the latest run of the kernel (all pages) and its log text. */
  async kernelOutput(slug: string): Promise<{ files: OutputFile[]; log: string }> {
    const files: OutputFile[] = [];
    let log = "";
    let token = "";
    for (let page = 0; page < 50; page++) {
      const p = parseOutputPage(await this.call("GET", "/kernels/output", { query: { userName: this.username, kernelSlug: slug, pageSize: 100, pageToken: token } }));
      files.push(...p.files);
      if (!log) log = p.log;
      if (!p.next) break;
      token = p.next;
    }
    return { files, log };
  }

  /** Downloads a signed output URL (no Kaggle auth header). */
  async download(url: string): Promise<Buffer> {
    const res = await this.fetchFn(url, { signal: AbortSignal.timeout(300_000) });
    if (!res.ok) throw new KaggleError(`Kaggle output download: HTTP ${res.status}`, res.status);
    return Buffer.from(await res.arrayBuffer());
  }
}
