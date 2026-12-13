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
  /** Reporter the item came from (the feed's query, else a name found in the text). Internal only: never printed. */
  reporter?: string;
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
  /** Definitive reason this candidate can not be posted (no photo, not a footballer...). Never retried. */
  failed?: string;
  /** Transient failures so far (network, cutout). Given up after MAX_ATTEMPTS. */
  attempts?: number;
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
  /** Reporter the source item came from (internal analysis only; never in a caption). */
  reporter?: string;
  caption: string;
  mediaId: string;
  permalink: string;
  photo: { author: string; license: string; pageUrl: string };
  threads?: { at: string; id?: string; permalink?: string; error?: string };
  fb?: { at: string; id?: string; permalink?: string; error?: string };
}

export interface InflightPost {
  postId: string;
  stage: "uploading" | "publishing";
  startedAt: string;
  captionHead: string;
  pending: Omit<PostRecord, "mediaId" | "permalink" | "postedAt">;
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
}
