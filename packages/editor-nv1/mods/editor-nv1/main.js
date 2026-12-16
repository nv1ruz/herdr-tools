// editor-nv1: a text editor pane for herdr. Files open as tabs in one pane, edits
// are kept as drafts until saved, find/replace works over the active file, and a
// strip beside the text marks the lines changed since the last commit.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, Input, TextView } from "gpui-base";
import { props, shared, setShared, readTextFile, writeTextFile, exec, theme, settings, nextCommand, notify, checking, panes, spaces, pickFiles, openOverlay, closeOverlay, run, window as app } from "herdr";
import * as text from "./text.js";
import * as changes from "./changes.js";
import { writeRemote } from "./remote-save.js";
import { installInputKeys, watchInputKeys } from "./input-keys.js";

const MOD = "editor-nv1";
const OPEN = "editor-nv1.open";
const STORE = "state";
const MOST = 400000;
const STASH_AFTER = 800;
const STATS_AFTER = 250;
const FIND_AFTER = 120;
const DIFF_AFTER = 350;
const LOOK_EVERY = 4000;
const AROUND = 3, MOVE_AFTER = 40;
const MARK = 4;
const NO_MARKS = { marks: [], lines: 1 };
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html", markdown: "md", mdx: "md" };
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

const textSize = () => Number(settings()?.font_size) || 13;
const rowHeight = (zoom, size) => Math.round(size * 1.618034 * zoom) / zoom;
const base = (path) => path.slice(path.lastIndexOf("/") + 1) || path;
const same = (a, b) => Boolean(a && b) && a.start === b.start && a.end === b.end;
const isMarkdown = (name) => /\.(md|markdown|mdx)$/i.test(name);

function badge(name, t) {
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  const color = TYPE[ext] ?? t.dim;
  const label = ext === "json" || ext === "jsonc" ? "J" : (ext || "·").slice(0, 3).toUpperCase();
  return div()
    .w(16).h(13).flex_none().rounded(3)
    .bg(color + "1f").border(1).border_color(color + "38")
    .flex().items_center().justify_center()
    .text_size(7.8).font_semibold().text_color(color)
    .child(label);
}

function textInfo(text) {
  let lines = 1, crlf = 0, lf = 0, cr = 0, pairs = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13) {
      if (text.charCodeAt(i + 1) === 10) { crlf++; i++; }
      else cr++;
      lines++;
    } else if (c === 10) { lf++; lines++; }
    else if (c >= 0xd800 && c <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) { pairs++; i++; }
    }
  }
  const kinds = (crlf ? 1 : 0) + (lf ? 1 : 0) + (cr ? 1 : 0);
  const eol = kinds > 1 ? "Mixed line endings" : crlf ? "CRLF" : lf ? "LF" : cr ? "CR" : "";
  return { lines, chars: text.length - pairs, eol };
}

