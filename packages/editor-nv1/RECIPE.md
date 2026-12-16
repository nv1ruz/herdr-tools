# Editor

A text editor pane for Herdr: open files as tabs, edit with drafts kept until saved, find and replace, step through the same word, preview Markdown, copy tab paths, and see a strip of changes against the last git commit.

![Editor](preview.png)

## What you see

- A pane that fills its block with the theme's editor background. Across the top is a 34px tab strip with Chrome background: each tab has a small extension badge, the file name, a dot when unsaved, a pin mark (`◆`) when pinned, a close ×, and the full relative path helps distinguish equal file names. A `＋` button opens files.
- For Markdown files a 30px bar below the tabs shows formatting buttons on the left (`B`, `I`, `S`, `</>`, `Link`, lists, tasks) and a `Code` / `Preview` switch on the right. In Preview it reads **Rendered preview** instead of the tools.
- For any file with changes since HEAD, a 12px change strip runs down the right edge of the text, with coloured marks: green for added, blue for changed, red for deleted. The footer shows `± N` (click it for the next change).
- A find bar (below the tabs) has a query field, count, `Aa`, `.*`, previous/next, close, an optional replace row with Replace / Replace all, and a `Go to line N` row with a snippet of the current match.
- Notice bars sit below the tabs for pending closes or files changed on disk. The footer is 24px high with line/char counts, line ending, `Unsaved`, `Saving…`, `Read-only`, `SSH`, `± N` changes, `Wrap`, and `Pin`/`Unpin`.
- With no file open the body says **No file open** with an **Open file…** button. Loading shows `Loading…`; unreadable/binary files show an error in the body.

## How it behaves

- Open the pane with the palette entry **Editor: Open Editor Pane** (`tab.new` with `mod: "editor-nv1"`, `props: { slot: "main" }`) or the optional global `alt-shift-e`. `Ctrl+O` or `＋` opens Herdr's native multi-file picker and adds the chosen files as tabs. Files can also be opened by props `{ file, on?, line?, select? }` (used by `search-nv1` and `editor-links-nv1`).
- Tabs are stored in memory with one `EditorState` per file. Click a tab to switch, right-click a tab for a menu with **Copy Path** and **Copy Relative Path**, click `×` to close; a pane opened with no files stays open. **Copy Relative Path** appears only when the file is on the active space's machine and under its folder (the folder Files falls back to); it copies the path from that folder. Closing a modified tab shows a notice with **Cancel / Discard / Save**; closing a pinned tab is refused with a toast until it is unpinned.
- Typing edits the draft; a dot appears on the tab and `Unsaved` in the footer. `Ctrl+S` calls `writeTextFile` (or the remote shell writer when `on` is set) with the last-read base as the expected value. A refused save reads the disk again and shows **Load the file** / **Keep my text**; a file changed externally while clean is reloaded automatically (poll every 4 s while the window is visible). Files larger than 400,000 characters or non-UTF-8 remote text open read-only.
- Drafts and open tabs are saved in localStorage (per mod+props bucket) and restored on reopening; tabs, wrap and pin state come back. Closing the pane stores them first.
- Find (`Ctrl+F`) searches the active text with match case and regular expression toggles; Enter / Shift+Enter or `Ctrl+G` / `Ctrl+Shift+G` step through matches, and the `Go to line N` row shows the current match's line: click it or press `Ctrl+Enter` to put the keyboard in the text at the match. Replace (`Ctrl+Alt+F` or the replace row opened via its arrow button) replaces one or all matches; Replace all is a single undo step. `Esc` closes the find bar.
- Markdown files open in **Preview** by default; `Code` switches to the editable source and `Ctrl+Shift+V` toggles between them. Preview renders the current draft with Herdr's native Markdown view and is scrollable/selectable; leaving Preview focuses the text. Formatted buttons wrap selections/insert Markdown for bold, italic, strike, inline code, links, bullet/numbered/task lists; Enter continues a list item. Line commands move lines (`Alt+Up/Down`), duplicate (`Ctrl+Shift+D`) and comment/uncomment (`Ctrl+/`). `Ctrl+D` selects the word under the cursor; pressing it again moves the single selection to the next place that word is found, wrapping around — it does not add cursors.
- A tracked file is compared against its blob at `HEAD` (`git rev-parse HEAD:./name` + `git cat-file blob`); the diff is computed from the draft, so unsaved edits show too. Clicking a mark, `± N`, `Alt+F3` or `Alt+Shift+F3` selects the change and brings it into view; `change()` leaves Preview first. Untracked files show `not tracked in git` and no marks.
- `Wrap` toggles soft wrap per file; `Pin` protects a tab from closing and hides its close ×. The pane's header name follows the active file (or `Editor`).
- The pane accepts external requests in `shared("editor-nv1.open")` with `{ pane?, tab?, path, on?, line?, select?, at }`: a request is taken by the matching pane/tab, cleared, and opens the file at the line/column.

