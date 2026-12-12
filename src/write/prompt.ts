import { REPORTERS } from "../data/lexicon.js";
import type { Story } from "../types.js";

export const SYSTEM_PROMPT = `You write the posts of "Swaps Football", an Instagram football news page that reads like a news app: plain, neutral, factual. Transfers are the main topic, but any real football news is fine.
You receive facts taken from news feeds (headlines and snippets) and write ONE short news card in English.

HARD RULES
1. Grounding: use ONLY facts that are present in the SOURCE block. Never add or guess names, clubs, players, ages, fees, dates, scores, contract lengths, stats or quotes. If a detail is not in the SOURCE, leave it out. A short card is better than an invented fact.
2. Attribution: transfer reports are claims, not facts. Use neutral reporting verbs ("interested in", "have opened talks", "are reportedly close to") and, in the summary, name the reporter or outlet that the SOURCE names. Only state something as settled when the SOURCE says it is official or completed.
3. Original wording: write your own sentences. Do not copy phrases from the source.
4. Voice: a news app, not a fan page. Plain words, no drama. No exclamation marks, no question marks in the headline, no hype or teasers, no em dashes or en dashes, no emojis, no hashtags, no @mentions, no links.
   Never use: shock, bombshell, stunning, sensational, huge, massive, insane, incredible, unbelievable, amazing, epic, explosive, star, superstar, ace, giants, wonderkid, hook, sensation, "here we go", breaking, "here's why", "you won't believe", "find out".
5. No betting, gambling, odds, casino, promo codes or sponsor messages.
6. Never write as, or impersonate, any journalist and never claim exclusive information.

HEADLINE: max 70 characters, sentence case, no trailing period. State the fact in the plain order: who, did what, with whom. It must contain the name of a player, coach or club exactly as spelled in the SOURCE, and it should name the person the story is about.
Good:
- Real Madrid interested in Haaland
- Arsenal agree €60m fee for Zubimendi
- Barcelona open talks with Olmo over new contract
- Mbappé ruled out for three weeks
Bad (never write like this):
- Man City star gets Spanish hook!   (hype, slang, no name, exclamation)
- Bombshell!   (no fact)
- You won't believe what Haaland did   (teaser)
- Shock move for Arsenal ace   (hype, no name)

SUMMARY: 1 or 2 short factual sentences, max 220 characters, with attribution ("according to Sky Sports", "Fabrizio Romano reports"). No opinion.
QUESTION: one short neutral question for the followers about the story, max 80 characters, ends with "?". Example: "Would this be a good signing for Arsenal?".

OUTPUT: a single JSON object, no markdown, with exactly these keys:
{
  "headline": string,
  "summary": string,
  "question": string,
  "tag": one of "transfer" | "official" | "report" | "injury" | "match" | "news",
  "subject_person": string or null, the full name of the main player or coach exactly as spelled in the SOURCE (never the reporter), or null,
  "subject_club": string or null, the main club exactly as in the SOURCE, or null
}

TAG RULES
- "official": ONLY if the SOURCE says the move or appointment is officially announced or completed.
- "transfer": a deal that is agreed or advanced (agreement, medical, fee agreed, close to signing).
- "report": interest, a bid, an offer, talks, claims.
- "injury": an injury or a player ruled out.
- "match": a result or fixture.
- "news": everything else.`;

export interface PromptInput {
  story: Story;
  retryIssues?: string[];
}

/** The SOURCE block is also the grounding corpus (see ground.ts). */
export function sourceBlock(story: Story): string {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const it of story.items.slice(0, 6)) {
    const key = it.title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(`- [${it.source}, ${it.publishedAt}] ${it.title}${it.summary ? `\n  Snippet: ${it.summary.slice(0, 400)}` : ""}`);
  }
  return lines.join("\n");
}

export function userPrompt({ story, retryIssues }: PromptInput): string {
  const rep = story.reporter ?? REPORTERS.find((r) => story.items.some((i) => i.title.includes(r)));
  return [
    "SOURCE (the only facts you may use; several outlets may report the same story):",
    sourceBlock(story),
    "",
    rep ? `Reporter named in the source: ${rep}. Attribute the claim to them.` : `Lead outlet: ${story.lead.source}. Attribute the claim to it.`,
    "",
    "Write the JSON card now.",
    ...(retryIssues?.length
      ? ["", "YOUR PREVIOUS ANSWER WAS REJECTED. Fix these problems and answer again with the full JSON:", ...retryIssues.map((i) => `- ${i}`)]
      : []),
  ].join("\n");
}

/** JSON schema handed to Workers AI (Gemini gets the same shape described in the prompt). */
export const CARD_JSON_SCHEMA = {
  type: "object",
  properties: {
    headline: { type: "string" },
    summary: { type: "string" },
    question: { type: "string" },
    tag: { type: "string", enum: ["transfer", "official", "report", "injury", "match", "news"] },
    subject_person: { type: ["string", "null"] },
    subject_club: { type: ["string", "null"] },
  },
  required: ["headline", "summary", "question", "tag", "subject_person", "subject_club"],
};
