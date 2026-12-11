// Fetches every feed and prints health + the top-scored stories. No state is read or written.
//   npx tsx scripts/feeds-check.ts [--top 20]
import "../src/config.js";
import { TUNING } from "../src/config.js";
import { FEEDS } from "../src/ingest/feeds.js";
import { filterItems } from "../src/ingest/filter.js";
import { fetchAll } from "../src/ingest/rss.js";
import { selectStories } from "../src/ingest/select.js";

const top = Number(process.argv[process.argv.indexOf("--top") + 1]) || 15;
const now = new Date();
const results = await fetchAll(FEEDS);
for (const r of results) {
  const newest = r.items.map((i) => Date.parse(i.publishedAt)).sort((a, b) => b - a)[0];
  const age = newest ? `${((now.getTime() - newest) / 3_600_000).toFixed(1)}h` : "-";
  console.log(`${r.error ? "FAIL" : "ok  "} ${r.feed.id.padEnd(18)} ${String(r.items.length).padStart(3)} items  newest ${age.padStart(7)}  ${r.ms}ms ${r.error ?? ""}`);
}
const all = results.flatMap((r) => r.items);
const mixed = new Set(FEEDS.filter((f) => f.needsFootballCheck).map((f) => f.id));
const { kept, stats } = filterItems(all, { now, maxAgeHours: TUNING.maxAgeHours, mixedFeeds: mixed });
console.log(`\nitems ${all.length} -> kept ${kept.length}`, stats);
const sel = selectStories(kept, { now, seen: new Set(), published: [], ...TUNING });
console.log(`stories ${sel.ranked.length}, eligible ${sel.eligible.length}\n`);
for (const s of sel.ranked.slice(0, top)) {
  console.log(`${String(s.score).padStart(3)} [${s.tagHint}] ${s.lead.title}  (${s.lead.source}, ${s.items.length} items)`);
  console.log(`      clubs=${s.clubs.join(",")} ${s.reporter ?? ""} | ${s.reasons.join(", ")}`);
}
