import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { BADGE } from "../src/render/clubBadge.js";
import { crestBadgePng } from "../src/render/clubCrest.js";
import { DEAL_STAGES } from "../src/render/dealStage.js";
import { TC_MAX_SEC, TC_MIN_SEC, TT, buildTransferArgs, sfxEvents, transferScript, transferTimeline, type TcAssets } from "../src/render/transferCard.js";

test("timeline: the flip waits for the voice, never earlier than minFlip, and a too long line is refused", () => {
  const silent = transferTimeline()!;
  assert.equal(silent.flipAt, TT.minFlip);
  assert.ok(silent.total >= TC_MIN_SEC && silent.total <= TC_MAX_SEC);
  const voiced = transferTimeline(4.3)!;
  assert.ok(voiced.flipAt >= TT.voice + 4.3 + 0.3, "the voice line is finished before the card turns");
  assert.ok(Math.abs(voiced.flipEnd - voiced.flipAt - TT.flipDur) < 0.011);
  assert.ok(voiced.flipMid > voiced.flipAt && voiced.flipMid < voiced.flipEnd);
  assert.equal(transferTimeline(30), null);
});

test("script: one line, commas become short pauses, the last chunk has none", () => {
  const chunks = transferScript("Arsenal interested in Galatasaray's superstar winger, Rafa Leão.");
  assert.ok(chunks.length >= 1);
  assert.equal(chunks[chunks.length - 1].pauseMs, 0);
  assert.equal(chunks.map((c) => c.text).join(" ").includes("Rafa Leão"), true);
});

test("sound events follow the choreography in order, for every stage", () => {
  for (const stage of DEAL_STAGES) {
    const ev = sfxEvents(stage, transferTimeline(4)!);
    const t = ev.t;
    const order = ["packDrop", "tear", "land", "stamp", "name", "clubFrom", "clubTo", "stats", "headline", "flipAt", "flipMid", "flipEnd"];
    for (let i = 1; i < order.length; i++) assert.ok(t[order[i]] > t[order[i - 1]], `${stage}: ${order[i]} after ${order[i - 1]}`);
    assert.ok(t.flipEnd < ev.duration);
    assert.equal(ev.meterSteps.length, stage === "packed" ? 5 : DEAL_STAGES.indexOf(stage) + 1);
    assert.ok(ev.glints.every((g) => g < ev.duration));
  }
});

test("filter graph: pack and card groups are tilted with the perspective filter and every input is used once", () => {
  const layer = (name: string) => ({ path: `/x/${name}.png`, x: 0, y: 0, w: 10, h: 10 });
  const a: TcAssets = {
    stage: "hot",
    bg: "/x/bg.png",
    beams: "/x/beams.png",
    aura: layer("aura"),
    packBody: layer("pb"),
    packStrip: layer("ps"),
    packGlarePattern: "/x/glare/%03d.png",
    packGlareFrames: 18,
    card: layer("card"),
    back: layer("back"),
    flash: "/x/flash.png",
    rays: "/x/rays.png",
    shimmerPattern: "/x/sh/%03d.png",
    shimmerFrames: 22,
    backShimmerPattern: "/x/shb/%03d.png",
    fxPattern: "/x/fx/%03d.png",
    fxFrames: 16,
    cutout: layer("cutout"),
    pill: layer("pill"),
    flag: layer("flag"),
    name: layer("name"),
    stamp: layer("stamp"),
    meterBase: layer("mb"),
    meterLit: { 0: layer("l0"), 1: layer("l1"), 2: layer("l2") },
    clubFrom: layer("cf"),
    clubTo: layer("ct"),
    arrowPattern: "/x/arrow/%03d.png",
    statsPattern: "/x/stats/%03d.png",
    plate: layer("plate"),
  };
  const args = buildTransferArgs({ assets: a, tl: transferTimeline(4)!, audio: "/x/mix.wav", out: "/x/out.mp4" });
  const graph = args[args.indexOf("-filter_complex") + 1];
  assert.equal((graph.match(/perspective=/g) ?? []).length, 3, "pack, front and back group");
  assert.ok(graph.includes("sense=destination"));
  // every "-i" input index appears as a source in the graph at most once (an input used twice needs its own -i)
  const inputs = args.filter((x) => x === "-i").length;
  for (let i = 0; i < inputs - 1; i++) assert.ok((graph.match(new RegExp(`\\[${i}:v\\]`, "g")) ?? []).length <= 1, `input ${i} used once`);
  assert.equal(args[args.indexOf("-map") + 1], "[v]");
  assert.ok(args.includes(`${inputs - 1}:a`), "the finished mix is the audio input");
  const silent = buildTransferArgs({ assets: a, tl: transferTimeline()!, audio: null, out: "/x/out.mp4" });
  assert.ok(silent[silent.indexOf("-filter_complex") + 1].includes("anullsrc"));
});

