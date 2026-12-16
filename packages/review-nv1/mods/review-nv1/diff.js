// A unified patch turned into rows: { type, text, oldLine, newLine }, and those rows
// paired for a side-by-side view. Pure: no app, runs under `node`.

const HEADER = /^(diff --git |index |--- |\+\+\+ |new file mode|deleted file mode|old mode|new mode|similarity index|rename from|rename to)/;
const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/;

// File headers are skipped; "+", "-" and " " lines inside a hunk become rows. A "+++... "
// line inside a hunk is an added line and is kept.
export function parsePatch(text) {
  const rows = [];
  let oldNo = 0, newNo = 0;
  let inHunk = false;
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.startsWith("diff --git")) { inHunk = false; continue; }
    if (!inHunk && HEADER.test(line)) continue;
    if (line.startsWith("@@")) {
      const m = HUNK.exec(line);
      if (m) {
        oldNo = Number(m[1]);
        newNo = Number(m[2]);
        rows.push({ type: "hunk", text: m[3] ? `@@ ${m[3]}` : "@@", oldLine: null, newLine: null });
        inHunk = true;
      }
      continue;
    }
    if (line.startsWith("Binary files") || line === "GIT binary patch") {
      rows.push({ type: "meta", text: "Binary file — no text diff", oldLine: null, newLine: null });
      inHunk = false;
      continue;
    }
    if (line.startsWith("\\ No newline")) continue;
    if (!inHunk) continue;
    if (line.startsWith("+")) rows.push({ type: "add", text: line.slice(1), oldLine: null, newLine: newNo++ });
    else if (line.startsWith("-")) rows.push({ type: "del", text: line.slice(1), oldLine: oldNo++, newLine: null });
    else if (line.startsWith(" ")) rows.push({ type: "ctx", text: line.slice(1), oldLine: oldNo++, newLine: newNo++ });
  }
  return rows;
}

// An untracked (or otherwise whole) file as rows: every line is an addition.
export function wholeFileRows(text) {
  let lines = String(text ?? "").split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const rows = [{ type: "hunk", text: "new file", oldLine: null, newLine: null }];
  lines.forEach((line, i) => rows.push({ type: "add", text: line.replace(/\r$/, ""), oldLine: null, newLine: i + 1 }));
  return rows;
}

// Side-by-side rows: between two context rows, a run of deletions and additions is
// paired index by index. Items are { type: "wide", row } | { type: "same", left, right } |
// { type: "pair", left, right } (either side may be null).
export function toSplit(rows) {
  const out = [];
  let dels = [], adds = [];
  const flush = () => {
    const n = Math.max(dels.length, adds.length);
    for (let i = 0; i < n; i++) out.push({ type: "pair", left: dels[i] ?? null, right: adds[i] ?? null });
    dels = [];
    adds = [];
  };
  for (const row of rows) {
    if (row.type === "hunk" || row.type === "meta") {
      flush();
      out.push({ type: "wide", row });
    } else if (row.type === "ctx") {
      flush();
      out.push({ type: "same", left: row, right: row });
    } else if (row.type === "del") {
      dels.push(row);
    } else if (row.type === "add") {
      adds.push(row);
    }
  }
  flush();
  return out;
}

const tokens = (text) => String(text ?? "").match(/[A-Za-z0-9_]+|\s+|[^A-Za-z0-9_\s]/gu) ?? [];

// The ranges of `text` whose tokens are not in `other`, for the stronger highlight inside a
// changed line. Null when the lines are equal, too long, or share too little (kept < 30%)
// for the marks to say anything.
export function wordMarks(text, other) {
  if (other === null || other === undefined || text === other) return null;
  const a = tokens(text), b = tokens(other);
  if (!a.length || !b.length || a.length > 400 || b.length > 400) return null;
  const pos = [];
  let at = 0;
  for (const t of a) { pos.push(at); at += t.length; }
  const n = a.length, m = b.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    }
  }
  const same = new Uint8Array(n);
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { same[i] = 1; i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) i++;
    else j++;
  }
  let kept = 0, total = 0;
  for (let k = 0; k < n; k++) {
    if (!a[k].trim()) continue;
    total += a[k].length;
    if (same[k]) kept += a[k].length;
  }
  if (!total || kept / total < 0.3) return null;
  const marks = [];
  for (let k = 0; k < n; k++) {
    if (same[k] || !a[k].trim()) continue;
    const from = pos[k], to = from + a[k].length;
    const last = marks[marks.length - 1];
    if (last && last[1] === from) last[1] = to;
    else marks.push([from, to]);
  }
  return marks.length ? marks : null;
}

// Attaches `.marks` to the del/add rows of each run (deletions and additions paired by index).
export function markWords(rows) {
  let dels = [], adds = [];
  const flush = () => {
    const n = Math.min(dels.length, adds.length);
    for (let k = 0; k < dels.length; k++) dels[k].marks = k < n ? wordMarks(dels[k].text, adds[k].text) : null;
    for (let k = 0; k < adds.length; k++) adds[k].marks = k < n ? wordMarks(adds[k].text, dels[k].text) : null;
    dels = [];
    adds = [];
  };
  for (const row of rows) {
    if (row.type === "del") dels.push(row);
    else if (row.type === "add") adds.push(row);
    else flush();
  }
  flush();
  return rows;
}
