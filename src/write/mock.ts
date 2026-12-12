// --mock-llm: a deterministic stand-in for the LLM so the pipeline can be run without API keys.
// It builds the card from the source headline and snippet. It does not rewrite hype: a clickbait source headline
// fails the same validator the real model faces, and the story is skipped.

import { CLUBS } from "../data/lexicon.js";
import { guessPerson } from "../photo/subject.js";
import { findClubs } from "../ingest/score.js";
import type { Story, TagKind } from "../types.js";
import { truncate } from "../util/text.js";
import type { Provider } from "./providers.js";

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
      // Whole sentences only (never cut mid-sentence): the first two that fit in 220 characters.
      let snippet = "";
      for (const sent of lead.summary.split(/(?<=[.!?])\s+/).slice(0, 2)) {
        if (!/[.!?]$/.test(sent) || /\.\.\.$/.test(sent) || (snippet + " " + sent).trim().length > 220) break;
        snippet = `${snippet} ${sent}`.trim();
      }
      const summary = snippet.length >= 40 && !DASH.test(snippet) ? snippet : `${headline}, according to ${lead.source}.`;
      return {
        headline,
        summary,
        question: QUESTIONS[story.tagHint](clubName),
        tag: story.tagHint,
        subject_person: guessPerson(lead.title),
        subject_club: clubName,
      };
    },
  };
}
