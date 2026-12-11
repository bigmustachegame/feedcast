// Editable domain data: clubs (colors only, never crests), people, keyword weights.
// All aliases are written in folded form (see util/text.ts fold): ASCII, lowercase.

import type { TagKind } from "../types.js";

export interface Club {
  id: string;
  /** Turkish display name. */
  name: string;
  aliases: string[];
  /** Brand colors, used only as plain color fills. Never draw a crest. */
  colors: { primary: string; secondary: string };
  tier: "tr-top" | "tr" | "big";
}

export const CLUBS: Club[] = [
  { id: "galatasaray", name: "Galatasaray", aliases: ["galatasaray", "gs"], colors: { primary: "#A90432", secondary: "#FDB913" }, tier: "tr-top" },
  { id: "fenerbahce", name: "Fenerbahçe", aliases: ["fenerbahce", "fener"], colors: { primary: "#0A2A6B", secondary: "#FFED00" }, tier: "tr-top" },
  { id: "besiktas", name: "Beşiktaş", aliases: ["besiktas", "bjk"], colors: { primary: "#1B1B1F", secondary: "#FFFFFF" }, tier: "tr-top" },
  { id: "trabzonspor", name: "Trabzonspor", aliases: ["trabzonspor", "trabzon"], colors: { primary: "#7B1A38", secondary: "#00AEEF" }, tier: "tr-top" },
  { id: "basaksehir", name: "Başakşehir", aliases: ["basaksehir"], colors: { primary: "#F26B21", secondary: "#0B2545" }, tier: "tr" },
  { id: "samsunspor", name: "Samsunspor", aliases: ["samsunspor"], colors: { primary: "#C8102E", secondary: "#FFFFFF" }, tier: "tr" },
  { id: "goztepe", name: "Göztepe", aliases: ["goztepe"], colors: { primary: "#FFD100", secondary: "#C8102E" }, tier: "tr" },
  { id: "eyupspor", name: "Eyüpspor", aliases: ["eyupspor"], colors: { primary: "#5B2C83", secondary: "#FFD100" }, tier: "tr" },
  { id: "kasimpasa", name: "Kasımpaşa", aliases: ["kasimpasa"], colors: { primary: "#0B2A5B", secondary: "#FFFFFF" }, tier: "tr" },
  { id: "konyaspor", name: "Konyaspor", aliases: ["konyaspor"], colors: { primary: "#0E7A3B", secondary: "#FFFFFF" }, tier: "tr" },
  { id: "antalyaspor", name: "Antalyaspor", aliases: ["antalyaspor"], colors: { primary: "#D71920", secondary: "#FFFFFF" }, tier: "tr" },
  { id: "alanyaspor", name: "Alanyaspor", aliases: ["alanyaspor"], colors: { primary: "#F37021", secondary: "#0E7A3B" }, tier: "tr" },
  { id: "rizespor", name: "Rizespor", aliases: ["rizespor"], colors: { primary: "#0E7A3B", secondary: "#0A58CA" }, tier: "tr" },
  { id: "kayserispor", name: "Kayserispor", aliases: ["kayserispor"], colors: { primary: "#D71920", secondary: "#FFD100" }, tier: "tr" },
  { id: "gaziantep", name: "Gaziantep FK", aliases: ["gaziantep fk", "gaziantep"], colors: { primary: "#C8102E", secondary: "#111111" }, tier: "tr" },
  { id: "karagumruk", name: "Karagümrük", aliases: ["karagumruk"], colors: { primary: "#D71920", secondary: "#111111" }, tier: "tr" },
  { id: "kocaelispor", name: "Kocaelispor", aliases: ["kocaelispor"], colors: { primary: "#0E7A3B", secondary: "#111111" }, tier: "tr" },
  { id: "genclerbirligi", name: "Gençlerbirliği", aliases: ["genclerbirligi"], colors: { primary: "#D71920", secondary: "#111111" }, tier: "tr" },
  { id: "realmadrid", name: "Real Madrid", aliases: ["real madrid", "madrid"], colors: { primary: "#F5F5F5", secondary: "#FEBE10" }, tier: "big" },
  { id: "barcelona", name: "Barcelona", aliases: ["barcelona", "barca", "barselona"], colors: { primary: "#A50044", secondary: "#004D98" }, tier: "big" },
  { id: "atletico", name: "Atlético Madrid", aliases: ["atletico madrid", "atletico"], colors: { primary: "#CB3524", secondary: "#272E61" }, tier: "big" },
  { id: "manutd", name: "Manchester United", aliases: ["manchester united", "man united", "man utd", "manchester utd"], colors: { primary: "#DA291C", secondary: "#FBE122" }, tier: "big" },
  { id: "mancity", name: "Manchester City", aliases: ["manchester city", "man city"], colors: { primary: "#6CABDD", secondary: "#1C2C5B" }, tier: "big" },
  { id: "liverpool", name: "Liverpool", aliases: ["liverpool"], colors: { primary: "#C8102E", secondary: "#F6EB61" }, tier: "big" },
  { id: "arsenal", name: "Arsenal", aliases: ["arsenal"], colors: { primary: "#EF0107", secondary: "#FFFFFF" }, tier: "big" },
  { id: "chelsea", name: "Chelsea", aliases: ["chelsea"], colors: { primary: "#034694", secondary: "#FFFFFF" }, tier: "big" },
  { id: "tottenham", name: "Tottenham", aliases: ["tottenham", "spurs"], colors: { primary: "#132257", secondary: "#FFFFFF" }, tier: "big" },
  { id: "newcastle", name: "Newcastle", aliases: ["newcastle"], colors: { primary: "#241F20", secondary: "#FFFFFF" }, tier: "big" },
  { id: "bayern", name: "Bayern Münih", aliases: ["bayern munich", "bayern munih", "bayern"], colors: { primary: "#DC052D", secondary: "#0066B2" }, tier: "big" },
  { id: "dortmund", name: "Dortmund", aliases: ["dortmund", "borussia dortmund"], colors: { primary: "#FDE100", secondary: "#111111" }, tier: "big" },
  { id: "leverkusen", name: "Leverkusen", aliases: ["leverkusen"], colors: { primary: "#E32221", secondary: "#111111" }, tier: "big" },
  { id: "psg", name: "PSG", aliases: ["psg", "paris saint-germain", "paris saint germain"], colors: { primary: "#004170", secondary: "#DA291C" }, tier: "big" },
  { id: "juventus", name: "Juventus", aliases: ["juventus", "juve"], colors: { primary: "#F2F2F2", secondary: "#111111" }, tier: "big" },
  { id: "inter", name: "Inter", aliases: ["inter milan", "inter"], colors: { primary: "#0068A8", secondary: "#111111" }, tier: "big" },
  { id: "acmilan", name: "Milan", aliases: ["ac milan", "milan"], colors: { primary: "#FB090B", secondary: "#111111" }, tier: "big" },
  { id: "napoli", name: "Napoli", aliases: ["napoli"], colors: { primary: "#12A0D7", secondary: "#FFFFFF" }, tier: "big" },
  { id: "roma", name: "Roma", aliases: ["roma", "as roma"], colors: { primary: "#8E1F2F", secondary: "#F0BC42" }, tier: "big" },
  { id: "benfica", name: "Benfica", aliases: ["benfica"], colors: { primary: "#E83030", secondary: "#FFFFFF" }, tier: "big" },
  { id: "porto", name: "Porto", aliases: ["fc porto"], colors: { primary: "#003A8F", secondary: "#FFFFFF" }, tier: "big" },
  { id: "alhilal", name: "Al-Hilal", aliases: ["al-hilal", "al hilal"], colors: { primary: "#0055A4", secondary: "#FFFFFF" }, tier: "big" },
  { id: "alnassr", name: "Al-Nassr", aliases: ["al-nassr", "al nassr"], colors: { primary: "#FFD100", secondary: "#1B2A6B" }, tier: "big" },
];

