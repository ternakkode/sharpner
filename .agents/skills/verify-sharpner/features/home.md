# Workspace home

Status: verified 2026-12-29 on the change that removed sign-in (every step driven live).

A member opens the app and lands on the workspace home. The home shows the `Files`
heading and a grid of the workspace's files. The member can create a file, which
opens its canvas, and can search the grid by file name.

## Sub-features

- `home-open`: the app opens straight onto the workspace home, without a sign-in.
- `home-new-file`: `New file` asks for a name, creates the file, and opens its canvas.
- `home-grid`: the grid shows each file as an `Open <file name>` link.
- `home-search`: `Search by file name or project name` filters the grid; `Clear search` resets it.

## How to get to it (user POV)

- Open `/`.
- In an open file, select `All files` in the `File and pages` navigation.
- Select the `Sharpner home` mark in the home header.

## Driving it with verify.mjs

Preconditions:

- The instance is launched and Doctor has no `FAIL` row.

- **Open the home.** Run `node $V open /`, then `node $V ab wait --text "Start with
  a file"`. The header shows the workspace name `Designs`.
- **See the empty home.** Run `node $V capture home empty`. The ARIA snapshot has
  `heading "Files"`, `button "New file"` and `heading "Start with a file"`.
- **Open the New file dialog.** Run `node $V ab find role button click --name "New
  file" --exact`. A dialog named `New file` opens with the textbox `File name`.
- **Create the file.** Run `node $V ab find label "File name" fill "Verify home
  file"`, then `node $V ab find role button click --name "Create file"`, then
  `node $V ab wait --url "**/f/**"`. The canvas opens and shows `This page is empty`.
- **Return home.** Run `node $V ab find role link click --name "All files"`, then
  `node $V ab wait --fn 'document.querySelector("h1")?.textContent === "Files"'`.
  The grid has `link "Open Verify home file"`.
- **Search with no match.** Run `node $V ab find label "Search by file name
  or project name" fill "nothing-matches"`. The heading `No files match` appears.
- **Clear the search.** Run `node $V ab find role button click --name "Clear
  search"`. The `Open Verify home file` link returns.
- **Second view.** Run `node $V mcp get_app_state`. The response lists `Verify home
  file` under `workspaces[0].files`.
- **Proof.** Run `node $V capture home grid`. The screenshot shows the file card.

## Gotchas

- The workspace is empty at the start of every run, because app data is local to
  the run. Create a file before you check the grid.
- `--name "New file"` without `--exact` can also match the empty state's second
  `New file` button. Both open the same dialog.
