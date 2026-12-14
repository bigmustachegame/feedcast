// On-demand k9 face generator for @transferpacks: runs on Kaggle's free GPU, driven from GitHub Actions (.github/workflows/tp-faces.yml, every 2 hours + manual).
//   1. queue   - the FM uids that need a generated portrait (src/transferpacks/k9Queue.ts): pool rumours (waiting ones first) + the manual `uids` list, capped
//   2. dataset - the FM source faces of the queue go into a PRIVATE Kaggle dataset (transferpacks/k9-queue; first run creates it, later runs add a version)
//   3. kernel  - a PRIVATE GPU script kernel (transferpacks/k9-faces-job, scripts/kaggle/k9_gen.py: FLUX.2 klein 4B image edit, one model load) reads that dataset only
//   4. poll    - kernels/status until complete / error (60 minute budget), then the raw outputs <uid>.t1.png are downloaded
//   5. check   - the same skin check, correction and background key as the Cloudflare path (k9Face.ts acceptRawPortrait); a portrait that fails is logged and NEVER seeded
//   6. seed    - accepted portraits (the generated illustrations only) go to the public media repo k9faces/<uid>.png in one push; the next tp-run finds them there
// Privacy: the FM faces are copyrighted and only ever leave the machine into the private dataset (isPrivate is verified after every upload; a public dataset is deleted
// at once). The kernel is private, reads only that dataset, writes only generated illustrations; after the run the dataset is overwritten with an empty version so the
// faces do not stay on Kaggle. Nothing but the accepted illustrations reaches a public place.
//
//   npx tsx scripts/tp-faces-kaggle.ts --dry-run                  # show the queue, call nothing on Kaggle, push nothing
//   npx tsx scripts/tp-faces-kaggle.ts --uids 1234567,7654321     # these uids first (no pool needed)
//   npx tsx scripts/tp-faces-kaggle.ts --no-push --out D:/x       # run on Kaggle, keep the accepted portraits in D:/x, push nothing to the media repo
//   npx tsx scripts/tp-faces-kaggle.ts --commit                   # what tp-faces.yml runs: also commits state/tp-faces.json (reject memory)
// Needs KAGGLE_API_TOKEN + KAGGLE_USERNAME (locally also read from .secrets/kaggle.env), TP_ASSETS_DIR (checkout of transferpacks-assets), MEDIA_REPO (+ deploy key) to push.
// Exit 0: done, nothing queued, or Kaggle refused (quota, GPU unavailable, auth) - logged. Exit 1: a real failure.

import "../src/transferpacks/env.js";

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { REPO_ROOT } from "../src/config.js";
import { consoleLogger, sleep } from "../src/publish/http.js";
import { commitState } from "../src/state/commit.js";
import { createMediaHost, type MediaFile } from "../src/publish/mediaHost.js";
import { facePathOf, loadK9Assets } from "../src/transferpacks/k9Assets.js";
import { acceptRawPortrait, faceOnCdn, k9RemotePath, listSeedFaces } from "../src/transferpacks/k9Face.js";
import { FACE_QUEUE_CAP, MAX_FACE_REJECTS, buildJobSpec, clearReject, loadFaceState, localFaceExists, parseUidList, recordReject, saveFaceState, selectFaceQueue, type QueueEntry } from "../src/transferpacks/k9Queue.js";
import { QUEUE_DATASET, QUEUE_KERNEL, KaggleClient, KaggleError, gpuSecondsLeft, isKaggleRefusal, kaggleConfigFromEnv, matchRawOutputs } from "../src/transferpacks/kaggle.js";
import { TpStore } from "../src/transferpacks/state.js";

