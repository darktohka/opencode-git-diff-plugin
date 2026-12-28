/** @jsxImportSource @opentui/solid */
import { Plugin, usePlugin } from "@opencode/plugin/tui"
import type { Context, Route } from "@opencode/plugin/tui/context"
import type { ColorInput, NativeResourceOwner, ThemeTokenStyle } from "@opentui/core"
import {
  MouseButton,
  SyntaxStyle,
  TextAttributes,
  type BoxRenderable,
  type InputRenderable,
  type MouseEvent,
  type ScrollBoxRenderable,
  type KeyEvent,
} from "@opentui/core"
import { batch, createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import {
  createFollowUpPrompt,
  fillWhenMounted,
  openNewSession,
  type FollowUpDestination,
} from "./followup"
import {
  compileExclude,
  DEFAULT_EXCLUDE,
  listRevisions,
  loadDiff,
  repositoryRoot,
  WORKING_ID,
  type DiffResult,
  type FilePatch,
  type Revision,
} from "./git"

const ROUTE = "gitdiff"
const FILETYPE: Record<string, string> = {
  c: "c", cc: "cpp", cpp: "cpp", cs: "c_sharp", css: "css", go: "go", h: "c", hpp: "cpp",
  html: "html", java: "java", js: "javascript", json: "json", jsonc: "json", jsx: "javascript",
  md: "markdown", mjs: "javascript", mts: "typescript", php: "php", py: "python", rb: "ruby",
  rs: "rust", sh: "bash", toml: "toml", ts: "typescript", tsx: "typescript", xml: "xml",
  yaml: "yaml", yml: "yaml", zig: "zig",
}

function language(file: string): string | undefined {
  const name = file.split("/").pop() ?? file
  const extension = name.includes(".") ? name.split(".").pop()!.toLowerCase() : ""
  return FILETYPE[extension]
}

function statusLabel(file: FilePatch["file"], working: boolean): string {
  if (file.untracked) return "??"
  const labels = {
    added: "A", deleted: "D", modified: "M", renamed: "R", copied: "C",
    typechange: "T", unmerged: "U", unknown: "?",
  }
  const label = labels[file.status]
  if (!working) return label
  return file.staged ? `${label} ` : ` ${label}`
}

function createSyntax(theme: Context["theme"], owner: NativeResourceOwner): SyntaxStyle {
  const syntax = theme.syntax
  const markdown = theme.markdown
  const feedback = theme.text.feedback
  const rule = (
    scope: string[],
    foreground: ColorInput,
    style: ThemeTokenStyle["style"] = {},
  ): ThemeTokenStyle => ({ scope, style: { foreground, ...style } })
  const rules: ThemeTokenStyle[] = [
    rule(["default"], theme.text.base),
    rule(["comment", "comment.documentation"], syntax.comment, { italic: true }),
    rule(["string", "symbol", "character.special", "character"], syntax.string),
    rule(["number", "boolean", "constant", "float"], syntax.number),
    rule(["keyword.return", "keyword.conditional", "keyword.repeat", "keyword.coroutine"], syntax.keyword, { italic: true }),
    rule(["keyword.type"], syntax.type, { bold: true, italic: true }),
    rule(["keyword.function", "function.method"], syntax.function),
    rule(["keyword"], syntax.keyword, { italic: true }),
    rule(["keyword.import", "string.escape", "string.regexp", "tag.attribute", "keyword.export"], syntax.keyword),
    rule(["operator", "keyword.operator", "punctuation.delimiter", "keyword.conditional.ternary"], syntax.operator),
    rule(["variable", "variable.parameter", "function.method.call", "function.call", "property", "parameter", "field"], syntax.variable),
    rule(["variable.member", "function", "constructor"], syntax.function),
    rule(["type", "module", "class", "namespace"], syntax.type),
    rule(["type.definition"], syntax.type, { bold: true }),
    rule(["punctuation", "punctuation.bracket"], syntax.punctuation),
    rule(["variable.builtin", "type.builtin", "function.builtin", "module.builtin", "constant.builtin", "variable.super"], feedback.error.base),
    rule(["keyword.directive", "keyword.modifier", "keyword.exception"], syntax.keyword, { italic: true }),
    rule(["punctuation.special", "tag.delimiter"], syntax.operator),
    rule(["markup.heading", "markup.heading.1", "markup.heading.2", "markup.heading.3", "markup.heading.4", "markup.heading.5", "markup.heading.6"], markdown.heading, { bold: true }),
    rule(["markup.bold", "markup.strong"], markdown.strong, { bold: true }),
    rule(["markup.italic"], markdown.emphasis, { italic: true }),
    rule(["markup.list"], markdown.listItem),
    rule(["markup.quote"], markdown.blockQuote, { italic: true }),
    rule(["markup.raw", "markup.raw.block", "markup.raw.inline"], markdown.code),
    rule(["markup.link", "markup.link.url", "string.special", "string.special.url"], markdown.link, { underline: true }),
    rule(["markup.link.label", "label"], markdown.linkText, { underline: true }),
    rule(["attribute", "annotation"], feedback.warning.base),
    rule(["tag"], feedback.error.base),
    rule(["diff.plus"], theme.diff.text.added, { background: theme.diff.background.added }),
    rule(["diff.minus"], theme.diff.text.removed, { background: theme.diff.background.removed }),
    rule(["diff.delta"], theme.diff.text.context, { background: theme.diff.background.context }),
    rule(["error"], feedback.error.base, { bold: true }),
    rule(["warning"], feedback.warning.base, { bold: true }),
    rule(["info"], feedback.info.base),
  ]
  return SyntaxStyle.fromTheme(rules, owner)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sameRoute(route: Route): boolean {
  return route.type === "plugin" && route.name === ROUTE
}

function Button(props: {
  label: string
  onPress: () => void
  active?: boolean
  disabled?: boolean
}) {
  const context = usePlugin()
  const theme = context.theme
  const [hover, setHover] = createSignal(false)
  return (
    <box
      flexShrink={0}
      paddingLeft={1}
      paddingRight={1}
      backgroundColor={props.active ? theme.background.action.primary.base : hover() && !props.disabled ? theme.background.raised.high : theme.background.raised.base}
      onMouseOver={() => {
        if (props.disabled) return
        setHover(true)
        context.renderer.setMousePointer("pointer")
      }}
      onMouseOut={() => {
        setHover(false)
        context.renderer.setMousePointer("default")
      }}
      onMouseUp={(event: MouseEvent) => {
        if (event.button !== MouseButton.LEFT || props.disabled) return
        event.stopPropagation()
        event.preventDefault()
        props.onPress()
      }}
    >
      <text selectable={false} wrapMode="none" fg={props.disabled ? theme.text.faint : theme.text.base} attributes={props.active ? TextAttributes.BOLD : 0}>
        {props.label}
      </text>
    </box>
  )
}

function RevisionRow(props: { revision: Revision; selected: boolean; onSelect: () => void }) {
  const context = usePlugin()
  const theme = context.theme
  const [hover, setHover] = createSignal(false)
  const working = () => props.revision.kind === "working"
  return (
    <box
      padding={1}
      marginBottom={1}
      flexShrink={0}
      border={["left"]}
      borderStyle="heavy"
      borderColor={props.selected ? theme.text.action.primary.base : working() ? theme.diff.text.added : hover() ? theme.border.base : theme.background.raised.max}
      backgroundColor={props.selected ? theme.background.action.primary.base : hover() ? theme.background.raised.high : theme.background.raised.base}
      onMouseOver={() => {
        setHover(true)
        context.renderer.setMousePointer("pointer")
      }}
      onMouseOut={() => {
        setHover(false)
        context.renderer.setMousePointer("default")
      }}
      onMouseUp={(event: MouseEvent) => {
        if (event.button !== MouseButton.LEFT) return
        event.stopPropagation()
        event.preventDefault()
        props.onSelect()
      }}
    >
      <box flexDirection="row" gap={1} flexShrink={0}>
        <text selectable={false} wrapMode="none" flexShrink={0} fg={working() ? theme.diff.text.added : props.selected ? theme.text.base : theme.text.muted} attributes={TextAttributes.BOLD}>
          {working() ? "● WORKTREE" : props.revision.commit?.short}
        </text>
        <Show when={working()}>
          <text selectable={false} wrapMode="none" fg={theme.text.faint}>vs HEAD</text>
        </Show>
      </box>
      <text selectable={false} wrapMode="word" fg={props.selected ? theme.text.base : theme.text.muted} attributes={props.selected ? TextAttributes.BOLD : 0}>
        {props.revision.title}
      </text>
      <text selectable={false} wrapMode="word" fg={theme.text.faint}>{props.revision.detail}</text>
    </box>
  )
}

function Patch(props: { entry: FilePatch; view: "split" | "unified"; syntax?: SyntaxStyle; working: boolean }) {
  const context = usePlugin()
  const theme = context.theme
  const file = () => props.entry.file
  return (
    <box flexShrink={0} marginBottom={1} border={["top"]} borderColor={theme.border.base}>
      <box flexDirection="row" gap={1} padding={1} backgroundColor={theme.background.raised.base} flexShrink={0}>
        <text selectable={false} wrapMode="none" flexShrink={0} fg={theme.text.action.primary.base} attributes={TextAttributes.BOLD}>
          {statusLabel(file(), props.working)}
        </text>
        <text selectable wrapMode="none" truncate flexGrow={1} minWidth={0} fg={theme.text.base} attributes={TextAttributes.BOLD}>
          {file().oldPath ? `${file().oldPath} → ${file().path}` : file().path}
        </text>
        <Show when={file().additions !== null}>
          <text selectable={false} wrapMode="none" flexShrink={0} fg={theme.diff.text.added}>+{file().additions}</text>
        </Show>
        <Show when={file().deletions !== null}>
          <text selectable={false} wrapMode="none" flexShrink={0} fg={theme.diff.text.removed}>−{file().deletions}</text>
        </Show>
      </box>
      <Show
        when={props.entry.patch && !props.entry.binary && props.syntax}
        fallback={<box padding={1} flexShrink={0}><text fg={theme.text.muted} wrapMode="word">{props.entry.message ?? "No textual diff is available."}</text></box>}
      >
        <diff
          diff={props.entry.patch}
          view={file().status === "modified" || file().status === "renamed" ? props.view : "unified"}
          syncScroll={true}
          filetype={language(file().path)}
          syntaxStyle={props.syntax}
          showLineNumbers={true}
          width="100%"
          wrapMode="word"
          fg={theme.text.base}
          addedBg={theme.diff.background.added}
          removedBg={theme.diff.background.removed}
          contextBg={theme.diff.background.context}
          addedSignColor={theme.diff.highlight.added}
          removedSignColor={theme.diff.highlight.removed}
          lineNumberFg={theme.diff.lineNumber.text}
          lineNumberBg={theme.diff.background.context}
          addedLineNumberBg={theme.diff.lineNumber.background.added}
          removedLineNumberBg={theme.diff.lineNumber.background.removed}
        />
      </Show>
    </box>
  )
}

export function GitDiffPage(props: {
  context: Context
  directory: string
  initialExclude: string
  onClose: () => void
  onExcludeChange?: (value: string) => void
  canFollowUpCurrent: boolean
  onFollowUp?: (destination: FollowUpDestination, commit: NonNullable<Revision["commit"]>, directory: string) => void | Promise<void>
}) {
  const context = props.context
  const theme = context.theme
  const [root, setRoot] = createSignal(props.directory)
  const [revisions, setRevisions] = createSignal<readonly Revision[]>([])
  const [selectedID, setSelectedID] = createSignal(WORKING_ID)
  const [loadingHistory, setLoadingHistory] = createSignal(true)
  const [historyError, setHistoryError] = createSignal("")
  const [draftExclude, setDraftExclude] = createSignal(props.initialExclude)
  const [appliedExclude, setAppliedExclude] = createSignal(props.initialExclude)
  const [regexError, setRegexError] = createSignal("")
  const [result, setResult] = createSignal<DiffResult>()
  const [loadingDiff, setLoadingDiff] = createSignal(false)
  const [diffError, setDiffError] = createSignal("")
  const [view, setView] = createSignal<"split" | "unified">("unified")
  const [refreshIndex, setRefreshIndex] = createSignal(0)
  const [filterFocused, setFilterFocused] = createSignal(false)
  const [followUpOpen, setFollowUpOpen] = createSignal(false)
  let historyController: AbortController | undefined
  let diffController: AbortController | undefined
  let historyScroll: ScrollBoxRenderable | undefined
  let diffScroll: ScrollBoxRenderable | undefined
  let filterInput: InputRenderable | undefined
  let previousColumn: "history" | "diff" = "diff"
  const revisionNodes = new Map<string, BoxRenderable>()
  const [syntax, setSyntax] = createSignal<SyntaxStyle>()
  let loadVersion = 0
  let diffVersion = 0

  const selected = createMemo(() => revisions().find((revision) => revision.id === selectedID()) ?? revisions()[0])
  const filterSummary = createMemo(() => {
    if (!appliedExclude()) return "No exclusions"
    const count = result()?.excludedFiles
    return count === undefined ? "Regex exclusion active" : `${count} file${count === 1 ? "" : "s"} excluded`
  })

  const loadHistory = async (preferred?: string) => {
    const version = ++loadVersion
    historyController?.abort()
    const controller = new AbortController()
    historyController = controller
    setLoadingHistory(true)
    setHistoryError("")
    try {
      const directory = await repositoryRoot(props.directory, controller.signal)
      const items = await listRevisions(directory, { limit: 200, signal: controller.signal })
      if (version !== loadVersion) return
      batch(() => {
        setRoot(directory)
        setRevisions(items)
        setSelectedID(items.find((revision) => revision.id === preferred)?.id ?? items[0]?.id ?? "")
        setLoadingHistory(false)
      })
    } catch (error) {
      if (controller.signal.aborted || version !== loadVersion) return
      batch(() => {
        setHistoryError(errorMessage(error))
        setRevisions([])
        setLoadingHistory(false)
      })
    }
  }

  const choose = (revision: Revision) => {
    if (selectedID() === revision.id && result()) return
    setSelectedID(revision.id)
    setResult(undefined)
    setDiffError("")
    diffScroll?.scrollTo(0)
  }

  const applyFilter = () => {
    try {
      compileExclude(draftExclude())
      batch(() => {
        setRegexError("")
        setAppliedExclude(draftExclude())
        setRefreshIndex((value) => value + 1)
      })
      props.onExcludeChange?.(draftExclude())
      leaveFilter()
    } catch (error) {
      setRegexError(errorMessage(error))
    }
  }

  const clearFilter = () => {
    batch(() => {
      setDraftExclude("")
      setRegexError("")
      setAppliedExclude("")
      setRefreshIndex((value) => value + 1)
    })
    props.onExcludeChange?.("")
  }

  const refresh = () => {
    void loadHistory(selected()?.id)
    setRefreshIndex((value) => value + 1)
  }

  const followUp = async () => {
    const revision = selected()
    if (!revision?.commit || followUpOpen()) return
    setFollowUpOpen(true)
    try {
      const destination = await context.ui.dialog.select<FollowUpDestination | "cancel">({
        title: `Follow up on ${revision.commit.short}`,
        placeholder: "Choose where to write your follow-up",
        options: [
          {
            title: "This conversation",
            value: "current",
            description: props.canFollowUpCurrent
              ? "Return to the current conversation and pretype the follow-up"
              : "Open the viewer from a conversation to use this option",
            disabled: !props.canFollowUpCurrent,
          },
          {
            title: "New session",
            value: "new",
            description: `Open a new session at ${root()}`,
          },
          {
            title: "Cancel",
            value: "cancel",
            description: "Close this dialog and keep viewing commits",
          },
        ],
        actions: [
          {
            bind: "escape",
            title: "Cancel",
            side: "right",
            selection: "none",
            onTrigger: () => context.ui.dialog.clear(),
          },
        ],
      })
      if (destination !== "current" && destination !== "new") return
      await props.onFollowUp?.(destination, revision.commit, root())
    } catch (error) {
      context.ui.toast.show({ message: `Could not follow up: ${errorMessage(error)}`, variant: "error" })
    } finally {
      setFollowUpOpen(false)
    }
  }

  createEffect(() => {
    const revision = selected()
    const pattern = appliedExclude()
    void refreshIndex()
    diffController?.abort()
    if (!revision) {
      setResult(undefined)
      setLoadingDiff(false)
      return
    }
    const version = ++diffVersion
    const controller = new AbortController()
    diffController = controller
    setLoadingDiff(true)
    setDiffError("")
    setResult(undefined)
    void loadDiff(root(), revision, pattern, controller.signal)
      .then((value) => {
        if (version !== diffVersion || controller.signal.aborted) return
        batch(() => {
          setResult(value)
          setLoadingDiff(false)
        })
        diffScroll?.scrollTo(0)
      })
      .catch((error) => {
        if (version !== diffVersion || controller.signal.aborted) return
        batch(() => {
          setDiffError(errorMessage(error))
          setLoadingDiff(false)
        })
      })
  })

  onMount(() => {
    const style = createSyntax(theme, context.renderer.nativeScene)
    setSyntax(style)
    diffScroll?.focus()
    void loadHistory(WORKING_ID)
    const focusListener = () => {
      const focused = context.renderer.currentFocusedRenderable
      setFilterFocused(focused === filterInput)
      if (focused === historyScroll) previousColumn = "history"
      else if (focused === diffScroll) previousColumn = "diff"
    }
    context.renderer.on("focused_renderable", focusListener)
    onCleanup(() => {
      context.renderer.off("focused_renderable", focusListener)
      loadVersion++
      diffVersion++
      historyController?.abort()
      diffController?.abort()
      if (!context.renderer.isDestroyed) context.renderer.setMousePointer("default")
      if (context.renderer.isDestroyed) style.destroy()
      else void context.renderer.idle().then(() => {
        style.destroy()
      }).catch(() => {})
    })
  })

  createEffect(() => {
    const id = selectedID()
    void revisions()
    queueMicrotask(() => {
      const node = revisionNodes.get(id)
      if (node && !node.isDestroyed && historyScroll && !historyScroll.isDestroyed) {
        historyScroll.scrollChildIntoView(node, { align: "nearest" })
      }
    })
  })

  const moveSelection = (delta: number) => {
    const items = revisions()
    if (!items.length) return
    const current = Math.max(0, items.findIndex((revision) => revision.id === selected()?.id))
    choose(items[Math.max(0, Math.min(items.length - 1, current + delta))])
  }

  type FocusArea = "history" | "diff" | "filter"
  const focusArea = (area: FocusArea) => {
    const focused = context.renderer.currentFocusedRenderable
    if (focused === historyScroll) previousColumn = "history"
    else if (focused === diffScroll) previousColumn = "diff"
    if (area === "filter") filterInput?.focus()
    else if (area === "history") historyScroll?.focus()
    else diffScroll?.focus()
  }
  const leaveFilter = () => focusArea(previousColumn)
  const toggleColumns = () => {
    const focused = context.renderer.currentFocusedRenderable
    if (focused === filterInput) return leaveFilter()
    focusArea(focused === historyScroll ? "diff" : "history")
  }

  context.keymap.layer(() => ({
    mode: "global",
    priority: 20,
    commands: [
      { id: "gitdiff.close", title: "Close Git diff", bind: "escape", enabled: () => !followUpOpen(), run: props.onClose },
      { id: "gitdiff.follow_up", title: "Follow up on selected commit", bind: "ctrl+u", enabled: () => !filterFocused() && !followUpOpen() && selected()?.kind === "commit", run: followUp },
      { id: "gitdiff.refresh", title: "Refresh Git history and changes", bind: "ctrl+r", enabled: () => !filterFocused() && !followUpOpen(), run: refresh },
      { id: "gitdiff.filter", title: "Edit filename exclusion regex", bind: "ctrl+f", enabled: () => !followUpOpen(), run: () => focusArea("filter") },
      { id: "gitdiff.clear_filter", title: "Clear filename exclusion regex", bind: "ctrl+x", enabled: () => !filterFocused() && !followUpOpen(), run: clearFilter },
      { id: "gitdiff.toggle_view", title: "Toggle split/unified patch", bind: "ctrl+d", enabled: () => !filterFocused() && !followUpOpen(), run: () => setView((value) => value === "split" ? "unified" : "split") },
      { id: "gitdiff.next", title: "Select next commit", bind: "ctrl+n", enabled: () => !filterFocused() && !followUpOpen(), run: () => moveSelection(1) },
      { id: "gitdiff.previous", title: "Select previous commit", bind: "ctrl+p", enabled: () => !filterFocused() && !followUpOpen(), run: () => moveSelection(-1) },
      { id: "gitdiff.focus_history", title: "Focus commit column", bind: "ctrl+h", enabled: () => !filterFocused() && !followUpOpen(), run: () => focusArea("history") },
      { id: "gitdiff.focus_diff", title: "Focus changes column", bind: "ctrl+l", enabled: () => !filterFocused() && !followUpOpen(), run: () => focusArea("diff") },
      {
        id: "gitdiff.toggle_columns",
        title: "Switch between commits and diffs; leave filter",
        bind: "tab",
        enabled: () => !followUpOpen(),
        run: toggleColumns,
      },
      {
        id: "gitdiff.toggle_columns_reverse",
        title: "Switch between diffs and commits; leave filter",
        bind: "shift+tab",
        enabled: () => !followUpOpen(),
        run: toggleColumns,
      },
    ],
  }))

  // Native ScrollBoxes retain arrow/page/wheel behavior. Only intercept navigation while the
  // commit list itself owns focus; the patch viewport keeps its natural keyboard scrolling.
  const historyKeys = (key: KeyEvent) => {
    if (filterFocused() || context.renderer.currentFocusedRenderable !== historyScroll) return
    if (key.name === "down" || key.name === "up") {
      moveSelection(key.name === "down" ? 1 : -1)
      key.preventDefault()
    } else if (key.name === "pagedown" || key.name === "pageup") {
      moveSelection(key.name === "pagedown" ? 10 : -10)
      key.preventDefault()
    }
  }

  return (
    <box width="100%" height="100%" flexDirection="column" backgroundColor={theme.background.base}>
      <box flexDirection="row" alignItems="center" gap={1} height={3} flexShrink={0} paddingLeft={1} paddingRight={1} backgroundColor={theme.background.raised.base} border={["bottom"]} borderColor={theme.border.base}>
        <text selectable={false} wrapMode="none" fg={theme.text.base} attributes={TextAttributes.BOLD}>Git Diff</text>
        <text selectable wrapMode="none" truncate flexGrow={1} minWidth={0} fg={theme.text.muted}>{root()}</text>
        <Button label="Refresh" onPress={refresh} />
        <Button label="Close" onPress={props.onClose} />
      </box>

      <box flexDirection="row" flexGrow={1} minHeight={0}>
        <box width={42} minWidth={25} maxWidth="40%" flexDirection="column" flexShrink={0} border={["right"]} borderColor={theme.border.base}>
          <box height={2} flexShrink={0} paddingLeft={1} paddingRight={1} justifyContent="center" backgroundColor={theme.background.raised.base}>
            <text selectable={false} wrapMode="none" fg={theme.text.base} attributes={TextAttributes.BOLD}>{`COMMITS${revisions().length ? ` (${revisions().length})` : ""}`}</text>
          </box>
          <Show when={!loadingHistory() && !historyError()} fallback={
            <box padding={2} flexShrink={0}>
              <text fg={historyError() ? theme.text.feedback.error.base : theme.text.muted} wrapMode="word">{historyError() || "Loading Git history…"}</text>
              <Show when={historyError()}><box marginTop={1}><Button label="Try again" onPress={() => void loadHistory()} /></box></Show>
            </box>
          }>
            <scrollbox
              ref={(element: ScrollBoxRenderable) => {
                historyScroll = element
                element.onKeyDown = historyKeys
              }}
              flexGrow={1}
              flexBasis={0}
              minHeight={0}
              focusedBorderColor={theme.text.action.primary.base}
              verticalScrollbarOptions={{ trackOptions: { foregroundColor: theme.scrollbar.base, backgroundColor: theme.background.raised.base } }}
            >
              <box padding={1} flexDirection="column">
                <For each={revisions()}>{(revision) => {
                  onCleanup(() => revisionNodes.delete(revision.id))
                  return (
                    <box ref={(element: BoxRenderable) => revisionNodes.set(revision.id, element)} flexShrink={0}>
                      <RevisionRow
                        revision={revision}
                        selected={selected()?.id === revision.id}
                        onSelect={() => {
                          choose(revision)
                          historyScroll?.focus()
                        }}
                      />
                    </box>
                  )
                }}</For>
                <Show when={revisions().length === 0}><text fg={theme.text.muted}>No commits found.</text></Show>
              </box>
            </scrollbox>
          </Show>
          <box
            id="gitdiff-filter-panel"
            minHeight={3}
            flexShrink={0}
            padding={1}
            backgroundColor={theme.background.raised.base}
            border={["top"]}
            borderColor={theme.border.base}
            onMouseDown={(event: MouseEvent) => {
              if (event.button !== MouseButton.LEFT) return
              event.preventDefault()
              event.stopPropagation()
              focusArea("filter")
            }}
            onMouseOver={() => context.renderer.setMousePointer("pointer")}
            onMouseOut={() => context.renderer.setMousePointer("default")}
          >
            <text selectable={false} wrapMode="none" fg={theme.text.muted}>Exclude files · Ctrl+F</text>
            <input
              ref={(element: InputRenderable) => (filterInput = element)}
              value={draftExclude()}
              onInput={setDraftExclude}
              onSubmit={applyFilter}
              onKeyDown={(event: KeyEvent) => {
                if (event.name === "tab") {
                  event.preventDefault()
                  event.stopPropagation()
                  toggleColumns()
                } else if (event.name === "escape") {
                  event.preventDefault()
                  event.stopPropagation()
                  leaveFilter()
                }
              }}
              placeholder="e.g. \.lock$|^(dist|coverage)/"
              width="100%"
              maxLength={500}
              textColor={theme.text.base}
              cursorColor={theme.text.action.primary.base}
              backgroundColor={theme.background.base}
              focusedBackgroundColor={theme.background.raised.high}
            />
          </box>
        </box>

        <box flexGrow={1} minWidth={0} flexDirection="column">
          <box minHeight={4} flexShrink={0} paddingLeft={1} paddingRight={1} paddingTop={1} backgroundColor={theme.background.raised.base} border={["bottom"]} borderColor={theme.border.base}>
            <text selectable={false} wrapMode="none" truncate fg={theme.text.base} attributes={TextAttributes.BOLD}>{selected()?.kind === "working" ? "HEAD → WORKTREE" : selected()?.title ?? "CHANGES"}</text>
            <text selectable={false} wrapMode="none" truncate fg={theme.text.muted}>{selected()?.detail ?? "Select a commit"}</text>
            <box flexDirection="row" gap={1} marginTop={1} flexShrink={0}>
              <Show when={selected()?.commit}>
                <Button label="Follow up" disabled={followUpOpen()} onPress={followUp} />
              </Show>
              <Button label="Apply filter" active={draftExclude() !== appliedExclude()} onPress={applyFilter} />
              <Button label="Clear" disabled={!draftExclude() && !appliedExclude()} onPress={clearFilter} />
              <Button label={view() === "split" ? "Split view" : "Unified view"} onPress={() => setView((value) => value === "split" ? "unified" : "split")} />
              <text selectable={false} wrapMode="none" truncate flexGrow={1} minWidth={0} fg={regexError() ? theme.text.feedback.error.base : theme.text.faint}>{regexError() || filterSummary()}</text>
            </box>
          </box>

          <scrollbox
            ref={(element: ScrollBoxRenderable) => (diffScroll = element)}
            flexGrow={1}
            flexBasis={0}
            minHeight={0}
            scrollX={true}
            scrollY={true}
            focusedBorderColor={theme.text.action.primary.base}
            verticalScrollbarOptions={{ trackOptions: { foregroundColor: theme.scrollbar.base, backgroundColor: theme.background.base } }}
            horizontalScrollbarOptions={{ trackOptions: { foregroundColor: theme.scrollbar.base, backgroundColor: theme.background.base } }}
          >
            <box padding={1} minWidth="100%" flexDirection="column">
              <Show when={loadingDiff()}><text fg={theme.text.muted}>Loading changes…</text></Show>
              <Show when={diffError()}>
                <box><text fg={theme.text.feedback.error.base} wrapMode="word">{diffError()}</text><box marginTop={1}><Button label="Retry" onPress={() => setRefreshIndex((value) => value + 1)} /></box></box>
              </Show>
              <Show when={!loadingDiff() && !diffError() && result()} keyed>
                {(value: DiffResult) => (
                  <Show when={value.files.length > 0} fallback={<text fg={theme.text.muted} wrapMode="word">{value.totalFiles > 0 ? "All changed files match the exclusion regex." : "No changes in this revision."}</text>}>
                    <For each={value.files}>{(entry) => <Patch entry={entry} view={view()} syntax={syntax()} working={selected()?.kind === "working"} />}</For>
                  </Show>
                )}
              </Show>
            </box>
          </scrollbox>
        </box>
      </box>

      <box minHeight={2} flexShrink={0} paddingLeft={1} paddingRight={1} flexDirection="row" backgroundColor={theme.background.raised.base} border={["top"]} borderColor={theme.border.base}>
        <text selectable={false} wrapMode="word" flexGrow={1} minWidth={0} fg={theme.text.muted}>
          Click commits/filter · wheel/arrows scroll · Ctrl+N/P commits · Ctrl+U follow up · Tab: commits ↔ diffs · Ctrl+F filter · Enter apply · Ctrl+D split · Ctrl+R refresh · Ctrl+X clear · Esc back
        </text>
      </box>
    </box>
  )
}

function Commands(props: { context: Context; open: () => void }) {
  props.context.keymap.layer(() => ({
    mode: "global",
    commands: [{
      id: "gitdiff.open",
      title: "Open Git commit diff viewer",
      description: "Browse commits and uncommitted changes with filename regex exclusions",
      group: "Git",
      palette: true,
      suggested: true,
      slash: { name: "gitdiff", aliases: ["gd"] },
      run: props.open,
    }],
  }))
  return null
}

function DiffButton(props: { context: Context; open: () => void }) {
  const context = props.context
  const [hover, setHover] = createSignal(false)
  return (
    <box
      flexShrink={0}
      paddingLeft={1}
      paddingRight={1}
      backgroundColor={hover() ? context.theme.background.raised.high : undefined}
      onMouseOver={() => {
        setHover(true)
        context.renderer.setMousePointer("pointer")
      }}
      onMouseOut={() => {
        setHover(false)
        context.renderer.setMousePointer("default")
      }}
      onMouseUp={(event: MouseEvent) => {
        if (event.button !== MouseButton.LEFT) return
        event.stopPropagation()
        event.preventDefault()
        props.open()
      }}
    >
      <text selectable={false} wrapMode="none" fg={hover() ? context.theme.text.base : context.theme.text.muted} attributes={TextAttributes.BOLD}>Diff</text>
    </box>
  )
}

export default Plugin.define({
  id: "opencode.gitdiff",
  setup(context) {
    const [settings, updateSettings] = context.storage.store("gitdiff", {
      initial: { exclude: DEFAULT_EXCLUDE, configured: false },
    })
    if (!settings.configured) {
      void updateSettings((draft) => {
        draft.exclude = DEFAULT_EXCLUDE
        draft.configured = true
      })
    }
    let previous: Route = { type: "home" }

    const open = () => {
      const current = context.ui.router.current()
      if (sameRoute(current)) return
      previous = { ...current }
      context.ui.dialog.clear()
      context.ui.router.navigate({
        type: "plugin",
        name: ROUTE,
        data: { directory: context.location?.directory ?? context.data.location.default().directory },
      })
    }
    const close = () => {
      context.ui.router.navigate(previous)
      previous = { type: "home" }
    }
    const followUp = async (destination: FollowUpDestination, commit: NonNullable<Revision["commit"]>, directory: string) => {
      const prompt = createFollowUpPrompt(commit, directory)
      if (destination === "new") {
        await openNewSession(context, directory, prompt)
        return
      }
      const origin = previous
      if (origin.type !== "session") throw new Error("Open Git Diff from a conversation to follow up in that conversation")
      context.ui.router.navigate(origin)
      if (!(await fillWhenMounted(context, prompt, { sessionID: origin.sessionID }))) {
        throw new Error("Returned to the conversation, but its prompt was not available for the follow-up draft")
      }
    }

    const unregisterRoute = context.ui.router.register({
      name: ROUTE,
      render: ({ data }) => (
        <GitDiffPage
          context={context}
          directory={typeof data?.directory === "string" ? data.directory : context.data.location.default().directory}
          initialExclude={settings.exclude}
          onClose={close}
          canFollowUpCurrent={previous.type === "session"}
          onFollowUp={followUp}
          onExcludeChange={(value) => {
            void updateSettings((draft) => {
              draft.exclude = value
              draft.configured = true
            }).catch((error: unknown) => {
              context.ui.toast.show({ message: `Could not save filter: ${errorMessage(error)}`, variant: "warning" })
            })
          }}
        />
      ),
    })
    const unregisterCommands = context.ui.slot({ append: "app", render: () => <Commands context={context} open={open} /> })
    const unregisterPromptButton = context.ui.slot({ append: "prompt.footer.status", render: () => <DiffButton context={context} open={open} /> })

    try {
      compileExclude(settings.exclude)
    } catch {
      void updateSettings((draft) => {
        draft.exclude = DEFAULT_EXCLUDE
        draft.configured = true
      })
    }

    return () => {
      unregisterRoute()
      unregisterCommands()
      unregisterPromptButton()
      if (!context.renderer.isDestroyed) context.renderer.setMousePointer("default")
    }
  },
})