/** Names that make a story more interesting to a Turkish audience (folded). */
export const NOTABLE_PEOPLE = [
  "mbappe", "haaland", "messi", "ronaldo", "salah", "vinicius", "bellingham", "yamal", "lewandowski", "kane",
  "osimhen", "icardi", "mertens", "dzeko", "tadic", "szymanski", "en-nesyri", "livakovic", "mourinho",
  "okan buruk", "guardiola", "ancelotti", "xabi alonso", "arda guler", "kenan yildiz", "hakan calhanoglu",
  "mauro icardi", "victor osimhen", "ferdi kadioglu", "cengiz under", "orkun kokcu", "baris alper",
];

export const REPORTERS = [
  "Fabrizio Romano", "Nicolo Schira", "Gianluca Di Marzio", "David Ornstein", "Ekrem Konur", "Matteo Moretto",
  "Florian Plettenberg", "Sacha Tavolieri", "Mohamed Bouhafsi", "Rudy Galetti", "Santi Aouna",
];

export const BIG_PUBLISHERS = ["the athletic", "bbc", "sky sports", "guardian", "espn", "anadolu", "reuters", "marca", "as.com", "l'equipe"];

/** Folded text that announces a completed move/appointment. Used for scoring and to police the RESMİ tag. */
export const OFFICIAL_RE =
  /(\bofficially (announce\w*|confirm\w*|sign\w*|join\w*|unveil\w*|appoint\w*|complete\w*)|\bofficial[:!]|\bresmen (acikla\w*|duyur\w*|imzala\w*|kadro\w*|transfer etti|renkler\w*|aramiza)|\bimzayi atti|\bimzaladi|\bkadrosuna kat(ti|ildi)\b|\bdelighted to announce|\b(has been|is|are) (officially )?(announced|unveiled|confirmed) as|\bunveil(s|ed)\b|\bsigns? (a )?(new )?(contract|deal)\b|\bcompletes? (the )?(signing|transfer|move)\b|\bofficial (statement|announcement|confirmation)\b|\bresmi aciklama|\bresmi internet sitesinden|\bimza toreni)/;