const log = consoleLogger;
const has = (n: string) => process.argv.includes(n);
const arg = (n: string) => {
  const i = process.argv.indexOf(n);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

// Local runs: the Kaggle credentials live in .secrets/kaggle.env (git-ignored); real environment variables win.
const localEnv = resolve(REPO_ROOT, ".secrets/kaggle.env");
if (existsSync(localEnv)) process.loadEnvFile(localEnv);

const POLL_MS = Number(process.env.TP_FACES_POLL_SECONDS || 30) * 1000;
const TIMEOUT_MIN = Number(process.env.TP_FACES_TIMEOUT_MIN || 60);
/** Kaggle gives 30 GPU hours a week; below this many seconds left the job does not start (a model load alone takes minutes). */
const MIN_GPU_SECONDS = 20 * 60;

/** Runs `fn` over `items` with at most `n` in flight. */
async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}

async function waitDatasetReady(k: KaggleClient, slug: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    // right after the create the status answers 403 "Permission datasets.get was denied" for a while: the dataset is not visible yet
    const s = await k.datasetStatus(slug).catch((e) => {
      if (e instanceof KaggleError && (e.status === 403 || e.status === 404)) return "pending";
      throw e;
    });
    if (s === "ready") return;
    if (/error|fail/.test(s)) throw new Error(`Kaggle dataset ${slug} is in state "${s}"`);
    await sleep(5000);
  }
  throw new Error(`Kaggle dataset ${slug} was not ready after 5 minutes`);
}

/** Uploads the staged files as blobs and creates the dataset (first run) or a new version. Verifies the dataset is private, else deletes it and throws. */
async function putDataset(k: KaggleClient, files: string[], notes: string): Promise<void> {
  const tokens = await pool(files, 4, (f) => k.uploadBlob(f, f.endsWith(".json") ? "application/json" : "image/png"));
  const existing = await k.datasetView(QUEUE_DATASET);
  if (existing) await k.createDatasetVersion(QUEUE_DATASET, notes, tokens);
  else await k.createDataset(QUEUE_DATASET, tokens);
  await waitDatasetReady(k, QUEUE_DATASET);
  const after = await k.datasetView(QUEUE_DATASET);
  if (!after?.isPrivate) {
    await k.deleteDataset(QUEUE_DATASET).catch(() => undefined);
    throw new Error(`Kaggle dataset ${QUEUE_DATASET} is not private: deleted it, nothing was run`);
  }
}

/** Overwrites the queue dataset with an empty job so the FM faces do not stay on Kaggle. Best effort: a failure is only logged. */
async function wipeDataset(k: KaggleClient, dir: string): Promise<void> {
  try {
    const empty = join(dir, "job.json");
    writeFileSync(empty, JSON.stringify({ uids: [] }));
    const token = await k.uploadBlob(empty, "application/json");
    await k.createDatasetVersion(QUEUE_DATASET, "emptied after the run", [token]);
    log.info("kaggle: queue dataset emptied (no FM face stays on Kaggle)");
  } catch (e) {
    log.warn(`kaggle: could not empty the queue dataset: ${(e as Error).message}`);
  }
}

async function waitKernel(k: KaggleClient, version: number | undefined): Promise<"complete" | "error" | "timeout"> {
  const until = Date.now() + TIMEOUT_MIN * 60_000;
  let last = "";
  let seenActive = false;
  const started = Date.now();
  await sleep(Math.min(POLL_MS, 20_000));
  while (Date.now() < until) {
    const s = await k.kernelStatus(QUEUE_KERNEL, version);
    if (s.state !== last) log.info(`kaggle: kernel ${QUEUE_KERNEL} ${s.state}${s.failure ? ` (${s.failure.slice(0, 200)})` : ""} after ${Math.round((Date.now() - started) / 1000)} s`);
    last = s.state;
    if (s.state === "queued" || s.state === "running") seenActive = true;
    if (s.state === "complete" && (seenActive || version !== undefined)) return "complete";
    if (s.state === "error" || s.state === "cancelled") return "error";
    await sleep(POLL_MS);
  }
  return "timeout";
}

/** Last lines of the kernel log (a JSON list of {data}) for the error message. */
function logTail(raw: string, lines = 12): string {
  try {
    const parts = (JSON.parse(raw) as { data?: string }[]).map((p) => p.data ?? "").join("").split("\n").filter(Boolean);
    return parts.slice(-lines).join("\n");
  } catch {
    return raw.slice(-1500);
  }
}

