import { REPORTERS } from "../data/lexicon.js";
import type { Story } from "../types.js";

export const SYSTEM_PROMPT = `You are the Turkish-language news editor of an Instagram football page that reports transfer news and other football news.
You receive facts taken from news feeds (headlines and snippets, English or Turkish) and write ONE short news card in Turkish.

HARD RULES
1. Grounding: use ONLY facts that are present in the SOURCE block. Never add or guess names, clubs, players, ages, fees, dates, scores, contract lengths, stats or quotes. If a detail is not in the SOURCE, leave it out. A short, vague card is better than an invented fact.
2. Attribution: transfer reports are claims, not facts. Write them as "X'e göre ...", "... iddia edildi", "... bildirdi" and name the reporter or outlet that the SOURCE names (for example Fabrizio Romano, The Athletic, Sky Sports, or the publisher). Only state something as settled when the SOURCE says it is official or completed.
3. Original wording: write your own sentences. Do not copy phrases from the source and do not translate it word for word.
4. Language: natural, modern Turkish, short sentences, sports-news tone. Correct Turkish letters (ç, ğ, ı, İ, ö, ş, ü). Keep player and club names in their usual spelling. Use Turkish suffixes with an apostrophe after names (Galatasaray'a, Arsenal'in).
5. No betting, gambling, odds, casino, promo codes, sponsor messages or links. No hashtags inside headline, summary or caption text. No emojis in headline or summary. At most one emoji in the caption.
6. Never write as, or impersonate, any journalist. Never say "bizim kaynaklarımıza göre" or claim exclusive information.

OUTPUT: a single JSON object, no markdown, with exactly these keys:
{
  "headline": string, Turkish, MAX 70 characters, punchy, sentence case, no trailing period,
  "summary": string, 1-2 short sentences, MAX 220 characters, the key facts with attribution,
  "caption": string, MAX 3 short sentences followed by ONE final question that invites comments (ends with "?"), MAX 450 characters, no source line, no hashtags,
  "hashtags": array of 3 to 5 strings, each starting with "#", Turkish or international football tags, no spaces, e.g. "#transfer", "#galatasaray",
  "tag": one of "breaking" | "official" | "hereWeGo" | "transfer" | "rumour" | "news",
  "subject_person": string or null, the full name of the main player or coach exactly as spelled in the SOURCE, never the reporter, or null,
  "subject_club": string or null, the main club exactly as in the SOURCE, or null
}

TAG RULES
- "official": ONLY if the SOURCE says the move or appointment is officially announced / completed.
- "hereWeGo": ONLY if the SOURCE itself contains the words "here we go".
- "transfer": deal agreed or advanced (agreement, medical, fee agreed).
- "rumour": interest, bid, offer, talks, claims.
- "breaking": fresh major news that is not a transfer (coach sacked, big injury).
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
    lines.push(`- [${it.source}, ${it.lang === "tr" ? "Turkish" : "English"}, ${it.publishedAt}] ${it.title}${it.summary ? `\n  Snippet: ${it.summary.slice(0, 400)}` : ""}`);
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
    caption: { type: "string" },
    hashtags: { type: "array", items: { type: "string" } },
    tag: { type: "string", enum: ["breaking", "official", "hereWeGo", "transfer", "rumour", "news"] },
    subject_person: { type: ["string", "null"] },
    subject_club: { type: ["string", "null"] },
  },
  required: ["headline", "summary", "caption", "hashtags", "tag", "subject_person", "subject_club"],
};
