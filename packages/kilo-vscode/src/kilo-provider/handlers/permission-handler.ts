/**
 * Permission handlers — extracted from KiloProvider.
 *
 * Manages permission responses (once/always/reject) and recovery of
 * pending permissions after SSE reconnections. No vscode dependency.
 */

import type { KiloClient, PermissionRequest } from "@kilocode/sdk/v2/client"
import { isAbsolute } from "node:path"
import { permissionSettled, respondToPermission } from "@kilocode/sdk/permission"
import { retry, transient } from "../../services/cli-backend/retry"
import { isNotFoundError } from "./not-found"

export type RecoverablePermission = PermissionRequest
export type PermissionResponse = "once" | "always" | "reject"
export type PermissionResponseResult =
  | { kind: "resolved"; sessionID: string; response: PermissionResponse }
  | { kind: "stale" }
  | { kind: "error" }

const CANCELLED = "permission reply cancelled"
export const REQUEST_ROUTE_ERROR = "This request's conversation or working directory could not be verified."

type Route = { directory: string; sessionID: string }

export interface PermissionContext {
  readonly client: KiloClient | null
  readonly currentSessionId: string | undefined
  readonly trackedSessionIds: Set<string>
  readonly sessionDirectories: ReadonlyMap<string, string>
  readonly extraDirectories?: () => string[]
  readonly shown?: Map<string, Route>
  current?(): boolean
  recover?(): void
  autoApprove?: (permission: RecoverablePermission, directory: string) => Promise<boolean>
  postMessage(msg: unknown): void
  getWorkspaceDirectory(sessionId?: string): string
  recordPermissionDirectory(requestID: string, directory: string, sessionID: string): void
  getPermissionDirectory(requestID: string): string | undefined
  getPermissionSession(requestID: string): string | undefined
  allowsRequest?(sessionID: string, directory: string): boolean
  clearPermissionDirectory(requestID: string): void
  getPermissionRevision(): number
  prunePermissionDirectories(active: Set<string>, dirs?: Set<string>): void
  runPermissionResponse?: (
    requestID: string,
    sessionID: string,
    action: () => Promise<PermissionResponseResult>,
  ) => Promise<PermissionResponseResult>
  isPermissionResponseClaimed?: (requestID: string) => boolean
  clearPermissionResponse?: (requestID: string) => void
}

function canCheck(error: unknown, saved?: boolean) {
  return saved || transient(error) || (error instanceof Error && error.name === "TimeoutError")
}

export function recoveryDirs(workspace: string, dirs: ReadonlyMap<string, string>, extra: string[] = []) {
  return [...new Set([workspace, ...dirs.values(), ...extra])]
}

/**
 * Reply "once" to a permission request, retrying transient transport drops.
 * A dropped pooled socket must not strand the request while the agent waits.
 * When shouldContinue returns false the reply stops before the next attempt, so
 * disabling auto-approve cancels an in-flight retry. Its message is not
 * transient on purpose, so the retry helper stops instead of looping.
 */
export async function replyOnce(
  client: KiloClient,
  requestID: string,
  directory: string,
  shouldContinue?: () => boolean,
): Promise<boolean> {
  const signal = AbortSignal.timeout(8_000)
  try {
    await retry(() => {
      if (shouldContinue && !shouldContinue()) throw new Error(CANCELLED)
      return client.permission.reply({ requestID, directory, reply: "once" }, { throwOnError: true, signal })
    })
    return true
  } catch (error) {
    if (error instanceof Error && error.message === CANCELLED) return false
    if (shouldContinue && !shouldContinue()) return false
    if (isNotFoundError(error, true) || transient(error) || signal.aborted) {
      const settled = await permissionSettled(client, directory, requestID).catch(() => false)
      return settled && (shouldContinue?.() ?? true)
    }
    console.error("[Dustcode] permission-handler: failed to reply once:", error)
    return false
  }
}

export function recoverablePermissions(
  perms: RecoverablePermission[],
  tracked: Set<string>,
  seen: Set<string>,
  claimed: (requestID: string) => boolean = () => false,
) {
  return perms.filter((perm) => {
    if (seen.has(perm.id)) return false
    seen.add(perm.id)
    if (claimed(perm.id)) return false
    return tracked.has(perm.sessionID)
  })
}

