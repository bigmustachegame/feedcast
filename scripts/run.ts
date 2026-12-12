// One pipeline run: feeds -> filter -> cluster/score -> dedupe -> write (LLM) -> photo -> render -> publish -> state.
//
//   npx tsx scripts/run.ts --dry-run --mock-llm     # real feeds + real Wikimedia, Instagram calls printed not sent, state in .dryrun/
//   npx tsx scripts/run.ts --dry-run                # same with the real LLM (needs GEMINI_API_KEY or CF_*)
//   npx tsx scripts/run.ts --commit                 # what the GitHub workflow runs: publishes, then commits state/ to main
//
// Flags: --reset-dry (forget dry-run state), --max N (stories this run), --min-score N, --no-photos
// Exit codes: 0 ok (including "nothing newsworthy"), 1 error.

import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { REPO_ROOT, TUNING } from "../src/config.js";
import { CLUBS } from "../src/data/lexicon.js";
import { FEEDS } from "../src/ingest/feeds.js";
import { filterItems } from "../src/ingest/filter.js";
import { fetchAll } from "../src/ingest/rss.js";
import { canPick, selectStories } from "../src/ingest/select.js";
import { findClubs } from "../src/ingest/score.js";
import { choosePhoto } from "../src/photo/pick.js";
import { loadBrand, renderCard } from "../src/render/card.js";
import { consoleLogger } from "../src/publish/http.js";
import { publishStory, reconcileInflight } from "../src/publish/publishStory.js";
import { commitState } from "../src/state/commit.js";
import { Store } from "../src/state/store.js";
import type { PhotoCredit, PublishedStory, Story } from "../src/types.js";
import { fold, sigTokens, utcDate } from "../src/util/text.js";
import { buildCaption, sourceLine } from "../src/write/caption.js";
import { mockProvider } from "../src/write/mock.js";
import { fileProvider } from "../src/write/fileProvider.js";
import { configuredProviders, type Provider } from "../src/write/providers.js";
import { writeCard, WriteError } from "../src/write/writer.js";

const has = (name: string) => process.argv.includes(name);
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const log = (m: string) => console.log(m);
/** Surname of the verified subject person ("De Bruyne" from "Kevin De Bruyne"), when the headline carries it: set in the accent color. */
const headlineSubject = (headline: string, person: string | null) => {
  const parts = person?.split(/\s+/).filter(Boolean) ?? [];
  const particle = parts.length > 1 && /^(de|van|von|da|di|dos|el|al|le|la|ter|ten)$/i.test(parts[0]);
  const surname = parts.length > 1 && !particle ? parts.slice(1).join(" ") : parts.join(" ");
  return surname && fold(headline).includes(fold(parts[parts.length - 1])) ? surname : undefined;
};

