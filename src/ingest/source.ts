// Outlet names. Google News sometimes gives a bare domain ("www.footballtransfers.com") as the publisher; a post must
// never show that, and the summary may only credit the outlet that the source line names.

const DOMAIN_NAMES: Record<string, string> = {
  "footballtransfers.com": "FootballTransfers",
  "metro.co.uk": "Metro",
  "dailymail.co.uk": "Daily Mail",
  "mirror.co.uk": "Mirror",
  "thesun.co.uk": "The Sun",
  "telegraph.co.uk": "The Telegraph",
  "theguardian.com": "The Guardian",
  "independent.co.uk": "The Independent",
  "standard.co.uk": "Evening Standard",
  "express.co.uk": "Express",
  "bbc.co.uk": "BBC Sport",
  "bbc.com": "BBC Sport",
  "skysports.com": "Sky Sports",
  "espn.com": "ESPN",
  "espn.co.uk": "ESPN",
  "goal.com": "Goal",
  "90min.com": "90min",
  "teamtalk.com": "TEAMtalk",
  "caughtoffside.com": "Caught Offside",
  "football365.com": "Football365",
  "theathletic.com": "The Athletic",
  "fourfourtwo.com": "FourFourTwo",
  "sportsmole.co.uk": "Sports Mole",
  "givemesport.com": "GiveMeSport",
  "football.london": "football.london",
  "planetfootball.com": "Planet Football",
  "si.com": "Sports Illustrated",
  "cbssports.com": "CBS Sports",
  "foxsports.com": "Fox Sports",
  "talksport.com": "talkSPORT",
  "reuters.com": "Reuters",
  "apnews.com": "AP",
  "transfermarkt.com": "Transfermarkt",
  "transfermarkt.co.uk": "Transfermarkt",
  "eurosport.com": "Eurosport",
  "marca.com": "Marca",
  "as.com": "AS",
  "gazzetta.it": "La Gazzetta dello Sport",
  "lequipe.fr": "L'Equipe",
  "sport.es": "Sport",
  "mundodeportivo.com": "Mundo Deportivo",
};

/** Outlets the writer may mention, used to recognise an outlet name in a summary. */
export const KNOWN_OUTLETS = [...new Set(Object.values(DOMAIN_NAMES)), "BBC", "Sky Sports", "Sky Sport", "The Times", "Daily Express", "Guardian", "Telegraph", "Athletic", "Sky Sports News", "Daily Star", "Daily Record"];

const DOMAIN_RE = /^(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?:\/.*)?$/i;

/** True for a bare domain such as "www.footballtransfers.com" or "metro.co.uk". */
export function isDomain(name: string): boolean {
  return DOMAIN_RE.test(name.trim());
}

/** "www.footballtransfers.com" -> "FootballTransfers"; unknown domains lose www and the TLD ("www.acme.co.uk" -> "Acme"). Real names are unchanged. */
export function cleanSource(name: string): string {
  const raw = name.trim();
  const m = DOMAIN_RE.exec(raw);
  if (!m) return raw;
  const host = m[1].toLowerCase().replace(/^www\./, "");
  if (DOMAIN_NAMES[host]) return DOMAIN_NAMES[host];
  const labels = host.replace(/\.(co|com|org|net|ac)\.[a-z]{2}$/, "").replace(/\.[a-z]{2,}$/, "").split(".");
  const label = labels[labels.length - 1];
  return label ? label[0].toUpperCase() + label.slice(1) : raw;
}

/** Comparable form of an outlet name: "Metro.co.uk", "www.metro.co.uk" and "Metro" all give "metro". */
export function outletKey(name: string): string {
  return cleanSource(name)
    .toLowerCase()
    .replace(/^the\s+/, "")
    .replace(/[^a-z0-9]/g, "");
}
