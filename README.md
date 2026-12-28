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
- Read-only Git operations: the plugin does not stage, commit, checkout, or modify repository files.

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

The tests create temporary Git repositories and cover root commits, staged/unstaged/untracked changes, renames in commits and the worktree, binary files, unusual filenames, three-row hunk context, regex filtering, and repository discovery. Rendered component tests mount the real two-column viewer, verify patch contents and exclusions, select commits, exercise the patch scroll viewport, and test keyboard and mouse focus behavior.

Tree-sitter highlighting can fall back to plain text in the headless test environment; diff colors and layout are still rendered.

## Project structure

- `src/git.ts` — safe Git subprocesses, NUL-delimited parsers, revision and patch loading.
- `src/tui.tsx` — OpenCode route, commands, status button, and OpenTUI viewer.
- `tests/` — real-repository integration tests and rendered viewer tests.
- `docs/screenshots/` — screenshots captured from real OpenCode TUI sessions with the Orbit Tasks example data.

Git is executed directly without a shell. The plugin is read-only.

## License

[MIT](LICENSE)
