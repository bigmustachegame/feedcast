import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { IG } from "../src/config.js";
import { checkPublishingQuota, PublishSkipped, QUOTA_HEADROOM } from "../src/publish/instagram.js";

const realFetch = globalThis.fetch;
const realUserId = IG.userId;
const realToken = IG.token;
let calls: { url: string; method: string }[] = [];

/** Mocks the content_publishing_limit response the Graph API returns. */
function mockQuota(usage: number, total = 50): void {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? "GET" });
    const body = { data: [{ quota_usage: usage, config: { quota_total: total, quota_duration: 86400 } }] };
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
}

function captureLog(lines: string[]) {
  return { info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m) };
}

beforeEach(() => {
  IG.userId = "17841000000";
  IG.token = "test-token";
  calls = [];
});

afterEach(() => {
  globalThis.fetch = realFetch;
  IG.userId = realUserId;
  IG.token = realToken;
});

test("quota guard: publishes while more than the headroom remains", async () => {
  mockQuota(47);
  const lines: string[] = [];
  await checkPublishingQuota({ dryRun: false, log: captureLog(lines) });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  assert.match(calls[0].url, /\/17841000000\/content_publishing_limit\?fields=config,quota_usage$/);
  assert.match(lines[0], /publishing quota: 47\/50/);
});

test("quota guard: skips (not an error) when usage reaches total minus headroom", async () => {
  assert.equal(QUOTA_HEADROOM, 2);
  mockQuota(50 - QUOTA_HEADROOM);
  const lines: string[] = [];
  await assert.rejects(
    checkPublishingQuota({ dryRun: false, log: captureLog(lines) }),
    (err: unknown) => err instanceof PublishSkipped && /publishing quota 48\/50/.test(err.message) && /skipping publish this run/.test(err.message),
  );
});

test("quota guard: skips when the quota is fully used", async () => {
  mockQuota(50);
  await assert.rejects(checkPublishingQuota({ dryRun: false, log: captureLog([]) }), PublishSkipped);
});

test("quota guard: dry run sends no request and does not skip", async () => {
  globalThis.fetch = (async () => {
    throw new Error("dry run must not call the network");
  }) as typeof fetch;
  const lines: string[] = [];
  await checkPublishingQuota({ dryRun: true, log: captureLog(lines) });
  assert.ok(lines.some((l) => l.includes("[dry-run] publish-limit")), "dry run logs the printed request");
  assert.ok(lines.some((l) => /publishing quota: 0\/50/.test(l)));
});

test("quota guard: an empty quota response is a plain error, not a skip", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ data: [] }), { status: 200 })) as typeof fetch;
  await assert.rejects(
    checkPublishingQuota({ dryRun: false, log: captureLog([]) }),
    (err: unknown) => !(err instanceof PublishSkipped) && /no data/.test((err as Error).message),
  );
});
