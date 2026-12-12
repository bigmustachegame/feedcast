// Editable domain data: clubs (colors only, never crests), people, keyword weights.
// All aliases are written in folded form (see util/text.ts fold): ASCII, lowercase.

import type { TagKind } from "../types.js";

export interface Club {
  id: string;
  /** Display name. */
  name: string;
  aliases: string[];
  /** Brand colors, used only as plain color fills. Never draw a crest. */
  colors: { primary: string; secondary: string };
  /** elite = global top clubs (+16), major = strong clubs of the big leagues (+8), other = no boost (colors only). */
  tier: "elite" | "major" | "other";
}

/** League hashtag per club id (used for the league slot of the hashtags). */
export const CLUB_LEAGUE_TAG: Record<string, string> = {
  ...Object.fromEntries(["manutd", "mancity", "liverpool", "arsenal", "chelsea", "tottenham", "newcastle", "astonvilla", "westham", "brighton"].map((id) => [id, "#PremierLeague"])),
  ...Object.fromEntries(["realmadrid", "barcelona", "atletico", "sevilla", "athletic", "realsociedad", "villarreal"].map((id) => [id, "#LaLiga"])),
  ...Object.fromEntries(["juventus", "inter", "acmilan", "napoli", "roma", "lazio", "atalanta", "fiorentina"].map((id) => [id, "#SerieA"])),
  ...Object.fromEntries(["bayern", "dortmund", "leverkusen", "leipzig"].map((id) => [id, "#Bundesliga"])),
  ...Object.fromEntries(["psg", "marseille", "monaco", "lyon"].map((id) => [id, "#Ligue1"])),
  ...Object.fromEntries(["benfica", "porto", "sporting"].map((id) => [id, "#PrimeiraLiga"])),
  ...Object.fromEntries(["ajax", "psv"].map((id) => [id, "#Eredivisie"])),
  ...Object.fromEntries(["alhilal", "alnassr"].map((id) => [id, "#SaudiProLeague"])),
  intermiami: "#MLS",
  ...Object.fromEntries(["galatasaray", "fenerbahce", "besiktas"].map((id) => [id, "#SuperLig"])),
  ...Object.fromEntries(["celtic", "rangers"].map((id) => [id, "#ScottishPremiership"])),
};

/** Competition words (folded) -> hashtag, for stories whose text names the competition. */
export const COMPETITION_TAGS: { re: RegExp; tag: string }[] = [
  { re: /\bchampions league\b/, tag: "#ChampionsLeague" },
  { re: /\beuropa league\b/, tag: "#EuropaLeague" },
  { re: /\bconference league\b/, tag: "#ConferenceLeague" },
  { re: /\bworld cup\b/, tag: "#WorldCup" },
  { re: /\bpremier league\b/, tag: "#PremierLeague" },
  { re: /\bla ?liga\b/, tag: "#LaLiga" },
  { re: /\bserie a\b/, tag: "#SerieA" },
  { re: /\bbundesliga\b/, tag: "#Bundesliga" },
  { re: /\bligue 1\b/, tag: "#Ligue1" },
  { re: /\bsuper lig\b/, tag: "#SuperLig" },
  { re: /\b(fa cup|carabao cup)\b/, tag: "#FACup" },
  { re: /\bcopa del rey\b/, tag: "#CopaDelRey" },
];

