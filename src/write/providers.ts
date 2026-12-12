// LLM providers. Both return the model's JSON text parsed into an object; validation happens in writer.ts.
//   Gemini free tier (primary): generateContent with responseMimeType application/json.
//   Cloudflare Workers AI (fallback): llama-3.3-70b, shares a 10k neurons/day budget with other pages, so it is the last resort.

import { CF, GEMINI } from "../config.js";
import { sleep } from "../publish/http.js";
import { CARD_JSON_SCHEMA, GEMINI_CARD_SCHEMA } from "./prompt.js";

export interface Provider {
  name: string;
  generate(system: string, user: string): Promise<unknown>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

/** The model answered but not with usable JSON (cut off, chatter). Counts as a rejected answer (one retry), not a provider outage. */
export class ParseError extends ProviderError {
  constructor(message: string) {
    super(message);
    this.name = "ParseError";
  }
}

/** Extracts a JSON object from model text (tolerates ```json fences and leading chatter). */
export function parseJsonText(text: string, finishReason?: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const fail = () => new ParseError(`model did not return complete JSON (finishReason ${finishReason ?? "?"}, ${t.length} chars): ${t.slice(0, 120)}`);
  try {
    return JSON.parse(t);
  } catch {
    const a = t.indexOf("{");
    const b = t.lastIndexOf("}");
    if (a >= 0 && b > a) {
      try {
        return JSON.parse(t.slice(a, b + 1));
      } catch {
        /* fall through */
      }
    }
    throw fail();
  }
}

async function post(url: string, headers: Record<string, string>, body: unknown, f: typeof fetch, label: string): Promise<any> {
  let res: Response;
  try {
    res = await f(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  } catch (err) {
    throw new ProviderError(`${label} network error: ${(err as Error).message}`);
  }
  const text = await res.text();
  if (!res.ok) throw new ProviderError(`${label} HTTP ${res.status}: ${text.slice(0, 300)}`, res.status);
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError(`${label} returned non-JSON: ${text.slice(0, 120)}`);
  }
}

const OVERLOAD = new Set([429, 500, 502, 503, 504]);
const overloaded = (err: unknown): boolean => err instanceof ProviderError && err.status !== undefined && OVERLOAD.has(err.status);

type GeminiCfg = { key: string; model: string; fallbackModel?: string; retryDelayMs?: number };

export function geminiProvider(f: typeof fetch = fetch, cfg: GeminiCfg = GEMINI): Provider {
  const callModel = async (model: string, system: string, user: string): Promise<unknown> => {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const body = (strict: boolean) => ({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: {
        temperature: 0.4,
        // Thinking tokens count against the output budget and cut the JSON off: no thinking, and room to spare.
        maxOutputTokens: 4096,
        responseMimeType: "application/json",
        ...(strict ? { responseSchema: GEMINI_CARD_SCHEMA, thinkingConfig: { thinkingBudget: 0 } } : {}),
      },
    });
    let json: any;
    try {
      json = await post(url, { "x-goog-api-key": cfg.key }, body(true), f, "gemini");
    } catch (err) {
      // A model that rejects responseSchema or thinkingConfig is asked again in plain JSON mode.
      if (err instanceof ProviderError && err.status === 400) json = await post(url, { "x-goog-api-key": cfg.key }, body(false), f, "gemini");
      else throw err;
    }
    const cand = json.candidates?.[0];
    const text = (cand?.content?.parts ?? []).filter((p: any) => !p.thought).map((p: any) => p.text ?? "").join("");
    if (!text) throw new ProviderError(`gemini returned no text (finishReason ${cand?.finishReason ?? json.promptFeedback?.blockReason ?? "?"})`);
    return parseJsonText(text, cand?.finishReason);
  };

  return {
    name: `gemini:${cfg.model}`,
    async generate(system, user) {
      try {
        return await callModel(cfg.model, system, user);
      } catch (err) {
        if (!overloaded(err)) throw err;
      }
      // Overloaded (503 "high demand", 429, 500): one more try of the same model after a short pause...
      await sleep(cfg.retryDelayMs ?? 5_000);
      try {
        return await callModel(cfg.model, system, user);
      } catch (err) {
        if (!overloaded(err) || !cfg.fallbackModel || cfg.fallbackModel === cfg.model) throw err;
      }
      // ...then the second model on the same key. Only when that fails too does the error reach the writer as a technical failure.
      return callModel(cfg.fallbackModel, system, user);
    },
  };
}

export function cloudflareProvider(f: typeof fetch = fetch, cfg = CF): Provider {
  return {
    name: `cloudflare:${cfg.model}`,
    async generate(system, user) {
      const url = `https://api.cloudflare.com/client/v4/accounts/${cfg.accountId}/ai/run/${cfg.model}`;
      const messages = [
        { role: "system", content: system },
        { role: "user", content: user },
      ];
      const headers = { Authorization: `Bearer ${cfg.token}` };
      const base = { messages, max_tokens: 1500, temperature: 0.4 };
      let json: any;
      try {
        json = await post(url, headers, { ...base, response_format: { type: "json_schema", json_schema: CARD_JSON_SCHEMA } }, f, "cloudflare");
      } catch (err) {
        // Some models reject json_schema. Retry in plain mode, the prompt still demands JSON.
        if (err instanceof ProviderError && err.status === 400) json = await post(url, headers, base, f, "cloudflare");
        else throw err;
      }
      if (json.success === false) throw new ProviderError(`cloudflare error: ${JSON.stringify(json.errors).slice(0, 300)}`);
      const r = json.result?.response;
      if (r && typeof r === "object") return r;
      if (typeof r === "string") return parseJsonText(r);
      throw new ProviderError("cloudflare returned no response");
    },
  };
}

/** Providers in priority order, based on which credentials exist. */
export function configuredProviders(): Provider[] {
  const out: Provider[] = [];
  if (GEMINI.key) out.push(geminiProvider());
  if (CF.accountId && CF.token) out.push(cloudflareProvider());
  return out;
}