## Built from

- **One mod**, `mods/editor-nv1/`:
  - `mod.json` — `place: "none"`, title `Editor`, `focusable: true`, palette entries **Editor: Open Editor Pane** (`tab.new` with `mod: "editor-nv1"`, `props: { slot: "main" }`) and **Editor: Toggle Preview** (`editor-nv1.preview`).
  - `main.js` — view, tabs, drafts, save/watch, find/replace, Markdown preview, commands and render.
  - `text.js` — tab labels, indentation inference, find/replace ranges, line/Markdown transforms and comment styles.
  - `changes.js` — line diff against the committed text, mark ranges and descriptions (LCS with a one-block fallback for large files).
  - `remote-save.js` — reads the remote base through `sh`, writes chunks to a temp file, then copies over the target.
  - `input-keys.js` — installs `mod:editor-nv1 > Input` bindings with `cx.bind_keys` and watches `keys()` for changes.
- **Herdr APIs:** `EditorState`/`Editor`, `InputState`/`Input`, `TextView.markdown`, `readTextFile`, `writeTextFile`, `exec`, `run`, `theme`, `settings`, `props`, `shared`, `setShared`, `nextCommand`, `notify`, `checking`, `panes`, `spaces`, `pickFiles`, `openOverlay`, `closeOverlay`, `window`, `localStorage`; the menu overlay copies with `Context.write_to_clipboard`.
- **Commands / processes:** `tab.new`, `pane.rename`, `git rev-parse`, `git cat-file`, `sh` via `exec` for remote writes; `picker` is Herdr's native `pickFiles`. Nothing is installed or fetched from the network.
- **Keys snippet (`keys.json`):**

  ```json
  {
    "global": { "alt-shift-e": { "command": "tab.new", "args": { "mod": "editor-nv1", "props": { "slot": "main" } } } },
    "mod:editor-nv1": {
      "ctrl-s": "editor-nv1.save", "ctrl-o": "editor-nv1.open",
      "ctrl-f": "editor-nv1.find", "ctrl-alt-f": "editor-nv1.replace",
      "ctrl-g": "editor-nv1.find-next", "ctrl-shift-g": "editor-nv1.find-prev",
      "ctrl-d": "editor-nv1.next-same", "ctrl-w": "editor-nv1.close", "escape": "editor-nv1.escape",
      "alt-up": "editor-nv1.line-up", "alt-down": "editor-nv1.line-down",
      "ctrl-shift-d": "editor-nv1.duplicate", "ctrl-/": "editor-nv1.comment",
      "ctrl-shift-v": "editor-nv1.preview", "alt-f3": "editor-nv1.next-change",
      "alt-shift-f3": "editor-nv1.prev-change"
    },
    "mod:editor-nv1 > Input": {
      "ctrl-s": "editor-nv1.save", "ctrl-w": "editor-nv1.close",
      "ctrl-shift-v": "editor-nv1.preview", "ctrl-f": "editor-nv1.find",
      "ctrl-alt-f": "editor-nv1.replace", "ctrl-g": "editor-nv1.find-next",
      "ctrl-shift-g": "editor-nv1.find-prev", "escape": "editor-nv1.escape"
    }
  }
  ```

  Merge the sections into your own `keys.json`; `mod:editor-nv1 > Input` is installed by `input-keys.js` because Herdr's key sections do not attach that context by themselves.

### What each key does

In keys.json spelling, `ctrl-*` is Control on every platform. Herdr's `cmd-*` is the platform key (`platform`: Super on Linux/Windows, Cmd on macOS), so on macOS rebind these `ctrl-*` shortcuts to `cmd-*` if you prefer Cmd.

| Key | Action | What it does |
| --- | --- | --- |
| `alt-shift-e` | `global` | Opens a new Editor tab (`tab.new` with `slot: "main"`). |
| `ctrl-o` | `editor-nv1.open` | Opens Herdr's file picker and adds the chosen files as tabs. |
| `ctrl-s` | `editor-nv1.save` | Saves the active draft to disk, or through the remote shell when `on` is set. |
| `ctrl-w` | `editor-nv1.close` | Closes the active tab; a dirty tab shows the Cancel / Discard / Save notice, a pinned tab is refused. |
| `ctrl-f` | `editor-nv1.find` | Opens the find bar and focuses the query; a single-line selection preloads the query. |
| `ctrl-alt-f` | `editor-nv1.replace` | Opens the find bar with the Replace row shown. |
| `ctrl-g` | `editor-nv1.find-next` | Moves to the next match (or the first one after the cursor). |
| `ctrl-shift-g` | `editor-nv1.find-prev` | Moves to the previous match. |
| `ctrl-d` | `editor-nv1.next-same` | Selects the word under the cursor; pressed again moves the single selection to the next occurrence, wrapping around (no added cursors). |
| `alt-up` | `editor-nv1.line-up` | Moves the selected lines up one line. |
| `alt-down` | `editor-nv1.line-down` | Moves the selected lines down one line. |
| `ctrl-shift-d` | `editor-nv1.duplicate` | Duplicates the selected lines. |
| `ctrl-/` | `editor-nv1.comment` | Comments or uncomments the selected lines using the file type's comment style. |
| `ctrl-shift-v` | `editor-nv1.preview` | Toggles a Markdown file between source and rendered Preview. |
| `alt-f3` | `editor-nv1.next-change` | Selects and reveals the next change against `HEAD` (leaves Preview first). |
| `alt-shift-f3` | `editor-nv1.prev-change` | Selects and reveals the previous change against `HEAD`. |
| `escape` | `editor-nv1.escape` | Closes the find bar if open, otherwise cancels a pending close notice. |

