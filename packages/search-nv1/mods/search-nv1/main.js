// Search in the focused pane's folder: fuzzy file names and ripgrep over content,
// with a syntax-coloured preview of the selection. Enter opens the file in a new
// nvim pane at its line, in the same folder the search ran in.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { spaces, panes, focused, exec, run, theme, settings, props, closeOverlay, checking, shared, setShared, notify, readTextFile, appHome } from "herdr";

const BODY = 400;          // list and preview height
const ROW = 40;            // result row height (two lines)
const MAX_FILES = 500;     // file rows kept after filtering
const MAX_GREP = 400;      // content matches kept
const MAX_SCAN = 50000;    // files read from the folder
const NAME_MAX = 52;       // file name chars shown before the middle cut
const DIR_MAX = 64;        // folder chars shown before the start cut
const CONTENT_MAX = 62;    // content line chars shown in a result row
const PREVIEW_MAX = 52;    // preview line chars shown before clipping
const PREVIEW_BEFORE = 10; // grep preview lines before the matched line
const PREVIEW_AFTER = 34;  // grep preview lines after the matched line
const PREVIEW_FILE = 140;  // preview lines read for a file
const OPEN_ACTIONS = ["pane", "tab", "nvim"];
const OPEN_LABELS = { pane: "Pane", tab: "Tab", nvim: "Nvim" };

const firstLine = (text) => String(text ?? "").trim().split("\n")[0].slice(0, 180);

// Where the palette is being run: the focused terminal's live folder, or the
// space's folder when the focused pane is a mod.
function location() {
  const space = spaces().find((s) => s.active);
  const f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const target = f?.pane ?? (f?.tab ? panes().find((p) => p.tab === f.tab)?.pane : null) ?? null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : (space?.machine ?? null);
  if (pane?.mod) return { cwd: space?.folder ?? null, on, space: space?.id ?? null, pane: target };
  return { cwd: pane?.cwd || f?.cwd || space?.folder || null, on, space: space?.id ?? null, pane: target };
}

async function editorInstalled() {
  try {
    const text = await readTextFile(`${appHome()}/mods/editor-nv1/mod.json`);
    return text !== null;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Fuzzy file matching

function greedyHits(term, low) {
  let si = 0, prev = -2, run = 0, score = 0, first = -1;
  const hits = [];
  for (let i = 0; i < low.length && si < term.length; i++) {
    if (low[i] !== term[si]) continue;
    if (first < 0) first = i;
    hits.push(i);
    if (i === prev + 1) { run++; score += 4 + run * 2; }
    else { run = 0; score += 1; }
    if (i === 0 || low[i - 1] === "/" || low[i - 1] === "." || low[i - 1] === "_" || low[i - 1] === "-") score += 6;
    prev = i; si++;
  }
  if (si < term.length) return null;
  score -= Math.min(first, 200) * 0.03 + Math.min(low.length, 400) * 0.005;
  return { score, hits };
}

// A match inside the file name beats one that only spans folders.
function bestTermMatch(term, file) {
  const pathMatch = greedyHits(term, file.low);
  const nameMatch = greedyHits(term, file.lowName);
  if (!pathMatch && !nameMatch) return null;
  const offset = file.rel.length - file.name.length;
  if (nameMatch) {
    const boosted = { score: nameMatch.score + 12, hits: nameMatch.hits.map((i) => i + offset) };
    return pathMatch && pathMatch.score >= boosted.score ? pathMatch : boosted;
  }
  return pathMatch;
}

function fuzzyScore(query, file) {
  let total = 0;
  for (const term of query.split(/\s+/).filter(Boolean)) {
    const match = bestTermMatch(term, file);
    if (!match) return null;
    total += match.score;
  }
  return total;
}

// ---------------------------------------------------------------------------
// Match ranges and clipping

function utf8Width(cp) {
  return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
}

// rg reports submatch offsets in bytes; text rendering uses UTF-16 indexes.
function byteRangesFromSubmatches(text, submatches) {
  const wanted = new Set();
  for (const s of submatches) {
    if (typeof s?.start === "number") wanted.add(s.start);
    if (typeof s?.end === "number") wanted.add(s.end);
  }
  const map = new Map();
  let bytes = 0, i = 0;
  while (i < text.length) {
    if (wanted.has(bytes)) map.set(bytes, i);
    const cp = text.codePointAt(i);
    bytes += utf8Width(cp);
    i += cp > 0xffff ? 2 : 1;
  }
  if (wanted.has(bytes)) map.set(bytes, text.length);
  const out = [];
  for (const s of submatches) {
    if (typeof s?.start !== "number" || typeof s?.end !== "number") continue;
    const a = map.get(s.start), b = map.get(s.end);
    if (a === undefined || b === undefined || b <= a) continue;
    out.push([a, b]);
  }
  out.sort((x, y) => x[0] - y[0]);
  return out;
}

function expandTabs(text, ranges) {
  if (!text.includes("\t")) return { text, ranges: ranges ?? [] };
  const map = new Array(text.length + 1);
  let out = "";
  for (let i = 0; i < text.length; i++) {
    map[i] = out.length;
    out += text[i] === "\t" ? "  " : text[i];
  }
  map[text.length] = out.length;
  const mapped = (ranges ?? [])
    .map(([a, b]) => [map[a] ?? out.length, map[b] ?? out.length])
    .filter(([a, b]) => b > a);
  return { text: out, ranges: mapped };
}

function hitsToRanges(hits) {
  const sorted = [...hits].sort((a, b) => a - b);
  const out = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i === last[1]) last[1] = i + 1;
    else out.push([i, i + 1]);
  }
  return out;
}

function textChunks(text, ranges) {
  const sorted = [...(ranges ?? [])].filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out = [];
  let pos = 0;
  for (const [a, b] of sorted) {
    const start = Math.max(pos, Math.max(0, a));
    const end = Math.min(text.length, b);
    if (start > pos) out.push({ text: text.slice(pos, start), hit: false });
    if (end > start) out.push({ text: text.slice(start, end), hit: true });
    if (end > pos) pos = end;
  }
  if (pos < text.length) out.push({ text: text.slice(pos), hit: false });
  return out.filter((chunk) => chunk.text);
}

