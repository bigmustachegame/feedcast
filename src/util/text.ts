import { createHash } from "node:crypto";

/** Lowercase, ASCII-folded text for matching. Handles Turkish dotted/dotless i. */
export function fold(s: string): string {
  return s
    .replace(/İ/g, "i")
    .replace(/ı/g, "i")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[’‘`´]/g, "'");
}

export function sha(s: string, len = 16): string {
  return createHash("sha1").update(s).digest("hex").slice(0, len);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", hellip: "…", ndash: "–", mdash: "—" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** HTML fragment -> plain text. */
export function stripHtml(s: string): string {
  return decodeEntities(
    decodeEntities(s)
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

export function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:–-]+$/, "") + "…";
}

const STOP = new Set(
  (
    "the a an and or of to in on at for with from by as is are was were be been it its this that these those after before over " +
    "has have had will would could should may might not no but about into out up down more than new says said say " +
    "latest news report reports reportedly claim claims revealed reveals here we go"
  ).split(" "),
);

/** Folded significant tokens (len >= 3, no stopwords), de-duplicated. */
export function sigTokens(s: string): string[] {
  const out = new Set<string>();
  for (const raw of fold(s).split(/[^a-z0-9]+/)) {
    if (raw.length < 3 || STOP.has(raw)) continue;
    out.add(raw);
  }
  return [...out];
}

/** Overlap of two token sets relative to the smaller one, plus the absolute shared count. */
export function overlap(a: string[], b: string[]): { ratio: number; shared: number } {
  if (!a.length || !b.length) return { ratio: 0, shared: 0 };
  const sb = new Set(b);
  const shared = a.filter((t) => sb.has(t)).length;
  return { ratio: shared / Math.min(a.length, b.length), shared };
}

/** Current UTC date as YYYY-MM-DD. The audience is global, so "a day" is a UTC day. */
export function utcDate(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}
