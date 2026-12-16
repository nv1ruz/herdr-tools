// Lightweight syntax tones and the pieces of a line that carry them, plus the stronger
// marks of the words that changed. Pure: no app, runs under `node`.

const C_LIKE = new Set("as async await break case catch class const continue default delete do else enum export extends false finally for from function if implements import in instanceof interface let new null of private protected public readonly return static super switch this throw true try type typeof undefined var void while yield".split(" "));
const PY = new Set("and as assert async await break class continue def elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield".split(" "));
const SH = new Set("if then else elif fi for while do done case esac function export local return exit echo set source alias".split(" "));
const SQL = new Set("SELECT FROM WHERE JOIN LEFT RIGHT INNER OUTER ON GROUP BY ORDER LIMIT INSERT UPDATE DELETE SET VALUES INTO CREATE TABLE ALTER DROP AS AND OR NOT NULL".split(" "));
const JSON = new Set(["true", "false", "null"]);

export function langOf(path) {
  const name = String(path ?? "").split("/").pop() ?? "";
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  if (["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts", "java", "kt", "cs", "c", "h", "cc", "cpp", "hpp", "go", "rs", "swift", "dart", "php"].includes(ext)) return "c";
  if (["py", "rb"].includes(ext)) return "py";
  if (["sh", "bash", "zsh", "fish"].includes(ext)) return "sh";
  if (ext === "sql") return "sql";
  if (["css", "scss", "less"].includes(ext)) return "css";
  if (["json", "jsonc"].includes(ext)) return "json";
  if (["html", "htm", "xml", "svg", "vue", "svelte"].includes(ext)) return "markup";
  if (["yml", "yaml", "toml", "ini"].includes(ext)) return "hash";
  return "plain";
}

// [{ start, end, tone }] with tone in "comment" | "string" | "number" | "keyword".
export function tonesFor(text, lang) {
  const out = [];
  if (lang === "plain") return out;
  const words = lang === "py" ? PY : lang === "sh" ? SH : lang === "sql" ? SQL : lang === "json" ? JSON : lang === "markup" || lang === "css" || lang === "hash" ? C_LIKE : C_LIKE;
  const lineComment = lang === "c" || lang === "json" || lang === "css" ? "//" : lang === "py" || lang === "sh" || lang === "hash" ? "#" : lang === "sql" ? "--" : null;
  const blockA = lang === "c" || lang === "css" || lang === "sql" ? "/*" : lang === "markup" ? "<!--" : null;
  const blockB = blockA === "<!--" ? "-->" : "*/";
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    if (lineComment && rest.startsWith(lineComment)) { out.push({ start: i, end: text.length, tone: "comment" }); break; }
    if (blockA && rest.startsWith(blockA)) {
      const e = text.indexOf(blockB, i + blockA.length);
      const end = e < 0 ? text.length : e + blockB.length;
      out.push({ start: i, end, tone: "comment" });
      i = end;
      continue;
    }
    const ch = text[i];
    if (ch === "\"" || ch === "'" || ch === "`") {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === "\\") { j += 2; continue; }
        if (text[j] === ch) { j++; break; }
        j++;
      }
      const end = Math.min(j, text.length);
      out.push({ start: i, end, tone: "string" });
      i = end;
      continue;
    }
    if (ch >= "0" && ch <= "9" && (i === 0 || !/[A-Za-z0-9_$]/.test(text[i - 1]))) {
      const m = /^(?:0[xob][0-9a-f_]+|\d[\d_]*(?:\.\d[\d_]*)?)/i.exec(rest);
      if (m) { out.push({ start: i, end: i + m[0].length, tone: "number" }); i += m[0].length; continue; }
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const m = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(rest);
      const word = m[0];
      if (words.has(lang === "sql" ? word.toUpperCase() : word)) out.push({ start: i, end: i + word.length, tone: "keyword" });
      i += word.length;
      continue;
    }
    i++;
  }
  return out;
}

// Splits `text` at the tone and mark boundaries: [{ text, tone, marked }], or null when
// there is nothing to style.
export function stylePieces(text, lang, marks) {
  const tones = tonesFor(text, lang);
  const marked = marks ?? [];
  if (!tones.length && !marked.length) return null;
  const cuts = new Set([0, text.length]);
  for (const tone of tones) { cuts.add(tone.start); cuts.add(tone.end); }
  for (const m of marked) { cuts.add(m[0]); cuts.add(m[1]); }
  const sorted = [...cuts].filter((c) => c >= 0 && c <= text.length).sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const start = sorted[i], end = sorted[i + 1];
    if (start === end) continue;
    const tone = tones.find((x) => x.start <= start && end <= x.end)?.tone ?? null;
    const isMarked = marked.some((m) => m[0] < end && m[1] > start);
    const part = text.slice(start, end);
    const last = out[out.length - 1];
    if (last && last.tone === tone && last.marked === isMarked) last.text += part;
    else out.push({ text: part, tone, marked: isMarked });
  }
  return out;
}