// Folded regexes. Each match adds its points once.
export const SCORE_RULES: { re: RegExp; points: number; label: string; tag?: TagKind }[] = [
  { re: /here we go/, points: 45, label: "here we go", tag: "hereWeGo" },
  // Strict: only an actual announcement may earn the RESMİ tag ("resmen bitti" is tabloid hype, not an announcement).
  { re: OFFICIAL_RE, points: 35, label: "official", tag: "official" },
  { re: /\b(official|confirm(s|ed)?|announce[sd]?|acikladi|duyurdu)\b/, points: 8, label: "confirmation words" },
  { re: /\b(agreement|agreed|agree[sd]?|anlast[iı]|anlasma|anlasmaya|mutabik|kesinles|medical|saglik kontrol|deal (done|agreed|reached)|verbal)\b/, points: 22, label: "advanced talks", tag: "transfer" },
  { re: /\b(bid|offer(ed|s)?|teklif|talip|interested|interest|ilgileniyor|ilgi|target|hedef|enquiry|approach|negotiat\w*|gorusme\w*|pazarlik)\b/, points: 10, label: "interest", tag: "rumour" },
  { re: /\b(transfer\w*|sign(s|ed|ing)?|loan|kiralik|bonservis|sozlesme|contract|release clause|fesih|clause|swap|takas|imza)\b/, points: 12, label: "transfer terms", tag: "rumour" },
  { re: /\b(sacked|appointed|goreve|gorevden|yeni teknik direktor|new manager|resign\w*|istifa)\b/, points: 12, label: "coach change", tag: "breaking" },
  { re: /\b(injur\w*|sakatlik\w*|ameliyat)\b/, points: 4, label: "injury" },
];

/** Headlines that are not news items we want (previews, TV guides, ads, quizzes). */
export const JUNK_RE =
  /\b(canli izle|canli yayin|hangi kanalda|sifresiz|muhtemel 11|ilk 11|maci ne zaman|mac ozeti|puan durumu|kac kac|live:|live updates|live blog|how to watch|watch live|tv channel|team news|predicted line-?up|predictions?|player ratings|match preview|fantasy|quiz|horoscope|burc|hava durumu|kupon|iddaa|gol kralligi|haftanin programi|weekend fixtures|what time|preview|transfer window live|as it happened|minute by minute|basketbol\w*|basketball|voleybol\w*|volleyball|nba|euroleague|handbol|hentbol|tenis|tennis|formula 1|motogp|boks|rugby|cricket|olimpiyat\w*|atletizm)\b/;

// Applied to FOLDED text (ASCII, lowercase). Deliberately broad: a false positive only skips one story.
export const BETTING_RE =
  /(\bbahis\w*|\bbahse\w*|\bbet(s|ting)?\b|\bbettors?\b|\bbetano\b|\bbet365\b|\bbetway\b|\b1xbet\b|\bbwin\b|\bcasino\w*|\bkumar\w*|\bodds\b|\boddschecker\b|\bbookmaker\w*|\bbookie\w*|\bgambl\w*|\bsportsbook\b|\bwager\w*|\bparlay\b|\bsponsor\w*|\bpromos?\b|\bpromo codes?\b|\bpromotional\b|\bpromosyon\w*|\bfree bets?\b|\bslot (oyun|machine)\w*|\biddaa\b|\bnesine\b|\bmisli\b|\btipsters?\b|\bkacak\b|\bpaddy power\b|\bwilliam hill\b|\bladbrokes\b|\bbetfair\b|\bunibet\b|\bskybet\b|\bsky bet\b|\bpoker\b|\blottery\b|\bloto\b|\bstake\.com\b|\bbetmgm\b|\bdraftkings\b|\bfanduel\b|\bbetsson\b|\bbetboo\b|\bbetist\b|\bbets10\b|\btipobet\b|\bsuperbet\b|\bbetturkey\b)/;
