// The Kaggle face job: queue selection, dataset / kernel payloads, output parsing, the REST client (fake fetch, no network), the portrait check and the
// "waiting for a face" rule of the pipeline.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { loadK9Assets } from "../src/transferpacks/k9Assets.js";
import { acceptRawPortrait } from "../src/transferpacks/k9Face.js";
import { MAX_FACE_REJECTS, buildJobSpec, candidateUid, clearReject, emptyFaceState, loadFaceState, parseUidList, recordReject, saveFaceState, selectFaceQueue } from "../src/transferpacks/k9Queue.js";
import {
  KaggleClient,
  KaggleError,
  QUEUE_DATASET,
  buildBlobStart,
  buildCreateDataset,
  buildDatasetVersion,
  buildKernelPush,
  gpuSecondsLeft,
  isKaggleRefusal,
  kaggleConfigFromEnv,
  matchRawOutputs,
  parseKernelStatus,
  parseOutputPage,
} from "../src/transferpacks/kaggle.js";
import { eligible, waitingWithFace } from "../src/transferpacks/pipeline.js";
import { TpStore } from "../src/transferpacks/state.js";
import type { Candidate } from "../src/transferpacks/types.js";
import { noop } from "./helpers-k9.js";

// --- fixtures ---------------------------------------------------------------------------------------------------------------------------------

const PLAYERS = [
  "101,Alpha Bravo,Juventus,1999,Italya,1",
  "102,Small Fry,Juventus,2002,Italya,1", // a small player: queued like a star
  "103,Wait Er,Juventus,2000,Italya,1",
  "104,Low Score,Nobody FC,2001,Italya,1",
  "105,Failed One,Juventus,1999,Italya,1",
  "106,Already Done,Juventus,1999,Italya,1",
  "107,No File,Juventus,1999,Italya,1", // FM says it has a face, but the file is not in the assets
  "108,Rejected Twice,Juventus,1999,Italya,1",
  "109,Manual Only,Foo FC,1999,Italya,1",
];
function assetsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tp-faces-assets-"));
  mkdirSync(join(dir, "data"));
  mkdirSync(join(dir, "faces"));
  writeFileSync(join(dir, "data/fm27_players_uid.csv"), "uid,name,club,birth_year,nat,has_face\n" + PLAYERS.join("\n") + "\n");
  writeFileSync(join(dir, "data/fm27_clubs_uid.csv"), "uid,name,short_name,has_logo\n679,Juventus,Juve,1\n");
  for (const uid of ["101", "102", "103", "104", "105", "106", "108", "109"]) writeFileSync(join(dir, `faces/face_${uid}.png`), "x");
  return dir;
}

