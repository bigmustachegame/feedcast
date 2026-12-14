// Instagram fetches media from a public HTTPS URL that returns image/jpeg (or video/mp4 for Reels). Cards are pushed into a SEPARATE small
// PUBLIC repo (MEDIA_REPO) right before the container is created and served through jsDelivr
// (cdn.jsdelivr.net/gh/<owner>/<repo>@main/<path>). The code repo can stay private.
// Instagram copies the image when it creates the container, so old files are not needed: every push replaces the
// branch with ONE fresh commit that holds only the last few days of cards. The repo never grows.
// To swap hosts, implement MediaHost and return it from createMediaHost().

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { GITHUB } from "../config.js";
import { sleep, type Logger } from "./http.js";

export interface MediaFile {
  /** Absolute local path. */
  localPath: string;
  /** Path inside the media repo, e.g. "20261211-ab12cd/card.jpg". The first folder starts with YYYYMMDD (used for pruning). */
  remotePath: string;
  contentType: "image/jpeg" | "image/png" | "video/mp4";
}

export interface MediaHost {
  readonly name: string;
  /** Makes files publicly reachable. Returns remotePath -> public URL. */
  upload(files: MediaFile[], opts: { dryRun: boolean; log: Logger }): Promise<Map<string, string>>;
  /** Other public URLs for the same file, tried when the primary URL is not reachable (CDN cache lag). */
  alternates(remotePath: string, dryRun?: boolean): string[];
}

export function createMediaHost(): MediaHost {
  return new GitHubMediaHost(GITHUB.mediaUrlStyle);
}

/** Primary public URL of a file already in the media repo (no push). Same URL upload() returns for it. */
export function publicMediaUrl(remotePath: string, dryRun = false, style: "raw" | "jsdelivr" = GITHUB.mediaUrlStyle): string {
  return new GitHubMediaHost(style).publicUrl(remotePath, mediaRepoSlug(dryRun));
}

export interface RepoSlug {
  owner: string;
  repo: string;
}

function parseSlug(value: string, what: string): RepoSlug {
  const [owner, repo] = value.split("/");
  if (!owner || !repo) throw new Error(`${what} must be "owner/repo", got "${value}"`);
  return { owner, repo };
}

/** The public media repo. Dry-run may use a placeholder so it works before the repo exists. */
export function mediaRepoSlug(dryRun = false): RepoSlug {
  if (GITHUB.mediaRepo) return parseSlug(GITHUB.mediaRepo, "MEDIA_REPO");
  if (dryRun) return { owner: "OWNER", repo: "MEDIA_REPO" };
  throw new Error("MEDIA_REPO is not set (owner/repo of the public media repo).");
}

