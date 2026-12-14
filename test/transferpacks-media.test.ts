import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Candidate } from "../src/photo/commons.js";
import type { Logger } from "../src/publish/http.js";
import { FB_GRAPH, FB_RUPLOAD, fbCredsFromEnv, publishFacebookReel } from "../src/transferpacks/facebook.js";
import { chooseTiered, clubTerms, isNationalTeamPhoto } from "../src/transferpacks/photo.js";
import { cutoutStyleFromEnv } from "../src/render/cutoutStyle.js";
import { SFX_PYTHON, renderMusic, renderSfx, seedOf } from "../src/render/sfx.js";
import { sfxEvents, transferTimeline } from "../src/render/transferCard.js";
import { DEAL_STAGES } from "../src/render/dealStage.js";

const quiet = (): { log: Logger; lines: string[] } => {
  const lines: string[] = [];
  const push = (m: string) => lines.push(m);
  return { lines, log: { info: push, warn: push, error: push } as Logger };
};

// --- Facebook Page Reels --------------------------------------------------------------------------------------------------

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: URLSearchParams | null;
}
function mockFetch(script: (c: Call, n: number) => unknown): { f: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    const call: Call = { url: String(url), method: init.method ?? "GET", headers: (init.headers ?? {}) as Record<string, string>, body: init.body ? new URLSearchParams(String(init.body)) : null };
    calls.push(call);
    const out = script(call, calls.length) as { status?: number; body: unknown };
    return new Response(JSON.stringify(out.body), { status: out.status ?? 200 });
  }) as unknown as typeof fetch;
  return { f, calls };
}

test("facebook: start, hosted-file upload, poll until ready, finish as PUBLISHED, then the permalink", async () => {
  let polls = 0;
  const { f, calls } = mockFetch((c) => {
    if (c.url === `${FB_GRAPH}/PAGE/video_reels` && c.body?.get("upload_phase") === "start") return { body: { video_id: "V1", upload_url: `${FB_RUPLOAD}/V1` } };
    if (c.url === `${FB_RUPLOAD}/V1`) return { body: { success: true } };
    if (c.url.startsWith(`${FB_GRAPH}/V1?fields=status`)) return { body: { status: polls++ < 1 ? { uploading_phase: { status: "in_progress" }, processing_phase: { status: "not_started" } } : { uploading_phase: { status: "complete" }, processing_phase: { status: "not_started" } } } };
    if (c.url === `${FB_GRAPH}/PAGE/video_reels` && c.body?.get("upload_phase") === "finish") return { body: { success: true } };
    if (c.url.startsWith(`${FB_GRAPH}/V1?fields=permalink_url`)) return { body: { permalink_url: "/reel/V1" } };
    throw new Error(`unexpected ${c.method} ${c.url}`);
  });
  const sleeps: number[] = [];
  const r = await publishFacebookReel("https://cdn.example/p/reel.mp4", "Caption #tag", { dryRun: false, log: quiet().log, creds: { pageId: "PAGE", token: "TOK" }, fetch: f, sleep: async (ms) => void sleeps.push(ms), pollMs: 7 });
  assert.deepEqual(r, { id: "V1", permalink: "https://www.facebook.com/reel/V1" });
  assert.deepEqual(calls.map((c) => c.method + " " + c.url.replace(/\?.*/, "")), [`POST ${FB_GRAPH}/PAGE/video_reels`, `POST ${FB_RUPLOAD}/V1`, `GET ${FB_GRAPH}/V1`, `GET ${FB_GRAPH}/V1`, `POST ${FB_GRAPH}/PAGE/video_reels`, `GET ${FB_GRAPH}/V1`]);
  assert.equal(calls[0].body?.get("access_token"), "TOK");
  assert.equal(calls[1].headers.Authorization, "OAuth TOK");
  assert.equal(calls[1].headers.file_url, "https://cdn.example/p/reel.mp4");
  assert.equal(calls[1].body, null, "hosted-file upload: no bytes are sent");
  assert.deepEqual(sleeps, [7], "one pause while the first poll was not ready");
  const fin = calls[4].body!;
  assert.equal(fin.get("upload_phase"), "finish");
  assert.equal(fin.get("video_id"), "V1");
  assert.equal(fin.get("video_state"), "PUBLISHED");
  assert.equal(fin.get("description"), "Caption #tag");
});

