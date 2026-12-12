// Article text for the writer. A headline and a feed snippet rarely hold the fee, the scorers or what a manager actually said,
// so for stories with a direct publisher link the page is fetched and its main text goes into the SOURCE block.
// Everything here is best effort: any failure means "use the snippet".

import type { RawItem, Story } from "../types.js";
import { sigTokens, stripHtml } from "../util/text.js";

export const ARTICLE_MAX_CHARS = 4000;
const MIN_USABLE = 300;
const UA = "SwapsFootballBot/1.0 (football news summaries; respects publisher links)";

/** Google News links redirect through a script page that cannot be resolved cheaply and reliably; YouTube has no article. */
export function directLink(link: string): boolean {
  try {
    const h = new URL(link).hostname;
    return /^https?:/.test(link) && !/(^|\.)news\.google\.com$/.test(h) && !/(^|\.)(youtube\.com|youtu\.be)$/.test(h) && !/\/(videos?|live|gallery|watch)\//i.test(link);
  } catch {
    return false;
  }
}

const BOILERPLATE =
  /(sign up|newsletter|read more|related (articles?|stories)|advertisement|click here|cookie|all rights reserved|©|follow us|subscribe|download the|get the latest|privacy policy|terms (of use|and conditions)|also read|read also|more from|you might also|watch:|image source|getty images|^\s*\(?(photo|image|picture)[: ])/i;

function fromJsonLd(html: string): string | undefined {
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const stack: unknown[] = [JSON.parse(m[1])];
      while (stack.length) {
        const n = stack.pop();
        if (Array.isArray(n)) stack.push(...n);
        else if (n && typeof n === "object") {
          const o = n as Record<string, unknown>;
          if (typeof o.articleBody === "string" && o.articleBody.length > MIN_USABLE) return stripHtml(o.articleBody);
          stack.push(...Object.values(o));
        }
      }
    } catch {
      /* next block */
    }
  }
  return undefined;
}

function paragraphs(html: string): string[] {
  return [...html.matchAll(/<p[\s>][\s\S]*?<\/p>/gi)]
    .map((m) => stripHtml(m[0]))
    .filter((p) => p.length >= 40 && !BOILERPLATE.test(p));
}

/** Main text of an article page: JSON-LD articleBody, else the paragraphs of <article>, else all <p>. Capped. */
export function extractArticleText(html: string, max = ARTICLE_MAX_CHARS): string | undefined {
  const cleaned = html
    .replace(/<(script|style|noscript|nav|aside|footer|header|form|figure|figcaption|iframe|svg|button)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  let text = fromJsonLd(html);
  if (!text) {
    const art = /<article\b[\s\S]*?<\/article>/i.exec(cleaned)?.[0];
    const fromArticle = art ? paragraphs(art) : [];
    text = (fromArticle.join("\\n").length >= MIN_USABLE ? fromArticle : paragraphs(cleaned)).join("\n");
  }
  text = text.replace(/\\n/g, "\n").replace(/[ \t]+/g, " ").trim();
  if (text.length < MIN_USABLE) return undefined;
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const end = Math.max(cut.lastIndexOf("\n"), cut.lastIndexOf(". "));
  return (end > max * 0.6 ? cut.slice(0, end + 1) : cut).trim();
}

export async function fetchArticle(url: string, f: typeof fetch = fetch): Promise<string | undefined> {
  try {
    const res = await f(url, { headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml" }, redirect: "follow", signal: AbortSignal.timeout(8_000) });
    if (!res.ok || !/html/i.test(res.headers.get("content-type") ?? "html")) return undefined;
    const html = (await res.text()).slice(0, 2_000_000);
    return extractArticleText(html);
  } catch {
    return undefined;
  }
}

/**
 * Fetches the article body for the story (lead first, then the most trusted other direct link, at most 2 tries) and stores it on
 * that item as `body`. Returns the item that got text, or undefined (snippets only).
 */
export async function enrichStory(story: Story, f: typeof fetch = fetch): Promise<RawItem | undefined> {
  const cands = [story.lead, ...[...story.items].sort((a, b) => b.trust - a.trust)].filter((it, i, a) => a.indexOf(it) === i && directLink(it.link));
  for (const it of cands.slice(0, 2)) {
    const body = await fetchArticle(it.link, f);
    if (body) {
      it.body = body;
      return it;
    }
  }
  return undefined;
}

/** Distinct content words in the story's snippets, article text and other headlines that the lead headline lacks. */
export function extraMaterialWords(story: Story): number {
  const lead = new Set(sigTokens(story.lead.title));
  const extra = new Set<string>();
  const add = (t: string) => sigTokens(t).forEach((w) => !lead.has(w) && extra.add(w));
  for (const it of story.items) {
    if (it !== story.lead) add(it.title);
    add(it.summary);
    if (it.body) add(it.body);
  }
  return extra.size;
}
