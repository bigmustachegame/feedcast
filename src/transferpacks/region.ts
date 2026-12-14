// Region rule of @transferpacks: the buying club in Europe (Turkey included) is the normal case; a buying club outside Europe (Saudi Arabia and the
// other Gulf states, MLS, Brazil, Argentina, Mexico, Egypt, Asia ...) is posted only when the player is big, so a small name moving to such a league
// is dropped while a star (Joao Felix to Al Nassr) stays. Europe also gets a small ranking bonus, so those deals come only now and then.
//
// There is no country data for clubs anywhere (the lexicon has colours and a tier, the FM tables have uid / name / logo), so the club's region is
// read from its name: the lexicon clubs, the lists below (non-European first: "Atletico Mineiro" must not become Atletico Madrid), then the words of
// the item itself ("Saudi Pro League", "MLS") for a club on no list. A club on no list stays "unknown" and has to pass the big-player test too.

import { findClubs } from "../ingest/score.js";
import { fold } from "../util/text.js";
import { STAR_MILLIONS } from "./caption.js";
import type { DealMoney } from "./money.js";
import { clubTier } from "./rank.js";
import type { Candidate } from "./types.js";

export type Region = "europe" | "outside" | "unknown";

/** Lexicon clubs that are not in Europe (the rest of the lexicon is). */
const OUTSIDE_LEXICON = new Set(["alhilal", "alnassr", "intermiami"]);

const words = (s: string): string => ` ${fold(s).replace(/[^a-z0-9]+/g, " ").trim()} `;
const listRe = (names: string[]): RegExp => new RegExp(` (${names.map((n) => fold(n).replace(/[^a-z0-9]+/g, " ").trim()).join("|")}) `);

/** Clubs and club words of Saudi Arabia, the Gulf, the Americas, Africa, Asia and Oceania. "Al ..." (Arabic "the") is a club name outside Europe in practice. */
const OUTSIDE = listRe([
  // Gulf and Arab world: every "Al <name>" club, plus the ones without it
  "al", "neom", "damac", "zamalek", "pyramids", "ceramica cleopatra", "esperance", "wydad", "raja casablanca", "raja club athletic", "mamelodi sundowns", "kaizer chiefs", "orlando pirates",
  // USA / Canada (MLS)
  "inter miami", "la galaxy", "los angeles fc", "lafc", "new york city fc", "nycfc", "new york red bulls", "atlanta united", "seattle sounders", "portland timbers", "columbus crew", "fc cincinnati",
  "philadelphia union", "toronto fc", "vancouver whitecaps", "cf montreal", "san diego fc", "austin fc", "nashville sc", "charlotte fc", "dc united", "orlando city", "new england revolution",
  "chicago fire", "colorado rapids", "houston dynamo", "minnesota united", "real salt lake", "sporting kansas city", "st louis city", "fc dallas", "san jose earthquakes", "mls",
  // Mexico
  "club america", "chivas", "guadalajara", "cruz azul", "tigres uanl", "tigres", "monterrey", "rayados", "pumas unam", "pumas", "toluca", "santos laguna", "pachuca", "club leon", "atlas fc", "club tijuana", "xolos",
  // Brazil
  "flamengo", "palmeiras", "corinthians", "santos fc", "sao paulo", "fluminense", "botafogo", "gremio", "internacional", "atletico mineiro", "atletico paranaense", "athletico paranaense", "cruzeiro",
  "vasco da gama", "vasco", "bahia", "fortaleza", "bragantino", "red bull bragantino", "sport recife", "ceara",
  // Argentina, Uruguay, Chile, Colombia and the rest of South America
  "boca juniors", "river plate", "racing club", "independiente", "san lorenzo", "velez sarsfield", "estudiantes", "lanus", "talleres", "rosario central", "newell s old boys", "argentinos juniors",
  "penarol", "colo colo", "universidad de chile", "atletico nacional", "millonarios", "olimpia", "barcelona sc", "ldu quito", "independiente del valle", "alianza lima", "universitario",
  // Asia and Oceania
  "vissel kobe", "yokohama f marinos", "urawa", "urawa reds", "kawasaki frontale", "gamba osaka", "cerezo osaka", "jeonbuk", "ulsan", "melbourne city", "melbourne victory", "sydney fc", "western sydney",
  "shanghai port", "shanghai shenhua", "beijing guoan", "shandong taishan", "buriram", "mumbai city", "mohun bagan", "east bengal",
]);

/** Words of the item (or the club field) that say the move is to a league outside Europe. Only used for a club on no list. */
const OUTSIDE_WORDS = /\b(saudi|saudi pro league|spl|gulf|qatar stars league|qsl|uae pro league|kuwait|bahrain|mls|major league soccer|liga mx|brasileirao|copa libertadores|j-?league|k-?league|a-?league|chinese super league|indian super league)\b/;

