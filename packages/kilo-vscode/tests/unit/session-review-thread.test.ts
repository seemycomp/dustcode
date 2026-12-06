import { expect, it } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { build } from "esbuild"

it("runs the bundled review host and its one-shot worker under Node outside the workspace", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "review-worker-"))
  try {
    await build({
      absWorkingDir: path.resolve(import.meta.dir, "../.."),
      entryPoints: {
        extension: "tests/fixtures/session-review-thread.ts",
        "session-review-worker": "src/kilo-provider/session-review-worker.ts",
      },
      platform: "node",
      format: "cjs",
      bundle: true,
      outdir: dir,
      plugins: [
        {
          name: "vscode-documents",
          setup(build) {
            build.onResolve({ filter: /^vscode$/ }, () => ({ path: "vscode", namespace: "host" }))
            build.onLoad({ filter: /.*/, namespace: "host" }, () => ({
              contents: "export const workspace = { textDocuments: [] }",
            }))
          },
        },
      ],
    })
    const child = Bun.spawnSync(["node", "--unhandled-rejections=strict", "extension.js"], {
      cwd: dir,
      timeout: 15_000,
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(child.exitCode, child.stderr.toString()).toBe(0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}, 30_000)
