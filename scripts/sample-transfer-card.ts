// Design sample for the @transferpacks transfer card: Rafael Leão as a HOT story (video + contact sheet) plus a still for every deal
// stage (COLD, WARM, HOT, SEALED, PACKED) side by side in stages.png. Not part of the live pipeline. All story text is ILLUSTRATIVE;
// the numbers come from Wikipedia/Wikidata (see notes.txt), the photo from Wikimedia Commons.
//   KOKORO_PYTHON=<python with kokoro-onnx + rembg> npx tsx scripts/sample-transfer-card.ts <outDir> [--silent] [--video-only|--stills-only]
// Writes <outDir>/leao-card.mp4 (HOT), card.png, contact-sheet.jpg, stages.png, still-<stage>.png, notes.txt, cutout.png.

import { copyFileSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import sharp from "sharp";
import { REPO_ROOT } from "../src/config.js";
import { fetchPlayerFacts } from "../src/data/playerStats.js";
import { downloadPhoto, findPersonPhoto } from "../src/photo/commons.js";
import { consoleLogger } from "../src/publish/http.js";
import { h } from "../src/render/card.js";
import { CUTOUT, ensureCutout } from "../src/render/cutout.js";
import { DEAL_STAGES, STAGE_RULES, type DealStage } from "../src/render/dealStage.js";
import { runFfmpeg } from "../src/render/ffmpeg.js";
import { debugGridPng, renderTransferCard, renderTransferStill, type TransferCardInput } from "../src/render/transferCard.js";
import { png } from "../src/render/transferCardLayers.js";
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
const tFacts = Date.now();

// 3. cutout (cached after the first run)
const cut = await ensureCutout(credit.localPath, consoleLogger);
copyFileSync(cut.path, resolve(outDir, "cutout.png"));

// 4. stories (illustrative) per stage
const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
/** 0-999 in words, so the voice never has to guess how to read a number. */
function words(n: number): string {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? ` ${ONES[n % 10]}` : "");
  return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` and ${words(n % 100)}` : ""}`;
}
const career = `The Portugal international is ${words(facts.age ?? 27)}, with ${words(facts.career.goals)} goals in ${words(facts.career.apps)} club games.`;

const STORIES: Record<DealStage, { headline: string; summary: string; voiceover: string }> = {
  cold: {
    headline: `${toClub} talks off for Rafael Leão`,
    summary: `Talks have cooled and Leão stays at ${fromClub} for now.`,
    voiceover: `${toClub} have cooled their interest in Rafael Leão. ${career} He stays at ${fromClub} for now.`,
  },
  warm: {
    headline: `${toClub} monitor Rafael Leão`,
    summary: `${toClub} are tracking the Portugal winger. First contact only.`,
    voiceover: `${toClub} are monitoring Rafael Leão, the ${fromClub} winger. ${career} Only first contact so far.`,
  },
  hot: {
    headline: `${toClub} in advanced talks for Rafael Leão`,
    summary: `${toClub} are in advanced talks with ${fromClub}. Personal terms are next.`,
    voiceover: `${toClub} are in advanced talks for Rafael Leão, the ${fromClub} winger. ${career} Personal terms are next.`,
  },
  sealed: {
    headline: `${toClub} agree deal for Rafael Leão`,
    summary: `The clubs have agreed a deal. Leão's medical is pending.`,
    voiceover: `${toClub} and ${fromClub} have agreed a deal for Rafael Leão. ${career} The medical is next.`,
  },
  packed: {
    headline: `${toClub} announce Rafael Leão`,
    summary: `Official: ${toClub} have signed the Portugal winger from ${fromClub}.`,
    voiceover: `${toClub} have announced Rafael Leão, from ${fromClub}. ${career} The deal is done.`,
  },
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
  from: { name: fromClub },
  to: { name: toClub },
  stage,
  stats,
  ...STORIES[stage],
  voice: !args.includes("--silent"),
  cutoutPath: cut.path,
  brand: TRANSFERPACKS,
  sampleMark: true,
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
  const grid = await debugGridPng(result.assets, stats.length);
  await sharp(grid.png).toFile(resolve(outDir, "debug-grid.png"));
  gridReport = grid.report;
  const T = result.timeline;
  const times = [0.45, 0.95, 1.2, 1.7, 2.6, 3.5, 5.0, Math.min(T.endStart - 0.3, T.summaryAt + 1.2)];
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
  "ILLUSTRATIVE TEXT. Every headline, summary and voiceover here (the HOT story and the four stage stills) is invented to show the",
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
  "  Club badges: original shields (club colours + short code from src/render/clubBadge.ts), no crest images. Flags: flag-icons package (MIT), SVG rendered with a thin gold border.",
  "  Assists: not shown (no free, legal source assumed). Loan rule: a loan row is counted once, exact duplicate rows are skipped (no loans for this player).",
  "",
  "PHOTO",
  `  File: ${cand.title}`,
  `  Page: ${credit.pageUrl}`,
  `  Credit line for the caption: ${credit.creditLine}`,
  `  Licence: ${credit.license} (${credit.licenseUrl ?? ""}). CC BY-SA needs attribution (above); the cutout/card is an adaptation, so keep the same licence notice in the caption.`,
  `  Cutout: rembg (${CUTOUT.model}), free offline model cached in .cache/rembg. The shirt in the photo shows the Portugal federation crest and a sponsor mark; the card fades the cutout out above them.`,
  "",
  "ALIGNMENT CHECK (debug-grid.png): measured ink centre vs the axis each block should sit on, in px (+ = right of the axis)",
  ...gridReport.map((c) => `  ${c.name.padEnd(18)} axis x=${c.axis.toFixed(1)}  ink centre x=${c.center.toFixed(1)}  deviation ${(c.center - c.axis).toFixed(1)}`),
  "",
  "VOICE (Kokoro af_heart, existing src/render/voice.ts; end line 'Follow Transfer Packs for more.')",
  `  ${result?.voiced ? result.spokenText : "(silent or video not rendered)"}`,
  "",
  "RENDER TIME (Apple laptop, this run)",
  `  facts + photo lookup ${f1(tFacts - t0)} s (network), cutout ${cut.cached ? "cached" : f1(cut.ms) + " s (first time for this photo; cached afterwards)"}`,
  ...(result ? [`  HOT video render ${f1(result.timings.total)} s = layers ${f1(result.timings.layers)} s || voice ${f1(result.timings.voice)} s (parallel) then ffmpeg ${f1(result.timings.ffmpeg)} s; clip ${result.durationSec.toFixed(1)} s, ${(result.bytes / 1024 / 1024).toFixed(1)} MB, 1080x1920 @30 fps`] : []),
  ...(Object.keys(stillMs).length ? [`  stills (layers + composite, no ffmpeg, run in parallel): ${Object.entries(stillMs).map(([k, v]) => `${k} ${f1(v)} s`).join(", ")}`] : []),
  `  total script time ${f1(Date.now() - t0)} s (cutout ${f1(tCut - tFacts)} s, Wikipedia calls included)`,
  "",
  "SUGGESTED CAPTION (illustrative, HOT)",
  `  ${STORIES.hot.headline}. ${facts.career.apps} club games, ${facts.career.goals} goals. Personal terms are next.`,
  `  ${credit.creditLine}. Stats: Wikipedia/Wikidata.`,
  "",
].join("\n");
writeFileSync(resolve(outDir, "notes.txt"), notes);
console.log(notes);