test("facebook: a failed step throws with the Graph error and stops (nothing is published)", async () => {
  const { f, calls } = mockFetch((c, n) => (n === 1 ? { body: { video_id: "V2" } } : { status: 400, body: { error: { code: 190, message: "Invalid OAuth access token" } } }));
  await assert.rejects(publishFacebookReel("https://cdn.example/r.mp4", "c", { dryRun: false, log: quiet().log, creds: { pageId: "P", token: "T" }, fetch: f }), /upload: HTTP 400 code 190: Invalid OAuth/);
  assert.equal(calls.length, 2);
  assert.ok(!calls.some((c) => c.body?.get("upload_phase") === "finish"));
});

test("facebook: processing error is reported, a stuck video times out, a missing permalink does not fail the post", async () => {
  const bad = mockFetch((c) => (c.url.endsWith("video_reels") ? { body: { video_id: "V3" } } : c.url.startsWith(FB_RUPLOAD) ? { body: {} } : { body: { status: { uploading_phase: { status: "complete" }, processing_phase: { status: "error" } } } }));
  await assert.rejects(publishFacebookReel("u", "c", { dryRun: false, log: quiet().log, creds: { pageId: "P", token: "T" }, fetch: bad.f }), /processing failed/);
  const slow = mockFetch((c) => (c.url.endsWith("video_reels") ? { body: { video_id: "V4" } } : c.url.startsWith(FB_RUPLOAD) ? { body: {} } : { body: { status: { uploading_phase: { status: "in_progress" } } } }));
  const sq = quiet();
  await assert.rejects(publishFacebookReel("u", "c", { dryRun: false, log: sq.log, creds: { pageId: "P", token: "T" }, fetch: slow.f, sleep: async () => {}, maxPolls: 3 }), /upload not complete after 3 polls \(last status: .*in_progress/);
  assert.match(sq.lines.join("\n"), /last status payload for V4: .*in_progress/);
  assert.ok(!slow.calls.some((c) => c.body?.get("upload_phase") === "finish"), "never finish an upload that did not complete");
  const q = quiet();
  const nolink = mockFetch((c) => {
    if (c.url.endsWith("video_reels")) return { body: c.body?.get("upload_phase") === "start" ? { video_id: "V5" } : { success: true } };
    if (c.url.startsWith(FB_RUPLOAD)) return { body: {} };
    if (c.url.includes("fields=status")) return { body: { status: { uploading_phase: { status: "complete" }, processing_phase: { status: "complete" } } } };
    return { status: 500, body: { error: { code: 2, message: "temporary" } } };
  });
  const r = await publishFacebookReel("u", "c", { dryRun: false, log: q.log, creds: { pageId: "P", token: "T" }, fetch: nolink.f });
  assert.deepEqual(r, { id: "V5", permalink: undefined });
  assert.match(q.lines.join("\n"), /permalink not available/);
});

test("facebook: a dry run prints the calls, sends nothing and never prints the token; credentials come from TP_FB_* only", async () => {
  const q = quiet();
  const { f, calls } = mockFetch(() => {
    throw new Error("no network in a dry run");
  });
  const r = await publishFacebookReel("https://cdn.example/r.mp4", "Caption", { dryRun: true, log: q.log, creds: { pageId: "P", token: "SECRET" }, fetch: f });
  assert.equal(calls.length, 0);
  assert.equal(r.id, "DRY_RUN");
  const all = q.lines.join("\n");
  assert.match(all, /video_reels upload_phase=start/);
  assert.match(all, /file_url: https:\/\/cdn\.example\/r\.mp4/);
  assert.match(all, /video_state=PUBLISHED/);
  assert.ok(!all.includes("SECRET"));
  assert.equal(fbCredsFromEnv({ TP_FB_PAGE_ID: "1", TP_FB_PAGE_TOKEN: "t" } as NodeJS.ProcessEnv)?.pageId, "1");
  assert.equal(fbCredsFromEnv({ FB_PAGE_ID: "1", FB_PAGE_TOKEN: "t" } as NodeJS.ProcessEnv), null);
});

// --- photo tiers ----------------------------------------------------------------------------------------------------------

const photo = (title: string, year: number, extra: Partial<Candidate> = {}): Candidate => ({ title, pageUrl: `https://c/${title}`, thumbUrl: "", width: 2000, height: 2400, author: "A", license: "CC BY 4.0", description: "", score: 0, year, categories: [], ...extra });

test("photo tiers: club category beats club mention beats newest; national-team photos only when nothing else exists", () => {
  const pool = [
    { cand: photo("Osimhen Nigeria v Guinea.jpg", 2025, { categories: ["Guinea v Nigeria, 8 January 2024"] }), viaClubCategory: false },
    { cand: photo("Osimhen 2019 Lille.jpg", 2019), viaClubCategory: false },
    { cand: photo("Osimhen training.jpg", 2024, { description: "Victor Osimhen at Galatasaray training" }), viaClubCategory: false },
    { cand: photo("Osimhen newest.jpg", 2026), viaClubCategory: false },
    { cand: photo("Osimhen in the yellow shirt.jpg", 2023), viaClubCategory: true },
  ];
  const a = chooseTiered(pool, "Galatasaray", "Nigeria")!;
  assert.equal(a.tier, "club-category");
  assert.equal(a.cand.title, "Osimhen in the yellow shirt.jpg");
  const b = chooseTiered(pool.filter((p) => !p.viaClubCategory), "Galatasaray", "Nigeria")!;
  assert.equal(b.tier, "club-mention");
  const c = chooseTiered(pool.filter((p) => !p.viaClubCategory && !/training/.test(p.cand.title)), "Galatasaray", "Nigeria")!;
  assert.deepEqual([c.tier, c.cand.title], ["recent", "Osimhen newest.jpg"]);
  const d = chooseTiered(pool.filter((p) => /2019|Nigeria v/.test(p.cand.title)), "Galatasaray", "Nigeria")!;
  assert.deepEqual([d.tier, d.cand.title], ["other", "Osimhen 2019 Lille.jpg"], "an old club photo still beats a national-team one");
  const e = chooseTiered(pool.filter((p) => /Nigeria v/.test(p.cand.title)), "Galatasaray", "Nigeria")!;
  assert.equal(e.tier, "national-team");
  assert.equal(chooseTiered([], "Galatasaray"), null);
});

test("photo tiers: national-team detection and club names", () => {
  assert.ok(isNationalTeamPhoto(photo("David Raum Ecuador v Germany 25 June 2026-117.jpg", 2026)));
  assert.ok(isNationalTeamPhoto(photo("x.jpg", 2024, { categories: ["Guinea v Nigeria, 8 January 2024"] })));
  assert.ok(isNationalTeamPhoto(photo("Salah.jpg", 2023, { description: "Egypt national football team" })));
  assert.ok(!isNationalTeamPhoto(photo("Kevin De Bruyne 2025.jpg", 2025, { categories: ["Manchester City F.C. players"] }), "Belgium"));
  assert.ok(clubTerms("Galatasaray SK").includes("galatasaray"));
  assert.ok(!clubTerms("Real Madrid").includes("real"));
});

// --- cutout style, sound ---------------------------------------------------------------------------------------------------

test("cutout style: every card gets the game look unless TP_CUTOUT_STYLE picks another one or says none", () => {
  for (const s of ["duotone", "mono", "natural", "game"]) assert.equal(cutoutStyleFromEnv({ TP_CUTOUT_STYLE: s.toUpperCase() } as NodeJS.ProcessEnv), s);
  assert.equal(cutoutStyleFromEnv({} as NodeJS.ProcessEnv), "game");
  assert.equal(cutoutStyleFromEnv({ TP_CUTOUT_STYLE: "plain" } as NodeJS.ProcessEnv), "game");
  assert.equal(cutoutStyleFromEnv({ TP_CUTOUT_STYLE: "none" } as NodeJS.ProcessEnv), null);
});

test("sound: the seed is stable per post id; the events carry it and the music flag", () => {
  assert.equal(seedOf("20261213-tpabf132"), seedOf("20261213-tpabf132"));
  assert.notEqual(seedOf("a"), seedOf("b"));
  const tl = transferTimeline()!;
  assert.equal(tl.total >= 9 && tl.voiceAt === undefined, true, "no voice: the flip is not pushed back by a spoken line");
  const ev = { ...sfxEvents("hot", tl), seed: seedOf("x"), music: true };
  assert.equal(ev.music, true);
  assert.equal(ev.fadeOut, 0.8);
});

const pythonOk = (() => {
  try {
    execFileSync(SFX_PYTHON, ["-c", "import numpy, scipy"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

test("music: every stage renders, is deterministic per seed, differs per stage and sits 12-22 dB under the effects", { skip: !pythonOk && "python with numpy and scipy not available" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "tp-music-"));
  const tl = transferTimeline()!;
  // peak of a PCM16 or float32 WAV (finds the data chunk: float files carry an extra "fact" chunk)
  const peak = (b: Buffer) => {
    const at = b.indexOf("data") + 8;
    const float = b.readUInt16LE(20) === 3;
    let m = 0;
    for (let i = at; i + 3 < b.length; i += float ? 4 : 2) m = Math.max(m, Math.abs(float ? b.readFloatLE(i) : b.readInt16LE(i) / 32768));
    return m;
  };
  const bytes: Record<string, Buffer> = {};
  for (const stage of DEAL_STAGES) {
    const ev = { ...sfxEvents(stage, tl), seed: 42, music: true };
    const m1 = join(dir, `${stage}-1.wav`);
    await renderMusic(ev, m1);
    bytes[stage] = readFileSync(m1);
    const m2 = join(dir, `${stage}-2.wav`);
    await renderMusic(ev, m2);
    assert.ok(bytes[stage].equals(readFileSync(m2)), `${stage}: same seed, same file`);
  }
  assert.equal(new Set(Object.values(bytes).map((b) => b.length)).size, 1, "all stages as long as the reel");
  assert.equal(new Set(Object.values(bytes).map((b) => b.toString("base64").slice(0, 4000))).size, 5, "five different tracks");
  // level against the effects (sfx.py normalises its peak to -3 dBFS); the music is float32 so read it as such
  const sfxWav = join(dir, "sfx.wav");
  await renderSfx({ ...sfxEvents("hot", tl), seed: 42, music: true }, sfxWav);
  const gap = 20 * Math.log10(peak(readFileSync(sfxWav))) - 20 * Math.log10(peak(bytes.hot));
  assert.ok(gap >= 12 && gap <= 22, `music peak is ${gap.toFixed(1)} dB under the effects peak`);
});

test("photo: the file title must name the player (group shots can show someone else's face)", async () => {
  const { titleNamesPlayer } = await import("../src/transferpacks/photo.js");
  assert.equal(titleNamesPlayer("File:2023 05 06 Final de la Copa del Rey - 52878867076.jpg", "Vinícius Júnior"), false);
  assert.equal(titleNamesPlayer("File:2025 04 26 Final de la Copa del Rey - Vinícius Júnior.jpg", "Vinícius Júnior"), true);
  assert.equal(titleNamesPlayer("File:Vinicius Junior Brazil V Morocco 13 June 2026-94 (cropped).jpg", "Vinícius Júnior"), true);
  assert.equal(titleNamesPlayer("File:Victor Osimhen (LOSC) (cropped).jpg", "Victor Osimhen"), true);
  assert.equal(titleNamesPlayer("File:Ronaldo Junior celebrates.jpg", "Vinícius Júnior"), false);
});
