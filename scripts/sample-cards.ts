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

const person = await findPersonPhoto("Okan Buruk");
const place = await findPersonPhoto("Mason Greenwood");
const cases = [
  { name: "1-person", tag: "official" as const, headline: "Okan Buruk yeni sözleşmeyi imzaladı", summary: "Galatasaray yönetimi teknik direktörle yeni sözleşme için anlaştı. Haberi The Athletic duyurdu.", club: club("galatasaray"), photo: person, source: "Kaynak: The Athletic · Fabrizio Romano" },
  { name: "2-person-fb", tag: "rumour" as const, headline: "Greenwood için PSG ve Chelsea devrede, Fenerbahçe kararlı", summary: "A Spor'un haberine göre sarı-lacivertliler orta saha için de iki isimle temas halinde. Henüz resmi bir açıklama yapılmadı.", club: club("fenerbahce"), photo: place, source: "Kaynak: A Spor" },
  { name: "3-typo", tag: "breaking" as const, headline: "Beşiktaş'ta teknik direktör kararı!", summary: "Siyah-beyazlı yönetim yeni teknik direktör konusunda son kararını verdi.", club: club("besiktas"), photo: null, source: "Kaynak: Habertürk" },
  { name: "4-typo-long", tag: "hereWeGo" as const, headline: "Arsenal Brezilyalı yıldız için resmi teklifini yaptı, görüşmeler sürüyor", summary: "Fabrizio Romano'ya göre Arsenal, oyuncunun kulübüyle masaya oturdu. Ücret ve süre konusunda görüşmeler devam ediyor.", club: club("arsenal"), photo: null, source: "Kaynak: Football365 · Fabrizio Romano" },
];
for (const c of cases) {
  const photo = c.photo ? await downloadPhoto(c.photo, resolve(out, `${c.name}.src.jpg`), c.name) : undefined;
  const jpg = await renderCard({ tag: c.tag, headline: c.headline, summary: c.summary, sourceLine: c.source, photoPath: photo?.localPath, photoCredit: photo?.creditLine, club: c.club, brand });
  writeFileSync(resolve(out, `${c.name}.jpg`), jpg);
  console.log(c.name, jpg.length, photo?.creditLine ?? "(typographic)");
}
