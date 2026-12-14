// Evidence rules for the deal stage. The model proposes a stage and quotes the words that show it; this file decides what the quote
// really supports. Nothing here trusts the model: the quote must be a substring of the item text, and the stage keeps its level only
// when the quote contains wording of that level (case-insensitive, accents folded). Otherwise the stage is downgraded one level at a
// time to the highest one the quote does support, or the candidate is dropped. A stage is never rounded up.

import { DEAL_STAGES, stageIndex, type DealStage } from "../render/dealStage.js";
import { fold } from "../util/text.js";

/** Words that show each stage in English. Matched on folded text. */
const STAGE_EN: Record<DealStage, RegExp> = {
  // Player rejected, talks off, deal collapsed.
  cold: /\b(reject(s|ed|ing)?|turn(s|ed|ing)? down|talks? (are |is |have |has )?(off|collapsed|broken down|ended|halted|stalled|dead)|deal (is |has )?(off|collapsed|dead|fell through|falls through|fallen through|scrapped)|pull(s|ed|ing)? out|withdraw(s|n)?|withdrew|abandon(s|ed)?|no longer (interested|pursuing|in the race|keen|set to|going)|rule[sd]? out|ruled out|walk(s|ed)? away|cool(s|ed)? (their )?interest|called off|call(s)? off|snub(s|bed)?|refuse[sd]? to (join|move|negotiate)|not (going|set|planning) to (join|move|sign|leave)|u-turn|scrap(s|ped)? (the )?(move|deal|plan)|blocked? (the )?(move|transfer|exit)|will not (join|leave|sign)|won't (join|leave|sign)|stay(s|ing)? at)\b/,
  // Interest, monitoring, enquiry.
  warm: /\b(interest(ed)?|identif(y|ies|ied)|monitor(s|ed|ing)?|enquir(y|ies|e|ed)|inquir(y|ies|e|ed)|scout(s|ed|ing)?|eye(s|ing|d)?|target(s|ed|ing)?|track(s|ed|ing)?|want(s|ed|ing)?|consider(s|ed|ing)?|keen|admir(e|es|ed|ing)|link(s|ed)? (with|to)|contact(ed)?|approach(es|ed)?|sound(s|ed)? out|radar|chase|chas(es|ed|ing)|pursu(e|es|ed|ing|it)|shortlist(ed)?|tempt(s|ed)?|plan(s|ning)? to (sign|move|bring|land|make)|talks?|swoop|hope(s|d)? to (sign|land|bring|secure)|set(s)? sights|in the (mix|race|running)|battle for|race for|look(s|ing)? to (sign|land|add)|open(s)? to|could (sign|join|move|land)|prepar(e|es|ed|ing) (a |an )?(move|bid|offer))\b/,
  // A bid or offer is made, advanced talks, personal terms.
  hot: /\b(bid|bids|offer|offers|offered|proposal|proposals|advanced (talks|negotiations|stage)|talks (are |have |is )?(advanced|progressing|well advanced)|negotiat(e|es|ed|ing|ions)|personal terms|submit(s|ted)?|lodge[sd]?|formal (approach|bid|offer|proposal)|contract (offer|proposal)|opening bid|improved (bid|offer)|firm (bid|offer|interest)|fee (is )?(being )?(discussed|negotiated)|in talks (over|about|with .{1,40} over) (a )?(fee|deal|move|transfer))\b/,
  // Clubs agree the fee, an agreement is in place, a medical is scheduled.
  sealed: /\b(agree[sd]?|agreement|deal (is |has been )?(done|sealed|in place|reached|struck|finalised|finalized)|here we go|medical( (is )?(booked|scheduled|set|arranged|tomorrow|today|planned|next week|on))?|fee (is )?(agreed|fixed|settled|set|locked)|full agreement|verbal agreement|clubs? (have )?(reached|struck)|done deal|sign(ed|s)? (a |the )?(contract|deal)|undergo(es|ing)? (a |his |the )?medical)\b/,
  // The club or the player announces it.
  packed: /\b(official(ly)?|announce[sd]?|unveil(s|ed)?|complete[sd]? (the |his |a )?(signing|transfer|move|deal)|(has|have|had) (signed|joined|completed)|signs for|joins? (the club|as a|from)|confirm(s|ed)? (the )?(signing|arrival|capture|transfer|deal)|welcome[sd]? (to|him))\b/,
};

/**
 * The same levels in Turkish (Turkish football reporters, e.g. Yağız Sabuncuoğlu). Folded text: ş c ğ ö ü are s c g o u and ı is i, so
 * the patterns are written without diacritics. A Turkish verb comes last, so negations ("saglanamadi", "edilmedi") do not match the
 * positive stems below, and AFTER_HEDGE catches "resmi aciklama bekleniyor".
 */
const STAGE_TR: Record<DealStage, RegExp> = {
  cold: /\b(reddetti|reddediyor|reddetmis|reddedildi|gorusmeler (bitti|sona erdi|koptu|durdu|bozuldu)|transfer (iptal|bitti|olmayacak|gerceklesmeyecek)|vazgecti|vazgecildi|vazgecmis|iptal edildi|iptal oldu|ilgisini kesti|kapi kapandi|olumsuz yanit|anlasma (bozuldu|olmadi|saglanamadi)|geri cekildi|masadan kalkti|takimda kalacak|gitmeyecek|gelmeyecek)\b/,
  warm: /\b(ilgileniyor|ilgilendi|ilgi duyuyor|ilgisi var|ilgi gosteriyor|takip ediyor|gozunu dikti|gozunu diktigi|gozde|radar(inda)?|hedef(inde|ine|leri|ler)?|istiyor|dusunuyor|gorusuyor|temas (kurdu|kurdular)|haber sordu|listesinde|aday|kadrosuna katmak istiyor|transfer etmek istiyor|gundeminde|yakindan izliyor|izliyor)\b/,
  hot: /\b(teklif|teklifi|teklif yapti|teklif sundu|teklif etti|resmi teklif|gorusmeler (ilerledi|ileri asamada|hizlandi|devam ediyor)|ileri asama(da|ya)|muzakere\w*|sahsi sartlar\w*|sozlesme teklifi|pazarlik\w*|resmi basvuru|bonservis (bedeli )?(uzerinde|konusunda) gorus\w*)\b/,
  sealed: /\b(anlasma sagland\w*|anlasma tamam\w*|anlasma var|anlasmaya vardi\w*|anlasti(lar)?|prensip(te)? anlasma\w*|prensipte anlas\w*|kulupler (arasinda )?anlas\w*|saglik kontrol\w*|saglik test\w*|bonservis (bedeli )?(konusunda )?anlas\w*|her sey tamam|tamamlan(di|mak uzere)|imzaya (kaldi|saatler kaldi)|imza atmak icin)\b/,
  packed: /\b(resmen|resmi (olarak|aciklama|aciklamayi|duyuru)|kap'?a bildir\w*|kap'?ta (aciklama|bildirim)|kamuyu aydinlatma|duyurdu|acikladi|imzaladi|imza atti|transfer(i)? (tamamlandi|gerceklesti)|tanitti|tanitildi|aramiza katildi|kadrosuna kattigini)\b/,
};

/**
 * The same levels for the other languages of the approved outlets (Spanish, Italian, German, French, Portuguese, Dutch). Folded text (no accents, no ß/ñ).
 * Narrower than English on purpose: a word that is also a common English word or a noun ("firma", "bod", "signe") only counts where it reads as the verb.
 * The hedges below (HEDGE_INTL) keep "could / might / close to / not" in those languages from lifting a rumour to sealed or packed.
 */
const STAGE_INTL: Record<DealStage, RegExp> = {
  cold: /\b(rechaz\w+|descart\w+|se cae|se rompe|ruptura|se retira|rifiut\w+|salta|sfuma|tramonta|si ritira|abgelehnt|lehnt ab|platzt|geplatzt|gescheitert|zieht sich zurueck|kein interesse mehr|refuse|rejette|capote|echec des negociations|abandonne|piste (abandonnee|close)|recusa\w*|rejeit\w+|desistiu|cai por terra|negocio caiu|afgewezen|wijst af|ketst af|afgeketst|trekt zich terug)\b/,
  warm: /\b(interesad\w+|interes\w+ (en|por)|esta interesado|sigue a|seguimiento|en el radar|pretende|apunta a|candidato|interessa|interessato|interesse (per|di)|nel mirino|piace|vuole|segue|sondaggio|monitora|obiettivo|interessiert|beobachtet|im visier|will|moechte|auf dem zettel|kandidat|interesse an|surveille|dans le viseur|veut|cible|candidat|souhaite|cherche|interesse em|interessad\w+|acompanha|monitora|quer|de olho|na mira|sonda|geinteresseerd|volgt|op het oog|doelwit|kandidaat)\b/,
  hot: /\b(oferta|ofrece\w*|ofreci\w*|propuesta|puja|negociaci\w+|negocia(n|ndo|r)?|conversaciones avanzadas|contactos avanzados|ha presentado|offerta|offre|proposta|propost\w+|trattativ\w+|negoziat\w+|avanzat\w+|ha presentato|rilancio|contatti avanzati|angebot|bietet|verhandl\w+|fortgeschritten|offre|propose\w*|proposition|negoci\w+|discussions avancees|a depose|oferta|propoe|conversas avancadas|apresentou|bod|biedt|voorstel|onderhandel\w+|vergevorderd)\b/,
  sealed: /\b(acuerdo (total|cerrado|verbal|de principio)|principio de acuerdo|acuerdan|acordado|reconocimiento medico|pasa(ra)? (el )?reconocimiento|todo cerrado|cerrado|accordo (raggiunto|totale|trovato|verbale|di massima)|intesa (raggiunta|trovata)|visite mediche|ha dato l ok|affare fatto|e fatta|einigung|einig|medizincheck|handelseinig|deal ist perfekt|perfekt|accord (total|trouve|verbal|de principe|conclu)|entente trouvee|visite medicale|c est fait|accord entre les clubs|acordo (total|fechado|verbal|entre os clubes)|exames medicos|negocio fechado|fechado|fechou|acertaram|akkoord (bereikt|tussen)|overeenstemming|medische keuring|deal is rond|rond)\b/,
  packed: /\b(oficial|oficialmente|hace oficial|oficializa\w*|presentado|ya es (nuevo )?jugador|nuevo fichaje|se convierte en nuevo jugador|ufficiale|ufficializ\w+|e un nuovo giocatore|presentato|e ufficiale|offiziell|ist offiziell|unterschreibt bis|unterzeichnet|vorgestellt|verkuendet|officiel|officiellement|officialise|c est officiel|signe (a|au|chez|pour)|rejoint officiellement|oficializa|oficializou|e oficial|apresentado|assinou|officieel|presenteert|tekent|ondertekend|gepresenteerd|maakt bekend)\b/,
};

/** Hedges of the other languages: "could / might / close to / expected / not / without" right before a sealed or packed word make it a hope, not a fact. */
const HEDGE_INTL = /\b(podria|podrian|cerca de|esperado|se espera|sin|ni|no|potrebbe|potrebbero|vicino|vicina|atteso|attesa|senza|non|koennte|koennten|nahe|naehe|erwartet|ohne|nicht|kein|keine|pourrait|pourraient|proche|attendu|sans|pas|poderia|poderiam|perto de|esperado|sem|nao|zou|zouden|dicht bij|verwacht|zonder|niet|geen)\b/;

/** "Is expected", "will be" and the Turkish "bekleniyor / aciklanacak / henuz" right after a sealed or packed keyword voids it. */
const AFTER_HEDGE = /^[^.]{0,30}\b(bekleniyor|bekleniyordu|beklenen|aciklanacak|olabilir|degil|henuz|yok|expected|due|awaited|pending|imminent|yet to (be|come)|will be)\b/;

export const STAGE_KEYWORDS = Object.fromEntries(DEAL_STAGES.map((st) => [st, new RegExp(`${STAGE_EN[st].source}|${STAGE_TR[st].source}|${STAGE_INTL[st].source}`)])) as Record<DealStage, RegExp>;

/** Words just before a keyword that make it a hope, a plan or a denial instead of a fact (used for sealed and packed). */
const HEDGE = /\b(close to|closing in|failed|fails?|set to|expected to|expects? to|could|would|will|may|might|hope|hopes|hoping|yet to|not yet|failed to|fail to|no|not|without|until|unless|if|whether|pending|awaiting|nears?|near|aim|aims|aiming|want|wants|wanting|try|tries|trying|attempt|attempts|plan|plans|planning|prepar\w+|ahead of|before|rumou?rs?|speculation|unconfirmed|unofficial|denies|denied|henuz|belki|olabilir|yakinda|ihtimal\w*|iddia\w*)\b/;

/** Personal-terms and player-side wording that must not count as the CLUBS agreeing. */
const NOT_A_CLUB_AGREEMENT = [
  /\b(agree[sd]?|accept(s|ed)?|reach(es|ed)?|settle[sd]?) (on |to |with )?(personal terms|a personal agreement|terms with (the )?(player|him))\b/g,
  /\bpersonal terms( (have been|are|were|is))?( (agreed|in place|settled|done))?\b/g,
  /\b(agree[sd]?|accept(s|ed)?) (to )?(join|sign|a (move|contract|switch)|his move|a (long|five|four|three|two)[- ]year)\b/g,
  /\bplayer('s)? (side|camp) (agree|accept)\w*\b/g,
  // Turkish: personal terms / the player agreed, not the clubs
  /\b(sahsi sartlar\w*|oyuncu(yla|ile|nun)?|futbolcu(yla|ile|nun)?|yildiz\w*) (konusunda |uzerinde |ile )?anlas\w*/g,
  /\bsahsi sartlar\w*( (konusunda|uzerinde))?( anlas\w*)?/g,
];

/** Text as it is compared: folded, apostrophes and dashes plain, whitespace collapsed. */
export function normText(s: string): string {
  return fold(s)
    .replace(/[“”„"]/g, '"')
    .replace(/[–—‐‑]/g, "-")
    .replace(/…/g, "...")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when `quote` appears in `text` (comparison on normalised text, so quote marks, dashes, case and accents do not matter). */
export function isSubstring(quote: string, text: string): boolean {
  const q = normText(quote).replace(/\.\.\.$/, "").trim();
  return q.length >= 8 && normText(text).includes(q);
}

/** True when a keyword of `re` occurs in `text` and, if `hedged`, is not introduced by a hedge word in the three words before it. */
function matches(re: RegExp, text: string, hedged: boolean): boolean {
  const g = new RegExp(re.source, "g");
  for (const m of text.matchAll(g)) {
    if (!hedged) return true;
    const before = text.slice(Math.max(0, (m.index ?? 0) - 40), m.index ?? 0).trim().split(/\s+/).slice(-3);
    const end = (m.index ?? 0) + m[0].length;
    const after = hedged ? text.slice(end, end + 50) : "";
    const lead = before.join(" ").replace(/[,;:.]/g, "");
    if (!HEDGE.test(lead) && !HEDGE_INTL.test(lead) && !AFTER_HEDGE.test(after.trimStart())) return true;
  }
  return false;
}

/** Does the quote contain wording of this stage? */
export function supportsStage(quote: string, stage: DealStage): boolean {
  let t = normText(quote);
  if (stage === "sealed") for (const re of NOT_A_CLUB_AGREEMENT) t = t.replace(re, " ");
  // Sealed and packed claim a fact: a hope, plan or denial before the keyword voids it.
  return matches(STAGE_KEYWORDS[stage], t, stage === "sealed" || stage === "packed");
}

export interface EnforcedStage {
  stage: DealStage;
  /** Set when the stage was lowered. */
  note?: string;
}

/**
 * The stage the quote supports. The claimed stage stands when the quote has its wording. Otherwise it goes down one level at a time
 * (packed, sealed, hot, warm) to the first level the quote supports, then to cold when the quote says the move is off. null = the
 * quote supports nothing: drop the candidate. A cold claim needs cold wording, else it falls back to warm or is dropped.
 */
export function enforceStage(claimed: DealStage, quote: string): EnforcedStage | null {
  if (supportsStage(quote, claimed)) return { stage: claimed };
  if (claimed === "cold") return supportsStage(quote, "warm") ? { stage: "warm", note: "claimed cold, evidence supports warm" } : null;
  const ladder = DEAL_STAGES.filter((s) => s !== "cold" && stageIndex(s) < stageIndex(claimed)).reverse();
  for (const s of ladder) {
    if (supportsStage(quote, s)) return { stage: s, note: `claimed ${claimed}, evidence supports ${s}` };
  }
  if (supportsStage(quote, "cold")) return { stage: "cold", note: `claimed ${claimed}, evidence says the move is off` };
  return null;
}

export interface EvidenceVerdict {
  ok: boolean;
  stage?: DealStage;
  note?: string;
  reason?: string;
}

/** Full check of one classification against its item text: quote is verbatim, then the stage rule. */
export function checkEvidence(claimed: DealStage, quote: string, sourceText: string): EvidenceVerdict {
  if (!isSubstring(quote, sourceText)) return { ok: false, reason: "evidence quote is not in the item text" };
  const e = enforceStage(claimed, quote);
  if (!e) return { ok: false, reason: `evidence quote has no wording for ${claimed} or any lower stage` };
  return { ok: true, stage: e.stage, note: e.note };
}