async function main(): Promise<number> {
  const dryRun = has("--dry-run");
  const mock = has("--mock-llm");
  const commit = has("--commit") && !dryRun;
  const now = new Date();
  const tuning = {
    ...TUNING,
    maxPerRun: Number(arg("--max") ?? TUNING.maxPerRun),
    minScore: Number(arg("--min-score") ?? TUNING.minScore),
  };

  // Dry runs keep their state apart from the repo's state/ (seeded with a copy), so a second dry run shows dedupe.
  const dryRoot = resolve(REPO_ROOT, ".dryrun");
  if (has("--reset-dry")) rmSync(dryRoot, { recursive: true, force: true });
  const stateDir = dryRun ? resolve(dryRoot, "state") : resolve(REPO_ROOT, "state");
  if (dryRun && !existsSync(stateDir) && existsSync(resolve(REPO_ROOT, "state"))) cpSync(resolve(REPO_ROOT, "state"), stateDir, { recursive: true });
  const store = new Store(stateDir);
  const outRoot = resolve(REPO_ROOT, "out");
  mkdirSync(outRoot, { recursive: true });
  const brand = loadBrand();
  const published: PublishedStory[] = [];
  let failed = false;

  try {
    // 0. A previous run may have died between "container created" and "recorded".
    const stuck = store.inflight();
    if (stuck) await reconcileInflight(stuck, { dryRun, store });

    // 1. Ingest.
    const results = await fetchAll(FEEDS);
    for (const r of results) if (r.error) console.warn(`feed ${r.feed.id} failed: ${r.error}`);
    const okFeeds = results.filter((r) => !r.error).length;
    log(`feeds: ${okFeeds}/${results.length} ok, ${results.reduce((n, r) => n + r.items.length, 0)} items`);
    if (okFeeds === 0) throw new Error("no feed could be fetched");

    // 2. Filter (betting, junk, stale), cluster, score, dedupe.
    const mixed = new Set(FEEDS.filter((f) => f.needsFootballCheck).map((f) => f.id));
    const { kept, stats } = filterItems(
      results.flatMap((r) => r.items),
      { now, maxAgeHours: tuning.maxAgeHours, mixedFeeds: mixed },
    );
    log(`filter: kept ${stats.kept} (dropped: betting ${stats.betting}, junk ${stats.junk}, older than ${tuning.maxAgeHours}h ${stats.old}, not football ${stats.notFootball})`);
    const sel = selectStories(kept, { now, seen: new Set(Object.keys(store.seen())), published: store.published(), ...tuning });
    log(`stories: ${sel.ranked.length} clusters, ${sel.eligible.length} eligible (score >= ${tuning.minScore}), posted today ${tuning.maxPerDay - sel.remainingToday}/${tuning.maxPerDay}, this run may publish ${sel.limit}`);
    for (const d of sel.dropped.filter((d) => d.why.startsWith("same story") || d.why === "already seen").slice(0, 5)) log(`  dedupe: "${d.story.lead.title.slice(0, 70)}" -> ${d.why}`);
    if (sel.limit === 0) {
      log("daily cap reached, nothing to do");
      return 0;
    }
    if (!sel.eligible.length) {
      log("nothing newsworthy this run");
      return 0;
    }

    // 3. Write, illustrate, render, publish. Walk the queue until the run limit is met.
    const picked: Story[] = [];
    const maxAttempts = sel.limit * 3 + 1;
    let attempts = 0;
    let technicalFailures = 0;
    for (const story of sel.eligible) {
      if (picked.length >= sel.limit || attempts >= maxAttempts || technicalFailures >= 2) break;
      const gate = canPick(story, picked, tuning);
      if (!gate.ok) {
        log(`skip "${story.lead.title.slice(0, 60)}": ${gate.why}`);
        continue;
      }
      attempts++;
      const hashes = story.items.map((i) => i.id);
      log(`\n== [${story.score}] ${story.lead.title}\n   ${story.lead.source} | ${story.items.length} item(s) | ${story.reasons.join(", ")}`);

      const llmDir = arg("--llm-dir");
      const providers: Provider[] = llmDir ? [fileProvider(story, llmDir)] : mock ? [mockProvider(story)] : configuredProviders();
      let w;
      try {
        w = await writeCard(story, providers, { log, mock });
      } catch (err) {
        const we = err as WriteError;
        log(`   write failed: ${we.message}`);
        if (we.transient) {
          if (!mock && !llmDir) technicalFailures++; // mock-llm skipping English stories is not a provider outage
        } else store.markSeen(hashes, now); // judged and rejected: do not ask again
        continue;
      }
      technicalFailures = 0;
      const card = w.card;
      log(`   [${w.provider}] ${card.tag} | ${card.headline}\n   ${card.summary}`);

      const postId = `${utcDate(now).replaceAll("-", "")}-${story.key.slice(0, 6)}`;
      const outDir = resolve(outRoot, postId);
      mkdirSync(outDir, { recursive: true });
      const photo: PhotoCredit | undefined = has("--no-photos") ? undefined : await choosePhoto(card, story, outDir, log);

      const clubId = findClubs(`${card.subjectClub ?? ""} ${story.lead.title}`)[0] ?? story.clubs[0];
      const club = CLUBS.find((c) => c.id === clubId);
      const jpg = await renderCard({
        tag: card.tag,
        headline: card.headline,
        summary: card.summary,
        sourceLine: sourceLine(story),
        photoPath: photo?.localPath,
        photoCredit: photo?.creditLine,
        club,
        highlight: headlineSubject(card.headline, card.subjectPerson),
        brand,
      });
      const cardPath = resolve(outDir, "card.jpg");
      writeFileSync(cardPath, jpg);
      const caption = buildCaption(card, story, photo);
      writeFileSync(resolve(outDir, "post.json"), JSON.stringify({ postId, card, caption, provider: w.provider, photo, story: { score: story.score, reasons: story.reasons, items: story.items } }, null, 2));
      log(`   card: ${cardPath} (${(jpg.length / 1024).toFixed(0)} KB)`);

      try {
        const rec = await publishStory(
          {
            postId,
            cardPath,
            caption,
            pending: {
              id: postId,
              storyKey: story.key,
              headline: card.headline,
              titleTokens: story.items.slice(0, 8).map((i) => sigTokens(i.title)),
              hashes,
              clubs: story.clubs,
              caption,
              photo: photo ? { author: photo.author, license: photo.license, pageUrl: photo.pageUrl } : undefined,
            },
          },
          { dryRun, store, log: consoleLogger },
        );
        if (dryRun) store.appendPublished(rec);
        store.markSeen(hashes, now);
        published.push(rec);
        picked.push(story);
      } catch (err) {
        failed = true;
        console.error(`   publish failed for ${postId}: ${(err as Error).message}`);
        // Publishing problems (token, quota, media host) hit every story alike: stop instead of burning LLM calls.
        break;
      }
    }
    log(`\ndone: ${published.length} story(ies) ${dryRun ? "prepared (dry-run)" : "published"}`);
    return failed ? 1 : 0;
  } finally {
    // Also runs on failure, so an inflight marker or a published record always reaches the repo.
    if (commit) commitState(REPO_ROOT, published.length ? `publish ${published.map((p) => p.id).join(", ")}` : "housekeeping");
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(`run failed: ${(err as Error).message}`);
    process.exit(1);
  },
);
