import { spawn } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
export const WORKING_ID = "worktree"
export const DEFAULT_EXCLUDE = ""
const MAX_CONCURRENT_PATCHES = 6
const DIFF_CONTEXT_LINES = 3

export type ChangeStatus =
  | "added"
  | "deleted"
  | "modified"
  | "renamed"
  | "copied"
  | "typechange"
  | "unmerged"
  | "unknown"

export interface Commit {
  readonly id: string
  readonly short: string
  readonly parents: readonly string[]
  readonly author: string
  readonly date: string
  readonly subject: string
}

export interface Revision {
  readonly id: string
  readonly kind: "working" | "commit"
  readonly title: string
  readonly detail: string
  readonly commit?: Commit
}

export interface ChangedFile {
  readonly path: string
  readonly oldPath?: string
  readonly status: ChangeStatus
  readonly additions: number | null
  readonly deletions: number | null
  readonly staged: boolean
  readonly untracked: boolean
}

export interface FilePatch {
  readonly file: ChangedFile
  readonly patch: string
  readonly binary: boolean
  readonly message?: string
}

export interface DiffResult {
  readonly files: readonly FilePatch[]
  readonly totalFiles: number
  readonly excludedFiles: number
}

export class GitError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message)
    this.name = "GitError"
  }
}

interface GitOptions {
  readonly cwd: string
  readonly signal?: AbortSignal
  readonly maxBuffer?: number
  readonly allowFailure?: boolean
  readonly env?: Readonly<Record<string, string>>
}

interface GitResult {
  readonly stdout: Buffer
  readonly code: number | null
}

/** Run Git directly, without a shell, so filenames and revisions are never interpreted as shell syntax. */
async function gitResult(args: readonly string[], options: GitOptions): Promise<GitResult> {
  const child = spawn("git", [...args], {
    cwd: options.cwd,
    shell: false,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_OPTIONAL_LOCKS: "0",
      GIT_TERMINAL_PROMPT: "0",
      GIT_LITERAL_PATHSPECS: "1",
      LC_ALL: "C",
      ...options.env,
    },
  })
  const chunks: Buffer[] = []
  const errors: Buffer[] = []
  let size = 0
  let settled = false
  let failure: Error | undefined
  const limit = options.maxBuffer ?? 64 * 1024 * 1024
  const finish = (error?: Error) => {
    if (error) failure ??= error
    if (settled) return
    settled = true
    options.signal?.removeEventListener("abort", abort)
    if (error) child.kill("SIGTERM")
  }
  const abort = () => finish(new GitError("Git operation cancelled"))
  if (options.signal?.aborted) abort()
  else options.signal?.addEventListener("abort", abort, { once: true })
  child.stdout.on("data", (chunk: Buffer) => {
    size += chunk.length
    if (size > limit) {
      finish(new GitError(`Git output exceeded ${limit} bytes`))
      return
    }
    chunks.push(chunk)
  })
  child.stderr.on("data", (chunk: Buffer) => errors.push(chunk))
  child.on("error", (error) => finish(new GitError(`Could not run Git: ${error.message}`, error)))
  const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve) => {
    child.once("close", (code, signal) => resolve([code, signal]))
  })
  finish()
  if (failure) throw failure
  if (options.signal?.aborted) throw new GitError("Git operation cancelled")
  if (code !== 0 && !options.allowFailure) {
    const detail = Buffer.concat(errors).toString("utf8").trim()
    throw new GitError(detail || `Git ${args[0]} exited with ${signal ?? code}`)
  }
  return { stdout: Buffer.concat(chunks), code }
}

export async function git(args: readonly string[], options: GitOptions): Promise<Buffer> {
  return (await gitResult(args, options)).stdout
}

async function gitText(args: readonly string[], options: GitOptions): Promise<string> {
  return (await git(args, options)).toString("utf8")
}

function fields(buffer: Buffer): string[] {
  return buffer.toString("utf8").split("\0")
}

export async function repositoryRoot(cwd: string, signal?: AbortSignal): Promise<string> {
  const root = (await gitText(["rev-parse", "--show-toplevel"], { cwd, signal })).trim()
  if (!root) throw new GitError("Not inside a Git repository")
  return root
}

export async function currentBranch(cwd: string, signal?: AbortSignal): Promise<string> {
  return (await gitText(["branch", "--show-current"], { cwd, signal })).trim() || "DETACHED HEAD"
}

