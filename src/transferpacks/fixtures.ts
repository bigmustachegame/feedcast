// `--fixture` mode: three real items (plus demo rows for the other stages and for the money line, see below) recorded from the live feeds on 2026-12-13 (headline and snippet exactly as the feeds gave them) with the
// classifier answer that Gemini is expected to give for them, written by hand. The answer goes through the same validation as a live
// answer (evidence quote must be verbatim, stage wording, names in the text), so the fixture exercises everything except the model call.

import type { Classify } from "./classify.js";
import type { ItemSnapshot } from "./types.js";

interface FixtureRow {
  item: Omit<ItemSnapshot, "id" | "publishedAt"> & { hoursAgo: number };
  answer: Record<string, unknown>;
}

const rows: FixtureRow[] = [
  {
    item: { feedId: "tp-romano", title: "Romano: Kevin De Bruyne plans to leave Napoli in January, PSV Eindhoven bid €3m", summary: "", link: "", source: "Google News", hoursAgo: 22, trust: 7, reporter: "Fabrizio Romano" },
    answer: { player: "Kevin De Bruyne", fromClub: "Napoli", toClub: "PSV Eindhoven", position: "MID", role: "midfielder", nationality: "Belgium", stage: "HOT", quote: "Kevin De Bruyne plans to leave Napoli in January, PSV Eindhoven bid €3m", bid: { amount: 3, currency: "EUR" } },
  },
  {
    item: { feedId: "tp-plettenberg", title: "David Raum: Man United eyeing left-footed genius who captains RB Leipzig", summary: "", link: "", source: "Google News", hoursAgo: 19, trust: 7, reporter: "Florian Plettenberg" },
    answer: { player: "David Raum", fromClub: "RB Leipzig", toClub: "Manchester United", position: "DEF", role: "full-back", nationality: null, stage: "WARM", quote: "Man United eyeing left-footed genius who captains RB Leipzig" },
  },
  {
    item: { feedId: "football365", title: "Man Utd told chances of signing Victor Osimhen amid claims he ‘wants’ transfer – ‘anything could happen’", summary: "A couple of reporters have revealed Manchester United’s chances of signing Galatasaray striker Victor Osimhen in January.", link: "", source: "Football365", hoursAgo: 5, trust: 6 },
    // The model overreaches here (HOT); the evidence rule must bring it back to WARM: "chances of signing" is interest, not a bid.
    answer: { player: "Victor Osimhen", fromClub: "Galatasaray", toClub: "Manchester United", position: "FWD", role: "striker", nationality: "Nigeria", stage: "HOT", quote: "Man Utd told chances of signing Victor Osimhen amid claims he ‘wants’ transfer" },
  },
  // Demo rows (written for the sound / cover review, not recorded): they complete the five stages, so every mood of the music can be heard.
  {
    item: { feedId: "tp-demo-cold", title: "Mikel Merino rejects Juventus approach as talks collapse", summary: "", link: "", source: "Demo", hoursAgo: 4, trust: 7, reporter: "Fabrizio Romano" },
    answer: { player: "Mikel Merino", fromClub: "Arsenal", toClub: "Juventus", position: "MID", role: "midfielder", nationality: "Spain", stage: "COLD", quote: "Mikel Merino rejects Juventus approach as talks collapse" },
  },
  {
    item: { feedId: "tp-demo-sealed", title: "Rafael Leão: agreement reached with Chelsea, medical booked", summary: "", link: "", source: "Demo", hoursAgo: 3, trust: 7, reporter: "Fabrizio Romano" },
    answer: { player: "Rafael Leão", fromClub: "AC Milan", toClub: "Chelsea", position: "FWD", role: "winger", nationality: "Portugal", stage: "SEALED", quote: "agreement reached with Chelsea, medical booked" },
  },
  {
    // PACKED with the agreed fee and add-ons: the card shows "FEE €80M (+€10M)".
    item: { feedId: "tp-demo-packed", title: "Official: Chelsea announce signing of Ronald Araújo for €80m plus €10m in add-ons", summary: "", link: "", source: "Demo", hoursAgo: 2, trust: 7, reporter: "David Ornstein" },
    answer: { player: "Ronald Araújo", fromClub: "Barcelona", toClub: "Chelsea", position: "DEF", role: "centre-back", nationality: "Uruguay", stage: "PACKED", quote: "Official: Chelsea announce signing of Ronald Araújo for €80m plus €10m in add-ons", fee: { amount: 80, currency: "EUR", addOns: 10 } },
  },
  {
    // HOT with a bid and the selling club's asking price: "BID €80M · ASKING €100M". The model also invents a fee here; the stage rule drops it.
    item: { feedId: "tp-demo-bid", title: "Real Madrid submit €80m bid for Galatasaray striker Victor Osimhen, club asking €100m", summary: "", link: "", source: "Demo", hoursAgo: 1, trust: 7, reporter: "Fabrizio Romano" },
    answer: { player: "Victor Osimhen", fromClub: "Galatasaray", toClub: "Real Madrid", position: "FWD", role: "striker", nationality: "Nigeria", stage: "HOT", quote: "Real Madrid submit €80m bid for Galatasaray striker Victor Osimhen, club asking €100m", bid: { amount: 80, currency: "EUR" }, asking: { amount: 100, currency: "EUR" }, fee: { amount: 100, currency: "EUR" } },
  },
  // Pack demo rows (3 players, one buying club): the k9 theme opens ONE pack "3 CARDS INSIDE" for them, in the order of their score.
  {
    item: { feedId: "tp-demo-pack1", title: "Galatasaray submit €180m bid for Manchester City striker Erling Haaland", summary: "", link: "", source: "Demo", hoursAgo: 6, trust: 7, reporter: "Fabrizio Romano" },
    answer: { player: "Erling Haaland", fromClub: "Manchester City", toClub: "Galatasaray", position: "FWD", role: "striker", nationality: "Norway", stage: "HOT", quote: "Galatasaray submit €180m bid for Manchester City striker Erling Haaland", bid: { amount: 180, currency: "EUR" } },
  },
  {
    item: { feedId: "tp-demo-pack2", title: "Galatasaray interested in Barcelona winger Lamine Yamal, club asking €250m", summary: "", link: "", source: "Demo", hoursAgo: 7, trust: 7, reporter: "Fabrizio Romano" },
    answer: { player: "Lamine Yamal", fromClub: "Barcelona", toClub: "Galatasaray", position: "FWD", role: "winger", nationality: "Spain", stage: "WARM", quote: "Galatasaray interested in Barcelona winger Lamine Yamal", asking: { amount: 250, currency: "EUR" } },
  },
  {
    item: { feedId: "tp-demo-pack3", title: "Galatasaray agree €65m fee with Real Madrid for centre-back Éder Militão, medical booked", summary: "", link: "", source: "Demo", hoursAgo: 8, trust: 7, reporter: "Fabrizio Romano" },
    answer: { player: "Éder Militão", fromClub: "Real Madrid", toClub: "Galatasaray", position: "DEF", role: "centre-back", nationality: "Brazil", stage: "SEALED", quote: "Galatasaray agree €65m fee with Real Madrid for centre-back Éder Militão, medical booked", fee: { amount: 65, currency: "EUR" } },
  },
];

const id = (i: number) => `fixture-${i}`;

/** The recorded items, timestamped relative to `now` so the age limit still holds. */
export const fixtureItems = (now: Date): ItemSnapshot[] => rows.map((r, i) => ({ ...r.item, id: id(i), publishedAt: new Date(now.getTime() - r.item.hoursAgo * 3_600_000).toISOString() }));

/** Stands in for the Gemini call: answers for whichever fixture items are in the batch. */
export const fixtureClassify: Classify = async (items) => ({
  items: items.flatMap((it, index) => {
    const r = rows.find((_x, i) => id(i) === it.id);
    return r ? [{ index, ...r.answer }] : [];
  }),
});