function clipEnd(text, max) {
  return text.length <= max ? text : text.slice(0, max - 1) + "…";
}

function clipStartText(text, max) {
  return text.length <= max ? text : "…" + text.slice(text.length - (max - 1));
}

function clipStartWithRanges(text, ranges, max) {
  if (text.length <= max) return { text, ranges };
  const start = text.length - (max - 1);
  const out = "…" + text.slice(start);
  const shift = 1 - start;
  const mapped = [];
  for (const [a, b] of ranges) {
    if (b <= start) continue;
    const na = Math.max(0, Math.max(a, start) + shift);
    const nb = Math.min(out.length, Math.min(b, text.length) + shift);
    if (nb > na) mapped.push([na, nb]);
  }
  return { text: out, ranges: mapped };
}

function clipMiddle(text, ranges, max) {
  if (text.length <= max) return { text, ranges };
  const head = Math.ceil((max - 1) / 2);
  const tail = max - 1 - head;
  const cutStart = head;
  const cutEnd = text.length - tail;
  const shift = cutEnd - cutStart - 1;
  const out = text.slice(0, cutStart) + "…" + text.slice(cutEnd);
  const mapped = [];
  for (const [a, b] of ranges) {
    if (b <= cutStart) mapped.push([a, b]);
    else if (a >= cutEnd) mapped.push([a - shift, b - shift]);
    else {
      if (a < cutStart) mapped.push([a, cutStart]);
      if (b > cutEnd) mapped.push([cutStart + 1, b - shift]);
    }
  }
  const clean = mapped
    .map(([a, b]) => [Math.max(0, a), Math.min(out.length, b)])
    .filter(([a, b]) => b > a);
  return { text: out, ranges: clean };
}

// Keep the first match visible when the line is longer than the row.
function clipAroundRanges(text, ranges, max) {
  if (text.length <= max) return { text, ranges };
  const sorted = [...(ranges ?? [])].sort((x, y) => x[0] - y[0]);
  const first = sorted.length ? sorted[0][0] : 0;
  let start = Math.max(0, first - Math.floor(max * 0.25));
  if (start + max > text.length) start = Math.max(0, text.length - max);
  const end = Math.min(text.length, start + max);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  const shift = prefix.length - start;
  const mapped = [];
  for (const [a, b] of sorted) {
    if (b <= start || a >= end) continue;
    const na = Math.max(a, start) + shift;
    const nb = Math.min(b, end) + shift;
    if (nb > na) mapped.push([na, nb]);
  }
  return { text: prefix + text.slice(start, end) + suffix, ranges: mapped };
}

// ---------------------------------------------------------------------------
// Light syntax colouring for the preview

const KEYWORDS = {
  js: new Set("const let var function return if else for while do switch case break continue class extends new try catch finally throw typeof instanceof in of async await import export from default this super yield static get set void delete".split(" ")),
  py: new Set("def class return if elif else for while in not and or is import from as try except finally raise with lambda async await pass break continue yield global nonlocal del assert match case".split(" ")),
  rs: new Set("fn let mut pub struct enum impl trait use mod crate match if else for while loop return self Self as in ref where async await dyn const static type unsafe extern move break continue".split(" ")),
  sh: new Set("if then else elif fi for in do done case esac while until function export local return break continue".split(" ")),
  go: new Set("package import func return if else for range var const type struct interface map chan go defer select switch case break continue default".split(" ")),
  json: new Set(),
  sql: new Set("SELECT FROM WHERE JOIN LEFT RIGHT INNER OUTER ON GROUP BY ORDER LIMIT INSERT UPDATE DELETE SET VALUES INTO CREATE TABLE ALTER DROP AS AND OR NOT NULL".split(" ")),
  css: new Set(),
  generic: new Set(),
};

const TYPE = {
  ts: "#5aa2e8", tsx: "#5aa2e8", js: "#e8d44f", jsx: "#e8d44f", mjs: "#e8d44f", cjs: "#e8d44f",
  json: "#a3b1af", jsonc: "#a3b1af", md: "#7fb0d9", mdx: "#7fb0d9",
  css: "#5fb3d9", scss: "#cf7aa8", less: "#6fa3c9", html: "#e08a5a", vue: "#6fc494", svelte: "#e07070",
  py: "#6fb3d9", rb: "#e06c75", go: "#5fc9d6", rs: "#c79a7a", java: "#d98a6a", kt: "#b79bc7",
  php: "#8f8fd9", cs: "#9d7cd8", c: "#8fa3b8", h: "#8fa3b8", cpp: "#8fa3b8", hpp: "#8fa3b8",
  sh: "#8fbf9a", bash: "#8fbf9a", zsh: "#8fbf9a", fish: "#8fbf9a",
  yml: "#d9b372", yaml: "#d9b372", toml: "#d9b372", ini: "#a3b1af",
  sql: "#b79bc7", lua: "#5b8def", txt: "#8b9896", log: "#8b9896",
};

function badge(rel, t) {
  const name = rel.split("/").pop() || rel;
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  const color = TYPE[ext] ?? t.dim;
  const label = ext === "json" || ext === "jsonc" ? "J" : (ext || "·").slice(0, 3).toUpperCase();
  return div()
    .w(18).h(15).flex_none().rounded(3)
    .bg(color + "1f").border(1).border_color(color + "38")
    .flex().items_center().justify_center()
    .text_size(8.5).font_semibold().text_color(color)
    .child(label);
}

function langOf(rel) {
  const ext = rel.includes(".") ? rel.split(".").pop().toLowerCase() : "";
  if (["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts"].includes(ext)) return "js";
  if (["py", "pyw"].includes(ext)) return "py";
  if (ext === "rs") return "rs";
  if (["sh", "bash", "zsh", "fish"].includes(ext)) return "sh";
  if (ext === "go") return "go";
  if (["json", "jsonc"].includes(ext)) return "json";
  if (ext === "sql") return "sql";
  if (["css", "scss", "sass", "less"].includes(ext)) return "css";
  if (["html", "htm", "xml", "svg", "vue", "svelte"].includes(ext)) return "html";
  if (["md", "mdx", "markdown"].includes(ext)) return "md";
  if (["yml", "yaml"].includes(ext)) return "yaml";
  if (ext === "toml") return "toml";
  if (ext === "lua") return "lua";
  return "generic";
}