const now = new Date("2026-12-14T12:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
function cand(player: string, to: string, o: { from?: string | null; stage?: Candidate["stage"]; trust?: number; ageH?: number; deferred?: Candidate["deferred"]; failed?: string; source?: string | null } = {}): Candidate {
  const stage = o.stage ?? "hot";
  return {
    key: `${player}>${to}`,
    item: { id: player, feedId: "f", title: `${player} to ${to}`, summary: "", link: "", source: "s", publishedAt: hoursAgo(o.ageH ?? 1), trust: o.trust ?? 8 },
    cls: { index: 0, player, fromClub: o.from === undefined ? "Juventus" : o.from, toClub: to, position: "FWD", role: "striker", nationality: null, stage, quote: "q" },
    stage,
    firstSeen: hoursAgo(1),
    source: o.source === null ? undefined : (o.source ?? "@FabrizioRomano"),
    deferred: o.deferred,
    failed: o.failed,
  };
}
const storeWith = (pool: Candidate[]) => {
  const s = new TpStore(mkdtempSync(join(tmpdir(), "tp-faces-state-")));
  s.state.pool = pool;
  return s;
};

// --- queue selection --------------------------------------------------------------------------------------------------------------------------

test("queue: manual first, then waiting, then eligible by score, then the rest of the pool; small players are not filtered; failed / known / no-file uids stay out", async () => {
  const assets = loadK9Assets(assetsDir())!;
  const pool = [
    cand("Low Score", "Nobody FC", { from: null, trust: 1, ageH: 30 }), // below the score threshold: last tier
    cand("Small Fry", "Arsenal", { trust: 8 }), // eligible, small player
    cand("Alpha Bravo", "Arsenal", { trust: 10 }), // eligible, higher trust
    cand("Wait Er", "Arsenal", { trust: 8, deferred: { reason: "quota", at: now.toISOString(), tries: 0, uid: "103" } }), // waiting
    cand("Failed One", "Arsenal", { failed: "no photo" }),
    cand("Already Done", "Arsenal"),
    cand("No File", "Arsenal"),
    cand("Nobody Known", "Arsenal"), // not in the FM table
    cand("Unsourced", "Arsenal", { source: null }), // no known source: the run never posts it, so no portrait is made for it
  ];
  const store = storeWith(pool);
  const asked: string[] = [];
  const q = await selectFaceQueue({
    store,
    now,
    assets,
    manual: ["109", "999"],
    has: async (uid) => (asked.push(uid), uid === "106"),
  });
  assert.deepEqual(q.map((x) => [x.uid, x.source]), [["109", "manual"], ["103", "waiting"], ["101", "eligible"], ["102", "eligible"], ["104", "pool"]]);
  assert.ok(!asked.includes("105"), "a failed rumour is never asked about");
  assert.ok(!q.some((x) => ["105", "106", "107", "999"].includes(x.uid)), "failed, already on the CDN, no FM face file, unknown uid");
});

test("queue: the cap stops the lookups, a duplicate uid is queued once", async () => {
  const assets = loadK9Assets(assetsDir())!;
  const store = storeWith([cand("Alpha Bravo", "Arsenal"), cand("Alpha Bravo", "Chelsea"), cand("Small Fry", "Arsenal")]);
  let asked = 0;
  const q = await selectFaceQueue({ store, now, assets, manual: ["101"], cap: 2, has: async () => (asked++, false) });
  assert.deepEqual(q.map((x) => x.uid), ["101", "102"]);
  assert.ok(asked <= 3, `lazy: ${asked} CDN checks`);
});

test("queue: a uid rejected MAX_FACE_REJECTS times is left alone by the schedule, a manual list forces it with the next seed", async () => {
  const assets = loadK9Assets(assetsDir())!;
  const store = storeWith([cand("Rejected Twice", "Arsenal")]);
  const rejects = { "108": { tries: MAX_FACE_REJECTS, dE: 11, at: now.toISOString() } };
  assert.deepEqual(await selectFaceQueue({ store, now, assets, rejects, has: async () => false }), []);
  const forced = await selectFaceQueue({ store, now, assets, rejects, manual: ["108"], has: async () => false });
  assert.deepEqual(forced.map((x) => [x.uid, x.rejects]), [["108", MAX_FACE_REJECTS]]);
  assert.deepEqual(buildJobSpec(forced).seeds, { "108": MAX_FACE_REJECTS });
  // one reject so far: still queued by the schedule, seed 1
  const once = await selectFaceQueue({ store, now, assets, rejects: { "108": { tries: 1, dE: 9, at: "" } }, has: async () => false });
  assert.deepEqual(once.map((x) => x.rejects), [1]);
});

test("queue: the uid of a rumour is the one the pipeline resolved when it deferred, else the FM player of the name and the club he comes from", () => {
  const assets = loadK9Assets(assetsDir())!;
  assert.equal(candidateUid(cand("Whoever", "Arsenal", { deferred: { reason: "r", at: "", tries: 0, uid: "555" } }), assets), "555");
  assert.equal(candidateUid(cand("Alpha Bravo", "Arsenal"), assets), "101");
  assert.equal(candidateUid(cand("Nobody Known", "Arsenal"), assets), null);
});

test("queue: manual uid text is digits only, no duplicates; job.json lists uids, seeds and the first-try wording only", () => {
  assert.deepEqual(parseUidList("2000241381, 37079279\n37079279;x12"), ["2000241381", "37079279", "12"]);
  assert.deepEqual(parseUidList(undefined), []);
  const j = buildJobSpec([{ uid: "1", rejects: 0 }, { uid: "2", rejects: 1 }]);
  assert.deepEqual(j.uids, ["1", "2"]);
  assert.deepEqual(j.seeds, { "1": 0, "2": 1 });
  assert.deepEqual(j.tries, ["t1"]);
});

test("queue: the reject memory is a separate file that round-trips; an accepted portrait clears its entry", () => {
  const dir = mkdtempSync(join(tmpdir(), "tp-faces-state-"));
  assert.deepEqual(loadFaceState(dir), emptyFaceState());
  const s = emptyFaceState();
  recordReject(s, "7", 12.34, now);
  recordReject(s, "7", 9, now);
  recordReject(s, "8", NaN, now);
  saveFaceState(dir, s);
  const back = loadFaceState(dir);
  assert.equal(back.rejects["7"].tries, 2);
  assert.equal(back.rejects["8"].dE, -1, "a missing output is stored as dE -1");
  clearReject(back, "7");
  assert.equal(back.rejects["7"], undefined);
  writeFileSync(join(dir, "tp-faces.json"), "{not json");
  assert.deepEqual(loadFaceState(dir), emptyFaceState(), "a broken file never stops the job");
});

// --- payloads (no network) --------------------------------------------------------------------------------------------------------------------

test("payloads: the dataset is created PRIVATE with one token per file; a version deletes the old versions (and the faces in them)", () => {
  const c = buildCreateDataset("transferpacks", QUEUE_DATASET, ["t1", "t2"]);
  assert.equal(c.isPrivate, true);
  assert.equal(c.ownerSlug, "transferpacks");
  assert.equal(c.slug, "k9-queue");
  assert.ok(c.title.length >= 6 && c.title.length <= 50 && c.slug.length >= 6, "Kaggle length rules for title and slug");
  assert.deepEqual(c.files, [{ token: "t1" }, { token: "t2" }]);
  const v = buildDatasetVersion("notes", ["t3"]);
  assert.equal(v.deleteOldVersions, true);
  assert.deepEqual(v.files, [{ token: "t3" }]);
  assert.deepEqual(buildBlobStart("a.png", 5, "image/png", 1_700_000_000_999), { type: "DATASET", name: "a.png", contentLength: 5, lastModifiedEpochSeconds: 1_700_000_000, contentType: "image/png" });
});

test("payloads: the kernel is a PRIVATE GPU script with internet that reads only the queue dataset", () => {
  const p = buildKernelPush({ owner: "transferpacks", slug: "k9-faces-job", script: "print(1)", datasetSources: ["transferpacks/k9-queue"], timeoutSeconds: 3600 });
  assert.equal(p.slug, "transferpacks/k9-faces-job");
  assert.equal(p.isPrivate, true);
  assert.equal(p.enableGpu, true);
  assert.equal(p.enableInternet, true);
  assert.equal(p.enableTpu, false);
  assert.equal(p.kernelType, "script");
  assert.equal(p.language, "python");
  assert.equal(p.machineShape, "NvidiaTeslaT4");
  assert.equal(p.text, "print(1)");
  assert.deepEqual(p.datasetDataSources, ["transferpacks/k9-queue"]);
  assert.deepEqual([p.kernelDataSources, p.competitionDataSources, p.modelDataSources], [[], [], []]);
  assert.equal(p.sessionTimeoutSeconds, 3600);
});

test("payloads: the credentials come from KAGGLE_API_TOKEN + KAGGLE_USERNAME or the job does nothing", () => {
  assert.equal(kaggleConfigFromEnv({}), null);
  assert.equal(kaggleConfigFromEnv({ KAGGLE_API_TOKEN: "KGAT_x" }), null);
  assert.deepEqual(kaggleConfigFromEnv({ KAGGLE_API_TOKEN: " KGAT_x ", KAGGLE_USERNAME: "transferpacks" }), { token: "KGAT_x", username: "transferpacks" });
});

// --- output parsing ---------------------------------------------------------------------------------------------------------------------------

test("status: Kaggle strings in any case map to a state; unknown stays unknown", () => {
  assert.equal(parseKernelStatus({ status: "complete" }).state, "complete");
  assert.equal(parseKernelStatus({ status: "RUNNING" }).state, "running");
  assert.equal(parseKernelStatus({ status: "queued" }).state, "queued");
  assert.equal(parseKernelStatus({ status: "KernelWorkerStatus.ERROR", failureMessage: "boom" }).state, "error");
  assert.equal(parseKernelStatus({ status: "error", failureMessage: "boom" }).failure, "boom");
  assert.equal(parseKernelStatus({ status: "cancelAcknowledged" }).state, "cancelled");
  assert.equal(parseKernelStatus({ status: "something new" }).state, "unknown");
  assert.equal(parseKernelStatus(null).state, "unknown");
});

test("output: pages are parsed, junk entries dropped, only <uid>.<try>.png of queued uids are taken (folder prefix ok, traversal and other names not)", () => {
  const page = parseOutputPage({
    files: [
      { fileName: "out/101.t1.png", url: "https://x/1", size: 5 },
      { fileName: "out/101.t2.png", url: "https://x/1b" },
      { fileName: "out/102.t1.png", url: "https://x/2" },
      { fileName: "102.t1.png", url: "https://x/2dup" },
      { fileName: "out/999.t1.png", url: "https://x/9" }, // not queued
      { fileName: "out/../../etc/101.t1.png", url: "https://x/evil" },
      { fileName: "out/report.json", url: "https://x/r" },
      { fileName: "face_101.png", url: "https://x/fm" }, // an FM face is never taken
      { fileName: "out/103.t1.png" }, // no url
      { url: "https://x/noname" },
    ],
    nextPageToken: "tok",
    log: "L",
  });
  assert.equal(page.next, "tok");
  assert.equal(page.log, "L");
  assert.equal(page.files.length, 8);
  const m = matchRawOutputs(page.files, ["101", "102", "103"]);
  assert.deepEqual([...m.keys()].sort(), ["101", "102"]);
  assert.deepEqual(m.get("101")!.map((x) => x.try), ["t1", "t2"]);
  assert.equal(m.get("102")!.length, 2);
  assert.ok(![...m.values()].flat().some((x) => /evil|fm$/.test(x.file.url)));
  assert.deepEqual(parseOutputPage({}).files, []);
});

test("quota: seconds left from the weekly GPU allowance, null when the answer is unusable", () => {
  assert.equal(gpuSecondsLeft({ gpuQuota: { timeUsed: { seconds: 15244 }, totalTimeAllowed: { seconds: 108000 } } }), 108000 - 15244);
  assert.equal(gpuSecondsLeft({ gpuQuota: { timeUsed: { seconds: 200000 }, totalTimeAllowed: { seconds: 108000 } } }), 0);
  assert.equal(gpuSecondsLeft({}), null);
  assert.equal(gpuSecondsLeft(null), null);
});

test("refusal: quota, rate limit, auth and server errors end the job quietly; a bad request is a real failure", () => {
  assert.equal(isKaggleRefusal(new KaggleError("x", 429)), true);
  assert.equal(isKaggleRefusal(new KaggleError("x", 403)), true);
  assert.equal(isKaggleRefusal(new KaggleError("x", 503)), true);
  assert.equal(isKaggleRefusal(new KaggleError("x", 400, "GPU quota exceeded")), true);
  assert.equal(isKaggleRefusal(new KaggleError("x", 400, "invalid slug")), false);
  assert.equal(isKaggleRefusal(new Error("boom")), false);
});

// --- the client with a fake fetch -------------------------------------------------------------------------------------------------------------

function fakeKaggle(handler: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  const seen: { url: URL; init: RequestInit }[] = [];
  const fetchFn = (async (u: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(u));
    seen.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return { seen, client: new KaggleClient({ token: "KGAT_secret", username: "transferpacks", fetchFn }) };
}
const jres = (status: number, body: unknown) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

test("client: Bearer header only (never in the URL), query encoding, a dataset that does not exist (403 datasets.get) is null", async () => {
  const { seen, client } = fakeKaggle((url) => {
    if (url.pathname.endsWith("/k9-queue")) return jres(403, { code: 403, message: "Permission 'datasets.get' was denied" });
    if (url.pathname.startsWith("/api/v1/kernels/status")) return jres(200, { status: "running" });
    return jres(200, { isPrivate: true, currentVersionNumber: 3 });
  });
  assert.equal(await client.datasetView("k9-queue"), null);
  assert.deepEqual(await client.datasetView("other"), { isPrivate: true, currentVersionNumber: 3 });
  assert.equal((await client.kernelStatus("k9-faces-job", 4)).state, "running");
  const st = seen.at(-1)!;
  assert.equal(st.url.searchParams.get("userName"), "transferpacks");
  assert.equal(st.url.searchParams.get("kernelSlug"), "k9-faces-job");
  assert.equal(st.url.searchParams.get("versionLabel"), "v4");
  for (const s of seen) {
    assert.equal((s.init.headers as Record<string, string>).Authorization, "Bearer KGAT_secret");
    assert.ok(!s.url.href.includes("KGAT_secret"), "token never in a URL");
  }
});

test("client: blob upload is two steps (start, then PUT to the signed URL without the Kaggle header); a 5xx counts as a refusal", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tp-faces-blob-"));
  const f = join(dir, "face_1.png");
  writeFileSync(f, Buffer.from("png-bytes"));
  const { seen, client } = fakeKaggle((url) => (url.pathname === "/api/v1/blobs/upload" ? jres(200, { token: "BLOB1", createUrl: "https://storage.example/upload?sig=1" }) : jres(200, "")));
  assert.equal(await client.uploadBlob(f, "image/png"), "BLOB1");
  const [start, put] = seen;
  const body = JSON.parse(String(start.init.body));
  assert.deepEqual([body.type, body.name, body.contentLength, body.contentType], ["DATASET", "face_1.png", 9, "image/png"]);
  assert.equal(put.url.href, "https://storage.example/upload?sig=1");
  assert.equal(put.init.method, "PUT");
  assert.ok(!("Authorization" in (put.init.headers as Record<string, string>)), "the signed URL gets no Kaggle credentials");
  const bad = fakeKaggle(() => jres(500, "server says KGAT_secret"));
  await assert.rejects(() => bad.client.quota(), (e: unknown) => e instanceof KaggleError && e.status === 500 && isKaggleRefusal(e));
});

test("client: a kernel push whose dataset source was refused fails; output pages are followed to the end", async () => {
  const refused = fakeKaggle(() => jres(200, { ref: "transferpacks/k9-faces-job", invalidDatasetSources: ["transferpacks/k9-queue"] }));
  await assert.rejects(() => refused.client.pushKernel({ slug: "k9-faces-job", script: "x", datasetSources: ["transferpacks/k9-queue"] }), /dataset source refused/);
  const ok = fakeKaggle(() => jres(200, { ref: "transferpacks/k9-faces-job", versionNumber: 7 }));
  assert.deepEqual(await ok.client.pushKernel({ slug: "k9-faces-job", script: "x", datasetSources: [] }), { ref: "transferpacks/k9-faces-job", versionNumber: 7 });
  const body = JSON.parse(String(ok.seen[0].init.body));
  assert.equal(body.isPrivate, true);
  const pages = fakeKaggle((url) => (url.searchParams.get("pageToken") ? jres(200, { files: [{ fileName: "out/2.t1.png", url: "u2" }] }) : jres(200, { files: [{ fileName: "out/1.t1.png", url: "u1" }], nextPageToken: "p2", log: "LOG" })));
  const out = await pages.client.kernelOutput("k9-faces-job");
  assert.deepEqual(out.files.map((x) => x.fileName), ["out/1.t1.png", "out/2.t1.png"]);
  assert.equal(out.log, "LOG");
});

// --- the portrait check shared with the Cloudflare path --------------------------------------------------------------------------------------

test("check: a raw output with the face skin of the FM face is accepted as a keyed transparent PNG; a wrong skin tone is rejected and yields no image", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tp-faces-img-"));
  const fm = join(dir, "face_1.png");
  await sharp({ create: { width: 600, height: 600, channels: 4, background: { r: 200, g: 150, b: 120, alpha: 1 } } }).png().toFile(fm);
  const flat = (r: number, g: number, b: number) => sharp({ create: { width: 768, height: 768, channels: 3, background: { r, g, b } } }).png().toBuffer();
  const good = await acceptRawPortrait([await flat(200, 150, 120)], fm);
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.ok(good.dE <= 8);
    const m = await sharp(good.png).metadata();
    assert.deepEqual([m.format, m.width, m.height, m.channels], ["png", 768, 768, 4]);
  }
  // face region half black, half white: the mean sits on no skin pixel, so the correction cannot pull it back
  const left = await sharp({ create: { width: 384, height: 768, channels: 3, background: { r: 15, g: 15, b: 15 } } }).png().toBuffer();
  const split = await sharp({ create: { width: 768, height: 768, channels: 3, background: { r: 245, g: 245, b: 245 } } }).composite([{ input: left, left: 0, top: 0 }]).png().toBuffer();
  const bad = await acceptRawPortrait([split], fm);
  assert.equal(bad.ok, false);
  assert.ok(bad.dE > 8);
  assert.equal("png" in bad, false, "a rejected portrait carries no image");
  assert.deepEqual((await acceptRawPortrait([], fm)).ok, false);
});

