import { describe, expect, it } from "bun:test"
import { join, resolve } from "node:path"
import { editPaths } from "../../src/kilo-provider/session-edits"

describe("session edit paths", () => {
  it("ignores read tools and returns every file from mutating tools", () => {
    const root = resolve("/workspace")
    const src = join(root, "app", "src")
    const parts = [
      {
        type: "tool",
        tool: "read",
        state: { status: "completed", input: { filePath: join(root, "app/vendor/readme.md") } },
      },
      {
        type: "tool",
        tool: "edit",
        state: { status: "completed", metadata: { filediff: { file: join(src, "a.ts") } } },
      },
      {
        type: "tool",
        tool: "apply_patch",
        state: {
          status: "completed",
          metadata: {
            files: [{ filePath: join(src, "b.ts") }, { filePath: join(src, "old.ts"), movePath: join(src, "new.ts") }],
          },
        },
      },
    ]

    expect(editPaths(parts, root)).toEqual([join(src, "a.ts"), join(src, "b.ts"), join(src, "new.ts")])
  })
})
