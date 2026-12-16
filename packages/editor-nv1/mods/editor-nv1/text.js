// Text helpers for editor-nv1: tab labels, search/replace, and line-level edit
// transforms used by the editor commands.

export function tabLabels(docs) {
  const groups = new Map();
  for (const doc of docs) {
    if (!groups.has(doc.name)) groups.set(doc.name, []);
    groups.get(doc.name).push(doc);
  }
  const labels = new Map();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const pathCounts = new Map();
    for (const doc of group) pathCounts.set(doc.path, (pathCounts.get(doc.path) ?? 0) + 1);
    for (const doc of group) {
      if (pathCounts.get(doc.path) > 1) {
        labels.set(doc.id, `${doc.on ?? "this computer"}: ${doc.name}`);
        continue;
      }
      const parts = doc.path.split("/").filter(Boolean);
      let chosen = doc.path;
      for (let i = parts.length - 1; i > 0; i--) {
        const suffix = parts.slice(i).join("/");
        const sameSuffix = group.filter((other) => other.path.endsWith(`/${suffix}`) || other.path === suffix).length;
        if (sameSuffix === 1) {
          chosen = suffix;
          break;
        }
      }
      labels.set(doc.id, chosen);
    }
  }
  return labels;
}

export function indentInfo(text, name) {
  if (/^(gnu)?makefile$|\.(mk|make)$/i.test(name)) return { size: 4, hard: true };
  const lines = text.split("\n").slice(0, 2000);
  let tabs = 0, spaces = 0;
  const widths = [];
  for (const line of lines) {
    const m = /^([ \t]+)/.exec(line);
    if (!m) continue;
    if (m[1].includes("\t")) tabs++;
    else {
      spaces++;
      widths.push(m[1].length);
    }
  }
  if (tabs > spaces && tabs > 0) return { size: 4, hard: true };
  if (!widths.length) return { size: 2, hard: false };
  const unit = Math.min(...widths.map((n) => (n >= 2 ? n : 2)));
  return { size: unit === 4 || unit === 8 ? unit : 2, hard: false };
}

const escapePattern = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function patternFor(query, opts) {
  const source = opts.regex ? query : escapePattern(query);
  const flags = "g" + (opts.cs ? "" : "i");
  return new RegExp(source, flags);
}

export function findMatches(text, query, opts) {
  if (!query) return { matches: [] };
  let re;
  try {
    re = patternFor(query, opts);
  } catch (error) {
    return { matches: [], error: String(error?.message ?? error) };
  }
  const matches = [];
  let found;
  while (matches.length < 20000 && (found = re.exec(text))) {
    if (!found[0].length) {
      re.lastIndex += 1;
      continue;
    }
    matches.push({ start: found.index, end: found.index + found[0].length });
  }
  return { matches };
}

export function replacementFor(found, query, opts, to) {
  if (!opts.regex) return to;
  try {
    return found.replace(new RegExp(query, "m" + (opts.cs ? "" : "i")), to);
  } catch {
    return to;
  }
}

export function replaceAllMatches(text, query, opts, to) {
  const { matches, error } = findMatches(text, query, opts);
  if (error || !matches.length) return { text, count: 0 };
  let out = "", from = 0;
  for (const match of matches) {
    out += text.slice(from, match.start) + replacementFor(text.slice(match.start, match.end), query, opts, to);
    from = match.end;
  }
  return { text: out + text.slice(from), count: matches.length };
}