async function main(): Promise<number> {
  const dryRun = has("--dry-run");
  const noPush = has("--no-push") || dryRun;
  const now = new Date();
  const stateDir = resolve(arg("--state-dir") ?? resolve(REPO_ROOT, "state"));
  const outDir = resolve(arg("--out") ?? resolve(REPO_ROOT, ".cache/k9faces-job"));
  const cap = arg("--cap") ? Number(arg("--cap")) : FACE_QUEUE_CAP;
  const manual = parseUidList(arg("--uids") ?? process.env.TP_FACES_UIDS);

  const assets = loadK9Assets(arg("--assets") ? resolve(arg("--assets")!) : undefined);
  if (!assets) {
    log.warn("the FM assets are not available: TP_ASSETS_DIR must point at a checkout of transferpacks-assets (data/*.csv, faces/)");
    return 1;
  }
  if (!process.env.MEDIA_REPO) log.warn("MEDIA_REPO is not set: the media repo cannot be checked, every queued uid counts as having no portrait yet");
  const store = new TpStore(stateDir);
  const faceState = loadFaceState(stateDir);
  const queue = await selectFaceQueue({ store, now, assets, manual, rejects: faceState.rejects, cap, has: async (uid) => localFaceExists(uid) || (await faceOnCdn(uid)) });
  log.info(`k9 faces: pool ${store.state.pool.length} rumours, ${manual.length} manual uid(s); queue ${queue.length}/${cap}`);
  for (const q of queue) log.info(`  ${q.uid}  [${q.source}]  ${q.label}${q.rejects ? `  (rejected ${q.rejects}x before, seed ${q.rejects})` : ""}`);
  if (!queue.length) {
    log.info("k9 faces: nothing to generate, no kernel pushed");
    return 0;
  }
  if (dryRun) {
    log.info("k9 faces: dry run, nothing sent to Kaggle");
    return 0;
  }

  const cfg = kaggleConfigFromEnv();
  if (!cfg) {
    log.warn("KAGGLE_API_TOKEN / KAGGLE_USERNAME are not set: nothing is generated");
    return 0;
  }
  const kaggle = new KaggleClient(cfg);
  const work = mkdtempSync(join(tmpdir(), "tp-faces-"));
  let datasetPushed = false;
  try {
    try {
      const left = gpuSecondsLeft(await kaggle.quota());
      if (left !== null && left < MIN_GPU_SECONDS) {
        log.warn(`kaggle: only ${Math.round(left / 60)} GPU minutes left this week, not starting a kernel`);
        return 0;
      }
      log.info(`kaggle: ${left === null ? "GPU quota unknown" : `${(left / 3600).toFixed(1)} GPU hours left this week`}`);

      // 2. the private queue dataset: the FM source faces of the queue + job.json
      const stage = join(work, "dataset");
      mkdirSync(stage, { recursive: true });
      const files: string[] = [];
      for (const q of queue) {
        const src = facePathOf(assets, q.uid)!;
        const dst = join(stage, `face_${q.uid}.png`);
        copyFileSync(src, dst);
        files.push(dst);
      }
      const job = join(stage, "job.json");
      writeFileSync(job, JSON.stringify(buildJobSpec(queue)));
      files.push(job);
      datasetPushed = true;
      await putDataset(kaggle, files, `${queue.length} faces ${now.toISOString()}`);
      log.info(`kaggle: private dataset ${cfg.username}/${QUEUE_DATASET} ready with ${queue.length} faces`);

      // 3. the private GPU kernel
      const script = readFileSync(resolve(REPO_ROOT, "scripts/kaggle/k9_gen.py"), "utf8");
      const pushed = await kaggle.pushKernel({ slug: QUEUE_KERNEL, script, datasetSources: [`${cfg.username}/${QUEUE_DATASET}`], timeoutSeconds: TIMEOUT_MIN * 60 });
      const meta = await kaggle.kernelMeta(QUEUE_KERNEL);
      if (!meta?.isPrivate) throw new Error(`Kaggle kernel ${QUEUE_KERNEL} is not private (isPrivate=${meta?.isPrivate}): stopped`);
      log.info(`kaggle: private GPU kernel ${pushed.ref || QUEUE_KERNEL} version ${pushed.versionNumber ?? "?"} started`);

      // 4. wait
      const end = await waitKernel(kaggle, pushed.versionNumber);
      if (end === "timeout") {
        log.warn(`kaggle: kernel did not finish within ${TIMEOUT_MIN} minutes; the uids stay queued for the next job`);
        return 0;
      }
      const out = await kaggle.kernelOutput(QUEUE_KERNEL);
      if (end === "error") {
        log.warn(`kaggle: kernel failed. Log tail:\n${logTail(out.log)}`);
        return 1;
      }
      return await finish(kaggle, queue, out.files, assets, faceState, stateDir, outDir, noPush, now);
    } catch (e) {
      if (isKaggleRefusal(e)) {
        log.warn(`kaggle refused or is unavailable, nothing generated this time: ${(e as Error).message}`);
        return 0;
      }
      throw e;
    }
  } finally {
    if (datasetPushed) await wipeDataset(kaggle, work);
    rmSync(work, { recursive: true, force: true });
  }
}