/** Runs git and returns stdout. Errors never include the token. */
function git(args: string[], cwd: string, extra: string[] = []): string {
  try {
    return execFileSync("git", [...extra, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (err) {
    const stderr = String((err as { stderr?: unknown }).stderr ?? "");
    throw new Error(`git ${args[0]} failed: ${stderr.trim().slice(0, 300)}`);
  }
}

interface PushAuth {
  url: string;
  args: string[];
  cleanup(): void;
}

/**
 * Auth for pushing to the media repo.
 * - MEDIA_REPO_DEPLOY_KEY: SSH deploy key, written to a 0600 temp file outside the work tree.
 * - MEDIA_REPO_TOKEN: the token goes in an HTTP header via `git -c`, not in the remote URL.
 */
function pushAuth(slug: RepoSlug): PushAuth {
  if (GITHUB.mediaRepoDeployKey) {
    const dir = mkdtempSync(join(tmpdir(), "ftb-key-"));
    const key = join(dir, "id");
    writeFileSync(key, GITHUB.mediaRepoDeployKey.replace(/\r/g, "").trimEnd() + "\n", { mode: 0o600 });
    const ssh = `ssh -i ${key} -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=${join(dir, "known_hosts")}`;
    return {
      url: `git@github.com:${slug.owner}/${slug.repo}.git`,
      args: ["-c", `core.sshCommand=${ssh}`],
      cleanup: () => rmSync(dir, { recursive: true, force: true }),
    };
  }
  if (!GITHUB.mediaRepoToken) {
    throw new Error("Set MEDIA_REPO_DEPLOY_KEY (write deploy key on MEDIA_REPO) or MEDIA_REPO_TOKEN (fine-grained PAT, contents:write on MEDIA_REPO only).");
  }
  const basic = Buffer.from(`x-access-token:${GITHUB.mediaRepoToken}`).toString("base64");
  return {
    url: `https://github.com/${slug.owner}/${slug.repo}.git`,
    args: ["-c", `http.https://github.com/.extraheader=AUTHORIZATION: basic ${basic}`],
    cleanup: () => {},
  };
}

class GitHubMediaHost implements MediaHost {
  readonly name: string;

  constructor(private readonly style: "raw" | "jsdelivr") {
    this.name = `github-${style}`;
  }

  publicUrl(remotePath: string, slug: RepoSlug, style = this.style): string {
    const { owner, repo } = slug;
    const branch = GITHUB.mediaBranch;
    return style === "jsdelivr"
      ? `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${branch}/${remotePath}`
      : `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${remotePath}`;
  }

  /** raw.githubusercontent.com serves .jpg as image/jpeg without CDN cache lag, so it is the fallback for jsDelivr. */
  alternates(remotePath: string, dryRun = false): string[] {
    return this.style === "jsdelivr" ? [this.publicUrl(remotePath, mediaRepoSlug(dryRun), "raw")] : [];
  }

  async upload(files: MediaFile[], opts: { dryRun: boolean; log: Logger }): Promise<Map<string, string>> {
    const slug = mediaRepoSlug(opts.dryRun);
    const urls = new Map(files.map((f) => [f.remotePath, this.publicUrl(f.remotePath, slug)]));
    for (const f of files) if (!existsSync(f.localPath)) throw new Error(`Media file missing: ${f.localPath}`);
    if (opts.dryRun) {
      opts.log.info(`[dry-run] media upload to ${slug.owner}/${slug.repo}@${GITHUB.mediaBranch} (${this.name}): ${files.map((f) => f.remotePath).join(", ")}`);
      for (const [p, u] of urls) opts.log.info(`[dry-run]   public URL ${p} = ${u}`);
      return urls;
    }
    // A push can fail transiently. Retry the whole fetch+commit+push cycle.
    for (let attempt = 1; ; attempt++) {
      try {
        pushFiles(slug, files, opts.log);
        break;
      } catch (err) {
        if (attempt >= 3) throw err;
        opts.log.warn(`media push attempt ${attempt} failed, retrying: ${(err as Error).message}`);
        await sleep(3000 * attempt);
      }
    }
    return urls;
  }
}

/** Folders older than this many days (by their YYYYMMDD prefix) are dropped from the media repo. */
export const MEDIA_KEEP_DAYS = 3;

/** Reel videos are big (a few MB each): only the last 3 days keep their reel.mp4 (a YouTube upload held back by the channel limit is retried from it), cards and covers follow MEDIA_KEEP_DAYS. */
export const MEDIA_KEEP_VIDEO_DAYS = 3;

/** Names of top-level folders to delete: dated folders older than the keep window. Exported for tests. */
export function staleFolders(names: string[], today: Date, keepDays = MEDIA_KEEP_DAYS): string[] {
  const cutoff = today.getTime() - keepDays * 86_400_000;
  return names.filter((n) => {
    const m = /^(\d{4})(\d{2})(\d{2})-/.exec(n);
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) < cutoff : false;
  });
}

/**
 * Fetches the media branch. Returns true when it was fetched, false ONLY when `git ls-remote` confirms the branch does not exist (a brand-new repo).
 * A failed fetch of a branch that exists, or an ls-remote that fails itself (network, auth), throws: starting an orphan branch and force-pushing it
 * would erase everything in the media repo, including the k9 portrait cache.
 */
export function syncBranch(run: (args: string[], extra?: string[]) => string, branch: string, auth: string[]): boolean {
  try {
    run(["fetch", "--depth=1", "origin", branch], auth);
    return true;
  } catch (fetchErr) {
    const heads = run(["ls-remote", "--heads", "origin", branch], auth); // throws when the remote cannot be asked
    if (heads.trim()) throw new Error(`could not fetch the existing branch ${branch} of the media repo: ${(fetchErr as Error).message}`);
    return false;
  }
}

function pushFiles(slug: RepoSlug, files: MediaFile[], log: Logger): void {
  const branch = GITHUB.mediaBranch;
  const { url, args: auth, cleanup } = pushAuth(slug);
  const tmp = mkdtempSync(join(tmpdir(), "ftb-media-"));
  try {
    git(["init", "-q", "."], tmp);
    git(["remote", "add", "origin", url], tmp);
    const hasBranch = syncBranch((args, extra) => git(args, tmp, extra), branch, auth);
    // the push below only replaces the branch we fetched: if someone pushed meanwhile (a second run, the k9 portrait seeding), the lease fails and the caller retries
    const fetched = hasBranch ? git(["rev-parse", "FETCH_HEAD"], tmp) : "";
    if (hasBranch) git(["checkout", "-q", "-B", branch, "FETCH_HEAD"], tmp);
    else git(["checkout", "-q", "--orphan", branch], tmp);

    const names = readdirSync(tmp).filter((n) => n !== ".git");
    for (const dir of staleFolders(names, new Date())) rmSync(join(tmp, dir), { recursive: true, force: true });
    for (const dir of staleFolders(names, new Date(), MEDIA_KEEP_VIDEO_DAYS)) rmSync(join(tmp, dir, "reel.mp4"), { force: true });
    for (const f of files) {
      const dest = join(tmp, f.remotePath);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(f.localPath, dest);
    }
    // One fresh root commit each time: old blobs become unreachable, so the media repo stays small.
    git(["checkout", "-q", "--orphan", "next"], tmp);
    git(["add", "-A"], tmp);
    const name = files[0]?.remotePath.split("/")[0] ?? "files";
    git(["-c", "user.name=ftb-publisher", "-c", "user.email=ftb-publisher@users.noreply.github.com", "commit", "-q", "-m", `media: ${name}`], tmp);
    git(["push", "-q", hasBranch ? `--force-with-lease=refs/heads/${branch}:${fetched}` : "--force", "origin", `HEAD:refs/heads/${branch}`], tmp, auth);
    log.info(`media pushed to ${slug.owner}/${slug.repo}@${branch}: ${files.length} file(s)`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    cleanup();
  }
}

/**
 * HEAD-checks each public URL before any container is created. Instagram fails with an
 * unhelpful error when the URL is slow, 404, or has the wrong Content-Type, so catch it here.
 * Retries because the CDN can take a few seconds after a push.
 */
export async function verifyPublicUrls(
  files: { url: string; contentType: MediaFile["contentType"] }[],
  opts: { dryRun: boolean; log: Logger; attempts?: number; delayMs?: number },
): Promise<void> {
  if (opts.dryRun) {
    for (const f of files) opts.log.info(`[dry-run] HEAD ${f.url}  (expect 200, content-type ${f.contentType})`);
    return;
  }
  const attempts = opts.attempts ?? 12;
  const delay = opts.delayMs ?? 5000;
  for (const f of files) {
    let lastErr = "";
    for (let i = 1; i <= attempts; i++) {
      lastErr = "";
      const res = await fetch(f.url, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(20_000) }).catch((e: Error) => {
        lastErr = e.message;
        return null;
      });
      if (res?.ok) {
        const type = (res.headers.get("content-type") ?? "").split(";")[0].trim();
        if (type !== f.contentType) {
          throw new Error(`${f.url} served content-type "${type}", expected "${f.contentType}". Instagram rejects this. Set MEDIA_URL_STYLE=jsdelivr.`);
        }
        break;
      }
      lastErr = lastErr || `HTTP ${res?.status}`;
      if (i < attempts) await sleep(delay);
    }
    if (lastErr) throw new Error(`Public URL not reachable after ${attempts} tries: ${f.url} (${lastErr})`);
  }
  opts.log.info(`verified ${files.length} public URL(s)`);
}

