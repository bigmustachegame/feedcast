// House style of the page: a news app, not a fan page. Deterministic checks on what the LLM wrote.

import { properNames, groundingIssues } from "./ground.js";
import { fold } from "../util/text.js";

/** Hype, slang and teaser words. Applied to the folded headline, summary and question. */
const HYPE_RE =
  /\b(shock\w*|bombshell\w*|stunning|stunner|sensation\w*|huge|massive|insane|incredible|unbelievable|amazing|epic|explosive|jaw-?dropping|mind-?blowing|superstar|stars?|aces?|giants?|wonderkids?|hooks?|dramatic|meltdown|breaking|here we go|you won'?t believe|can'?t believe|here'?s why|this is why|find out|what (he|they|we) (said|did)|will (shock|stun)|clap ?back|bags?|snubs?|slams?|rocked|blasts?|axed)\b/;

/** Words that mark machine-written text. */
const SLOP_RE =
  /\b(delve\w*|tapestry|testament|realm|game-?changer|pivotal|seamless\w*|unleash\w*|elevate\w*|dive into|buckle up|stay tuned|moreover|furthermore|worth noting|vibrant|bustling|ever-?evolving|landscape|rollercoaster|crucial|paramount|plays? a (key|vital) role|in the world of|rest assured|let'?s (dive|talk))\b/;

const TEASER_RE = /\b(here'?s why|this is why|find out|you need to|what (this|it) means|the (real )?reason|why .{0,40} (is|are) (about|set) to)\b/;

export const DASH_RE = /[—–]/;

const ENGLISH_WORDS = new Set("the a an to of in for and is are was were has have had with on as by that after over from at will be it its his her their they he she said says according reportedly report reports this you do does how would could should good what who why where when if or but not no more his about into than".split(" "));

/** Plain heuristic: a text of 6+ words in English contains at least two very common English words. */
export function looksEnglish(text: string): boolean {
  const words = fold(text).split(/[^a-z']+/).filter(Boolean);
  if (words.length < 6) return true;
  return words.filter((w) => ENGLISH_WORDS.has(w)).length >= 2;
}

/** Rules shared by headline, summary and question. */
export function toneIssues(label: string, text: string): string[] {
  const out: string[] = [];
  const f = fold(text);
  if (/!/.test(text)) out.push(`${label} must not contain an exclamation mark`);
  if (DASH_RE.test(text)) out.push(`${label} must not contain em or en dashes, use a comma or a full stop`);
  if (HYPE_RE.test(f)) out.push(`${label} uses hype or clickbait wording ("${HYPE_RE.exec(f)?.[0]}"), write it in plain news-app language`);
  if (TEASER_RE.test(f)) out.push(`${label} is a teaser, state the fact instead`);
  if (SLOP_RE.test(f)) out.push(`${label} uses a machine-sounding word ("${SLOP_RE.exec(f)?.[0]}"), use plain words`);
  if (/\p{Extended_Pictographic}/u.test(text)) out.push(`${label} must not contain emojis`);
  if (/#|@|https?:\/\/|www\./i.test(text)) out.push(`${label} must not contain hashtags, @mentions or links`);
  return out;
}

/**
 * The headline states a fact in plain words: no punctuation tricks, no hype, and it must carry a proper name
 * (player, coach or club) that really appears in the source.
 */
export function headlineIssues(headline: string, corpus: string): string[] {
  const out = toneIssues("headline", headline);
  if (/\?/.test(headline)) out.push("headline must not be a question");
  if (/[:;]/.test(headline)) out.push("headline must be one plain clause, no colons or semicolons");
  if (/^["'“‘]|["”]$/.test(headline)) out.push("headline must not be a quotation");
  if (headline.split(/\s+/).length < 3) out.push("headline needs at least 3 words (who, what, with whom)");
  if (!properNames(headline, corpus).length) out.push("headline must name a player, coach or club taken from the source");
  out.push(...groundingIssues([{ text: headline, includeFirst: true }], corpus));
  return out;
}

export function questionIssues(question: string): string[] {
  const out = toneIssues("question", question);
  if (!/\?$/.test(question)) out.push("question must end with a question mark");
  if ((question.match(/\?/g) ?? []).length > 1) out.push("ask exactly one question");
  if (question.length < 12) out.push("question is too short");
  if (question.length > 80) out.push(`question is ${question.length} characters, the maximum is 80`);
  return out;
}