`mod:editor-nv1 > Input` re-applies `ctrl-s`, `ctrl-w`, `ctrl-shift-v`, `ctrl-f`, `ctrl-alt-f`, `ctrl-g`, `ctrl-shift-g` and `escape` while a find/replace field has the keyboard, so typing there does not swallow those shortcuts. Inside the fields, Enter steps to the next match in the query (Shift+Enter to the previous), Enter in the replace field replaces one match, and `Ctrl+Enter` (secondary submit) jumps to the current match's line and puts the keyboard in the text.

## Watch out

- Text only: binary files are rejected; images, PDF, CSV, Office and HTML previews are not implemented. Markdown inline relative images are not resolved by `TextView.markdown` either.
- Only whole small files are edited; >400 KB is read-only. The remote writer requires `sh` on the target machine; the save base is compared by reading it back.
- Drafts are kept in the copy's localStorage bucket (mod + props). Two panes opened with identical props share that bucket; opening through `tab.new` with a `slot` keeps them distinct per slot.
- The **change strip** compares against `HEAD` only: untracked/new files have no baseline, and staging changes doesn't change the comparison. A tracked file with no committed version (e.g. unborn branch) has no strip.
- The built-in editor does the text editing, undo, its own multi-cursor and folding; this mod supplies commands and state around it. `EditorState` exposes a single selection, so the mod's commands never add cursors. `Ctrl+S` / `Ctrl+F` etc. are commands from keys.json; use the palette entries if you don't merge the snippet.
- On Linux/Windows, keys.json `cmd-*` is the platform key (Super), not Ctrl; the snippet uses `ctrl-*` deliberately. Stats, draft persistence, change-strip diff and Find refresh are debounced after typing stops so the editor stays responsive.
- `editor-nv1.open` is also used by `editor-links-nv1` (separate gallery mod) to reuse one editor per Herdr tab. Requests are addressed by `pane` or `tab`.
- The Files mod's current folder is not exposed to other mods; **Copy Relative Path** uses the active space's folder and machine as the confirmation, and the option is omitted when the tab is on another machine or outside that folder. On Unix, use **Copy Path** for paths containing `..` because a symbolic link can change which folder it reaches.
- `Ctrl+D` moves one selection between occurrences of the word; Herdr's `EditorState` has no multi-cursor, so it never adds cursors.
- `gpui-kit.d.ts` and `jsconfig.json` are generated by Herdr in the live mod folder; not part of this repo.
- No `layouts/` file is needed; the pane is opened with `tab.new { mod: "editor-nv1" }` or split with `pane.split { mod: "editor-nv1" }`.

## Done when

- `herdr-app check mods/editor-nv1` passes.
- A new pane opens from the palette, `Ctrl+O` / `＋` adds files as tabs, and the badge/name/dirty dot/close confirm/pin behave as described.
- Typing marks the tab dirty; `Ctrl+S` saves (or reports the disk conflict); closing and reopening the pane restores tabs and drafts; a clean file edited outside reloads on the next poll.
- `Ctrl+F` and `Ctrl+Alt+F` open find and find-replace; `Ctrl+G` / `Ctrl+Shift+G` or Enter / Shift+Enter step matches; the Go-to-line row or `Ctrl+Enter` focuses the text at the match; Replace/Replace all update the draft and Replace all is one undo; `Ctrl+Shift+V` or `Code`/`Preview` switches Markdown between source and rendered view (`.md` starts in Preview).
- Formatting buttons, line move/duplicate/comment, list continuation and `Ctrl+D` (word under cursor, then next occurrence with a single selection) change the source or selection.
- Right-clicking a file tab shows **Copy Path** and (when the file is under the active space's folder on its machine) **Copy Relative Path**, each copying to the clipboard.
- With a committed file modified, `Code` shows the 12px change strip with coloured marks and the footer `± N`; clicking a mark / `± N` / `Alt+F3` / `Alt+Shift+F3` jumps to the change and leaves Preview. An untracked file shows `not tracked in git`.
- A remote file (`on` set) reads/saves through the shell path; a binary/large file is read-only or rejected.