function mdTokens(text) {
  if (/^\s{0,3}#{1,6}\s/.test(text)) return [{ kind: "heading", text }];
  const out = [];
  const re = /(`[^`]*`)|(\*\*[^*]+\*\*)/g;
  let idx = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > idx) out.push({ kind: "plain", text: text.slice(idx, m.index) });
    out.push({ kind: m[1] ? "string" : "keyword", text: m[0] });
    idx = m.index + m[0].length;
  }
  if (idx < text.length) out.push({ kind: "plain", text: text.slice(idx) });
  return out;
}

function tokenizeLine(text, lang, state) {
  if (lang === "md") return mdTokens(text);
  if (lang === "html") return [{ kind: "plain", text }];
  const keywords = KEYWORDS[lang] ?? KEYWORDS.generic;
  const hash = lang === "py" || lang === "sh" || lang === "yaml" || lang === "toml";
  const dashdash = lang === "sql" || lang === "lua";
  const out = [];
  const push = (kind, s) => {
    if (!s) return;
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += s;
    else out.push({ kind, text: s });
  };
  let i = 0;
  while (i < text.length) {
    if (state.block) {
      const end = text.indexOf("*/", i);
      if (end < 0) { push("comment", text.slice(i)); break; }
      push("comment", text.slice(i, end + 2));
      i = end + 2;
      state.block = false;
      continue;
    }
    const ch = text[i], next = text[i + 1];
    if (!hash && !dashdash && ch === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) { push("comment", text.slice(i)); state.block = true; break; }
      push("comment", text.slice(i, end + 2));
      i = end + 2;
      continue;
    }
    if ((!hash && !dashdash && ch === "/" && next === "/")
      || (hash && ch === "#")
      || (dashdash && ch === "-" && next === "-")) {
      push("comment", text.slice(i));
      break;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === "\\") { j += 2; continue; }
        if (text[j] === ch) { j++; break; }
        j++;
      }
      push("string", text.slice(i, j));
      i = j;
      continue;
    }
    if (ch >= "0" && ch <= "9" && (i === 0 || !/[A-Za-z_$]/.test(text[i - 1]))) {
      let j = i + 1;
      while (j < text.length && /[0-9a-fA-FxXoObB._]/.test(text[j])) j++;
      push("number", text.slice(i, j));
      i = j;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < text.length && /[A-Za-z0-9_$]/.test(text[j])) j++;
      const word = text.slice(i, j);
      let kind = "plain";
      if (["true", "false", "null", "undefined", "None", "True", "False", "nil"].includes(word)) kind = "constant";
      else if (keywords.has(word) || (lang === "sql" && keywords.has(word.toUpperCase()))) kind = "keyword";
      else if (j < text.length && text[j] === "(") kind = "function";
      else if (/^[A-Z][A-Za-z0-9]*$/.test(word)) kind = "type";
      push(kind, word);
      i = j;
      continue;
    }
    push("plain", ch);
    i++;
  }
  return out;
}

function applyRangesToTokens(tokens, ranges) {
  if (!ranges || !ranges.length) return tokens.map((token) => ({ ...token, hit: false }));
  const out = [];
  let offset = 0;
  for (const token of tokens) {
    const start = offset, end = offset + token.text.length;
    let pos = start;
    for (const [a, b] of ranges) {
      const s = Math.max(a, start), e = Math.min(b, end);
      if (e <= s) continue;
      if (s > pos) out.push({ text: token.text.slice(pos - start, s - start), kind: token.kind, hit: false });
      out.push({ text: token.text.slice(s - start, e - start), kind: token.kind, hit: true });
      pos = e;
    }
    if (pos < end) out.push({ text: token.text.slice(pos - start), kind: token.kind, hit: false });
    offset = end;
  }
  return out.filter((chunk) => chunk.text);
}

function spanEl(t, chunk, opts) {
  const mapped = opts.kinds && chunk.kind ? opts.kinds[chunk.kind] : undefined;
  const color = chunk.hit ? t.accent : (mapped ?? chunk.color ?? opts.color);
  let el = div()
    .flex_none()
    .whitespace_nowrap()
    .text_size(opts.size)
    .text_color(color)
    .child(chunk.text);
  if (opts.font) el = el.font_family(opts.font);
  if (chunk.hit) el = el.font_semibold();
  return el;
}

function richLine(t, chunks, opts) {
  return h_flex()
    .gap(0)
    .flex_1()
    .min_w(0)
    .overflow_hidden()
    .children(chunks.map((chunk) => spanEl(t, chunk, opts)));
}

// ---------------------------------------------------------------------------

export default class Search extends View {
  init(_props, cx) {
    this.mode = "files"; // files | grep
    this.query = "";
    this.hidden = Boolean(shared("search.hidden"));
    this.scopePref = shared("search.scope") === "repo";
    this.loc = location();
    this.baseCwd = this.loc.cwd;
    this.cwd = this.baseCwd;
    this.repoRoot = undefined;
    this.on = this.loc.on;
    this.paneId = this.loc.pane ?? null;
    const openPref = shared("search.open");
    this.openAction = OPEN_ACTIONS.includes(openPref) ? openPref : "pane";
    this.hasEditor = false;
    this.opening = false;
    this.files = null;
    this.fileCount = 0;
    this.filesGen = 0;
    this.matchCount = 0;
    this.filesLoading = Boolean(this.cwd);
    this.filesError = this.cwd ? "" : "No working folder";
    this.results = [];
    this.at = 0;
    this.scroll = 0;
    this.seq = 0;
    this.grepBusy = false;
    this.grepError = "";
    this.preview = null;
    this.previewRel = "";
    this.previewLine = null;
    this.previewErr = "";
    this.previewSeq = 0;
    this.inputFocused = false;
    this.input = InputState.new({ placeholder: "Search files or content…" });
    this.input.on("focus", (_e, cx) => {
      this.inputFocused = true;
      cx.notify();
    });
    this.input.on("blur", (_e, cx) => {
      this.inputFocused = false;
      cx.notify();
    });
    this.input.on("change", (_e, cx) => {
      this.query = this.input.value();
      this.onQuery(cx);
    });
    this.input.on("submit", (e, cx) => {
      if (e?.secondary) this.openInTab(this.results[this.at], cx);
      else this.open(this.results[this.at], cx);
    });
    this.handle = cx.focus_handle();
    try {
      cx.bind_keys([{ keystroke: "tab", action: "search_nv1_toggle_mode", context: "SearchNv1" }]);
    } catch {}
    if (checking()) return;
    cx.spawn(async (cx) => {
      this.hasEditor = await editorInstalled();
      cx.notify();
    });
    this.handle.focus();
    this.focusInput();
    cx.timer.after(600, () => this.focusInput());
    if (this.cwd) {
      if (this.scopePref) {
        cx.spawn(async (cx) => {
          const root = await this.detectRepo();
          if (this.scopePref && root) this.cwd = root;
          this.loadFiles(cx);
          if (this.mode === "grep" && this.query.trim()) this.startGrep(cx, 0);
          cx.notify();
        });
      } else {
        this.loadFiles(cx);
        cx.spawn(async (cx) => {
          await this.detectRepo();
          cx.notify();
        });
      }
    }
  }

  async detectRepo() {
    if (!this.baseCwd) {
      this.repoRoot = null;
      return null;
    }
    try {
      const r = await exec("git", ["rev-parse", "--show-toplevel"],
        { cwd: this.baseCwd, on: this.on, timeout: 5000 });
      this.repoRoot = r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
    } catch {
      this.repoRoot = null;
    }
    return this.repoRoot;
  }

  scopeActive() {
    return this.scopePref && Boolean(this.repoRoot);
  }

  applyRoot(root, cx) {
    if (!root || root === this.cwd) {
      cx.notify();
      return;
    }
    this.cwd = root;
    this.reloadForRoot(cx);
  }

  reloadForRoot(cx) {
    this.at = 0;
    this.scroll = 0;
    this.filesError = "";
    this.grepError = "";
    this.clearPreview();
    this.results = [];
    this.files = null;
    this.fileCount = 0;
    this.matchCount = 0;
    if (this.cwd) this.loadFiles(cx);
    if (this.mode === "grep") {
      this.startGrep(cx, 0);
      cx.notify();
    } else if (!this.cwd) {
      this.filesError = "No working folder";
      cx.notify();
    }
  }

  toggleScope(cx) {
    this.query = this.input.value();
    if (this.scopeActive()) {
      this.scopePref = false;
      setShared("search.scope", "cwd");
      this.applyRoot(this.baseCwd, cx);
    } else {
      cx.spawn(async (cx) => {
        const root = this.repoRoot || await this.detectRepo();
        if (!root) {
          notify({ title: "Search", body: "Not a git repository", level: "warning" });
          cx.notify();
          return;
        }
        this.scopePref = true;
        setShared("search.scope", "repo");
        this.applyRoot(root, cx);
        cx.notify();
      });
    }
    this.focusInput();
    cx.notify();
  }

  focusInput() {
    this.inputFocused = true;
    this.input.focus();
  }

  keepFocus(cx) {
    this.focusInput();
    cx.timer.after(10, () => this.focusInput());
  }

  // Typing while the keyboard is not on the field (a click in the preview can
  // leave it on the overlay): focus the field and type the character anyway.
  typeIntoInput(ch, cx) {
    this.focusInput();
    const value = this.input.value();
    const range = this.input.selected_range();
    const start = Math.max(0, Math.min(range?.start ?? value.length, value.length));
    const end = Math.max(start, Math.min(range?.end ?? start, value.length));
    const next = value.slice(0, start) + ch + value.slice(end);
    this.input.set_value(next);
    const caret = start + ch.length;
    this.input.set_selected_range({ start: caret, end: caret });
    this.focusInput();
    this.query = next;
    this.onQuery(cx);
  }

  close() {
    closeOverlay(props().overlay);
  }

  loadFiles(cx) {
    const cwd = this.cwd, on = this.on, hidden = this.hidden;
    const token = ++this.filesGen;
    this.filesLoading = true;
    this.filesError = "";
    cx.spawn(async (cx) => {
      const tryRun = async (cmd, args) => {
        try { return await exec(cmd, args, { cwd, on, timeout: 30000 }); }
        catch (error) { return { code: -1, stdout: "", stderr: String(error) }; }
      };
      const rgArgs = ["--files", "--glob", "!.git"];
      if (hidden) rgArgs.push("--hidden");
      let r = await tryRun("rg", rgArgs);
      if (!r || r.code >= 2) {
        const fdArgs = ["--type", "f", "--exclude", ".git"];
        if (hidden) fdArgs.push("--hidden");
        const fd = await tryRun("fd", fdArgs);
        if (fd && fd.code <= 1) r = fd;
      }
      if (token !== this.filesGen) return;
      this.filesLoading = false;
      if (!r || r.code >= 2) {
        this.files = [];
        this.fileCount = 0;
        this.filesError = firstLine(r?.stderr) || "Cannot list files";
        this.results = [];
        cx.notify();
        return;
      }
      const out = [];
      const seen = new Set();
      for (const raw of r.stdout.split("\n")) {
        const rel = raw.replace(/\r$/, "");
        if (!rel || seen.has(rel)) continue;
        seen.add(rel);
        if (out.length >= MAX_SCAN) break;
        const cut = rel.lastIndexOf("/");
        const name = cut >= 0 ? rel.slice(cut + 1) : rel;
        out.push({
          kind: "file",
          rel,
          low: rel.toLowerCase(),
          name,
          lowName: name.toLowerCase(),
          dir: cut >= 0 ? rel.slice(0, cut + 1) : "",
        });
      }
      this.files = out;
      this.fileCount = out.length;
      this.filesError = "";
      if (this.mode === "files") {
        this.filterFiles();
        this.at = 0;
        this.scroll = 0;
        this.previewSoon(cx);
      }
      cx.notify();
    });
  }

  filterFiles() {
    const files = this.files ?? [];
    const query = this.query.trim().toLowerCase();
    if (!query) {
      this.matchCount = files.length;
      this.results = files.slice(0, MAX_FILES);
      return;
    }
    const scored = [];
    for (const file of files) {
      const score = fuzzyScore(query, file);
      if (score !== null) scored.push({ file, score });
    }
    scored.sort((a, b) => b.score - a.score
      || a.file.rel.length - b.file.rel.length
      || (a.file.rel < b.file.rel ? -1 : 1));
    this.matchCount = scored.length;
    this.results = scored.slice(0, MAX_FILES).map((entry) => entry.file);
  }

  onQuery(cx) {
    if (this.mode === "files") {
      this.seq++;
      this.filterFiles();
      this.at = 0;
      this.scroll = 0;
      this.previewSoon(cx);
      cx.notify();
    } else {
      this.startGrep(cx, 90);
      cx.notify();
    }
  }

  startGrep(cx, delay) {
    const seq = ++this.seq;
    const query = this.query.trim();
    this.at = 0;
    this.scroll = 0;
    this.grepError = "";
    this.grepBusy = false;
    if (!this.cwd) {
      this.results = [];
      this.grepError = "No working folder";
      this.clearPreview();
      cx.notify();
      return;
    }
    if (!query) {
      this.results = [];
      this.clearPreview();
      cx.notify();
      return;
    }
    this.grepBusy = true;
    cx.spawn(async (cx) => {
      if (delay) await cx.sleep(delay);
      if (seq !== this.seq) return;
      await this.runGrep(seq, cx);
    });
  }

  async runGrep(seq, cx) {
    const query = this.query.trim();
    if (!query || seq !== this.seq) return;
    let r;
    try {
      const args = ["--json", "--no-messages", "--smart-case"];
      if (this.hidden) args.push("--hidden", "--glob", "!.git");
      args.push("--", query);
      r = await exec("rg", args, { cwd: this.cwd, on: this.on, timeout: 15000 });
    } catch (error) {
      if (seq !== this.seq) return;
      this.grepBusy = false;
      this.grepError = firstLine(String(error)) || "rg failed";
      this.results = [];
      this.clearPreview();
      cx.notify();
      return;
    }
    if (seq !== this.seq) return;
    this.grepBusy = false;
    if (r.code >= 2) {
      this.results = [];
      this.grepError = firstLine(r.stderr) || "rg failed";
      this.clearPreview();
      cx.notify();
      return;
    }
    const out = [];
    if (r.code === 0) {
      for (const line of r.stdout.split("\n")) {
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg?.type !== "match") continue;
        const rel = msg.data?.path?.text;
        const text = msg.data?.lines?.text;
        if (!rel || typeof text !== "string") continue;
        const rawText = text.replace(/\r?\n$/, "");
        const subs = Array.isArray(msg.data?.submatches) ? msg.data.submatches : [];
        const ranges = subs.length ? byteRangesFromSubmatches(rawText, subs) : [];
        const expanded = expandTabs(rawText, ranges);
        out.push({
          kind: "grep",
          rel,
          line: msg.data?.line_number ?? 0,
          text: expanded.text,
          ranges: expanded.ranges,
        });
        if (out.length >= MAX_GREP) break;
      }
    }
    out.sort((a, b) => a.rel.localeCompare(b.rel) || a.line - b.line);
    this.results = out;
    this.at = 0;
    this.scroll = 0;
    if (out.length) this.previewSoon(cx);
    else this.clearPreview();
    cx.notify();
  }

  setMode(mode, cx) {
    this.query = this.input.value();
    this.focusInput();
    if (mode !== "files" && mode !== "grep") return;
    if (this.mode === mode) return;
    this.mode = mode;
    this.at = 0;
    this.scroll = 0;
    this.grepError = "";
    if (mode === "files") {
      this.seq++;
      this.grepBusy = false;
      this.filterFiles();
      this.clearPreview();
      this.previewSoon(cx);
      cx.notify();
    } else {
      this.results = [];
      this.clearPreview();
      this.startGrep(cx, 0);
      cx.notify();
    }
    // Tab can trigger GPUI's focus traversal; pull the keyboard back to the field.
    cx.timer.after(30, () => this.focusInput());
  }

  clearPreview() {
    this.previewSeq++;
    this.preview = null;
    this.previewRel = "";
    this.previewLine = null;
    this.previewErr = "";
  }

  cycleOpen(cx) {
    const i = OPEN_ACTIONS.indexOf(this.openAction);
    this.openAction = OPEN_ACTIONS[(i + 1) % OPEN_ACTIONS.length];
    setShared("search.open", this.openAction);
    this.focusInput();
    cx.notify();
  }

  toggleHidden(cx) {
    this.query = this.input.value();
    this.hidden = !this.hidden;
    setShared("search.hidden", this.hidden);
    this.at = 0;
    this.scroll = 0;
    this.results = [];
    this.clearPreview();
    if (this.mode === "files") {
      this.seq++;
      if (this.cwd) this.loadFiles(cx);
      else cx.notify();
    } else {
      this.startGrep(cx, 0);
      if (this.cwd) this.loadFiles(cx);
    }
    this.focusInput();
    cx.notify();
  }

  previewSoon(cx) {
    const item = this.results[this.at];
    const token = ++this.previewSeq;
    this.previewErr = "";
    if (!item) {
      this.preview = null;
      this.previewRel = "";
      this.previewLine = null;
      return;
    }
    this.previewRel = item.rel;
    this.previewLine = item.kind === "grep" ? item.line : null;
    const cwd = this.cwd, on = this.on;
    const from = item.kind === "grep" ? Math.max(1, item.line - PREVIEW_BEFORE) : 1;
    const to = item.kind === "grep" ? item.line + PREVIEW_AFTER : PREVIEW_FILE;
    const lang = langOf(item.rel);
    cx.spawn(async (cx) => {
      await cx.sleep(35);
      if (token !== this.previewSeq) return;
      let r;
      try {
        r = await exec("sed", ["-n", `${from},${to}p`, "--", item.rel], { cwd, on, timeout: 8000 });
      } catch (error) {
        if (token !== this.previewSeq) return;
        this.preview = null;
        this.previewErr = firstLine(String(error)) || "Cannot read the file";
        cx.notify();
        return;
      }
      if (token !== this.previewSeq) return;
      if (r.code !== 0 || r.stdout.includes("\0")) {
        this.preview = null;
        this.previewErr = r.code !== 0
          ? (firstLine(r.stderr) || "Cannot read the file")
          : "Binary file — no preview";
      } else {
        const raw = r.stdout.replace(/\n$/, "");
        const rawLines = raw ? raw.split("\n").map((line) => line.replace(/\r$/, "")) : [];
        const state = { block: false };
        const rows = rawLines.map((rawLine, i) => {
          const lineNo = from + i;
          const hot = item.kind === "grep" && lineNo === item.line;
          let display = expandTabs(rawLine, []).text;
          let ranges = [];
          if (hot) {
            const clipped = clipAroundRanges(display, item.ranges ?? [], PREVIEW_MAX);
            display = clipped.text;
            ranges = clipped.ranges;
          } else {
            display = clipEnd(display, PREVIEW_MAX);
          }
          if (!display) display = " ";
          const tokens = tokenizeLine(display, lang, state);
          // Split tokens that fall under a query match, keeping their syntax kind.
          const chunks = hot && ranges.length
            ? applyRangesToTokens(tokens, ranges)
            : tokens.map((token) => ({ ...token, hit: false }));
          return { no: lineNo, hot, chunks };
        });
        const above = item.kind === "grep" && from > 1 ? from - 1 : 0;
        const below = rawLines.length >= Math.max(0, to - from + 1);
        this.preview = { rel: item.rel, line: item.kind === "grep" ? item.line : null, from, rows, above, below };
      }
      cx.notify();
    });
  }

  open(item, cx, action = this.openAction) {
    if (!item || !this.cwd || this.opening) return;
    if (this.mode === "grep" && this.grepBusy) return;
    const line = item.kind === "grep" ? item.line : 1;
    const rel = item.rel;
    const root = this.cwd.replace(/\/+$/, "");
    const file = rel.startsWith("/") ? rel : `${root}/${rel}`;
    const folder = this.cwd;
    const on = this.on ?? null;
    const pane = this.paneId;
    const target = OPEN_ACTIONS.includes(action) ? action : "pane";
    this.opening = true;
    cx.spawn(async () => {
      const editor = target === "nvim" ? false : await editorInstalled();
      this.close();
      if (editor) {
        if (target === "pane" && pane) {
          run("pane.split", {
            direction: "right",
            pane,
            mod: "editor-nv1",
            props: { file, on, line },
          });
        } else {
          run("tab.new", { mod: "editor-nv1", props: { file, on, line } });
        }
        return;
      }
      run("terminal.open", {
        argv: ["nvim", `+${line}`, "--", rel],
        folder,
        place: target === "tab" ? "tab" : "right",
      });
    });
  }

  openInTab(item, cx) {
    this.open(item, cx, "tab");
  }

  reveal() {
    const top = this.at * ROW;
    const max = Math.max(0, this.results.length * ROW - BODY);
    if (top < this.scroll) this.scroll = top;
    else if (top + ROW > this.scroll + BODY) this.scroll = top + ROW - BODY;
    this.scroll = Math.max(0, Math.min(this.scroll, max));
  }

  move(delta, cx) {
    const n = this.results.length;
    if (!n) return;
    this.at = (this.at + delta + n) % n;
    this.reveal();
    this.previewSoon(cx);
  }

  toggleMode(cx) {
    this.query = this.input.value();
    return this.setMode(this.mode === "files" ? "grep" : "files", cx);
  }

  key(e, cx) {
    const k = e.key;
    if (k === "escape") {
      cx.stop_propagation();
      return this.close();
    }
    const control = e.modifiers?.control;
    if (k === "down" || (control && k === "n")) {
      this.move(1, cx);
      cx.stop_propagation();
      return cx.notify();
    }
    if (k === "up" || (control && k === "p")) {
      this.move(-1, cx);
      cx.stop_propagation();
      return cx.notify();
    }
    if (!this.inputFocused && e.key_char && !control && !e.modifiers?.alt && !e.modifiers?.platform) {
      cx.stop_propagation();
      this.typeIntoInput(e.key_char, cx);
    }
  }

  status() {
    if (this.mode === "files") {
      if (this.filesError) return "";
      if (this.filesLoading) return "loading…";
      if (this.query.trim()) return `${this.matchCount} of ${this.fileCount} files`;
      return `${this.fileCount} files`;
    }
    if (this.grepBusy) return "searching…";
    if (this.grepError) return "error";
    if (this.query.trim()) return `${this.results.length}${this.results.length >= MAX_GREP ? "+" : ""} matches`;
    return "";
  }

  tab(t, mode, label) {
    const active = this.mode === mode;
    return div()
      .id(`sr-tab-${mode}`)
      .px(8)
      .py(3)
      .rounded(5)
      .text_size(11.5)
      .cursor_pointer()
      .when(active, (el) => el.bg(t.hover).text_color(t.foreground).font_semibold())
      .when(!active, (el) => el.text_color(t.dim).hover((s) => s.text_color(t.foreground)))
      .on_click((_e, cx) => this.setMode(mode, cx))
      .child(label);
  }

  hiddenTab(t) {
    const active = this.hidden;
    return div()
      .id("sr-hidden")
      .px(8)
      .py(3)
      .rounded(5)
      .text_size(11.5)
      .cursor_pointer()
      .when(active, (el) => el.bg(t.hover).text_color(t.accent).font_semibold())
      .when(!active, (el) => el.text_color(t.dim).hover((s) => s.text_color(t.foreground)))
      .on_click((_e, cx) => this.toggleHidden(cx))
      .child(active ? "● Hidden" : "Hidden");
  }

  scopeTab(t) {
    const active = this.scopeActive();
    return div()
      .id("sr-scope")
      .px(8)
      .py(3)
      .rounded(5)
      .text_size(11.5)
      .cursor_pointer()
      .when(active, (el) => el.bg(t.hover).text_color(t.accent).font_semibold())
      .when(!active, (el) => el.text_color(t.dim).hover((s) => s.text_color(t.foreground)))
      .on_click((_e, cx) => this.toggleScope(cx))
      .child(active ? "● Repo" : "Repo");
  }

  openChip(t) {
    return h_flex()
      .id("sr-open")
      .flex_none()
      .items_center()
      .gap(4)
      .px(8)
      .py(3)
      .rounded(5)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.cycleOpen(cx))
      .child(div().text_size(11.5).text_color(t.dim).child("Open"))
      .child(div().text_size(11.5).text_color(t.foreground).child(OPEN_LABELS[this.openAction]))
      .child(div().text_size(10.5).text_color(t.dim).child("⌄"));
  }

  stateBlock(t, title, hint, bad) {
    return v_flex()
      .flex_1()
      .w_full()
      .min_h(0)
      .items_center()
      .justify_center()
      .p(16)
      .gap(3)
      .child(div().text_size(12.5).text_center().text_color(bad ? t.blocked : t.dim).child(title))
      .when(Boolean(hint), (el) => el.child(div().text_size(11).text_center().text_color(t.dim).child(hint)));
  }

  emptyMessage() {
    if (this.mode === "files") {
      if (this.filesLoading) return { title: "Loading files…", hint: "", bad: false };
      if (this.filesError) return { title: this.filesError, hint: "", bad: true };
      if (this.query.trim()) return { title: "No matches", hint: "try fewer words or switch to Content  (Tab)", bad: false };
      return { title: "No files", hint: this.hidden ? "" : "Hidden is off · toggle it to include dotfiles", bad: false };
    }
    if (!this.query.trim()) return { title: "Type to search file contents", hint: "Tab switches between Files and Content", bad: false };
    if (this.grepError) return { title: this.grepError, hint: "", bad: true };
    if (this.grepBusy) return { title: "Searching…", hint: "", bad: false };
    return { title: "No matches", hint: "try fewer words or switch to Files  (Tab)", bad: false };
  }

  row(t, item, i) {
    const selected = i === this.at;
    const base = h_flex()
      .id(`sr-row-${this.mode}-${i}`)
      .h(ROW)
      .px(8)
      .mx(4)
      .rounded(6)
      .border_l(2)
      .border_color(selected ? t.accent : "#00000000")
      .gap(8)
      .items_center()
      .cursor_pointer()
      .when(selected, (el) => el.bg(t.raised))
      .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => {
        this.at = i;
        cx.notify();
        this.open(item, cx);
      });

    if (item.kind === "grep") {
      const clip = clipAroundRanges(item.text, item.ranges ?? [], CONTENT_MAX);
      const chunks = textChunks(clip.text, clip.ranges);
      const rel = clipStartText(item.rel, DIR_MAX + 8);
      const cut = rel.lastIndexOf("/");
      const dir = cut >= 0 ? rel.slice(0, cut + 1) : "";
      const file = cut >= 0 ? rel.slice(cut + 1) : rel;
      return base
        .child(v_flex().flex_1().min_w(0).justify_center().gap(1)
          .child(h_flex().gap(8).min_w(0).items_center()
            .child(richLine(t, chunks, { size: 12.5, color: selected ? t.foreground : t.muted }))
            .child(div().flex_none().px(5).py(1).rounded(4).bg(t.hover).text_size(10).font_semibold().text_color(t.accent).child(`:${item.line}`)))
          .child(h_flex().gap(0).min_w(0).overflow_hidden()
            .when(Boolean(dir), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(dir)))
            .child(div().flex_none().text_size(10.5).text_color(t.muted).child(file))));
    }

    const query = this.query.trim().toLowerCase();
    const hits = new Set();
    if (query) {
      for (const term of query.split(/\s+/).filter(Boolean)) {
        const match = bestTermMatch(term, item);
        if (match) for (const h of match.hits) hits.add(h);
      }
    }
    const nameStart = item.rel.length - item.name.length;
    const nameHits = new Set(), dirHits = new Set();
    for (const h of hits) {
      if (h >= nameStart) nameHits.add(h - nameStart);
      else dirHits.add(h);
    }
    const nameClip = clipMiddle(item.name, hitsToRanges(nameHits), NAME_MAX);
    const nameChunks = textChunks(nameClip.text, nameClip.ranges);
    const lines = [richLine(t, nameChunks, { size: 12.5, color: t.foreground })];
    if (item.dir) {
      const dirClip = clipStartWithRanges(item.dir, hitsToRanges(dirHits), DIR_MAX);
      lines.push(richLine(t, textChunks(dirClip.text, dirClip.ranges), { size: 10.5, color: t.dim }));
    }
    return base
      .child(badge(item.rel, t))
      .child(v_flex().flex_1().min_w(0).justify_center().gap(1).children(lines));
  }

  previewHeaderEl(t) {
    const rel = this.previewRel;
    if (!rel) {
      return h_flex().h(34).flex_none().items_center().px(10).border_b(1).border_color(t.border)
        .child(div().text_size(11).text_color(t.dim).child("Preview"));
    }
    return h_flex().h(34).flex_none().items_center().px(10).gap(8).border_b(1).border_color(t.border)
      .child(badge(rel, t))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground)
        .child(clipStartText(rel, 56)))
      .when(this.previewLine !== null, (el) =>
        el.child(div().flex_none().px(5).py(1).rounded(4).bg(t.hover).text_size(10).font_semibold().text_color(t.accent).child(`L${this.previewLine}`)));
  }

  previewBody() {
    const t = theme(), s = settings();
    if (this.previewErr) return this.stateBlock(t, this.previewErr, "", true);
    if (!this.preview) {
      return this.stateBlock(t, this.results.length ? "Loading…" : "Select a result", this.results.length ? "" : "↑↓ to move", false);
    }
    if (!this.preview.rows.length) return this.stateBlock(t, "Empty file", "", false);
    const kinds = {
      comment: t.dim,
      string: t.ansi2,
      number: t.ansi1,
      keyword: t.ansi5,
      function: t.ansi4,
      type: t.ansi3,
      constant: t.ansi6,
      heading: t.accent,
    };
    const marker = (text) => h_flex()
      .h(17)
      .flex_none()
      .items_center()
      .px(8)
      .text_size(10)
      .text_color(t.dim)
      .child(text);
    const rows = this.preview.rows.map((row) => h_flex()
      .h(17)
      .flex_none()
      .gap(8)
      .items_center()
      .px(8)
      .border_l(2)
      .border_color(row.hot ? t.accent : "#00000000")
      .when(row.hot, (el) => el.bg(t.hover))
      .child(div().w(36).flex_none().text_right().text_size(10.5)
        .when(row.hot, (el) => el.text_color(t.accent).font_semibold())
        .when(!row.hot, (el) => el.text_color(t.dim))
        .child(String(row.no)))
      .child(richLine(t, row.chunks, {
        size: 11.3,
        color: row.hot ? t.foreground : t.muted,
        font: s.font_family,
        kinds,
      })));
    const above = this.preview.above > 0 ? marker(`⋯ ${this.preview.above} lines above`) : null;
    const below = this.preview.below ? marker("⋯ more lines below") : null;
    return v_flex()
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .py(3)
      .children([above, ...rows, below].filter(Boolean));
  }

  render(cx) {
    const t = theme();
    const rows = this.results;
    this.at = rows.length ? Math.max(0, Math.min(this.at, rows.length - 1)) : 0;
    const maxScroll = Math.max(0, rows.length * ROW - BODY);
    this.scroll = Math.max(0, Math.min(this.scroll, maxScroll));
    if (rows.length) this.reveal();

    const rowTop = (i) => i * ROW - this.scroll;
    const visible = (i) => {
      const top = i * ROW;
      return top + ROW > this.scroll && top < this.scroll + BODY;
    };

    const list = v_flex()
      .id("sr-list")
      .h(BODY)
      .flex_1()
      .min_w(0)
      .min_h(0)
      .overflow_hidden()
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.background)
      .on_scroll_wheel((e, cx) => {
        const max = Math.max(0, this.results.length * ROW - BODY);
        if (!max) return;
        this.scroll = Math.max(0, Math.min(this.scroll - e.delta.y, max));
        const n = this.results.length;
        while (this.at < n - 1 && this.at * ROW < this.scroll) this.at++;
        while (this.at > 0 && (this.at + 1) * ROW > this.scroll + BODY) this.at--;
        this.previewSoon(cx);
        cx.notify();
      });

    const total = rows.length * ROW;
    const thumb = total > BODY ? (() => {
      const track = BODY - 8;
      const height = Math.max(24, Math.round(track * BODY / total));
      const top = 4 + Math.round((maxScroll ? this.scroll / maxScroll : 0) * Math.max(0, track - height));
      return div().id("sr-list-thumb").absolute().right(2).top(top).w(3).h(height).rounded(2).bg(t.border);
    })() : null;

    const listWithRows = rows.length
      ? list.children([
          ...rows.map((item, i) => (visible(i)
            ? this.row(t, item, i)
                .absolute()
                .left(0)
                .right(0)
                .top(rowTop(i))
                .bottom(BODY - rowTop(i) - ROW)
            : null)).filter(Boolean),
          ...(thumb ? [thumb] : []),
        ])
      : list.child((() => {
          const empty = this.emptyMessage();
          return this.stateBlock(t, empty.title, empty.hint, empty.bad);
        })());

    const header = h_flex()
      .flex_none()
      .items_center()
      .gap(8)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Search"))
      .child(h_flex()
        .id("sr-types")
        .flex_none()
        .items_center()
        .gap(2)
        .p(2)
        .rounded(7)
        .border_1()
        .border_color(t.border)
        .bg(t.background)
        .child(this.tab(t, "files", "Files"))
        .child(this.tab(t, "grep", "Content")))
      .child(this.hiddenTab(t))
      .child(this.scopeTab(t))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(this.cwd ?? ""))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(this.status()))
      .child(this.openChip(t))
      .child(div().id("search-esc").px(6).py(2).rounded(5).border_1().border_color(t.border).text_size(10.5).text_color(t.dim).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => this.close())
        .child("Esc"));

    const input = h_flex()
      .h(36)
      .flex_none()
      .px(10)
      .gap(8)
      .items_center()
      .rounded(9)
      .border_1()
      .border_color(t.accent)
      .bg(t.background)
      .child(svg("mods/workspace-chrome-nv1/search.svg").size(15).flex_none().text_color(t.dim))
      .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground));

    const preview = v_flex()
      .w(420)
      .flex_none()
      .h(BODY)
      .min_h(0)
      .bg(t.background)
      .rounded(8)
      .border(1)
      .border_color(t.border)
      .on_mouse_down("left", (_e, cx) => this.keepFocus(cx))
      .child(this.previewHeaderEl(t))
      .child(this.previewBody());

    const body = h_flex()
      .h(BODY)
      .flex_none()
      .min_h(0)
      .gap(10)
      .child(listWithRows)
      .child(preview);

    return v_flex()
      .id("search")
      .key_context("SearchNv1")
      .track_focus(this.handle)
      .on_action("search_nv1_toggle_mode", (_e, cx) => {
        cx.stop_propagation();
        this.toggleMode(cx);
      })
      .on_key_down((e, cx) => this.key(e, cx))
      .on_mouse_down("left", (_e, cx) => this.keepFocus(cx))
      .w_full()
      .min_h(0)
      .p(16)
      .gap(8)
      .bg(t.popover)
      .text_size(13)
      .child(header)
      .child(input)
      .child(body);
  }
}
