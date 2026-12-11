import { CAPTION_MAX } from "../config.js";
import type { Card, PhotoCredit, Story } from "../types.js";

/** "Kaynak: Football365 · Fabrizio Romano". Built from the feed data, never by the LLM. */
export function sourceLine(story: Story): string {
  const pub = story.lead.source;
  const rep = story.reporter;
  const pubHasRep = rep && pub.toLowerCase().includes(rep.toLowerCase());
  return rep && !pubHasRep ? `Kaynak: ${pub} · ${rep}` : `Kaynak: ${pub}`;
}

/** Full Instagram caption: LLM text, source credit, photo credit, hashtags. */
export function buildCaption(card: Card, story: Story, photo?: Pick<PhotoCredit, "creditLine">): string {
  const parts = [card.caption.trim(), [sourceLine(story), photo?.creditLine].filter(Boolean).join("\n"), card.hashtags.join(" ")];
  const text = parts.filter(Boolean).join("\n\n");
  if (text.length > CAPTION_MAX) throw new Error(`caption is ${text.length} chars (max ${CAPTION_MAX})`);
  return text;
}
