// Deal stage of a transfer story, the one input that drives the colour and effects of the transfer card (@transferpacks).
// No percentages anywhere: only the stage. The stage is decided by the writer from evidence rules (see STAGE_RULES), never
// by the renderer. When the evidence is thin the writer downgrades one stage, it never rounds up.

export type DealStage = "cold" | "warm" | "hot" | "sealed" | "packed";

/** Meter order, left to right. */
export const DEAL_STAGES: DealStage[] = ["cold", "warm", "hot", "sealed", "packed"];

export const stageIndex = (s: DealStage): number => DEAL_STAGES.indexOf(s);

export interface StageTheme {
  stage: DealStage;
  /** Word on the stamp and on the heat meter. */
  label: string;
  /** Edge, glow, stamp and meter colour. */
  main: string;
  /** Highlights. */
  light: string;
  /** Surname and other text that sits on dark. */
  text: string;
  /** Card body gradient, light to dark (tinted by the stage). */
  body: [string, string, string];
}

export const STAGE_THEMES: Record<DealStage, StageTheme> = {
  cold: { stage: "cold", label: "COLD", main: "#6EC3FF", light: "#D6F1FF", text: "#8FD3FF", body: ["#1A2D3F", "#0F1D2A", "#0A121A"] },
  warm: { stage: "warm", label: "WARM", main: "#FF9A2E", light: "#FFD29A", text: "#FFAE4D", body: ["#2E2013", "#1C140C", "#110B07"] },
  hot: { stage: "hot", label: "HOT", main: "#FF3D2E", light: "#FF9B7A", text: "#FF5A48", body: ["#341613", "#1F0E0D", "#120808"] },
  sealed: { stage: "sealed", label: "SEALED", main: "#D4AF37", light: "#F5D77A", text: "#E8C65A", body: ["#2D2612", "#1B170B", "#100D07"] },
  // PACKED is green: the deal is done (go). Gold stays the colour of SEALED.
  packed: { stage: "packed", label: "PACKED", main: "#22C55E", light: "#A7F3C0", text: "#4ADE80", body: ["#123222", "#0B1F15", "#07130D"] },
};

/**
 * What the writer must see in the source text before it may pick a stage (documentation for the later classifier; the
 * renderer does not read it). Anything not met is downgraded one stage at a time.
 */
export const STAGE_RULES: Record<DealStage, string> = {
  cold: "talks off, player rejected the move, club pulled out, deal collapsed",
  warm: "interest, monitoring, scouting, first contact, enquiry",
  hot: "a bid is made or accepted-in-principle talks: bid, advanced talks, personal terms, offer submitted",
  sealed: "clubs have agreed the fee / deal agreed, medical or paperwork pending (an agreement wording is required)",
  packed: "official announcement by a club or the player (only an official source qualifies)",
};

/** Words said first by the voice, per stage. */
export const STAGE_VOICE_TAG: Record<DealStage, string> = {
  cold: "Transfer update.",
  warm: "Transfer talk.",
  hot: "Hot transfer.",
  sealed: "Deal sealed.",
  packed: "It's official.",
};
