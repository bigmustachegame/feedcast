// `--fixture` mode: three real items recorded from the live feeds on 2026-12-13 (headline and snippet exactly as the feeds gave them) with the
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
    answer: { player: "Kevin De Bruyne", fromClub: "Napoli", toClub: "PSV Eindhoven", position: "MID", role: "midfielder", nationality: "Belgium", stage: "HOT", quote: "Kevin De Bruyne plans to leave Napoli in January, PSV Eindhoven bid €3m" },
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
