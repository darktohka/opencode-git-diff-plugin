# Git Diff for OpenCode

A native OpenCode CLI plugin for reviewing Git history and working-tree changes without leaving the terminal.

Commits are listed on the left and their patches on the right. **Uncommitted changes vs HEAD** appears first when staged, unstaged, or untracked changes exist.

Built and tested with **OpenCode 2.6.7**.

## Screenshots

The screenshots below were captured from real OpenCode TUI sessions using a small example repository called **Orbit Tasks**. Its history contains three commits:

- `c4e2a84` — **Sort active tasks and find overdue work**
- `55c48a8` — **Improve task labels and show due dates**
- `dad71f3` — **Start Orbit task tracker**

The working tree also contains a staged edit to `src/format.ts`, an unstaged edit to `src/tasks.ts`, a new `src/report.ts`, and a generated `orbit.lock` file.

### Open from the status bar

Click **Diff** in OpenCode's bottom status bar, or run `/gitdiff` (alias: `/gd`).

![OpenCode status bar with the Git Diff button](docs/screenshots/01-home.png)

### Review uncommitted changes

The left column lists the worktree followed by commits. The right column shows only changed hunks and three neighboring context rows, with line numbers, syntax colors, and addition/removal highlighting.

![Uncommitted changes compared with HEAD](docs/screenshots/02-worktree.png)

### Exclude files with a regex

Press `Ctrl+F` or click the filter panel, enter a JavaScript regular expression, and press `Enter`. In this example, `\.lock$` hides `orbit.lock`; the header reports **1 file excluded**. The filter is saved in OpenCode's plugin storage.

![Regex filter excluding a lockfile](docs/screenshots/04-filtered.png)

### Inspect a commit in split view

Select a commit with the mouse, arrow keys, or `Ctrl+N` / `Ctrl+P`. Press `Ctrl+D` to switch between unified and side-by-side patches.

![Commit patch in split view](docs/screenshots/07-split.png)

## Features

- `/gitdiff` slash command, `/gd` alias, and command-palette entry.
- Clickable **Diff** button in the OpenCode prompt status bar.
- Two columns: commits on the left, changed files and patches on the right.
- **Uncommitted changes vs HEAD** first when staged, unstaged, or untracked changes exist.
- Commit diffs compare against the first parent; root commits compare against Git's empty tree.
- Regex exclusion filters for filenames, including both sides of renames.
- Changed hunks with three unchanged neighboring rows; distant unchanged rows are omitted.
- Added/removed/context colors, line numbers, syntax highlighting, and split/unified patches.
- Mouse wheel, scrollbars, arrow keys, Page Up/Down, Home, and End for natural scrolling.
- Binary-file and unmerged-path handling, refresh, and cancellation of stale Git operations.
- Persistent filters through OpenCode plugin storage.
- **Follow up** on a selected commit in the current conversation or a new session at the repository root.
- Read-only Git operations: the plugin does not stage, commit, checkout, or modify repository files. Follow-up session creation is explicit and never submits a prompt.

## Installation

Clone the repository into OpenCode's global plugin directory:

```sh
git clone git@github.com:darktohka/opencode-git-diff-plugin.git \
  ~/.config/opencode/plugins/gitdiff
```

Or download and extract the source archive into that directory. The installed directory must contain `package.json`, `src/tui.tsx`, and `src/git.ts`.

OpenCode discovers global plugins automatically. Run `/reload` in an existing OpenCode TUI, or start a new TUI.

No `bun install` is required in the installed plugin. OpenCode supplies `@opencode/plugin`, OpenTUI, and Solid at runtime. Dependencies are only needed for development and type checking.

## Usage

Open OpenCode inside a Git repository and run `/gitdiff`, or click **Diff** in the bottom status bar.

| Input | Action |
| --- | --- |
| Click a commit | Load its changes |
| **Follow up** button / `Ctrl+U` | Choose **This conversation**, **New session**, or **Cancel** for the selected commit |
| Mouse wheel / scrollbar | Scroll the column under the pointer |
| Arrow keys, Page Up/Down, Home/End | Scroll the focused changes viewport |
| `Ctrl+N` / `Ctrl+P` | Select next / previous commit |
| `Ctrl+H` / `Ctrl+L` | Focus commits / changes directly |
| `Tab` / `Shift+Tab` | Switch only between **Commits ↔ Diffs**. While the filter is focused, return to the column used before opening it. |
| Click the filter panel | Focus the exclusion regex input |
| `Ctrl+F` | Focus the exclusion regex input directly |
| `Enter` in filter | Validate and apply the filter, then return to the previous column |
| `Escape` in filter | Return to the previous column without closing the viewer |
| `Ctrl+D` | Toggle split/unified patch view |
| `Ctrl+R` | Refresh history and changes |
| `Ctrl+X` | Clear the exclusion filter |
| `Escape` outside filter | Return to the previous OpenCode route |

No files are excluded by default. Filtering matches the complete repository-relative pathname using JavaScript `RegExp` semantics and is applied before patches are loaded.

### Follow up on a commit

Select a commit and click **Follow up** (or press `Ctrl+U`). The dialog offers three choices:

- **This conversation** returns to the conversation that opened the viewer and pretypes the follow-up into its prompt.
- **New session** creates an empty session at the Git repository root and opens it with the follow-up already typed.
- **Cancel** (or `Escape`) closes only the dialog and leaves the selected commit and viewer unchanged.

The draft includes the full commit ID, short ID, subject, and repository folder, followed by a blank line where you can type your request. Existing text in the current conversation is preserved. **Neither choice sends the message.** Creating the empty new session does not submit it; review and edit the text in OpenCode, then press `Enter` yourself when ready.

Examples:

```regex
\.lock$                 # lockfiles
^dist/                  # top-level dist directory
\.(png|jpe?g|gif)$      # common image extensions
(^|/)generated/         # generated directories
(^|/)(node_modules|dist|build|coverage|\.git)(/|$)  # common generated paths
```

## Development

Requires [Bun](https://bun.sh/) and Git.

```sh
bun install
bun run test
bun run typecheck
```

The tests create temporary Git repositories and cover root commits, staged/unstaged/untracked changes, renames in commits and the worktree, binary files, unusual filenames, three-row hunk context, regex filtering, and repository discovery. Rendered component tests mount the real two-column viewer, verify patch contents and exclusions, select commits, exercise the patch scroll viewport, and test keyboard and mouse focus behavior. Follow-up tests cover the dialog choices, mouse button, cancellation, selected-commit data, delayed composer mounting, preservation of existing drafts, destination-route checks, and empty repository-root session creation without a prompt request.

Tree-sitter highlighting can fall back to plain text in the headless test environment; diff colors and layout are still rendered.

## Project structure

- `src/git.ts` — safe Git subprocesses, NUL-delimited parsers, revision and patch loading.
- `src/followup.ts` — commit prompt formatting, composer insertion, and empty-session creation.
- `src/tui.tsx` — OpenCode route, commands, status button, follow-up dialog, and OpenTUI viewer.
- `tests/` — real-repository integration tests and rendered viewer tests.
- `docs/screenshots/` — screenshots captured from real OpenCode TUI sessions with the Orbit Tasks example data.

Git is executed directly without a shell. Repository inspection is read-only; the only write action is the explicitly chosen creation of an empty follow-up session, which does not send its drafted message.

## License

[MIT](LICENSE)
