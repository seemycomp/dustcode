import { realpathSync } from "node:fs"
import path from "node:path"
import type { ConfigV1 } from "@opencode-ai/core/v1/config/config"

export type Hooks = NonNullable<ConfigV1.Info["hooks"]>
export type HookEvent = keyof Hooks

export const goalApproval =
  "Goal completion checks are not approved. Add the project root in hook_trusted_projects in your personal configuration."

function canonical(value: string) {
  if (!path.isAbsolute(value)) return
  try {
    const file = realpathSync.native(value)
    return process.platform === "win32" ? file.toLowerCase() : file
  } catch {
    return
  }
}

export function allowed(
  source: string,
  personal: string,
  root: string,
  projects: readonly string[] = [],
  origin = root,
) {
  if (source === personal) return true
  if (!projects.length) return false
  const file = canonical(source)
  const base = canonical(root)
  const from = origin === root ? base : canonical(origin)
  if (!file || !base || !from) return false
  const approved = new Set(projects.map(canonical))
  if (!approved.has(base) || !approved.has(from)) return false
  const rel = path.relative(from, file)
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

export function merge(base: Hooks | undefined, next: Hooks): Hooks {
  const result = { ...base }
  for (const event of Object.keys(next) as HookEvent[]) {
    result[event] = [...(result[event] ?? []), ...(next[event] ?? [])]
  }
  return result
}

export function workspaceMatches(pattern: string | undefined, root: string) {
  if (!pattern?.trim()) return true
  try {
    return new RegExp(`^(?:${pattern})$`, process.platform === "win32" ? "i" : "").test(root.replaceAll("\\", "/"))
  } catch {
    return undefined
  }
}