export const CLUBS: Club[] = [
  // Elite
  { id: "realmadrid", name: "Real Madrid", aliases: ["real madrid", "los blancos"], colors: { primary: "#F5F5F5", secondary: "#FEBE10" }, tier: "elite" },
  { id: "barcelona", name: "Barcelona", aliases: ["barcelona", "barca"], colors: { primary: "#A50044", secondary: "#004D98" }, tier: "elite" },
  { id: "atletico", name: "Atlético Madrid", aliases: ["atletico madrid", "atletico"], colors: { primary: "#CB3524", secondary: "#272E61" }, tier: "elite" },
  { id: "manutd", name: "Manchester United", aliases: ["manchester united", "man united", "man utd", "manchester utd"], colors: { primary: "#DA291C", secondary: "#FBE122" }, tier: "elite" },
  { id: "mancity", name: "Manchester City", aliases: ["manchester city", "man city"], colors: { primary: "#6CABDD", secondary: "#1C2C5B" }, tier: "elite" },
  { id: "liverpool", name: "Liverpool", aliases: ["liverpool"], colors: { primary: "#C8102E", secondary: "#F6EB61" }, tier: "elite" },
  { id: "arsenal", name: "Arsenal", aliases: ["arsenal"], colors: { primary: "#EF0107", secondary: "#FFFFFF" }, tier: "elite" },
  { id: "chelsea", name: "Chelsea", aliases: ["chelsea"], colors: { primary: "#034694", secondary: "#FFFFFF" }, tier: "elite" },
  { id: "tottenham", name: "Tottenham", aliases: ["tottenham", "spurs"], colors: { primary: "#132257", secondary: "#FFFFFF" }, tier: "elite" },
  { id: "bayern", name: "Bayern Munich", aliases: ["bayern munich", "bayern munchen", "bayern"], colors: { primary: "#DC052D", secondary: "#0066B2" }, tier: "elite" },
  { id: "dortmund", name: "Borussia Dortmund", aliases: ["borussia dortmund", "dortmund"], colors: { primary: "#FDE100", secondary: "#111111" }, tier: "elite" },
  { id: "psg", name: "Paris Saint-Germain", aliases: ["paris saint-germain", "paris saint germain", "psg"], colors: { primary: "#004170", secondary: "#DA291C" }, tier: "elite" },
  { id: "juventus", name: "Juventus", aliases: ["juventus", "juve"], colors: { primary: "#F2F2F2", secondary: "#111111" }, tier: "elite" },
  { id: "inter", name: "Inter Milan", aliases: ["inter milan", "internazionale", "inter"], colors: { primary: "#0068A8", secondary: "#111111" }, tier: "elite" },
  { id: "acmilan", name: "AC Milan", aliases: ["ac milan", "milan"], colors: { primary: "#FB090B", secondary: "#111111" }, tier: "elite" },
  { id: "napoli", name: "Napoli", aliases: ["napoli"], colors: { primary: "#12A0D7", secondary: "#FFFFFF" }, tier: "elite" },
  // Major
  { id: "newcastle", name: "Newcastle United", aliases: ["newcastle united", "newcastle"], colors: { primary: "#241F20", secondary: "#FFFFFF" }, tier: "major" },
  { id: "astonvilla", name: "Aston Villa", aliases: ["aston villa"], colors: { primary: "#670E36", secondary: "#95BFE5" }, tier: "major" },
  { id: "westham", name: "West Ham", aliases: ["west ham"], colors: { primary: "#7A263A", secondary: "#1BB1E7" }, tier: "major" },
  { id: "brighton", name: "Brighton", aliases: ["brighton"], colors: { primary: "#0057B8", secondary: "#FFFFFF" }, tier: "major" },
  { id: "leverkusen", name: "Bayer Leverkusen", aliases: ["bayer leverkusen", "leverkusen"], colors: { primary: "#E32221", secondary: "#111111" }, tier: "major" },
  { id: "leipzig", name: "RB Leipzig", aliases: ["rb leipzig", "leipzig"], colors: { primary: "#DD0741", secondary: "#001F47" }, tier: "major" },
  { id: "roma", name: "Roma", aliases: ["as roma", "roma"], colors: { primary: "#8E1F2F", secondary: "#F0BC42" }, tier: "major" },
  { id: "lazio", name: "Lazio", aliases: ["lazio"], colors: { primary: "#87D8F7", secondary: "#FFFFFF" }, tier: "major" },
  { id: "atalanta", name: "Atalanta", aliases: ["atalanta"], colors: { primary: "#1E71B8", secondary: "#111111" }, tier: "major" },
  { id: "fiorentina", name: "Fiorentina", aliases: ["fiorentina"], colors: { primary: "#4B2E83", secondary: "#FFFFFF" }, tier: "major" },
  { id: "sevilla", name: "Sevilla", aliases: ["sevilla"], colors: { primary: "#D71920", secondary: "#FFFFFF" }, tier: "major" },
  { id: "athletic", name: "Athletic Club", aliases: ["athletic club", "athletic bilbao"], colors: { primary: "#EE2523", secondary: "#FFFFFF" }, tier: "major" },
  { id: "realsociedad", name: "Real Sociedad", aliases: ["real sociedad"], colors: { primary: "#0067B1", secondary: "#FFFFFF" }, tier: "major" },
  { id: "villarreal", name: "Villarreal", aliases: ["villarreal"], colors: { primary: "#FBE10F", secondary: "#005187" }, tier: "major" },
  { id: "marseille", name: "Marseille", aliases: ["marseille", "olympique de marseille"], colors: { primary: "#2FAEE0", secondary: "#FFFFFF" }, tier: "major" },
  { id: "monaco", name: "Monaco", aliases: ["as monaco", "monaco"], colors: { primary: "#E51B22", secondary: "#FFFFFF" }, tier: "major" },
  { id: "lyon", name: "Lyon", aliases: ["olympique lyonnais", "lyon"], colors: { primary: "#1B3E94", secondary: "#E51B22" }, tier: "major" },
  { id: "benfica", name: "Benfica", aliases: ["benfica"], colors: { primary: "#E83030", secondary: "#FFFFFF" }, tier: "major" },
  { id: "porto", name: "Porto", aliases: ["fc porto", "porto"], colors: { primary: "#003A8F", secondary: "#FFFFFF" }, tier: "major" },
  { id: "sporting", name: "Sporting CP", aliases: ["sporting cp", "sporting lisbon"], colors: { primary: "#007A3D", secondary: "#FFFFFF" }, tier: "major" },
  { id: "ajax", name: "Ajax", aliases: ["ajax"], colors: { primary: "#D2122E", secondary: "#FFFFFF" }, tier: "major" },
  { id: "psv", name: "PSV", aliases: ["psv eindhoven", "psv"], colors: { primary: "#ED1C24", secondary: "#FFFFFF" }, tier: "major" },
  { id: "alhilal", name: "Al-Hilal", aliases: ["al-hilal", "al hilal"], colors: { primary: "#0055A4", secondary: "#FFFFFF" }, tier: "major" },
  { id: "alnassr", name: "Al-Nassr", aliases: ["al-nassr", "al nassr"], colors: { primary: "#FFD100", secondary: "#1B2A6B" }, tier: "major" },
  { id: "intermiami", name: "Inter Miami", aliases: ["inter miami"], colors: { primary: "#F7B5CD", secondary: "#231F20" }, tier: "major" },
  // Other: colors only, no score boost (Turkish clubs get no special treatment)
  { id: "galatasaray", name: "Galatasaray", aliases: ["galatasaray"], colors: { primary: "#A90432", secondary: "#FDB913" }, tier: "other" },
  { id: "fenerbahce", name: "Fenerbahçe", aliases: ["fenerbahce"], colors: { primary: "#0A2A6B", secondary: "#FFED00" }, tier: "other" },
  { id: "besiktas", name: "Beşiktaş", aliases: ["besiktas"], colors: { primary: "#1B1B1F", secondary: "#FFFFFF" }, tier: "other" },
  { id: "celtic", name: "Celtic", aliases: ["celtic"], colors: { primary: "#16974A", secondary: "#FFFFFF" }, tier: "other" },
  { id: "rangers", name: "Rangers", aliases: ["rangers"], colors: { primary: "#1B458F", secondary: "#FFFFFF" }, tier: "other" },
];