/** European clubs that are not in the lexicon: the Premier League and Championship, the other big leagues, Turkey, and the leagues of the smaller UEFA countries. Folded names. */
const EUROPE = listRe([
  // England
  "brentford", "wolves", "wolverhampton", "everton", "fulham", "crystal palace", "bournemouth", "nottingham forest", "leeds", "leeds united", "burnley", "sunderland", "sheffield united", "southampton", "leicester",
  "leicester city", "ipswich", "norwich", "west brom", "west bromwich", "middlesbrough", "watford", "stoke", "stoke city", "coventry", "hull", "hull city", "swansea", "cardiff", "bristol city", "blackburn", "preston",
  "millwall", "sheffield wednesday", "qpr", "queens park rangers", "derby", "plymouth", "luton", "oxford united", "portsmouth", "birmingham", "birmingham city", "wrexham", "charlton", "huddersfield", "rotherham",
  // Spain
  "real betis", "betis", "celta", "celta vigo", "osasuna", "getafe", "valencia", "mallorca", "girona", "rayo vallecano", "alaves", "deportivo alaves", "espanyol", "las palmas", "leganes", "valladolid", "real valladolid",
  "elche", "levante", "oviedo", "real oviedo", "almeria", "granada", "cadiz", "sporting gijon", "zaragoza", "racing santander", "eibar", "malaga", "tenerife", "real madrid castilla", "barcelona b",
  // Italy
  "torino", "bologna", "udinese", "genoa", "sampdoria", "cagliari", "lecce", "verona", "hellas verona", "empoli", "parma", "como", "venezia", "monza", "sassuolo", "cremonese", "pisa", "spezia", "palermo", "bari", "salernitana",
  "frosinone", "brescia", "cesena", "sudtirol", "reggiana",
  // Germany
  "union berlin", "freiburg", "sc freiburg", "hoffenheim", "werder bremen", "bremen", "wolfsburg", "vfl wolfsburg", "mainz", "borussia monchengladbach", "monchengladbach", "gladbach", "augsburg", "stuttgart", "vfb stuttgart",
  "heidenheim", "st pauli", "holstein kiel", "bochum", "hamburg", "hamburger sv", "hertha", "hertha berlin", "schalke", "koln", "fc koln", "cologne", "dusseldorf", "fortuna dusseldorf", "hannover", "nurnberg", "darmstadt",
  "eintracht frankfurt", "frankfurt", "bayern", "rb leipzig",
  // France
  "lille", "losc", "nice", "ogc nice", "lens", "rc lens", "rennes", "stade rennais", "strasbourg", "nantes", "toulouse", "reims", "stade de reims", "montpellier", "brest", "stade brestois", "le havre", "auxerre", "angers",
  "lorient", "metz", "saint etienne", "paris fc", "troyes", "bordeaux", "clermont",
  // Turkey
  "galatasaray", "fenerbahce", "besiktas", "trabzonspor", "basaksehir", "istanbul basaksehir", "samsunspor", "kasimpasa", "konyaspor", "antalyaspor", "alanyaspor", "sivasspor", "goztepe", "caykur rizespor", "rizespor",
  "eyupspor", "kayserispor", "gaziantep", "bodrum", "hatayspor", "adana demirspor", "genclerbirligi", "ankaragucu", "fatih karagumruk", "karagumruk", "kocaelispor", "bursaspor", "amedspor", "super lig",
  // Netherlands, Belgium, Portugal
  "feyenoord", "az alkmaar", "az", "twente", "fc twente", "utrecht", "fc utrecht", "vitesse", "heerenveen", "groningen", "go ahead eagles", "sparta rotterdam", "nec nijmegen", "willem ii", "fortuna sittard", "pec zwolle",
  "club brugge", "anderlecht", "genk", "gent", "union saint gilloise", "royal union", "standard liege", "antwerp", "mechelen", "cercle brugge", "westerlo", "charleroi", "kv kortrijk", "oostende",
  "braga", "sc braga", "vitoria guimaraes", "guimaraes", "famalicao", "boavista", "casa pia", "estoril", "rio ave", "gil vicente", "arouca", "moreirense", "santa clara", "nacional madeira", "farense", "maritimo",
  // Scotland, Ireland, Wales
  "hearts", "hibernian", "hibs", "aberdeen", "dundee", "dundee united", "kilmarnock", "motherwell", "st mirren", "st johnstone", "ross county", "livingston", "shamrock rovers", "dundalk", "bohemians",
  // Austria, Switzerland, Czechia, Poland and the rest of central and eastern Europe
  "red bull salzburg", "salzburg", "rapid wien", "rapid vienna", "sturm graz", "lask", "austria wien", "wolfsberger", "young boys", "basel", "fc basel", "zurich", "fc zurich", "servette", "lugano", "grasshoppers", "st gallen",
  "sparta prague", "slavia prague", "viktoria plzen", "banik ostrava", "legia warsaw", "legia warszawa", "lech poznan", "rakow", "jagiellonia", "wisla krakow", "slovan bratislava", "ferencvaros", "mol fehervar",
  "red star belgrade", "crvena zvezda", "partizan", "dinamo zagreb", "hajduk split", "rijeka", "shakhtar", "shakhtar donetsk", "dynamo kyiv", "dynamo kiev", "dnipro", "zorya", "cluj", "cfr cluj", "fcsb", "steaua",
  "universitatea craiova", "rapid bucharest", "cska sofia", "ludogorets", "levski sofia", "cska moscow", "spartak moscow", "zenit", "lokomotiv moscow", "dynamo moscow", "krasnodar", "maccabi tel aviv", "maccabi haifa",
  "hapoel beer sheva", "sheriff tiraspol", "qarabag", "astana", "ludogorets razgrad", "dinamo tbilisi", "dinamo minsk",
  // Greece, Cyprus, Scandinavia
  "olympiacos", "olympiakos", "panathinaikos", "aek athens", "aek", "paok", "aris", "aris thessaloniki", "ofi crete", "apoel", "omonia", "anorthosis", "copenhagen", "fc copenhagen", "midtjylland", "brondby", "aarhus", "agf",
  "bodo glimt", "bodo", "molde", "rosenborg", "brann", "viking", "malmo", "malmo ff", "djurgarden", "aik", "hammarby", "ifk goteborg", "elfsborg", "hjk", "helsinki",
]);