// --- the pipeline rule: waiting for a face ---------------------------------------------------------------------------------------------------

test("waiting: a rumour whose portrait appeared goes before fresh and still-waiting ones; without a uid or a portrait nothing changes", async () => {
  const store = storeWith([]);
  const waitingNoFace = cand("Waiting A", "Arsenal", { trust: 10, deferred: { reason: "quota", at: "", tries: 0, uid: "11" } });
  const waitingFace = cand("Waiting B", "Arsenal", { trust: 8, deferred: { reason: "quota", at: "", tries: 0, uid: "22" } });
  const fresh = cand("Fresh C", "Arsenal", { trust: 9 });
  const noUid = cand("Waiting D", "Arsenal", { trust: 10, deferred: { reason: "quota", at: "", tries: 0 } });
  store.state.pool = [waitingNoFace, noUid, fresh, waitingFace];
  const before = eligible(store.state.pool, store, now, true).map((x) => x.c.cls.player);
  assert.deepEqual(before.slice(0, 1), ["Fresh C"], "fresh ones go before waiting ones");
  const ready = await waitingWithFace(store.state.pool, noop, async (uid) => uid === "22");
  assert.deepEqual([...ready], [waitingFace.key]);
  const after = eligible(store.state.pool, store, now, true, ready).map((x) => x.c.cls.player);
  assert.deepEqual(after.slice(0, 2), ["Waiting B", "Fresh C"], "the waiting rumour whose face is there now is first");
  assert.ok(after.includes("Waiting A") && after.includes("Waiting D"), "the others are not dropped");
});
