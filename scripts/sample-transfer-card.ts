// Design sample for the @transferpacks transfer card: Rafael Leão as a HOT story (video with synthesised sound, contact sheet, pack and
// card-back stills) plus a still for every deal stage (COLD, WARM, HOT, SEALED, PACKED) side by side in stages.png. Not part of the live
// pipeline. All story text is ILLUSTRATIVE; the numbers come from Wikipedia/Wikidata (see notes.txt), the photo from Wikimedia Commons,
// the club crests from Wikimedia (clubCrest.ts).
//   KOKORO_PYTHON=<python with kokoro-onnx + rembg> npx tsx scripts/sample-transfer-card.ts <outDir> [--silent] [--video-only|--stills-only]
// Writes <outDir>/leao-card.mp4 (HOT), sfx-only.wav, card.png, contact-sheet.jpg, pack-still.png, card-back.png, debug-grid.png,
// stages.png, still-<stage>.png, notes.txt, cutout.png.

import { copyFileSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import sharp from "sharp";
import { REPO_ROOT } from "../src/config.js";
import { fetchPlayerFacts } from "../src/data/playerStats.js";
import { downloadPhoto, findPersonPhoto } from "../src/photo/commons.js";
import { consoleLogger } from "../src/publish/http.js";
import { h } from "../src/render/card.js";
import { fetchCrest, type Crest } from "../src/render/clubCrest.js";
import { CUTOUT, ensureCutout } from "../src/render/cutout.js";
import { DEAL_STAGES, STAGE_RULES, type DealStage } from "../src/render/dealStage.js";
import { runFfmpeg } from "../src/render/ffmpeg.js";
import { compositeBackStill, compositePackStill, compositeStill, debugGridPng, renderTransferCard, renderTransferStill, TT, type TransferCardInput } from "../src/render/transferCard.js";
import { CARD, png } from "../src/render/transferCardLayers.js";
import { TRANSFERPACKS } from "../src/render/transferPacksBrand.js";

const args = process.argv.slice(2);
const outArg = args.find((a) => !a.startsWith("--"));
if (!outArg) throw new Error("usage: sample-transfer-card.ts <outDir> [--silent] [--video-only|--stills-only]");
const outDir = resolve(outArg);
const work = resolve(outDir, "work");
mkdirSync(work, { recursive: true });
const doVideo = !args.includes("--stills-only");
const doStills = !args.includes("--video-only");

// Reuse an existing Kokoro model download when this checkout has none (models are never committed).
const kokoroCache = resolve(REPO_ROOT, ".cache/kokoro");
const sharedKokoro = process.env.KOKORO_SHARED_CACHE;
if (!existsSync(kokoroCache) && sharedKokoro && existsSync(sharedKokoro)) {
  mkdirSync(dirname(kokoroCache), { recursive: true });
  symlinkSync(sharedKokoro, kokoroCache);
}

const t0 = Date.now();

// 1. photo: the same Commons lookup the news pipeline uses
const cand = await findPersonPhoto("Rafael Leão");
if (!cand) throw new Error("no Commons photo found");
const credit = await downloadPhoto(cand, resolve(work, "photo.jpg"), "Rafael Leão");
console.log(`photo: ${cand.title} | ${credit.creditLine} | ${credit.pageUrl}`);

// 2. facts: Wikipedia infobox + Wikidata. FROM is always the player's current club per the Wikipedia infobox (here Galatasaray); the
// destination is an illustrative pick for the sample and is marked SAMPLE on the card.
const facts = await fetchPlayerFacts("Rafael Leão");
const fromClub = facts.currentClub ?? facts.allRows[facts.allRows.length - 1].club;
const toClub = "Arsenal";
console.log(`stats: ${facts.career.apps} apps, ${facts.career.goals} goals, age ${facts.age}, ${facts.nationality} (${facts.countryCode}), ${facts.heightCm} cm, current club ${fromClub}`);
const crestDir = resolve(REPO_ROOT, ".cache/crests");
const crests: Record<string, Crest | null> = {
  [fromClub]: await fetchCrest(fromClub, crestDir, consoleLogger),
  [toClub]: await fetchCrest(toClub, crestDir, consoleLogger),
};
const tFacts = Date.now();

// 3. cutout (cached after the first run)
const cut = await ensureCutout(credit.localPath, consoleLogger);
copyFileSync(cut.path, resolve(outDir, "cutout.png"));

// 4. stories (illustrative) per stage: a short headline for the gold plate and the one voice line
const STORIES: Record<DealStage, { headline: string; voiceover: string }> = {
  cold: { headline: "Arsenal talks off", voiceover: `${toClub} have cooled their interest in ${fromClub}'s superstar winger, Rafa Leão.` },
  warm: { headline: "Arsenal monitoring", voiceover: `${toClub} are monitoring ${fromClub}'s superstar winger, Rafa Leão.` },
  hot: { headline: "Arsenal in advanced talks", voiceover: `${toClub} interested in ${fromClub}'s superstar winger, Rafa Leão.` },
  sealed: { headline: "Arsenal agree a deal", voiceover: `${toClub} have agreed a deal with ${fromClub} for superstar winger, Rafa Leão.` },
  packed: { headline: "Arsenal announce Leão", voiceover: `${toClub} announce superstar winger, Rafa Leão, from ${fromClub}.` },
};

const stats = [
  { value: facts.career.apps, label: "MATCHES" },
  { value: facts.career.goals, label: "GOALS" },
  ...(facts.age ? [{ value: facts.age, label: "AGE" }] : []),
  ...(facts.heightCm ? [{ value: facts.heightCm, label: "CM" }] : []),
];
const base = (stage: DealStage): TransferCardInput => ({
  name: "Rafael Leão",
  position: "FWD",
  nationality: facts.nationality,
  countryCode: facts.countryCode,
  from: { name: fromClub, crestPath: crests[fromClub]?.path },
  to: { name: toClub, crestPath: crests[toClub]?.path },
  stage,
  stats,
  ...STORIES[stage],
  voice: !args.includes("--silent"),
  cutoutPath: cut.path,
  brand: TRANSFERPACKS,
});
const tCut = Date.now();

// 5. HOT video + contact sheet
const f1 = (ms: number) => (ms / 1000).toFixed(1);
let result: Awaited<ReturnType<typeof renderTransferCard>> | undefined;
let gridReport: Awaited<ReturnType<typeof debugGridPng>>["report"] = [];
if (doVideo) {
  result = await renderTransferCard(base("hot"), resolve(work, "hot"), consoleLogger);
  copyFileSync(result.path, resolve(outDir, "leao-card.mp4"));
  copyFileSync(result.stillPath, resolve(outDir, "card.png"));
  if (result.sfxOnlyPath) copyFileSync(result.sfxOnlyPath, resolve(outDir, "sfx-only.wav"));
  await sharp(await compositePackStill(result.assets)).toFile(resolve(outDir, "pack-still.png"));
  await sharp(await compositeBackStill(result.assets)).toFile(resolve(outDir, "card-back.png"));
  // the filled card on its own (final state): the card with a little of its glow, 1:1
  const filled = await compositeStill(result.assets);
  await sharp(filled).extract({ left: CARD.x - 24, top: CARD.y - 24, width: CARD.w + 48, height: CARD.h + 48 }).toFile(resolve(outDir, "card-filled.png"));
  // what a phone shows: the whole frame at 360 px wide
  await sharp(filled).resize(360, 640, { kernel: "lanczos3" }).toFile(resolve(outDir, "phone-360.png"));
  const grid = await debugGridPng(result.assets, stats.length);
  await sharp(grid.png).toFile(resolve(outDir, "debug-grid.png"));
  gridReport = grid.report;
  const T = result.timeline;
  const times = [0.9, 1.5, 1.75, 2.45, 3.4, 5.3, T.flipAt + 0.25, T.flipEnd + 0.9];
  const tiles: Buffer[] = [];
  for (const [i, t] of times.entries()) {
    const f = resolve(work, `frame-${i}.png`);
    await runFfmpeg(["-ss", t.toFixed(2), "-i", result.path, "-frames:v", "1", f], 30_000);
    const label = await png(h("div", { display: "flex", width: 405, height: 44, alignItems: "center", paddingLeft: 12, fontFamily: "Figtree", fontWeight: 700, fontSize: 22, letterSpacing: 2, color: "#D4AF37", backgroundColor: "#0A0A0A" }, `${t.toFixed(2)} s`), 405, 44);
    tiles.push(await sharp(f).resize(405, 720).extend({ bottom: 44, background: "#0A0A0A" }).composite([{ input: label, left: 0, top: 720 }]).png().toBuffer());
  }
  const cols = 4;
  const gap = 10;
  const tileH = 764;
  await sharp({ create: { width: cols * 405 + (cols + 1) * gap, height: 2 * tileH + 3 * gap, channels: 3, background: "#1A1A1A" } })
    .composite(tiles.map((input, i) => ({ input, left: gap + (i % cols) * (405 + gap), top: gap + Math.floor(i / cols) * (tileH + gap) })))
    .jpeg({ quality: 88 })
    .toFile(resolve(outDir, "contact-sheet.jpg"));
}

// 6. one still per stage, side by side
const stillMs: Record<string, number> = {};
if (doStills) {
  const stills = await Promise.all(
    DEAL_STAGES.map(async (stage) => {
      const r = await renderTransferStill({ ...base(stage), voice: false }, resolve(work, `still-${stage}`));
      copyFileSync(r.path, resolve(outDir, `still-${stage}.png`));
      stillMs[stage] = r.ms;
      return r.path;
    }),
  );
  const tw = 432;
  const th = 768;
  const g = 14;
  await sharp({ create: { width: 5 * tw + 6 * g, height: th + 2 * g, channels: 3, background: "#151515" } })
    .composite(await Promise.all(stills.map(async (p, i) => ({ input: await sharp(p).resize(tw, th).png().toBuffer(), left: g + i * (tw + g), top: g }))))
    .png()
    .toFile(resolve(outDir, "stages.png"));
}

// 7. notes
const notes = [
  "TRANSFERPACKS CARD SAMPLE: Rafael Leão (design sample for @transferpacks, not wired into the pipeline)",
  "",
  "ILLUSTRATIVE TEXT. Every headline and voice line here (the HOT story and the four stage stills) is invented to show the",
  "design. FROM is the player's current club read from Wikipedia (Galatasaray, per the infobox 'current_club'); the destination (Arsenal)",
  "is an arbitrary illustrative pick and the card says SAMPLE. The deal stage is an input; the writer will pick it from evidence rules.",
  "Do not publish these as news.",
  "",
  "DEAL STAGES (input to the renderer; no percentages anywhere)",
  ...DEAL_STAGES.map((s) => `  ${s.toUpperCase().padEnd(7)} needs: ${STAGE_RULES[s]}`),
  "  Downgrade rule for the writer: if the evidence for a stage is not in the source text, use the stage below it.",
  "",
  "DATA (free sources only; Transfermarkt and other sites whose terms forbid automated extraction are not used)",
  `  Wikipedia infobox "Senior career", MediaWiki API, CC BY-SA: ${facts.source.wikipedia}`,
  `  Wikidata (CC0, birth date, citizenship): ${facts.source.wikidata ?? "n/a"}   read at ${facts.source.fetchedAt}`,
  "  Rows of the infobox as parsed:",
  ...facts.allRows.map((r) => `    ${r.years.padEnd(10)} ${r.club.padEnd(16)} apps ${String(r.apps ?? "-").padStart(4)}  goals ${String(r.goals ?? "-").padStart(3)}${r.loan ? "  (loan)" : ""}`),
  "  Summed rows (all senior club rows):",
  ...facts.career.rows.map((r) => `    + ${r.club} ${r.apps}/${r.goals}`),
  ...facts.career.skipped.map((s) => `    - ${s.row.club} ${s.row.apps}/${s.row.goals} (${s.why})`),
  `  => ${facts.career.apps} matches, ${facts.career.goals} goals (club career, all senior rows incl. Sporting CP B; no national-team games)`,
  `  Current club (FROM): ${fromClub} (Wikipedia infobox current_club)`,
  `  Age ${facts.age} (born ${facts.birthDate}), nationality ${facts.nationality} -> flag "${facts.countryCode}" (flag-icons, MIT), height ${facts.heightCm ?? "n/a"} cm (Wikidata P2048), Wikidata position "${facts.wikidataPosition}" -> shown as FWD`,
  "  Flags: flag-icons package (MIT), SVG rendered with a thin gold border (38x28 on the sub plate). Club crests: see CLUB CREST SOURCES below (the original shield badge, src/render/clubBadge.ts, is only the fallback).",
  "  Assists: not shown (no free, legal source assumed). Loan rule: a loan row is counted once, exact duplicate rows are skipped (no loans for this player).",
  "",
  "PHOTO",
  `  File: ${cand.title}`,
  `  Page: ${credit.pageUrl}`,
  `  Credit line for the caption: ${credit.creditLine}`,
  `  Licence: ${credit.license} (${credit.licenseUrl ?? ""}). CC BY-SA needs attribution (above); the cutout/card is an adaptation, so keep the same licence notice in the caption.`,
  `  Cutout: rembg (${CUTOUT.model}), free offline model cached in .cache/rembg. The shirt in the photo shows the Portugal federation crest and a sponsor mark; the card fades the cutout out above them.`,
  "",
  "CARD DESIGN (front designed for this page; pack and card back are the page owner's own artwork in brand/transferpacks/)",
  "  Front: 936x1248 (3:4, same shape as the owner's card back), centred, y 226-1474. Thick brushed-gold border, amber burst with diagonal stripes, halftone dots, a ghosted emblem and a wash in the FROM club's colour behind the player.",
  "    Cutout: large, anchored to the photo area: it runs off the left, right and bottom (cut by the black name band, no fade) and the hair breaks out over the top edge.",
  "    Type sizes: stage badge 104 px, position 46 px, given name 46 px, SURNAME up to 164 px (150 with an accent, shrunk to fit), club names ~42 px, stats numbers 84 px with 22 px labels, meter cells 160x36 with 30 px labels. No headline plate (the voice carries the story).",
  "    Stage colour: badge, light in the photo area, glow/flames outside the card, meter. Stage effects are outside/behind the card. Front light sweep is faint (50 %).",
  "  Card back: card-back.jpeg as it is (logo + TRANSFERPACKS), only a faint light sweep on top.",
  "  Pack: pack-src.jpeg (white background) keyed to pack.png by scripts/make-transferpacks-pack.ts (flood fill from the border, edge pixels un-mixed from white, crimp kept). Tears at 15.5 % of its height, just under the top corner marks.",
  "  Right safe zone: the card is 936 px wide and centred, so its right edge (x 1008) sits over the Instagram button column; the stats and club text stay left of x 930.",
  "",
  "CLUB CREST SOURCES (the real crests, used at the page owner's decision; crests are trademarks. Fetched with src/render/clubCrest.ts, cached in .cache/crests)",
  ...Object.entries(crests).flatMap(([club, c]) =>
    c
      ? [`  ${club}: ${c.source.file}  [${c.source.via}]`, `    file page: ${c.source.pageUrl}`, `    licence as stated by Wikimedia: ${c.source.license}`, `    Wikidata item: ${c.source.wikidata}${c.source.article ? `   article: ${c.source.article}` : ""}`]
      : [`  ${club}: no crest found, the original shield badge is used`],
  ),
  "",
  "ALIGNMENT CHECK (debug-grid.png): measured ink centre vs the axis each block should sit on, in px (+ = right of the axis)",
  ...gridReport.map((c) => `  ${c.name.padEnd(18)} axis x=${c.axis.toFixed(1)}  ink centre x=${c.center.toFixed(1)}  deviation ${(c.center - c.axis).toFixed(1)}`),
  "",
  `VOICE (Kokoro af_heart via src/render/voice.ts): one line, said once the card is revealed (starts ${TT.voice} s); no headline read-out, no follow line`,
  `  ${result?.voiced ? result.spokenText : "(silent or video not rendered)"}`,
  "",
  "SOUND (all synthesised in code: src/render/sfx.py with numpy + scipy, no samples, no third-party audio, nothing to license)",
  "  bed drone, pack-drop thud, riser (swept noise + rising tone + foil crinkle), foil tear (band-passed crackle), reveal impact (50 Hz sub boom, transient, reverb tail),",
  "  card whoosh + landing, holo chime run + sparkle sweep, stage-flavoured stamp (COLD icy crackle, WARM warm whoosh, HOT short heat whoosh + low thump, SEALED metal clank, PACKED celebration),",
  "  meter ticks, FROM/TO slams, arrow blips, counter ticks + bell, flip whoosh, closing chord and gold chime. Voice ducks the effects (side-chain).",
  ...(result?.loudness ? [`  mix measured before normalising: ${result.loudness.integrated.toFixed(1)} LUFS, true peak ${result.loudness.truePeak.toFixed(1)} dBTP, range ${result.loudness.range.toFixed(1)} LU; two-pass loudnorm to -14 LUFS / -1.5 dBTP; sfx-only.wav is the effects alone at the same target`] : []),
  "",
  "RENDER TIME (Apple laptop, this run)",
  `  facts + photo lookup ${f1(tFacts - t0)} s (network), cutout ${cut.cached ? "cached" : f1(cut.ms) + " s (first time for this photo; cached afterwards)"}`,
  ...(result ? [`  HOT video render ${f1(result.timings.total)} s = layers ${f1(result.timings.layers)} s || audio ${f1(result.timings.audio)} s (parallel; voice ${f1(result.timings.voice)} s of it) then ffmpeg ${f1(result.timings.ffmpeg)} s (voice+sfx synthesis+mix ${f1(result.timings.audio)} s, runs in parallel with the layers); clip ${result.durationSec.toFixed(1)} s, ${(result.bytes / 1024 / 1024).toFixed(1)} MB, 1080x1920 @30 fps`] : []),
  ...(Object.keys(stillMs).length ? [`  stills (layers + composite, no ffmpeg, run in parallel): ${Object.entries(stillMs).map(([k, v]) => `${k} ${f1(v)} s`).join(", ")}`] : []),
  `  total script time ${f1(Date.now() - t0)} s (cutout ${f1(tCut - tFacts)} s, Wikipedia calls included)`,
  "",
  "SUGGESTED CAPTION (illustrative, HOT)",
  `  ${STORIES.hot.headline}. ${facts.career.apps} club games, ${facts.career.goals} goals.`,
  `  ${credit.creditLine}. Stats: Wikipedia/Wikidata.`,
  "",
].join("\n");
writeFileSync(resolve(outDir, "notes.txt"), notes);
console.log(notes);
