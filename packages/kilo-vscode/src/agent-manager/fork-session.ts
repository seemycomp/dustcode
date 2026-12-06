import type { KiloClient, Session } from "@kilocode/sdk/v2/client"
import { getErrorMessage } from "../kilo-provider-utils"
import { TelemetryProxy, TelemetryEventName } from "../services/telemetry"
import type { WorktreeStateManager } from "./WorktreeStateManager"
import { PLATFORM } from "./constants"
import { recordForkHandoff } from "./fork-handoff"
import type { AgentManagerSessionForkedMessage, ForkSessionRequest } from "../../webview-ui/src/types/messages"
import type { ProjectMessageDeps } from "./project/messages"

export interface ForkContext {
  getClient: () => KiloClient
  state: WorktreeStateManager | undefined
  directory: string | undefined
  postError: (message: string) => void
  registerWorktreeSession: (sessionId: string, directory: string) => void
  pushState: () => void
  notifyForked: (session: Session, forkedFromId: string, worktreeId?: string) => void | Promise<void>
  registerSession: (session: Session) => void
  log: (...args: unknown[]) => void
}

export function openFork(
  open: ProjectMessageDeps["native"],
  post: (msg: AgentManagerSessionForkedMessage) => void,
  projectId?: string,
  requestId?: string,
): ForkContext["notifyForked"] {
  return async (session, forkedFromId, worktreeId) => {
    if (!projectId || !open) throw new Error("Native chat tabs are unavailable.")
    await open({ type: "agentManager.openSessionInTab", projectId, sessionId: session.id }, () => true)
    post({ type: "agentManager.sessionForked", projectId, requestId, sessionId: session.id, forkedFromId, worktreeId })
  }
}

export function forkRequest(msg: ForkSessionRequest, ctx: ForkContext): Promise<null> {
  return forkSession(ctx, msg.sessionId, msg.worktreeId, msg.messageId, msg.throughMessageId).catch((err: unknown) => {
    ctx.postError(getErrorMessage(err))
    return null
  })
}

/**
 * Fork a session via the CLI backend, register the new session in state,
 * and notify the webview.
 *
 * Pure orchestration — no vscode imports.
 */
export async function forkSession(
  ctx: ForkContext,
  sessionId: string,
  worktreeId?: string,
  messageId?: string,
  throughMessageId?: string,
): Promise<null> {
  let client: KiloClient
  try {
    client = ctx.getClient()
  } catch (err) {
    ctx.log("forkSession: client not available:", err)
    ctx.postError("Not connected to CLI backend")
    return null
  }

  const directory = (() => {
    if (!worktreeId || !ctx.state) return ctx.directory
    return ctx.state.getWorktree(worktreeId)?.path ?? ctx.directory
  })()

  let forked: Session
  try {
    const scope = { sessionID: sessionId, directory }
    const point = throughMessageId ? await boundary(client, scope, throughMessageId) : messageId
    const input = { ...scope, ...(point ? { messageID: point } : {}) }
    const { data } = await client.session.fork(input, { throwOnError: true })
    forked = data
  } catch (error) {
    const err = getErrorMessage(error)
    ctx.postError(`Failed to fork session: ${err}`)
    TelemetryProxy.capture(TelemetryEventName.AGENT_MANAGER_SESSION_ERROR, {
      source: PLATFORM,
      error: err,
      context: "forkSession",
      sessionId,
    })
    return null
  }

  if (ctx.state) {
    ctx.state.addSession(forked.id, worktreeId ?? null)
    if (worktreeId && directory) ctx.registerWorktreeSession(forked.id, directory)
  }

  await recordForkHandoff({ client, sessionId: forked.id, directory }).catch((err) => {
    ctx.log("forkSession: failed to record fork handoff:", getErrorMessage(err))
  })

  ctx.pushState()
  ctx.registerSession(forked)
  await ctx.notifyForked(forked, sessionId, worktreeId)
  ctx.log(`Forked session ${sessionId} → ${forked.id}${worktreeId ? ` in worktree ${worktreeId}` : ""}`)
  return null
}

// The CLI's messageID is exclusive. Resolve it on the host so a partial or
// stale transcript cannot accidentally fork all the later turns.
async function boundary(client: KiloClient, scope: { sessionID: string; directory?: string }, id: string) {
  const { data } = await client.session.messages({ ...scope, limit: 0 }, { throwOnError: true })
  const ordered = [...data].sort((a, b) => (a.info.id < b.info.id ? -1 : a.info.id > b.info.id ? 1 : 0))
  const index = ordered.findIndex(({ info }) => info.id === id && info.role === "assistant" && !!info.time.completed)
  if (index < 0) throw new Error("This response could not be found or is not complete.")
  return ordered.at(index + 1)?.info.id
}
