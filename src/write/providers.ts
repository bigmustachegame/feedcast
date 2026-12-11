// LLM providers. Both return the model's JSON text parsed into an object; validation happens in writer.ts.
//   Gemini free tier (primary): generateContent with responseMimeType application/json.
//   Cloudflare Workers AI (fallback): llama-3.3-70b, shares a 10k neurons/day budget with other pages, so it is the last resort.

import { CF, GEMINI } from "../config.js";
import { CARD_JSON_SCHEMA } from "./prompt.js";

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

/** Extracts a JSON object from model text (tolerates ```json fences and leading chatter). */
export function parseJsonText(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(t);
  } catch {
    const a = t.indexOf("{");
    const b = t.lastIndexOf("}");
    if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
    throw new ProviderError(`model did not return JSON: ${t.slice(0, 120)}`);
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

export function geminiProvider(f: typeof fetch = fetch, cfg = GEMINI): Provider {
  return {
    name: `gemini:${cfg.model}`,
    async generate(system, user) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${cfg.model}:generateContent`;
      const json = await post(
        url,
        { "x-goog-api-key": cfg.key },
        {
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: user }] }],
          generationConfig: { temperature: 0.4, maxOutputTokens: 2048, responseMimeType: "application/json" },
        },
        f,
        "gemini",
      );
      const cand = json.candidates?.[0];
      const text = (cand?.content?.parts ?? []).filter((p: any) => !p.thought).map((p: any) => p.text ?? "").join("");
      if (!text) throw new ProviderError(`gemini returned no text (finishReason ${cand?.finishReason ?? json.promptFeedback?.blockReason ?? "?"})`);
      return parseJsonText(text);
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
      const base = { messages, max_tokens: 900, temperature: 0.4 };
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
