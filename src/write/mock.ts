// --mock-llm: a deterministic stand-in for the LLM so the pipeline can be run without API keys.
// It builds the card from the source headline and snippet. It does not rewrite hype: a clickbait source headline
// fails the same validator the real model faces, and the story is skipped.

import { CLUBS } from "../data/lexicon.js";
import { expandName, guessPerson, isNameWord } from "../photo/subject.js";
import { sourceBlock } from "./prompt.js";
import { findClubs } from "../ingest/score.js";
import type { Story, TagKind } from "../types.js";
import { truncate } from "../util/text.js";
import { quotedPassages, summaryNewInfoIssues, toneIssues } from "./style.js";
import { ProviderError, type Provider } from "./providers.js";

export const MOCK_PROVIDER_NAME = "mock";
const DASH = /[—–]/;

/** Source headline -> one plain clause: no quotes, no "!" or "?", no dashes, no "Kicker: " prefix. */
export function plainHeadline(title: string): string {
  let t = title.replace(/[“”"]/g, "").replace(/\s+/g, " ").trim();
  const colon = /^(.{18,}?):\s+(.+)$/.exec(t);
  t = colon ? colon[2] : t.replace(/:\s*/g, " ");
  t = t.replace(/\s*[—–]\s*/g, ", ").replace(/[!?]+/g, "").replace(/[.\s]+$/, "");
  t = truncate(t, 70).replace(/…$/, "").trim();
  // A cut mid-phrase must not end on a dangling function word.
  while (/\s(a|an|the|of|as|for|to|in|on|at|and|or|but|with|by|from|is|are|who|what|how|why|instead|after|over|fans|his|her|their)$/i.test(t)) t = t.replace(/\s\S+$/, "");
  return t.replace(/[,;\s]+$/, "");
}

const QUESTIONS: Record<TagKind, (club: string | null) => string> = {
  transfer: (c) => (c ? `Would this be a good deal for ${c}?` : "Would this be a good deal?"),
  official: (c) => (c ? `How do you rate this move for ${c}?` : "How do you rate this move?"),
  report: (c) => (c ? `Would this be a good move for ${c}?` : "Would this be a good move?"),
  injury: (c) => (c ? `Is this a concern for ${c}?` : "Is this a concern for the club?"),
  match: () => "Were you expecting this result?",
  news: () => "What do you make of this story?",
};

export function mockProvider(story: Story): Provider {
  return {
    name: MOCK_PROVIDER_NAME,
    async generate() {
      const lead = story.lead;
      const clubId = findClubs(lead.title)[0] ?? story.clubs[0];
      const clubName = CLUBS.find((c) => c.id === clubId)?.name ?? null;
      const headline = plainHeadline(lead.title);
      // The summary must add facts the headline lacks, so it is built from article sentences (or snippets) that do.
      // When there are none, the mock gives up: it never repeats the headline.
      const texts = [lead.body, ...story.items.map((i) => i.body), lead.summary, ...story.items.map((i) => i.summary)].filter((t): t is string => !!t);
      const attribution = [...story.items.map((i) => i.source), ...(story.reporter ? [story.reporter] : [])];
      // A surname in the headline whose full name the source writes elsewhere ("Jesus" -> "Gabriel Jesus") is the subject too.
      const person =
        guessPerson(lead.title) ??
        lead.title
          .split(/[^\p{L}'’-]+/u)
          .filter((w) => /^\p{Lu}/u.test(w) && isNameWord(w))
          .find((w) => expandName(w, sourceBlock(story))) ??
        null;
      const quote = /\b(says?|said|admits?|insists?|explains?|believes?|hopes?|warns?|responds?|reacts?|reveals?|claims?)\b/i.test(lead.title)
        ? texts.flatMap((t) => quotedPassages(t)).find((q) => q.length <= 160 && q.split(/\s+/).length >= 6 && !/["“”]/.test(q))
        : undefined;
      const sentences = texts
        .flatMap((t) => t.split(/(?<=[.!?])\s+/))
        .map((x) => x.replace(/\s+/g, " ").trim())
        .filter((x) => x.length >= 40 && x.length <= 200 && /[.!?]$/.test(x) && !/\.\.\.$/.test(x) && !/["“”]/.test(x) && !toneIssues("summary", x).length);
      let summary = quote ? `${person?.split(" ").pop() ?? lead.source} said: "${quote}"` : "";
      for (const sent of sentences) {
        if (summary.length > 120) break;
        if (summaryNewInfoIssues(headline, sent, attribution).length && summary === "") continue;
        const next = `${summary} ${sent}`.trim();
        if (next.length <= 220) summary = next;
      }
      if (!summary || summaryNewInfoIssues(headline, summary, attribution).length) throw new ProviderError("mock: the sources hold nothing beyond the headline");
      // Mock voiceover: the headline and summary as sentences (the real model writes broadcast English). Left out when too long.
      const spoken = `${headline.replace(/[.\s]+$/, "")}. ${summary}`;
      return {
        headline,
        summary,
        voiceover: spoken.split(/\s+/).length <= 45 ? spoken : "",
        question: QUESTIONS[story.tagHint](clubName),
        tag: story.tagHint,
        subject_person: person,
        subject_club: clubName,
      };
    },
  };
}