/** Steps 5 and 6: download, check, record, seed. */
async function finish(k: KaggleClient, queue: QueueEntry[], files: Awaited<ReturnType<KaggleClient["kernelOutput"]>>["files"], assets: NonNullable<ReturnType<typeof loadK9Assets>>, faceState: ReturnType<typeof loadFaceState>, stateDir: string, outDir: string, noPush: boolean, now: Date): Promise<number> {
  const raw = matchRawOutputs(files, queue.map((q) => q.uid));
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  let accepted = 0;
  let rejected = 0;
  for (const q of queue) {
    const outs = raw.get(q.uid);
    if (!outs?.length) {
      log.warn(`reject ${q.uid} (${q.label}): the kernel produced no output`);
      recordReject(faceState, q.uid, NaN, now);
      rejected++;
      continue;
    }
    const bufs = await Promise.all(outs.map((o) => k.download(o.file.url)));
    const res = await acceptRawPortrait(bufs, facePathOf(assets, q.uid)!);
    if (res.ok) {
      writeFileSync(join(outDir, `${q.uid}.png`), res.png);
      clearReject(faceState, q.uid);
      accepted++;
      log.info(`accept ${q.uid} (${q.label}): skin dE ${res.dE} (raw ${res.dERaw.join(", ")})`);
    } else {
      recordReject(faceState, q.uid, res.dE, now);
      rejected++;
      log.warn(`reject ${q.uid} (${q.label}): skin tone still off after the correction (dE ${res.dE}, raw ${res.dERaw.join(", ")}); not seeded, rejected ${faceState.rejects[q.uid].tries}x (the schedule stops after ${MAX_FACE_REJECTS})`);
    }
  }
  saveFaceState(stateDir, faceState);
  log.info(`k9 faces: ${accepted} accepted, ${rejected} rejected of ${queue.length}`);

  const { ok, refused } = await listSeedFaces(outDir);
  for (const r of refused) log.warn(`  skipped ${r.file}: ${r.why}`);
  if (ok.length && !noPush) {
    const media: MediaFile[] = ok.map((f) => ({ localPath: f.path, remotePath: k9RemotePath(f.uid), contentType: "image/png" }));
    await createMediaHost().upload(media, { dryRun: false, log });
    log.info(`k9 faces: seeded ${media.length} portrait(s) into the media repo (k9faces/): ${ok.map((f) => f.uid).join(", ")}`);
  } else if (ok.length) log.info(`k9 faces: not pushed (--no-push); the portraits are in ${outDir}`);
  if (has("--commit")) commitState(REPO_ROOT, "tp-faces reject memory");
  return 0;
}

main().then(
  (c) => process.exit(c),
  (e) => {
    console.error(`tp-faces failed: ${(e as Error).message}`);
    process.exit(1);
  },
);
