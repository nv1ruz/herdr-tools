# Search

A native search overlay for Herdr: type a fuzzy file name or a content pattern, preview the result with syntax colours, and open it in an editor pane, an editor tab or nvim without leaving the keyboard.

![Search](preview.png)

## What you see

- A popup anchored near the top of the window, 1000px wide, offset 40px from the top, up to 85% of the window height. It uses the active theme's popover background and foreground text, 13px base type, 16px padding and 8px gaps.
- A header with the title **Search**, a segmented **Files** / **Content** control for the search type (shared border and background, active half filled and semibold), the **Hidden** and **Repo** toggle chips (the active one shows a leading `●`), the active search root path, a count/status on the right, an **Open** selector (`Open` label, current value `Pane`, `Tab` or `Nvim`, and a `⌄` chevron) and an **Esc** keycap with a 1px border.
- A 36px search field with a magnifying-glass icon and accent border.
- A 400px body with two matching panels: results on the left (`flex-1`) and a 420px preview on the right, both with `rounded 8`, a 1px border and the theme's background; a thin scroll thumb sits on the results panel's right edge when the list overflows. Result rows are 40px tall and two lines: the file name (with a small extension badge, type-coloured) over its folder, or the matching content line with a `:line` pill on the right over the clipped path (folder in `dim`, file name in `muted`). The selected row has an accent bar on the left and a raised background; hover on other rows uses the hover tone.
- The preview panel has a 34px header with the file badge, clipped relative path and an `L<line>` pill for content hits, then a scrollable snippet of the file with line numbers and light syntax colours. The matched line has an accent bar and hover tint, and matched text uses the accent colour; a snippet window shows `⋯ N lines above` / `⋯ more lines below` dim markers. Empty, loading and error states in the list and preview are centred with a title and a hint.

## How it behaves

