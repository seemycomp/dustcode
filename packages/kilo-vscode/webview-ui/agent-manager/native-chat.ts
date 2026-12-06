import type { AgentManagerSidebarTarget, ForkDraft, WebviewMessage } from "../src/types/messages"

/** Native activation is user intent, not a side effect of management selection. */
export function createNativeChat(post: (message: WebviewMessage) => void) {
  const additions = new Map<string, { project: string; worktree: string; exclusive: boolean }>()
  const worktrees = new Map<string, { seen: Set<string>; count: number }>()
  const open = (projectId: string | undefined, sessionId: string) => {
    if (!projectId) return
    post({ type: "agentManager.openSessionInTab", projectId, sessionId })
  }
  const settle = (project: string | undefined, worktree: string | undefined, id: string | undefined) => {
    if (!id) return
    const pending = additions.get(id)
    if (!pending || pending.project !== project || pending.worktree !== worktree) return
    additions.delete(id)
    return pending
  }
  return {
    open,
    draft: (projectId: string, worktreeId: string | null) =>
      post({ type: "agentManager.openDraftInTab", projectId, worktreeId }),
    activate: (target: AgentManagerSidebarTarget) => {
      if (target.kind === "session") open(target.projectId, target.sessionId)
    },
    add: (project: string | undefined, worktree: string, exclusive = false) => {
      if (!project) return
      const requestId = crypto.randomUUID()
      additions.set(requestId, { project, worktree, exclusive })
      post({ type: "agentManager.addSessionToWorktree", projectId: project, worktreeId: worktree, requestId })
      return requestId
    },
    added: (project: string | undefined, worktree: string, session: string, requestId?: string) => {
      const pending = settle(project, worktree, requestId)
      if (!pending) return
      open(project, session)
      return pending.exclusive
    },
    failed: (project: string | undefined, worktree: string | undefined, requestId?: string) =>
      settle(project, worktree, requestId),
    create: (project: string, existing: string[], count = 1) =>
      worktrees.set(project, { seen: new Set(existing), count }),
    setup: (project: string | undefined, worktree: string | undefined, session: string | undefined, status: string) => {
      if (!project) return
      const pending = worktrees.get(project)
      if (!pending) return
      if (status === "error") return worktrees.delete(project)
      if (status !== "ready" || !worktree || !session || pending.seen.has(worktree)) return
      pending.seen.add(worktree)
      pending.count -= 1
      if (!pending.count) worktrees.delete(project)
      open(project, session)
    },
  }
}

export function chatForks(
  post: (message: WebviewMessage) => void,
  start: (key: string) => string | undefined,
  project: () => string | undefined,
  worktree: () => string | undefined,
) {
  const send = (
    projectId: string | undefined,
    worktreeId: string | undefined,
    sessionId: string,
    point: { messageId?: string; throughMessageId?: string } = {},
  ) => {
    const requestId = start(JSON.stringify([projectId, sessionId]))
    if (requestId) post({ type: "agentManager.forkSession", projectId, sessionId, worktreeId, requestId, ...point })
  }
  return {
    message: (id: string, messageId?: string) => send(project(), worktree(), id, { messageId }),
    response: (id: string, throughMessageId: string) => send(project(), worktree(), id, { throughMessageId }),
    history: (id: string, tree: string | null, session: string) => send(id, tree ?? undefined, session),
    prompt: (draft: ForkDraft, requestId: string) => {
      const projectId = project()
      if (projectId)
        post({ type: "agentManager.openDraftInTab", projectId, worktreeId: worktree() ?? null, draft, requestId })
    },
  }
}

export function insertFork(ids: string[], source: string, id: string) {
  if (ids.includes(id)) return ids
  const index = ids.indexOf(source)
  return index < 0 ? [...ids, id] : [...ids.slice(0, index + 1), id, ...ids.slice(index + 1)]
}
