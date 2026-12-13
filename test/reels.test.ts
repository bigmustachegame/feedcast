import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import sharp from "sharp";
import { IG, parseReelsMode, PIPER } from "../src/config.js";
import { publishReel } from "../src/publish/instagram.js";
import { staleFolders } from "../src/publish/mediaHost.js";
import { publishStory } from "../src/publish/publishStory.js";
import { wantReel } from "../src/publish/reelMode.js";
import { crossPostToThreads } from "../src/publish/threads.js";
import { loadBrand } from "../src/render/card.js";
import { ffmpegPath } from "../src/render/ffmpeg.js";
import { buildArgs, pickAudio, REEL_MAX_SEC, REEL_MIN_SEC, renderReel, timeline, wrapWords, type Layers } from "../src/render/reel.js";
import { speak, speechText, voiceUrl } from "../src/render/voice.js";
import { Store } from "../src/state/store.js";

const logs: string[] = [];
const log = { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(m) };
const realFetch = globalThis.fetch;
const realIg = { userId: IG.userId, token: IG.token };
beforeEach(() => {
  logs.length = 0;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  IG.userId = realIg.userId;
  IG.token = realIg.token;
});

// --- mode selection -------------------------------------------------------------------------------------------------

test("REELS_MODE: empty, unknown or off all mean off (the default); top and all are recognised", () => {
  assert.equal(parseReelsMode(undefined), "off");
  assert.equal(parseReelsMode(""), "off");
  assert.equal(parseReelsMode("banana"), "off");
  assert.equal(parseReelsMode(" ALL "), "all");
  assert.equal(parseReelsMode("top"), "top");
});

test("wantReel: off never, all always, top only for the first story of the run", () => {
  const c = { publishedInRun: 0, elapsedMs: 1000, startBudgetMs: 270_000 };
  assert.equal(wantReel({ ...c, mode: "off" }), false);
  assert.equal(wantReel({ ...c, mode: "top" }), true);
  assert.equal(wantReel({ ...c, mode: "top", publishedInRun: 1 }), false);
  assert.equal(wantReel({ ...c, mode: "all", publishedInRun: 0 }), true);
  assert.equal(wantReel({ ...c, mode: "all", publishedInRun: 2 }), true);
});

test("wantReel: a run that is already older than the start budget publishes images, whatever the mode", () => {
  assert.equal(wantReel({ mode: "all", publishedInRun: 1, elapsedMs: 270_001, startBudgetMs: 270_000 }), false);
  assert.equal(wantReel({ mode: "top", publishedInRun: 0, elapsedMs: 300_000, startBudgetMs: 270_000 }), false);
});

// --- template timing and ffmpeg arguments ----------------------------------------------------------------------------

test("timeline without voice: 7.5 s, headline lines from 0.4 s, summary 2.5 s, end beat by 6 s", () => {
  const t = timeline(3)!;
  assert.equal(t.total, REEL_MIN_SEC);
  assert.deepEqual(t.lineStarts, [0.4, 0.7, 1.0]);
  assert.equal(t.summaryStart, 2.5);
  assert.ok(t.textOut < t.endStart && t.endStart <= 6 && t.total - t.endStart >= 1.5);
  assert.equal(t.headlineAudioAt, undefined);
});

test("timeline with voice: text follows the speech, clip is speech + 1.5 s, capped at 20 s", () => {
  const t = timeline(3, { headlineSec: 4, summarySec: 7 })!;
  assert.equal(t.headlineAudioAt, 0.6);
  assert.equal(t.summaryAudioAt, 0.6 + 4 + 0.45);
  assert.ok(Math.abs(t.total - (0.6 + 4 + 0.45 + 7 + 1.5)) < 0.01);
  assert.ok(t.lineStarts[0] < 0.6 && t.lineStarts.every((x, i, a) => i === 0 || x > a[i - 1]), "lines start with the speech, in order");
  assert.ok(Math.abs(t.summaryStart - (t.summaryAudioAt! - 0.1)) < 0.01, "summary appears as it is spoken");
  assert.ok(t.textOut >= t.summaryAudioAt! + 7, "text stays until the speech ends");
  assert.equal(timeline(3, { headlineSec: 8, summarySec: 12 }), null, "more than the cap");
  assert.ok(timeline(3, { headlineSec: 8 })!.total <= REEL_MAX_SEC);
  assert.equal(timeline(1, { headlineSec: 1, summarySec: 1 })!.total, REEL_MIN_SEC, "short speech still gets the minimum length");
});

