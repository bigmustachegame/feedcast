// Publishes an ALREADY posted @transferpacks reel to the Facebook Page only (Instagram, Threads and YouTube are not touched): the reel is the one in the media repo
// (<post id>/reel.mp4, kept for the last day), the text is the current caption layout rebuilt from the state record. scripts/tp-fb-post.ts runs it.

import type { Logger } from "../publish/http.js";
import { buildCaption, type CaptionInput } from "./caption.js";
import { publishFacebookReel, type FbCreds, type FbResult } from "./facebook.js";
import type { Amount, Currency, DealMoney } from "./money.js";
import type { PostRecord } from "./types.js";

const CURRENCY: Record<string, Currency> = { "€": "EUR", "£": "GBP", $: "USD" };

/** The amount line of the stored caption ("Reported fee: €105M." / "Reported bid: £45M. Asking price: £60M.") back to a DealMoney (add-ons are not carried over). */
export function moneyFromCaption(caption: string): DealMoney | undefined {
  const money: DealMoney = {};
  for (const m of caption.matchAll(/(Reported fee|Fee|Reported bid|Asking price|Market value): ([€£$])([\d.]+)(K|M)\b/g)) {
    const millions = m[4] === "K" ? Number(m[3]) / 1000 : Number(m[3]);
    const amount: Amount = { currency: CURRENCY[m[2]], millions };
    money[m[1].endsWith("fee") || m[1] === "Fee" ? "fee" : m[1] === "Asking price" ? "asking" : m[1] === "Market value" ? "value" : "bid"] = amount;
  }
  return money.fee || money.bid || money.asking || money.value ? money : undefined;
}

/** The caption in the current layout, from what the record and its stored (older layout) caption hold: names, clubs, stage, age, nationality, games, goals, amount. */
export function captionFromRecord(rec: PostRecord): string {
  const stats = /\((\d+)(?:, ([^)]+))?\) has (\d+) club games(?: and (\d+) goals)?/.exec(rec.caption);
  const input: CaptionInput = {
    facts: { stage: rec.stage, from: rec.fromClub, to: rec.toClub, name: rec.player, role: "", quote: rec.evidence },
    fullName: rec.player,
    age: stats ? Number(stats[1]) : undefined,
    nationality: stats?.[2],
    apps: stats ? Number(stats[3]) : undefined,
    goals: stats?.[4] ? Number(stats[4]) : undefined,
    money: moneyFromCaption(rec.caption),
    // an illustrated k9 portrait has no photo credit; a Commons photo (classic theme) keeps its licence line
    photo: rec.photo.author && rec.photo.license ? { author: rec.photo.author, license: rec.photo.license } : undefined,
  };
  return buildCaption(input);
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
