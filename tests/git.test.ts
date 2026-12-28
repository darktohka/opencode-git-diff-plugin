import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import {
  applyNumstat,
  compileExclude,
  excluded,
  git,
  listCommits,
  listRevisions,
  loadDiff,
  parseNameStatus,
  parseWorkingStatus,
  repositoryRoot,
  WORKING_ID,
  type ChangedFile,
} from "../src/git"

const temporary: string[] = []
let repo = ""

async function command(...args: string[]) {
  return git(args, { cwd: repo }).then((value) => value.toString("utf8"))
}

async function write(name: string, content: string | Buffer) {
  const target = path.join(repo, name)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, content)
}

beforeEach(async () => {
  repo = await mkdtemp(path.join(tmpdir(), "opencode-gitdiff-test-"))
  temporary.push(repo)
  await command("init", "-q")
  await command("config", "user.email", "gitdiff@example.com")
  await command("config", "user.name", "Git Diff Test")
})

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

function file(name: string, overrides: Partial<ChangedFile> = {}): ChangedFile {
  return { path: name, status: "modified", additions: null, deletions: null, staged: false, untracked: false, ...overrides }
}

describe("NUL-delimited Git parsers", () => {
  test("parses spaces, tabs and newlines in paths without quoting", () => {
    const parsed = parseNameStatus(Buffer.from("M\0dir/a b\tc\nd.txt\0A\0new file.ts\0"))
    expect(parsed.map((item) => item.path)).toEqual(["dir/a b\tc\nd.txt", "new file.ts"])
    expect(parsed.map((item) => item.status)).toEqual(["modified", "added"])
  })

  test("uses source then destination for committed name-status renames", () => {
    const parsed = parseNameStatus(Buffer.from("R100\0old/name.txt\0new/name.txt\0"))
    expect(parsed).toHaveLength(1)
    expect(parsed[0]).toMatchObject({ path: "new/name.txt", oldPath: "old/name.txt", status: "renamed" })
  })

  test("parses normal and renamed numstat records", () => {
    const parsed = applyNumstat(
      [file("new/name.txt", { oldPath: "old/name.txt", status: "renamed" }), file("other.ts"), file("image.png")],
      Buffer.from("1\t0\t\0old/name.txt\0new/name.txt\0" + "1\t2\tother.ts\0-\t-\timage.png\0"),
    )
    expect(parsed[0]).toMatchObject({ additions: 1, deletions: 0 })
    expect(parsed[1]).toMatchObject({ additions: 1, deletions: 2 })
    expect(parsed[2]).toMatchObject({ additions: null, deletions: null })
  })

  test("parses staged, unstaged, untracked and renamed porcelain entries", () => {
    const parsed = parseWorkingStatus(Buffer.from("MM mixed.ts\0M  staged.ts\0 M unstaged.ts\0?? new.ts\0R  new.ts\0old.ts\0"))
    expect(parsed.map((item) => [item.path, item.oldPath, item.staged, item.untracked])).toEqual([
      ["mixed.ts", undefined, true, false],
      ["staged.ts", undefined, true, false],
      ["unstaged.ts", undefined, false, false],
      ["new.ts", undefined, false, true],
      ["new.ts", "old.ts", true, false],
    ])
  })
})

describe("exclusion filters", () => {
  test("matches both old and new paths and resets stateful regexes", () => {
    const regex = compileExclude("\\.lock$")!
    const renamed = file("src/new.ts", { oldPath: "package.lock", status: "renamed" })
    expect(excluded(renamed, regex)).toBe(true)
    expect(excluded(renamed, regex)).toBe(true)
    expect(excluded(file("src/index.ts"), regex)).toBe(false)
  })

  test("accepts an empty filter and reports invalid expressions", () => {
    expect(compileExclude("  ")).toBeUndefined()
    expect(() => compileExclude("[")).toThrow("Invalid exclusion regex")
  })
})