const fakeLayers: Layers = {
  photo: "/x/photo.jpg",
  gradient: "/x/gradient.png",
  top: { path: "/x/top.png", y: 244 },
  rule: { path: "/x/rule.png", y: 800 },
  lines: [
    { path: "/x/line0.png", y: 830 },
    { path: "/x/line1.png", y: 960 },
  ],
  summary: { path: "/x/summary.png", y: 1300 },
  end: "/x/end.png",
  track: "/x/track.png",
  headlineSize: 150,
  summaryText: "Summary.",
};

test("ffmpeg args: 1080x1920 30 fps H.264 high yuv420p, AAC 48 kHz stereo, faststart, silent track when there is no voice or music", () => {
  const a = buildArgs({ layers: fakeLayers, tl: timeline(2)!, voice: null, music: null, out: "/x/reel.mp4", accent: "#B8FF2C" });
  const line = a.join(" ");
  for (const want of ["-c:v libx264", "-profile:v high", "-r 30", "-c:a aac", "-ar 48000", "-ac 2", "-movflags +faststart", "-colorspace bt709", "-t 7.50"]) assert.ok(line.includes(want), want);
  const graph = a[a.indexOf("-filter_complex") + 1];
  assert.match(graph, /s=1080x1920/);
  assert.match(graph, /format=yuv420p/);
  assert.match(graph, /anullsrc=r=48000:cl=stereo/);
  assert.equal((graph.match(/overlay=/g) ?? []).length, 10, "photo, gradient, top, rule, 2 lines, summary, end, bar fill, bar on video");
  assert.equal(a[a.length - 1], "/x/reel.mp4");
});

test("ffmpeg args: voice is concatenated behind a lead-in, music bed sits 20 dB under it", () => {
  const tl = timeline(2, { headlineSec: 3, summarySec: 5 })!;
  const a = buildArgs({
    layers: fakeLayers,
    tl,
    voice: { headline: { path: "/v/h.wav", durationSec: 3 }, summary: { path: "/v/s.wav", durationSec: 5 } },
    music: "/m/bed.mp3",
    out: "/x/reel.mp4",
    accent: "#B8FF2C",
  });
  const graph = a[a.indexOf("-filter_complex") + 1];
  assert.match(graph, /concat=n=4:v=0:a=1,loudnorm/);
  assert.match(graph, /volume=0\.1,afade/);
  assert.match(graph, /amix=inputs=2:duration=first/);
  assert.ok(a.includes("/v/h.wav") && a.includes("/v/s.wav") && a.includes("/m/bed.mp3") && a.includes("-stream_loop"));
});

test("headline wrap: greedy, never an empty line, words intact", () => {
  const words = "ARSENAL AGREE FEE FOR ZUBIMENDI AFTER LONG TALKS".split(" ");
  const lines = wrapWords(words, 150);
  assert.equal(lines.join(" "), words.join(" "));
  assert.ok(lines.length > 1 && lines.every((l) => l.length > 0));
  assert.equal(wrapWords(["HELLO"], 150).length, 1);
});

test("music bed: picks an mp3/m4a from the folder (stable per post), none when the folder is empty or missing", () => {
  const dir = mkdtempSync(join(tmpdir(), "ftb-audio-"));
  assert.equal(pickAudio(dir, "a"), null);
  assert.equal(pickAudio(join(dir, "missing"), "a"), null);
  writeFileSync(join(dir, "b.mp3"), "x");
  writeFileSync(join(dir, "a.m4a"), "x");
  writeFileSync(join(dir, "notes.txt"), "x");
  const one = pickAudio(dir, "20261212-abc123")!;
  assert.match(one, /\.(mp3|m4a)$/);
  assert.equal(pickAudio(dir, "20261212-abc123"), one);
});

