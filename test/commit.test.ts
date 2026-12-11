import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { commitState } from "../src/state/commit.js";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

test("commitState pushes state/, and rebases + retries when main moved meanwhile", () => {
  const root = mkdtempSync(join(tmpdir(), "ftb-git-"));
  const bare = join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "main", bare);
  const a = join(root, "a");
  const b = join(root, "b");
  git(root, "clone", "-q", bare, a);
  writeFileSync(join(a, "README.md"), "x\n");
  mkdirSync(join(a, "state"));
  writeFileSync(join(a, "state/published.json"), "[]\n");
  git(a, "add", "-A");
  git(a, "commit", "-q", "-m", "init");
  git(a, "push", "-q", "origin", "HEAD:main");
  git(root, "clone", "-q", bare, b);

  // Another actor pushes to main first (e.g. a human commit or the token-refresh workflow).
  writeFileSync(join(b, "README.md"), "changed elsewhere\n");
  git(b, "commit", "-q", "-am", "other work");
  git(b, "push", "-q", "origin", "HEAD:main");

  // Our run changes state/ and pushes: first push is rejected, rebase fixes it.
  writeFileSync(join(a, "state/published.json"), '[{"id":"x"}]\n');
  const logs: string[] = [];
  assert.equal(commitState(a, "publish x", { sleepSeconds: 0, log: (m) => logs.push(m) }), true);
  assert.ok(logs.some((l) => l.includes("rejected")), logs.join("|"));

  const check = join(root, "c");
  git(root, "clone", "-q", bare, check);
  assert.equal(readFileSync(join(check, "state/published.json"), "utf8"), '[{"id":"x"}]\n');
  assert.equal(readFileSync(join(check, "README.md"), "utf8"), "changed elsewhere\n");

  // Nothing changed: no commit.
  assert.equal(commitState(a, "noop", { sleepSeconds: 0, log: () => {} }), false);
});
