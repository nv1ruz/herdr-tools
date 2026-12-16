// What git is asked and what its answers mean. Pure: no app, runs under `node`.
//
// Reads write nothing under .git: no index refresh or lock, no fsmonitor cookie. The
// panel watches that folder, and every refresh would otherwise start the next one.

export const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];

const FIELD = "\x1f", RECORD = "\0";
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

// Every branch, tag, remote branch and HEAD, newest first, records separated by NUL so a
// subject can hold anything but NUL.
export function logArgs(limit) {
  return ["log", "--branches", "--tags", "--remotes", "HEAD", "--date-order", `-n${limit}`,
    "-z", "--format=%H%x1f%P%x1f%at%x1f%an%x1f%s"];
}

// [{ sha, parents, time (seconds), author, subject }]
export function parseLog(text) {
  const out = [];
  for (const record of String(text ?? "").split(RECORD)) {
    const clean = record.replace(/^\n+/, "");
    if (!clean) continue;
    const f = clean.split(FIELD);
    if (f.length < 5) continue;
    const sha = f[0];
    if (!SHA.test(sha)) continue;
    const parents = f[1] ? f[1].split(" ").filter((p) => SHA.test(p)) : [];
    out.push({ sha, parents, time: Number(f[2]) || 0, author: f[3], subject: f.slice(4).join(FIELD) });
  }
  return out;
}

export function statusArgs() {
  return ["status", "--porcelain=v1", "-z", "--untracked-files=all"];
}

// `git status --porcelain=v1 -z`: each record is "XY path" and a rename carries the old
// path as the next record. A leading space is meaningful, so nothing is trimmed.
export function parseStatus(text) {
  const files = [];
  const parts = String(text ?? "").split(RECORD);
  let i = 0;
  while (i < parts.length) {
    const rec = parts[i++];
    if (!rec || rec.length < 4) continue;
    const x = rec[0], y = rec[1];
    const path = rec.slice(3);
    if (x === "R" || x === "C" || y === "R" || y === "C") i++;
    const untracked = x === "?" && y === "?";
    const state = untracked ? "U" : x !== " " ? x : y;
    files.push({ path, staged: !untracked && x !== " ", unstaged: y !== " " && y !== "?", untracked, state, add: null, del: null, binary: false });
  }
  return files;
}

export function numstatArgs(extra) {
  return [...extra, "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv"];
}

// `--numstat -z`: records "added\tdeleted\tpath\0"; "-" in place of a count is a binary file.
export function parseNumstat(text) {
  const stats = {};
  for (const rec of String(text ?? "").split(RECORD)) {
    if (!rec) continue;
    const first = rec.indexOf("\t"), second = rec.indexOf("\t", first + 1);
    if (first < 0 || second < 0) continue;
    const path = rec.slice(second + 1);
    if (!path) continue;
    const add = rec.slice(0, first), del = rec.slice(first + 1, second);
    stats[path] = { add: add === "-" ? 0 : Number(add) || 0, del: del === "-" ? 0 : Number(del) || 0, binary: add === "-" || del === "-" };
  }
  return stats;
}

// `--name-status -z`: alternating records "M\0path\0A\0path\0".
export function parseNameStatus(text) {
  const states = {};
  const parts = String(text ?? "").split(RECORD).filter((s) => s !== "");
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const code = parts[i][0];
    const path = parts[i + 1];
    if (!code || !path) continue;
    states[path] = code;
  }
  return states;
}

export function refArgs() {
  return ["for-each-ref",
    "--format=%(refname)%1f%(objectname)%1f%(*objectname)%1f%(upstream:short)%1f%(upstream:track)%1f%(HEAD)%00",
    "refs/heads", "refs/remotes", "refs/tags"];
}

// { heads: [{ name, sha, current, upstream, ahead, behind, gone }],
//   remotes: [{ name, sha }], tags: [{ name, sha }] }
// An annotated tag points at a tag object: its peeled commit id is the one to show.
export function parseRefs(text) {
  const heads = [], remotes = [], tags = [];
  for (const record of String(text ?? "").split(RECORD)) {
    const clean = record.replace(/^\n+/, "");
    if (!clean) continue;
    const f = clean.split(FIELD);
    if (f.length < 6) continue;
    const [ref, object, peeled, upstream, track, head] = f;
    const sha = peeled && SHA.test(peeled) ? peeled : SHA.test(object) ? object : null;
    if (!sha) continue;
    if (ref.startsWith("refs/heads/")) {
      heads.push({
        name: ref.slice(11), sha, current: head.trim() === "*", upstream: upstream || null,
        ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0), behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
        gone: track.includes("gone"),
      });
    } else if (ref.startsWith("refs/remotes/")) {
      const name = ref.slice(13);
      if (name.endsWith("/HEAD")) continue;
      remotes.push({ name, sha });
    } else if (ref.startsWith("refs/tags/")) {
      tags.push({ name: ref.slice(10), sha });
    }
  }
  return { heads, remotes, tags };
}

export function showArgs(sha) {
  return ["show", "-s", "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%cn%x1f%ce%x1f%aI%x1f%cI%x1f%B", sha];
}

// The expanded commit's details: parents, author and committer with their emails, the ISO
// dates and the whole message (subject and body).
export function parseCommitMeta(text) {
  const f = String(text ?? "").split(FIELD);
  if (f.length < 9) return null;
  const [sha, parents, author, authorEmail, committer, committerEmail, authorDate, commitDate, ...rest] = f;
  if (!SHA.test(sha)) return null;
  return {
    sha,
    parents: parents ? parents.split(" ").filter((p) => SHA.test(p)) : [],
    author, authorEmail, committer, committerEmail, authorDate, commitDate,
    message: rest.join(FIELD).replace(/\n+$/, ""),
  };
}