async function hasHead(cwd: string, signal?: AbortSignal): Promise<boolean> {
  return (await gitResult(["rev-parse", "--verify", "HEAD"], { cwd, signal, allowFailure: true })).code === 0
}

export async function listCommits(cwd: string, limit: number, signal?: AbortSignal): Promise<Commit[]> {
  const output = await git(
    [
      "log",
      `-${Math.max(1, Math.min(limit, 1000))}`,
      "--date=iso-strict",
      "--format=%H%x1f%h%x1f%P%x1f%an%x1f%ad%x1f%s%x1e",
      "-z",
    ],
    { cwd, signal },
  )
  return output
    .toString("utf8")
    .split("\x1e")
    .map((record) => record.replace(/^\0+|\0+$/g, ""))
    .filter(Boolean)
    .map((record) => {
      const [id = "", short = "", parents = "", author = "", date = "", ...subject] = record.split("\x1f")
      return { id, short, parents: parents ? parents.split(" ") : [], author, date, subject: subject.join("\x1f") }
    })
    .filter((commit) => commit.id.length > 0)
}

export function compileExclude(pattern: string): RegExp | undefined {
  if (!pattern.trim()) return undefined
  try {
    return new RegExp(pattern, "u")
  } catch (error) {
    throw new GitError(`Invalid exclusion regex: ${error instanceof Error ? error.message : String(error)}`, error)
  }
}

export function excluded(file: ChangedFile, regex?: RegExp): boolean {
  if (!regex) return false
  // Reset expressions that callers may have created with the global/sticky flags.
  regex.lastIndex = 0
  const match = regex.test(file.path)
  regex.lastIndex = 0
  if (match) return true
  if (!file.oldPath) return false
  regex.lastIndex = 0
  const oldMatch = regex.test(file.oldPath)
  regex.lastIndex = 0
  return oldMatch
}

function statusName(code: string, untracked = false): ChangeStatus {
  if (untracked || code === "A") return "added"
  if (code === "D") return "deleted"
  if (code.startsWith("R")) return "renamed"
  if (code.startsWith("C")) return "copied"
  if (code === "T") return "typechange"
  if (code === "U" || code === "AA" || code === "DD") return "unmerged"
  if (code === "M") return "modified"
  return "unknown"
}

/** Parse --name-status -z, including the second path emitted for renames and copies. */
export function parseNameStatus(buffer: Buffer, staged = false): ChangedFile[] {
  const tokens = fields(buffer)
  const files: ChangedFile[] = []
  for (let index = 0; index < tokens.length; ) {
    const code = tokens[index++]
    if (!code) continue
    const first = tokens[index++]
    if (first === undefined) break
    const renamed = code.startsWith("R") || code.startsWith("C")
    const second = renamed ? tokens[index++] : undefined
    files.push({
      // git diff --name-status -z emits source first and destination second.
      // This differs from porcelain worktree status, which reverses rename paths.
      path: second ?? first,
      oldPath: renamed ? first : undefined,
      status: statusName(code),
      additions: null,
      deletions: null,
      staged,
      untracked: false,
    })
  }
  return files
}

/** Apply --numstat -z counts by path. Binary files have '-' counts and remain null. */
export function applyNumstat(files: ChangedFile[], buffer: Buffer): ChangedFile[] {
  const tokens = fields(buffer)
  const counts = new Map<string, { additions: number | null; deletions: number | null }>()
  for (let index = 0; index < tokens.length; ) {
    const first = tokens[index++]
    if (!first) continue
    // Counts and the first pathname share one NUL-delimited field. Renames/copies
    // then have an empty path field followed by the source and destination paths.
    const firstTab = first.indexOf("\t")
    const secondTab = first.indexOf("\t", firstTab + 1)
    if (firstTab < 0 || secondTab < 0) break
    const addedValue = first.slice(0, firstTab)
    const removedValue = first.slice(firstTab + 1, secondTab)
    const firstPath = first.slice(secondTab + 1)
    const renamed = firstPath === ""
    const oldPath = renamed ? tokens[index++] : undefined
    const newPath = renamed ? tokens[index++] : firstPath
    if (!newPath || (renamed && !oldPath)) break
    counts.set(newPath, {
      additions: addedValue === "-" ? null : Number(addedValue),
      deletions: removedValue === "-" ? null : Number(removedValue),
    })
  }
  return files.map((file) => ({ ...file, ...(counts.get(file.path) ?? {}) }))
}

