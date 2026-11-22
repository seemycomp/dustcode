import * as vscode from "vscode"
import type { Event, KiloClient } from "@kilocode/sdk/v2/client"
import { replyOnce } from "../kilo-provider/handlers/permission-handler"
import { retry } from "../services/cli-backend/retry"
import type { KiloConnectionService } from "../services/cli-backend/connection-service"

/**
 * Callback that resolves the correct working directory for a session.
 * For worktree sessions this returns the worktree path; otherwise the workspace root.
 */
export type DirectoryResolver = (sessionId?: string) => string

/**
 * Returns every unique directory the extension tracks
 * (workspace root + all registered worktree paths).
 */
export type AllDirectories = () => string[]
type Asked = Pick<Extract<Event, { type: "permission.asked" }>, "type" | "properties">

export interface AutoApproveController {
  active(): boolean
  approve(event: Asked, directory?: string): Promise<boolean>
  toggle(): Promise<boolean>
  onChange(listener: (active: boolean) => void): { dispose(): void }
}

const CONFIG = "dustcode.autoApprove"
const KEY = "enabled"

/**
 * Runtime auto-accept toggle for permissions.
 *
 * Instead of writing to the CLI config, the attention coordinator delegates
 * `permission.asked` events here and auto-replies "once". This avoids config-layer
 * issues (merged vs global, sparse defaults) and works even when the sidebar is closed.
 */
export function registerToggleAutoApprove(
  context: vscode.ExtensionContext,
  connectionService: KiloConnectionService,
  resolve: DirectoryResolver,
  directories: AllDirectories,
): AutoApproveController {
  let active = readActive()
  // Bumped on disable to invalidate in-flight enable drains
  let generation = 0
  const listeners = new Set<(active: boolean) => void>()
  const pending = new Map<string, Promise<boolean>>()

  const answer = (id: string, dir: string, snapshot = generation) => {
    const key = JSON.stringify([dir, id, snapshot])
    const existing = pending.get(key)
    if (existing) return existing
    const client = tryGetClient(connectionService)
    if (!client) return Promise.resolve(false)
    const result = replyOnce(client, id, dir, () => active && generation === snapshot).finally(() =>
      pending.delete(key),
    )
    pending.set(key, result)
    return result
  }

  const notify = () => {
    for (const listener of listeners) listener(active)
  }

  const setActive = async (next: boolean) => {
    active = next
    generation++
    notify()
    await vscode.workspace.getConfiguration(CONFIG).update(KEY, active, target())
  }

  const drain = async () => {
    if (!active) return
    const snapshot = generation
    const client = tryGetClient(connectionService)
    if (!client) return
    for (const dir of new Set(directories())) {
      if (generation !== snapshot) break
      try {
        const { data: pending } = await retry(() => client.permission.list({ directory: dir }, { throwOnError: true }))
        for (const req of pending) {
          if (generation !== snapshot) break
          if (req.metadata?.["sandboxEscalation"] === true || req.metadata?.["skillShell"] === true) continue
          await answer(req.id, dir, snapshot)
        }
      } catch (err) {
        console.error("[Dustcode] toggleAutoApprove: failed to list pending permissions:", err)
      }
    }
  }

  const toggle = async () => {
    await setActive(!active)
    vscode.window.showInformationMessage(
      active ? "Auto-approve enabled. Sandbox escalation prompts are excluded." : "Auto-approve disabled",
    )
    await drain()
    return active
  }

  const approve = async (event: Asked, directory?: string) => {
    if (!active) return false
    if (event.properties.metadata?.["sandboxEscalation"] === true || event.properties.metadata?.["skillShell"] === true)
      return false
    const dir =
      directory ?? connectionService.getPermissionDirectory(event.properties.id) ?? resolve(event.properties.sessionID)
    return answer(event.properties.id, dir)
  }

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration(`${CONFIG}.${KEY}`)) return
      const next = readActive()
      if (next === active) return
      active = next
      generation++
      notify()
      void drain()
    }),
    {
      dispose: connectionService.onStateChange((state) => {
        if (state === "connected") void drain()
      }),
    },
  )

  context.subscriptions.push(vscode.commands.registerCommand("dustcode.toggleAutoApprove", toggle))

  return {
    active: () => active,
    approve,
    toggle,
    onChange(listener) {
      listeners.add(listener)
      let disposed = false
      return {
        dispose() {
          if (disposed) return
          disposed = true
          listeners.delete(listener)
        },
      }
    },
  }
}

function readActive(): boolean {
  return vscode.workspace.getConfiguration(CONFIG).get(KEY, false)
}

function target(): vscode.ConfigurationTarget {
  const info = vscode.workspace.getConfiguration(CONFIG).inspect<boolean>(KEY)
  if (info?.workspaceFolderValue !== undefined) return vscode.ConfigurationTarget.WorkspaceFolder
  if (info?.workspaceValue !== undefined) return vscode.ConfigurationTarget.Workspace
  return vscode.ConfigurationTarget.Global
}

function tryGetClient(connectionService: KiloConnectionService): KiloClient | undefined {
  try {
    return connectionService.getClient()
  } catch {
    return undefined
  }
}
