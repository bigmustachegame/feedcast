// MUST be the first import of scripts/transferpacks-run.ts. The @transferpacks pipeline publishes with its own accounts
// (TP_IG_*, TP_THREADS_*), but the shared Instagram publisher (src/publish/instagram.ts) reads IG_* from src/config.ts at import
// time. This maps TP_IG_* onto IG_* before config.ts is evaluated and always overwrites IG_* / THREADS_*, so a stray
// swapsfootball credential in the environment can never post to the wrong account. It imports nothing.

const set = (name: string, value: string | undefined) => {
  process.env[name] = value ?? "";
};

set("IG_USER_ID", process.env.TP_IG_USER_ID);
set("IG_ACCESS_TOKEN", process.env.TP_IG_ACCESS_TOKEN);
set("IG_GRAPH_HOST", process.env.TP_IG_GRAPH_HOST || ((process.env.TP_IG_ACCESS_TOKEN ?? "").startsWith("EAA") ? "https://graph.facebook.com" : "https://graph.instagram.com"));
// Threads credentials are passed explicitly by the pipeline; blank the news page's so nothing can pick them up.
set("THREADS_USER_ID", "");
set("THREADS_ACCESS_TOKEN", "");
set("THREADS_TOKEN_KEY", "");

// Facebook Page: nothing from a news-page FB setup may leak into the @transferpacks Page publisher (src/transferpacks/facebook.ts reads
// TP_FB_PAGE_ID / TP_FB_PAGE_TOKEN only). Blank any non-TP Facebook variable so no shared code can pick it up.
for (const name of ["FB_PAGE_ID", "FB_PAGE_TOKEN", "FB_PAGE_ACCESS_TOKEN", "FACEBOOK_PAGE_ID", "FACEBOOK_PAGE_TOKEN", "FACEBOOK_ACCESS_TOKEN"]) set(name, "");

// Theme of the Reel: k9 (red/black ink cards) is the production look. TP_THEME=classic brings back the amber/gold theme. The render code reads
// TP_THEME directly (isK9Theme), so the default is set here, for the @transferpacks run only; scripts and tests that render keep their own choice.
process.env.TP_THEME = process.env.TP_THEME?.trim() || "k9";

export {};
