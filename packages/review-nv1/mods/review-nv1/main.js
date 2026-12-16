// Review: two columns. Left: the graph and recent commits of the repository the mod was
// opened from (with the uncommitted changes as the first row). Right: the files and the
// diff of the selected commit, or of the working tree.
//
// It opens as a centered dialog and can move to a tab (the `Tab ↗` chip or `t`). In a tab
// it can open the selected file in editor-nv1 beside the terminals. The repository is
// resolved when the copy starts — from the focused pane in a dialog, from the tab's space
// (or the props the dialog passes) in a tab — and stays fixed there.

import { View, div, svg, PathBuilder } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, ScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, theme, settings, props, closeOverlay, run, shared, setShared, checking, readTextFile } from "herdr";
import { layout as layoutLanes, TOP, MID, BOTTOM } from "./lanes.js";
import * as git from "./git.js";
import * as diff from "./diff.js";
import { buildFileTree } from "./tree.js";
import { langOf, stylePieces } from "./tone.js";

const MOD = "review-nv1";
const EDITOR = "editor-nv1";
const LIMIT = 120;          // commits read
const NARROW = 620;         // under this the diff column hides
const SPLIT_MIN = 780;      // under this `split` falls back to unified
const ROW = 24;             // commit row height
const FILE_ROW = 22;        // file row height under a commit
const DETAIL_ROW = 22;      // folder/file row height inside the expanded detail
const LANE = 12, PAD = 8, MAX_LANES = 6;
const LANE_COLORS = ["ansi2", "ansi4", "ansi5", "ansi3", "ansi6", "ansi1"];

// Run a program and turn "could not start" into a result with a negative code.
async function tryExec(cmd, args, options) {
  try {
    return await exec(cmd, args, options);
  } catch (error) {
    return { code: -1, stdout: "", stderr: String(error) };
  }
}

const gitAt = (root, on, args, timeout = 30000) => tryExec("git", [...git.READ, ...args], { cwd: root, on, timeout });

// Where the dialog was opened from: the focused terminal's folder, or the space's folder
// when focus is on a mod pane.
function activeContext() {
  const space = spaces().find((s) => s.active) ?? null;
  const f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) ?? null : null;
  const machine = space?.machine ?? null;
  const on = f?.pane === null ? (f?.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : machine;
  if (pane?.mod) return { folder: space?.folder ?? null, on: machine };
  return { folder: pane?.cwd || f?.cwd || space?.folder || null, on };
}

// Where a tab copy lives: the space that holds its tab, else the active space.
function paneContext() {
  const mine = panes().find((p) => p.mod === MOD && p.focused);
  if (mine) {
    for (const s of spaces()) {
      if (Array.isArray(s.tabs) && s.tabs.some((t) => t.id === mine.tab)) return { folder: s.folder, on: s.machine ?? null };
    }
  }
  const space = spaces().find((s) => s.active);
  return { folder: space?.folder ?? null, on: space?.machine ?? null };
}

const sameSel = (a, b) => (!a && !b) || Boolean(a && b && a.kind === b.kind && (a.kind !== "commit" || a.sha === b.sha));
const selKey = (s) => (!s ? null : s.kind === "work" ? "work" : s.sha);

function ago(seconds) {
  const delta = Math.max(0, Math.floor(Date.now() / 1000) - (Number(seconds) || 0));
  if (delta < 60) return "now";
  if (delta < 3600) return `${Math.floor(delta / 60)}m`;
  if (delta < 86400) return `${Math.floor(delta / 3600)}h`;
  if (delta < 86400 * 30) return `${Math.floor(delta / 86400)}d`;
  return new Date(seconds * 1000).toISOString().slice(0, 10);
}

const baseName = (path) => {
  const parts = String(path).split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : String(path);
};

