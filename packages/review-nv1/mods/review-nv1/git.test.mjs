// node --test packages/review-nv1/mods/review-nv1/git.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as git from "./git.js";

const SHA1 = "a".repeat(40), SHA2 = "b".repeat(40);

test("parseLog reads sha, parents, time, author and subject", () => {
  const out = `${SHA1}\x1f${SHA2} ${"c".repeat(40)}\x1f1700000000\x1fAda\x1ffeat: one two\x00\n${SHA2}\x1f\x1f1699999999\x1fLinus\x1froot\x00`;
  const commits = git.parseLog(out);
  assert.equal(commits.length, 2);
  assert.deepEqual(commits[0], {
    sha: SHA1,
    parents: [SHA2, "c".repeat(40)],
    time: 1700000000,
    author: "Ada",
    subject: "feat: one two",
  });
  assert.deepEqual(commits[1].parents, []);
});

test("parseLog drops records whose id is not a commit id and keeps field chars in subjects", () => {
  const commits = git.parseLog(`--output=/tmp/x\x1f\x1f1\x1fA\x1fforge\x00${SHA1}\x1f\x1f2\x1fA\x1fsubject with \x1f inside\x00`);
  assert.equal(commits.length, 1);
  assert.equal(commits[0].subject, "subject with \x1f inside");
});

test("parseStatus keeps the leading space, splits staged and unstaged, and skips the rename source", () => {
  const out = " M a.txt\0M  b.txt\0MM c.txt\0?? d.txt\0R  new.txt\0old.txt\0";
  const files = git.parseStatus(out);
  assert.deepEqual(files.map((f) => [f.path, f.staged, f.unstaged, f.untracked, f.state]), [
    ["a.txt", false, true, false, "M"],
    ["b.txt", true, false, false, "M"],
    ["c.txt", true, true, false, "M"],
    ["d.txt", false, false, true, "U"],
    ["new.txt", true, false, false, "R"],
  ]);
});

test("parseNumstat reads counts and flags binaries", () => {
  const stats = git.parseNumstat("2\t1\ta.txt\0-\t-\timg.png\0");
  assert.deepEqual(stats, {
    "a.txt": { add: 2, del: 1, binary: false },
    "img.png": { add: 0, del: 0, binary: true },
  });
});

test("parseNameStatus pairs codes and paths", () => {
  assert.deepEqual(git.parseNameStatus("M\0a.txt\0A\0b.txt\0D\0c.txt\0"), {
    "a.txt": "M",
    "b.txt": "A",
    "c.txt": "D",
  });
});

test("logArgs, statusArgs and numstatArgs against a real repository", () => {
  const dir = mkdtempSync(join(tmpdir(), "review-nv1-"));
  try {
    const run = (args) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(run(["init", "-q"]).status, 0);
    run(["config", "user.email", "t@example.com"]);
    run(["config", "user.name", "Tester"]);
    writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
    run(["add", "a.txt"]);
    run(["commit", "-qm", "first subject"]);
    writeFileSync(join(dir, "a.txt"), "one\nTWO\nthree\n");
    writeFileSync(join(dir, "b.txt"), "new\n");

    const log = run([...git.READ, ...git.logArgs(10)]);
    assert.equal(log.status, 0);
    const commits = git.parseLog(log.stdout);
    assert.equal(commits.length, 1);
    assert.equal(commits[0].subject, "first subject");

    const status = git.parseStatus(run([...git.READ, ...git.statusArgs()]).stdout);
    assert.deepEqual(status.map((f) => [f.path, f.untracked]).sort(), [["a.txt", false], ["b.txt", true]]);

    const stats = git.parseNumstat(run([...git.READ, ...git.numstatArgs(["diff", "HEAD"])]).stdout);
    assert.deepEqual(stats, { "a.txt": { add: 2, del: 1, binary: false } });

    const names = git.parseNameStatus(run([...git.READ, "show", "--format=", "--name-status", "-z", "--no-renames", "HEAD"]).stdout);
    assert.deepEqual(names, { "a.txt": "A" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseRefs reads heads, remotes and tags, the peeled commit of an annotated tag, and the tracking counts", () => {
  const A = "1".repeat(40), B = "2".repeat(40), C = "3".repeat(40), T = "4".repeat(40);
  const out = [
    `refs/heads/main\x1f${A}\x1f\x1forigin/main\x1f[ahead 2, behind 1]\x1f*\x00`,
    `refs/heads/feat/auth\x1f${B}\x1f\x1f\x1f\x1f \x00`,
    `refs/heads/old\x1f${A}\x1f\x1forigin/old\x1f[gone]\x1f \x00`,
    `refs/remotes/origin/main\x1f${A}\x1f\x1f\x1f\x1f \x00`,
    `refs/remotes/origin/HEAD\x1f${A}\x1f\x1f\x1f\x1f \x00`,
    `refs/tags/v1.0.0\x1f${T}\x1f${C}\x1f\x1f\x1f \x00`,
    `refs/tags/light\x1f${B}\x1f\x1f\x1f\x1f \x00`,
  ].join("");
  assert.deepEqual(git.parseRefs(out), {
    heads: [
      { name: "main", sha: A, current: true, upstream: "origin/main", ahead: 2, behind: 1, gone: false },
      { name: "feat/auth", sha: B, current: false, upstream: null, ahead: 0, behind: 0, gone: false },
      { name: "old", sha: A, current: false, upstream: "origin/old", ahead: 0, behind: 0, gone: true },
    ],
    remotes: [{ name: "origin/main", sha: A }],
    tags: [{ name: "v1.0.0", sha: C }, { name: "light", sha: B }],
  });
});

test("refArgs returns the current branch, remotes and tags of a real repository", () => {
  const dir = mkdtempSync(join(tmpdir(), "review-nv1-refs-"));
  try {
    const run = (args) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    run(["init", "-q", "-b", "main"]);
    run(["config", "user.email", "t@example.com"]);
    run(["config", "user.name", "Tester"]);
    writeFileSync(join(dir, "a.txt"), "one\n");
    run(["add", "a.txt"]);
    run(["commit", "-qm", "first"]);
    const head = run(["rev-parse", "HEAD"]).stdout.trim();
    run(["tag", "v1"]);
    run(["branch", "feat/one"]);
    const refs = git.parseRefs(run([...git.READ, ...git.refArgs()]).stdout);
    assert.deepEqual(refs.heads.map((h) => [h.name, h.current, h.sha]), [
      ["feat/one", false, head],
      ["main", true, head],
    ]);
    assert.deepEqual(refs.tags, [{ name: "v1", sha: head }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseCommitMeta reads the details and the whole message", () => {
  const sha = "5".repeat(40), parent = "6".repeat(40);
  const out = `${sha}\x1f${parent}\x1fAda\x1fada@example.com\x1fAda\x1fada@example.com\x1f2026-12-16T12:58:18-03:00\x1f2026-12-16T13:00:00-03:00\x1ffeat: subject line\n\nbody line\n`;
  assert.deepEqual(git.parseCommitMeta(out), {
    sha,
    parents: [parent],
    author: "Ada",
    authorEmail: "ada@example.com",
    committer: "Ada",
    committerEmail: "ada@example.com",
    authorDate: "2026-12-16T12:58:18-03:00",
    commitDate: "2026-12-16T13:00:00-03:00",
    message: "feat: subject line\n\nbody line",
  });
  assert.equal(git.parseCommitMeta("nope"), null);
});