/** Share the automatic approval gate between live events and recovered requests. */
export async function sendPermissionRequest(ctx: PermissionContext, perm: RecoverablePermission, dir: string) {
  const valid = () =>
    ctx.current?.() !== false &&
    ctx.allowsRequest?.(perm.sessionID, dir) !== false &&
    !ctx.isPermissionResponseClaimed?.(perm.id) &&
    ctx.getPermissionDirectory(perm.id) === dir &&
    ctx.getPermissionSession(perm.id) === perm.sessionID
  if (!isAbsolute(dir) || !perm.sessionID || !valid()) return
  if (ctx.autoApprove) {
    const handled = await ctx.autoApprove(perm, dir).catch((error: unknown) => {
      console.error("[Dustcode] permission-handler: automatic approval failed:", error)
      return false
    })
    if (handled) {
      if (ctx.current?.() !== false && ctx.shown?.delete(perm.id)) {
        ctx.postMessage({
          type: "permissionResolved",
          permissionID: perm.id,
          sessionID: perm.sessionID,
          response: "once",
        })
      }
      return
    }
    if (!valid()) return
  }
  ctx.shown?.set(perm.id, { directory: dir, sessionID: perm.sessionID })
  ctx.postMessage({
    type: "permissionRequest",
    permission: {
      id: perm.id,
      sessionID: perm.sessionID,
      toolName: perm.permission,
      patterns: perm.patterns,
      always: perm.always,
      args: perm.metadata,
      message: `Permission required: ${perm.permission}`,
      tool: perm.tool,
    },
  })
}

/**
 * Handle permission response from the webview.
 * Calls saveAlwaysRules first (if any), then reply — sequentially to avoid races.
 */
export async function handlePermissionResponse(
  ctx: PermissionContext,
  permissionId: string,
  sessionID: string,
  response: PermissionResponse,
  approvedAlways: string[],
  deniedAlways: string[],
  feedback?: string,
  sessionPattern?: string,
): Promise<void> {
  const client = ctx.client
  if (!client) {
    ctx.postMessage({ type: "permissionError", permissionID: permissionId })
    return
  }

  const dir = ctx.getPermissionDirectory(permissionId)
  if (
    !sessionID ||
    !dir ||
    !isAbsolute(dir) ||
    ctx.getPermissionSession(permissionId) !== sessionID ||
    ctx.allowsRequest?.(sessionID, dir) === false
  ) {
    if (!dir && ctx.shown?.get(permissionId)?.sessionID === sessionID) ctx.recover?.()
    ctx.postMessage({ type: "permissionError", permissionID: permissionId, reason: REQUEST_ROUTE_ERROR })
    return
  }

  const run =
    ctx.runPermissionResponse ??
    ((_requestID: string, _sessionID: string, action: () => Promise<PermissionResponseResult>) => action())
  const action = async (): Promise<PermissionResponseResult> => {
    if (
      ctx.current?.() === false ||
      ctx.getPermissionDirectory(permissionId) !== dir ||
      ctx.getPermissionSession(permissionId) !== sessionID ||
      ctx.allowsRequest?.(sessionID, dir) === false
    )
      return { kind: "error" }

    const { error, saved } = await respondToPermission(client, {
      requestID: permissionId,
      directory: dir,
      reply: response,
      approvedAlways,
      deniedAlways,
      message: feedback,
      ...(sessionPattern !== undefined && { sessionGrant: { sessionID, pattern: sessionPattern } }),
    })
    if (ctx.current?.() === false) {
      ctx.recover?.()
      return { kind: "error" }
    }
    if (error) {
      if (isNotFoundError(error)) {
        ctx.clearPermissionDirectory(permissionId)
        void fetchAndSendPendingPermissions(ctx)
        return { kind: "stale" }
      }
      // A lost reply or rule-save response does not mean the request is still pending.
      if (canCheck(error, saved) && (await permissionSettled(client, dir, permissionId).catch(() => false))) {
        if (ctx.current?.() === false) {
          ctx.recover?.()
          return { kind: "error" }
        }
        ctx.clearPermissionDirectory(permissionId)
        void fetchAndSendPendingPermissions(ctx)
        return { kind: "stale" }
      }
      console.error("[Dustcode] KiloProvider: Failed to respond to permission:", error)
      return { kind: "error" }
    }
    ctx.clearPermissionDirectory(permissionId)
    return { kind: "resolved", sessionID, response }
  }

  const result = await run(permissionId, sessionID, action).catch((error: unknown) => {
    console.error("[Dustcode] KiloProvider: Failed to process permission response:", error)
    return { kind: "error" } as const
  })
  if (result.kind !== "error") ctx.shown?.delete(permissionId)
  if (result.kind === "error") {
    ctx.postMessage({ type: "permissionError", permissionID: permissionId })
    return
  }
  if (result.kind === "stale") {
    ctx.postMessage({ type: "permissionError", permissionID: permissionId, stale: true })
    return
  }
  ctx.postMessage({
    type: "permissionResolved",
    permissionID: permissionId,
    sessionID: result.sessionID,
    response: result.response,
  })
}

