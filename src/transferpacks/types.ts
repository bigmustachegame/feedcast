import type { DealStage } from "../render/dealStage.js";
import type { DealMoney } from "./money.js";

export type Position = "GK" | "DEF" | "MID" | "FWD";

/** What the model says about one feed item (one player moving, or possibly moving, between two clubs). */
export interface Classification {
  /** Index of the item in the batch that was sent. */
  index: number;
  /** The name as the item writes it ("Rafa Leão"). */
  player: string;
  fromClub: string | null;
  toClub: string;
  position: Position;
  /** One word for the role ("winger", "striker", "centre-back"...), checked against a whitelist before it is spoken. */
  role: string;
  nationality: string | null;
  stage: DealStage;
  /** Verbatim words of the item that show the stage. */
  quote: string;
}

/** The item fields the pipeline keeps (no link text is ever published). */
export interface ItemSnapshot {
  id: string;
  feedId: string;
  title: string;
  summary: string;
  link: string;
  source: string;
  publishedAt: string;
  trust: number;
  /** Reporter of the owner's list the item came from (the feed's query, else a name found in the text). Printed as "Source: @Handle" (source.ts). */
  reporter?: string;
  /** Approved outlet (display name) the item came from: the outlet feed it was read from, else the publisher name mapped to the list. Used when there is no reporter. */
  outlet?: string;
}

/** A classified item that passed the evidence rules and waits in the pool until it is posted, fails or expires. */
export interface Candidate {
  /** player + to-club, see dealKey(). */
  key: string;
  item: ItemSnapshot;
  cls: Classification;
  /** Stage after the evidence rules (may be lower than cls.stage). */
  stage: DealStage;
  /** Why the stage differs from the model's claim, when it does. */
  stageNote?: string;
  /** Bid / asking price / fee the item states, each checked against the item text (money.ts). Absent when the news names no amount. */
  money?: DealMoney;
  firstSeen: string;
  /** Source line label ("@FabrizioRomano" / "Sky Sports") fixed for this candidate. Manual posts: what the operator typed (absent = no Source line). News candidates derive it from the item (source.ts candidateSource). */
  source?: string;
  /** Definitive reason this candidate can not be posted (no photo, not a footballer...). Never retried. */
  failed?: string;
  /** Transient failures so far (network, cutout). Given up after MAX_ATTEMPTS. */
  attempts?: number;
  /**
   * k9: the illustrated portrait could not be made yet (Cloudflare quota, output flagged, error, daily AI budget). The candidate stays in the pool and is tried
   * again on later runs; `tries` counts only real Cloudflare failures (not quota / budget): after MAX_FACE_TRIES of them Cloudflare is not asked again for this
   * rumour, but it keeps waiting (until the item expires) for the Kaggle portrait job (scripts/tp-faces-kaggle.ts) to put the portrait into the media repo.
   * `uid`: the FM uid the pipeline resolved for the player (exact; the face queue uses it).
   */
  deferred?: { reason: string; at: string; tries: number; uid?: string };
}

export interface PostRecord {
  id: string;
  key: string;
  player: string;
  fromClub: string;
  toClub: string;
  stage: DealStage;
  postedAt: string;
  /** The words of the item that carried the stage (kept for audit, never published). */
  evidence: string;
  /** Reporter the source item came from (the list of feeds.ts). */
  reporter?: string;
  /** The label printed in the caption as "Source: <source>" ("@FabrizioRomano", "Sky Sports"); absent when no Source line was printed. */
  source?: string;
  caption: string;
  /** How the caption was written: the angle the editorial writer took and the path (llm / llm-alt = Gemini text that passed the fact guard, template = the deterministic wording). For review; absent on older posts. */
  editorial?: { angle: string; path: "llm" | "llm-alt" | "template"; notes?: string[] };
  mediaId: string;
  permalink: string;
  photo: { author: string; license: string; pageUrl: string };
  threads?: { at: string; id?: string; permalink?: string; error?: string };
  fb?: { at: string; id?: string; permalink?: string; error?: string };
  yt?: { at: string; id?: string; permalink?: string; error?: string };
  /** `id` = the public post id (absent for a SELF_ONLY post), `publishId` = the Content Posting API id. */
  tiktok?: { at: string; id?: string; publishId?: string; privacy?: string; permalink?: string; error?: string };
  /** Set by tp-delete when the post was taken down by hand. A deleted post no longer counts for the dedupe or the daily cap, so the deal can be posted again. */
  deleted?: { at: string; results: { platform: string; id?: string; status: string; detail: string }[] };
}

export interface InflightPost {
  postId: string;
  stage: "uploading" | "publishing";
  startedAt: string;
  captionHead: string;
  pending: Omit<PostRecord, "mediaId" | "permalink" | "postedAt">;
  /** The other cards of a pack reel: recorded together with `pending`. */
  more?: Omit<PostRecord, "mediaId" | "permalink" | "postedAt">[];
}

export interface DryRunRecord {
  at: string;
  postId: string;
  key: string;
  player: string;
  fromClub: string;
  toClub: string;
  stage: DealStage;
  evidence: string;
  voiceLine: string;
  caption: string;
}

export interface TpState {
  version: 1;
  /** Item ids already sent to the classifier -> when. */
  seen: Record<string, string>;
  pool: Candidate[];
  posts: PostRecord[];
  inflight: InflightPost | null;
  dryRuns: DryRunRecord[];
  /** Cloudflare portrait calls made on a UTC day (the daily AI budget, see k9Face.ts). */
  aiUsage?: { day: string; calls: number };
}
