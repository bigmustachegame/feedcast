import type { Card, Story } from "../types.js";
import { SYSTEM_PROMPT, userPrompt } from "./prompt.js";
import { ParseError, type Provider } from "./providers.js";
import { validateCard } from "./validate.js";

export interface WriteResult {
  card: Card;
  provider: string;
  attempts: number;
}

export class WriteError extends Error {
  constructor(
    message: string,
    /** True when every provider failed technically (quota, network). The story was not judged, so it may be tried again later. */
    readonly transient: boolean,
  ) {
    super(message);
    this.name = "WriteError";
  }
}

/**
 * Asks providers in order. Per provider: one try, plus one retry that includes the validator's complaints.
 * A technical failure (HTTP error, bad JSON) moves on to the next provider immediately.
 */
export async function writeCard(
  story: Story,
  providers: Provider[],
  opts: { log: (m: string) => void; mock?: boolean },
): Promise<WriteResult> {
  if (!providers.length) throw new WriteError("no LLM provider configured (set GEMINI_API_KEY or CF_ACCOUNT_ID + CF_API_TOKEN, or use --mock-llm)", true);
  let technicalOnly = true;
  const problems: string[] = [];
  for (const p of providers) {
    let issues: string[] = [];
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const raw = await p.generate(SYSTEM_PROMPT, userPrompt({ story, retryIssues: issues }));
        const v = validateCard(raw, story, { skipOriginality: opts.mock });
        if (v.card) {
          if (v.voiceoverDropped) opts.log(`  voiceover dropped (the Reel will speak tag, headline and summary): ${v.voiceoverDropped.join(" | ")}`);
          return { card: v.card, provider: p.name, attempts: attempt };
        }
        issues = v.issues;
        technicalOnly = false;
        opts.log(`  ${p.name} attempt ${attempt} rejected: ${issues.join(" | ")}`);
      } catch (err) {
        if (err instanceof ParseError) {
          // Cut-off or non-JSON answer: one retry with feedback, like any other rejected answer.
          opts.log(`  ${p.name} attempt ${attempt} unusable: ${err.message}`);
          issues = ["your previous answer was not complete valid JSON (it was cut off or had text around it): answer with the full JSON object only and keep every text short"];
          continue;
        }
        problems.push(`${p.name}: ${(err as Error).message}`);
        opts.log(`  ${p.name} failed: ${(err as Error).message}`);
        break;
      }
    }
    if (issues.length) problems.push(`${p.name}: rejected (${issues.join("; ")})`);
  }
  throw new WriteError(`no valid card: ${problems.join(" || ")}`, technicalOnly);
}
