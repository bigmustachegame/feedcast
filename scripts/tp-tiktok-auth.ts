// One-time TikTok login for @transferpack (Login Kit web flow through the static site, code exchange on this machine). Run it locally, once per account / 365 days:
//
//   TP_TT_CLIENT_KEY=... TP_TT_CLIENT_SECRET=... GH_TOKEN=... npx tsx scripts/tp-tiktok-auth.ts [--port 8798]
//
// 1. starts a server on 127.0.0.1:<port> (default 8798, or TP_TT_AUTH_PORT) and prints the connect URL (state local-<port>-<random>)
// 2. open the URL, log in to TikTok and approve: TikTok sends the browser to the site's tiktok-callback.html, which forwards code + state to http://127.0.0.1:<port>/cb
// 3. /cb checks the state, exchanges the code at POST /v2/oauth/token/, reads /v2/user/info/ for the display name
// 4. stores the refresh token as the GitHub secret TP_TT_REFRESH_TOKEN of bigmustachegame/feedcast (`gh secret set`, value through stdin, GH_TOKEN from the environment)
//    and writes .secrets/tiktok.json (gitignored) as a backup
// Only lengths and expiry times are printed: no token and no client secret ever reaches the output.
//
// TP_TT_REDIRECT_URI overrides the registered redirect URI, TP_TT_CONNECT_URL the connect page, TP_TT_REPO the repository of the secret.
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { REPO_ROOT } from "../src/config.js";
import { consoleLogger } from "../src/publish/http.js";
import { setGithubSecret, TT_DEFAULT_REPO, TT_SECRET_NAME, ttExchangeCode, ttUserInfo } from "../src/transferpacks/tiktok.js";

const log = consoleLogger;
export const DEFAULT_PORT = 8798;
export const DEFAULT_REDIRECT = "https://bigmustachegame.github.io/transferpacks-site/tiktok-callback.html";
export const DEFAULT_CONNECT = "https://bigmustachegame.github.io/transferpacks-site/connect.html";

export function connectUrl(base: string, clientKey: string, state: string): string {
  return `${base}?${new URLSearchParams({ ck: clientKey, state }).toString()}`;
}

const page = (title: string, text: string) => `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;background:#0b0c10;color:#eceef2;padding:40px"><h1>${title}</h1><p>${text}</p>`;
const mins = (s?: number) => (s === undefined ? "?" : `${Math.round(s / 60)} min`);
const days = (s?: number) => (s === undefined ? "?" : `${Math.round(s / 86400)} days`);

async function main(): Promise<number> {
  const clientKey = (process.env.TP_TT_CLIENT_KEY ?? "").trim();
  const clientSecret = (process.env.TP_TT_CLIENT_SECRET ?? "").trim();
  if (!clientKey || !clientSecret) throw new Error("TP_TT_CLIENT_KEY / TP_TT_CLIENT_SECRET not set");
  const pi = process.argv.indexOf("--port");
  const port = Number((pi > 0 ? process.argv[pi + 1] : process.env.TP_TT_AUTH_PORT) || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error(`bad port ${port}`);
  const redirectUri = process.env.TP_TT_REDIRECT_URI || DEFAULT_REDIRECT;
  const repo = process.env.TP_TT_REPO || TT_DEFAULT_REPO;
  const state = `local-${port}-${randomBytes(12).toString("hex")}`;

  return new Promise<number>((done) => {
    let finished = false;
    const finish = (code: number) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      server.close();
      server.closeAllConnections?.();
      done(code);
    };
    const server = createServer(async (req, res) => {
      const u = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
      if (u.pathname !== "/cb") {
        res.writeHead(404).end();
        return;
      }
      const reply = (status: number, title: string, text: string) => res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" }).end(page(title, text));
      if (u.searchParams.get("state") !== state) {
        reply(400, "State mismatch", "This callback does not belong to this run. Nothing was stored.");
        log.warn("callback ignored: state mismatch");
        return;
      }
      const err = u.searchParams.get("error");
      const code = u.searchParams.get("code");
      if (err || !code) {
        reply(400, "TikTok refused", "No authorization code. See the terminal.");
        log.warn(`TikTok did not authorize: ${err ?? "no code"}`);
        finish(1);
        return;
      }
      try {
        const t = await ttExchangeCode({ clientKey, clientSecret, code, redirectUri, log });
        if (!t.refreshToken) throw new Error("no refresh_token in the token answer");
        log.info(`token: access ${t.accessToken.length} chars, expires in ${mins(t.expiresIn)}; refresh ${t.refreshToken.length} chars, expires in ${days(t.refreshExpiresIn)}; scope ${t.scope ?? "?"}`);
        let who = "";
        try {
          const user = await ttUserInfo(t.accessToken, { log });
          who = [user.displayName, user.username ? `@${user.username}` : ""].filter(Boolean).join(" ");
          log.info(`connected account: ${who || "(no name returned)"} open_id ${user.openId ?? "?"}`);
        } catch (e) {
          log.warn(`user info failed: ${(e as Error).message}`);
        }
        mkdirSync(resolve(REPO_ROOT, ".secrets"), { recursive: true });
        const backup = resolve(REPO_ROOT, ".secrets", "tiktok.json");
        writeFileSync(backup, JSON.stringify({ at: new Date().toISOString(), client_key: clientKey, open_id: t.openId, scope: t.scope, access_token: t.accessToken, refresh_token: t.refreshToken, refresh_expires_in: t.refreshExpiresIn }, null, 2) + "\n", { mode: 0o600 });
        log.info(`backup written: .secrets/tiktok.json`);
        const stored = await setGithubSecret(TT_SECRET_NAME, t.refreshToken, { repo });
        if (stored) log.info(`GitHub secret ${TT_SECRET_NAME} of ${repo} updated`);
        else log.warn(`could not set the GitHub secret ${TT_SECRET_NAME} of ${repo} (is gh installed and GH_TOKEN set with secrets write?). Set it by hand from .secrets/tiktok.json`);
        reply(200, "TikTok connected", `${who ? `Account: ${who}. ` : ""}You can close this tab and return to the terminal.`);
        finish(stored ? 0 : 1);
      } catch (e) {
        log.warn(`exchange failed: ${(e as Error).message}`);
        reply(500, "Exchange failed", "See the terminal.");
        finish(1);
      }
    });
    const timer = setTimeout(() => {
      log.warn("timed out after 10 minutes without a callback");
      finish(1);
    }, 600_000);
    server.on("error", (e) => {
      log.warn(`server error: ${(e as Error).message}`);
      finish(1);
    });
    server.listen(port, "127.0.0.1", () => {
      log.info(`listening on http://127.0.0.1:${port}/cb`);
      log.info(`open this URL, log in to TikTok and approve:\n${connectUrl(process.env.TP_TT_CONNECT_URL || DEFAULT_CONNECT, clientKey, state)}`);
    });
  });
}

if (process.argv[1] && /tp-tiktok-auth\.[tj]s$/.test(process.argv[1])) main().then((c) => process.exit(c), (err) => (console.error((err as Error).message), process.exit(1)));
