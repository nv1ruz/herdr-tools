# Editor Links

Ctrl/Cmd-click a file path printed in a terminal and it opens in `editor-nv1` at the line and column the path names, in the editor pane belonging to that Herdr tab.

![Editor Links](preview.png)

## What you see

- No pane or window of its own. When the path is a supported regular file, the tab's `editor-nv1` pane comes to the front (or a new editor pane splits to the right of the clicked terminal) with the file, line and column selected and the editor focused.
- If there is no editor pane in the tab, the new pane is created with `pane.split { direction: "right", mod: "editor-nv1" }` beside the clicked pane, and the file opens there.
- Paths that are folders, missing, unreadable, or binary/archive types are passed to Herdr's next link handler / usual opener. URLs pass too.

## How it behaves

- Herdr calls `handleLink({ link, source })` for a file link. The handler parses the line/column from `link.raw` when Herdr did not already expose `link.line`/`link.column`: supports `file:42`, `file:42:7`, `file(42,7)`, ranges `file:5-12`, and anchors `file#L42` / `file#L5-L12`; a trailing sentence period is ignored.
- The path uses `link.path` when Herdr resolved it (local files). Otherwise it is derived from `source.cwd` on the terminal's machine (`file://` URLs are decoded); `~` paths are passed on because the remote home is not known here.
- It runs `test -f` through `exec` on the terminal's machine (`source.machine`) before opening; folders and missing files return `"pass"`. A small binary extension list returns `"pass"` as well.
- If the tab already has an `editor-nv1` pane, the handler writes `shared("editor-nv1.open", { pane, tab, path, on, line, select, at })` and runs `pane.focus` on that pane. The editor takes the request (matching by pane or tab), clears it from shared state, and opens/selects the file at the line/column (`select = { line, start: column-1, end: column-1 }`).
- If there is no editor pane, it runs `pane.split` with `mod: "editor-nv1"` and props `{ file, on, tab, line, select }`; the new editor opens at that position. If the tab has no panes at all it returns `"pass"`.
- Paths with no slash are not highlighted by Herdr's terminal link detector in the first place; use `src/app.ts:12` or `./app.ts:12`.
- Returns `"handled"` when it opened/focused the editor, `"pass"` otherwise. The handler has Herdr's 30-second timeout; failures fall back cleanly because unsupported cases return `"pass"`.

## Built from

- **One mod**, `mods/editor-links-nv1/`:
  - `mod.json` — `{ "place": "none", "link_handlers": [{ "kind": "file", "pattern": "." }] }`.
  - `link.js` — exports `handleLink({ link, source })`; imports `panes`, `setShared`, `run`, `exec` from `herdr`.
- **Companion mod required:** `editor-nv1` (a separate folder in this repo). It owns the editor pane, the `editor-nv1.open` shared request and the line reveal.
- **No keys:** Herdr automatically adds `editor-links-nv1` to the root `link_handlers` of a personal layout the first time the mod with link rules is present; no `layouts/` folder is shipped.
- **No external programs or network:** only `test -f` via `exec` and `panes()`/`run()` from Herdr.

## Watch out

- Depends on `editor-nv1`; without it a split request has no editor mod to open. The handler also passes if the clicked tab has no panes.
- Remote paths are resolved against `source.cwd` on that machine; `~` paths fall through to Herdr's default opener. Images/PDFs and archives are not editable in `editor-nv1` yet and are passed on.
- Only regular text files that `editor-nv1` can read are useful: binary extensions are filtered here, and `editor-nv1` rejects files with NUL bytes or cuts >400 KB read-only.
- Herdr only turns paths containing `/` into links; a bare `README.md:10` is not clickable. A trailing punctuation period is stripped by the handler, but other surrounding punctuation may not be.
- The shared request is addressed to the editor pane id; `editor-nv1` must be running its view to consume it. The request is cleared when taken, so a pane that was not loaded yet can take it on its next render.

## Done when

- `herdr-app check mods/editor-links-nv1` passes and Herdr lists `editor-links-nv1` in the active personal layout's `link_handlers`.
- Ctrl/Cmd-clicking `src/file.ts:42` (or a range/anchor) in a terminal opens or focuses `editor-nv1`, splits a new editor pane to the right when none existed, and selects the requested line/column.
- Clicking another path reuses the same editor pane/tab and adds/selects it at the new position.
- A folder, missing file, binary archive, URL, or a terminal outside a tab passes to Herdr's normal handler; a remote terminal resolves its relative path on that machine.