/** Parse the XY entries from --porcelain=v1 -z; rename entries carry new then old path. */
export function parseWorkingStatus(buffer: Buffer): ChangedFile[] {
  const tokens = fields(buffer)
  const files: ChangedFile[] = []
  for (let index = 0; index < tokens.length; ) {
    const entry = tokens[index++]
    if (!entry) continue
    if (entry.length < 4) continue
    const xy = entry.slice(0, 2)
    const first = entry.slice(3)
    const renamed = xy.includes("R") || xy.includes("C")
    const filePath = first
    const oldPath = renamed ? tokens[index++] : undefined
    if (!filePath || (renamed && oldPath === undefined)) break
    const untracked = xy === "??"
    const unmerged = xy === "DD" || xy === "AU" || xy === "UD" || xy === "UA" || xy === "DU" || xy === "AA" || xy === "UU"
    const code = unmerged ? "U" : renamed ? xy[0] : xy[1] !== " " && xy[1] !== "?" ? xy[1] : xy[0]
    files.push({
      path: filePath,
      oldPath,
      status: statusName(code, untracked),
      additions: null,
      deletions: null,
      staged: xy[0] !== " " && xy[0] !== "?" && !unmerged,
      untracked,
    })
  }
  return files
}

export async function workingFiles(cwd: string, signal?: AbortSignal, head?: boolean): Promise<ChangedFile[]> {
  head ??= await hasHead(cwd, signal)
  const status = parseWorkingStatus(await git(["status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd, signal }))
  if (status.length === 0) return []
  // A normal worktree diff includes staged and unstaged edits. Before the first
  // commit, use the index for staged files and the empty tree for unstaged files.
  const tracked = status.filter((file) => !file.untracked)
  const counted = tracked.length
    ? applyNumstat(
        tracked,
        head
          ? await git(["diff", "--numstat", "-z", "HEAD", "--"], { cwd, signal })
          : Buffer.concat(await Promise.all([
              git(["diff", "--cached", "--numstat", "-z", "--"], { cwd, signal }),
              git(["diff", "--numstat", "-z", EMPTY_TREE, "--"], { cwd, signal }),
            ])),
      )
    : []
  const countByPath = new Map(counted.map((file) => [file.path, file]))
  return Promise.all(
    status.map(async (file) => {
      if (!file.untracked) return countByPath.get(file.path) ?? file
      try {
        const content = await readFile(path.join(cwd, file.path))
        if (content.includes(0)) return file
        const lines = content.toString("utf8").split("\n")
        if (lines.at(-1) === "") lines.pop()
        return { ...file, additions: lines.length, deletions: 0 }
      } catch {
        return file
      }
    }),
  )
}

export async function listRevisions(cwd: string, options: { limit?: number; signal?: AbortSignal } = {}): Promise<Revision[]> {
  const head = await hasHead(cwd, options.signal)
  const [commits, working, branch] = await Promise.all([
    head ? listCommits(cwd, options.limit ?? 200, options.signal) : Promise.resolve([]),
    workingFiles(cwd, options.signal, head),
    currentBranch(cwd, options.signal),
  ])
  const revisions: Revision[] = []
  if (working.length > 0) {
    revisions.push({
      id: WORKING_ID,
      kind: "working",
      title: "Uncommitted changes",
      detail: `${working.length} file${working.length === 1 ? "" : "s"} · ${branch} · vs ${head ? "HEAD" : "empty tree"}`,
    })
  }
  revisions.push(
    ...commits.map((commit) => ({
      id: commit.id,
      kind: "commit" as const,
      title: commit.subject || "(no commit message)",
      detail: `${commit.short} · ${commit.author} · ${formatDate(commit.date)}`,
      commit,
    })),
  )
  return revisions
}

export function formatDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date)
}

function comparison(revision: Revision): { base: string; target: string; committed: boolean } {
  if (revision.kind === "working") return { base: "HEAD", target: "", committed: false }
  const commit = revision.commit
  if (!commit) throw new GitError("Commit metadata is missing")
  return { base: commit.parents[0] ?? EMPTY_TREE, target: commit.id, committed: true }
}

async function changedFiles(cwd: string, revision: Revision, signal?: AbortSignal): Promise<ChangedFile[]> {
  if (revision.kind === "working") return workingFiles(cwd, signal, await hasHead(cwd, signal))
  const { base, target } = comparison(revision)
  const names = parseNameStatus(
    await git(["diff", "--name-status", "-z", "--find-renames", base, target, "--"], { cwd, signal }),
    true,
  )
  return applyNumstat(
    names,
    await git(["diff", "--numstat", "-z", "--find-renames", base, target, "--"], { cwd, signal }),
  )
}

function patchArgs(revision: Revision, file: ChangedFile, head: boolean): string[] {
  const { base, target, committed } = comparison(revision)
  const common = ["--no-ext-diff", "--no-textconv", "--full-index", "--find-renames", `--unified=${DIFF_CONTEXT_LINES}`]
  // Include both sides of a rename so Git can pair them during rename detection.
  // Avoid passing the same path twice for ordinary files.
  const paths = file.oldPath && file.oldPath !== file.path ? [file.oldPath, file.path] : [file.path]
  if (committed) return ["diff", ...common, base, target, "--", ...paths]
  if (file.untracked) return ["diff", "--no-index", ...common, "--", "/dev/null", file.path]
  if (!head) {
    // The caller supplies a temporary index populated from the working tree.
    // This includes both staged and later unstaged edits before the first commit.
    return ["diff", ...common, EMPTY_TREE, "--", ...paths]
  }
  // Comparing HEAD with the working tree includes both staged and unstaged edits.
  return ["diff", ...common, "HEAD", "--", ...paths]
}

function extractFilePatch(output: string): string {
  const lines = output.split("\n")
  const start = lines.findIndex((line) => line.startsWith("diff --git "))
  if (start < 0) return output
  const end = lines.findIndex((line, index) => index > start && line.startsWith("diff --git "))
  return lines.slice(start, end < 0 ? undefined : end).join("\n")
}

function binaryPatch(output: string): boolean {
  return /^GIT binary patch$/m.test(output) || /^Binary files .* differ$/m.test(output)
}

export async function loadDiff(
  cwd: string,
  revision: Revision,
  excludePattern = "",
  signal?: AbortSignal,
): Promise<DiffResult> {
  const regex = compileExclude(excludePattern)
  const head = revision.kind === "working" && (await hasHead(cwd, signal))
  let temporaryDirectory: string | undefined
  try {
    // Git reads the index for an empty-tree diff. Before the first commit, point
    // it at a temporary index containing working-tree content so later unstaged
    // edits are included. The repository and its real index are never modified.
    let indexFile: string | undefined
    if (revision.kind === "working" && !head) {
      temporaryDirectory = await mkdtemp(path.join(tmpdir(), "opencode-gitdiff-index-"))
      indexFile = path.join(temporaryDirectory, "index")
      const env = { GIT_INDEX_FILE: indexFile }
      await git(["read-tree", EMPTY_TREE], { cwd, signal, env })
      await git(["add", "--all", "--", "."], { cwd, signal, env })
    }
    const all = await changedFiles(cwd, revision, signal)
    const files = all.filter((file) => !excluded(file, regex))
    const patches: FilePatch[] = new Array(files.length)
    const patchEnv = indexFile ? { GIT_INDEX_FILE: indexFile } : undefined
    let next = 0
    const loadNext = async (): Promise<void> => {
      const index = next++
      if (index >= files.length) return
      const file = files[index]
      try {
        const result = await git(patchArgs(revision, file, head), {
          cwd,
          signal,
          env: patchEnv,
          allowFailure: file.untracked,
          maxBuffer: 32 * 1024 * 1024,
        })
        const output = result.toString("utf8")
        const patch = extractFilePatch(output)
        const binary = binaryPatch(patch)
        patches[index] = {
          file,
          patch,
          binary,
          message: binary
            ? "Binary file — textual diff is not available."
            : patch
              ? undefined
              : file.status === "unmerged"
                ? "Unmerged path — resolve the conflict to see a regular patch."
                : "No textual patch is available for this file.",
        }
      } catch (error) {
        if (signal?.aborted) throw error
        patches[index] = { file, patch: "", binary: false, message: error instanceof Error ? error.message : String(error) }
      }
      await loadNext()
    }
    await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_PATCHES, files.length) }, () => loadNext()))
    return { files: patches, totalFiles: all.length, excludedFiles: all.length - files.length }
  } finally {
    if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true })
  }
}
