import * as vscode from "vscode"
import { isAbsolute, normalize } from "node:path"
import type { Event, KiloClient } from "@kilocode/sdk/v2/client"
import { replyOnce } from "../kilo-provider/handlers/permission-handler"
import { retry } from "../services/cli-backend/retry"
import type { KiloConnectionService } from "../services/cli-backend/connection-service"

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
  directories: AllDirectories,
): AutoApproveController {
  let active = readActive()
  let intent = active
  let writes: Promise<unknown> = Promise.resolve()
  // While saving or after a failed save, the stored value is not proof of current intent.
  let hold = false
  let generation = 0
  const listeners = new Set<(active: boolean) => void>()
  const attempts = new WeakMap<KiloClient, Map<string, Promise<boolean>>>()

  const answer = (id: string, dir: string, snapshot: number, valid: () => boolean) => {
    if (connectionService.isPermissionResponseClaimed(id)) return Promise.resolve(false)
    const client = tryGetClient(connectionService)
    if (!client) return Promise.resolve(false)
    const pending = attempts.get(client) ?? new Map<string, Promise<boolean>>()
    attempts.set(client, pending)
    const key = JSON.stringify([dir, id, snapshot])
    const existing = pending.get(key)
    if (existing) return existing
    const result = replyOnce(
      client,
      id,
      dir,
      () =>
        active &&
        generation === snapshot &&
        tryGetClient(connectionService) === client &&
        valid() &&
        !connectionService.isPermissionResponseClaimed(id),
    ).finally(() => pending.delete(key))
    pending.set(key, result)
    return result
  }

  const set = (next: boolean) => {
    if (next === active) return
    active = next
    for (const listener of listeners) listener(active)
  }

  const drain = async () => {
    if (!active) return
    const snapshot = generation
    const client = tryGetClient(connectionService)
    if (!client) return
    for (const dir of new Set(directories())) {
      if (generation !== snapshot) break
      if (!isAbsolute(dir)) continue
      try {
        const { data: pending } = await retry(() =>
          client.permission.list({ directory: dir }, { throwOnError: true, signal: AbortSignal.timeout(5_000) }),
        )
        for (const req of pending ?? []) {
          if (generation !== snapshot) break
          if (req.metadata?.["sandboxEscalation"] === true || req.metadata?.["skillShell"] === true) continue
          await answer(req.id, dir, snapshot, () => tryGetClient(connectionService) === client)
        }
      } catch (err) {
        console.error("[Dustcode] toggleAutoApprove: failed to list pending permissions:", err)
      }
    }
  }

  const toggle = async () => {
    const next = !intent
    intent = next
    hold = true
    const snapshot = ++generation
    const save = writes.then(async () => {
      try {
        await vscode.workspace.getConfiguration(CONFIG).update(KEY, next, vscode.ConfigurationTarget.Global)
        return true
      } catch {
        return false
      }
    })
    writes = save
    if (!next) set(false)

    const saved = await save
    if (snapshot !== generation) return active
    if (!saved) {
      intent = false
      void vscode.window.showWarningMessage(
        next
          ? "Could not enable auto-approve in VS Code User settings. Auto-approve remains off."
          : "Auto-approve is off in this window, but saving to VS Code User settings failed. The saved preference may re-enable it after restart.",
      )
      return active
    }

    hold = false
    set(next)
    if (snapshot !== generation) return active
    void vscode.window.showInformationMessage(
      next
        ? "Auto-approve enabled in VS Code User settings, including already-pending requests across all tracked projects. Sandbox escalation and skill shell prompts are excluded."
        : "Auto-approve disabled in VS Code User settings.",
    )
    await drain()
    return active
  }

  const approve = async (event: Asked, directory?: string) => {
    if (!active) return false
    if (event.properties.metadata?.["sandboxEscalation"] === true || event.properties.metadata?.["skillShell"] === true)
      return false
    const id = event.properties.id
    const dir = connectionService.getPermissionDirectory(id)
    if (!dir || !isAbsolute(dir) || (directory !== undefined && normalize(directory) !== normalize(dir))) return false
    const valid = () =>
      connectionService.getPermissionSession(id) === event.properties.sessionID &&
      connectionService.getPermissionDirectory(id) === dir
    return valid() ? answer(id, dir, generation, valid) : false
  }

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (hold || !event.affectsConfiguration(`${CONFIG}.${KEY}`)) return
      const next = readActive()
      if (next === active) return
      intent = next
      generation++
      set(next)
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
  return vscode.workspace.getConfiguration(CONFIG).inspect<boolean>(KEY)?.globalValue === true
}

function tryGetClient(connectionService: KiloConnectionService): KiloClient | undefined {
  try {
    return connectionService.getClient()
  } catch {
    return undefined
  }
}
