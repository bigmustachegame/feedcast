// The editorial caption writer of @transferpacks. One Gemini call per post (a pack = one call for the whole pack) turns the VERIFIED facts of the deal into a
// headline, 1-3 sentences, an alternative with another angle and an optional engagement line, following the owner's brief (docs/tp-caption-engine.md, embedded
// below as the system prompt). The model only writes; the code then checks every word it may not make up (guardEditorial): numbers, clubs, names, sources,
// the reporting status. A draft that fails is replaced by the alternative, then by the deterministic templates of caption.ts, so a post never goes out with
// a claim the facts do not carry. The Gemini free quota is shared with the classifier and the news pipeline: exactly one extra call per post.

import { z } from "zod";
import { GEMINI } from "../config.js";
import { CLUB_LEAGUE_TAG, CLUBS } from "../data/lexicon.js";
import { findClubs, findReporter } from "../ingest/score.js";
import { sleep, type Logger } from "../publish/http.js";
import type { DealStage } from "../render/dealStage.js";
import { fold } from "../util/text.js";
import { parseJsonText, ProviderError } from "../write/providers.js";
import { clubShort } from "./caption.js";
import { fmtAmount, moneyLabel, shownMoney, type DealMoney } from "./money.js";

/** What the model may use: only fields the pipeline verified (Wikipedia facts, the classified item, the typed manual post). */
export interface EditorialFact {
  name: string;
  age?: number;
  nationality?: string;
  role?: string;
  from: string;
  to: string;
  stage: DealStage;
  money?: DealMoney;
  goals?: number;
  apps?: number;
  /** The classified evidence quote of the news item. Absent for a manual post. */
  evidence?: string;
}

/** A caption text that passed the guard (or the first one that did). */
export interface Editorial {
  /** One or two words for the angle the writer took ("strategic", "competition"...). Kept in the record for review. */
  angle: string;
  headline: string;
  body: string;
  /** Empty when it adds nothing. */
  engagement: string;
  /** llm = the main version, llm-alt = the alternative version. */
  path: "llm" | "llm-alt";
}

export interface EditorialResult {
  editorial: Editorial | null;
  /** "llm" | "llm-alt" | "template" */
  path: "llm" | "llm-alt" | "template";
  /** Why a version was rejected / why the templates were used. */
  notes: string[];
}

/** The model call: system prompt + facts in, parsed JSON out. Throws on a quota / network error. */
export type EditorialCall = (system: string, user: string) => Promise<unknown>;

// --- the brief ----------------------------------------------------------------------------------------------------------

export const EDITORIAL_SYSTEM_PROMPT = `You are the editorial writer for TransferPacks, an international football transfer news media brand.

Your job is to produce intelligent, natural, engaging and editorially diverse football transfer captions.

CORE OBJECTIVE

Never write generic, repetitive transfer captions.

Avoid predictable structures such as:
- "[Club] want [Player]."
- "[Club] are interested in [Player]."
- "[Player] could join [Club]."
- "[Club] are targeting [Player]."

These structures should not become your default writing style. Every caption must feel independently written.

EDITORIAL DEPTH

Look beyond the basic transfer headline. Identify the most interesting angle:
- Why does this club need this player?
- What makes this transfer strategically interesting?
- Is there competition from other clubs?
- What could this move mean for the player's career?
- Are there financial or contractual obstacles?
- Is this a replacement, a long-term investment or an unexpected opportunity?
- What makes this development significant?

Only use contextual information that is supported by the provided facts. If the facts do not carry an angle (competition, contract, fee, tactics), do not claim it: write about what the facts do support (the player's profile, his numbers, the move for him, the market value).

WRITING STYLE

- Native-level football journalism.
- Concise but meaningful.
- Confident, intelligent and engaging.
- No robotic AI language. No unnecessary adjectives. No exaggerated clickbait.
- Vary sentence length, openings and structure.
- Avoid repeating the player's name unnecessarily.
- Never force a question at the end of every caption.
- Use singular verbs for clubs in American style when a club is the subject ("Real Madrid wants", "Arsenal is closing in").

STRUCTURAL VARIETY

Rotate naturally between: strategic analysis, breaking news, transfer competition, financial perspective, career implications, tactical suitability, unexpected developments, contract situation, direct factual reporting, market context. Do not follow a fixed rotation. Choose the angle that best fits each story.

ACCURACY

Never turn rumours into confirmed news. Preserve the original reporting status given in the facts (Confirmed / Agreement reached / Negotiations ongoing / Interest reported / Rumour). Never invent transfer fees, contract details, sources, dates, other clubs or negotiations. Every number you write must be one of the numbers in the facts. Name only the player and the clubs in the facts. Never name a journalist, a reporter or a news outlet. Never write "here we go". Never use an em dash or an en dash.

Dynamism test (the same story, three angles; Liverpool interested in Nico Williams):
- Strategic: "A different dimension for Liverpool's attack." / "Nico Williams could bring a new level of directness and one-on-one threat to Liverpool's attacking options. His profile would add something different to the team's current setup."
- Transfer battle: "Liverpool could face competition for Nico Williams." / "The winger's availability and interest from other European clubs could make this a complicated pursuit." (only when the facts name competition)
- Career: "Could this be the next big step in Nico Williams' career?" / "A move to Anfield would put the Spanish winger on an entirely different stage, with expectations to match."

OUTPUT (JSON only)

- angle: one or two words naming your angle.
- headline: the first line of the caption. At most 80 characters. No emoji, no hashtags, no quotation marks.
- body: 1 to 3 sentences, at most 280 characters in total. No hashtags.
- alt_headline and alt_body: a second version with a DIFFERENT editorial angle.
- engagement: a short line for the comments only when it genuinely adds value, otherwise an empty string.
The caption is written for Instagram, Threads, Facebook and YouTube Shorts; the code adds the emoji, the stage line, the hashtags and the follow line.

Before submitting, check whether the caption sounds too similar to a generic "Club want Player" headline. If it does, rewrite it.`;

