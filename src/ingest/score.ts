import { BIG_PUBLISHERS, CLUBS, NATIONS, NOTABLE_PEOPLE, REPORTERS, SCORE_RULES } from "../data/lexicon.js";
import type { RawItem, Story, TagKind } from "../types.js";
import { fold, sha } from "../util/text.js";

const clubRes = CLUBS.map((c) => ({
  club: c,
  // Long aliases may carry suffixes (Liverpool's, Madridista), short ones need a hard word boundary.
  res: c.aliases.map((a) => new RegExp(`\\b${a.replace(/[-.]/g, "[- .]?")}${a.length >= 7 ? "" : "\\b"}`)),
}));

/** Canonical club ids in order of first appearance in `text`. */
export function findClubs(text: string): string[] {
  const f = fold(text);
  const hits: { id: string; at: number }[] = [];
  for (const { club, res } of clubRes) {
    const at = Math.min(...res.map((re) => re.exec(f)?.index ?? Infinity));
    if (at !== Infinity) hits.push({ id: club.id, at });
  }
  return hits.sort((a, b) => a.at - b.at).map((h) => h.id);
}

export function findReporter(text: string): string | undefined {
  const f = fold(text);
  return REPORTERS.find((r) => f.includes(fold(r)));
}

const TAG_RANK: TagKind[] = ["official", "transfer", "injury", "report", "match", "news"];

function feeMillions(f: string): number {
  let best = 0;
  for (const m of f.matchAll(/(\d+(?:[.,]\d+)?)\s?(m|mn|million|milyon|mil)\b/g)) best = Math.max(best, Number(m[1].replace(",", ".")));
  return best;
}

export interface ScoreOpts {
  now: Date;
  /** Weight for corroboration: extra distinct publishers reporting the same story. */
  corroboration?: number;
}

export function scoreStory(items: RawItem[], opts: ScoreOpts): Story {
  const text = items.map((i) => `${i.title}. ${i.summary}`).join(" \n ");
  const f = fold(text);
  let score = 0;
  const reasons: string[] = [];
  const add = (pts: number, why: string) => {
    if (!pts) return;
    score += pts;
    reasons.push(`${why} ${pts > 0 ? "+" : ""}${pts}`);
  };

  // Keyword rules are scored per item and the best single item counts, so words from unrelated items of a
  // loosely matching cluster (a Sky live blog next to a quote story) cannot add up to a fake "deal".
  let best = { pts: -1, hits: [] as { label: string; points: number; tag?: TagKind }[] };
  for (const it of items) {
    const itf = fold(`${it.title}. ${it.summary}`);
    const hits = SCORE_RULES.filter((r) => r.re.test(itf));
    const pts = hits.reduce((n, r) => n + r.points, 0);
    if (pts > best.pts) best = { pts, hits };
  }
  const tags = new Set<TagKind>();
  for (const r of best.hits) {
    add(r.points, r.label);
    if (r.tag) tags.add(r.tag);
  }

  // Stories with no transfer/injury/result/coach signal must earn their place with club, freshness and corroboration.
  if (!best.hits.some((h) => h.label !== "confirmation words" && h.label !== "big competition")) add(-15, "no news signal");

  // The page is transfer-led: a bare match report ranks below a comparable transfer or injury story.
  if (tags.size && [...tags].every((t) => t === "match")) add(-8, "match report");

  const leadTitleClubs = findClubs(items[0].title);
  const clubs = [...new Set([...leadTitleClubs, ...findClubs(text)])];
  const clubDefs = clubs.map((id) => CLUBS.find((c) => c.id === id)!);
  if (clubDefs.some((c) => c.tier === "elite")) add(16, "elite club");
  else if (clubDefs.some((c) => c.tier === "major")) add(8, "major club");
  if (clubDefs.filter((c) => c.tier !== "other").length >= 2) add(4, "two big clubs");
  if (NATIONS.some((n) => new RegExp(`\\b${n}\\b`).test(f))) add(4, "national team");
  if (NOTABLE_PEOPLE.some((p) => new RegExp(`\\b${p.replace(/[-.]/g, "[- .]?")}\\b`).test(f))) add(12, "star name");

  const fee = feeMillions(f);
  if (fee >= 50) add(14, `fee ${fee}M`);
  else if (fee >= 20) add(8, `fee ${fee}M`);

  const reporter = findReporter(text);
  if (reporter === "Fabrizio Romano") add(20, "Fabrizio Romano");
  else if (reporter) add(8, reporter);

  const trust = Math.max(...items.map((i) => i.trust));
  add(Math.round(trust), "source trust");
  if (items.some((i) => BIG_PUBLISHERS.some((p) => fold(i.source).includes(p)))) add(4, "major outlet");

  const publishers = new Set(items.map((i) => fold(i.source)));
  const extra = Math.min(publishers.size - 1, 3);
  add(extra * (opts.corroboration ?? 4), `${publishers.size} sources`);

  // Lead = freshest item of the most trusted feed.
  const lead = [...items].sort((a, b) => b.trust - a.trust || Date.parse(b.publishedAt) - Date.parse(a.publishedAt))[0];
  const ageH = (opts.now.getTime() - Date.parse(items.map((i) => i.publishedAt).sort().at(-1)!)) / 3_600_000;
  if (ageH < 1) add(12, "fresh <1h");
  else if (ageH < 3) add(8, "fresh <3h");
  else if (ageH < 6) add(4, "fresh <6h");
  else add(1, "fresh <12h");

  const tagHint: TagKind = TAG_RANK.find((t) => tags.has(t)) ?? "news";

  return { key: sha(fold(lead.title)), lead, items, score, reasons, clubs, reporter, tagHint };
}
