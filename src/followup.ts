import { isEditBufferRenderable, type EditBufferRenderable, type Renderable } from "@opentui/core"
import type { Context, Route } from "@opencode/plugin/tui/context"
import type { Commit } from "./git"

export type FollowUpDestination = "current" | "new"

export function createFollowUpPrompt(commit: Commit, directory: string): string {
  return `Follow up on Git commit ${commit.id} (${commit.short}) — ${commit.subject}\nRepository: ${directory}\n\n`
}

function descendant(root: Renderable | null | undefined, id: string): Renderable | undefined {
  if (!root) return undefined
  if (root.id === id) return root
  for (const child of root.getChildren()) {
    const match = descendant(child, id)
    if (match) return match
  }
  return undefined
}

function editors(root: Renderable | null | undefined): EditBufferRenderable[] {
  if (!root) return []
  const found: EditBufferRenderable[] = []
  const visit = (node: Renderable) => {
    if (isEditBufferRenderable(node) && !node.isDestroyed && node.visible) found.push(node)
    for (const child of node.getChildren()) visit(child)
  }
  visit(root)
  return found
}

function destinationEditor(context: Context, sessionID?: string): EditBufferRenderable | undefined {
  const route: Route = context.ui.router.current()
  if (sessionID && (route.type !== "session" || route.sessionID !== sessionID)) return undefined
  if (!sessionID && route.type === "plugin") return undefined
  // Restrict session lookups to OpenCode's session pane, avoiding sidebars and plugin editors.
  const scope = sessionID ? descendant(context.renderer.root, "session-pane") : context.renderer.root
  const candidates = editors(scope).filter((editor) => editor.focusable)
  return sessionID ? candidates[0] : candidates.at(-1)
}

/** Insert into the mounted host composer, preserving its state and attachments. */
export function fillComposer(context: Context, prompt: string, sessionID?: string): boolean {
  const editor = destinationEditor(context, sessionID)
  if (!editor) return false
  const separator = editor.plainText && !editor.plainText.endsWith("\n\n") ? "\n\n" : ""
  editor.focus()
  editor.gotoBufferEnd()
  editor.insertText(separator + prompt)
  editor.gotoBufferEnd()
  return true
}

/** Wait for the destination route and dialog close to produce a usable host composer. */
export async function fillWhenMounted(
  context: Context,
  prompt: string,
  options: { sessionID?: string; attempts?: number } = {},
): Promise<boolean> {
  const attempts = options.attempts ?? 120
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (fillComposer(context, prompt, options.sessionID)) return true
    await new Promise<void>((resolve) => setTimeout(resolve, 25))
  }
  return false
}

/** Create only the empty session. The follow-up remains an unsent composer draft. */
export async function openNewSession(context: Context, directory: string, prompt: string): Promise<void> {
  const session = await context.client.session.create({
    title: "Git commit follow-up",
    location: { directory },
  })
  await context.data.session.sync(session.id)
  context.ui.router.navigate({ type: "session", sessionID: session.id })
  if (context.ui.tabs.enabled()) context.ui.tabs.focus(session.id)
  if (!(await fillWhenMounted(context, prompt, { sessionID: session.id }))) {
    throw new Error("The new session opened, but its prompt was not available for the follow-up draft")
  }
}
