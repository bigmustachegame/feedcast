// Review sheet for the cutout looks: one player, the same card in every TP_CUTOUT_STYLE (duotone, mono, natural, game) side by side.
//   npx tsx scripts/tp-cutout-styles.ts "Victor Osimhen" "Manchester United" warm out/styles-osimhen.png
// Photo (tiered, club kit first), cutout, club colours and card are the ones the pipeline uses; only the look differs.
import "../src/transferpacks/env.js";

import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import sharp from "sharp";
import { REPO_ROOT } from "../src/config.js";
import { fetchPlayerFacts } from "../src/data/playerStats.js";
import { consoleLogger } from "../src/publish/http.js";
import { fetchCrest } from "../src/render/clubCrest.js";
import { CUTOUT_STYLES, STYLED_ZOOM, styleCutout } from "../src/render/cutoutStyle.js";
import { STAGE_THEMES, type DealStage } from "../src/render/dealStage.js";
import { svgPng } from "../src/render/transferCardLayers.js";
import { renderTransferStill } from "../src/render/transferCard.js";
import { TRANSFERPACKS } from "../src/render/transferPacksBrand.js";
import { canonicalClub } from "../src/transferpacks/classify.js";
import { clubColors } from "../src/transferpacks/clubColors.js";
import { findPlayerPage, pickPhotoAndCutout, positionGroup } from "../src/transferpacks/resolve.js";

async function main() {
  const [name, toClub, stage = "warm", outFile = "styles.png"] = process.argv.slice(2);
  if (!name || !toClub) throw new Error('usage: tp-cutout-styles.ts "<player>" "<to club>" [stage] [out.png]');
  const log = consoleLogger;
  const work = resolve(dirname(resolve(outFile)), `.styles-${name.replace(/\W+/g, "-").toLowerCase()}`);
  mkdirSync(work, { recursive: true });
  const page = await findPlayerPage(name);
  if (!page) throw new Error(`no Wikipedia page for ${name}`);
  const facts = await fetchPlayerFacts(page.title);
  const from = canonicalClub(facts.currentClub ?? "");
  const to = canonicalClub(toClub);
  const { found, photo, cut } = await pickPhotoAndCutout([page.title.replace(/\s*\(.*\)$/, "")], from, facts.nationality, work, name, log);
  log.info(`photo: tier ${found.tierNo} ${found.tier} (${found.why}): ${found.cand.title} [${found.cand.year}] ${JSON.stringify(found.counts)}`);
  const crestDir = resolve(REPO_ROOT, ".cache/crests");
  const [fromCrest, toCrest] = await Promise.all([fetchCrest(from, crestDir, log), fetchCrest(to, crestDir, log)]);
  const colors = await clubColors(to, toCrest);
  log.info(`club colours of ${to}: ${colors.dark} / ${colors.light} (${colors.via})`);
  const st = stage as DealStage;
  const f = facts;
  const base = {
    name: page.title.replace(/\s*\(.*\)$/, ""),
    position: positionGroup(page.infoPosition) ?? "FWD",
    nationality: f.nationality,
    countryCode: f.countryCode,
    from: { name: from, crestPath: fromCrest?.path },
    to: { name: to, crestPath: toCrest?.path },
    stage: st,
    stats: [{ value: f.career.apps, label: "MATCHES" }, { value: f.career.goals, label: "GOALS" }, ...(f.age ? [{ value: f.age, label: "AGE" }] : []), ...(f.heightCm ? [{ value: f.heightCm, label: "CM" }] : [])],
    headline: "TRANSFER WATCH",
    brand: TRANSFERPACKS,
  };
  const cells: Buffer[] = [];
  for (const style of CUTOUT_STYLES) {
    const styled = await styleCutout(cut.path, style, colors, STAGE_THEMES[st].main, log);
    const dir = join(work, style);
    const still = await renderTransferStill({ ...base, cutoutPath: styled.path, cutoutZoom: STYLED_ZOOM } as never, dir);
    const label = svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="540" height="64"><rect width="540" height="64" fill="#0A0A0A"/><text x="270" y="44" font-family="Figtree" font-weight="800" font-size="36" fill="#F0A800" text-anchor="middle">${style.toUpperCase()}</text></svg>`);
    const card = await sharp(still.path).extract({ left: 40, top: 200, width: 1000, height: 1300 }).resize({ width: 540 }).png().toBuffer();
    cells.push(await sharp({ create: { width: 540, height: 64 + (await sharp(card).metadata()).height!, channels: 4, background: "#0A0A0A" } }).composite([{ input: label, left: 0, top: 0 }, { input: card, left: 0, top: 64 }]).png().toBuffer());
  }
  const h = (await sharp(cells[0]).metadata()).height!;
  await sharp({ create: { width: 540 * cells.length, height: h, channels: 4, background: "#0A0A0A" } })
    .composite(cells.map((input, i) => ({ input, left: i * 540, top: 0 })))
    .png()
    .toFile(resolve(outFile));
  log.info(`wrote ${resolve(outFile)}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
