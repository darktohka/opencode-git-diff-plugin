/** @jsxImportSource @opentui/solid */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { PluginContextProvider } from "@opencode/plugin/tui"
import type { Context, KeymapLayer } from "@opencode/plugin/tui/context"
import { resolveThemeDocument } from "@opencode/theme/tui"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import { BoxRenderable, InputRenderable, ScrollBoxRenderable, type Renderable } from "@opentui/core"
import { render } from "@opentui/solid"
import themeDocument from "./opencode-theme.json" with { type: "json" }
import { git } from "../src/git"
import { GitDiffPage } from "../src/tui"

let repo = ""
let app: TestRendererSetup | undefined
let layers: KeymapLayer[] = []
const temporary: string[] = []

async function command(...args: string[]) {
  await git(args, { cwd: repo })
}

beforeEach(async () => {
  repo = await mkdtemp(path.join(tmpdir(), "opencode-gitdiff-ui-"))
  temporary.push(repo)
  await command("init", "-q")
  await command("config", "user.email", "gitdiff@example.com")
  await command("config", "user.name", "Git Diff Test")
  await writeFile(path.join(repo, "example.ts"), Array.from({ length: 80 }, (_, index) => `const line${index} = ${index}`).join("\n") + "\n")
  await command("add", ".")
  await command("commit", "-qm", "Initial example")
  await writeFile(
    path.join(repo, "example.ts"),
    Array.from({ length: 80 }, (_, index) => `const line${index} = ${[2, 30, 60].includes(index) ? index * 100 : index}`).join("\n") + "\nconst added = true\n",
  )
  await writeFile(path.join(repo, "ignored.lock"), "ignored\n")
  layers = []
})

