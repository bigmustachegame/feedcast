import assert from "node:assert/strict";
import { test } from "node:test";
import { captionFromRecord, moneyFromCaption, repostToFacebook } from "../src/transferpacks/fbRepost.js";
import { captionMoneyLine, type DealMoney } from "../src/transferpacks/money.js";
import type { PostRecord } from "../src/transferpacks/types.js";

const rec = (over: Partial<PostRecord> = {}): PostRecord => ({
  id: "20261214-tp721132",
  key: "v|osimhen>bayern",
  player: "Victor Osimhen",
  fromClub: "Galatasaray",
  toClub: "Bayern Munich",
  stage: "warm",
  evidence: "manual warm",
  caption: "Bayern Munich interested in Galatasaray forward Victor Osimhen\n\nStage: WARM (interest reported)\nReported fee: €105M.\nVictor Osimhen (27, Nigeria) has 233 club games and 139 goals.\n\n#transfers\n\nFollow @transferpacks",
  photo: { author: "", license: "", pageUrl: "" },
  postedAt: "2026-12-14T06:32:56.408Z",
  mediaId: "1",
  permalink: "p",
  threads: { at: "t", id: "T" },
  fb: { at: "t", error: "facebook: video 1 not ready after 60 polls" },
  yt: { at: "t", id: "Y" },
  ...over,
});

test("old stored caption is rebuilt in the current layout", () => {
  assert.equal(
    captionFromRecord(rec()),
    "👀 Bayern Munich is interested in Galatasaray's star Victor Osimhen\nReported fee: €105M. Galatasaray hasn't answered yet.\n\nStage: WARM 🟡 (interest reported)\n27-year-old Nigeria, 139 goals in 233 club games.\n\nIs €105M worth it for Osimhen? 👇\nFollow @transferpacks for daily transfer packs 📦\n\n#Osimhen #Galatasaray #FCBayern #Transfer #TransferNews",
  );
  const noMoney = captionFromRecord(rec({ caption: "x\n\nStage: WARM (interest reported)\nVinícius Júnior (26, Brazil) has 310 club games and 95 goals.\n\n#a", player: "Vinícius Júnior" }));
  assert.doesNotMatch(noMoney, /Reported/);
  assert.match(noMoney, /\n(26-year-old Brazil, 95 goals in 310 club games\.|95 goals in 310 club games at 26\.)\n/);
  assert.equal(captionFromRecord(rec()), captionFromRecord(rec()), "the same record always rebuilds the same caption");
  assert.deepEqual(moneyFromCaption("Reported bid: £45M. Asking price: £60M."), { bid: { currency: "GBP", millions: 45 }, asking: { currency: "GBP", millions: 60 } });
  assert.equal(moneyFromCaption("nothing"), undefined);
  // every wording captionMoneyLine can emit reads back
  const money: DealMoney[] = [{ fee: { currency: "EUR", millions: 105 } }, { bid: { currency: "GBP", millions: 45 } }, { asking: { currency: "USD", millions: 7.5 } }, { value: { currency: "EUR", millions: 200 } }, { value: { currency: "EUR", millions: 0.5 } }];
  for (const m of money) {
    for (const stage of ["warm", "hot", "sealed", "packed"] as const) {
      for (let v = 0; v < 3; v++) assert.deepEqual(moneyFromCaption(`x\n${captionMoneyLine(m, stage, v)} Galatasaray hasn't answered yet.\n\n#a`), m, `${stage} ${v}`);
    }
  }
  assert.deepEqual(moneyFromCaption("Valued at €200M by Transfermarkt."), { value: { currency: "EUR", millions: 200 } });
  assert.deepEqual(moneyFromCaption("Transfermarkt value: €200M."), { value: { currency: "EUR", millions: 200 } });
});

test("repostToFacebook: publishes the served reel with the new caption; refuses a post already on Facebook or a reel that is gone", async () => {
  const log = { info: () => {}, warn: () => {} };
  const creds = { pageId: "p", token: "t" };
  const ok = (async () => new Response(null, { status: 200, headers: { "content-type": "video/mp4" } })) as typeof fetch;
  const calls: string[] = [];
  const publish = (async (url: string, caption: string) => (calls.push(url, caption), { id: "FB9", permalink: "https://www.facebook.com/reel/FB9" })) as never;
  const r = await repostToFacebook(rec(), { log, creds, urlOf: (p) => `https://cdn/${p}`, fetch: ok, publish });
  assert.equal(r.id, "FB9");
  assert.equal(calls[0], "https://cdn/20261214-tp721132/reel.mp4");
  assert.match(calls[1], /^(🚨|👀) .*Victor Osimhen/);
  await assert.rejects(repostToFacebook(rec({ fb: { at: "t", id: "X" } }), { log, creds, urlOf: (p) => p, fetch: ok, publish }), /already on Facebook/);
  const gone = (async () => new Response(null, { status: 404 })) as typeof fetch;
  await assert.rejects(repostToFacebook(rec(), { log, creds, urlOf: (p) => p, fetch: gone, publish }), /reel not served/);
});
