// Line-level differences between the committed text and the editor's text, for the
// change strip. Marks are { kind, line, count, gone } in the current text's order.

const MAX_CELLS = 1_500_000;

function linesOf(text) {
  const lines = String(text ?? "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].endsWith("\r")) lines[i] = lines[i].slice(0, -1);
  }
  return lines;
}

function lcsOps(a, b) {
  const n = a.length, m = b.length;
  if (!n || !m) return null;
  if (n * m > MAX_CELLS) return null;
  const width = m + 1;
  const dp = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * width + j] = a[i] === b[j]
        ? dp[(i + 1) * width + j + 1] + 1
        : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
    }
  }
  const ops = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push("same");
      i++; j++;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      ops.push("del");
      i++;
    } else {
      ops.push("add");
      j++;
    }
  }
  while (i < n) { ops.push("del"); i++; }
  while (j < m) { ops.push("add"); j++; }
  return ops;
}

export function compareLines(before, after) {
  const a = linesOf(before), b = linesOf(after);
  if (before === after) return { marks: [], lines: b.length };
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head
    && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const aMid = a.slice(head, a.length - tail);
  const bMid = b.slice(head, b.length - tail);
  const marks = [];
  if (!aMid.length && !bMid.length) return { marks, lines: b.length };
  if (!aMid.length) {
    marks.push({ kind: "added", line: head, count: bMid.length, gone: 0 });
    return { marks, lines: b.length };
  }
  if (!bMid.length) {
    marks.push({ kind: "deleted", line: head, count: 0, gone: aMid.length });
    return { marks, lines: b.length };
  }
  const ops = lcsOps(aMid, bMid);
  if (!ops) {
    marks.push({ kind: "changed", line: head, count: bMid.length, gone: aMid.length });
    return { marks, lines: b.length };
  }
  let at = head;
  let start = -1, adds = 0, dels = 0;
  const flush = () => {
    if (adds > 0) marks.push({ kind: dels > 0 ? "changed" : "added", line: start, count: adds, gone: dels });
    else if (dels > 0) marks.push({ kind: "deleted", line: at, count: 0, gone: dels });
    start = -1; adds = 0; dels = 0;
  };
  for (const op of ops) {
    if (op === "same") {
      flush();
      at++;
    } else if (op === "del") {
      if (start < 0) start = at;
      dels++;
    } else {
      if (start < 0) start = at;
      adds++;
      at++;
    }
  }
  flush();
  return { marks, lines: b.length };
}

export function nextMark(marks, line, direction) {
  if (!marks.length) return null;
  if (direction > 0) return marks.find((m) => m.line > line) ?? marks[0];
  for (let i = marks.length - 1; i >= 0; i--) {
    if (marks[i].line < line) return marks[i];
  }
  return marks[marks.length - 1];
}

export function rangeOfLines(text, mark) {
  let start = 0;
  for (let i = 0; i < mark.line; i++) {
    const br = text.indexOf("\n", start);
    if (br < 0) return { start: text.length, end: text.length };
    start = br + 1;
  }
  let end = start;
  for (let i = 0; i < mark.count; i++) {
    const br = text.indexOf("\n", end + (i ? 1 : 0));
    if (br < 0) {
      end = text.length;
      break;
    }
    end = br;
  }
  return { start, end };
}

export function describeMark(mark) {
  const count = (n) => `${n} ${n === 1 ? "line" : "lines"}`;
  if (mark.kind === "deleted") return `${count(mark.gone)} deleted here`;
  const where = mark.count === 1 ? `Line ${mark.line + 1}` : `Lines ${mark.line + 1}–${mark.line + mark.count}`;
  return `${where} ${mark.kind}`;
}