afterEach(async () => {
  app?.renderer.destroy()
  app = undefined
  await Promise.all(temporary.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

async function mount(initialExclude = "") {
  app = await createTestRenderer({ width: 140, height: 40 })
  const setup = app
  const context = {
    renderer: setup.renderer,
    theme: resolveThemeDocument(themeDocument, "dark"),
    keymap: {
      layer(factory: () => KeymapLayer) {
        layers.push(factory())
      },
    },
  } as unknown as Context
  await render(
    () => (
      <PluginContextProvider value={context}>
        <GitDiffPage context={context} directory={repo} initialExclude={initialExclude} onClose={() => {}} />
      </PluginContextProvider>
    ),
    setup.renderer,
  )
  setup.renderer.start()
  return setup
}

describe("GitDiffPage", () => {
  test("renders commits, uncommitted changes, and patches", async () => {
    const setup = await mount()
    const frame = await setup.waitForFrame(
      (value) => value.includes("example.ts") && value.includes("Initial example"),
      { maxPasses: 100 },
    )
    expect(frame).toContain("Git Diff")
    expect(frame).toContain("COMMITS (2)")
    expect(frame).toContain("WORKTREE")
    expect(frame).toContain("HEAD → WORKTREE")
    expect(frame).toContain("example.ts")
    expect(frame).toContain("2 files · master · vs HEAD")
    expect(frame).toContain("const line2 = 200")
    expect(frame).toContain("Initial example")
    expect(layers.length).toBeGreaterThan(0)
  }, 15000)

  test("selects a commit with the keyboard and scrolls the patch viewport", async () => {
    const setup = await mount()
    await setup.waitForFrame((value) => value.includes("example.ts") && value.includes("Initial example"), { maxPasses: 100 })
    const commitCommand = layers.flatMap((layer) => layer.commands ?? []).find((command) => command.id === "gitdiff.next")
    expect(commitCommand).toBeDefined()
    await commitCommand!.run()
    const commitFrame = await setup.waitForFrame((value) => value.includes("Initial example") && !value.includes("HEAD → WORKTREE"), { maxPasses: 100 })
    expect(commitFrame).toContain("example.ts")
    expect(commitFrame).toContain("const line0 = 0")

    const diffCommand = layers.flatMap((layer) => layer.commands ?? []).find((command) => command.id === "gitdiff.focus_diff")
    await diffCommand!.run()
    const scrollboxes: ScrollBoxRenderable[] = []
    const visit = (node: Renderable): void => {
      if (node instanceof ScrollBoxRenderable) scrollboxes.push(node)
      for (const child of node.getChildren()) visit(child)
    }
    visit(setup.renderer.root)
    const patch = scrollboxes.at(-1)
    expect(patch).toBeDefined()
    if (!patch) throw new Error("Patch scrollbox was not mounted")
    expect(patch.scrollHeight).toBeGreaterThan(patch.viewport.height)
    patch.scrollTo(2)
    await setup.renderOnce()
    expect(patch.scrollTop).toBeGreaterThan(0)
    patch.scrollTo(patch.scrollHeight)
    await setup.renderOnce()
    expect(patch.scrollTop).toBeGreaterThan(2)
  }, 15000)

  test("Tab toggles only columns and returns from filter to the previous column", async () => {
    const setup = await mount()
    await setup.waitForFrame((value) => value.includes("example.ts") && value.includes("Initial example"), { maxPasses: 100 })
    const commands = layers.flatMap((layer) => layer.commands ?? [])
    const tab = commands.find((command) => command.id === "gitdiff.toggle_columns")
    const reverse = commands.find((command) => command.id === "gitdiff.toggle_columns_reverse")
    const history = commands.find((command) => command.id === "gitdiff.focus_history")
    const filterCommand = commands.find((command) => command.id === "gitdiff.filter")
    expect(tab?.bind).toBe("tab")
    expect(reverse?.bind).toBe("shift+tab")
    expect(filterCommand?.bind).toBe("ctrl+f")
    if (!tab || !reverse || !history || !filterCommand) throw new Error("Focus commands were not registered")

    const scrollboxes: ScrollBoxRenderable[] = []
    let filter: InputRenderable | undefined
    let filterPanel: BoxRenderable | undefined
    const visit = (node: Renderable): void => {
      if (node instanceof ScrollBoxRenderable) scrollboxes.push(node)
      if (node instanceof InputRenderable) filter = node
      if (node instanceof BoxRenderable && node.id === "gitdiff-filter-panel") filterPanel = node
      for (const child of node.getChildren()) visit(child)
    }
    visit(setup.renderer.root)
    const historyScroll = scrollboxes[0]
    const diffScroll = scrollboxes.at(-1)
    if (!historyScroll || !diffScroll || !filter || !filterPanel) throw new Error("Focus targets were not mounted")

    await history.run()
    expect(setup.renderer.currentFocusedRenderable).toBe(historyScroll)
    await tab.run()
    expect(setup.renderer.currentFocusedRenderable).toBe(diffScroll)
    await tab.run()
    expect(setup.renderer.currentFocusedRenderable).toBe(historyScroll)
    await reverse.run()
    expect(setup.renderer.currentFocusedRenderable).toBe(diffScroll)

    await filterCommand.run()
    expect(setup.renderer.currentFocusedRenderable).toBe(filter)
    await tab.run()
    expect(setup.renderer.currentFocusedRenderable).toBe(diffScroll)

    await history.run()
    await setup.renderOnce()
    await setup.mockMouse.click(filterPanel.x + 1, filterPanel.y)
    expect(setup.renderer.currentFocusedRenderable).toBe(filter)
    await tab.run()
    expect(setup.renderer.currentFocusedRenderable).toBe(historyScroll)
  }, 15000)

  test("applies a filename exclusion regex", async () => {
    const setup = await mount("\\.lock$")
    const frame = await setup.waitForFrame(
      (value) => value.includes("example.ts") && value.includes("1 file excluded"),
      { maxPasses: 100 },
    )
    expect(frame).toContain("example.ts")
    expect(frame).not.toContain("ignored.lock")
    expect(frame).toContain("1 file excluded")
  }, 15000)
})
