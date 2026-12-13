// What the Reel voice says, and how it is paced.
// The spoken script is not the on-screen text: it is the card's `voiceover` (broadcast English written by the model, validated
// like the summary) or, when that is missing, built from tag word + headline + summary. It is cut into chunks (a sentence, or a comma
// phrase of it) that are synthesized one by one and joined with explicit silences, so the voice breathes like a presenter.

import type { TagKind } from "../types.js";

export interface Chunk {
  text: string;
  /** Silence after this chunk in milliseconds (ignored for the last chunk of a part). */
  pauseMs: number;
}

export const PAUSE_MS = { tag: 350, comma: 250, sentence: 450, endLine: 600 };

/** Spoken as its own sentence before the headline. Plain reports and generic news get none ("Breaking" is a banned word on this page). */
export const TAG_WORD: Partial<Record<TagKind, string>> = {
  official: "Official.",
  injury: "Injury news.",
  transfer: "Transfer news.",
  match: "Full time.",
};

export interface ScriptInput {
  tag: TagKind;
  headline: string;
  summary: string;
  voiceover?: string;
}

export interface SpokenScript {
  source: "voiceover" | "fallback";
  /** Everything that is spoken, for logs and review. */
  text: string;
  /** Tag word + first sentence: runs while the headline is on screen. */
  headline: Chunk[];
  /** The remaining sentences: runs while the summary is on screen. Empty when the script is one sentence. */
  summary: Chunk[];
}

export const splitSentences = (text: string): string[] =>
  text
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])\s+/)
    .filter((s) => s.length > 0);

/** Headline as a sentence: capital first letter, one final full stop. */
export function headlineSentence(headline: string): string {
  const t = headline.replace(/\s+/g, " ").trim().replace(/[.!?\s]+$/, "");
  return `${t.charAt(0).toUpperCase()}${t.slice(1)}.`;
}

/** Splits a sentence at commas (comma kept, so the voice leans into the pause). Phrases under two words join their neighbour. */
export function commaPhrases(sentence: string): string[] {
  const raw = sentence.split(/(?<=,)\s+/).filter(Boolean);
  const out: string[] = [];
  for (const piece of raw) {
    const words = piece.split(/\s+/).length;
    if (out.length && (words < 2 || out[out.length - 1].split(/\s+/).length < 2)) out[out.length - 1] += ` ${piece}`;
    else out.push(piece);
  }
  return out;
}

/** Chunks of one sentence: comma phrases with a short pause, the sentence end with `after` ms. */
function sentenceChunks(sentence: string, after: number): Chunk[] {
  const phrases = commaPhrases(sentence);
  return phrases.map((text, i) => ({ text, pauseMs: i === phrases.length - 1 ? after : PAUSE_MS.comma }));
}

/** "Official Inter punish Bisseck" already starts with the tag word the voice says first: drop it from the headline sentence. */
export function withoutTagWord(headline: string, tagWord: string | undefined): string {
  const first = tagWord?.split(" ")[0].replace(/\.$/, "");
  if (!first) return headline;
  const m = new RegExp(`^${first}\\b[\\s:,-]*`, "i").exec(headline);
  const rest = m ? headline.slice(m[0].length) : headline;
  return rest.split(/\s+/).length >= 3 ? rest : headline;
}

export function spokenScript(c: ScriptInput): SpokenScript {
  const own = c.voiceover?.trim();
  const tagWord = TAG_WORD[c.tag];
  const sentences = own ? splitSentences(own) : [headlineSentence(withoutTagWord(c.headline, tagWord)), ...splitSentences(c.summary)];
  const headline: Chunk[] = [];
  if (tagWord) headline.push({ text: tagWord, pauseMs: PAUSE_MS.tag });
  const [first, ...rest] = sentences;
  headline.push(...sentenceChunks(first, rest.length ? PAUSE_MS.sentence : 0));
  const summary = rest.flatMap((s, i) => sentenceChunks(s, i < rest.length - 1 ? PAUSE_MS.sentence : 0));
  const text = [tagWord, ...sentences].filter(Boolean).join(" ");
  return { source: own ? "voiceover" : "fallback", text, headline, summary };
}

export const END_LINE = (brandName: string): Chunk[] => [{ text: `Follow ${brandName} Football for more.`, pauseMs: 0 }];
