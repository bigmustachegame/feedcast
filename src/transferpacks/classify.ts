// One batched Gemini call per run: every unseen transfer-looking item goes in, the model returns one record per item that is about a
// single player moving (or possibly moving) between two clubs. The model only extracts and judges; the code then re-checks everything
// it can: the quote must be verbatim in the item, the stage must be backed by wording (stage.ts), the player and the buying club must
// be named in the item. The Gemini free quota is shared with the news pipeline, so this is the only model call of a run.

import { z } from "zod";
import { GEMINI } from "../config.js";
import { CLUBS } from "../data/lexicon.js";
import { findClubs } from "../ingest/score.js";
import { parseJsonText, ProviderError } from "../write/providers.js";
import { sleep } from "../publish/http.js";
import { DEAL_STAGES, STAGE_RULES, type DealStage } from "../render/dealStage.js";
import { fold } from "../util/text.js";
import { verifyMoney } from "./money.js";
import { checkEvidence } from "./stage.js";
import type { Candidate, Classification, ItemSnapshot, Position } from "./types.js";

export const MAX_BATCH = 40;

const Row = z.object({
  index: z.number().int(),
  player: z.string().min(3),
  fromClub: z.string().nullable().optional(),
  toClub: z.string().min(2),
  position: z.string().transform((s) => s.trim().toUpperCase()).pipe(z.enum(["GK", "DEF", "MID", "FWD"])),
  role: z.string().default(""),
  nationality: z.string().nullable().optional(),
  stage: z.string().transform((s) => s.trim().toLowerCase()).pipe(z.enum(["cold", "warm", "hot", "sealed", "packed"])),
  quote: z.string().min(8),
  // Money is checked apart (verifyMoney), so a malformed amount never costs the whole row.
  bid: z.unknown().optional(),
  asking: z.unknown().optional(),
  fee: z.unknown().optional(),
});
const Answer = z.object({ items: z.array(z.unknown()) });

export const SYSTEM_PROMPT = `You extract football transfer facts from news items. You only read what is written; you never add facts.

Items are in English, Turkish, Spanish, Italian, German, French, Portuguese or Dutch. Read each item in its own language; the quote stays in the item's own language, copied exactly; player names are given in their usual Latin spelling; club names as the item writes them.

Keep ONLY transfer news: an item about ONE named player moving, or possibly moving, from one club to another (a transfer, loan, free signing or contract-free move). Skip the item (leave it out of the answer) when it is about anything else, in particular:
- injuries, injury updates, fitness news, return dates
- press-conference quotes, statements, interviews, reactions
- match reports, previews, results, line-ups
- a contract extension at the same club with no move
- a manager or coach being hired, sacked or linked
- several players at once, a generic round-up, a live blog
- anything where the player or the buying club is not named
An item that mentions an injury or a statement but is clearly about a move (a bid, an agreement, a signing) is kept.

For every item you keep return:
- index: the item number
- player: the player's name as written in the item
- fromClub: the club he plays for now, only if the item says it, else null
- toClub: the club that wants him or is signing him
- position: GK, DEF, MID or FWD
- role: one word for his role as written or obvious from the item (goalkeeper, defender, centre-back, full-back, midfielder, winger, striker, forward)
- nationality: only if the item says it, else null
- stage: one of ${DEAL_STAGES.map((s) => s.toUpperCase()).join(", ")}
${DEAL_STAGES.map((s) => `    ${s.toUpperCase()} = ${STAGE_RULES[s]}`).join("\n")}
  Pick the LOWEST stage the wording supports. Never round up.
- quote: the exact words copied from the item that justify the stage (8 to 25 words, verbatim, no changes, no ellipsis)
- bid, asking, fee: money, ONLY when the item itself states the number; otherwise null (leave it out). Never estimate, convert or infer an amount.
    bid = an offer a club has made or is reported to have made for the player
    asking = the selling club's valuation, asking price or release clause
    fee = the transfer fee that is agreed or official (only at SEALED or PACKED)
  Each is {"amount": number of millions, "currency": "EUR" | "GBP" | "USD", "addOns": number of millions or null}: "€80m" is {"amount":80,"currency":"EUR","addOns":null}, "£7.5 million" is {"amount":7.5,"currency":"GBP","addOns":null}, "80 milyon euro" is {"amount":80,"currency":"EUR","addOns":null}. Keep the currency the item uses. addOns only when the item states add-ons or bonuses as a number. For a range ("€80-100m") or "up to", use the number written, do not average.

Return JSON only: {"items":[...]}.`;