test("crest badge: any crest ends up in the badge box with a transparent margin", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crest-"));
  const src = join(dir, "c.png");
  writeFileSync(src, await sharp({ create: { width: 200, height: 120, channels: 4, background: { r: 200, g: 20, b: 20, alpha: 1 } } }).png().toBuffer());
  const buf = await crestBadgePng(src);
  const meta = await sharp(buf).metadata();
  assert.equal(meta.width, BADGE.w);
  assert.equal(meta.height, BADGE.h);
  const { data } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  assert.equal(data[3], 0, "corner pixel is transparent");
});

test("logo files: keyed out of black (transparent corners, no dark fringe), colours kept, pluggable pack falls back to the generated one", async () => {
  const { logoImage } = await import("../src/render/transferPacksBrand.js");
  for (const kind of ["full", "emblem", "wordmark"] as const) {
    const l = logoImage(kind);
    const { data, info } = await sharp(l.buf).raw().toBuffer({ resolveWithObject: true });
    assert.equal(info.channels, 4);
    assert.equal(data[3], 0, `${kind}: corner is transparent`);
    // every visible pixel is bright: an edge pixel darker than 90 in all channels would be a dark fringe
    let dark = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 40 && Math.max(data[i], data[i + 1], data[i + 2]) < 90) dark++;
    assert.equal(dark, 0, `${kind}: no dark fringe`);
  }
  const { packLayers, PACK_FILES } = await import("../src/render/transferCardPack.js");
  const placeholder = await packLayers({ front: "/nonexistent/pack.png", top: "/nonexistent/pack-top.png" });
  assert.ok(!placeholder.custom, "without pack.png the generated placeholder pack is used");
  assert.equal(placeholder.glare.length, 18);
  const art = await packLayers(PACK_FILES);
  assert.ok(art.custom, "brand/transferpacks/pack.png (the keyed artwork) is used");
  assert.equal(art.glare.length, 18);
});

test("pack artwork: keyed to a clean transparent PNG (transparent corners and background, opaque body, white logo kept)", async () => {
  const { PACK_FILES } = await import("../src/render/transferCardPack.js");
  const { data, info } = await sharp(PACK_FILES.front).raw().toBuffer({ resolveWithObject: true });
  const px = (x: number, y: number) => data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4);
  assert.equal(px(0, 0)[3], 0, "top-left corner transparent");
  assert.equal(px(info.width - 1, info.height - 1)[3], 0, "bottom-right corner transparent");
  assert.equal(px(info.width >> 1, info.height >> 1)[3], 255, "centre opaque");
  // the white of the logo is inside the pack: opaque white pixels exist, and no light fringe: every semi-transparent pixel is dark
  let white = 0;
  let fringe = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 255 && Math.min(data[i], data[i + 1], data[i + 2]) > 235) white++;
    if (data[i + 3] > 0 && data[i + 3] < 255 && Math.max(data[i], data[i + 1], data[i + 2]) > 150) fringe++;
  }
  assert.ok(white > 2000, "the logo's white survives the key");
  assert.ok(fringe < 40, `no white halo on the edge (${fringe} light semi-transparent pixels)`);
});

test("card slots: every live part sits inside the card, the cutout leaves the window only right of the emblem, art files exist", async () => {
  const L = await import("../src/render/transferCardLayers.js");
  const { existsSync } = await import("node:fs");
  const { LOGO_DIR } = await import("../src/render/transferPacksBrand.js");
  for (const f of ["card-front.jpeg", "card-back.jpeg", "pack-src.jpeg", "pack.png"]) assert.ok(existsSync(join(LOGO_DIR, f)), f);
  const inside = (x: number, y: number, w: number, hh: number) => x >= 0 && y >= 0 && x + w <= L.CARD.w && y + hh <= L.CARD.h;
  const S = L.SLOT;
  assert.ok(inside(S.window.x, S.window.y, S.window.w, S.window.h));
  assert.ok(inside(S.stats.x, S.stats.y, S.stats.w, S.stats.h));
  assert.ok(inside(S.name.x, S.name.cy - 25, S.name.w, 50));
  assert.ok(inside(S.fromText.x, S.fromText.cy - 20, S.fromText.w, 40) && inside(S.toText.x, S.toText.cy - 20, S.toText.w, 40));
  assert.ok(inside(S.meter.x, S.meter.y, S.meter.w, 20));
  // the break-out area is right of the emblem (its lower part ends at x 480) and above the window
  assert.ok(S.breakout.x >= 484 && S.breakout.y + S.breakout.h <= S.window.y + 1);
  // layout: card centred on the frame, the card layer (with its glow) fits the tilting group, the headline plate clears the bottom safe zone
  assert.equal(L.CARD.x + L.CARD.w / 2, L.W / 2);
  const { GRP } = await import("../src/render/transferCard.js");
  assert.ok(L.CARD.x - L.GLOW_PAD >= GRP.x && L.CARD.x + L.CARD.w + L.GLOW_PAD <= GRP.x + GRP.w);
  assert.ok(L.CARD.y - L.GLOW_PAD >= GRP.y && L.CARD.y + L.CARD.h + L.GLOW_PAD <= GRP.y + GRP.h);
  const { PLATE } = await import("../src/render/transferCardPack.js");
  assert.ok(L.CARD.y >= L.SAFE.top && PLATE.y + PLATE.h <= L.H - L.SAFE.bottom + 4);
});
