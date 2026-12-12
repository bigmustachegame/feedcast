// Hand-written cards: `--llm-dir DIR` writes DIR/<story.key>.prompt.txt for each story it tries,
// and answers with DIR/<story.key>.json when that file exists (same JSON the LLM would return).
// Used for manual or Claude-authored posts; the validator and grounding checks still apply.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Story } from "../types.js";
import { ProviderError, type Provider } from "./providers.js";

export function fileProvider(story: Story, dir: string): Provider {
  return {
    name: "file",
    async generate(system: string, user: string) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${story.key}.prompt.txt`), `${system}\n\n---\n\n${user}\n`);
      const answer = join(dir, `${story.key}.json`);
      if (!existsSync(answer)) throw new ProviderError(`no hand-written card at ${answer}`);
      return JSON.parse(readFileSync(answer, "utf8"));
    },
  };
}
