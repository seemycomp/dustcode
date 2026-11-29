import { it } from "bun:test"
import { existsSync } from "node:fs"
import path from "node:path"

// Git for Windows' cmd/git.exe forwards each command to the native binary.
// Avoid a second process per probe in real-repository tests, without switching installations.
const launcher = process.platform === "win32" ? Bun.which("git") : undefined
const native =
  launcher && /[\\/]cmd[\\/]git\.exe$/i.test(launcher)
    ? path.resolve(path.dirname(launcher), "../mingw64/bin/git.exe")
    : undefined
export const binary = native && existsSync(native) ? native : "git"

// A functional case can run several native Git processes before Bun's test deadline.
export const timeout = process.platform === "win32" ? 20_000 : 5_000

export function integration(name: string, run: () => Promise<void>) {
  it(name, run, timeout)
}
