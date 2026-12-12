// Weekly: refreshes the Threads long-lived token (valid 60 days) and stores the new one encrypted in state/threads-token.json.
//   THREADS_ACCESS_TOKEN=... THREADS_TOKEN_KEY=... npx tsx scripts/threads-refresh.ts [--commit]
// No personal access token is needed: the file is committed like the rest of state/, and the news run reads it first
// (src/publish/threadsToken.ts). THREADS_TOKEN_KEY is the passphrase that encrypts it.
import { REPO_ROOT, THREADS } from "../src/config.js";
import { encryptToken, fingerprint, refreshThreadsToken, resolveThreadsToken, writeStoredToken } from "../src/publish/threadsToken.js";
import { resolve } from "node:path";
import { commitState } from "../src/state/commit.js";

const stateDir = resolve(REPO_ROOT, "state");
const warn = (m: string) => console.log(`::warning::${m}`);

async function main(): Promise<number> {
  if (!THREADS.token) {
    console.log("THREADS_ACCESS_TOKEN not set, Threads is off: nothing to refresh");
    return 0;
  }
  if (!THREADS.tokenKey) {
    warn("THREADS_TOKEN_KEY is not set: the refreshed token cannot be stored. Add any long random string as the THREADS_TOKEN_KEY secret, or the token expires 60 days after it was created.");
    return 0;
  }
  const current = resolveThreadsToken(THREADS.token, THREADS.tokenKey, stateDir);
  try {
    const fresh = await refreshThreadsToken(current, THREADS.host);
    writeStoredToken(stateDir, encryptToken(fresh.token, THREADS.tokenKey, fingerprint(THREADS.token), new Date(), fresh.expiresInSec));
    console.log(`Threads token refreshed (valid ${fresh.expiresInSec ? Math.round(fresh.expiresInSec / 86400) : "?"} days), stored encrypted in state/threads-token.json`);
    if (process.argv.includes("--commit")) commitState(REPO_ROOT, "refresh threads token");
    return 0;
  } catch (err) {
    const msg = (err as Error).message.replaceAll(current, "***");
    // A token younger than 24 h cannot be refreshed yet; that is not an error.
    if (/24 hours|at least 24|too young|not old enough/i.test(msg)) {
      warn(`Threads token is too new to refresh yet: ${msg}`);
      return 0;
    }
    console.error(msg);
    return 1;
  }
}

main().then((c) => process.exit(c));
