import { spawnSync } from "node:child_process";

/**
 * Commits state/ and pushes it to main so the next run knows what was published.
 * Other workflows and people push to main too: on rejection it rebases onto origin/main and retries, so a post that
 * is already live never loses its published.json record (that would publish it twice).
 */
export function commitState(repoDir: string, summary: string, opts: { branch?: string; sleepSeconds?: number; log?: (m: string) => void } = {}): boolean {
  const log = opts.log ?? console.log;
  const branch = opts.branch ?? "main";
  // Identity for commit and rebase (the runner has none configured).
  const ident = ["-c", "user.name=ftb-publisher", "-c", "user.email=ftb-publisher@users.noreply.github.com"];
  const git = (args: string[]) => spawnSync("git", [...ident, ...args], { cwd: repoDir, encoding: "utf8" });
  git(["add", "state"]);
  if (git(["diff", "--cached", "--quiet"]).status === 0) {
    log("state unchanged, nothing to commit");
    return false;
  }
  const msg = `state: ${summary}`;
  const c = git(["commit", "-m", msg]);
  if (c.status !== 0) throw new Error(`git commit failed: ${c.stderr}`);
  let lastErr = "";
  for (let attempt = 1; attempt <= 5; attempt++) {
    const p = git(["push", "origin", `HEAD:${branch}`]);
    if (p.status === 0) {
      log(`committed and pushed state (${msg})`);
      return true;
    }
    lastErr = p.stderr;
    log(`state push attempt ${attempt} rejected, rebasing on origin/${branch}`);
    const r = git(["pull", "--rebase", "origin", branch]);
    if (r.status !== 0) {
      git(["rebase", "--abort"]);
      lastErr = `rebase failed: ${r.stderr}`;
    }
    spawnSync("sleep", [String((opts.sleepSeconds ?? 2) * attempt)]);
  }
  throw new Error(`git push failed after retries: ${lastErr}`);
}