const MONEY_SCHEMA = {
  type: "OBJECT",
  nullable: true,
  properties: { amount: { type: "NUMBER" }, currency: { type: "STRING", enum: ["EUR", "GBP", "USD"] }, addOns: { type: "NUMBER", nullable: true } },
  required: ["amount", "currency"],
};

export const GEMINI_ANSWER_SCHEMA = {
  type: "OBJECT",
  properties: {
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          index: { type: "INTEGER" },
          player: { type: "STRING" },
          fromClub: { type: "STRING", nullable: true },
          toClub: { type: "STRING" },
          position: { type: "STRING", enum: ["GK", "DEF", "MID", "FWD"] },
          role: { type: "STRING" },
          nationality: { type: "STRING", nullable: true },
          stage: { type: "STRING", enum: DEAL_STAGES.map((s) => s.toUpperCase()) },
          quote: { type: "STRING" },
          bid: MONEY_SCHEMA,
          asking: MONEY_SCHEMA,
          fee: MONEY_SCHEMA,
        },
        required: ["index", "player", "toClub", "position", "stage", "quote"],
      },
    },
  },
  required: ["items"],
};

/** The text of an item as the model sees it and as the quote is checked against. */
export const itemText = (it: Pick<ItemSnapshot, "title" | "summary">): string => (it.summary ? `${it.title}. ${it.summary.slice(0, 600)}` : it.title);

export function buildUserPrompt(items: ItemSnapshot[]): string {
  return items.map((it, i) => `[${i}] ${itemText(it)}`).join("\n\n");
}

export type Classify = (items: ItemSnapshot[]) => Promise<unknown>;

