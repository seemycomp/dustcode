/**
 * Question handlers — extracted from KiloProvider.
 *
 * Manages question reply and reject flows from the tool question UI,
 * plus recovery of pending questions after SSE reconnections or child-session syncs.
 * No vscode dependency.
 */

import type { KiloClient, QuestionRequest } from "@kilocode/sdk/v2/client"
import { isAbsolute } from "node:path"
import { isNotFoundError } from "./not-found"
import { REQUEST_ROUTE_ERROR } from "./permission-handler"

export interface QuestionContext {
  readonly client: KiloClient | null
  readonly currentSessionId: string | undefined
  readonly trackedSessionIds: Set<string>
  readonly sessionDirectories: ReadonlyMap<string, string>
  readonly extraDirectories?: () => string[]
  postMessage(msg: unknown): void
  getWorkspaceDirectory(sessionId?: string): string
  recordQuestionDirectory(requestID: string, directory: string, sessionID: string): void
  getQuestionDirectory(requestID: string): string | undefined
  getQuestionSession(requestID: string): string | undefined
  allowsRequest?(sessionID: string, directory: string): boolean
  clearQuestionDirectory(requestID: string): void
  getQuestionRevision(): number
  pruneQuestionDirectories(active: Set<string>, dirs: Set<string>): void
}

interface QuestionRecovery {
  readonly seen: Set<string>
  readonly complete: boolean
}

type QuestionRoute = { kind: "retry"; dir: string } | { kind: "stale" } | { kind: "failed" }
type Target = { id: string; dir: string; sid: string }

async function scan(ctx: QuestionContext, client: KiloClient, dirs: Set<string>, target?: Target) {
  const seen = new Set<string>()
  const scanned = new Map<string, Set<string>>()
  const failed = new Set<string>()
  const pending: Array<{ question: QuestionRequest; dir: string }> = []
  for (const dir of dirs) {
    if (!isAbsolute(dir)) continue
    const { data, error } = await client.question
      .list({ directory: dir })
      .catch((error: unknown) => ({ data: undefined, error }))
    if (error || !data) {
      failed.add(dir)
      console.error(`[Dustcode] KiloProvider: Failed to fetch pending questions for ${dir}:`, error)
      continue
    }
    scanned.set(dir, new Set(data.map((q) => q.id)))
    for (const q of data) {
      if (ctx.allowsRequest?.(q.sessionID, dir) === false || (q.id === target?.id && q.sessionID !== target.sid)) {
        if (q.id === target?.id) failed.add(dir)
        continue
      }
      if (seen.has(q.id)) continue
      seen.add(q.id)
      if (q.id === target?.id || ctx.trackedSessionIds.has(q.sessionID)) pending.push({ question: q, dir })
    }
  }
  return { seen, scanned, pending, complete: failed.size === 0 }
}

async function recover(
  ctx: QuestionContext,
  requestID: string,
  directory: string,
  sid: string,
): Promise<QuestionRoute> {
  const result = await fetchAndSendPendingQuestions(ctx, { id: requestID, dir: directory, sid })
  if (!result) return { kind: "failed" }
  if (result.seen.has(requestID)) {
    const dir = ctx.getQuestionDirectory(requestID)
    return dir ? { kind: "retry", dir } : { kind: "failed" }
  }
  // Absence only proves staleness when every directory was scanned.
  if (!result.complete) return { kind: "failed" }
  ctx.clearQuestionDirectory(requestID)
  ctx.postMessage({ type: "questionResolved", requestID })
  return { kind: "stale" }
}

/**
 * Fetch all pending questions from the backend and forward any that belong
 * to tracked sessions to the webview. Mirrors fetchAndSendPendingPermissions —
 * called after child-session sync and after SSE reconnects so missed
 * question.asked events don't leave the server blocked indefinitely.
 */
