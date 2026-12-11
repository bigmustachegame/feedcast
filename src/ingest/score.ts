import { BIG_PUBLISHERS, CLUBS, NOTABLE_PEOPLE, REPORTERS, SCORE_RULES } from "../data/lexicon.js";
import type { RawItem, Story, TagKind } from "../types.js";
import { fold, sha } from "../util/text.js";

const clubRes = CLUBS.map((c) => ({
  club: c,
  // Long aliases may carry Turkish suffixes (Galatasaraylı), short ones need a hard word boundary.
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

const TAG_RANK: TagKind[] = ["hereWeGo", "official", "transfer", "breaking", "rumour", "news"];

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

  // This page is transfer-focused: other football news must earn its place with club, freshness and corroboration.
  if (!best.hits.some((h) => h.label !== "injury" && h.label !== "confirmation words")) add(-15, "not transfer news");

  const leadTitleClubs = findClubs(items[0].title);
  const clubs = [...new Set([...leadTitleClubs, ...findClubs(text)])];
  const clubDefs = clubs.map((id) => CLUBS.find((c) => c.id === id)!);
  if (clubDefs.some((c) => c.tier === "tr-top")) add(25, "big Turkish club");
  else if (clubDefs.some((c) => c.tier === "tr")) add(8, "Süper Lig club");
  if (clubDefs.some((c) => c.tier === "big")) add(10, "big European club");
  if (NOTABLE_PEOPLE.some((p) => f.includes(p))) add(8, "notable name");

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
  if (ageH < 2) add(10, "fresh <2h");
  else if (ageH < 6) add(6, "fresh <6h");
  else if (ageH < 12) add(2, "fresh <12h");

  let tagHint: TagKind = TAG_RANK.find((t) => tags.has(t)) ?? "news";
  if (tagHint === "news" && ageH < 3 && score >= 45) tagHint = "breaking";

  return { key: sha(fold(lead.title)), lead, items, score, reasons, clubs, reporter, tagHint };
}