export function lineCol(text, offset) {
  const at = Math.max(0, Math.min(offset, text.length));
  let line = 1, lineStart = 0;
  for (let i = 0; i < at; i++) {
    if (text[i] === "\n") {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: at - lineStart + 1 };
}

function lineBounds(text, sel) {
  const a = Math.min(sel.start, sel.end);
  const b = Math.max(sel.start, sel.end);
  const start = text.lastIndexOf("\n", a - 1) + 1;
  let end = text.indexOf("\n", b > a ? b - 1 : b);
  if (end < 0) end = text.length;
  return { start, end, lines: text.slice(start, end).split("\n") };
}

export function wrapWith(text, sel, mark) {
  const start = Math.min(sel.start, sel.end);
  const end = Math.max(sel.start, sel.end);
  const inside = text.slice(start, end);
  const insert = mark + inside + mark;
  if (!inside) {
    return { range: { start, end }, insert, select: { start: start + mark.length, end: start + mark.length } };
  }
  return {
    range: { start, end },
    insert,
    select: { start: start + mark.length, end: start + mark.length + inside.length },
  };
}

export function linkSelection(text, sel) {
  const start = Math.min(sel.start, sel.end);
  const end = Math.max(sel.start, sel.end);
  const picked = text.slice(start, end);
  if (/^https?:\/\//i.test(picked.trim())) {
    const insert = `[](${picked.trim()})`;
    return { range: { start, end }, insert, select: { start: start + 1, end: start + 1 } };
  }
  const insert = `[${picked}]()`;
  const urlAt = start + insert.length - 1;
  return { range: { start, end }, insert, select: { start: urlAt, end: urlAt } };
}

export function listLines(text, sel, kind) {
  const block = lineBounds(text, sel);
  const markerRe = /^(?:[-*+] \[[ xX]\] |[-*+] |\d+\. )/;
  const nonEmpty = block.lines.filter((line) => line.trim());
  const allMarked = nonEmpty.length > 0 && nonEmpty.every((line) => markerRe.test(line.trimStart()));
  let number = 0;
  const next = block.lines.map((line) => {
    if (!line.trim()) return line;
    const indent = /^\s*/.exec(line)[0];
    const body = line.slice(indent.length);
    if (allMarked) return indent + body.replace(markerRe, "");
    number++;
    const marker = kind === "number" ? `${number}. ` : kind === "task" ? "- [ ] " : "- ";
    return indent + marker + body;
  }).join("\n");
  return {
    range: { start: block.start, end: block.end },
    insert: next,
    select: { start: block.start, end: block.start + next.length },
  };
}

const commentStyles = {
  slash: { prefix: "// ", suffix: "" },
  hash: { prefix: "# ", suffix: "" },
  dash: { prefix: "-- ", suffix: "" },
  tags: { prefix: "<!-- ", suffix: " -->" },
  css: { prefix: "/* ", suffix: " */" },
};

export function commentAround(name) {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf(".");
  const ext = dot >= 0 ? lower.slice(dot + 1) : "";
  if (["dockerfile", "makefile", "gemfile", "rakefile", "justfile"].includes(lower)) return commentStyles.hash;
  if (["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts", "h", "hpp", "c", "cpp", "cs", "java", "kt", "go", "rs", "swift", "proto", "jsonc", "scss", "less"].includes(ext)) return commentStyles.slash;
  if (["py", "rb", "sh", "bash", "zsh", "fish", "yaml", "yml", "toml", "ini", "env", "tf", "hcl", "nix"].includes(ext)) return commentStyles.hash;
  if (["sql", "lua", "hs", "elm"].includes(ext)) return commentStyles.dash;
  if (["html", "htm", "xml", "svg", "vue", "svelte", "md", "markdown", "mdx"].includes(ext)) return commentStyles.tags;
  if (["css"].includes(ext)) return commentStyles.css;
  return commentStyles.slash;
}

export function commentLines(text, sel, style) {
  const block = lineBounds(text, sel);
  const prefix = style.prefix.trimEnd();
  const suffix = style.suffix.trimStart();
  const nonBlank = block.lines.filter((line) => line.trim());
  const commented = nonBlank.length > 0 && nonBlank.every((line) => {
    const body = line.trimStart();
    return body.startsWith(prefix) && (!suffix || body.trimEnd().endsWith(suffix));
  });
  const next = block.lines.map((line) => {
    if (!line.trim()) return line;
    const indent = /^\s*/.exec(line)[0];
    const body = line.slice(indent.length);
    if (commented) {
      let rest = body.slice(prefix.length).replace(/^\s/, "");
      if (suffix && rest.trimEnd().endsWith(suffix)) rest = rest.trimEnd().slice(0, -suffix.length);
      return indent + rest;
    }
    return indent + style.prefix + body + style.suffix;
  }).join("\n");
  return {
    range: { start: block.start, end: block.end },
    insert: next,
    select: { start: block.start, end: block.start + next.length },
  };
}

export function moveLines(text, sel, delta) {
  const block = lineBounds(text, sel);
  const lines = text.split("\n");
  const startLine = lineCol(text, block.start).line - 1;
  const endLine = lineCol(text, Math.max(block.start, block.end - 1)).line - 1;
  const first = Math.min(startLine, endLine);
  const last = Math.max(startLine, endLine);
  if (delta < 0 && first === 0) return null;
  if (delta > 0 && last >= lines.length - 1) return null;
  const moved = lines.slice(first, last + 1);
  const target = delta < 0 ? first - 1 : first + 1;
  lines.splice(first, moved.length);
  lines.splice(target, 0, ...moved);
  const next = lines.join("\n");
  const offset = (lineIndex) => {
    let at = 0;
    for (let i = 0; i < lineIndex; i++) at += lines[i].length + 1;
    return at;
  };
  const start = offset(target);
  return {
    range: { start: 0, end: text.length },
    insert: next,
    select: { start, end: start + moved.join("\n").length },
  };
}

export function duplicateLines(text, sel) {
  const block = lineBounds(text, sel);
  const lines = text.split("\n");
  const startLine = lineCol(text, block.start).line - 1;
  const endLine = lineCol(text, Math.max(block.start, block.end - 1)).line - 1;
  const first = Math.min(startLine, endLine);
  const last = Math.max(startLine, endLine);
  const copy = lines.slice(first, last + 1);
  lines.splice(last + 1, 0, ...copy);
  const next = lines.join("\n");
  let offset = 0;
  for (let i = 0; i <= last; i++) offset += lines[i].length + 1;
  return {
    range: { start: 0, end: text.length },
    insert: next,
    select: { start: offset, end: offset + copy.join("\n").length },
  };
}

export function continueList(prevText, text, cursor) {
  const before = text.slice(0, cursor);
  const lineStart = before.lastIndexOf("\n") + 1;
  const current = before.slice(lineStart);
  const m = /^(\s*)((?:[-*+] \[[ xX]\] )|(?:[-*+] )|(?:(\d+)\. ))(.*)$/.exec(current);
  if (!m) return null;
  if (!m[4].trim()) {
    return { range: { start: lineStart, end: cursor }, insert: "", select: { start: lineStart, end: lineStart } };
  }
  const indent = m[1];
  let marker = m[2];
  const number = m[3] ? Number(m[3]) + 1 : null;
  if (number !== null) marker = `${number}. `;
  const insert = `\n${indent}${marker}`;
  return {
    range: { start: cursor, end: cursor },
    insert,
    select: { start: cursor + insert.length, end: cursor + insert.length },
  };
}

const isWordChar = (ch) => Boolean(ch) && /[A-Za-z0-9_\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u024f\u0370-\u03ff\u0400-\u04ff]/.test(ch);

export function wordAt(text, offset) {
  let at = Math.max(0, Math.min(offset, text.length));
  if (!isWordChar(text[at]) && at > 0 && isWordChar(text[at - 1])) at -= 1;
  if (!isWordChar(text[at])) return null;
  let start = at, end = at + 1;
  while (start > 0 && isWordChar(text[start - 1])) start--;
  while (end < text.length && isWordChar(text[end])) end++;
  return { start, end };
}

export function nextOccurrence(text, sel) {
  const start = Math.min(sel.start, sel.end);
  const end = Math.max(sel.start, sel.end);
  if (end <= start) return null;
  const needle = text.slice(start, end);
  let found = text.indexOf(needle, end);
  if (found < 0) found = text.indexOf(needle);
  if (found < 0 || (found === start && end === start + needle.length)) return null;
  return { select: { start: found, end: found + needle.length } };
}
