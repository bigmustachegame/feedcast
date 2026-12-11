// --mock-llm: a deterministic stand-in for the LLM so the pipeline can be run without API keys.
// It only understands Turkish sources (it cannot translate), so English stories are skipped in mock mode.

import { CLUBS } from "../data/lexicon.js";
import { guessPerson } from "../photo/subject.js";
import { findClubs } from "../ingest/score.js";
import type { Story } from "../types.js";
import { fold, truncate } from "../util/text.js";
import type { Provider } from "./providers.js";
import { ProviderError } from "./providers.js";

export const MOCK_PROVIDER_NAME = "mock";

/** Splits a headline at its first strong break: "Fenerbahçe'de şok ayrılık! Transfer için iki takım" -> two parts. */
export function splitHeadline(title: string): { head: string; rest: string } {
  const t = title.replace(/[“”"]/g, "").replace(/\s+/g, " ").trim();
  const m = /^(.{18,}?[!?:.])\s+(.+)$/.exec(t);
  const head = (m ? m[1] : t).replace(/[!?:.\s]+$/, "");
  return { head: truncate(head, 70).replace(/…$/, "").trim(), rest: m ? m[2].trim() : "" };
}

export function mockProvider(story: Story): Provider {
  return {
    name: MOCK_PROVIDER_NAME,
    async generate() {
      // Same 6 items the real prompt shows (see sourceBlock), so the grounding check sees what the mock used.
      const shown = story.items.slice(0, 6);
      const lead = story.lead.lang === "tr" && shown.includes(story.lead) ? story.lead : shown.find((i) => i.lang === "tr");
      if (!lead) throw new ProviderError("mock-llm only writes from Turkish sources");
      const clubs = findClubs(lead.title);
      const clubName = CLUBS.find((c) => c.id === clubs[0])?.name ?? null;
      const { head, rest } = splitHeadline(lead.title);
      const person = guessPerson(lead.title);
      const restSentence = rest ? `${rest.replace(/[.!?\s]+$/, "")}.` : "";
      const summary = lead.summary
        ? truncate(lead.summary, 200)
        : restSentence.length >= 20
          ? `${restSentence} Ayrıntılar kaynak haberde.`
          : `${story.lead.source} haberine göre ${clubName ?? "futbol"} cephesinde gelişme var. Ayrıntılar kaynak haberde.`;
      const clubTag = clubName ? `#${fold(clubName).replace(/[^a-z0-9]/g, "")}` : "#futbol";
      return {
        headline: head,
        summary,
        caption: `${head}. Ayrıntılar kaynak haberde. Sizce bu gelişme doğru mu?`,
        hashtags: ["#transfer", "#futbol", "#sondakika", clubTag],
        tag: story.tagHint,
        subject_person: person,
        subject_club: clubName,
      };
    },
  };
}