describe("real Git repositories", () => {
  test("loads a root commit against the empty tree", async () => {
    await write("src/index.ts", "export const answer = 42\n")
    await command("add", ".")
    await command("commit", "-qm", "initial commit")
    const revisions = await listRevisions(repo)
    expect(revisions).toHaveLength(1)
    expect(revisions[0].kind).toBe("commit")
    const result = await loadDiff(repo, revisions[0])
    expect(result.files).toHaveLength(1)
    expect(result.files[0].file.status).toBe("added")
    expect(result.files[0].file.additions).toBe(1)
    expect(result.files[0].patch).toContain("+export const answer = 42")
  })

  test("puts uncommitted first and combines staged, unstaged and untracked changes", async () => {
    await write("tracked.txt", "one\ntwo\n")
    await write("staged.txt", "before\n")
    await command("add", ".")
    await command("commit", "-qm", "base")
    await write("tracked.txt", "one\nTWO\nthree\n")
    await write("staged.txt", "after\n")
    await command("add", "staged.txt")
    await write("staged.txt", "after\nunstaged\n")
    await write("new file.txt", "new\nfile\n")

    const revisions = await listRevisions(repo)
    expect(revisions[0].id).toBe(WORKING_ID)
    expect(revisions[0].kind).toBe("working")
    expect(revisions).toHaveLength(2)
    const result = await loadDiff(repo, revisions[0])
    expect(result.files.map((item) => item.file.path).sort()).toEqual(["new file.txt", "staged.txt", "tracked.txt"])
    expect(result.files.find((item) => item.file.path === "staged.txt")?.patch).toContain("+unstaged")
    expect(result.files.find((item) => item.file.path === "new file.txt")?.file.untracked).toBe(true)
    expect(result.files.find((item) => item.file.path === "new file.txt")?.patch).toContain("+new")
  })

  test("shows only changed hunks with three neighboring context rows", async () => {
    const original = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`)
    await write("context.txt", original.join("\n") + "\n")
    await command("add", ".")
    await command("commit", "-qm", "base")
    const changed = [...original]
    changed[14] = "line 15 changed"
    await write("context.txt", changed.join("\n") + "\n")

    const revisions = await listRevisions(repo)
    const patch = (await loadDiff(repo, revisions[0])).files[0].patch
    expect(patch).toContain(" line 12\n line 13\n line 14\n-line 15\n+line 15 changed\n line 16\n line 17\n line 18")
    const body = patch.split("\n").filter((line) => /^[ +-]/.test(line) && !/^(---|\+\+\+)/.test(line))
    expect(body).toEqual([
      " line 12",
      " line 13",
      " line 14",
      "-line 15",
      "+line 15 changed",
      " line 16",
      " line 17",
      " line 18",
    ])
    expect(patch).toContain("@@ -12,7 +12,7 @@")
  })

  test("loads renamed files and applies numstat counts", async () => {
    await write("old/name.txt", "one\ntwo\nthree\n")
    await command("add", ".")
    await command("commit", "-qm", "base")
    await mkdir(path.join(repo, "new"))
    await command("mv", "old/name.txt", "new/name.txt")
    await write("new/name.txt", "one\ntwo\nthree\nfour\n")
    await command("add", "new/name.txt")

    const revisions = await listRevisions(repo)
    const result = await loadDiff(repo, revisions[0])
    expect(result.files).toHaveLength(1)
    expect(result.files[0].file).toMatchObject({ path: "new/name.txt", oldPath: "old/name.txt", status: "renamed" })
    expect(result.files[0].file.additions).toBe(1)
    expect(result.files[0].patch).toContain("rename from old/name.txt")
    expect(result.files[0].patch).toContain("+four")
  })

  test("loads a committed rename against its first parent", async () => {
    await write("old/name.txt", "one\ntwo\nthree\n")
    await command("add", ".")
    await command("commit", "-qm", "base")
    await mkdir(path.join(repo, "new"))
    await command("mv", "old/name.txt", "new/name.txt")
    await write("new/name.txt", "one\ntwo\nthree\nfour\n")
    await command("add", "new/name.txt")
    await command("commit", "-qm", "rename file")

    const revisions = await listRevisions(repo)
    expect(revisions[0].title).toBe("rename file")
    const result = await loadDiff(repo, revisions[0])
    expect(result.files).toHaveLength(1)
    expect(result.files[0].file).toMatchObject({ path: "new/name.txt", oldPath: "old/name.txt", status: "renamed" })
    expect(result.files[0].patch).toContain("rename from old/name.txt")
    expect(result.files[0].patch).toContain("+four")
  })

  test("filters before loading patches and reports excluded counts", async () => {
    await write("src/keep.ts", "old\n")
    await write("src/skip.lock", "old\n")
    await write("dist/generated.js", "old\n")
    await command("add", ".")
    await command("commit", "-qm", "base")
    await write("src/keep.ts", "new\n")
    await write("src/skip.lock", "new\n")
    await write("dist/generated.js", "new\n")
    const revisions = await listRevisions(repo)
    const result = await loadDiff(repo, revisions[0], "(\\.lock$|^dist/)")
    expect(result.totalFiles).toBe(3)
    expect(result.excludedFiles).toBe(2)
    expect(result.files.map((item) => item.file.path)).toEqual(["src/keep.ts"])
    const none = await loadDiff(repo, revisions[0], ".*")
    expect(none.files).toHaveLength(0)
    expect(none.excludedFiles).toBe(3)
  })

  test("marks binary files instead of rendering their payload as text", async () => {
    await write("image.bin", Buffer.from([0, 1, 2, 3]))
    await command("add", ".")
    await command("commit", "-qm", "binary")
    await write("image.bin", Buffer.from([0, 4, 5, 6]))
    const revisions = await listRevisions(repo)
    const result = await loadDiff(repo, revisions[0])
    expect(result.files[0].binary).toBe(true)
    expect(result.files[0].message).toContain("Binary file")
  })

  test("parses commit metadata and discovers the repository from a subdirectory", async () => {
    await write("file.txt", "content\n")
    await command("add", ".")
    await command("commit", "-qm", "subject with spaces")
    const nested = path.join(repo, "a", "b")
    await mkdir(nested, { recursive: true })
    expect(await repositoryRoot(nested)).toBe(await command("rev-parse", "--show-toplevel").then((value) => value.trim()))
    const commits = await listCommits(repo, 10)
    expect(commits[0]).toMatchObject({ subject: "subject with spaces", author: "Git Diff Test", parents: [] })
    expect(commits[0].id).toHaveLength(40)
    expect(commits[0].short.length).toBeGreaterThan(0)
  })

  test("shows staged and untracked files before the first commit", async () => {
    await write("staged.txt", "staged\n")
    await command("add", "staged.txt")
    await write("untracked.txt", "untracked\n")
    const revisions = await listRevisions(repo)
    expect(revisions).toHaveLength(1)
    expect(revisions[0].id).toBe(WORKING_ID)
    expect(revisions[0].detail).toContain("empty tree")
    const result = await loadDiff(repo, revisions[0])
    expect(result.files.map((item) => item.file.path).sort()).toEqual(["staged.txt", "untracked.txt"])
    expect(result.files.find((item) => item.file.path === "staged.txt")?.patch).toContain("+staged")
    expect(result.files.find((item) => item.file.path === "untracked.txt")?.patch).toContain("+untracked")
  })

  test("includes unstaged edits to a newly staged file before the first commit", async () => {
    await write("both.txt", "staged\n")
    await command("add", "both.txt")
    await write("both.txt", "staged\nunstaged\n")
    const before = await command("diff", "--cached", "--name-only")
    const revisions = await listRevisions(repo)
    const result = await loadDiff(repo, revisions[0])
    expect(result.files).toHaveLength(1)
    expect(result.files[0].patch).toContain("+staged")
    expect(result.files[0].patch).toContain("+unstaged")
    expect(await command("diff", "--cached", "--name-only")).toBe(before)
  })

  test("returns a useful error outside a repository", async () => {
    const outside = await mkdtemp(path.join(tmpdir(), "opencode-gitdiff-outside-"))
    temporary.push(outside)
    await expect(repositoryRoot(outside)).rejects.toThrow()
  })
})