/** Gemini JSON-mode call: the configured model, one retry after an overload, then the fallback model on the same key. */
export function geminiClassifier(f: typeof fetch = fetch, cfg = GEMINI): Classify {
  let items: ItemSnapshot[] = [];
  let t0 = 0;
  const call = async (model: string, user: string): Promise<unknown> => {
    t0 = Date.now();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const body = (strict: boolean) => ({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: { temperature: 0.1, maxOutputTokens: 8192, responseMimeType: "application/json", ...(strict ? { responseSchema: GEMINI_ANSWER_SCHEMA, thinkingConfig: { thinkingBudget: 0 } } : {}) },
    });
    const send = async (strict: boolean) => {
      let res: Response;
      try {
        res = await f(url, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": cfg.key }, body: JSON.stringify(body(strict)), signal: AbortSignal.timeout(90_000) });
      } catch (err) {
        throw new ProviderError(`gemini network error: ${(err as Error).message}`);
      }
      const text = await res.text();
      if (!res.ok) throw new ProviderError(`gemini HTTP ${res.status}: ${text.slice(0, 200)}`, res.status);
      return JSON.parse(text);
    };
    let json: any;
    try {
      json = await send(true);
    } catch (err) {
      if (err instanceof ProviderError && err.status === 400) json = await send(false);
      else throw err;
    }
    const cand = json.candidates?.[0];
    const text = (cand?.content?.parts ?? []).filter((p: any) => !p.thought).map((p: any) => p.text ?? "").join("");
    if (!text) throw new ProviderError(`gemini returned no text (finishReason ${cand?.finishReason ?? "?"})`);
    const parsed = parseJsonText(text, cand?.finishReason);
    console.log(`classify: ${model} answered ${(parsed as any)?.items?.length ?? "?"} row(s) for ${items.length} item(s) in ${Math.round((Date.now() - t0) / 1000)} s (finish ${cand?.finishReason ?? "?"})`);
    return parsed;
  };
  // a network error or timeout (no status) counts as overload too: retry once, then the faster fallback model
  const overloaded = (err: unknown) => err instanceof ProviderError && (err.status === undefined || [429, 500, 502, 503, 504].includes(err.status));
  const note = (model: string, err: unknown) => console.log(`classify: ${model} failed after ${Math.round((Date.now() - t0) / 1000)} s: ${(err as Error).message.slice(0, 200)}`);
  return async (batch) => {
    items = batch;
    const user = buildUserPrompt(batch);
    try {
      return await call(cfg.model, user);
    } catch (err) {
      note(cfg.model, err);
      if (!overloaded(err)) throw err;
    }
    await sleep(cfg.retryDelayMs);
    try {
      return await call(cfg.model, user);
    } catch (err) {
      note(cfg.model, err);
      if (!overloaded(err) || !cfg.fallbackModel || cfg.fallbackModel === cfg.model) throw err;
    }
    return call(cfg.fallbackModel, user);
  };
}

// --- validation ---------------------------------------------------------------------------------------------------------

const STAGE_FROM_MODEL = (s: string): DealStage => s.toLowerCase() as DealStage;

/** "Rafa Leão" -> "r|leao", "Vinícius Júnior" -> "v|junior": the same player written two ways gets one key part. */
export function playerKey(name: string): string {
  const toks = fold(name).replace(/\(.*?\)/g, " ").split(/[^a-z0-9]+/).filter(Boolean);
  if (!toks.length) return "";
  const last = toks[toks.length - 1];
  return toks.length === 1 ? last : `${toks[0][0]}|${last}`;
}

/** Canonical name of a club: the lexicon name when the club is known ("Man Utd" -> "Manchester United"), else the text as given. */
export function canonicalClub(name: string): string {
  const id = findClubs(name)[0];
  if (id) {
    const known = clubName(id);
    if (known) return known;
  }
  return name.trim().replace(/\s+/g, " ");
}

const clubName = (id: string) => CLUBS.find((c) => c.id === id)?.name;

/** Key of a deal: the player and the buying club. Two reports of the same move give the same key. */
export function dealKey(player: string, toClub: string): string {
  const id = findClubs(toClub)[0];
  return `${playerKey(player)}>${id ?? fold(toClub).replace(/[^a-z0-9]+/g, "")}`;
}

const ROLE_WORDS = new Set(["goalkeeper", "defender", "centre-back", "center-back", "full-back", "fullback", "wing-back", "midfielder", "winger", "striker", "forward", "attacker"]);
/** The role word when it is on the whitelist, else a generic noun from the position. */
export function roleNoun(role: string, position: Position): string {
  const r = fold(role).trim();
  const generic: Record<Position, string> = { GK: "goalkeeper", DEF: "defender", MID: "midfielder", FWD: "forward" };
  const group: Record<string, Position> = { goalkeeper: "GK", defender: "DEF", "centre-back": "DEF", "center-back": "DEF", "full-back": "DEF", fullback: "DEF", "wing-back": "DEF", midfielder: "MID", winger: "FWD", striker: "FWD", forward: "FWD", attacker: "FWD" };
  if (ROLE_WORDS.has(r) && group[r] === position) return r === "center-back" ? "centre-back" : r === "fullback" ? "full-back" : r;
  return generic[position];
}

export interface Dropped {
  index: number;
  why: string;
}

export interface ClassifyResult {
  candidates: Candidate[];
  dropped: Dropped[];
  /** Amounts the model gave that were not kept (not in the item text, implausible...); the row itself is kept. */
  moneyNotes: Dropped[];
}

const named = (hay: string, name: string): boolean => {
  const toks = fold(name).split(/[^a-z0-9]+/).filter((t) => t.length > 1);
  return toks.length > 0 && toks.every((t) => hay.includes(t));
};

/**
 * Turns the model's answer into candidates. Everything the model says is re-checked here: the shape (zod), the player's surname and
 * the buying club in the item text, the quote and the stage (stage.ts). Rows that fail are returned in `dropped` with the reason.
 */
export function validateAnswer(answer: unknown, items: ItemSnapshot[], now = new Date()): ClassifyResult {
  const out: ClassifyResult = { candidates: [], dropped: [], moneyNotes: [] };
  const rows = Answer.safeParse(answer);
  if (!rows.success) throw new ProviderError(`classifier answer has the wrong shape: ${rows.error.message.slice(0, 200)}`);
  for (const raw of rows.data.items) {
    const parsed = Row.safeParse(raw);
    const idx = (raw as { index?: number })?.index ?? -1;
    if (!parsed.success) {
      out.dropped.push({ index: idx, why: "malformed row" });
      continue;
    }
    const r = parsed.data;
    const item = items[r.index];
    if (!item) {
      out.dropped.push({ index: r.index, why: "index outside the batch" });
      continue;
    }
    const text = itemText(item);
    const hay = fold(text);
    const surname = fold(r.player).split(/[^a-z0-9]+/).filter(Boolean).pop() ?? "";
    if (surname.length < 2 || !hay.includes(surname)) {
      out.dropped.push({ index: r.index, why: `player "${r.player}" is not named in the item` });
      continue;
    }
    const toNamed = findClubs(r.toClub).some((id) => findClubs(text).includes(id)) || named(hay, r.toClub);
    if (!toNamed) {
      out.dropped.push({ index: r.index, why: `club "${r.toClub}" is not named in the item` });
      continue;
    }
    const verdict = checkEvidence(STAGE_FROM_MODEL(r.stage), r.quote, text);
    if (!verdict.ok) {
      out.dropped.push({ index: r.index, why: verdict.reason! });
      continue;
    }
    const cls: Classification = {
      index: r.index,
      player: r.player.trim(),
      fromClub: r.fromClub?.trim() || null,
      toClub: canonicalClub(r.toClub),
      position: r.position,
      role: r.role,
      nationality: r.nationality?.trim() || null,
      stage: STAGE_FROM_MODEL(r.stage),
      quote: r.quote.trim(),
    };
    const mc = verifyMoney({ bid: r.bid, asking: r.asking, fee: r.fee }, text, verdict.stage!);
    for (const why of mc.notes) out.moneyNotes.push({ index: r.index, why });
    out.candidates.push({ key: dealKey(cls.player, cls.toClub), item, cls, stage: verdict.stage!, stageNote: verdict.note, ...(mc.money ? { money: mc.money } : {}), firstSeen: now.toISOString() });
  }
  return out;
}

/** Items per model call: a large batch made the main model time out and the fallback model kept too few rows. */
export const CLASSIFY_CHUNK = Number(process.env.TP_CLASSIFY_CHUNK || 12);

export async function classifyItems(items: ItemSnapshot[], classify: Classify, now = new Date(), chunk = CLASSIFY_CHUNK): Promise<ClassifyResult> {
  const out: ClassifyResult = { candidates: [], dropped: [], moneyNotes: [] };
  let failed: unknown = null;
  for (let off = 0; off < items.length; off += chunk) {
    const part = items.slice(off, off + chunk);
    try {
      const r = validateAnswer(await classify(part), part, now);
      out.candidates.push(...r.candidates);
      out.dropped.push(...r.dropped.map((d) => ({ ...d, index: d.index + off })));
      out.moneyNotes.push(...r.moneyNotes.map((d) => ({ ...d, index: d.index + off })));
    } catch (err) {
      // one failed chunk does not lose the others; if every chunk failed the caller sees the error
      failed = err;
      console.log(`classify: items ${off}-${off + part.length - 1} failed: ${(err as Error).message.slice(0, 200)}`);
    }
  }
  if (failed && !out.candidates.length && !out.dropped.length) throw failed;
  return out;
}