/** Everything the lexicon says is European, besides the clubs of OUTSIDE_LEXICON. */
function lexiconRegion(club: string): Region | undefined {
  const id = findClubs(club)[0];
  if (!id) return undefined;
  return OUTSIDE_LEXICON.has(id) ? "outside" : "europe";
}

/**
 * Region of a buying club. `context` (the item's own words) is only looked at for a club on no list. Order: the non-European names first ("Atletico Mineiro"
 * would otherwise match Atletico Madrid), then the lexicon, then the European list, then the words of the item, else "unknown".
 */
export function clubRegion(club: string | null | undefined, context = ""): Region {
  if (!club) return "unknown";
  const w = words(club);
  if (OUTSIDE.test(w)) return "outside";
  const lex = lexiconRegion(club);
  if (lex) return lex;
  if (EUROPE.test(w)) return "europe";
  return OUTSIDE_WORDS.test(`${fold(club)} ${fold(context)}`) ? "outside" : "unknown";
}

/** Ranking bonus for a buying club in Europe (Turkey included): a small push, applied after the score threshold (it never lets a weak deal in). */
export const EUROPE_BONUS = 1;
export const regionBonus = (club: string | null | undefined, context = ""): number => (clubRegion(club, context) === "europe" ? EUROPE_BONUS : 0);

/** Average daily Wikipedia views from which a player is a "star" (rank.ts fameWord), enough on its own. */
export const BIG_VIEWS = 5_000;
/** Lower bar for a player of an elite or major club (clubTier >= 2): his club already says he is not a nobody. */
export const CLUB_BACKED_VIEWS = 2_000;

/** The largest stated amount (bid, asking price, fee, market value) reaches the "star" money of caption.ts (about EUR 50M). */
const bigMoney = (m: DealMoney | undefined): boolean => [m?.fee, m?.bid, m?.asking, m?.value].some((a) => !!a && a.millions >= STAR_MILLIONS[a.currency]);

export interface BigPlayerInput {
  /** Average daily English Wikipedia views of the player over 30 days (resolve.ts averageViews); 0 = unknown. */
  views: number;
  /** The club he plays for now, as the item says it. */
  fromClub?: string | null;
  money?: DealMoney;
}

/** Is the player big enough for a club outside Europe? Yes when: >= 5,000 views a day (a "star"), or a stated amount of about EUR 50M or more, or he plays for an elite or major club and has >= 2,000 views a day. */
export function bigPlayer(i: BigPlayerInput): { big: boolean; why: string } {
  if (i.views >= BIG_VIEWS) return { big: true, why: `${Math.round(i.views)} views/day` };
  if (bigMoney(i.money)) return { big: true, why: "a stated amount of about EUR 50M or more" };
  if (clubTier(i.fromClub) >= 2 && i.views >= CLUB_BACKED_VIEWS) return { big: true, why: `${i.fromClub} player with ${Math.round(i.views)} views/day` };
  return { big: false, why: `${Math.round(i.views)} views/day, no star money, no elite club behind him` };
}

/** The region rule for one candidate once its views are known: Europe passes; any other club (outside or unknown) needs a big player. */
export function regionGate(c: Pick<Candidate, "cls" | "item" | "money">, views: number): { ok: boolean; region: Region; why: string } {
  const region = clubRegion(c.cls.toClub, `${c.item.title} ${c.item.summary}`);
  if (region === "europe") return { ok: true, region, why: "European club" };
  const b = bigPlayer({ views, fromClub: c.cls.fromClub, money: c.money });
  return { ok: b.big, region, why: b.big ? `${region === "outside" ? "club outside Europe" : "club not known"}, big player (${b.why})` : `${region === "outside" ? "club outside Europe" : "club not known"} and not a big player (${b.why})` };
}
