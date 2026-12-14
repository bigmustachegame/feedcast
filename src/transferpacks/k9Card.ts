// Assembles the k9 card input of one deal from what the pipeline resolved (Wikipedia facts, crests) and the private FM assets (face, club logos,
// foot, position). A k9 reel is only ever published with the illustrated k9 portrait: there is no Commons-cutout, silhouette or posterised fallback.
// When the portrait cannot be made now the outcome is "defer" (the rumour stays in the pool and is tried again on a later run); a player with no FM
// face file is "skip". A missing club logo is not fatal: the card draws the club's text crest (the Wikipedia crest first, then the drawn shield).

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "../publish/http.js";
import type { TransferCardInput } from "../render/transferCard.js";
import { TRANSFERPACKS } from "../render/transferPacksBrand.js";
import { k9CacheDir, k9Face, k9RemotePath, type K9Face } from "./k9Face.js";
import { facePathOf, findPlayer, logoPathOf, positionName, type K9Assets } from "./k9Assets.js";
import type { ResolveOptions, ResolvedDeal } from "./resolve.js";

export interface K9CardParts {
  input: TransferCardInput;
  /** Generated portrait to push to the media repo with the reel. */
  upload?: { localPath: string; remotePath: string };
  /** For post.json. */
  audit: { uid: string; why: string; face: string; faceReason?: string; dE?: number; logoFrom: string; logoTo: string; foot: string | null; position: string };
}

export type K9CardOutcome = { status: "ready"; parts: K9CardParts } | { status: "defer"; reason: string; counts: boolean } | { status: "skip"; reason: string };

/**
 * The portrait check handed to resolveDeal in the k9 theme: a player is "covered" when the FM face file (or an already generated portrait) is there to
 * draw from. A rumour about a player who is not covered is skipped before any other work is done.
 */
export function fmPortraitCheck(assets: K9Assets, cacheDir: string = k9CacheDir()): ResolveOptions {
  return {
    hasFmPortrait: (names, club, age) => {
      const m = findPlayer(assets, { names, club, age });
      return !!m && (!!facePathOf(assets, m.player.uid) || existsSync(join(cacheDir, `${m.player.uid}.png`)));
    },
  };
}

export interface K9CardArgs {
  deal: ResolvedDeal;
  stage: TransferCardInput["stage"];
  stats: { value: number; label: string }[];
  money: TransferCardInput["money"];
  headline: string;
  seed: number;
  assets: K9Assets;
  log: Logger;
  cacheDir?: string;
  allowAi?: boolean;
  /** Name the news uses for the player, tried after the Wikipedia title. */
  spokenName?: string;
}

export async function buildK9Card(a: K9CardArgs): Promise<K9CardOutcome> {
  const { deal, assets, log } = a;
  const age = a.stats.find((s) => s.label === "AGE")?.value;
  const match = findPlayer(assets, { names: [...new Set([deal.fullName, a.spokenName ?? ""].filter(Boolean))], club: deal.from, age });
  if (!match) return { status: "skip", reason: `no FM player found for ${deal.fullName}` };
  const outcome = await k9Face(match.player.uid, facePathOf(assets, match.player.uid), log, { cacheDir: a.cacheDir, allowAi: a.allowAi });
  if (outcome.status !== "ready") {
    log.info(`k9: ${deal.fullName} = FM ${match.player.uid} ${match.player.name} (${match.why}); portrait ${outcome.status}: ${outcome.reason}`);
    return outcome;
  }
  const face: K9Face = outcome.face;
  log.info(`k9: ${deal.fullName} = FM ${match.player.uid} ${match.player.name} (${match.why}); portrait ${face.mode}${face.reason ? ` (${face.reason})` : ""}`);

  const logoFrom = logoPathOf(assets, deal.from);
  const logoTo = logoPathOf(assets, deal.to);
  const stats = [...a.stats];
  // height: the FM table fills a gap in the Wikipedia numbers, it never overrides them
  if (!stats.some((s) => s.label === "CM") && match.extra?.heightCm) stats.push({ value: match.extra.heightCm, label: "CM" });
  const position = positionName(match.extra?.position, deal.position);
  const input: TransferCardInput = {
    name: deal.fullName,
    ...(familyNameFirst(deal.fullName, deal.facts.countryCode, deal.facts.nationality) ? { surname: deal.fullName.trim().split(/\s+/)[0] } : {}),
    position,
    foot: match.extra?.foot,
    nationality: deal.facts.nationality,
    countryCode: deal.facts.countryCode,
    from: { name: deal.from, crestPath: logoFrom ?? deal.crests.from?.path },
    to: { name: deal.to, crestPath: logoTo ?? deal.crests.to?.path },
    stage: a.stage,
    stats,
    money: a.money,
    headline: a.headline,
    voice: false,
    music: true,
    seed: a.seed,
    cutoutPath: face.path,
    brand: TRANSFERPACKS,
  };
  return {
    status: "ready",
    parts: {
      input,
      upload: face.upload ?? (face.mode === "cached" && face.reason === "local cache" ? { localPath: face.path, remotePath: k9RemotePath(match.player.uid) } : undefined),
      audit: { uid: match.player.uid, why: match.why, face: face.mode, faceReason: face.reason, dE: face.dE, logoFrom: logoFrom ? "fm" : deal.crests.from ? "wikipedia" : "shield", logoTo: logoTo ? "fm" : deal.crests.to ? "wikipedia" : "shield", foot: match.extra?.foot ?? null, position },
    },
  };
}

/** Korean and Chinese names are written family name first ("Kim Min-jae", "Son Heung-min"): the card's big line is the first word, not the last. */
export function familyNameFirst(fullName: string, countryCode?: string, nationality?: string): boolean {
  const words = fullName.trim().split(/\s+/);
  if (words.length < 2) return false;
  const cc = (countryCode ?? "").toLowerCase();
  const nat = (nationality ?? "").toLowerCase();
  return ["kr", "kp", "cn"].includes(cc) || /\b(korea|china)\b/.test(nat);
}