/** National teams. A story about one of them gets a small boost (world stage). */
export const NATIONS = [
  "england", "france", "spain", "germany", "italy", "portugal", "netherlands", "belgium", "brazil", "argentina",
  "uruguay", "croatia", "morocco", "usmnt", "mexico", "japan", "senegal", "nigeria",
];

/** Players and coaches that move the needle worldwide (folded). */
export const NOTABLE_PEOPLE = [
  "mbappe", "haaland", "messi", "ronaldo", "salah", "vinicius", "bellingham", "yamal", "lewandowski", "harry kane",
  "saka", "musiala", "wirtz", "de bruyne", "rodri", "pedri", "raphinha", "osimhen", "lautaro",
  "rashford", "foden", "cole palmer", "odegaard", "van dijk", "courtois", "modric", "neymar",
  "griezmann", "kvaratskhelia", "donnarumma", "dembele", "olise", "gyokeres", "isak",
  "endrick", "camavinga", "tchouameni", "valverde", "alexander-arnold", "bruno fernandes",
  "guardiola", "ancelotti", "arne slot", "arteta", "hansi flick", "xabi alonso", "mourinho", "klopp", "simeone", "luis enrique",
  "tuchel", "amorim", "pochettino", "zidane", "conte", "mainoo", "zubimendi", "olmo", "julian alvarez",
  "szoboszlai", "nico williams",
];

