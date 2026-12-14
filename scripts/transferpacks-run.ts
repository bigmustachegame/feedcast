// One @transferpacks run (transfer-rumour "pack opening" Reels): feeds -> Gemini (one batched call) -> evidence rules -> Wikipedia / Commons ->
// reel + cover -> Instagram Reel + Threads video -> state/transferpacks.json.
//
//   npx tsx scripts/transferpacks-run.ts --dry-run                 # real feeds, real Gemini (needs GEMINI_API_KEY), nothing sent, state in .dryrun/
//   npx tsx scripts/transferpacks-run.ts --fixture --dry-run --max 3   # 3 recorded items, no model call: renders 3 reels
//   MANUAL_PLAYER="Erling Haaland" MANUAL_TO_CLUB=Galatasaray MANUAL_STAGE=hot MANUAL_FEE_M=180 MANUAL_MONEY_KIND=bid npx tsx scripts/transferpacks-run.ts --dry-run
//                                                                  # manual post: no news discovery (see src/transferpacks/manual.ts; the tp-run.yml dispatch inputs set these)
//   npx tsx scripts/transferpacks-run.ts --commit                  # what tp-run.yml runs: publishes, then commits state/ to main
//
// Without TP_IG_ACCESS_TOKEN and TP_IG_USER_ID the run is ALWAYS a dry run: it renders, writes reel.mp4, cover and caption to the out dir
// (the workflow uploads them as an artifact), records only a dry-run log and commits nothing. Exit codes: 0 ok (also "nothing to post"), 1 error.
// The first import maps TP_IG_* onto the Instagram publisher's config: keep it first.
import "../src/transferpacks/env.js";

import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { GEMINI, REPO_ROOT } from "../src/config.js";
import { consoleLogger } from "../src/publish/http.js";
import { commitState } from "../src/state/commit.js";
import { geminiClassifier } from "../src/transferpacks/classify.js";
import { geminiEditorial } from "../src/transferpacks/editorial.js";
import { fixtureClassify, fixtureItems } from "../src/transferpacks/fixtures.js";
import { parseManual } from "../src/transferpacks/manual.js";
import { parseMaxPosts, runPipeline } from "../src/transferpacks/pipeline.js";
import { STATE_FILE, TpStore } from "../src/transferpacks/state.js";

const has = (n: string) => process.argv.includes(n);
const arg = (n: string) => {
  const i = process.argv.indexOf(n);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main(): Promise<number> {
  const now = new Date(arg("--now") ?? Date.now());
  const haveIg = !!process.env.TP_IG_ACCESS_TOKEN && !!process.env.TP_IG_USER_ID;
  const dryRun = has("--dry-run") || !haveIg;
  const commit = has("--commit") && !dryRun;
  if (!has("--dry-run") && !haveIg) consoleLogger.info("TP_IG_ACCESS_TOKEN / TP_IG_USER_ID not set: DRY RUN (render and artifact only, nothing published, nothing committed)");

  // A dry run keeps its state apart from the repo's (seeded with a copy), so repeating it shows the dedupe.
  const dryRoot = resolve(REPO_ROOT, ".dryrun/transferpacks");
  if (has("--reset-dry")) rmSync(dryRoot, { recursive: true, force: true });
  const stateDir = dryRun ? dryRoot : resolve(REPO_ROOT, "state");
  const seed = resolve(REPO_ROOT, "state", STATE_FILE);
  if (dryRun && !existsSync(resolve(dryRoot, STATE_FILE)) && existsSync(seed)) {
    mkdirSync(dryRoot, { recursive: true });
    cpSync(seed, resolve(dryRoot, STATE_FILE));
  }
  const store = new TpStore(stateDir);
  const outRoot = resolve(arg("--out") ?? resolve(REPO_ROOT, "out/transferpacks"));
  mkdirSync(outRoot, { recursive: true });

  let code = 0;
  try {
    const maxPerRun = parseMaxPosts(arg("--max"));
    const manual = parseManual() ?? undefined;
    const fixture = has("--fixture") ? { items: fixtureItems(now), classify: fixtureClassify } : undefined;
    if (!fixture && !GEMINI.key) consoleLogger.warn("GEMINI_API_KEY not set: nothing can be classified, only the pool is used");
    const summary = await runPipeline({
      store,
      log: consoleLogger,
      now,
      dryRun,
      outRoot,
      maxPerRun,
      fixture,
      manual,
      checkpoint: commit
        ? (why) => {
            store.save();
            commitState(REPO_ROOT, `transferpacks ${why}`);
          }
        : undefined,
      classify: GEMINI.key ? geminiClassifier() : undefined,
      editorial: GEMINI.key && !fixture ? geminiEditorial() : undefined,
    });
    consoleLogger.info(`done: ${summary.note}`);
    for (const p of summary.posted) consoleLogger.info(`  ${p.postId}  ${p.player}  ${p.from} -> ${p.to}  ${p.stage.toUpperCase()}\n    "${p.voiceLine}"\n    ${p.dir}`);
  } catch (err) {
    console.error(`run failed: ${(err as Error).message}`);
    code = 1;
  } finally {
    store.save();
    if (commit) commitState(REPO_ROOT, "transferpacks");
  }
  return code;
}

main().then((c) => process.exit(c));