export default class EditorNv1 extends View {
  init(_props, cx) {
    this.menu = Boolean(props()?.menu);
    if (this.menu) return;
    this.docs = [];
    this.activeId = null;
    this.serial = 0;
    this.closingId = null;
    this.turn = 0;
    this.wasFocused = false;
    this.storeTask = null;
    this.propsTab = typeof props()?.tab === "string" ? props().tab : null;
    this.seenOpen = 0;
    this.find = {
      open: false,
      dirty: false,
      queryDirty: false,
      queryTask: null,
      replacing: false,
      cs: false,
      regex: false,
      matches: [],
      at: -1,
      error: null,
      focused: null,
      query: InputState.new({ placeholder: "Find" }),
      to: InputState.new({ placeholder: "Replace" }),
    };
    const f = this.find;
    f.query.on("change", (_e, cx) => {
      f.queryDirty = true;
      this.cancelTask(f.queryTask);
      f.queryTask = cx.timer.after(100, cx => {
        f.queryTask = null;
        if (!f.open) return;
        this.flushFind();
        cx.notify();
      });
      cx.notify();
    });
    f.query.on("submit", (e, cx) => {
      this.flushFind();
      if (e.secondary) this.goToFind(cx);
      else this.stepFind(e.shift ? -1 : 1);
      cx.notify();
    });
    f.to.on("submit", (_e, cx) => {
      this.replaceOne();
      cx.notify();
    });
    for (const [name, input] of [["query", f.query], ["to", f.to]]) {
      input.on("focus", (_e, cx) => {
        f.focused = name;
        cx.notify();
      });
      input.on("blur", (_e, cx) => {
        if (f.focused === name) f.focused = null;
      });
    }
    this.handle = cx.focus_handle();
    installInputKeys(MOD, cx);
    if (!checking()) this.restore(cx);
    const p = props() ?? {};
    if (typeof p.file === "string") {
      this.openDoc(p.file, p.on ?? null, { line: p.line, select: p.select, focus: true }, cx);
    }
    if (checking()) return;
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        this.command(command, cx);
        cx.notify();
      }
    });
    cx.timer.every(LOOK_EVERY, cx => this.poll(cx));
    cx.timer.after(120, () => {
      if (!this.find.focused) this.focusActive();
    });
  }

  cancelTask(task) {
    try { task?.cancel?.(); } catch {}
  }

  async close(cx) {
    if (this.menu) return;
    this.cancelTask(this.storeTask);
    this.storeTask = null;
    this.cancelTask(this.find.queryTask); this.find.queryTask = null;
    this.find.open = false;
    this.find.queryDirty = false;
    this.find.dirty = false;
    for (const d of this.docs) {
      this.cancelTask(d.statsTask); d.statsTask = null;
      this.cancelTask(d.findTask); d.findTask = null;
      this.cancelTask(d.markTask); d.markTask = null;
    }
    this.store();
    for (const d of this.docs) {
      try { d.state?.release?.(); } catch {}
      d.state = null;
    }
    try {
      this.find.query.release?.();
      this.find.to.release?.();
    } catch {}
  }

  activeDoc() {
    return this.docs.find(d => d.id === this.activeId) ?? null;
  }

  editable() {
    const d = this.activeDoc();
    return d && d.state && !d.readonly ? d : null;
  }

  focusActive() {
    const d = this.activeDoc();
    if (d?.state && !d.error) d.state.focus();
    else this.handle.focus();
  }

  arrived(cx) {
    const me = panes().find(p => p.mod === MOD && p.focused);
    const focusedNow = Boolean(me);
    if (me) this.paneId = me.pane;
    if (focusedNow && !this.wasFocused) {
      cx.timer.after(60, () => {
        if (!this.find.focused) this.focusActive();
      });
    }
    this.wasFocused = focusedNow;
  }

  tell(cx) {
    if (checking()) return;
    const want = this.activeDoc()?.name ?? "Editor";
    if (want === this.toldName) return;
    this.toldName = want;
    cx.spawn(async cx => {
      await cx.sleep(0);
      const me = (this.paneId && panes().find(p => p.pane === this.paneId))
        ?? panes().find(p => p.mod === MOD && p.focused);
      if (!me) {
        this.toldName = null;
        return;
      }
      this.paneId = me.pane;
      const has = me.name ?? "";
      if (has && has !== "Editor" && has !== MOD && has !== this.named) return;
      if (has !== want) {
        this.named = want;
        run("pane.rename", { pane: me.pane, name: want });
      }
    });
  }

  requests(cx) {
    const o = shared(OPEN);
    if (!o || typeof o.path !== "string" || o.at <= this.seenOpen) return;
    const targeted = o.pane ? o.pane === this.paneId : Boolean(this.propsTab && o.tab === this.propsTab);
    if (!targeted) return;
    this.seenOpen = o.at;
    cx.spawn(async cx => {
      await cx.sleep(0);
      if (shared(OPEN)?.at === o.at) setShared(OPEN, null);
      this.openDoc(o.path, o.on ?? null, { line: o.line, select: o.select, focus: true }, cx);
      cx.notify();
    });
  }

  // ---------------------------------------------------------------------------
  // Documents

  restore(cx) {
    let kept = null;
    try { kept = JSON.parse(localStorage.getItem(STORE) ?? "null"); } catch { kept = null; }
    for (const o of kept?.open ?? []) {
      if (typeof o?.path !== "string") continue;
      this.addDoc(o.path, o.on ?? null, {
        draft: typeof o.draft === "string" ? o.draft : null,
        base: typeof o.base === "string" ? o.base : null,
        wrap: o.wrap !== false,
        pinned: Boolean(o.pinned),
        focus: false,
      }, cx);
    }
    if (typeof kept?.active === "string" && this.docs.some(d => d.id === kept.active)) this.activeId = kept.active;
    else if (this.docs.length) this.activeId = this.docs[0].id;
  }

  store() {
    try {
      localStorage.setItem(STORE, JSON.stringify({
        active: this.activeId,
        open: this.docs.map(d => ({
          path: d.path,
          on: d.on,
          wrap: d.wrap,
          pinned: d.pinned,
          ...(d.dirty && d.state ? { draft: d.state.value(), base: d.base ?? undefined } : {}),
        })),
      }));
    } catch (e) {
      console.log(`${MOD}: could not keep the open files: ${e}`);
    }
  }

  stash(cx) {
    this.cancelTask(this.storeTask);
    this.storeTask = cx.timer.after(STASH_AFTER, () => {
      this.storeTask = null;
      this.store();
    });
  }

  openDoc(path, on, opts, cx) {
    return this.addDoc(path, on, { ...opts, activate: true }, cx);
  }

  addDoc(path, on, opts = {}, cx) {
    const id = `${on ?? ""}\n${path}`;
    const existing = this.docs.find(d => d.id === id);
    if (existing) {
      if (opts.activate !== false) this.activeId = existing.id;
      if (opts.focus !== false) this.selectDoc(existing, cx, { focus: true });
      else this.store();
      if (opts.line != null || opts.select) {
        existing.goal = opts.select ?? { line: opts.line, start: 0, end: 0 };
        this.revealGoal(existing, cx);
      }
      return existing;
    }
    const name = base(path);
    const d = {
      id,
      path,
      on: on ?? null,
      name,
      n: ++this.serial,
      markdown: isMarkdown(name),
      preview: isMarkdown(name),
      state: null,
      base: null,
      text: "",
      prev: "",
      dirty: false,
      readonly: null,
      error: null,
      saving: false,
      looking: false,
      heading: false,
      notice: null,
      disk: null,
      wrap: opts.wrap !== false,
      pinned: Boolean(opts.pinned),
      diff: NO_MARKS,
      head: null,
      oid: null,
      headChecked: false,
      stale: false,
      statsTask: null,
      findTask: null,
      markTask: null,
      cost: 0,
      stats: { lines: 1, chars: 0, eol: "" },
      goal: null,
    };
    if (opts.line != null || opts.select) d.goal = opts.select ?? { line: opts.line, start: 0, end: 0 };
    this.docs.push(d);
    if (opts.activate !== false) this.activeId = d.id;
    this.load(d, opts, cx);
    this.store();
    return d;
  }

  selectDoc(d, cx, opts = {}) {
    if (!this.docs.includes(d)) return;
    if (this.activeId !== d.id) this.closingId = null;
    this.activeId = d.id;
    this.search(false);
    this.store();
    if (opts.focus !== false && !this.find.focused) this.focusActive();
    cx.notify();
  }

  load(d, opts, cx) {
    const draft = typeof opts.draft === "string" ? opts.draft : null;
    if (draft !== null) {
      d.text = draft;
      d.prev = draft;
      d.base = typeof opts.base === "string" ? opts.base : null;
      d.dirty = draft !== d.base;
    }
    cx.spawn(async cx => {
      let text = null, err = null;
      try {
        text = await readTextFile(d.path, { on: d.on });
      } catch (e) {
        err = e;
      }
      if (!this.docs.includes(d)) return;
      if (err || (text === null && draft === null)) {
        d.error = err ? "This file can't be shown (too large, or unreadable)" : "This file is no longer there";
        cx.notify();
        return;
      }
      if (typeof text === "string" && text.includes("\0") && draft === null) {
        d.error = "A binary file: there is no text to show";
        cx.notify();
        return;
      }
      const long = typeof text === "string" && text.length > MOST;
      d.readonly = long ? "Read-only: the file is too large to edit here"
        : (d.on && typeof text === "string" && text.includes("\ufffd")) ? "Read-only: the file is not plain UTF-8 text" : null;
      const disk = typeof text === "string" ? text : null;
      if (draft !== null) {
        if (disk === null) {
          d.base = null;
          d.notice = "gone";
        } else {
          const keepBase = typeof opts.base === "string" ? opts.base : null;
          d.base = keepBase;
          if (disk !== keepBase) {
            d.notice = "changed";
            d.disk = disk;
          }
        }
      } else {
        d.base = disk;
        d.notice = null;
        d.disk = null;
      }
      const shown = draft !== null ? draft : (long ? disk.slice(0, MOST) + "\n… (cut short)" : (disk ?? ""));
      d.text = d.prev = shown;
      d.dirty = draft !== null && shown !== d.base;
      this.updateStats(d);
      this.makeState(d);
      this.refreshHead(d, cx);
      if (this.activeDoc() === d) {
        if (this.find.open) this.search(false);
        if (opts.focus !== false && !this.find.focused) this.focusActive();
      }
      if (d.goal) this.revealGoal(d, cx);
      this.store();
      cx.notify();
    });
  }

  updateStats(d) {
    d.stats = textInfo(d.text);
  }

  makeState(d) {
    try { d.state?.release?.(); } catch {}
    const t = theme(), s = settings();
    const ext = d.name.includes(".") ? d.name.split(".").pop().toLowerCase() : "txt";
    const indent = text.indentInfo(d.text, d.name);
    d.state = EditorState.new({
      language: LANG[ext] ?? ext,
      value: d.text,
      readonly: Boolean(d.readonly),
      soft_wrap: d.wrap,
      font_family: s.font_family,
      font_size: textSize(),
      tab_size: indent.size,
      hard_tabs: indent.hard,
      syntax: {
        keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4,
        type: t.ansi3, number: t.ansi1, constant: t.ansi6,
        heading: t.ansi5, list: t.ansi5, code: t.ansi2, quote: t.dim,
        link: t.ansi4, strong: t.ansi3, emphasis: t.ansi6,
      },
    });
    d.state.on("change", (_e, cx) => this.changed(d, cx));
    d.state.on("submit", (e, cx) => this.entered(d, e, cx));
  }

  changed(d, cx) {
    if (!this.docs.includes(d) || !d.state) return;
    const text = d.state.value();
    if (text === d.text) return;
    d.prev = d.text;
    d.text = text;
    const dirty = !d.readonly && text !== d.base;
    if (dirty !== d.dirty) {
      d.dirty = dirty;
      cx.notify();
    }
    this.cancelTask(d.statsTask);
    d.statsTask = cx.timer.after(STATS_AFTER, cx => {
      d.statsTask = null;
      if (!this.docs.includes(d)) return;
      this.updateStats(d);
      cx.notify();
    });
    if (this.activeDoc() === d && this.find.open) {
      this.find.dirty = true;
      this.cancelTask(d.findTask);
      d.findTask = cx.timer.after(FIND_AFTER, cx => {
        d.findTask = null;
        if (!this.docs.includes(d) || this.activeDoc() !== d || !this.find.open) return;
        this.flushFind();
        cx.notify();
      });
    }
    if (!d.readonly) this.stash(cx);
    this.remark(d, cx);
  }

  entered(d, e, cx) {
    if (!d.markdown || d.readonly || e?.shift || e?.secondary) return;
    const s = d.state.selected_range();
    if (s.start !== s.end) return;
    this.applyEdit(d, text.continueList(d.prev, d.text, s.start));
  }

  applyEdit(d, r) {
    if (!r || !d?.state) return false;
    if (r.range) {
      d.state.set_selected_range(r.range);
      d.state.replace(r.insert);
    }
    if (r.select) d.state.set_selected_range(r.select);
    return true;
  }

  take(d, body, cx) {
    this.cancelTask(d.statsTask); d.statsTask = null;
    this.cancelTask(d.findTask); d.findTask = null;
    this.cancelTask(d.markTask); d.markTask = null;
    const sel = d.state?.selected_range() ?? { start: 0, end: 0 };
    d.base = d.text = d.prev = body;
    d.dirty = false;
    d.notice = null;
    d.disk = null;
    d.error = null;
    d.state.set_value(body);
    const indent = text.indentInfo(body, d.name);
    d.state.set_tab_size(indent.size, indent.hard);
    const at = Math.min(sel.start, body.length);
    d.state.set_selected_range({ start: at, end: at });
    if (d.state.set_soft_wrap) d.state.set_soft_wrap(d.wrap);
    this.updateStats(d);
    this.markDiff(d);
    this.store();
    cx.notify();
  }

  removeDoc(d) {
    const i = this.docs.indexOf(d);
    if (i < 0) return;
    this.cancelTask(d.statsTask); d.statsTask = null;
    this.cancelTask(d.findTask); d.findTask = null;
    this.cancelTask(d.markTask); d.markTask = null;
    try { d.state?.release?.(); } catch {}
    d.state = null;
    this.docs.splice(i, 1);
    if (this.closingId === d.id) this.closingId = null;
    if (this.activeId === d.id) this.activeId = (this.docs[i] ?? this.docs[i - 1] ?? this.docs[0])?.id ?? null;
    this.store();
    if (this.find.open) this.search(false);
    if (!this.find.focused) this.focusActive();
  }

  requestClose(d, cx) {
    if (!d) return;
    if (d.pinned) {
      notify({ title: "Pinned tab", body: "Unpin the tab before closing it", level: "info" });
      return;
    }
    if (d.dirty) {
      this.closingId = d.id;
      cx.notify();
      return;
    }
    this.removeDoc(d);
    cx.notify();
  }

  togglePin(d, cx) {
    d.pinned = !d.pinned;
    this.store();
    this.focusActive();
    cx.notify();
  }

  toggleWrap(d, cx) {
    d.wrap = !d.wrap;
    d.state?.set_soft_wrap?.(d.wrap);
    this.store();
    this.focusActive();
    cx.notify();
  }

  // ---------------------------------------------------------------------------
  // Saving and watching the file on disk

  save(d, cx) {
    if (!d || !d.state || d.readonly || d.saving || !d.dirty) return;
    const text = d.state.value();
    d.saving = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        if (d.on) await writeRemote(d.path, d.on, text, d.base);
        else await writeTextFile(d.path, text, d.base);
        d.base = text;
        d.text = d.state?.value() ?? text;
        d.dirty = d.text !== d.base;
        d.notice = null;
        d.disk = null;
        this.updateStats(d);
        this.markDiff(d);
        this.store();
        this.refreshHead(d, cx);
      } catch (e) {
        const disk = await readTextFile(d.path, { on: d.on }).catch(() => undefined);
        if (disk === null) d.notice = "gone";
        else if (typeof disk === "string" && disk !== d.base) {
          d.notice = "changed";
          d.disk = disk;
        } else {
          notify({ title: `Couldn't save “${d.name}”`, body: String(e?.message ?? e), level: "error" });
        }
      } finally {
        d.saving = false;
        if (!d.dirty && this.closingId === d.id) this.removeDoc(d);
        cx.notify();
      }
    });
  }

  poll(cx) {
    if (app()?.visible === false) return;
    const d = this.activeDoc();
    if (!d || !d.state || d.error || d.readonly || d.saving || d.looking) return;
    const path = d.path, on = d.on;
    d.looking = true;
    cx.spawn(async cx => {
      try {
        const disk = await readTextFile(path, { on }).catch(() => undefined);
        if (!this.docs.includes(d) || d.path !== path) return;
        if (disk === undefined) return;
        if (disk === null) {
          if (d.notice !== "gone") {
            d.notice = "gone";
            cx.notify();
          }
          return;
        }
        if (disk === d.base) {
          if (d.notice === "changed" && d.disk) {
            d.notice = null;
            d.disk = null;
            cx.notify();
          }
          return;
        }
        if (disk.includes("\0")) return;
        if (d.dirty) {
          if (d.notice !== "changed" || d.disk !== disk) {
            d.notice = "changed";
            d.disk = disk;
            cx.notify();
          }
        } else {
          this.take(d, disk, cx);
        }
      } finally {
        d.looking = false;
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Git marks

  refreshHead(d, cx) {
    if (!d?.state || d.readonly || d.heading) return;
    d.heading = true;
    const path = d.path, on = d.on;
    const cwd = path.slice(0, path.lastIndexOf("/")) || "/";
    cx.spawn(async cx => {
      try {
        const r = await exec("git", ["rev-parse", "--verify", "--quiet", `HEAD:./${d.name}`],
          { cwd, on, timeout: 8000 });
        const oid = r.code === 0 ? r.stdout.trim() : null;
        if (!this.docs.includes(d) || d.path !== path) return;
        if (oid === d.oid) {
          d.headChecked = true;
          return;
        }
        let blobText = null;
        if (oid) {
          const blob = await exec("git", ["cat-file", "blob", oid], { cwd, on, timeout: 8000 });
          if (!this.docs.includes(d) || d.path !== path) return;
          if (blob.code === 0 && !blob.stdout.includes("\0") && blob.stdout.length <= MOST) blobText = blob.stdout;
        }
        d.oid = oid;
        d.head = blobText;
        d.headChecked = true;
        this.markDiff(d);
        cx.notify();
      } catch {
        d.head = null;
        d.headChecked = true;
      } finally {
        d.heading = false;
        cx.notify();
      }
    });
  }

  markDiff(d) {
    this.cancelTask(d.markTask); d.markTask = null;
    const began = Date.now();
    d.diff = d.head === null ? NO_MARKS : changes.compareLines(d.head, d.text);
    d.cost = Date.now() - began;
    d.stale = false;
  }

  remark(d, cx) {
    d.stale = true;
    if (d.head === null) return;
    this.cancelTask(d.markTask);
    const wait = Math.max(DIFF_AFTER, Math.min(1500, (d.cost || 0) * 4));
    d.markTask = cx.timer.after(wait, cx => {
      d.markTask = null;
      if (!this.docs.includes(d) || !d.stale) return;
      this.markDiff(d);
      cx.notify();
    });
  }

  change(by, mark, cx, d = this.activeDoc()) {
    if (!d?.state) return;
    if (d.preview) d.preview = false;
    if (d.stale) this.markDiff(d);
    const m = mark ?? changes.nextMark(d.diff.marks, text.lineCol(d.text, d.state.selected_range().start).line - 1, by);
    if (!m) return;
    const body = d.text, lines = d.diff.lines;
    const at = line => {
      const o = changes.rangeOfLines(body, { line: Math.max(0, Math.min(lines - 1, line)), count: 0 }).start;
      return { start: o, end: o };
    };
    this.travel(d, [at(m.line + m.count + AROUND), at(m.line - AROUND), changes.rangeOfLines(body, m)], cx);
  }

  travel(d, moves, cx) {
    const text = d.text;
    const turn = this.turn = (this.turn ?? 0) + 1;
    const move = (i, cx) => {
      if (turn !== this.turn || !this.docs.includes(d) || this.activeDoc() !== d || d.text !== text) return;
      d.state.set_selected_range(moves[i]);
      if (i + 1 < moves.length) cx.timer.after(MOVE_AFTER, cx => move(i + 1, cx));
    };
    move(0, cx);
    d.state.focus();
  }

  revealGoal(d, cx) {
    const select = d.goal;
    if (!select || !d.state) return;
    d.goal = null;
    cx.timer.after(80, cx => {
      if (!this.docs.includes(d) || !d.state) return;
      this.reveal(d, select, cx);
      cx.notify();
    });
  }

  reveal(d, select, cx) {
    const line = Math.floor(Number(select?.line)) - 1;
    if (!d?.state || !(line >= 0)) return;
    const body = d.text;
    const whole = changes.rangeOfLines(body, { line, count: 1 });
    const within = n => Math.max(whole.start, Math.min(whole.end, whole.start + (Number(n) || 0)));
    const range = { start: within(select.start ?? 0), end: within(select.end ?? 0) };
    const at = n => {
      const o = changes.rangeOfLines(body, { line: Math.max(0, n), count: 0 }).start;
      return { start: o, end: o };
    };
    this.travel(d, [at(line + AROUND), at(line - AROUND), range], cx);
  }

  // ---------------------------------------------------------------------------
  // Find and replace

  openFind(replacing, cx) {
    const d = this.activeDoc();
    if (!d?.state) return;
    const f = this.find;
    f.open = true;
    if (replacing) f.replacing = true;
    const sel = d.state.selected_range();
    const picked = sel.end > sel.start ? d.text.slice(sel.start, sel.end) : "";
    if (picked && !picked.includes("\n")) {
      f.query.set_value(picked);
      f.query.set_selected_range({ start: 0, end: picked.length });
    }
    f.query.focus();
    this.search(false);
    cx.notify();
  }

  closeFind(cx) {
    const f = this.find;
    this.cancelTask(f.queryTask); f.queryTask = null;
    f.open = false;
    f.replacing = false;
    f.focused = null;
    this.focusActive();
    cx.notify();
  }

  flushFind() {
    const f = this.find;
    this.cancelTask(f.queryTask); f.queryTask = null;
    if (f.queryDirty) this.search(true);
    else if (f.dirty) this.search(false);
  }

  search(reveal) {
    const d = this.activeDoc();
    const f = this.find;
    this.cancelTask(f.queryTask); f.queryTask = null;
    const r = d?.state ? text.findMatches(d.text, f.query.value(), f) : { matches: [] };
    f.matches = r.matches;
    f.error = r.error ?? null;
    f.dirty = false;
    f.queryDirty = false;
    const sel = d?.state ? d.state.selected_range() : { start: 0, end: 0 };
    f.at = f.matches.findIndex(m => same(m, sel));
    if (reveal && f.matches.length && d) {
      let from = f.at >= 0 ? f.at : f.matches.findIndex(m => m.start >= sel.start);
      if (from < 0) from = 0;
      f.at = from;
      d.state.set_selected_range(f.matches[f.at]);
    }
  }

  stepFind(by) {
    const d = this.activeDoc(), f = this.find;
    this.flushFind();
    const n = f.matches.length;
    if (!d?.state || !n) return;
    const sel = d.state.selected_range();
    let at = f.matches.findIndex(m => same(m, sel));
    if (at >= 0) at = (at + by + n) % n;
    else if (by > 0) {
      at = f.matches.findIndex(m => m.start >= sel.start);
      if (at < 0) at = 0;
    } else {
      at = n - 1;
      while (at > 0 && f.matches[at].end > sel.start) at--;
      if (f.matches[at].end > sel.start) at = n - 1;
    }
    f.at = at;
    d.state.set_selected_range(f.matches[at]);
  }

  goToFind(cx) {
    const d = this.activeDoc(), f = this.find;
    if (!d?.state) return;
    this.flushFind();
    const m = f.at >= 0 ? f.matches[f.at] : f.matches[0];
    const reveal = () => {
      if (m) d.state.set_selected_range(m);
      d.state.focus();
    };
    if (d.preview) {
      d.preview = false;
      cx?.timer.after(60, () => {
        if (this.docs.includes(d)) reveal();
      });
    } else {
      reveal();
    }
  }

  replaceOne() {
    const d = this.editable(), f = this.find;
    if (!d) return;
    this.flushFind();
    if (!f.matches.length) return;
    const sel = d.state.selected_range();
    const m = f.matches.find(m => same(m, sel));
    if (!m) {
      this.stepFind(1);
      return;
    }
    const insert = text.replacementFor(d.text.slice(m.start, m.end), f.query.value(), f, f.to.value());
    const at = m.start + insert.length;
    this.applyEdit(d, { range: m, insert, select: { start: at, end: at } });
    this.search(false);
    this.stepFind(1);
  }

  replaceAll() {
    const d = this.editable(), f = this.find;
    if (!d) return;
    const r = text.replaceAllMatches(d.text, f.query.value(), f, f.to.value());
    if (!r.count) return;
    const at = Math.min(d.state.selected_range().start, r.text.length);
    this.applyEdit(d, { range: { start: 0, end: d.text.length }, insert: r.text, select: { start: at, end: at } });
    this.search(false);
    notify({ title: `Replaced ${r.count} ${r.count === 1 ? "match" : "matches"}`, body: `in ${d.name}` });
  }

  // ---------------------------------------------------------------------------
  // Commands

  openPicker(cx) {
    cx.spawn(async cx => {
      let files;
      try {
        files = await pickFiles({ prompt: "Open file", multiple: true });
      } catch (e) {
        notify({ title: "Couldn't open the file picker", body: String(e?.message ?? e), level: "warning" });
        return;
      }
      if (!files || !files.length) return;
      files.forEach((path, i) => this.openDoc(path, null, { focus: i === files.length - 1 }, cx));
      cx.notify();
    });
  }

  editText(name) {
    const d = this.editable();
    if (!d) return;
    const body = d.text, sel = d.state.selected_range();
    let r = null;
    if (name === "bold") r = text.wrapWith(body, sel, "**");
    else if (name === "italic") r = text.wrapWith(body, sel, "_");
    else if (name === "code") r = text.wrapWith(body, sel, "`");
    else if (name === "strike") r = text.wrapWith(body, sel, "~~");
    else if (name === "link") r = text.linkSelection(body, sel);
    else if (name === "bullets") r = text.listLines(body, sel, "bullet");
    else if (name === "numbers") r = text.listLines(body, sel, "number");
    else if (name === "tasks") r = text.listLines(body, sel, "task");
    else if (name === "comment") r = text.commentLines(body, sel, text.commentAround(d.name));
    else if (name === "line-up") r = text.moveLines(body, sel, -1);
    else if (name === "line-down") r = text.moveLines(body, sel, 1);
    else if (name === "duplicate") r = text.duplicateLines(body, sel);
    else if (name === "next-same") {
      const word = sel.end === sel.start ? text.wordAt(body, sel.start) : null;
      if (word) {
        d.state.set_selected_range(word);
        return;
      }
      r = text.nextOccurrence(body, sel);
    }
    if (r) this.applyEdit(d, r);
  }

  command(name, cx) {
    const d = this.activeDoc(), f = this.find;
    if (name === "open") return this.openPicker(cx);
    if (name === "find") return this.openFind(false, cx);
    if (name === "replace") return this.openFind(true, cx);
    if (name === "find-next") return void this.stepFind(1);
    if (name === "find-prev") return void this.stepFind(-1);
    if (name === "save") return this.save(d, cx);
    if (name === "close") return this.requestClose(d, cx);
    if (name === "pin" && d) return this.togglePin(d, cx);
    if (name === "wrap" && d) return this.toggleWrap(d, cx);
    if (name === "preview") {
      const current = this.activeDoc();
      if (!current?.markdown || !current.state) return;
      current.preview = !current.preview;
      if (current.preview) this.handle.focus();
      else this.focusActive();
      return;
    }
    if (name === "next-change") return this.change(1, null, cx);
    if (name === "prev-change") return this.change(-1, null, cx);
    if (name === "escape") {
      if (f.open) return this.closeFind(cx);
      if (this.closingId) {
        this.closingId = null;
        this.focusActive();
      }
      return;
    }
    if (!f.focused) this.editText(name);
  }

  // ---------------------------------------------------------------------------
  // Rendering

  chip(t, id, label, tip, fn, opts = {}) {
    const active = Boolean(opts.active);
    let el = h_flex()
      .id(id)
      .h(opts.h ?? 22)
      .px(opts.px ?? 7)
      .flex_none()
      .items_center()
      .rounded(5)
      .cursor_pointer()
      .text_size(11)
      .when(active, x => x.bg(t.raised).text_color(t.accent))
      .when(!active, x => x.text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)))
      .on_click((_e, cx) => {
        fn(cx);
        cx.notify();
      });
    if (opts.font) el = el.font_semibold();
    if (tip) el = el.tooltip(tip);
    return el.child(label);
  }

  noticeButton(t, id, label, primary, fn) {
    return h_flex()
      .id(id)
      .h(24)
      .px(10)
      .flex_none()
      .items_center()
      .rounded(6)
      .cursor_pointer()
      .border_1()
      .border_color(primary ? t.solid : t.input)
      .bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground)
      .text_size(12)
      .hover(s => s.opacity(0.88))
      .on_click((_e, cx) => {
        fn(cx);
        cx.notify();
      })
      .child(label);
  }

  tab(t, d, label) {
    const active = d.id === this.activeId;
    let el = h_flex()
      .id(`ed-tab-${d.n}`)
      .h(26)
      .px(7)
      .gap(6)
      .flex_none()
      .items_center()
      .rounded(6)
      .cursor_pointer()
      .when(active, x => x.bg(t.background).border_1().border_color(t.border))
      .when(!active, x => x.text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)))
      .on_click((_e, cx) => this.selectDoc(d, cx))
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.openTabMenu(d);
      })
      .child(badge(d.name, t))
      .child(div()
        .max_w(180)
        .truncate()
        .text_size(12)
        .when(active, x => x.font_medium().text_color(t.foreground))
        .child(label));
    if (d.dirty) {
      el = el.child(div().size(6).flex_none().rounded(3).bg(t.accent).tooltip("Unsaved changes"));
    }
    if (d.pinned) {
      el = el.child(div().text_size(9).flex_none().text_color(t.dim).child("◆").tooltip("Pinned"));
    } else {
      el = el.child(div()
        .id(`ed-tab-x-${d.n}`)
        .w(16)
        .h(16)
        .flex()
        .items_center()
        .justify_center()
        .rounded(4)
        .text_size(12)
        .text_color(t.dim)
        .cursor_pointer()
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation?.();
          this.requestClose(d, cx);
        })
        .child("×"));
    }
    return el;
  }

  tabMenuInfo(d) {
    const space = spaces().find(s => s.active);
    const on = d.on ?? null;
    let rel = null;
    if (space && space.folder && (space.machine ?? null) === on) {
      const folder = space.folder.replace(/\/+$/, "") || "/";
      const inside = folder === "/" ? d.path.startsWith("/") : d.path.startsWith(`${folder}/`);
      if (inside) rel = d.path.slice(folder === "/" ? 1 : folder.length + 1) || null;
    }
    return { path: d.path, rel };
  }

  openTabMenu(d) {
    const info = this.tabMenuInfo(d);
    openOverlay({
      mod: MOD,
      kind: "popup",
      width: 220,
      height: (info.rel != null ? 2 : 1) * 31 + 28,
      props: { menu: true, ...info },
    });
  }

  tabMenu() {
    const t = theme(), p = props();
    const item = (id, label, value) => h_flex()
      .id(id)
      .h(28)
      .px(10)
      .rounded(5)
      .items_center()
      .text_size(12)
      .text_color(t.foreground)
      .cursor_pointer()
      .hover(s => s.bg(t.hover))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        cx.write_to_clipboard(value);
        closeOverlay(p.overlay);
        notify({ title: "Copied", body: value, level: "success" });
      })
      .child(label);
    let el = v_flex()
      .size_full()
      .py(3)
      .px(3)
      .bg(t.popover)
      .rounded(8)
      .border(1)
      .border_color(t.border)
      .text_size(12);
    if (typeof p.path === "string") el = el.child(item("ed-menu-copy-path", "Copy Path", p.path));
    if (typeof p.rel === "string") el = el.child(item("ed-menu-copy-rel", "Copy Relative Path", p.rel));
    return el;
  }

  tabsBar(t, cx) {
    const labels = text.tabLabels(this.docs);
    const strip = h_flex()
      .flex_1()
      .min_w(0)
      .gap(2)
      .items_center()
      .overflow_x_scroll()
      .children(this.docs.map(d => this.tab(t, d, labels.get(d.id) ?? d.name)));
    return h_flex()
      .h(34)
      .flex_none()
      .px(6)
      .gap(4)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .bg(t.chrome)
      .child(strip)
      .child(this.chip(t, "ed-open", "＋", "Open file (Ctrl+O)", cx2 => this.openPicker(cx2), { h: 26, px: 8 }));
  }

  notice(t, cx) {
    const d = this.activeDoc();
    const row = (id, text, ...children) => h_flex()
      .id(id)
      .flex_none()
      .min_h(36)
      .px(12)
      .py(6)
      .gap(8)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .bg(t.surface)
      .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).child(text))
      .children(children);
    if (!d) return null;
    if (this.closingId === d.id) {
      if (d.saving) {
        return row(`ed-notice-closing-${d.n}`, `Saving “${d.name}”…`,
          this.noticeButton(t, `ed-n-cancel-${d.n}`, "Cancel", false, () => {
            this.closingId = null;
            this.focusActive();
          }));
      }
      if (!d.dirty) {
        return row(`ed-notice-closing-${d.n}`, `Close “${d.name}”?`,
          this.noticeButton(t, `ed-n-cancel-${d.n}`, "Cancel", false, () => {
            this.closingId = null;
            this.focusActive();
          }),
          this.noticeButton(t, `ed-n-close-${d.n}`, "Close", true, () => this.removeDoc(d)));
      }
      const cancel = this.noticeButton(t, `ed-n-cancel-${d.n}`, "Cancel", false, () => {
        this.closingId = null;
        this.focusActive();
      });
      const discard = this.noticeButton(t, `ed-n-discard-${d.n}`, "Discard", false, () => this.removeDoc(d));
      if (!d.state || d.readonly) return row(`ed-notice-closing-${d.n}`, `“${d.name}” has unsaved changes.`, cancel, discard);
      return row(`ed-notice-closing-${d.n}`, `“${d.name}” has unsaved changes.`, cancel, discard,
        this.noticeButton(t, `ed-n-save-${d.n}`, "Save", true, cx2 => this.save(d, cx2)));
    }
    if (d.notice === "changed") {
      return row("ed-notice-changed", "This file changed on disk while it was being edited here.",
        this.noticeButton(t, "ed-n-theirs", "Load the file", false, cx2 => {
          if (typeof d.disk === "string") this.take(d, d.disk, cx2);
        }),
        this.noticeButton(t, "ed-n-mine", "Keep my text", true, () => {
          d.base = d.disk;
          d.disk = null;
          d.notice = null;
          d.dirty = d.text !== d.base;
          this.markDiff(d);
          this.store();
          this.focusActive();
        }));
    }
    if (d.notice === "gone") {
      return row("ed-notice-gone", "This file is no longer on disk: it was moved or deleted. Saving writes it again.",
        this.noticeButton(t, "ed-n-ok", "OK", true, () => {
          d.notice = null;
          this.focusActive();
        }));
    }
    return null;
  }

  findBar(t, cx) {
    const f = this.find, d = this.activeDoc();
    if (!f.open || !d?.state) return null;
    const n = f.matches.length;
    const has = Boolean(f.query.value());
    const count = f.error ? "Invalid pattern" : !has ? "" : !n ? "No results" : f.at >= 0 ? `${f.at + 1} of ${n}` : `${n} found`;
    const field = (state, name) => Input.new(state)
      .h(26)
      .flex_1()
      .min_w(70)
      .max_w(360)
      .px(8)
      .rounded(6)
      .border_1()
      .border_color(name === "query" && (f.error || (has && !n)) ? t.blocked : f.focused === name ? t.accent : t.input)
      .bg(t.background)
      .text_size(12.5)
      .text_color(t.foreground);
    const can = !d.readonly;
    const m = f.at >= 0 ? f.matches[f.at] : null;
    const at = m ? text.lineCol(d.text, m.start) : null;
    const lineEnd = m ? (d.text.indexOf("\n", m.end) < 0 ? d.text.length : d.text.indexOf("\n", m.end)) : 0;
    const part = m ? {
      before: d.text.slice(Math.max(m.start - at.column + 1, m.start - 32), m.start).trimStart(),
      hit: d.text.slice(m.start, Math.min(m.end, m.start + 80)).split("\n")[0],
      after: d.text.slice(m.end, Math.max(m.end, Math.min(lineEnd, m.end + 80))),
    } : null;
    return v_flex()
      .id("ed-find-bar")
      .flex_none()
      .px(8)
      .py(6)
      .gap(6)
      .border_b(1)
      .border_color(t.border)
      .bg(t.surface)
      .child(h_flex().gap(4).items_center()
        .child(this.chip(t, "ed-find-replace", f.replacing ? "▾" : "▸", "Replace", () => {
          f.replacing = !f.replacing;
        }, { active: f.replacing }))
        .child(field(f.query, "query"))
        .child(div().w(78).flex_none().text_right().text_size(11.5).text_color(f.error || (has && !n) ? t.blocked : t.dim).child(count))
        .child(this.chip(t, "ed-find-cs", "Aa", "Match case", () => {
          f.cs = !f.cs;
          this.search(true);
        }, { active: f.cs }))
        .child(this.chip(t, "ed-find-re", ".*", "Regular expression", () => {
          f.regex = !f.regex;
          this.search(true);
        }, { active: f.regex }))
        .child(this.chip(t, "ed-find-prev", "↑", "Previous match", () => this.stepFind(-1)))
        .child(this.chip(t, "ed-find-next", "↓", "Next match", () => this.stepFind(1)))
        .child(this.chip(t, "ed-find-shut", "×", "Close find", cx2 => this.closeFind(cx2))))
      .when(Boolean(part), el => el.child(h_flex()
        .id("ed-find-line")
        .mx(28)
        .pl(4)
        .pr(4)
        .h(22)
        .gap(6)
        .items_center()
        .rounded(5)
        .cursor_pointer()
        .text_size(11.5)
        .hover(s => s.bg(t.hover))
        .tooltip("Go to this line in the text")
        .on_click((_e, cx) => {
          this.goToFind(cx);
          cx.notify();
        })
        .child(div().flex_none().text_color(t.accent).child(`Go to line ${at.line}`))
        .child(h_flex()
          .flex_1()
          .min_w(0)
          .overflow_hidden()
          .whitespace_nowrap()
          .text_color(t.muted)
          .child(div().flex_none().child(part.before))
          .child(div().flex_none().px(1).rounded(3).bg(t.hover).text_color(t.foreground).child(part.hit))
          .child(div().flex_1().min_w(0).truncate().child(part.after)))))
      .when(f.replacing && can, el => el.child(h_flex().gap(4).items_center().pl(28)
        .child(field(f.to, "to"))
        .child(this.chip(t, "ed-find-one", "Replace", "Replace this match and go to the next", () => this.replaceOne(), { h: 26, px: 9 }))
        .child(this.chip(t, "ed-find-all", "Replace all", "Replace every match", () => this.replaceAll(), { h: 26, px: 9 }))));
  }

  setPreview(d, on, cx) {
    if (!d?.markdown || !d.state) return;
    d.preview = on;
    if (on) this.handle.focus();
    else this.focusActive();
    cx.notify();
  }

  markdownBar(t, cx) {
    const d = this.activeDoc();
    if (!d?.markdown || !d.state) return null;
    const tool = (name, label, tip) => this.chip(t, `ed-md-${name}`, label, tip, () => {
      this.editText(name);
      this.focusActive();
    }, { h: 22, px: 7 });
    let row = h_flex()
      .id("ed-md-tools")
      .h(30)
      .flex_none()
      .px(6)
      .gap(2)
      .items_center()
      .border_b(1)
      .border_color(t.border);
    if (!d.preview && !d.readonly) {
      row = row
        .child(tool("bold", "B", "Bold"))
        .child(tool("italic", "I", "Italic"))
        .child(tool("strike", "S", "Strikethrough"))
        .child(tool("code", "</>", "Inline code"))
        .child(tool("link", "Link", "Link"))
        .child(div().w(1).h(14).mx(4).flex_none().bg(t.border))
        .child(tool("bullets", "• List", "Bulleted list"))
        .child(tool("numbers", "1. List", "Numbered list"))
        .child(tool("tasks", "☐ Tasks", "Task list"));
    } else if (d.preview) {
      row = row.child(div().text_size(11).text_color(t.dim).child("Rendered preview"));
    }
    return row
      .child(div().flex_1())
      .child(this.chip(t, "ed-view-code", "Code", "Edit the Markdown source", cx2 => this.setPreview(d, false, cx2), { active: !d.preview }))
      .child(this.chip(t, "ed-view-preview", "Preview", "Render Markdown (Ctrl+Shift+V)", cx2 => this.setPreview(d, true, cx2), { active: d.preview }));
  }

  ruler(t, d) {
    const lines = Math.max(1, d.diff.lines);
    const color = { added: t.ansi2, changed: t.ansi4, deleted: t.ansi1 };
    return div()
      .w(12)
      .flex_none()
      .border_l(1)
      .border_color(t.border)
      .bg(t.surface)
      .child(div()
        .id(`ed-ruler-${d.n}`)
        .relative()
        .w_full()
        .h(lines * rowHeight(settings().zoom || 1, textSize()))
        .max_h("100%")
        .overflow_hidden()
        .children(d.diff.marks.map((m, i) => {
          const last = m.line + Math.max(1, m.count) >= lines;
          return div()
            .id(`ed-mark-${d.n}-${i}`)
            .absolute()
            .left(0)
            .w_full()
            .min_h(MARK)
            .cursor_pointer()
            .when(last, el => el.bottom(0))
            .when(!last, el => el.top(`${(m.line / lines) * 100}%`))
            .h(`${(m.count / lines) * 100}%`)
            .tooltip(changes.describeMark(m))
            .on_click((_e, cx) => {
              this.change(0, m, cx, d);
              cx.notify();
            })
            .child(div().ml(3).w(6).h_full().min_h(MARK).rounded(1).bg(color[m.kind]));
        })));
  }

  body(t, cx) {
    const d = this.activeDoc();
    if (!d) {
      return v_flex()
        .flex_1()
        .min_h(0)
        .items_center()
        .justify_center()
        .gap(10)
        .child(div().text_size(12).text_color(t.dim).child("No file open"))
        .child(this.chip(t, "ed-empty-open", "Open file…", "Pick files to edit", cx2 => this.openPicker(cx2), { h: 26, px: 12 }));
    }
    if (d.error) {
      return div().flex_1().p(16).text_size(12).text_color(t.dim).child(d.error);
    }
    if (!d.state) {
      return div().flex_1().p(16).text_size(12).text_color(t.dim).child("Loading…");
    }
    if (d.markdown && d.preview) {
      return v_flex()
        .flex_1()
        .min_h(0)
        .w_full()
        .overflow_y_scrollbar()
        .px(22)
        .py(16)
        .child(TextView.markdown(`ed-md-page-${d.n}`, d.text).selectable(true));
    }
    return h_flex()
      .flex_1()
      .min_h(0)
      .w_full()
      .child(Editor.new(d.state).font_family(settings().font_family).text_size(textSize()).flex_1().min_h(0))
      .when(d.diff.marks.length > 0 || d.head !== null, el => el.child(this.ruler(t, d)));
  }

  footer(t, cx) {
    const d = this.activeDoc();
    const items = [];
    if (d?.stats) {
      items.push(`${d.stats.lines} ${d.stats.lines === 1 ? "line" : "lines"}`);
      items.push(`${d.stats.chars} ${d.stats.chars === 1 ? "char" : "chars"}`);
      if (d.stats.eol) items.push(d.stats.eol);
    }
    if (d?.dirty) items.push("Unsaved");
    if (d?.saving) items.push("Saving…");
    if (d?.readonly) items.push("Read-only");
    if (d?.on) items.push("SSH");
    let bar = h_flex()
      .h(24)
      .flex_none()
      .px(10)
      .gap(12)
      .items_center()
      .border_t(1)
      .border_color(t.border)
      .bg(t.surface)
      .text_size(11)
      .text_color(t.muted);
    if (!d) return bar.child(div().child("Ctrl+O open · Ctrl+F find · Ctrl+S save"));
    return bar
      .children(items.map(label => div().flex_none().whitespace_nowrap().child(label)))
      .child(div().flex_1())
      .when(d.head !== null, el => el.child(this.chip(t, "ed-changes", `± ${d.diff.marks.length}`,
        "Changes since the last commit · click for the next · Alt+F3 / Alt+Shift+F3", cx2 => this.change(1, null, cx2),
        { active: d.diff.marks.length > 0 })))
      .when(d.headChecked && d.head === null, el => el.child(div().flex_none().text_size(10.5).text_color(t.dim)
        .tooltip("The change strip compares against the committed file (HEAD): this file is not tracked in git")
        .child("not tracked in git")))
      .when(d.readonly, el => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(d.readonly)))
      .child(this.chip(t, "ed-wrap", "Wrap", "Toggle line wrap", cx2 => this.toggleWrap(d, cx2), { active: d.wrap }))
      .child(this.chip(t, "ed-pin", d.pinned ? "Unpin" : "Pin", "Pin this tab", cx2 => this.togglePin(d, cx2), { active: d.pinned }));
  }

  render(cx) {
    if (this.menu) return this.tabMenu();
    watchInputKeys(MOD, cx);
    this.arrived(cx);
    this.requests(cx);
    this.tell(cx);
    const t = theme();
    const d = this.activeDoc();
    const notice = this.notice(t, cx);
    const find = this.find.open && d?.state ? this.findBar(t, cx) : null;
    const mdBar = d?.markdown && d.state ? this.markdownBar(t, cx) : null;
    let root = v_flex()
      .id("editor-nv1")
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(13)
      .track_focus(this.handle)
      .child(this.tabsBar(t, cx))
      .when(Boolean(notice), el => el.child(notice))
      .when(Boolean(find), el => el.child(find))
      .when(Boolean(mdBar), el => el.child(mdBar))
      .child(this.body(t, cx))
      .child(this.footer(t, cx));
    return root;
  }
}