- Opens from the command palette entry **Search files and content** (`mod.open` with `name: "search-nv1"`). The optional `keys.json` snippet binds `shift shift` globally to the same command.
- The search root is the focused terminal's live folder (`focused().cwd`, with the active space's folder as fallback when focus is on a mod pane). The **Repo** chip asks git for that folder's top level and searches from there instead; the chip is remembered in shared state. If the folder is not a git repository, a toast says so.
- **Files** runs `rg --files` (falling back to `fd`), filters the cached list with a case-insensitive subsequence fuzzy match in JavaScript, and ranks name matches over matches that only span folders. Up to 500 rows are kept for rendering; 50,000 files are scanned.
- **Content** runs `rg --json --no-messages --smart-case` and lists matching lines with their path and line number, up to 400 matches. Invalid regular expressions are shown in the list instead of crashing.
- **Hidden** is off by default and adds `--hidden` plus `--glob '!.git'` to `rg`/`fd` in both modes; its state is shared and remembered. Toggling either chip reloads the cached file list or reruns the content search immediately.
- Typing updates the active mode. **Tab** (bound as an overlay action in the `SearchNv1` key context so it wins over GPUI's focus traversal) or clicking the tabs switches modes while keeping the query. `↑`/`↓` and `Ctrl+P`/`Ctrl+N` move the selection; the mouse wheel scrolls and keeps the selection in view. `Esc` closes the overlay.
- `Enter` (or clicking a row) closes the overlay and obeys the **Open** selector preference stored in shared `search.open` (default `pane`): `pane` opens the file in a split to the right with `editor-nv1` (`pane.split` with `direction: "right"`, `mod: "editor-nv1"` and `{ file, on, line }`); `tab` opens a new Herdr tab with `editor-nv1` (`tab.new`); `nvim` runs `nvim +<line> -- <relative path>` in a split to the right in the search root folder. `Ctrl+Enter` closes the overlay and opens the file in a new Herdr tab using `editor-nv1`. If `editor-nv1` is not installed (its `mod.json` is absent from the app's `mods/` folder), `pane` and `tab` fall back to `nvim`: a split to the right for `pane`, a new tab for `tab`. Clicking the **Open** selector cycles `pane` → `tab` → `nvim` and remembers the choice.
- Clicking a row has the same effect as `Enter`. Clicking the preview or elsewhere in the overlay brings the keyboard back to the search field; typing after losing focus refocuses the field and inserts the character.
- The preview uses `sed` to read 140 lines for a file or a window around the matching line for a content hit; lines are clipped to the panel width, tabs expand to two spaces, binary files and read errors are reported, and the finder highlights the matched text in the snippet.
- Remote terminals are supported: `exec` runs the searches, `git`, `sed` and preview reads on the terminal's machine (`on`), and paths are passed relative to that machine's root.

## Built from

- **One mod**, `mods/search-nv1/`: `mod.json` (`place: "none"`, title `Search`, popup overlay width 1000 / height 0.85 / offset 40 top, and the palette entry **Search files and content** that runs `mod.open { name: "search-nv1" }`) and `main.js`.
- **Herdr APIs:** `focused`, `panes`, `spaces`, `exec`, `run`, `theme`, `settings`, `props`, `closeOverlay`, `shared`, `setShared`, `notify`, `checking`, `readTextFile`, `appHome`. GPUI elements come from `gpui-kit` and `gpui-base` (`v_flex`, `h_flex`, `InputState`, `Input`).
- **Commands it runs:** `pane.split` (`direction: "right"`, `mod: "editor-nv1"`), `tab.new` with `mod: "editor-nv1"`, `terminal.open` (`argv: ["nvim", "+line", "--", relative]`, `folder`, `place: "right"` or `"tab"` for the fallback), and `app.palette`/`mod.open` when opened from outside.
- **Programs:** `rg` (required) and `fd` (fallback), `sed` for previews, `git` only for the Repo chip, and `nvim` for the `Enter` fallback. No HTML, CSS or web view is used.
- **Keys snippet (`keys.json`):**

  ```json
  { "global": { "shift shift": "mod.open:search-nv1" } }
  ```

  The palette entry works without any key; the two-stroke binding is the author's preference.

## Watch out

- `Enter` uses `editor-nv1` when installed and falls back to `nvim`, which must be on the machine's PATH; `editor-nv1` availability is checked by reading `<app home>/mods/editor-nv1/mod.json`. A `search.open` value other than `pane`, `tab` or `nvim` is treated as `pane`.
- Content search uses ripgrep regular expressions with smart-case; escaping is up to the query. An invalid regex shows its error in the results area.
- Results are capped (500 rendered files, 400 content matches, 50,000 scanned paths); the count/status shows the capped value. Previews read a bounded window, not the whole file.
- Hidden off matches `rg`'s default. Turning **Hidden** on adds dotfiles like `.github/`, but gitignored folders (for example this repo's `.squad/`) stay out because `rg` and `fd` still respect `.gitignore`.
- The syntax highlighter is intentionally small (comments, strings, numbers, keywords, functions, types, Markdown headings/code) and is not a parser.
- Images and binary files cannot be previewed here; content search respects `.gitignore` like `rg`.
- Keep the `mod.json` palette entry and `main.js` copied together: `main.js` expects `props().overlay` from `mod.open`.

## Done when

- `herdr-app check packages/search-nv1/mods/search-nv1` (or the installed `~/.config/herdr-app/mods/search-nv1`) passes.
- Opening Search from the palette (or the optional `shift shift` binding) shows the overlay in the focused terminal's folder and closes with Esc.
- **Files** filters as you type with matched letters highlighted; a long name is middle-clipped and its folder start-clipped.
- **Content** finds text (including accents) with `:line` pill rows, previews a window around the matching line and highlights the match; an invalid regex shows an error.
- **Tab** switches between Files and Content while keeping the query and the keyboard in the search field.
- **Hidden** changes the file/content results and survives reopening; **Repo** resolves the git root from a subfolder and shows a toast outside git.
- `Enter` opens the selected file in a split to the right with `editor-nv1` at the line (or `nvim` when `editor-nv1` is not installed); the **Open** selector cycles `Pane`/`Tab`/`Nvim` and survives reopening; `Ctrl+Enter` opens a new tab with `editor-nv1` at the file/line (or an `nvim` tab without it).
- Typing after clicking the preview goes back into the search field; the overlay closes cleanly and restores the underlying layout.