async function scan(ctx: PermissionContext, client: KiloClient, dirs: string[]) {
  const seen = new Set<string>()
  const scanned = new Map<string, Set<string>>()
  const pending: Array<{ perm: RecoverablePermission; dir: string }> = []
  for (const dir of dirs) {
    if (ctx.current?.() === false) return
    if (!isAbsolute(dir)) continue
    const signal = AbortSignal.timeout(5_000)
    const result = await retry(() => client.permission.list({ directory: dir }, { throwOnError: true, signal })).catch(
      (err: unknown) => {
        console.error(`[Dustcode] KiloProvider: Failed to fetch pending permissions for ${dir}:`, err)
      },
    )
    if (!result?.data) continue
    // Other panels may own requests this panel cannot show; retain all IDs for pruning.
    scanned.set(dir, new Set(result.data.map((perm) => perm.id)))
    const eligible = recoverablePermissions(
      result.data.filter((perm) => ctx.allowsRequest?.(perm.sessionID, dir) !== false),
      ctx.trackedSessionIds,
      seen,
      ctx.isPermissionResponseClaimed,
    )
    for (const perm of eligible) pending.push({ perm, dir })
  }
  return { scanned, pending }
}

function reconcile(ctx: PermissionContext, shown: Map<string, Route>, scanned: Map<string, Set<string>>) {
  for (const [id, item] of shown) {
    if (scanned.get(item.directory)?.has(id) !== false) continue
    if (ctx.allowsRequest?.(item.sessionID, item.directory) === false) continue
    if (ctx.shown?.get(id) !== item) continue
    ctx.shown?.delete(id)
    ctx.postMessage({ type: "permissionError", permissionID: id, stale: true })
  }
}

/**
 * Fetch all pending permissions from the backend and forward any that belong
 * to tracked sessions to the webview. Called after SSE reconnects and after
 * loading messages for a session so that missed permission.asked events are
 * recovered instead of leaving the server blocked indefinitely.
 */
export async function fetchAndSendPendingPermissions(ctx: PermissionContext): Promise<void> {
  const client = ctx.client
  if (!client) return
  const current = ctx.current ?? (() => true)
  try {
    recovery: while (current()) {
      const shown = new Map(ctx.shown)
      const dirs = recoveryDirs(ctx.getWorkspaceDirectory(), ctx.sessionDirectories, [
        ...(ctx.extraDirectories?.() ?? []),
        ...Array.from(shown.values(), (item) => item.directory),
      ])
      const revision = ctx.getPermissionRevision()
      const result = await scan(ctx, client, dirs)
      if (!result || !current()) return
      if (ctx.getPermissionRevision() !== revision) continue
      reconcile(ctx, shown, result.scanned)
      for (const { perm, dir } of result.pending) {
        if (!current()) return
        if (ctx.getPermissionRevision() !== revision) continue recovery
        if (ctx.allowsRequest?.(perm.sessionID, dir) === false) continue
        ctx.recordPermissionDirectory(perm.id, dir, perm.sessionID)
        await sendPermissionRequest(ctx, perm, dir)
      }
      if (!current()) return
      if (ctx.getPermissionRevision() !== revision) continue
      for (const [dir, ids] of result.scanned) ctx.prunePermissionDirectories(ids, new Set([dir]))
      return
    }
  } catch (error) {
    console.error("[Dustcode] KiloProvider: Failed to fetch pending permissions:", error)
  }
}