const STATUS: Record<DealStage, string> = {
  cold: "talks are off",
  warm: "interest reported (a rumour, no agreement and no bid are reported)",
  hot: "negotiations ongoing or a bid made (no agreement yet)",
  sealed: "agreement reached (not yet official)",
  packed: "confirmed, officially announced",
};

const num = (n: number) => String(+n.toFixed(2));

/** "Transfermarkt market value €200M (a valuation, not a fee or a bid)" and the like. */
function moneyFacts(m: DealMoney | undefined, stage: DealStage): string[] {
  return shownMoney(m).map(({ kind, amount }) => {
    const label = kind === "value" ? "Transfermarkt market value (a valuation, not a fee and not a bid)" : kind === "asking" ? "asking price" : moneyLabel(kind, stage).toLowerCase();
    const add = amount.addOns ? ` (+${fmtAmount({ currency: amount.currency, millions: amount.addOns })} add-ons)` : "";
    return `${label}: ${fmtAmount(amount)}${add}`;
  });
}

const realEvidence = (e?: string): string => (e && !/^manual\b/i.test(e) ? e : "");

function factBlock(f: EditorialFact): string {
  const rec = f.apps ? `${f.goals ? `${f.goals} goals in ` : ""}${f.apps} club games` : "";
  return [
    `Player: ${f.name}`,
    f.age ? `Age: ${f.age}` : "",
    f.nationality ? `Nationality: ${f.nationality}` : "",
    f.role ? `Role: ${f.role}` : "",
    f.from ? `Current club: ${f.from}` : "",
    `Interested club (destination): ${f.to}`,
    `Reporting status: ${f.stage.toUpperCase()} = ${STATUS[f.stage]}`,
    ...moneyFacts(f.money, f.stage).map((l) => `Money: ${l}`),
    rec ? `Career: ${rec}` : "",
    realEvidence(f.evidence) ? `News item wording: "${realEvidence(f.evidence)}"` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The user message: only the verified facts. A pack is one story about one club and several players. */
export function buildEditorialPrompt(facts: EditorialFact[]): string {
  if (facts.length === 1) return `Verified facts (use nothing else):\n${factBlock(facts[0])}`;
  return [`Verified facts (use nothing else). One pack of ${facts.length} players for ${facts[0].to}: write ONE caption for the whole pack, not one per player, and name no player the facts do not list.`, ...facts.map((f, i) => `Player ${i + 1}\n${factBlock(f)}`)].join("\n\n");
}

// --- the guard ----------------------------------------------------------------------------------------------------------

export const HEADLINE_MAX = 86; // emoji + space + headline + " #Shorts" stays within the 100 chars of a YouTube title
export const BODY_MAX = 320;
export const ENGAGEMENT_MAX = 90;

interface Draft {
  headline: string;
  body: string;
  engagement: string;
}

const numbersIn = (s: string): number[] =>
  [...s.matchAll(/\d[\d.,]*/g)].map((m) => Number(m[0].replace(/[.,]+$/, "").replace(/,(?=\d{3}\b)/g, ""))).filter((n) => Number.isFinite(n));

/** Every number the facts carry, in the ways they may be written ("€0.5M" = 0.5 = 500 thousand). */
function allowedNumbers(facts: EditorialFact[]): Set<number> {
  const out = new Set<number>();
  for (const f of facts) {
    for (const n of [f.age, f.goals, f.apps]) if (n) out.add(n);
    for (const { amount } of shownMoney(f.money)) for (const v of [amount.millions, amount.addOns]) if (v) (out.add(+v.toFixed(4)), v < 1 && out.add(+(v * 1000).toFixed(2)));
    for (const n of numbersIn(realEvidence(f.evidence))) out.add(n);
  }
  return out;
}

/** Club stadiums and nicknames that are common knowledge of the club itself; allowed only for a club in the facts. */
const CLUB_EXTRAS: Record<string, string[]> = {
  liverpool: ["Anfield", "Reds"],
  realmadrid: ["Bernabeu", "Blancos", "Los", "Madridista"],
  barcelona: ["Camp", "Nou", "Barca", "Blaugrana", "Catalan"],
  arsenal: ["Emirates", "Gunners"],
  mancity: ["Etihad", "Citizens"],
  manutd: ["Old", "Trafford", "Red", "Devils"],
  chelsea: ["Stamford", "Bridge", "Blues"],
  tottenham: ["Spurs"],
  bayern: ["Allianz", "Arena", "Bavarian", "Bavarians"],
  psg: ["Parc", "Princes", "Parisians"],
  juventus: ["Juve", "Allianz", "Stadium", "Bianconeri"],
  dortmund: ["Signal", "Iduna", "Park", "BVB"],
  atletico: ["Metropolitano", "Atleti"],
};

const GENERIC_PROPER = ["premier", "league", "laliga", "liga", "serie", "bundesliga", "ligue", "champions", "europa", "conference", "europe", "european", "uefa", "fifa", "world", "cup"];

/** Nationality -> demonym where the first four letters do not already match ("Spain" / "Spanish" do). */
const DEMONYM: Record<string, string[]> = { spain: ["spanish", "spaniard"], france: ["french"], netherlands: ["dutch"], england: ["english"], wales: ["welsh"], ireland: ["irish"], denmark: ["danish"], sweden: ["swedish"], finland: ["finnish"], poland: ["polish"], switzerland: ["swiss"], scotland: ["scottish", "scot"], greece: ["greek"], "ivory coast": ["ivorian"], "cote d'ivoire": ["ivorian"], turkey: ["turkish", "turk"], "united states": ["american"], usa: ["american"], "czech republic": ["czech"], morocco: ["moroccan"], egypt: ["egyptian"], algeria: ["algerian"], "south korea": ["korean", "south korean"], "korea republic": ["korean", "south korean"], japan: ["japanese"], china: ["chinese"], "saudi arabia": ["saudi"], germany: ["german"], italy: ["italian"], portugal: ["portuguese"], brazil: ["brazilian"], argentina: ["argentine", "argentinian"], belgium: ["belgian"], croatia: ["croatian"], serbia: ["serbian"], norway: ["norwegian"], austria: ["austrian"], nigeria: ["nigerian"], senegal: ["senegalese"], ghana: ["ghanaian"], cameroon: ["cameroonian"], ukraine: ["ukrainian"], russia: ["russian"], georgia: ["georgian"], uruguay: ["uruguayan"], colombia: ["colombian"] };
/** League hashtag of a club (lexicon) -> the country words a caption may use for it ("Turkish giants" for Fenerbahçe). */
const LEAGUE_DEMONYM: Record<string, string[]> = { "#PremierLeague": ["english", "england"], "#LaLiga": ["spanish", "spain"], "#SerieA": ["italian", "italy"], "#Bundesliga": ["german", "germany"], "#Ligue1": ["french", "france"], "#PrimeiraLiga": ["portuguese", "portugal"], "#Eredivisie": ["dutch", "netherlands"], "#SaudiProLeague": ["saudi", "arabia"], "#MLS": ["american", "america", "usa"], "#SuperLig": ["turkish", "turk", "turkey", "türkiye", "turkiye"], "#ScottishPremiership": ["scottish", "scotland"] };

const SOURCE_WORDS = /\b(according to|sources?|reportedly|exclusive|insiders?|reporters?|journalists?|the athletic|bbc|sky sports?|guardian|espn|marca|gazzetta|l'equipe|transfer news live)\b/i;
const OVERSTATED: Record<DealStage, RegExp | null> = {
  cold: /\b(agreed|agrees|agreement|signed|signs|completed|done deal|official(ly)?|bid|bids)\b/i,
  warm: /\b(agreed|agrees|agreement|signed|signs|completed|done deal|official(ly)?|confirmed|announced|unveiled|bids?|offers?|offered|negotiat\w+|advanced|talks|medical|fee)\b/i,
  hot: /\b(agreed|agrees|agreement|signed|signs|completed|done deal|official(ly)?|confirmed|announced|unveiled|medical)\b/i,
  sealed: /\b(official(ly)?|signed|signs|unveiled|announced|confirmed|completed)\b/i,
  packed: /\b(rumou?rs?|reportedly|could join|set to join|interest reported)\b/i,
};
/** Details the model makes up when it is not careful; allowed only when the news item's own words carry them. */
const DETAIL_WORDS = /\b(medical|contract|clause|wages?|salary|loan|buyout|buy-out|personal terms|release|deadline|window|january|summer|bonus)\b/i;
const GENERIC_OPENING = /^(\S+\s){0,4}(want|wants|are interested|is interested|could join|are targeting|is targeting)\b/i;

const words = (s: string): string[] => fold(s).split(/[^a-z0-9']+/).filter(Boolean);

/** The proper-noun words a text about these facts may contain (folded). */
function allowedWords(facts: EditorialFact[]): Set<string> {
  const out = new Set<string>(GENERIC_PROPER);
  const add = (s: string | undefined) => s && words(s).forEach((w) => out.add(w.replace(/'s?$/, "")));
  for (const f of facts) {
    add(f.name);
    add(f.nationality);
    add(f.from);
    add(f.to);
    add(f.from && clubShort(f.from));
    add(clubShort(f.to));
    if (f.money?.value) out.add("transfermarkt");
    const nat = fold(f.nationality ?? "");
    for (const d of DEMONYM[nat] ?? []) out.add(d);
    if (nat.length >= 4) out.add(`~${nat.slice(0, 4)}`); // "Spain" allows "Spanish", "Spaniard"
    for (const id of findClubs(`${f.from} ${f.to}`)) {
      const club = CLUBS.find((c) => c.id === id);
      club?.aliases.forEach(add);
      add(club?.name);
      (CLUB_EXTRAS[id] ?? []).forEach(add);
      (LEAGUE_DEMONYM[CLUB_LEAGUE_TAG[id] ?? ""] ?? []).forEach((d) => out.add(d));
    }
  }
  return out;
}

const isAllowedWord = (w: string, allowed: Set<string>): boolean => allowed.has(w) || [...allowed].some((a) => a.startsWith("~") && w.startsWith(a.slice(1)));

/** Capitalised words in the middle of a sentence that are not in the facts (a name the writer made up), plus any other club or known player anywhere. */
function foreignNames(text: string, facts: EditorialFact[]): string[] {
  const allowed = allowedWords(facts);
  const bad: string[] = [];
  for (const sentence of text.split("\n").flatMap((line) => line.split(/(?<=[.!?:])\s+/))) {
    const toks = [...sentence.matchAll(/[\p{L}][\p{L}'’.-]*/gu)].map((m) => m[0]);
    toks.forEach((tok, i) => {
      const clean = tok.replace(/[’]/g, "'").replace(/'s?$/, "").replace(/[.'-]+$/, "");
      // the first word of a sentence is capitalised anyway; a club there is still caught by findClubs
      if (i === 0 || clean.length < 2 || !/^\p{Lu}/u.test(clean)) return;
      if (!fold(clean).split("-").every((p) => !p || isAllowedWord(p, allowed))) bad.push(clean);
    });
  }
  return bad;
}

/** Why this draft may not be published, or null when it is clean. */
export function guardEditorial(d: Draft, facts: EditorialFact[]): string | null {
  const headline = d.headline.trim();
  const body = d.body.trim();
  const eng = d.engagement.trim();
  const text = [headline, body, eng].filter(Boolean).join("\n");
  if (!headline || !body) return "empty headline or body";
  if ([...headline].length > HEADLINE_MAX) return `headline is ${[...headline].length} chars (max ${HEADLINE_MAX})`;
  if ([...body].length > BODY_MAX) return `body is ${[...body].length} chars (max ${BODY_MAX})`;
  if ([...eng].length > ENGAGEMENT_MAX) return "engagement line too long";
  if (body.split(/(?<=[.!?])\s+/).filter(Boolean).length > 3) return "body is longer than 3 sentences";
  if (/[—–]/.test(text)) return "em or en dash";
  if (/here we go/i.test(text)) return '"here we go"';
  if (/[#@]|https?:|www\./i.test(text)) return "hashtag, mention or link";
  if (/\p{Extended_Pictographic}/u.test(text)) return "emoji (the code adds them)";
  if (/\n/.test(headline)) return "multi-line headline";
  if (SOURCE_WORDS.test(text) || findReporter(text)) return "names a source";
  for (const part of [headline, body]) if (GENERIC_OPENING.test(part)) return `generic opening: "${part.slice(0, 40)}"`;
  const ok = allowedNumbers(facts);
  for (const n of numbersIn(text)) if (!ok.has(n)) return `number ${n} is not in the facts`;
  const clubsOk = new Set(findClubs(facts.flatMap((f) => [f.from, f.to]).join(" ")));
  const extra = findClubs(text).filter((c) => !clubsOk.has(c));
  if (extra.length) return `names a club that is not in the facts (${extra.join(", ")})`;
  const names = foreignNames(text, facts);
  if (names.length) return `names not in the facts: ${[...new Set(names)].join(", ")}`;
  const evidence = facts.map((f) => realEvidence(f.evidence)).join(" ");
  // a pack is held to the wording limits of every stage it contains
  for (const stage of new Set(facts.map((f) => f.stage))) {
    const m = OVERSTATED[stage]?.exec(text);
    if (m && !new RegExp(`\\b${m[0]}\\b`, "i").test(evidence)) return `overstates the ${stage.toUpperCase()} stage: "${m[0]}"`;
  }
  const detail = DETAIL_WORDS.exec(text);
  if (detail && !new RegExp(`\\b${detail[0]}\\b`, "i").test(evidence)) return `invented detail: "${detail[0]}"`;
  return null;
}

// --- the call -----------------------------------------------------------------------------------------------------------

const Answer = z.object({
  angle: z.string().nullish().transform((s) => (s ?? "").trim()),
  headline: z.string().nullish().transform((s) => (s ?? "").trim()),
  body: z.string().nullish().transform((s) => (s ?? "").trim()),
  alt_headline: z.string().nullish().transform((s) => (s ?? "").trim()),
  alt_body: z.string().nullish().transform((s) => (s ?? "").trim()),
  engagement: z.string().nullish().transform((s) => (s ?? "").trim()),
});

export const GEMINI_EDITORIAL_SCHEMA = {
  type: "OBJECT",
  properties: {
    angle: { type: "STRING" },
    headline: { type: "STRING" },
    body: { type: "STRING" },
    alt_headline: { type: "STRING" },
    alt_body: { type: "STRING" },
    engagement: { type: "STRING" },
  },
  required: ["angle", "headline", "body", "alt_headline", "alt_body", "engagement"],
};

/** Gemini JSON-mode call (same pattern as geminiClassifier): the configured model, one retry after an overload, then the fallback model on the same key. */
export function geminiEditorial(f: typeof fetch = fetch, cfg = GEMINI): EditorialCall {
  const call = async (model: string, system: string, user: string): Promise<unknown> => {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const body = (strict: boolean) => ({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: { temperature: 0.9, maxOutputTokens: 2048, responseMimeType: "application/json", ...(strict ? { responseSchema: GEMINI_EDITORIAL_SCHEMA, thinkingConfig: { thinkingBudget: 0 } } : {}) },
    });
    const send = async (strict: boolean) => {
      let res: Response;
      try {
        res = await f(url, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": cfg.key }, body: JSON.stringify(body(strict)), signal: AbortSignal.timeout(45_000) });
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
    return parseJsonText(text, cand?.finishReason);
  };
  // A timeout or a dropped connection (no status) is retried like an overload: twice now the editorial call timed out while the next try would have worked.
  const overloaded = (err: unknown) => err instanceof ProviderError && (err.status === undefined || [429, 500, 502, 503, 504].includes(err.status));
  return async (system, user) => {
    try {
      return await call(cfg.model, system, user);
    } catch (err) {
      if (!overloaded(err)) throw err;
    }
    await sleep(cfg.retryDelayMs);
    try {
      return await call(cfg.model, system, user);
    } catch (err) {
      if (!overloaded(err) || !cfg.fallbackModel || cfg.fallbackModel === cfg.model) throw err;
    }
    return call(cfg.fallbackModel, system, user);
  };
}

/** Tidies a model line: collapsed spaces, no wrapping quotes, no trailing hashtags the model added anyway. */
const tidy = (s: string): string => s.replace(/\s+/g, " ").replace(/^["“”']+|["“”']+$/g, "").trim();

/** The engagement line gets its pointing finger when it is a question. */
const engagementLine = (s: string): string => (s && /\?$/.test(s) ? `${s} 👇` : s);

/**
 * One call, then the guard: the main version, else the alternative, else null (the caller uses the templates). Never throws: a quota or network error is
 * a note and the templates take over.
 */
export async function writeEditorial(facts: EditorialFact[], call: EditorialCall | undefined, log?: Pick<Logger, "info" | "warn">): Promise<EditorialResult> {
  const fallback = (notes: string[]): EditorialResult => {
    log?.warn(`caption: template fallback (${notes.join("; ")})`);
    return { editorial: null, path: "template", notes };
  };
  if (!call) {
    log?.info("caption: template (no editorial writer, GEMINI_API_KEY not set)");
    return { editorial: null, path: "template", notes: ["no editorial writer"] };
  }
  let raw: unknown;
  try {
    raw = await call(EDITORIAL_SYSTEM_PROMPT, buildEditorialPrompt(facts));
  } catch (err) {
    return fallback([`editorial call failed: ${(err as Error).message}`]);
  }
  const parsed = Answer.safeParse(raw);
  if (!parsed.success) return fallback(["editorial answer is not the expected JSON"]);
  const a = parsed.data;
  const engagement = tidy(a.engagement);
  const versions: [Editorial["path"], Draft][] = [
    ["llm", { headline: tidy(a.headline), body: tidy(a.body), engagement }],
    ["llm-alt", { headline: tidy(a.alt_headline), body: tidy(a.alt_body), engagement }],
  ];
  const notes: string[] = [];
  for (const [path, d] of versions) {
    let eng = d.engagement;
    let why = guardEditorial(d, facts);
    // a bad engagement line alone must not cost the version: it is dropped
    if (why && eng && !guardEditorial({ ...d, engagement: "" }, facts)) {
      notes.push(`engagement dropped: ${why}`);
      eng = "";
      why = null;
    }
    if (!why) {
      log?.info(`caption: ${path === "llm" ? "editorial (llm)" : "editorial (llm, alternative version)"}, angle "${a.angle}"${notes.length ? `; ${notes.join("; ")}` : ""}`);
      return { editorial: { angle: a.angle, headline: d.headline, body: d.body, engagement: engagementLine(eng), path }, path, notes };
    }
    notes.push(`${path} rejected: ${why}`);
  }
  return fallback(notes);
}

/** The facts of the cards of one post, from what the caption input already holds. */
export function editorialFacts(cards: { fullName: string; age?: number; nationality?: string; apps?: number; goals?: number; money?: DealMoney; facts: { stage: DealStage; from: string; to: string; role: string } }[], evidence: (string | undefined)[] = []): EditorialFact[] {
  return cards.map((c, i) => ({
    name: c.fullName,
    age: c.age ? Number(c.age) : undefined,
    nationality: c.nationality || undefined,
    role: c.facts.role || undefined,
    from: c.facts.from,
    to: c.facts.to,
    stage: c.facts.stage,
    money: c.money,
    goals: c.goals ? Number(c.goals) : undefined,
    apps: c.apps ? Number(c.apps) : undefined,
    evidence: evidence[i],
  }));
}
