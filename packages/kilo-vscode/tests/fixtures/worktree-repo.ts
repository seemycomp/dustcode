import { afterAll, beforeAll } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { binary, timeout } from "./git"

export function git(args: string[]) {
  const result = Bun.spawnSync([binary, ...args], { windowsHide: true, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`)
  return result.stdout.toString()
}

// Copy only the initial checkout. Linked worktrees must be registered at their actual test paths.
export function repository() {
  let seed: string
  beforeAll(async () => {
    seed = await fs.mkdtemp(path.join(os.tmpdir(), "kilo-worktree-seed-"))
    git(["init", "-b", "main", seed])
    git(["-C", seed, "config", "user.name", "Test"])
    git(["-C", seed, "config", "user.email", "test@example.invalid"])
    git(["-C", seed, "config", "commit.gpgsign", "false"])
    await fs.writeFile(path.join(seed, "README.md"), "init")
    git(["-C", seed, "add", "README.md"])
    git(["-C", seed, "commit", "-m", "initial"])
  }, timeout)
  afterAll(async () => {
    if (seed) await fs.rm(seed, { recursive: true, force: true })
  })
  return (dir: string) => fs.cp(seed, dir, { recursive: true })
}