// --- voice ---------------------------------------------------------------------------------------------------------

test("voice: model URL, speech text, and a missing Piper binary means no voice (null), never an error", async () => {
  assert.equal(voiceUrl("en_GB-alan-medium", ".onnx"), "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_GB/alan/medium/en_GB-alan-medium.onnx");
  assert.equal(voiceUrl("en_US-lessac-medium", ".onnx.json"), "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx.json");
  assert.throws(() => voiceUrl("nonsense", ".onnx"));
  assert.equal(speechText("Haaland   signs #football"), "Haaland signs football.");
  assert.equal(speechText("Done!"), "Done!");

  const dir = mkdtempSync(join(tmpdir(), "ftb-piper-"));
  const saved = { bin: PIPER.bin, modelDir: PIPER.modelDir };
  try {
    PIPER.bin = join(dir, "no-such-piper");
    PIPER.modelDir = dir;
    writeFileSync(join(dir, `${PIPER.voice}.onnx`), "x");
    writeFileSync(join(dir, `${PIPER.voice}.onnx.json`), "{}");
    assert.equal(await speak("hello", join(dir, "o.wav"), log), null);
    assert.ok(logs.some((l) => /without voiceover/.test(l)));
  } finally {
    PIPER.bin = saved.bin;
    PIPER.modelDir = saved.modelDir;
  }
});

// --- Graph call shapes -----------------------------------------------------------------------------------------------

test("instagram reel, dry run: REELS container with video_url, cover_url, caption and share_to_feed, then poll, publish, permalink", async () => {
  globalThis.fetch = (async () => {
    throw new Error("dry run must not call the network");
  }) as typeof fetch;
  let before = 0;
  const r = await publishReel({ dryRun: true, log }, { caption: "cap", videoUrl: "https://cdn/x/reel.mp4", coverUrl: "https://cdn/x/cover.jpg", beforePublish: () => before++ });
  const all = logs.join("\n");
  assert.match(all, /create-reel-container: POST .*\/media body=.*"media_type":"REELS"/);
  assert.match(all, /"video_url":"https:\/\/cdn\/x\/reel\.mp4"/);
  assert.match(all, /"cover_url":"https:\/\/cdn\/x\/cover\.jpg"/);
  assert.match(all, /"share_to_feed":"true"/);
  assert.match(all, /"caption":"cap"/);
  assert.match(all, /poll-status/);
  assert.match(all, /media-publish: POST .*\/media_publish/);
  assert.match(r.permalink, /instagram\.com/);
  assert.equal(before, 1);
});

test("instagram reel, live flow: waits through IN_PROGRESS until FINISHED before media_publish", async () => {
  IG.userId = "17841000000";
  IG.token = "test-token";
  const calls: string[] = [];
  let polls = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.replace(/^https:\/\/[^/]+\/[^/]+\//, "")}`);
    if (method === "POST" && url.endsWith("/media")) {
      const body = new URLSearchParams(String(init?.body));
      assert.equal(body.get("media_type"), "REELS");
      assert.equal(body.get("share_to_feed"), "true");
      return new Response(JSON.stringify({ id: "C1" }), { status: 200 });
    }
    if (url.includes("/C1?")) return new Response(JSON.stringify({ status_code: ++polls < 3 ? "IN_PROGRESS" : "FINISHED" }), { status: 200 });
    if (url.endsWith("/media_publish")) return new Response(JSON.stringify({ id: "M1" }), { status: 200 });
    return new Response(JSON.stringify({ permalink: "https://www.instagram.com/reel/M1/" }), { status: 200 });
  }) as typeof fetch;
  let beforeAt = -1;
  const r = await publishReel({ dryRun: false, log, pollMs: 1 }, { caption: "c", videoUrl: "https://v/reel.mp4", beforePublish: () => (beforeAt = calls.length) });
  assert.equal(r.mediaId, "M1");
  assert.equal(polls, 3);
  assert.equal(beforeAt, 4, "marker written after the third poll, right before media_publish");
  assert.deepEqual(calls.map((c) => c.split(" ")[0]), ["POST", "GET", "GET", "GET", "POST", "GET"]);
});

