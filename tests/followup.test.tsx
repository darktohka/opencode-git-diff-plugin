/** @jsxImportSource @opentui/solid */
import { describe, expect, test } from "bun:test"
import { createTestRenderer } from "@opentui/core/testing"
import { TextareaRenderable } from "@opentui/core"
import { render } from "@opentui/solid"
import type { Route } from "@opencode/plugin/tui/context"
import type { Context } from "@opencode/plugin/tui/context"
import { createFollowUpPrompt, fillComposer, fillWhenMounted, openNewSession } from "../src/followup"
import type { Commit } from "../src/git"

const commit: Commit = {
  id: "0123456789abcdef0123456789abcdef01234567",
  short: "0123456",
  parents: ["fedcba9876543210fedcba9876543210fedcba98"],
  author: "Example Author",
  date: "2026-12-28T12:00:00Z",
  subject: "Fix parser & handle 'quoted' input",
}
const directory = "/tmp/repository with spaces"

async function composer(initial = "", sessionID?: string) {
  const setup = await createTestRenderer({ width: 100, height: 20 })
  let editor: TextareaRenderable | undefined
  let route: Route = sessionID ? { type: "session", sessionID } : { type: "home" }
  const context = {
    renderer: setup.renderer,
    ui: { router: { current: () => route } },
  } as unknown as Context
  await render(
    () => (
      <box id={sessionID ? "session-pane" : undefined} width="100%">
        <textarea ref={(value: TextareaRenderable) => (editor = value)} width="100%" />
      </box>
    ),
    setup.renderer,
  )
  setup.renderer.start()
  if (!editor) throw new Error("Composer was not mounted")
  editor.setText(initial)
  await setup.renderOnce()
  return { setup, editor, context, setRoute: (value: Route) => (route = value) }
}

describe("commit follow-up drafts", () => {
  test("includes the full commit, subject, repository, and an editable suffix", () => {
    const prompt = createFollowUpPrompt(commit, directory)
    expect(prompt).toBe(
      `Follow up on Git commit ${commit.id} (0123456) — Fix parser & handle 'quoted' input\n` +
        `Repository: ${directory}\n\n`,
    )
    expect(prompt.endsWith("\n\n")).toBeTrue()
  })

  test("appends to existing text without replacing the composer", async () => {
    const followUp = createFollowUpPrompt(commit, directory)
    const { setup, editor, context } = await composer("Existing draft")
    try {
      expect(fillComposer(context, followUp)).toBeTrue()
      expect(editor.plainText).toBe(`Existing draft\n\n${followUp}`)
      expect(setup.renderer.currentFocusedRenderable).toBe(editor)
    } finally {
      setup.renderer.destroy()
    }
  })

  test("waits for a delayed composer instead of clearing a route draft", async () => {
    const { setup, editor, context } = await composer()
    try {
      editor.visible = false
      editor.focusable = false
      const pending = fillWhenMounted(context, "FOLLOW_UP", { attempts: 20 })
      await Bun.sleep(30)
      editor.visible = true
      editor.focusable = true
      expect(await pending).toBeTrue()
      expect(editor.plainText).toBe("FOLLOW_UP")
    } finally {
      setup.renderer.destroy()
    }
  })

  test("does not insert into an editor when the destination route changes", async () => {
    const { setup, editor, context, setRoute } = await composer("", "ses_expected")
    try {
      setRoute({ type: "session", sessionID: "ses_other" })
      expect(fillComposer(context, "FOLLOW_UP", "ses_expected")).toBeFalse()
      expect(editor.plainText).toBe("")
    } finally {
      setup.renderer.destroy()
    }
  })

  test("creates an empty session at the repository root and never sends the prompt", async () => {
    const { setup, editor, context: host, setRoute } = await composer("", "ses_followup")
    try {
      const calls: string[] = []
      let createdInput: unknown
      let synced = ""
      const navigated: unknown[] = []
      const focused: string[] = []
      const context = {
        ...host,
        client: {
          session: {
            create: async (input: unknown) => {
              calls.push("create")
              createdInput = input
              return { id: "ses_followup" }
            },
            prompt: async () => calls.push("prompt"),
          },
        },
        data: { session: { sync: async (id: string) => (synced = id) } },
        ui: {
          ...host.ui,
          router: {
            ...host.ui.router,
            navigate: (route: Route) => {
              navigated.push(route)
              setRoute(route)
            },
          },
          tabs: { enabled: () => true, focus: (id: string) => focused.push(id) },
        },
      } as unknown as Context
      await openNewSession(context, directory, "FOLLOW_UP")
      expect(calls).toEqual(["create"])
      expect(createdInput).toEqual({ title: "Git commit follow-up", location: { directory } })
      expect(synced).toBe("ses_followup")
      expect(navigated).toEqual([{ type: "session", sessionID: "ses_followup" }])
      expect(focused).toEqual(["ses_followup"])
      expect(editor.plainText).toBe("FOLLOW_UP")
    } finally {
      setup.renderer.destroy()
    }
  })
})