export const REPORTERS = [
  "Fabrizio Romano", "Nicolo Schira", "Gianluca Di Marzio", "David Ornstein", "Matteo Moretto", "Florian Plettenberg",
  "Sacha Tavolieri", "Mohamed Bouhafsi", "Rudy Galetti", "Santi Aouna", "Ben Jacobs", "Jacque Talbot", "Pete O'Rourke",
];

export const BIG_PUBLISHERS = ["the athletic", "bbc", "sky sports", "guardian", "espn", "reuters", "cbs sports", "associated press", "l'equipe", "marca", "gazzetta", "sky sport"];

/** Folded text that announces a completed move/appointment. Used for scoring and to police the OFFICIAL tag. */
export const OFFICIAL_RE =
  /(\bofficially (announce\w*|confirm\w*|sign\w*|join\w*|unveil\w*|appoint\w*|complete\w*|extend\w*)|\bofficial[:!]|\bdelighted to announce|\b(has been|is|are) (officially )?(announced|unveiled|confirmed) as|\bunveil(s|ed)\b|\bsigns? (a )?(new )?(contract|deal)\b|\bsigns? (for|with) |\bcompletes? (the )?(signing|transfer|move|capture)\b|\bofficial (statement|announcement|confirmation)\b|\bannounce[sd]? (the )?(signing|arrival|departure|appointment|exit)\b|\bappointed as (head coach|manager)|\bparts? ways with)/;

// Matching is on folded text. Each rule counts once, per item (the best single item counts, see score.ts).
export const SCORE_RULES: { re: RegExp; points: number; label: string; tag?: TagKind }[] = [
  { re: OFFICIAL_RE, points: 35, label: "official", tag: "official" },
  { re: /\b(agree[sd]?|agreement|fee agreed|terms agreed|personal terms|medical|in principle|deal (done|agreed|reached|close)|verbal (agreement|offer)|close to (signing|joining|agreeing)|set to (sign|join))\b/, points: 22, label: "advanced talks", tag: "transfer" },
  { re: /\b(bid|offer(ed|s)?|interested|interest|target|enquiry|approach(ed)?|negotiat\w*|talks?|monitoring|eyeing|wants?|considering|linked|race for|battle for)\b/, points: 10, label: "interest", tag: "report" },
  { re: /\b(transfer\w*|signs(?! of)|sign(ed|ing)?|loan|contract|release clause|swap|free agent|renew\w*|extension|buy[- ]?out)\b/, points: 12, label: "transfer terms", tag: "report" },
  { re: /\b(sacked|sack|appointed|new manager|new head coach|resign\w*|steps? down|dismissed)\b/, points: 14, label: "coach change", tag: "news" },
  { re: /\b(injur\w*|ruled out|sidelined|surgery|hamstring|acl|ligament|fracture|set to miss|out for|blow for|scan|strain|setback)\b/, points: 14, label: "injury", tag: "injury" },
  { re: /\b(champions league|europa league|conference league|world cup|euro 20\d\d|nations league|copa america|afcon|club world cup|qualifier|qualif\w+|clasico|derby)\b/, points: 6, label: "big competition" },
  { re: /\b(beat|beats|defeat\w*|draw(s|n)?|thrash\w*|won|wins|loses?|lost|stun\w*|knock\w* out|reach(es)? the (final|semi))\b/, points: 6, label: "result", tag: "match" },
  { re: /\b(official|confirm(s|ed)?|announce[sd]?)\b/, points: 6, label: "confirmation words" },
];

