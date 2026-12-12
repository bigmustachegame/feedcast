// House style of the page: a news app, not a fan page. Deterministic checks on what the LLM wrote.

import { properNames, groundingIssues } from "./ground.js";
import { fold, sigTokens } from "../util/text.js";

/** Hype, slang and teaser words. Applied to the folded headline, summary and question. */
const HYPE_RE =
  /\b(shock\w*|bombshell\w*|stunning|stunner|sensation\w*|huge|massive|insane|incredible|unbelievable|amazing|epic|explosive|jaw-?dropping|mind-?blowing|superstar|stars?|aces?|giants?|wonderkids?|hooks?|dramatic|meltdown|breaking|here we go|you won'?t believe|can'?t believe|here'?s why|this is why|find out|what (he|they|we) (said|did)|will (shock|stun)|clap ?back|bags?|snubs?|slams?|rocked|blasts?|axed)\b/;

/** Words that mark machine-written text. */
const SLOP_RE =
  /\b(delve\w*|tapestry|testament|realm|game-?changer|pivotal|seamless\w*|unleash\w*|elevate\w*|dive into|buckle up|stay tuned|moreover|furthermore|worth noting|vibrant|bustling|ever-?evolving|landscape|rollercoaster|crucial|paramount|plays? a (key|vital) role|in the world of|rest assured|let'?s (dive|talk))\b/;

const TEASER_RE = /\b(every (word|thing|quote)|all you need to know|here'?s why|this is why|find out|you need to|what (this|it) means|the (real )?reason|why .{0,40} (is|are) (about|set) to)\b/;

export const DASH_RE = /[—–]/;

const ENGLISH_WORDS = new Set(
  (
    "the a an to of in for and is are was were be been being has have had with on as by that after over from at will would could should can may might it its his her their they he she " +
    "said says say according reportedly report reports reported this these those you do does did how what who why where when if or but not no more about into than also still " +
    "now new have make makes made issued confirmed confirms confirming announced agree agreed set close ready ruled out open opened talks bid offer deal fee contract " +
    "club clubs side team player players manager coach striker forward midfielder defender goalkeeper return returns return statement official officially news"
  ).split(" "),
);
/** Function words of languages this page might get by mistake (Turkish, Spanish, French, German, Italian, Portuguese). */
const FOREIGN_WORDS = new Set(
  (
    "ve icin bir bu ile ama gibi daha cok yaptı oldu olarak " +
    "el la los las del por para con una que pero como " +
    "le les des du une et est pour dans avec sur " +
    "der die das und ist nicht mit von zu den dem ein eine auf " +
    "il lo gli di che per sono " +
    "os um uma não"
  ).split(" "),
);

/**
 * True unless the text is clearly not English. Capitalised words (names, clubs, "Bayern München") are ignored, so proper
 * nouns cannot trip the check; only lower-case words count. Short texts pass. Non-English means: several
 * foreign function words, or a longer text with no common English word and a sign of another language.
 */
export function looksEnglish(text: string): boolean {
  const raw = text
    .split(/\s+/)
    .map((w) => w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ""))
    .filter((w) => w && /^\p{Ll}/u.test(w));
  const lower = raw.map((w) => fold(w));
  if (lower.length < 4) return true;
  const foreign = lower.filter((w) => FOREIGN_WORDS.has(w) && !ENGLISH_WORDS.has(w)).length;
  const english = lower.filter((w) => ENGLISH_WORDS.has(w)).length;
  if (foreign >= 2 && foreign >= english) return false;
  // Dense English news prose can lack common words, so a text is only rejected with positive evidence of another language.
  const evidence = foreign > 0 || raw.some((w) => /[ışğ]/u.test(w));
  return !(english === 0 && lower.length >= 5 && evidence);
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

/**
 * The summary must tell the reader something the headline does not. Content words that belong to the attribution
 * (outlet and reporter names) do not count as new information. Reject when more than 60% of the summary's content words
 * are already in the headline, or when it adds fewer than 4 new ones.
 */
export function summaryNewInfoIssues(headline: string, summary: string, attribution: string[] = []): string[] {
  const skip = new Set(attribution.flatMap((a) => sigTokens(a)));
  const head = new Set(sigTokens(headline));
  const words = sigTokens(summary).filter((w) => !skip.has(w));
  const fresh = words.filter((w) => !head.has(w));
  const overlap = words.length ? (words.length - fresh.length) / words.length : 1;
  if (overlap > 0.6 || fresh.length < 4) {
    return [`the summary repeats the headline (${Math.round(overlap * 100)}% of its words are in the headline, ${fresh.length} new): add the key facts the headline lacks (fee, length, reason, score, what was said) from the article text`];
  }
  return [];
}

/** Text inside double quotation marks, straight or curly. */
export function quotedPassages(text: string): string[] {
  return [...text.matchAll(/"([^"]{2,}?)"|“([^”]{2,}?)”|„([^“”]{2,}?)[“”]/g)].map((m) => (m[1] ?? m[2] ?? m[3]).trim());
}

const wordsOf = (s: string) => fold(s).split(/[^a-z0-9]+/).filter(Boolean);

/** Every quotation in the generated text must be a word-for-word passage of the SOURCE and at most 160 characters. */
export function quoteIssues(label: string, text: string, corpus: string): string[] {
  const out: string[] = [];
  const hay = ` ${wordsOf(corpus).join(" ")} `;
  for (const q of quotedPassages(text)) {
    if (q.length > 160) out.push(`a quote in the ${label} is ${q.length} characters, the maximum is 160`);
    const w = wordsOf(q);
    if (!w.length || !hay.includes(` ${w.join(" ")} `)) out.push(`the quote "${q.slice(0, 50)}" in the ${label} is not word for word in the source, copy it exactly or drop the quotation marks`);
  }
  return out;
}

const SAY_RE = /\b(says?|said|admits?|insists?|explains?|believes?|hopes?|warns?|responds?|reacts?|reveals?|claims?|speaks?|opens? up)\b/;

/** A "what was said" story whose article has a usable quote must carry one exact quote in the summary. */
export function quoteRequiredIssues(headline: string, summary: string, corpus: string): string[] {
  if (!SAY_RE.test(fold(headline)) || quotedPassages(summary).length) return [];
  const usable = quotedPassages(corpus).filter((q) => q.length <= 160 && wordsOf(q).length >= 6);
  return usable.length ? ['this is a story about what someone said: put the single most telling sentence in the summary as one exact quote in double quotation marks, attributed ("Alonso said: ...")'] : [];
}