export default class ReviewNv1 extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.overlay = typeof p.overlay === "string" ? p.overlay : null;
    this.isModal = Boolean(this.overlay);
    this.pinnedFolder = typeof p.folder === "string" ? p.folder : null;
    this.pinnedOn = typeof p.on === "string" ? p.on : null;
    this.wantedSel = typeof p.commit === "string" ? { kind: "commit", sha: p.commit } : p.work === true ? { kind: "work" } : null;
    this.wantedPath = typeof p.path === "string" ? p.path : null;
    this.modeFromProps = p.mode === "unified" ? "unified" : p.mode === "split" ? "split" : null;

    const sharedMode = shared("review-nv1.mode");
    this.mode = this.modeFromProps ?? (sharedMode === "unified" ? "unified" : "split");
    if (!checking() && this.modeFromProps && this.modeFromProps !== sharedMode) setShared("review-nv1.mode", this.modeFromProps);

    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.focusArea = "commits";   // "commits" | "diff": where Enter moved the keyboard
    this.diffCursor = 0;          // row of the diff the keyboard scroll follows
    this.diffCount = 0;
    this.diffRowH = 20;
    this.diffScrollY = 0;         // manual vertical scroll of the diff (written px)
    this.diffX = 0;               // manual horizontal scroll of the diff
    this.diffView = null;         // { w, h } of the diff viewport from on_size_change
    this.size = null;
    this.width = 900;
    this.paneId = null;

    this.root = null;
    this.on = null;
    this.repoName = "";
    this.branch = null;
    this.head = null;
    this.loading = true;
    this.error = "";
    this.busy = false;
    this.seq = 0;

    this.limit = LIMIT;
    this.refs = { heads: [], remotes: [], tags: [] };
    this.pills = new Map();
    this.commits = [];
    this.graphRows = [];
    this.graphWidth = 1;
    this.headLane = 0;
    this.status = { files: [], staged: 0, unstaged: 0, untracked: 0 };

    this.sel = null;              // cursor row: { kind: "work" } | { kind: "commit", sha }
    this.expanded = {};           // selKey -> true, per row; survives moving the selection
    this.commitFiles = new Map(); // sha -> files of an expanded commit
    this.commitFilesLoading = new Set();
    this.commitMeta = new Map();  // sha -> { parents, author, committer, dates, message }
    this.commitMetaLoading = new Set();
    this.collapsedDirs = {};      // folder path -> true, in the expanded tree
    this.onFile = false;          // cursor is on a file row of this.sel
    this.fileAt = 0;              // cursor's file index when onFile
    this.view = null;             // diff target: { sel, file } — set only when a file is chosen
    this.patchRows = [];
    this.splitRows = [];
    this.patchLoaded = null;
    this.patchSeq = 0;
    this.diffLoading = false;

    this.paths = new Map();

    if (checking()) return;
    this.handle.focus();
    cx.timer.after(40, () => this.handle.focus());
    this.start(cx);
  }

  start(cx) {
    cx.spawn(async (cx) => {
      let base;
      if (this.pinnedFolder) base = { folder: this.pinnedFolder, on: this.pinnedOn ?? null };
      else if (this.isModal) base = activeContext();
      else base = paneContext();
      if (!base.folder) {
        this.loading = false;
        this.error = "No working folder";
        cx.notify();
        return;
      }
      const top = await tryExec("git", [...git.READ, "rev-parse", "--show-toplevel"], { cwd: base.folder, on: base.on ?? null });
      if (top.code !== 0) {
        this.loading = false;
        this.error = "Not a git repository";
        cx.notify();
        return;
      }
      this.root = top.stdout.trim();
      this.on = base.on ?? null;
      this.repoName = baseName(this.root);
      await this.refreshNow(cx);
    });
  }

  // Reads everything again on demand (the ⟳ button or `r`): clears the caches so the
  // selected commit, the expanded one and the shown diff are read fresh.
  forceRefresh(cx) {
    if (!this.root) return;
    this.patchLoaded = null;
    this.commitFiles.clear();
    this.commitFilesLoading.clear();
    this.commitMeta.clear();
    this.commitMetaLoading.clear();
    cx.spawn(async (cx) => {
      await this.refreshNow(cx);
      cx.notify();
    });
  }

  async refreshNow(cx) {
    if (!this.root || this.busy) return;
    this.busy = true;
    const root = this.root, on = this.on;
    const seq = ++this.seq;
    try {
      const [log, status, branch, head, refList] = await Promise.all([
        gitAt(root, on, git.logArgs(this.limit)),
        gitAt(root, on, git.statusArgs()),
        gitAt(root, on, ["symbolic-ref", "--short", "-q", "HEAD"], 10000),
        gitAt(root, on, ["rev-parse", "--verify", "-q", "HEAD"], 10000),
        gitAt(root, on, git.refArgs(), 15000),
      ]);
      if (seq !== this.seq) return;
      const commits = log.code === 0 ? git.parseLog(log.stdout) : [];
      const files = status.code === 0 ? git.parseStatus(status.stdout) : [];
      let stats = {};
      if (files.length && head.code === 0 && head.stdout.trim()) {
        const r = await gitAt(root, on, git.numstatArgs(["diff", "HEAD"]));
        if (r.code === 0) stats = git.parseNumstat(r.stdout);
      }
      if (seq !== this.seq) return;

      this.branch = branch.code === 0 ? branch.stdout.trim() || null : null;
      this.head = head.code === 0 ? head.stdout.trim() || null : null;
      const refs = refList.code === 0 ? git.parseRefs(refList.stdout) : { heads: [], remotes: [], tags: [] };
      this.refs = refs;
      const pills = new Map();
      const addPill = (sha, pill) => {
        if (!pills.has(sha)) pills.set(sha, []);
        pills.get(sha).push(pill);
      };
      for (const h of refs.heads) addPill(h.sha, { kind: "branch", name: h.name, current: h.current });
      for (const t of refs.tags) addPill(t.sha, { kind: "tag", name: t.name });
      for (const r of refs.remotes) addPill(r.sha, { kind: "remote", name: r.name });
      if (this.head && !refs.heads.some((h) => h.current)) addPill(this.head, { kind: "head", name: "HEAD" });
      const rank = (p) => (p.kind === "head" ? 0 : p.current ? 1 : p.kind === "branch" ? 2 : p.kind === "tag" ? 3 : 4);
      for (const list of pills.values()) list.sort((a, b) => rank(a) - rank(b));
      this.pills = pills;
      for (const f of files) {
        const s = stats[f.path];
        if (s) {
          f.add = s.add;
          f.del = s.del;
          f.binary = s.binary;
        }
      }
      this.status = {
        files,
        staged: files.filter((f) => f.staged).length,
        unstaged: files.filter((f) => f.unstaged && !f.untracked).length,
        untracked: files.filter((f) => f.untracked).length,
      };
      this.commits = commits;
      const graph = layoutLanes(commits.map((c) => ({ sha: c.sha, parents: c.parents })));
      this.graphRows = graph.rows;
      this.graphWidth = graph.width;
      const headAt = this.head ? commits.findIndex((c) => c.sha === this.head) : -1;
      this.headLane = headAt >= 0 ? (graph.rows[headAt]?.lane ?? 0) : 0;
      this.loading = false;
      this.error = "";

      const dirty = files.length > 0;
      let sel = this.sel;
      if (sel && sel.kind === "work" && !dirty) sel = null;
      if (sel && sel.kind === "commit" && !commits.some((c) => c.sha === sel.sha)) sel = null;
      if (!sel && this.wantedSel) {
        const w = this.wantedSel;
        if (w.kind === "work" ? dirty : commits.some((c) => c.sha === w.sha)) sel = w;
        this.wantedSel = null;
      }
      if (!sel) sel = dirty ? { kind: "work" } : commits.length ? { kind: "commit", sha: commits[0].sha } : null;

      const alive = new Set(commits.map((c) => c.sha));
      for (const key of Object.keys(this.expanded)) {
        if (key === "work" ? !dirty : !alive.has(key)) delete this.expanded[key];
      }
      if (!sameSel(this.sel, sel)) {
        this.sel = sel;
        this.onFile = false;
        this.fileAt = 0;
      } else if (sel?.kind === "work" && this.onFile) {
        this.fileAt = Math.max(0, Math.min(this.fileAt, Math.max(0, files.length - 1)));
      }
      if (sel) this.ensureFiles(sel, cx);
      for (const key of Object.keys(this.expanded)) {
        if (key === "work") continue;
        this.ensureFiles({ kind: "commit", sha: key }, cx);
        this.ensureMeta(key, cx);
      }
      if (this.view) this.ensureFiles(this.view.sel, cx);
      if (this.view && (!this.view.sel
        || (this.view.sel.kind === "work" && !dirty)
        || (this.view.sel.kind === "commit" && !alive.has(this.view.sel.sha)))) {
        this.view = null;
        this.patchRows = [];
        this.splitRows = [];
        this.patchLoaded = null;
        this.diffLoading = false;
      } else if (this.view?.sel.kind === "work") {
        this.view.file = Math.max(0, Math.min(this.view.file, Math.max(0, files.length - 1)));
        this.patchLoaded = null;
        this.loadPatch(cx);
      }
      this.maybeApplyWantedPath(cx);
      cx.notify();
    } finally {
      this.busy = false;
    }
  }

  filesFor(sel) {
    if (!sel) return null;
    if (sel.kind === "work") return this.status.files;
    return this.commitFiles.get(sel.sha) ?? null;
  }

  // A commit's changed files, read once and kept so an expanded row keeps showing them.
  ensureFiles(sel, cx) {
    if (!sel || sel.kind !== "commit" || !this.root) return;
    const sha = sel.sha;
    if (this.commitFiles.has(sha) || this.commitFilesLoading.has(sha)) return;
    this.commitFilesLoading.add(sha);
    const root = this.root, on = this.on;
    cx.spawn(async (cx) => {
      const files = await this.fetchCommitList(sha, root, on);
      this.commitFilesLoading.delete(sha);
      if (this.root !== root) return;
      this.commitFiles.set(sha, files);
      if (this.view && this.view.sel.kind === "commit" && this.view.sel.sha === sha) {
        this.patchLoaded = null;
        this.loadPatch(cx);
      }
      this.maybeApplyWantedPath(cx);
      this.revealSelection();
      cx.notify();
    });
  }

  ensureMeta(sha, cx) {
    if (!sha || !this.root) return;
    if (this.commitMeta.has(sha) || this.commitMetaLoading.has(sha)) return;
    this.commitMetaLoading.add(sha);
    const root = this.root, on = this.on;
    cx.spawn(async (cx) => {
      const r = await gitAt(root, on, git.showArgs(sha), 15000);
      this.commitMetaLoading.delete(sha);
      if (this.root !== root) return;
      const meta = r.code === 0 ? git.parseCommitMeta(r.stdout) : null;
      if (meta) this.commitMeta.set(sha, meta);
      cx.notify();
    });
  }

  async fetchCommitList(sha, root, on) {
    const [numstat, names] = await Promise.all([
      gitAt(root, on, ["show", "--format=", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", sha]),
      gitAt(root, on, ["show", "--format=", "--name-status", "-z", "--no-renames", sha]),
    ]);
    const stats = numstat.code === 0 ? git.parseNumstat(numstat.stdout) : {};
    const states = names.code === 0 ? git.parseNameStatus(names.stdout) : {};
    const seen = new Set();
    const files = [];
    for (const [path, state] of Object.entries(states)) {
      const s = stats[path];
      files.push({ path, state, add: s?.add ?? 0, del: s?.del ?? 0, binary: s?.binary ?? false });
      seen.add(path);
    }
    for (const [path, s] of Object.entries(stats)) {
      if (!seen.has(path)) files.push({ path, state: "M", add: s.add, del: s.del, binary: s.binary });
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
    return files;
  }

  // Moves the cursor to a commit/uncommitted row. Never touches the diff viewer.
  select(sel, cx) {
    if (sameSel(this.sel, sel)) return;
    this.sel = sel;
    this.focusArea = "commits";
    this.wantedPath = null;
    this.onFile = false;
    this.fileAt = 0;
    this.revealSelection();
    cx.notify();
  }

  toggleOpen(cx) {
    const key = selKey(this.sel);
    if (!key) return;
    this.wantedPath = null;
    if (this.expanded[key]) {
      delete this.expanded[key];
    } else {
      this.expanded = { [key]: true };
      this.ensureFiles(this.sel, cx);
      if (this.sel?.kind === "commit") this.ensureMeta(this.sel.sha, cx);
    }
    this.onFile = false;
    this.revealSelection();
    cx.notify();
  }

  // Click on a commit/uncommitted row: select it and expand it; clicking the selected row toggles.
  openRow(sel, cx) {
    if (sameSel(this.sel, sel)) {
      this.toggleOpen(cx);
      return;
    }
    this.wantedPath = null;
    this.focusArea = "commits";
    this.expanded = { [selKey(sel)]: true };
    this.sel = sel;
    this.onFile = false;
    this.fileAt = 0;
    this.ensureFiles(sel, cx);
    if (sel.kind === "commit") this.ensureMeta(sel.sha, cx);
    this.revealSelection();
    cx.notify();
  }

  // Choosing a file row: selects its commit, puts the cursor on it and shows its diff.
  pickFile(sel, i, cx) {
    const files = this.filesFor(sel);
    if (!files || !files.length) return;
    this.sel = sel;
    this.focusArea = "commits";
    this.onFile = true;
    this.fileAt = Math.max(0, Math.min(i, files.length - 1));
    this.showFile(cx);
  }

  showFile(cx) {
    if (!this.sel) return;
    this.view = { sel: this.sel, file: this.fileAt };
    this.diffCursor = 0;
    this.diffScrollY = 0;
    this.diffX = 0;
    this.patchRows = [];
    this.splitRows = [];
    this.patchLoaded = null;
    this.diffLoading = true;
    this.loadPatch(cx);
    this.revealSelection();
    cx.notify();
  }

  openFile(i, cx) {
    const files = this.filesFor(this.sel);
    if (!files || !files.length) return;
    this.onFile = true;
    this.fileAt = Math.max(0, Math.min(i, files.length - 1));
    this.showFile(cx);
  }

  maybeApplyWantedPath(cx) {
    if (!this.wantedPath || !this.sel) return;
    const files = this.filesFor(this.sel);
    if (!files) return;
    const at = files.findIndex((f) => f.path === this.wantedPath);
    this.wantedPath = null;
    if (at >= 0) this.pickFile(this.sel, at, cx);
  }

  currentPatchKey() {
    if (!this.view) return "";
    const files = this.filesFor(this.view.sel);
    const f = files?.[this.view.file];
    if (!f) return "";
    return `${this.view.sel.kind}|${this.view.sel.kind === "commit" ? this.view.sel.sha : "work"}|${f.path}`;
  }

  loadPatch(cx) {
    if (!this.view) {
      this.patchRows = [];
      this.splitRows = [];
      this.diffLoading = false;
      this.patchLoaded = null;
      return;
    }
    const files = this.filesFor(this.view.sel);
    const f = files?.[this.view.file];
    const sel = this.view.sel;
    if (!f || !sel || !this.root) {
      this.patchRows = [];
      this.splitRows = [];
      this.diffLoading = false;
      return;
    }
    const key = this.currentPatchKey();
    if (this.patchLoaded === key) return;
    this.patchLoaded = key;
    const seq = ++this.patchSeq;
    const root = this.root, on = this.on, head = this.head;
    cx.spawn(async (cx) => {
      const rows = await this.fetchPatch(f, sel, root, on, head);
      if (seq !== this.patchSeq || !this.view || !sameSel(this.view.sel, sel) || this.currentPatchKey() !== key) return;
      diff.markWords(rows);
      this.patchRows = rows;
      this.splitRows = diff.toSplit(rows);
      this.diffLoading = false;
      this.diffScrollY = 0;
      this.diffX = 0;
      cx.notify();
    });
  }

  async fetchPatch(f, sel, root, on, head) {
    const meta = (text) => [{ type: "meta", text, oldLine: null, newLine: null }];
    const firstLine = (text) => String(text || "").trim().split("\n")[0];
    try {
      if (sel.kind === "commit") {
        const r = await gitAt(root, on, ["show", "--format=", "--patch", "--no-color", "-U3", "--no-ext-diff", "--no-textconv", "--no-renames", sel.sha, "--", f.path]);
        if (r.code !== 0) return meta(firstLine(r.stderr) || "git show failed");
        return diff.parsePatch(r.stdout);
      }
      if (f.untracked) {
        let text = null;
        try {
          text = await readTextFile(`${root}/${f.path}`, { on });
        } catch {
          text = null;
        }
        if (text === null) return meta("Untracked file — cannot read it here");
        return diff.wholeFileRows(text);
      }
      if (head) {
        const r = await gitAt(root, on, ["diff", "HEAD", "--patch", "--no-color", "-U3", "--no-ext-diff", "--no-textconv", "--no-renames", "--", f.path]);
        if (r.code !== 0) return meta(firstLine(r.stderr) || "git diff failed");
        return diff.parsePatch(r.stdout);
      }
      const rows = [];
      const staged = await gitAt(root, on, ["diff", "--cached", "--patch", "--no-color", "-U3", "--no-renames", "--", f.path]);
      if (staged.code === 0) rows.push(...diff.parsePatch(staged.stdout));
      const unstaged = await gitAt(root, on, ["diff", "--patch", "--no-color", "-U3", "--no-renames", "--", f.path]);
      if (unstaged.code === 0) rows.push(...diff.parsePatch(unstaged.stdout));
      if (!rows.length) {
        let text = null;
        try {
          text = await readTextFile(`${root}/${f.path}`, { on });
        } catch {
          text = null;
        }
        if (text !== null) return diff.wholeFileRows(text);
      }
      return rows;
    } catch (error) {
      return meta(String(error));
    }
  }

  // Every row the list shows, in order: each expanded row contributes its visible tree files.
  visibleRows() {
    const out = [];
    if (this.status.files.length) {
      const sel = { kind: "work" };
      out.push({ sel, file: null });
      if (this.expanded.work) {
        for (const i of this.fileOrderFor(sel)) out.push({ sel, file: i });
      }
    }
    for (const c of this.commits) {
      const sel = { kind: "commit", sha: c.sha };
      out.push({ sel, file: null });
      if (this.expanded[c.sha]) {
        for (const i of this.fileOrderFor(sel)) out.push({ sel, file: i });
      }
    }
    return out;
  }

  stepRow(by, cx) {
    const rows = this.visibleRows();
    if (!rows.length) return;
    let at = rows.findIndex((r) => sameSel(r.sel, this.sel) && (r.file === null ? !this.onFile : this.onFile && r.file === this.fileAt));
    if (at < 0) at = rows.findIndex((r) => sameSel(r.sel, this.sel));
    if (at < 0) at = 0;
    const next = Math.max(0, Math.min(rows.length - 1, at + by));
    if (next === at) return;
    const target = rows[next];
    if (target.file !== null) {
      this.pickFile(target.sel, target.file, cx);
      return;
    }
    if (sameSel(target.sel, this.sel)) {
      this.onFile = false;
      this.revealSelection();
      cx.notify();
      return;
    }
    this.select(target.sel, cx);
  }

  stepFile(by, cx) {
    const files = this.filesFor(this.sel);
    if (!files || !files.length) return;
    if (!this.expanded[selKey(this.sel)]) return;
    const n = files.length;
    const base = this.onFile ? this.fileAt : (this.view && sameSel(this.view.sel, this.sel) ? this.view.file : 0);
    this.pickFile(this.sel, (base + by + n) % n, cx);
  }

  viewedKeyFor(sel, path) {
    if (!sel || !path || !this.root) return null;
    const ref = sel.kind === "work" ? "work" : sel.sha;
    return `${this.on ?? ""}:${this.root}|${ref}|${path}`;
  }

  viewedKey() {
    if (!this.view) return null;
    const f = this.filesFor(this.view.sel)?.[this.view.file];
    return f ? this.viewedKeyFor(this.view.sel, f.path) : null;
  }

  isViewed() {
    const key = this.viewedKey();
    const map = shared("review-nv1.viewed");
    return Boolean(key && map && typeof map === "object" && map[key]);
  }

  markViewed(cx) {
    const key = this.viewedKey();
    if (!key) return;
    const cur = shared("review-nv1.viewed");
    const map = cur && typeof cur === "object" ? { ...cur } : {};
    if (map[key]) {
      delete map[key];
    } else {
      map[key] = true;
    }
    setShared("review-nv1.viewed", map);
    if (map[key]) this.advanceUnviewed(cx);
    cx.notify();
  }

  advanceUnviewed(cx) {
    if (!this.view) return;
    const sel = this.view.sel;
    const files = this.filesFor(sel);
    const n = files?.length ?? 0;
    const map = shared("review-nv1.viewed");
    for (let step = 1; step < n; step++) {
      const at = (this.view.file + step) % n;
      const key = this.viewedKeyFor(sel, files[at].path);
      if (!(map && typeof map === "object" && map[key])) {
        this.pickFile(sel, at, cx);
        return;
      }
    }
  }

  setMode(mode, cx) {
    if (mode !== "split" && mode !== "unified") return;
    if (this.mode === mode) return;
    this.mode = mode;
    setShared("review-nv1.mode", mode);
    cx.notify();
  }

  toggleMode(cx) {
    this.setMode(this.mode === "split" ? "unified" : "split", cx);
  }

  openEditor(cx) {
    if (!this.view) return;
    const f = this.filesFor(this.view.sel)?.[this.view.file];
    if (!f || !this.root) return;
    const file = `${this.root.replace(/\/+$/, "")}/${f.path}`;
    const p = { file, on: this.on };
    if (this.isModal) {
      run("tab.new", { mod: EDITOR, props: p });
      closeOverlay(this.overlay);
      return;
    }
    const mine = panes().find((pp) => pp.mod === MOD && pp.pane === this.paneId) ?? panes().find((pp) => pp.mod === MOD && pp.focused);
    if (mine) run("pane.split", { direction: "right", pane: mine.pane, mod: EDITOR, props: p });
    else run("tab.new", { mod: EDITOR, props: p });
  }

  toTab(cx) {
    if (!this.isModal || !this.root) return;
    const sel = this.view?.sel ?? this.sel;
    const f = this.view ? this.filesFor(this.view.sel)?.[this.view.file] : null;
    const out = {
      slot: "main",
      folder: this.root,
      on: this.on,
      mode: this.mode,
      path: f?.path ?? null,
    };
    if (sel?.kind === "commit") out.commit = sel.sha;
    if (sel?.kind === "work") out.work = true;
    run("tab.new", { mod: MOD, props: out });
    closeOverlay(this.overlay);
  }

  revealSelection() {
    const at = this.selectedChildIndex();
    if (at != null) {
      try {
        this.scroll.scroll_to_item(at);
      } catch {}
    }
  }

  selectedChildIndex() {
    if (!this.sel) return null;
    const seen = this.seenSha();
    const seenAt = seen ? this.commits.findIndex((c) => c.sha === seen) : -1;
    let i = 0;
    if (this.status.files.length) {
      const sel = { kind: "work" };
      if (sameSel(this.sel, sel)) return this.onFile && this.expanded.work ? i + 1 : i;
      i += 1;
      if (this.expanded.work) i += 1;
    }
    for (let j = 0; j < this.commits.length; j++) {
      const c = this.commits[j];
      if (seenAt > 0 && j === seenAt) i += 1;
      const sel = { kind: "commit", sha: c.sha };
      if (sameSel(this.sel, sel)) return this.onFile && this.expanded[c.sha] ? i + 1 : i;
      i += 1;
      if (this.expanded[c.sha]) i += 1;
    }
    return null;
  }

  seenKey() {
    if (!this.root) return null;
    return `${this.on ?? ""}:${this.root}|${this.branch ?? "HEAD"}`;
  }

  seenSha() {
    const key = this.seenKey();
    const map = shared("review-nv1.seen");
    if (!key || !map || typeof map !== "object") return null;
    const entry = map[key];
    return entry && typeof entry === "object" && typeof entry.sha === "string" ? entry.sha : null;
  }

  markSeen(cx) {
    const key = this.seenKey();
    if (!key || !this.head) return;
    const cur = shared("review-nv1.seen");
    const map = cur && typeof cur === "object" ? { ...cur } : {};
    map[key] = { sha: this.head, at: Date.now() };
    setShared("review-nv1.seen", map);
    cx.notify();
  }

  enterDiff(cx) {
    this.focusArea = "diff";
    this.diffCursor = 0;
    this.diffScrollY = 0;
    this.diffX = 0;
    cx.notify();
  }

  moveDiffCursor(delta, cx) {
    const n = this.diffCount;
    if (!n) return;
    const h = this.diffRowH || 20;
    const viewH = this.diffView?.h || 400;
    const first = Math.floor(this.diffScrollY / h);
    if (this.diffCursor < first || this.diffCursor > first + Math.floor(viewH / h)) {
      this.diffCursor = Math.max(0, Math.min(n - 1, first));
    }
    this.diffCursor = Math.max(0, Math.min(n - 1, this.diffCursor + delta));
    const y = this.diffCursor * h;
    if (y < this.diffScrollY) this.diffScrollY = y;
    else if (y + h > this.diffScrollY + viewH) this.diffScrollY = y + h - viewH;
    this.diffScrollY = Math.max(0, Math.min(this.diffScrollY, Math.max(0, n * h - viewH)));
    cx.notify();
  }

  moveDiffPage(dir, cx) {
    const h = this.diffRowH || 20;
    const viewH = this.diffView?.h || 400;
    this.moveDiffCursor(dir * Math.max(1, Math.floor(viewH / h) - 1), cx);
  }

  key(e, cx) {
    if (e.modifiers?.control || e.modifiers?.platform || e.modifiers?.alt) return;
    const k = e.key;
    if (k === "escape") {
      if (this.isModal) {
        cx.stop_propagation();
        closeOverlay(this.overlay);
      } else if (this.focusArea === "diff") {
        cx.stop_propagation();
        this.focusArea = "commits";
        this.revealSelection();
        cx.notify();
      }
      return;
    }
    if (this.focusArea === "diff") {
      if (k === "up" || k === "k") { cx.stop_propagation(); this.moveDiffCursor(-1, cx); return; }
      if (k === "down" || k === "j") { cx.stop_propagation(); this.moveDiffCursor(1, cx); return; }
      if (k === "pageup") { cx.stop_propagation(); this.moveDiffPage(-1, cx); return; }
      if (k === "pagedown") { cx.stop_propagation(); this.moveDiffPage(1, cx); return; }
      if (k === "home") { cx.stop_propagation(); this.moveDiffCursor(-this.diffCount, cx); return; }
      if (k === "end") { cx.stop_propagation(); this.moveDiffCursor(this.diffCount, cx); return; }
      if (k === "enter") {
        cx.stop_propagation();
        this.focusArea = "commits";
        this.revealSelection();
        cx.notify();
        return;
      }
    }
    if (k === "up" || k === "down") {
      cx.stop_propagation();
      this.stepRow(k === "down" ? 1 : -1, cx);
      return;
    }
    if (k === "j" || k === "k") {
      cx.stop_propagation();
      this.stepFile(k === "j" ? 1 : -1, cx);
      return;
    }
    if (k === "enter") {
      cx.stop_propagation();
      if (this.onFile && this.sel && this.expanded[selKey(this.sel)]) {
        this.enterDiff(cx);
        return;
      }
      this.toggleOpen(cx);
      return;
    }
    if (k === "m") {
      cx.stop_propagation();
      this.markSeen(cx);
      return;
    }
    if (k === "v") {
      cx.stop_propagation();
      this.markViewed(cx);
      return;
    }
    if (k === "s") {
      cx.stop_propagation();
      this.toggleMode(cx);
      return;
    }
    if (k === "o") {
      cx.stop_propagation();
      this.openEditor(cx);
      return;
    }
    if (k === "r") {
      cx.stop_propagation();
      this.forceRefresh(cx);
      return;
    }
    if (k === "t" && this.isModal) {
      cx.stop_propagation();
      this.toTab(cx);
      return;
    }
  }

  syncPane() {
    if (this.isModal) return;
    const mine = panes().find((p) => p.mod === MOD && p.focused) ?? panes().find((p) => p.mod === MOD && p.pane === this.paneId);
    if (mine) this.paneId = mine.pane;
  }

  // ------------------------------------------------------------------ drawing

  laneColor(t, i) {
    return t[LANE_COLORS[((i % LANE_COLORS.length) + LANE_COLORS.length) % LANE_COLORS.length]] ?? t.muted;
  }

  pathFor(x1, y1, x2, y2, loose) {
    const key = `${x1},${y1},${x2},${y2},${loose}`;
    let path = this.paths.get(key);
    if (path) return path;
    const b = PathBuilder.stroke(1.5).move_to(x1, y1);
    if (x1 === x2) {
      b.line_to(x2, y2);
    } else {
      const mid = y1 + (y2 - y1) / 2;
      b.cubic_bezier_to(x2, y2, x1, mid, x2, mid);
    }
    if (loose) b.dash_array([2, 2]);
    path = b.build();
    if (this.paths.size > 2000) this.paths.clear();
    this.paths.set(key, path);
    return path;
  }

  graphCellWidth() {
    return PAD * 2 + (Math.min(this.graphWidth, MAX_LANES) - 1) * LANE;
  }

  laneX(lane) {
    return PAD + Math.min(lane, MAX_LANES - 1) * LANE;
  }

  paintPath(el, path, color) {
    const paint = globalThis.window?.paint_path;
    if (typeof paint !== "function") return el;
    return el.child(paint(path, color).absolute().top(0).left(0).size_full());
  }

  commitCell(t, row, headRow, merge, stubLoose) {
    const el = div().relative().w(this.graphCellWidth()).h(ROW).flex_none();
    const ys = [0, ROW / 2, ROW];
    for (const [a, ay, b, by, color, loose] of row.lines) {
      this.paintPath(el, this.pathFor(this.laneX(a), ys[ay], this.laneX(b), ys[by], loose), this.laneColor(t, color));
    }
    const cx = this.laneX(row.lane), color = this.laneColor(t, row.color);
    if (stubLoose !== undefined && !row.lines.some((l) => l[0] === row.lane && l[1] === TOP)) {
      this.paintPath(el, this.pathFor(cx, 0, cx, ROW / 2, stubLoose), color);
    }
    if (headRow) el.child(div().absolute().left(cx - 5).top(ROW / 2 - 5).w(10).h(10).rounded(5).bg(t.background).border(2).border_color(color));
    else if (merge) el.child(div().absolute().left(cx - 4).top(ROW / 2 - 4).w(8).h(8).rounded(4).bg(t.background).border(1.5).border_color(color));
    else el.child(div().absolute().left(cx - 4).top(ROW / 2 - 4).w(8).h(8).rounded(4).bg(color));
    return el;
  }

  uncommittedCell(t) {
    const x = this.laneX(this.headLane);
    const el = div().relative().w(this.graphCellWidth()).h(ROW).flex_none();
    this.paintPath(el, this.pathFor(x, 0, x, ROW, 1), t.muted);
    el.child(div().absolute().left(x - 4).top(ROW / 2 - 4).w(8).h(8).rounded(4).bg(t.background).border(1.5).border_color(t.muted));
    return el;
  }

  renderHeader(t) {
    const mono = settings()?.font_family ?? "monospace";
    const seg = (mode, label) => div().id(`review-mode-${mode}`)
      .px(9).py(3).rounded(5).text_size(11.5).cursor_pointer()
      .when(this.mode === mode, (e) => e.bg(t.hover).text_color(t.foreground).font_semibold())
      .when(this.mode !== mode, (e) => e.text_color(t.dim).hover((s) => s.text_color(t.foreground)))
      .on_click((_e, cx) => this.setMode(mode, cx))
      .child(label);
    const action = (id, label, tip, onClick, strong) => h_flex().id(id).h(24).px(8).gap(4).items_center().rounded(6)
      .border_1().border_color(strong ? t.accent : t.border).text_size(10.5).cursor_pointer().tooltip(tip)
      .when(strong, (e) => e.bg(t.hover).text_color(t.foreground))
      .when(!strong, (e) => e.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .on_click(onClick)
      .child(label);
    const keycap = (id, label, onClick) => div().id(id).px(6).py(2).rounded(5).border_1().border_color(t.border)
      .text_size(10).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(onClick).child(label);
    return h_flex()
      .flex_none()
      .items_center()
      .gap(10)
      .min_w(0)
      .pb(6)
      .border_b(1)
      .border_color(t.border)
      .child(div().flex_none().text_size(15).font_semibold().text_color(t.foreground).child("Review"))
      .child(h_flex().flex_1().min_w(0).items_center().gap(8)
        .when(Boolean(this.repoName), (el) => el.child(div().flex_none().max_w(200).min_w(0).truncate().text_size(12)
          .text_color(t.muted).tooltip(this.root ?? "").child(this.repoName)))
        .when(Boolean(this.branch), (el) => el.child(h_flex().flex_none().max_w(180).min_w(0).h(19).px(6).gap(4).items_center().rounded(9)
          .bg(t.accent).text_color(t.accent_foreground).font_semibold().text_size(10.5).tooltip(this.branch)
          .child(svg("mods/review-nv1/branch.svg").size(11).flex_none())
          .child(div().min_w(0).truncate().child(this.branch))))
        .when(Boolean(this.head), (el) => el.child(div().flex_none().px(5).py(1).rounded(4).border_1().border_color(t.border)
          .text_size(10).font_family(mono).text_color(t.dim).tooltip(this.head).child(this.head.slice(0, 7)))))
      .child(h_flex().flex_none().items_center().gap(6)
        .child(h_flex().flex_none().items_center().gap(1).p(2).rounded(7).border_1().border_color(t.border).bg(t.background)
          .child(seg("split", "Split"))
          .child(seg("unified", "Unified")))
        .child(action("review-refresh", div().text_size(12).child("⟳"), "Refresh (r)", (_e, cx) => this.forceRefresh(cx), false))
        .when(this.isModal, (el) => el.child(action("review-to-tab", "Tab ↗", "Open in a tab (t)", (_e, cx) => this.toTab(cx), true)))
        .when(this.isModal, (el) => el.child(keycap("review-esc", "Esc", () => closeOverlay(this.overlay)))));
  }

  refPill(t, p) {
    const el = h_flex().flex_shrink(1).min_w(24).max_w(120).h(18).px(6).gap(3).items_center().rounded(9).text_size(10.5)
      .font_medium().tooltip(p.name);
    if (p.kind === "tag") el.bg(t.ansi3 + "26").text_color(t.ansi3);
    else if (p.kind === "head") el.border_1().border_color(t.accent).text_color(t.foreground);
    else if (p.current) el.bg(t.accent).text_color(t.accent_foreground).font_semibold();
    else if (p.kind === "remote") el.bg(t.ansi4 + "26").text_color(t.ansi4);
    else el.bg(t.raised).border_1().border_color(t.border).text_color(t.muted);
    return el.child(div().min_w(0).truncate().child(p.name));
  }

  formatDate(iso) {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(.*)$/.exec(String(iso ?? ""));
    return m ? `${m[1]} ${m[2]}${m[3] ? " " + m[3] : ""}` : String(iso ?? "");
  }

  treeFileOrder(nodes, out) {
    for (const node of nodes) {
      if (node.dir) {
        let cur = node;
        while (cur.children.length === 1 && cur.children[0].dir) cur = cur.children[0];
        if (!this.collapsedDirs[cur.path]) this.treeFileOrder(cur.children, out);
      } else out.push(node.index);
    }
  }

  fileOrderFor(sel) {
    const files = this.filesFor(sel);
    if (!files || !files.length) return [];
    const out = [];
    this.treeFileOrder(buildFileTree(files), out);
    return out;
  }

  renderTreeRows(nodes, t, depth, cx, sel, out) {
    const key = selKey(sel);
    const selected = sameSel(this.sel, sel);
    for (const node of nodes) {
      if (node.dir) {
        const chain = [node];
        let cur = node;
        while (cur.children.length === 1 && cur.children[0].dir) {
          cur = cur.children[0];
          chain.push(cur);
        }
        const path = cur.path;
        const collapsed = Boolean(this.collapsedDirs[path]);
        const label = chain.map((n) => n.name).join(" / ");
        out.push(h_flex().id(`review-dir-${path}`).h(DETAIL_ROW).flex_none().gap(4).items_center().pl(depth * 14).pr(4).rounded(4).cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => {
            if (this.collapsedDirs[path]) delete this.collapsedDirs[path];
            else this.collapsedDirs[path] = true;
            this.revealSelection();
            cx.notify();
          })
          .child(div().flex_none().w(8).text_size(9.5).text_color(t.dim).child(collapsed ? "▸" : "▾"))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(label)));
        if (!collapsed) this.renderTreeRows(cur.children, t, depth + 1, cx, sel, out);
      } else {
        const f = node.file;
        const active = selected && this.onFile && node.index === this.fileAt;
        const state = f.state ?? "M";
        // VS Code's semantic colors for changed files: added green, modified amber, deleted red.
        const nameColor = state === "A" || state === "U" ? t.ansi2 : state === "D" ? t.ansi1 : state === "M" ? t.ansi3 : state === "R" || state === "C" ? t.ansi4 : t.muted;
        const added = state === "A" || state === "U";
        const row = h_flex().id(`review-file-${key}-${node.index}`).h(DETAIL_ROW).flex_none().gap(6).items_center().pl(depth * 14).pr(4).rounded(4).cursor_pointer()
          .when(active, (e) => e.bg(t.selected)).when(!active, (e) => e.hover((s) => s.bg(t.hover)))
          .on_click((_e, cx) => this.pickFile(sel, node.index, cx))
          .tooltip(f.path);
        row.child(div().flex_none().max_w("70%").min_w(0).truncate().text_size(12).text_color(nameColor).child(node.name));
        if (!added && (f.add || f.del)) {
          row.child(h_flex().flex_none().gap(3).items_center().text_size(10.5).text_color(t.dim)
            .child("(")
            .when(Boolean(f.add), (e) => e.child(div().text_color(t.ansi2).child(`+${f.add}`)))
            .when(Boolean(f.add) && Boolean(f.del), (e) => e.child(" | "))
            .when(Boolean(f.del), (e) => e.child(div().text_color(t.ansi1).child(`−${f.del}`)))
            .child(")"));
        }
        row.child(div().flex_1());
        out.push(row);
      }
    }
  }

  renderDetail(sel, t, cx, gutterLines, graphW) {
    const files = this.filesFor(sel);
    const gutter = div().relative().w(graphW).flex_none();
    for (const line of gutterLines) {
      gutter.child(div().absolute().left(this.laneX(line.lane) - 0.75).top(0).bottom(0).w(1.5).bg(line.color));
    }
    const body = v_flex().flex_1().min_w(0).gap(1).pl(8).border_l(1).border_color(t.border);
    if (sel.kind === "work") {
      const parts = [];
      if (this.status.staged) parts.push(`${this.status.staged} staged`);
      if (this.status.unstaged) parts.push(`${this.status.unstaged} unstaged`);
      if (this.status.untracked) parts.push(`${this.status.untracked} untracked`);
      body.child(div().flex_none().min_w(0).truncate().text_size(11).text_color(t.muted)
        .child(`Uncommitted changes · ${parts.join(" · ") || `${files?.length ?? 0} files`}`));
    } else {
      const meta = this.commitMeta.get(sel.sha);
      if (!meta) {
        body.child(div().flex_none().text_size(11).text_color(t.dim).child("Loading commit…"));
      } else {
        const short = (sha) => String(sha).slice(0, 7);
        const parents = meta.parents.length ? ` · parents ${meta.parents.map(short).join(", ")}` : "";
        const line = `${meta.author} · ${this.formatDate(meta.authorDate)} · ${short(meta.sha)}${parents}`;
        const tip = `Commit ${meta.sha} · Author ${meta.author} <${meta.authorEmail}> · Committer ${meta.committer} <${meta.committerEmail}>`;
        body.child(div().flex_none().min_w(0).truncate().text_size(11).text_color(t.dim).tooltip(tip).child(line));
        const msg = (meta.message || "").split("\n");
        msg.forEach((text, i) => body.child(div().flex_none().min_w(0).text_size(11.5).text_color(i === 0 ? t.muted : t.dim).child(text || " ")));
      }
    }
    if (!files) {
      body.child(div().h(DETAIL_ROW).flex_none().flex().items_center().text_size(11).text_color(t.dim).child("Loading files…"));
    } else if (!files.length) {
      body.child(div().h(DETAIL_ROW).flex_none().flex().items_center().text_size(11).text_color(t.dim).child("No files"));
    } else {
      const out = [];
      this.renderTreeRows(buildFileTree(files), t, 0, cx, sel, out);
      body.child(div().h(2).flex_none());
      for (const row of out) body.child(row);
    }
    return h_flex().flex_none().w_full().items_stretch().gap(0).py(3).child(gutter).child(body);
  }

  renderCommits(t, cx) {
    const rows = [];
    const graphW = this.graphCellWidth();

    const detail = (sel, gutterLines) => {
      if (!this.expanded[selKey(sel)]) return;
      rows.push(this.renderDetail(sel, t, cx, gutterLines, graphW));
    };

    if (this.status.files.length) {
      const sel = { kind: "work" };
      const selected = sameSel(this.sel, sel);
      const parts = [];
      if (this.status.staged) parts.push(`${this.status.staged} staged`);
      if (this.status.unstaged) parts.push(`${this.status.unstaged} unstaged`);
      if (this.status.untracked) parts.push(`${this.status.untracked} untracked`);
      rows.push(h_flex().id("review-work").h(ROW).flex_none().gap(8).items_center().px(4).rounded(4).cursor_pointer()
        .when(selected && !this.onFile, (e) => e.bg(t.selected)).when(selected && this.onFile, (e) => e.bg(t.hover))
        .when(!selected, (e) => e.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => this.openRow(sel, cx))
        .child(this.uncommittedCell(t))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground)
          .child(`Uncommitted changes (${this.status.files.length})`))
        .child(div().flex_none().text_size(10.5).text_color(t.dim).child(parts.join(" · "))));
      detail(sel, this.commits.length ? [{ lane: this.headLane, color: this.laneColor(t, this.graphRows[0]?.color ?? 0) }] : []);
    }

    const headIdx = this.head ? this.commits.findIndex((c) => c.sha === this.head) : -1;
    const seen = this.seenSha();
    const seenAt = seen ? this.commits.findIndex((c) => c.sha === seen) : -1;
    for (let i = 0; i < this.commits.length; i++) {
      if (seenAt > 0 && i === seenAt) {
        rows.push(h_flex().h(18).flex_none().items_center().gap(8).px(4)
          .child(div().flex_1().h(1).bg(t.border))
          .child(div().flex_none().text_size(10).text_color(t.accent).child(`${seenAt} new since your last look`))
          .child(div().flex_1().h(1).bg(t.border)));
      }
      const c = this.commits[i];
      const sel = { kind: "commit", sha: c.sha };
      const selected = sameSel(this.sel, sel);
      const list = this.pills.get(c.sha) ?? [];
      const shown = list.slice(0, 2);
      rows.push(h_flex().id(`review-commit-${c.sha}`).h(ROW).flex_none().gap(8).items_center().px(4).rounded(4).cursor_pointer()
        .when(selected && !this.onFile, (e) => e.bg(t.selected)).when(selected && this.onFile, (e) => e.bg(t.hover))
        .when(!selected, (e) => e.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => this.openRow(sel, cx))
        .child(this.commitCell(t, this.graphRows[i] ?? { lane: 0, color: 0, lines: [] }, i === headIdx, c.parents.length > 1, i === 0 ? (this.status.files.length ? 1 : 0) : undefined))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(c.subject || "(no subject)"))
        .when(Boolean(c.author), (el) => el.child(div().flex_none().max_w(120).min_w(0).truncate().text_size(11).text_color(t.muted).child(c.author)))
        .when(shown.length > 0, (el) => el.child(h_flex().flex_shrink(1).min_w(0).max_w(170).gap(4).items_center()
          .children(shown.map((p) => this.refPill(t, p)))
          .when(list.length > shown.length, (e) => e.child(div().flex_none().text_size(10).text_color(t.dim).child(`+${list.length - shown.length}`)))))
        .child(div().flex_none().w(30).text_right().text_size(10.5).text_color(t.dim).child(ago(c.time))));
      const gutterLines = [];
      if (this.expanded[c.sha]) {
        const seenLanes = new Set();
        for (const line of this.graphRows[i]?.lines ?? []) {
          if (line[3] !== BOTTOM || seenLanes.has(line[2])) continue;
          seenLanes.add(line[2]);
          gutterLines.push({ lane: line[2], color: this.laneColor(t, line[4]) });
        }
      }
      detail(sel, gutterLines);
    }
    if (this.commits.length >= this.limit) {
      rows.push(h_flex().id("review-more").h(ROW).flex_none().gap(8).items_center().px(4).rounded(4).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          this.limit += LIMIT;
          this.forceRefresh(cx);
        })
        .child(div().w(graphW).flex_none())
        .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.accent).child(`Load ${LIMIT} more commits`)));
    }
    if (!rows.length) {
      const message = this.loading ? "Loading…" : this.error ? this.error : "No commits yet";
      rows.push(div().p(10).text_color(t.dim).child(message));
    }
    return v_flex()
      .flex_1()
      .h_full()
      .min_h(0)
      .gap(4)
      .child(h_flex().flex_none().items_center().gap(8).px(4)
        .child(div().text_size(11).font_semibold().text_color(t.muted).child("Commits"))
        .child(div().flex_1())
        .when(this.status.files.length > 0, (el) => el.child(div().text_size(10.5).text_color(t.dim).child(`${this.status.files.length} uncommitted`)))
        .child(div().text_size(10.5).text_color(t.dim).child(`${this.commits.length}${this.commits.length >= this.limit ? "+" : ""}`)))
      .child(div().relative().flex_1().min_h(0)
        .child(v_flex().id("review-commits").absolute().inset_0().overflow_y_scroll().track_scroll(this.scroll).gap(1).children(rows))
        .child(Scrollbar.vertical("review-commits").absolute().inset_0()));
  }

  diffText(t, text, lang, marks, size, strong) {
    const pieces = stylePieces(text, lang, marks);
    if (!pieces) {
      return div().flex_1().min_w(0).whitespace_nowrap().truncate().text_size(size).text_color(t.foreground).child(tabbed(text));
    }
    const toneColor = { keyword: t.ansi5, string: t.ansi2, number: t.ansi6, comment: t.dim };
    return h_flex().flex_1().min_w(0).overflow_hidden().whitespace_nowrap().gap(0).text_size(size)
      .children(pieces.map((p) => div().flex_none().whitespace_nowrap()
        .when(Boolean(p.tone), (e) => e.text_color(toneColor[p.tone] ?? t.foreground))
        .when(!p.tone, (e) => e.text_color(t.foreground))
        .when(Boolean(p.marked && strong), (e) => e.bg(strong).rounded(2))
        .child(tabbed(p.text) || " ")));
  }

  splitCell(t, row, side, rowH, cellW, size, lang) {
    const el = h_flex().w(cellW).min_w(0).h(rowH).flex_none().gap(6).items_center().px(6);
    if (!row) return el.bg(t.raised + "55");
    const lineNo = side === "left" ? row.oldLine : row.newLine;
    if (row.type === "add") el.bg(t.ansi2 + "40");
    else if (row.type === "del") el.bg(t.ansi1 + "40");
    const strong = row.type === "add" ? t.ansi2 + "55" : row.type === "del" ? t.ansi1 + "55" : null;
    return el
      .child(div().w(30).flex_none().text_right().text_size(10.5).text_color(t.dim).child(lineNo == null ? "" : String(lineNo)))
      .child(this.diffText(t, row.text, lang, row.marks, size, strong));
  }

  unifiedRow(t, row, rowH, size, lang) {
    if (row.type === "hunk") {
      return div().w_full().h(rowH).flex_none().px(10).flex().items_center().bg(t.raised).border_t(1).border_color(t.border).text_size(10.5).text_color(t.dim).truncate().child(row.text);
    }
    if (row.type === "meta") {
      return div().w_full().h(rowH).flex_none().px(10).flex().items_center().bg(t.raised).text_size(10.5).text_color(t.dim).truncate().child(row.text);
    }
    const el = h_flex().w_full().h(rowH).flex_none().gap(6).items_center().px(6);
    if (row.type === "add") el.bg(t.ansi2 + "40");
    else if (row.type === "del") el.bg(t.ansi1 + "40");
    const n = row.newLine ?? row.oldLine;
    const strong = row.type === "add" ? t.ansi2 + "55" : row.type === "del" ? t.ansi1 + "55" : null;
    return el
      .child(div().w(30).flex_none().text_right().text_size(10.5).text_color(t.dim).child(n == null ? "" : String(n)))
      .child(this.diffText(t, row.text, lang, row.marks, size, strong));
  }

  renderDiff(t, cx, opts) {
    const empty = (text) => v_flex().flex_1().min_h(0).items_center().justify_center().child(div().text_size(12).text_color(t.dim).child(text));
    if (!this.view) return empty("Select a file to view its diff");
    const size = Number(settings()?.font_size) || 12;
    const rowH = Math.ceil(size * 1.65);
    const mono = settings()?.font_family ?? "JetBrains Mono";
    const viewed = this.isViewed();
    const files = this.filesFor(this.view.sel);
    if (!files) return empty("Loading files…");
    const current = files[this.view.file] ?? null;
    if (!current) {
      const none = this.error || (this.view.sel.kind === "work" ? "No uncommitted changes" : "No files in this commit");
      return empty(none);
    }
    const lang = langOf(current.path);
    const header = h_flex().flex_none().items_center().gap(6).px(2).min_w(0)
      .child(div().text_size(11).font_semibold().text_color(t.muted).flex_none().child("Diff"))
      .child(div().text_size(10.5).text_color(t.dim).flex_none().child(`${this.view.file + 1}/${files.length}`))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground).tooltip(current.path).child(current.path))
      .when(Boolean(current.state && current.state !== "M"), (el) => el.child(div().flex_none().text_size(10)
        .text_color(current.state === "A" || current.state === "U" ? t.ansi2 : t.ansi1).child(current.state)))
      .when(Boolean(current.add), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.ansi2).child(`+${current.add}`)))
      .when(Boolean(current.del), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.ansi1).child(`−${current.del}`)))
      .child(div().id("review-editor").flex_none().px(7).py(2).rounded(5).text_size(10.5).cursor_pointer()
        .border_1().border_color(t.border).text_color(t.muted).tooltip("Open in editor-nv1 (o)")
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => this.openEditor(cx))
        .child("Editor ↗"))
      .child(div().id("review-viewed").flex_none().px(7).py(2).rounded(5).text_size(10.5).cursor_pointer()
        .border_1().border_color(viewed ? t.accent : t.border)
        .when(viewed, (e) => e.bg(t.hover).text_color(t.accent))
        .when(!viewed, (e) => e.text_color(t.dim).hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => this.markViewed(cx))
        .child(viewed ? "✓ viewed" : "viewed"));

    let body;
    if (this.diffLoading) {
      body = empty("Loading diff…");
    } else {
      const split = this.mode === "split" && !opts.narrow && (opts.width ?? 0) >= SPLIT_MIN;
      const half = split ? (opts.width > 0 ? Math.floor((opts.width - 20) / 2) : 320) : 0;
      let longest = 20;
      if (split) {
        for (const item of this.splitRows) {
          if (item.type === "wide") longest = Math.max(longest, item.row.text.length);
          else longest = Math.max(longest, (item.left?.text?.length ?? 0) + 6, (item.right?.text?.length ?? 0) + 6);
        }
      } else {
        for (const row of this.patchRows) longest = Math.max(longest, row.text.length);
      }
      const minW = Math.max(260, Math.round(longest * size * 0.62) + 70 + (split ? 60 : 0));
      const count = split ? this.splitRows.length : this.patchRows.length;
      this.diffCount = count;
      this.diffRowH = rowH;
      if (this.diffCursor >= count) this.diffCursor = Math.max(0, count - 1);
      const viewW = this.diffView?.w ?? (opts.width || 600);
      const viewH = this.diffView?.h ?? 400;
      const maxY = Math.max(0, count * rowH - viewH);
      const maxX = Math.max(0, minW - viewW);
      this.diffScrollY = Math.max(0, Math.min(this.diffScrollY, maxY));
      this.diffX = Math.max(0, Math.min(this.diffX, maxX));
      const focused = this.focusArea === "diff";
      const rowEl = (i) => {
        let inner;
        if (split) {
          const item = this.splitRows[i];
          if (item.type === "wide") {
            inner = this.unifiedRow(t, item.row, rowH, size, lang);
          } else {
            inner = h_flex().w_full().h(rowH).flex_none().min_w(0)
              .child(this.splitCell(t, item.left, "left", rowH, half, size, lang))
              .child(div().w(1).h(rowH).flex_none().bg(t.border))
              .child(this.splitCell(t, item.right, "right", rowH, half, size, lang));
          }
        } else {
          inner = this.unifiedRow(t, this.patchRows[i], rowH, size, lang);
        }
        return div().w_full().h(rowH).flex_none()
          .border_l(2).border_color(focused && i === this.diffCursor ? t.accent : "#00000000")
          .child(inner);
      };
      const first = Math.max(0, Math.floor(this.diffScrollY / rowH));
      const last = Math.min(count, Math.ceil((this.diffScrollY + viewH) / rowH) + 1);
      const vis = [];
      for (let i = first; i < last; i++) {
        vis.push(div().absolute().left(-this.diffX).top(i * rowH - this.diffScrollY).w(minW).h(rowH).flex_none().child(rowEl(i)));
      }
      const thumbH = maxY > 0 ? Math.max(24, Math.round((viewH - 8) * viewH / (count * rowH))) : 0;
      const thumbTop = maxY > 0 ? 4 + Math.round((this.diffScrollY / maxY) * Math.max(0, viewH - 8 - thumbH)) : 0;
      const thumbW = maxX > 0 ? Math.max(24, Math.round((viewW - 8) * viewW / minW)) : 0;
      const thumbLeft = maxX > 0 ? 4 + Math.round((this.diffX / maxX) * Math.max(0, viewW - 8 - thumbW)) : 0;
      body = div().relative().flex_1().min_h(0).min_w(0).overflow_hidden()
        .on_size_change((size, cx) => {
          const z = Number(settings()?.zoom) || 1;
          const w = size.width / z, h = size.height / z;
          if (this.diffView && Math.abs(this.diffView.w - w) < 0.5 && Math.abs(this.diffView.h - h) < 0.5) return;
          this.diffView = { w, h };
          cx.notify();
        })
        .on_scroll_wheel((e, cx) => {
          const ny = Math.max(0, Math.min(maxY, this.diffScrollY - e.delta.y));
          const nx = Math.max(0, Math.min(maxX, this.diffX - e.delta.x));
          if (ny === this.diffScrollY && nx === this.diffX) return;
          this.diffScrollY = ny;
          this.diffX = nx;
          if (this.focusArea === "diff") {
            const at = Math.max(0, Math.min(count - 1, Math.floor(this.diffScrollY / rowH)));
            const lastVisible = at + Math.max(1, Math.floor(viewH / rowH)) - 1;
            if (this.diffCursor < at || this.diffCursor > lastVisible) this.diffCursor = at;
          }
          cx.notify();
        })
        .on_mouse_down("left", (_e, cx) => {
          if (this.focusArea !== "diff") {
            this.focusArea = "diff";
            cx.notify();
          }
        })
        .child(div().relative().w_full().h(count * rowH).font_family(mono).children(vis))
        .when(thumbH > 0, (el) => el.child(div().absolute().right(2).top(thumbTop).w(3).h(thumbH).rounded(2).bg(t.border)))
        .when(thumbW > 0, (el) => el.child(div().absolute().bottom(2).left(thumbLeft).h(3).w(thumbW).rounded(2).bg(t.border)));
    }

    return v_flex().flex_1().h_full().min_w(0).min_h(0).gap(6).child(header).child(body);
  }

  renderFooter(t) {
    const parts = this.focusArea === "diff"
      ? ["↑↓/PgUp/PgDn scroll", "Home/End", "Enter commits", "v viewed", "s split", "o editor-nv1", "r refresh"]
      : ["↑↓ commit", "Enter files", "j/k file", "v viewed", "m seen", "s split", "o editor-nv1", "r refresh"];
    if (this.isModal) parts.push("t tab", "Esc close");
    return div().flex_none().text_size(10.5).text_color(t.dim).truncate().child(parts.join("   "));
  }

  render(cx) {
    this.syncPane();
    const t = theme();
    const zoom = Number(settings()?.zoom) || 1;
    const width = this.size ? this.size.width / zoom : 0;
    const narrow = this.size != null && width < NARROW;
    const leftW = narrow || !this.size ? null : Math.max(280, Math.round(width * 0.46));

    const commits = h_flex()
      .when(leftW != null, (el) => el.w(leftW).flex_none())
      .when(leftW == null, (el) => el.flex_1())
      .min_w(0)
      .min_h(0)
      .h_full()
      .items_stretch()
      .child(this.renderCommits(t, cx));

    const diffW = narrow ? 0 : Math.max(0, (width || this.width) - (leftW ?? 0) - 10);
    const diffCol = narrow ? null : this.renderDiff(t, cx, { narrow, width: diffW });

    return v_flex()
      .id("review")
      .size_full()
      .min_h(0)
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .on_mouse_down("left", (_e, cx) => this.handle.focus())
      .on_size_change((size, cx) => {
        if (this.size && this.size.width === size.width && this.size.height === size.height) return;
        this.size = size;
        cx.notify();
      })
      .p(this.isModal ? 12 : 8)
      .gap(8)
      .bg(this.isModal ? t.popover : t.background)
      .when(this.isModal, (el) => el.rounded(8))
      .text_size(12.5)
      .text_color(t.foreground)
      .child(this.renderHeader(t))
      .child(h_flex().flex_1().min_h(0).min_w(0).h_full().items_stretch().gap(10).child(commits).when(Boolean(diffCol), (el) => el.child(diffCol)))
      .child(this.renderFooter(t));
  }
}

function tabbed(text) {
  return String(text ?? "").replace(/\t/g, "    ");
}
