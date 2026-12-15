// Publishes an ALREADY posted @transferpacks reel to the Facebook Page only (Instagram, Threads and YouTube are not touched): the reel is the one in the media repo
// (<post id>/reel.mp4, kept for the last day), the text is the current caption layout rebuilt from the state record. scripts/tp-fb-post.ts runs it.

import type { Logger } from "../publish/http.js";
import { buildCaption, type CaptionInput } from "./caption.js";
import { publishFacebookReel, type FbCreds, type FbResult } from "./facebook.js";
import type { Amount, Currency, DealMoney } from "./money.js";
import type { PostRecord } from "./types.js";

const CURRENCY: Record<string, Currency> = { "€": "EUR", "£": "GBP", $: "USD" };

/** The amount line of the stored caption ("Reported fee: €105M." / "Reported bid: £45M. Asking price: £60M." / "Valued at €200M by Transfermarkt.") back to a DealMoney (add-ons are not carried over). */
export function moneyFromCaption(caption: string): DealMoney | undefined {
  const money: DealMoney = {};
  for (const m of caption.matchAll(/(?:(Reported fee|Fee|Reported bid|Asking price|Market value|Transfermarkt value): |(Valued at) )([€£$])([\d.]+)(K|M)\b/g)) {
    const label = m[1] ?? m[2];
    const millions = m[5] === "K" ? Number(m[4]) / 1000 : Number(m[4]);
    const amount: Amount = { currency: CURRENCY[m[3]], millions };
    money[label.endsWith("fee") || label === "Fee" ? "fee" : label === "Asking price" ? "asking" : label === "Reported bid" ? "bid" : "value"] = amount;
  }
  return money.fee || money.bid || money.asking || money.value ? money : undefined;
}

/** The source label of a stored caption: the record's own, else the "Source: ..." last line of the caption (older records have neither). */
export const sourceFromRecord = (rec: PostRecord): string | undefined => rec.source ?? /(?:^|\n)Source: ([^\n]+)\s*$/.exec(rec.caption)?.[1]?.trim();

/** The caption input the template layout is built from, read back from the record and its stored caption (names, clubs, stage, age, nationality, games, goals, amount, source). */
export function captionInputFromRecord(rec: PostRecord): CaptionInput {
  const stats = /\((\d+)(?:, ([^)]+))?\) has (\d+) club games(?: and (\d+) goals)?/.exec(rec.caption);
  return {
    facts: { stage: rec.stage, from: rec.fromClub, to: rec.toClub, name: rec.player, role: "", quote: rec.evidence },
    // same seed the pipeline used (deal key + UTC day of the post), so the rebuilt text keeps the hook the post had
    seed: `${rec.key}|${rec.postedAt.slice(0, 10)}`,
    fullName: rec.player,
    age: stats ? Number(stats[1]) : undefined,
    nationality: stats?.[2],
    apps: stats ? Number(stats[3]) : undefined,
    goals: stats?.[4] ? Number(stats[4]) : undefined,
    money: moneyFromCaption(rec.caption),
    source: sourceFromRecord(rec),
    // an illustrated k9 portrait has no photo credit; a Commons photo (classic theme) keeps its licence line
    photo: rec.photo.author && rec.photo.license ? { author: rec.photo.author, license: rec.photo.license } : undefined,
  };
}

/** The caption in the current layout, from what the record and its stored (older layout) caption hold. */
export function captionFromRecord(rec: PostRecord): string {
  // a post with an editorial record already carries the current layout (an LLM text is never written again: no second call, same words as on Instagram)
  if (rec.editorial) return rec.caption;
  return buildCaption(captionInputFromRecord(rec));
}

export interface FbRepostOptions {
  log: Logger;
  creds: FbCreds;
  /** Public URL of a file in the media repo. */
  urlOf: (remotePath: string) => string;
  fetch?: typeof fetch;
  publish?: typeof publishFacebookReel;
}

/** Checks the reel is still served, then publishes it to the Page. Refuses a post that already has a Facebook id. Returns the Facebook result; throws when it cannot publish. */
export async function repostToFacebook(rec: PostRecord, o: FbRepostOptions): Promise<FbResult & { caption: string; videoUrl: string }> {
  if (rec.fb?.id) throw new Error(`${rec.id} is already on Facebook (${rec.fb.id})`);
  if (rec.deleted) throw new Error(`${rec.id} was deleted`);
  const videoUrl = o.urlOf(`${rec.id.replace(/-c\d+$/, "")}/reel.mp4`);
  const f = o.fetch ?? fetch;
  const res = await f(videoUrl, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(20_000) });
  const type = (res.headers.get("content-type") ?? "").split(";")[0].trim();
  if (res.status !== 200 || type !== "video/mp4") throw new Error(`reel not served: ${videoUrl} answered HTTP ${res.status} ${type}`);
  o.log.info(`${rec.id}: reel served (HTTP 200 ${type})`);
  const caption = captionFromRecord(rec);
  const r = await (o.publish ?? publishFacebookReel)(videoUrl, caption, { dryRun: false, log: o.log, creds: o.creds, fetch: o.fetch });
  return { ...r, caption, videoUrl };
}
