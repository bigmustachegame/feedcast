import { z } from "zod";
import { OFFICIAL_RE, SCORE_RULES } from "../data/lexicon.js";
import { containsBetting, isJunk } from "../ingest/filter.js";
import { cleanSource } from "../ingest/source.js";
import type { Card, Story, TagKind } from "../types.js";
import { fold, sigTokens } from "../util/text.js";
import { attributionIssues } from "./attribution.js";
import { buildHashtags } from "./caption.js";
import { groundingIssues } from "./ground.js";
import { sourceBlock } from "./prompt.js";
import { headlineIssues, looksEnglish, questionIssues, quoteIssues, quoteRequiredIssues, summaryNewInfoIssues, toneIssues } from "./style.js";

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
  voiceover: z.string().nullable().optional(),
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

/**
 * The person in the headline must be the person in subject_person. If the headline puts a first name in front of the
 * subject's surname and the source writes that full name ("Gabriel Jesus"), subject_person must carry it too.
 */
export function personHeadlineIssues(headline: string, person: string, corpus: string): string[] {
  const parts = fold(person).split(/[^a-z0-9]+/).filter(Boolean);
  const surname = parts[parts.length - 1];
  if (!surname) return [];
  const words = headline.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""));
  const out: string[] = [];
  words.forEach((w, i) => {
    if (fold(w).replace(/'s$/, "") !== surname || i === 0) return;
    const prev = words[i - 1];
    const pf = fold(prev);
    if (!/^\p{Lu}/u.test(prev) || parts.includes(pf)) return;
    if (new RegExp(`(^|[^a-z0-9])${pf} ${surname}($|[^a-z0-9])`).test(fold(corpus))) out.push(`the headline says "${prev} ${w}" but subject_person is "${person}", make them the same person`);
  });
  return out;
}

const sentences = (s: string) => s.split(/(?<=[.!?…])\s+/).filter((x) => x.trim().length > 1);

export const VOICEOVER_MAX_WORDS = 50;

/**
 * Checks the spoken script with the same fact rules as the summary (names and numbers must come from the source, no
 * other outlet credited, no hype or betting, quotes exact) plus spoken-text rules. Returns the problems, [] when fine.
 * A bad voiceover never rejects the card: the Reel falls back to a script built from tag, headline and summary.
 */
export function voiceoverIssues(text: string, story: Story): string[] {
  const corpus = sourceBlock(story);
  const issues: string[] = [];
  const words = text.split(/\s+/).filter(Boolean).length;
  if (words < 8) issues.push("voiceover is too short");
  if (words > VOICEOVER_MAX_WORDS) issues.push(`voiceover has ${words} words, the maximum is ${VOICEOVER_MAX_WORDS}`);
  if (sentences(text).length > 4) issues.push("voiceover must be at most 4 sentences");
  if (/[#@]|https?:|www\./i.test(text)) issues.push("voiceover must not contain hashtags, mentions or links");
  if (/[“”"!]/.test(text)) issues.push("voiceover must not contain quotation marks or exclamation marks");
  if (/\p{Extended_Pictographic}/u.test(text)) issues.push("voiceover must not contain emojis");
  if (/here we go/i.test(text)) issues.push('voiceover must not say "here we go"');
  if (/[—–]/.test(text)) issues.push("voiceover must not contain dashes");
  issues.push(...toneIssues("voiceover", text));
  issues.push(...attributionIssues(text, story));
  if (containsBetting(text)) issues.push("betting or sponsor content is not allowed");
  if (!looksEnglish(text)) issues.push("the voiceover must be in English");
  issues.push(...groundingIssues([text], corpus));
  return [...new Set(issues)];
}

export interface Validated {
  card?: Card;
  issues: string[];
  /** Why the optional voiceover was dropped (the card itself is fine). */
  voiceoverDropped?: string[];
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
  const attribution = [...story.items.map((i) => cleanSource(i.source)), ...(story.reporter ? [story.reporter] : [])];
  issues.push(...headlineIssues(headline, corpus, attribution));

  if (summary.length < 20) issues.push("summary is too short");
  if (summary.length > SUMMARY_MAX) issues.push(`summary is ${summary.length} characters, the maximum is ${SUMMARY_MAX}`);
  if (sentences(summary).length > 2) issues.push("summary must be at most 2 sentences");
  issues.push(...toneIssues("summary", summary));
  issues.push(...summaryNewInfoIssues(headline, summary, attribution));
  issues.push(...attributionIssues(summary, story));
  issues.push(...quoteIssues("headline", headline, corpus), ...quoteIssues("summary", summary, corpus), ...quoteIssues("question", question, corpus));
  issues.push(...quoteRequiredIssues(headline, summary, corpus));
  issues.push(...questionIssues(question));

  if (containsBetting(`${headline} ${summary} ${question}`)) issues.push("betting or sponsor content is not allowed");
  if (!looksEnglish(summary) || !looksEnglish(question)) issues.push("the text must be in English");

  issues.push(...groundingIssues([summary, question], corpus));

  if (!opts.skipOriginality) {
    for (const it of story.items) {
      if (sigTokens(it.title).length >= 4 && fold(headline) === fold(it.title)) issues.push("the headline copies a source headline, rewrite it in your own words");
    }
  }

  // A card whose point is a list/line-up/preview the source does not give carries no news.
  if (isJunk(headline)) issues.push("the headline announces a squad, line-up, live blog, preview or other content-free item, pick a story with a real fact");

  // The named subject must be written in the source exactly like this (guards against hallucinated photo subjects).
  const inSource = (v: string) => new RegExp(`(^|[^a-z0-9])${fold(v.trim()).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`).test(fold(corpus));
  const personRaw = c.subject_person?.trim() || null;
  if (personRaw && !inSource(personRaw)) issues.push(`subject_person "${personRaw}" is not written like that in the source, use the exact spelling from the source or null`);
  if (personRaw) issues.push(...personHeadlineIssues(headline, personRaw, corpus));
  const clubRaw = c.subject_club?.trim() || null;
  const subjectPerson = personRaw && inSource(personRaw) ? personRaw : null;
  const subjectClub = clubRaw && inSource(clubRaw) ? clubRaw : null;

  const uniq = [...new Set(issues)];
  if (uniq.length) return { issues: uniq };
  const tag = tagFor(c.tag, story);
  // Optional spoken script: kept only when it passes; never a reason to reject the card.
  const spoken = c.voiceover?.replace(/\s+/g, " ").trim() ?? "";
  const voiceoverDropped = spoken ? voiceoverIssues(spoken, story) : [];
  const voiceover = spoken && !voiceoverDropped.length ? spoken : undefined;
  return {
    issues: [],
    card: { headline, summary, question, hashtags: buildHashtags({ tag, subjectClub, subjectPerson, headline, summary }, story), tag, subjectPerson, subjectClub, ...(voiceover ? { voiceover } : {}) },
    ...(voiceoverDropped.length ? { voiceoverDropped } : {}),
  };
}
