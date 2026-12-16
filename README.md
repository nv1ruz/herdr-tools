# Herdr Tools

Mods for the [Herdr](https://herdr.dev) desktop app, made for my own setup and shared here. Community mods aren't reviewed by Herdr: read each package's `RECIPE.md`, check what it runs and which keys it changes, and run `herdr-app check` before installing.

Gallery items live under `packages/`, one folder per item. A mod package follows the gallery layout:

```text
packages/
└── <mod>/
    ├── RECIPE.md       the brief another agent can build the mod from
    ├── preview.png     a screenshot of it
    ├── keys.json       optional: keybindings to merge into your own keys.json
    └── mods/
        └── <mod>/
            ├── mod.json
            ├── main.js
            └── ...     small local modules when needed
```

Mod packages have no `layouts/` folder: they are pieces added to an existing layout, not whole windows. When I add layouts later, they can live beside these as `packages/<layout>/` with `layouts/<name>.json`, `RECIPE.md` and `preview.png`. The `packages/` wrapper keeps mods and layouts separate while still letting the gallery index each package folder (as it does for other gallery repositories' `packages/...`).

## Tools

| Package | What it adds |
| --- | --- |
| [`packages/search-nv1/`](packages/search-nv1/) | Native file/content search overlay from the focused terminal's folder, with a syntax-coloured preview. |
| [`packages/editor-nv1/`](packages/editor-nv1/) | Editable text editor pane: tabs, drafts, save, find/replace, same-word jump, Markdown preview, git change strip, and Copy Path on tab right-click. |
| [`packages/editor-links-nv1/`](packages/editor-links-nv1/) | Ctrl/Cmd-click a file path in a terminal to open it in `editor-nv1` at that line. |
| [`packages/review-nv1/`](packages/review-nv1/) | Git review dialog/tab: VS Code-style commit graph (lanes, author, branch/tag pills; select a commit or the uncommitted changes to list its files), the diff of the selected file on the right (`alt-shift-r`). |

- `editor-links-nv1` requires `editor-nv1` (install both).
- `search-nv1` works alone and falls back to nvim; with `editor-nv1` installed, `Enter` opens a result in a right split and `Ctrl+Enter` in a new tab with the editor. An `Open` selector (`Pane`/`Tab`/`Nvim`) in the overlay header cycles the `Enter` action (shared `search.open`).
- `review-nv1` works alone and uses `editor-nv1` for `o` (open the selected file). It opens as a centered modal dialog; `t` moves it to a tab.

## Install

1. Copy the mod folder(s) into `~/.config/herdr-app/mods/` (creating any that don't exist yet):

   ```sh
   mkdir -p ~/.config/herdr-app/mods
   cp -r packages/search-nv1/mods/search-nv1 ~/.config/herdr-app/mods/
   cp -r packages/editor-nv1/mods/editor-nv1 ~/.config/herdr-app/mods/
   cp -r packages/editor-links-nv1/mods/editor-links-nv1 ~/.config/herdr-app/mods/
   cp -r packages/review-nv1/mods/review-nv1 ~/.config/herdr-app/mods/
   ```

2. If the package has a `keys.json`, merge its sections into `~/.config/herdr-app/keys.json`; don't replace the file. Keys live under `global`, `mod:editor-nv1`, and `mod:editor-nv1 > Input`; check `herdr-app status` / `keys.error` after saving.
3. Run `herdr-app check ~/.config/herdr-app/mods/<mod>` for each installed mod.
4. `editor-links-nv1` has no keys: Herdr adds it to the active personal layout's `link_handlers` automatically.
5. To uninstall, remove the mod folder from `~/.config/herdr-app/mods/` and delete its sections from `keys.json`.

## Adding a package

Create `packages/<name>/`, copy only its source files (`mod.json`, `main.js`, local modules) into its `mods/<name>/`, write `RECIPE.md` and `preview.png`, add an optional `keys.json` snippet, run `herdr-app check packages/<name>/mods/<name>`, update the table above, and add the repository topic `herdr-mod` on GitHub (or `herdr-layout` for layouts) so the gallery can list it. Don't commit generated `gpui-kit.d.ts` or `jsconfig.json` files.

## License

MIT — see [LICENSE](LICENSE).
