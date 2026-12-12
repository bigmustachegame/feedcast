import { z } from "zod";
import { OFFICIAL_RE, SCORE_RULES } from "../data/lexicon.js";
import { containsBetting } from "../ingest/filter.js";
import type { Card, Story, TagKind } from "../types.js";
import { fold, sigTokens } from "../util/text.js";
import { buildHashtags } from "./caption.js";
import { groundingIssues } from "./ground.js";
import { sourceBlock } from "./prompt.js";
import { headlineIssues, looksEnglish, questionIssues, toneIssues } from "./style.js";

export const HEADLINE_MAX = 70;
export const SUMMARY_MAX = 240;

const TAGS = ["transfer", "official", "report", "injury", "match", "news"] as const;

export const RawCardSchema = z.object({
  headline: z.string(),
  summary: z.string(),
  question: z.string(),
  tag: z.enum(TAGS),
  subject_person: z.string().nullable().optional(),
  subject_club: z.string().nullable().optional(),
});
export type RawCard = z.infer<typeof RawCardSchema>;

const ruleRe = (label: string): RegExp => SCORE_RULES.find((r) => r.label === label)!.re;
const EVIDENCE: Partial<Record<TagKind, RegExp>> = {
  official: OFFICIAL_RE,
  transfer: ruleRe("advanced talks"),
  injury: ruleRe("injury"),
  match: ruleRe("result"),
};
/** Where a tag falls to when the source does not support it. */
const FALLBACK: Partial<Record<TagKind, TagKind[]>> = {
  official: ["transfer", "report"],
  transfer: ["report"],
  injury: ["news"],
  match: ["news"],
};

/**
 * Downgrades a tag the source text does not support (never upgrades). Each claim must be carried by ONE item:
 * words from different items must not combine into a fake "official".
 */
export function tagFor(requested: TagKind, story: Story): TagKind {
  const each = story.items.map((i) => fold(`${i.title}. ${i.summary}`));
  const supported = (t: TagKind) => !EVIDENCE[t] || each.some((x) => EVIDENCE[t]!.test(x));
  if (supported(requested)) return requested;
  return (FALLBACK[requested] ?? []).find(supported) ?? "news";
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
  const question = c.question.trim();
  const corpus = sourceBlock(story);

  if (headline.length < 12) issues.push("headline is too short");
  if (headline.length > HEADLINE_MAX) issues.push(`headline is ${headline.length} characters, the maximum is ${HEADLINE_MAX}`);
  issues.push(...headlineIssues(headline, corpus));

  if (summary.length < 20) issues.push("summary is too short");
  if (summary.length > SUMMARY_MAX) issues.push(`summary is ${summary.length} characters, the maximum is ${SUMMARY_MAX}`);
  if (sentences(summary).length > 2) issues.push("summary must be at most 2 sentences");
  issues.push(...toneIssues("summary", summary));
  issues.push(...questionIssues(question));

  if (containsBetting(`${headline} ${summary} ${question}`)) issues.push("betting or sponsor content is not allowed");
  if (!looksEnglish(summary) || !looksEnglish(question)) issues.push("the text must be in English");

  issues.push(...groundingIssues([summary, question], corpus));

  if (!opts.skipOriginality) {
    for (const it of story.items) {
      if (sigTokens(it.title).length >= 4 && fold(headline) === fold(it.title)) issues.push("the headline copies a source headline, rewrite it in your own words");
    }
  }

  // The named subject must come from the source (guards against hallucinated photo subjects).
  const sub = (v: string | null | undefined) => (v && v.trim() && fold(corpus).includes(fold(v.trim())) ? v.trim() : null);
  const subjectPerson = sub(c.subject_person);
  const subjectClub = sub(c.subject_club);

  const uniq = [...new Set(issues)];
  if (uniq.length) return { issues: uniq };
  const tag = tagFor(c.tag, story);
  return { issues: [], card: { headline, summary, question, hashtags: buildHashtags({ tag, subjectClub, subjectPerson }, story), tag, subjectPerson, subjectClub } };
}
