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

export interface PermissionContext {
  readonly client: KiloClient | null
  readonly currentSessionId: string | undefined
  readonly trackedSessionIds: Set<string>
  readonly sessionDirectories: ReadonlyMap<string, string>
  readonly extraDirectories?: () => string[]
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
export async function sendPermissionRequest(ctx: PermissionContext, perm: RecoverablePermission, dir?: string) {
  if (ctx.isPermissionResponseClaimed?.(perm.id)) return
  if (dir && (!isAbsolute(dir) || ctx.allowsRequest?.(perm.sessionID, dir) === false)) return
  if (
    dir &&
    ctx.autoApprove &&
    perm.sessionID &&
    ctx.getPermissionDirectory(perm.id) === dir &&
    ctx.getPermissionSession(perm.id) === perm.sessionID
  ) {
    const handled = await ctx.autoApprove(perm, dir).catch((error: unknown) => {
      console.error("[Dustcode] permission-handler: automatic approval failed:", error)
      return false
    })
    if (handled || ctx.getPermissionDirectory(perm.id) !== dir || ctx.isPermissionResponseClaimed?.(perm.id)) return
  }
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
    ctx.postMessage({ type: "permissionError", permissionID: permissionId, reason: REQUEST_ROUTE_ERROR })
    return
  }

  const run =
    ctx.runPermissionResponse ??
    ((_requestID: string, _sessionID: string, action: () => Promise<PermissionResponseResult>) => action())
  const action = async (): Promise<PermissionResponseResult> => {
    if (
      ctx.getPermissionDirectory(permissionId) !== dir ||
      ctx.getPermissionSession(permissionId) !== sessionID ||
      ctx.allowsRequest?.(sessionID, dir) === false
    ) return { kind: "error" }

    const { error, saved } = await respondToPermission(client, {
      requestID: permissionId,
      directory: dir,
      reply: response,
      approvedAlways,
      deniedAlways,
      message: feedback,
      ...(sessionPattern !== undefined && { sessionGrant: { sessionID, pattern: sessionPattern } }),
    })
    if (error) {
      if (isNotFoundError(error)) {
        ctx.clearPermissionDirectory(permissionId)
        void fetchAndSendPendingPermissions(ctx)
        return { kind: "stale" }
      }
      // An aborted rule save may still complete on the server. If the request
      // is no longer pending it was applied, so report stale instead of
      // letting the user retry with a decision that could conflict with it.
      if (saved && (await permissionSettled(client, dir, permissionId))) {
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

/**
 * Fetch all pending permissions from the backend and forward any that belong
 * to tracked sessions to the webview. Called after SSE reconnects and after
 * loading messages for a session so that missed permission.asked events are
 * recovered instead of leaving the server blocked indefinitely.
 */
export async function fetchAndSendPendingPermissions(ctx: PermissionContext): Promise<void> {
  const client = ctx.client
  if (!client) return
  try {
    const dirs = recoveryDirs(ctx.getWorkspaceDirectory(), ctx.sessionDirectories, ctx.extraDirectories?.() ?? [])

    recovery: for (;;) {
      const revision = ctx.getPermissionRevision()
      const seen = new Set<string>()
      const scanned = new Map<string, Set<string>>()
      const pending: Array<{ perm: RecoverablePermission; dir: string }> = []
      for (const dir of dirs) {
        if (!isAbsolute(dir)) continue
        let data: RecoverablePermission[] | undefined
        try {
          data = await retry(() => client.permission.list({ directory: dir }, { throwOnError: true })).then(
            (result) => result.data,
          )
        } catch (error) {
          console.error(`[Dustcode] KiloProvider: Failed to fetch pending permissions for ${dir}:`, error)
          continue
        }
        if (!data) continue
        // The origin cache is shared; another panel can own requests this panel cannot show.
        scanned.set(dir, new Set(data.map((perm) => perm.id)))
        for (const perm of recoverablePermissions(
          data.filter((perm) => ctx.allowsRequest?.(perm.sessionID, dir) !== false),
          ctx.trackedSessionIds,
          seen,
          (id) => ctx.isPermissionResponseClaimed?.(id) ?? false,
        ))
          pending.push({ perm, dir })
      }
      if (ctx.getPermissionRevision() !== revision) continue
      for (const { perm, dir } of pending) {
        if (ctx.getPermissionRevision() !== revision) continue recovery
        if (ctx.allowsRequest?.(perm.sessionID, dir) === false) continue
        ctx.recordPermissionDirectory(perm.id, dir, perm.sessionID)
        await sendPermissionRequest(ctx, perm, dir)
      }
      if (ctx.getPermissionRevision() !== revision) continue
      for (const [dir, ids] of scanned) ctx.prunePermissionDirectories(ids, new Set([dir]))
      return
    }
  } catch (error) {
    console.error("[Dustcode] KiloProvider: Failed to fetch pending permissions:", error)
  }
}
