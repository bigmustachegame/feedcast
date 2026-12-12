// Design check: renders fixture cards (no feeds, no LLM) into out/samples/.  npx tsx scripts/sample-cards.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { REPO_ROOT } from "../src/config.js";
import { CLUBS } from "../src/data/lexicon.js";
import { downloadPhoto, findPersonPhoto } from "../src/photo/commons.js";
import { loadBrand, renderCard } from "../src/render/card.js";

const out = resolve(REPO_ROOT, "out/samples");
mkdirSync(out, { recursive: true });
const brand = loadBrand();
const club = (id: string) => CLUBS.find((c) => c.id === id);

const haaland = await findPersonPhoto("Erling Haaland");
const cases = [
  { name: "1-photo", tag: "report" as const, headline: "Real Madrid interested in Haaland", summary: "Real Madrid have made contact over a possible move for the Manchester City striker, Sky Sports reports.", club: club("realmadrid"), photo: haaland, highlight: "Haaland", source: "Source: Sky Sports" },
  { name: "2-typo-transfer", tag: "transfer" as const, headline: "Arsenal agree €60m fee for Zubimendi", summary: "Fabrizio Romano reports that the clubs have agreed the fee, with personal terms still to be settled.", club: club("arsenal"), photo: null, highlight: "Zubimendi", source: "Source: Football365 · Fabrizio Romano" },
  { name: "3-typo-injury", tag: "injury" as const, headline: "Mbappé ruled out for three weeks", summary: "The forward suffered a hamstring injury in training, the club said in a statement.", club: club("realmadrid"), photo: null, highlight: "Mbappé", source: "Source: BBC Sport" },
  { name: "4-typo-long", tag: "official" as const, headline: "Barcelona open talks with Olmo over new contract", summary: "Barcelona have started contract talks with the midfielder, according to The Athletic.", club: club("barcelona"), photo: null, highlight: "Olmo", source: "Source: The Athletic" },
];
for (const c of cases) {
  const photo = c.photo ? await downloadPhoto(c.photo, resolve(out, `${c.name}.src.jpg`), c.name) : undefined;
  const jpg = await renderCard({ tag: c.tag, headline: c.headline, summary: c.summary, sourceLine: c.source, photoPath: photo?.localPath, photoCredit: photo?.creditLine, club: c.club, highlight: c.highlight, allowTypographic: true, brand });
  writeFileSync(resolve(out, `${c.name}.jpg`), jpg);
  console.log(c.name, jpg.length, photo?.creditLine ?? "(typographic)");
}