test("instagram reel: a container that ends in ERROR throws before beforePublish ran", async () => {
  IG.userId = "1";
  IG.token = "t";
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if ((init?.method ?? "GET") === "POST") return new Response(JSON.stringify({ id: "C1" }), { status: 200 });
    return new Response(JSON.stringify({ status_code: "ERROR", status: "2207026: video format" }), { status: 200 });
  }) as typeof fetch;
  let before = 0;
  await assert.rejects(publishReel({ dryRun: false, log, pollMs: 1 }, { caption: "c", videoUrl: "https://v", beforePublish: () => before++ }), /ERROR/);
  assert.equal(before, 0);
});

test("threads, dry run: a Reel story posts media_type VIDEO with the video_url and the same text", async () => {
  const out = await crossPostToThreads({ dryRun: true, log, creds: { userId: "123", token: "SECRET" } }, { text: "same text", imageUrl: "https://cdn/card.jpg", videoUrl: "https://cdn/reel.mp4" });
  const all = logs.join("\n");
  assert.ok(out?.permalink);
  assert.match(all, /"media_type":"VIDEO","video_url":"https:\/\/cdn\/reel\.mp4","text":"same text"/);
  assert.ok(!all.includes("image_url"));
  assert.ok(!all.includes("SECRET"));
});

// --- publishStory: reel path and fallback ----------------------------------------------------------------------------

const stand = new URL("../brand/brand.json", import.meta.url).pathname; // any existing file serves as media in a dry run
const baseInput = (id: string) => ({
  postId: id,
  cardPath: stand,
  caption: "caption",
  threadsText: "threads text",
  pending: { id, storyKey: "k", headline: "h", titleTokens: [], hashes: [], clubs: [], caption: "caption" },
  reel: { tag: "report" as const, headline: "H", summary: "S.", photoPath: stand, brand: loadBrand() },
});
const fakeRender = async () => ({ path: stand, coverPath: stand, durationSec: 7.5, bytes: 1000, voiced: false, renderMs: 5 });
const newStore = () => new Store(mkdtempSync(join(tmpdir(), "ftb-reel-")));

test("publishStory: Reel path in a dry run records format reel, uploads reel.mp4 + cover.jpg, hands the video to Threads", async () => {
  let threadsArgs: { videoUrl?: string; imageUrl: string } | undefined;
  const rec = await publishStory(baseInput("20261212-aaaaaa"), {
    dryRun: true,
    store: newStore(),
    log,
    renderReel: fakeRender,
    crossPost: async (_c, i) => {
      threadsArgs = i;
      return { at: "now", id: "T1" };
    },
  });
  const all = logs.join("\n");
  assert.equal(rec.format, "reel");
  assert.match(all, /media upload .*20261212-aaaaaa\/card\.jpg, 20261212-aaaaaa\/reel\.mp4, 20261212-aaaaaa\/cover\.jpg/);
  assert.match(all, /HEAD .*reel\.mp4 .*video\/mp4/);
  assert.match(all, /create-reel-container/);
  assert.ok(!all.includes("create-image-container"));
  assert.match(all, /published 20261212-aaaaaa as reel/);
  assert.match(threadsArgs?.videoUrl ?? "", /20261212-aaaaaa\/reel\.mp4$/);
});

test("publishStory: no reel requested -> image post, format image, Threads gets no video", async () => {
  let videoUrl: string | undefined = "unset";
  const rec = await publishStory({ ...baseInput("20261212-bbbbbb"), reel: undefined }, { dryRun: true, store: newStore(), log, crossPost: async (_c, i) => ((videoUrl = i.videoUrl), undefined) });
  assert.equal(rec.format, "image");
  assert.match(logs.join("\n"), /create-image-container/);
  assert.equal(videoUrl, undefined);
});