/** Headlines that are not news items we want (previews, TV guides, ads, quizzes, tips, other sports). */
export const JUNK_RE =
  /\b(live:|live updates|live blog|live stream|how to watch|watch live|tv channel|kick-?off time|what time|team news|line-?ups?|starting (xi|11|eleven|line-?up)|confirmed (xi|team|line-?up)|predicted (xi|team)|squad (for|list|named|announced|selection|news|update|revealed|vs|v|against|to face)|name[sd]? [a-z0-9' -]{0,40}squad|(travelling|matchday|match day|provisional|final|full) squad|injury list|predictions?|player ratings|ratings|match preview|previews?|live|blog|talking points|what we learned|winners and losers|takeaways|mailbag|podcast|in pictures|gallery|fixtures|standings|league table|fantasy|fpl|gameweek|quiz|horoscope|wordle|tips|best (players|xi)|ranked|power rankings|as it happened|minute by minute|transfer window live|where to watch|free stream|basketball|nba|nfl|rugby|cricket|tennis|golf|formula 1|f1|motogp|boxing|ufc|olympic\w*|athletics|darts|snooker|netball|women'?s (super league|world cup))\b/;

/** Directory and listing pages ("Premier League (KZ) - Confirmed Transfers"): a page about a list, not a news story. Folded text. */
export const LISTING_RE =
  /\b(confirmed transfers?|transfers? list|list of transfers|all transfers|all (the )?latest transfers|transfers? (in|out)( and (in|out))?|incomings? (and|&) outgoings?|transfers? (hub|centre|center|tracker|archive|database|summary|overview)|(latest|recent|all|summer|winter|january) transfers?( (news|summary|overview|round-?up))?\s*$)/;
/** Youth, amateur and regional football. Allowed only when a major club is named (Arsenal U21). Folded text. */
export const YOUTH_RE = /\b(u-?(15|16|17|18|19|20|21|23)s?|under-?(15|16|17|18|19|20|21|23)s?|amateurs?|regional(liga)?|oberliga|sunday league|non-?league|reserves?|youth team)\b/;

// Applied to FOLDED text (ASCII, lowercase). Deliberately broad: a false positive only skips one story.
export const BETTING_RE =
  /(\bbahis\w*|\bbet(s|ting)?\b|\bbettors?\b|\bbetano\b|\bbet365\b|\bbetway\b|\b1xbet\b|\bbwin\b|\bcasino\w*|\bkumar\w*|\bodds\b|\boddschecker\b|\bbookmaker\w*|\bbookie\w*|\bgambl\w*|\bsportsbook\b|\bwager\w*|\bparlay\b|\bsponsor\w*|\bpromos?\b|\bpromo codes?\b|\bpromotional\b|\bfree bets?\b|\bslot (games?|machines?)\b|\biddaa\b|\bnesine\b|\bmisli\b|\btipsters?\b|\bpaddy power\b|\bwilliam hill\b|\bladbrokes\b|\bbetfair\b|\bunibet\b|\bskybet\b|\bsky bet\b|\bpoker\b|\blottery\b|\bloto\b|\bstake\.com\b|\bbetmgm\b|\bdraftkings\b|\bfanduel\b|\bbetsson\b|\bbetboo\b|\bbetist\b|\bbets10\b|\btipobet\b|\bsuperbet\b|\bbetturkey\b|\bbetfred\b|\bparimatch\b|\b888sport\b)/;