export async function fetchAndSendPendingQuestions(
  ctx: QuestionContext,
  target?: Target,
): Promise<QuestionRecovery | undefined> {
  const client = ctx.client
  if (!client) return
  try {
    for (;;) {
      const dirs = new Set<string>([
        ctx.getWorkspaceDirectory(),
        ...ctx.sessionDirectories.values(),
        ...(ctx.extraDirectories?.() ?? []),
        ...(target ? [target.dir] : []),
      ])
      const revision = ctx.getQuestionRevision()
      const { seen, scanned, pending, complete } = await scan(ctx, client, dirs, target)
      if (ctx.getQuestionRevision() !== revision) continue
      for (const item of pending) {
        if (ctx.allowsRequest?.(item.question.sessionID, item.dir) === false) continue
        ctx.recordQuestionDirectory(item.question.id, item.dir, item.question.sessionID)
        // The omitted request is mid-reply; its card is still visible, so
        // reposting it would only churn the webview.
        if (item.question.id === target?.id) continue
        ctx.postMessage({
          type: "questionRequest",
          question: {
            id: item.question.id,
            sessionID: item.question.sessionID,
            questions: item.question.questions,
            blocking: item.question.blocking,
            tool: item.question.tool,
          },
        })
      }
      for (const [dir, ids] of scanned) ctx.pruneQuestionDirectories(ids, new Set([dir]))
      return { seen, complete }
    }
  } catch (error) {
    console.error("[Dustcode] KiloProvider: Failed to fetch pending questions:", error)
  }
}

function owner(ctx: QuestionContext, id: string, sessionID?: string): Target | undefined {
  const sid = ctx.getQuestionSession(id)
  const dir = ctx.getQuestionDirectory(id)
  if (
    !sid ||
    !dir ||
    !isAbsolute(dir) ||
    (sessionID !== undefined && sessionID !== sid) ||
    ctx.allowsRequest?.(sid, dir) === false
  ) return undefined
  return { id, sid, dir }
}

async function resolve(
  ctx: QuestionContext,
  requestID: string,
  sessionID: string | undefined,
  operation: "reply to" | "reject",
  request: (question: KiloClient["question"], directory: string) => Promise<unknown>,
): Promise<boolean> {
  if (!ctx.client) {
    ctx.postMessage({ type: "questionError", requestID })
    return false
  }

  const target = owner(ctx, requestID, sessionID)
  if (!target) {
    ctx.postMessage({ type: "questionError", requestID, reason: REQUEST_ROUTE_ERROR })
    return false
  }
  const { dir, sid } = target

  try {
    await request(ctx.client.question, dir)
    ctx.clearQuestionDirectory(requestID)
    return true
  } catch (error) {
    const route = isNotFoundError(error, true) ? await recover(ctx, requestID, dir, sid) : undefined
    if (route?.kind === "stale") return false
    if (route?.kind === "retry" && route.dir !== dir) {
      if (owner(ctx, requestID, sid)?.dir !== route.dir) {
        ctx.postMessage({ type: "questionError", requestID, reason: REQUEST_ROUTE_ERROR })
        return false
      }
      try {
        await request(ctx.client.question, route.dir)
        ctx.clearQuestionDirectory(requestID)
        return true
      } catch (retry) {
        console.error(`[Dustcode] KiloProvider: Failed to ${operation} recovered question:`, retry)
        ctx.postMessage({ type: "questionError", requestID })
        return false
      }
    }
    console.error(`[Dustcode] KiloProvider: Failed to ${operation} question:`, error)
    ctx.postMessage({ type: "questionError", requestID })
    return false
  }
}

/** Handle question reply from the webview. */
export async function handleQuestionReply(
  ctx: QuestionContext,
  requestID: string,
  answers: string[][],
  sessionID?: string,
  begin?: (directory: string) => () => void,
): Promise<boolean> {
  return resolve(ctx, requestID, sessionID, "reply to", async (question, directory) => {
    const cancel = begin?.(directory)
    try {
      return await question.reply({ requestID, answers, directory }, { throwOnError: true })
    } catch (error) {
      cancel?.()
      throw error
    }
  })
}

/** Handle question reject (dismiss) from the webview. */
export async function handleQuestionReject(
  ctx: QuestionContext,
  requestID: string,
  sessionID?: string,
): Promise<boolean> {
  return resolve(ctx, requestID, sessionID, "reject", (question, directory) =>
    question.reject({ requestID, directory }, { throwOnError: true }),
  )
}
