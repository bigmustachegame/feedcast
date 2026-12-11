import { z } from "zod";
import { HASHTAG_LIMIT } from "../config.js";
import { OFFICIAL_RE } from "../data/lexicon.js";
import { containsBetting } from "../ingest/filter.js";
import type { Card, Story, TagKind } from "../types.js";
import { fold, sigTokens } from "../util/text.js";
import { groundingIssues, looksEnglish } from "./ground.js";
import { sourceBlock } from "./prompt.js";

export const HEADLINE_MAX = 70;
export const SUMMARY_MAX = 240;
export const CAPTION_TEXT_MAX = 500;

const TAGS = ["breaking", "official", "hereWeGo", "transfer", "rumour", "news"] as const;

export const RawCardSchema = z.object({
  headline: z.string(),
  summary: z.string(),
  caption: z.string(),
  hashtags: z.array(z.string()),
  tag: z.enum(TAGS),
  subject_person: z.string().nullable().optional(),
  subject_club: z.string().nullable().optional(),
});
export type RawCard = z.infer<typeof RawCardSchema>;

/** Strict wording tests for the tags that make a claim about the story. */
const HEREWEGO_RE = /here we go/;

/** Downgrades a tag the source text does not support (never upgrades). */
export function tagFor(requested: TagKind, story: Story): TagKind {
  // One item must carry the claim by itself: words from different items must not combine into a fake "official".
  const each = story.items.map((i) => fold(`${i.title}. ${i.summary}`));
  const official = each.some((t) => OFFICIAL_RE.test(t));
  const hereWeGo = each.some((t) => HEREWEGO_RE.test(t));
  if (requested === "hereWeGo" && !hereWeGo) return official ? "official" : "transfer";
  if (requested === "official" && !official) return hereWeGo ? "hereWeGo" : story.tagHint === "official" ? "transfer" : story.tagHint;
  return requested;
}

export function normalizeHashtags(tags: string[]): string[] {
  const out: string[] = [];
  for (const t of tags) {
    const clean = t.trim().replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "");
    if (clean.length < 2 || clean.length > 30) continue;
    const tag = `#${clean}`;
    if (!out.some((o) => o.toLowerCase() === tag.toLowerCase())) out.push(tag);
  }
  return out.slice(0, HASHTAG_LIMIT);
}

const sentences = (s: string) => s.split(/(?<=[.!?…])\s+/).filter((x) => x.trim().length > 1);

export interface Validated {
  card?: Card;
  issues: string[];
}

/**
 * Turns the model's JSON into a Card or a list of problems (fed back to the model on retry).
 * `skipOriginality` is for the mock writer, which copies headlines on purpose.
 */
export function validateCard(raw: unknown, story: Story, opts: { skipOriginality?: boolean } = {}): Validated {
  const parsed = RawCardSchema.safeParse(raw);
  if (!parsed.success) return { issues: [`JSON does not match the schema: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`] };
  const c = parsed.data;
  const issues: string[] = [];
  const headline = c.headline.trim().replace(/[.\s]+$/, "");
  const summary = c.summary.trim();
  const caption = c.caption.trim();

  if (headline.length < 8) issues.push("headline is too short");
  if (headline.length > HEADLINE_MAX) issues.push(`headline is ${headline.length} characters, the maximum is ${HEADLINE_MAX}`);
  if (summary.length < 20) issues.push("summary is too short");
  if (summary.length > SUMMARY_MAX) issues.push(`summary is ${summary.length} characters, the maximum is ${SUMMARY_MAX}`);
  if (sentences(summary).length > 2) issues.push("summary must be at most 2 sentences");
  if (caption.length > CAPTION_TEXT_MAX) issues.push(`caption is ${caption.length} characters, the maximum is ${CAPTION_TEXT_MAX}`);
  if (!/\?\s*(\p{Extended_Pictographic}\s*)?$/u.test(caption)) issues.push("caption must end with a question to the followers");
  if (sentences(caption).length > 4) issues.push("caption must have at most 3 sentences plus the final question");
  if (/#|@|https?:\/\/|www\./i.test(`${headline} ${summary} ${caption}`)) issues.push("no hashtags, @mentions or links inside the text");
  if (/\p{Extended_Pictographic}/u.test(`${headline} ${summary}`)) issues.push("no emojis in headline or summary");

  const hashtags = normalizeHashtags(c.hashtags);
  if (hashtags.length < 3) issues.push("give 3 to 5 valid hashtags");

  if (containsBetting(`${headline} ${summary} ${caption} ${hashtags.join(" ")}`)) issues.push("betting or sponsor content is not allowed");
  if (looksEnglish(`${headline} ${summary} ${caption}`)) issues.push("the text must be in Turkish");

  const corpus = sourceBlock(story);
  issues.push(...groundingIssues([headline, summary, caption], corpus));

  if (!opts.skipOriginality) {
    for (const it of story.items) {
      const t = sigTokens(it.title);
      const h = sigTokens(headline);
      if (t.length >= 4 && h.length >= 4 && fold(headline) === fold(it.title)) issues.push("the headline copies a source headline, rewrite it in your own words");
    }
  }

  // The named subject must come from the source (guards against hallucinated photo subjects).
  const sub = (v: string | null | undefined) => (v && v.trim() && fold(corpus).includes(fold(v.trim())) ? v.trim() : null);
  const subjectPerson = sub(c.subject_person);
  const subjectClub = sub(c.subject_club);

  if (issues.length) return { issues };
  return { issues: [], card: { headline, summary, caption, hashtags, tag: tagFor(c.tag, story), subjectPerson, subjectClub } };
}
