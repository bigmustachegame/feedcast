import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PublishedStory } from "../types.js";

/** Written before the Instagram calls. A leftover "publishing" marker means the post may already be live. */
export interface Inflight {
  postId: string;
  stage: "uploading" | "publishing";
  startedAt: string;
  /** First characters of the caption, used to find the post on the account again. */
  captionHead: string;
  /** Everything needed to record the story once found. */
  pending: Omit<PublishedStory, "mediaId" | "permalink" | "publishedAt">;
}

const SEEN_DAYS = 7;
const KEEP_PUBLISHED = 600;

/** File-based state in a directory (state/ in the repo, .dryrun/state locally). */
export class Store {
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  private path(name: string) {
    return join(this.dir, name);
  }

  private read<T>(name: string, dflt: T): T {
    const p = this.path(name);
    return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as T) : dflt;
  }

  private write(name: string, value: unknown) {
    writeFileSync(this.path(name), JSON.stringify(value, null, 2) + "\n");
  }

  /** Item hashes already consumed (published or rejected), with the time they were recorded. */
  seen(): Record<string, string> {
    return this.read("seen.json", {});
  }

  markSeen(hashes: string[], now = new Date()) {
    const all = this.seen();
    for (const h of hashes) all[h] = now.toISOString();
    const cutoff = now.getTime() - SEEN_DAYS * 86_400_000;
    for (const [h, t] of Object.entries(all)) if (Date.parse(t) < cutoff) delete all[h];
    this.write("seen.json", all);
  }

  published(): PublishedStory[] {
    return this.read("published.json", []);
  }

  appendPublished(rec: PublishedStory) {
    const all = this.published();
    if (all.some((r) => r.id === rec.id)) throw new Error(`${rec.id} already in published.json`);
    all.push(rec);
    this.write("published.json", all.slice(-KEEP_PUBLISHED));
  }

  /** Adds fields to an existing record (used to attach the Threads result next to the Instagram one). */
  updatePublished(id: string, patch: Partial<PublishedStory>) {
    const all = this.published();
    const rec = all.find((r) => r.id === id);
    if (!rec) throw new Error(`${id} not in published.json`);
    Object.assign(rec, patch);
    this.write("published.json", all);
  }

  inflight(): Inflight | null {
    return this.read<Inflight | null>("inflight.json", null);
  }

  writeInflight(rec: Inflight) {
    this.write("inflight.json", rec);
  }

  clearInflight() {
    if (existsSync(this.path("inflight.json"))) unlinkSync(this.path("inflight.json"));
  }
}