test("publishStory fallback: render failure -> image post, warning, nothing lost", async () => {
  const rec = await publishStory(baseInput("20261212-cccccc"), {
    dryRun: true,
    store: newStore(),
    log,
    renderReel: async () => {
      throw new Error("ffmpeg failed: boom");
    },
  });
  const all = logs.join("\n");
  assert.equal(rec.format, "image");
  assert.match(all, /reel: render failed \(ffmpeg failed: boom\); publishing the image post instead/);
  assert.match(all, /create-image-container/);
  assert.ok(!all.includes("reel.mp4"), "no video was uploaded");
});

test("publishStory fallback: Reel container fails before publishing -> image post instead", async () => {
  let reelCalls = 0;
  const rec = await publishStory(baseInput("20261212-dddddd"), {
    dryRun: true,
    store: newStore(),
    log,
    renderReel: fakeRender,
    publishReel: async () => {
      reelCalls++;
      throw new Error("container C1 status ERROR: 2207026");
    },
  });
  assert.equal(reelCalls, 1);
  assert.equal(rec.format, "image");
  assert.match(logs.join("\n"), /reel: failed before publishing \(container C1 status ERROR: 2207026\); publishing the image post instead/);
  assert.match(logs.join("\n"), /create-image-container/);
});

test("publishStory: never double-publishes. An error after media_publish started is rethrown and no image container is created", async () => {
  await assert.rejects(
    publishStory(baseInput("20261212-ffffff"), {
      dryRun: true,
      store: newStore(),
      log,
      renderReel: fakeRender,
      publishReel: async (_ctx, input) => {
        input.beforePublish();
        throw new Error("socket hang up during media_publish");
      },
    }),
    /socket hang up/,
  );
  assert.ok(!logs.join("\n").includes("create-image-container"), "no second post after a publish attempt");
});

test("media repo: reel.mp4 is pruned after one day, cards after MEDIA_KEEP_DAYS", () => {
  const today = new Date(Date.UTC(2026, 11, 13, 12));
  const names = ["20261210-aaaaaa", "20261212-bbbbbb", "20261213-cccccc"];
  assert.deepEqual(staleFolders(names, today, 1), ["20261210-aaaaaa", "20261212-bbbbbb"]);
  assert.deepEqual(staleFolders(names, today), ["20261210-aaaaaa"]);
});

// --- real render (ffmpeg) ----------------------------------------------------------------------------------------------

test("renderReel: real ffmpeg run gives a 7.5 s 1080x1920 MP4 under 8 MB with a 1080x1920 cover", async (t) => {
  try {
    const { runFfmpeg } = await import("../src/render/ffmpeg.js");
    await runFfmpeg(["-version"], 10_000);
  } catch {
    t.skip(`ffmpeg not available (${await ffmpegPath().catch(() => "?")})`);
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "ftb-reel-render-"));
  const photo = join(dir, "photo.jpg");
  await sharp({ create: { width: 1600, height: 1200, channels: 3, background: { r: 40, g: 90, b: 140 } } }).jpeg().toFile(photo);
  mkdirSync(join(dir, "out"));
  const r = await renderReel({ tag: "transfer", headline: "Arsenal agree fee for Zubimendi after long talks", summary: "Fabrizio Romano reports that the clubs have agreed the fee. Personal terms are still to be settled.", highlight: "Zubimendi", photoPath: photo, brand: loadBrand() }, join(dir, "out"), log, "t");
  assert.ok(existsSync(r.path) && statSync(r.path).size === r.bytes && r.bytes < 8 * 1024 * 1024);
  assert.ok(Math.abs(r.durationSec - 7.5) < 0.2, String(r.durationSec));
  assert.equal(r.voiced, false);
  const cover = await sharp(r.coverPath).metadata();
  assert.deepEqual([cover.width, cover.height], [1080, 1920]);
});
