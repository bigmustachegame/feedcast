import { sameStoryTokens } from "./cluster.js";
import type { PublishedStory, RawItem, Story } from "../types.js";
import { sigTokens, turkeyDate } from "../util/text.js";
import { clusterItems } from "./cluster.js";
import { scoreStory } from "./score.js";

export interface SelectOpts {
  now: Date;
  seen: Set<string>;
  published: PublishedStory[];
  minScore: number;
  maxPerRun: number;
  /** Second story of a run must reach this score (avoid posting filler back to back). */
  secondMinScore: number;
  maxPerDay: number;
  /** Published stories newer than this are compared for "same story". */
  recentHours?: number;
}

export interface Selection {
  ranked: Story[];
  /** Stories that passed dedupe and the minimum score, best first. */
  eligible: Story[];
  dropped: { story: Story; why: string }[];
  remainingToday: number;
  /** How many stories this run may publish (per-run and per-day caps). */
  limit: number;
}

/** Items -> clusters -> scored stories -> dedupe against state -> eligible queue. */
export function selectStories(items: RawItem[], o: SelectOpts): Selection {
  const recentMs = (o.recentHours ?? 72) * 3_600_000;
  const recent = o.published.filter((p) => o.now.getTime() - Date.parse(p.publishedAt) < recentMs);
  const today = turkeyDate(o.now);
  const postedToday = o.published.filter((p) => turkeyDate(new Date(p.publishedAt)) === today).length;
  const remainingToday = Math.max(0, o.maxPerDay - postedToday);

  const ranked = clusterItems(items)
    .map((g) => scoreStory(g, { now: o.now }))
    .sort((a, b) => b.score - a.score);

  const dropped: Selection["dropped"] = [];
  const eligible: Story[] = [];
  for (const s of ranked) {
    if (s.items.every((i) => o.seen.has(i.id))) {
      dropped.push({ story: s, why: "already seen" });
      continue;
    }
    // Only the lead headline is compared with published headlines: comparing every item of a big cluster invites false matches.
    const lead = sigTokens(s.lead.title);
    const dup = recent.find((p) => s.items.some((i) => p.hashes.includes(i.id)) || p.titleTokens.some((pt) => sameStoryTokens(lead, pt)));
    if (dup) {
      dropped.push({ story: s, why: `same story as published "${dup.headline}"` });
      continue;
    }
    if (s.score < o.minScore) {
      dropped.push({ story: s, why: `score ${s.score} < ${o.minScore}` });
      continue;
    }
    eligible.push(s);
  }
  return { ranked, eligible, dropped, remainingToday, limit: Math.min(o.maxPerRun, remainingToday) };
}

/** Rules applied while publishing: the 2nd story of a run must be strong, and clubs must differ back to back. */
export function canPick(story: Story, picked: Story[], o: Pick<SelectOpts, "minScore" | "secondMinScore">): { ok: boolean; why?: string } {
  if (picked.length > 0 && story.score < Math.max(o.minScore, o.secondMinScore)) return { ok: false, why: `score ${story.score} < ${o.secondMinScore} (second story of the run)` };
  if (picked.some((p) => p.clubs[0] && p.clubs[0] === story.clubs[0])) return { ok: false, why: "same club as another story of this run" };
  return { ok: true };
}
