// Ctrl/Cmd-click on a file path in a terminal: open it in that tab's editor-nv1
// pane at the given line/column. Unsupported files and folders pass through.

import { panes, setShared, run, exec } from "herdr";

const EDITOR = "editor-nv1";
const OPEN = "editor-nv1.open";
const CHECK_FOR = 5000;
const BINARY = /\.(psd|sketch|fig|zip|gz|tgz|bz2|xz|zst|7z|rar|dmg|pkg|iso|exe|dll|so|dylib|a|o|class|jar|wasm|pyc|woff2?|ttf|otf|eot|mp3|mp4|m4a|mov|avi|mkv|webm|wav|flac|ogg|sqlite3?|db)$/i;

function place(raw) {
  let value = String(raw ?? "");
  if (value.endsWith(".")) value = value.slice(0, -1);
  const anchor = /#L(\d+)(?:-L?\d+)?$/.exec(value);
  if (anchor) return { line: Number(anchor[1]) || null, column: null, rest: value.slice(0, anchor.index) };
  const range = /:(\d+)-L?\d+$/.exec(value);
  if (range) return { line: Number(range[1]) || null, column: null, rest: value.slice(0, range.index) };
  const point = /(?::(\d+)(?::(\d+))?|\((\d+)(?:,\s*(\d+))?\)):?$/.exec(value);
  if (!point) return { line: null, column: null, rest: value };
  const line = Number(point[1] ?? point[3]);
  const column = Number(point[2] ?? point[4]);
  return {
    line: line > 0 ? line : null,
    column: column > 0 ? column : null,
    rest: value.slice(0, point.index),
  };
}

function filePath(link, source, rest) {
  if (link.path) return link.path;
  let text = rest;
  if (text.startsWith("file://")) {
    try { text = decodeURIComponent(new URL(text).pathname); } catch { return null; }
  }
  if (text.startsWith("/")) return text;
  if (text.startsWith("~")) return null;
  if (!source?.cwd) return null;
  return `${source.cwd.replace(/\/+$/, "")}/${text.replace(/^\.\//, "")}`;
}

export async function handleLink({ link, source }) {
  if (!link || link.kind !== "file" || !source?.tab) return "pass";
  const own = place(link.raw);
  const line = Number(link.line ?? own.line) || null;
  const column = Number(link.line ? (link.column ?? null) : own.column) || null;
  const path = filePath(link, source, own.rest);
  if (!path || BINARY.test(path)) return "pass";
  const on = source.machine ?? null;
  try {
    const check = await exec("test", ["-f", path], { on, timeout: CHECK_FOR });
    if (check.code !== 0) return "pass";
  } catch {
    return "pass";
  }
  const tab = source.tab;
  const inTab = panes().filter((p) => p.tab === tab);
  const editor = inTab.find((p) => p.mod === EDITOR);
  const beside = inTab.find((p) => p.pane === source.pane) ?? inTab[0];
  if (!editor && !beside) return "pass";
  const at = column ? Math.max(0, column - 1) : 0;
  const select = line ? { line, start: at, end: at } : null;
  if (editor) {
    setShared(OPEN, { pane: editor.pane, tab, path, on, line, select, at: Date.now() });
    run("pane.focus", { pane: editor.pane });
    return "handled";
  }
  run("pane.split", {
    pane: beside.pane,
    direction: "right",
    mod: EDITOR,
    props: {
      file: path,
      on,
      tab,
      ...(line ? { line } : {}),
      ...(select ? { select } : {}),
    },
  });
  return "handled";
}
