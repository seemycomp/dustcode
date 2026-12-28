import type { Session } from "@kilocode/sdk/v2/client"
import { sessionToWebview } from "../kilo-provider-utils"
import { resolvePlacement } from "./project/placement"
import type { ProjectContexts } from "./project/contexts"
import type { AgentManagerOutMessage } from "./types"
import { canonicalizePath, samePath } from "./project/paths"
import type { ProjectContext } from "./project/context"
import type { ProjectInitResult } from "./project/context"
import type { ProjectRouteService } from "./project/route"
import type { ProjectMessageDeps } from "./project/messages"
import type { SessionProvider } from "./host"
import type { AgentHistory } from "./history"

type Deps = {
  busy: Set<string>
  removed: Set<string>
  contexts: ProjectContexts
  history?: Pick<AgentHistory, "event">
  closeBrowser?: (sessionId: string) => void
  post: (message: AgentManagerOutMessage) => void
  relocate?: (projectId: string, sessionId: string, directory: string, generation: number) => void
  transfer?: Pick<NonNullable<ProjectMessageDeps["transfer"]>, "sessions" | "closeBrowser">
}

type Event = { type?: string; properties?: { info?: Session; sessionID?: string } }

export async function persistCreatedSession(
  id: string,
  directory: string,
  deps: {
    contexts: ProjectContexts
    ready: (ctx: ProjectContext) => Promise<ProjectInitResult>
    routes?: ProjectRouteService
    push: (ctx: ProjectContext) => void
    info?: Session
  },
): Promise<void> {
  const path = canonicalizePath(directory)
  // A standalone chat can create a session before the panel discovers the workspace.
  deps.contexts.pinned()
  const ctx = deps.contexts.byDirectory(path)
  if (!ctx) return
  const generation = ctx.generation
  const result = await deps.ready(ctx)
  if (!result.ok || !result.current || !ctx.isCurrent(generation))
    throw new Error("The conversation's project is not ready.")
  const state = ctx.stateManager()
  if (state.sessionPlacement(id) === undefined) state.addSession(id, state.findWorktreeByPath(path)?.id ?? null)
  deps.routes?.registerProject(ctx.id, ctx.root, generation)
  deps.routes?.registerSession({ projectId: ctx.id, sessionId: id }, path, generation)
  await state.flush()
  if (!ctx.isCurrent(generation)) return
  if (deps.info?.id === id && deps.info.parentID == null) {
    if (!stale(deps.info, ctx)) updateView(deps.info, ctx)
  } else ctx.invalidateSessions()
  deps.push(ctx)
}

function known(ctx: ProjectContext, id: string, sessions?: SessionProvider): boolean {
  return (
    ctx.hasLiveSession(id) ||
    ctx.peekState()?.sessionPlacement(id) !== undefined ||
    sessions?.routeSessionDirectoryFor?.({ projectId: ctx.id, sessionId: id }) !== undefined
  )
}

function remove(id: string, deps: Deps, projectId: string): void {
  const sessions = deps.transfer?.sessions()
  deps.removed.add(JSON.stringify([projectId, id]))
  // Raw-ID resources are shared; a qualified deletion cannot clear another owner's state.
  if (![...deps.contexts.values()].some((ctx) => ctx.id !== projectId && known(ctx, id, sessions))) {
    deps.removed.add(id)
    deps.busy.delete(id)
    const close = deps.closeBrowser ?? deps.transfer?.closeBrowser
    close?.(id)
    sessions?.clearSessionDirectory(id)
  }
  for (const ctx of deps.contexts.values()) {
    if (ctx.id !== projectId) continue
    const known = ctx.hasLiveSession(id)
    ctx.peekState()?.forgetSession(id)
    deps.transfer?.sessions()?.unregisterSessionRoute?.({ projectId: ctx.id, sessionId: id })
    if (!known) continue
    ctx.removeLiveSession(id)
    deps.post({ type: "agentManager.projectSessions", projectId: ctx.id, sessions: [...ctx.sessions()] })
  }
}

/** An event directory is authoritative; missing directories require unique known membership. */
export function sessionProject(
  id: string,
  directory: string | undefined,
  contexts: ProjectContexts,
  sessions?: SessionProvider,
  removed?: ReadonlySet<string>,
): string | undefined {
  const dir = directory && canonicalizePath(directory)
  const matches = (path: string) => !!directory && !!dir && (samePath(path, directory) || samePath(path, dir))
  const owners = [...contexts.values()].filter((ctx) => {
    if (!dir) return known(ctx, id, sessions) || removed?.has(JSON.stringify([ctx.id, id]))
    const route = sessions?.routeSessionDirectoryFor?.({ projectId: ctx.id, sessionId: id })
    return (
      matches(ctx.root) ||
      ctx
        .peekState()
        ?.getWorktrees()
        .some((tree) => tree.path && matches(tree.path)) ||
      (route !== undefined && matches(route))
    )
  })
  if (owners.length === 1) return owners.at(0)?.id
}

function reroute(info: Session, ctx: ProjectContext, deps: Deps): void {
  const provider = deps.transfer?.sessions()
  provider?.clearSessionDirectory(info.id)
  provider?.registerSessionRoute?.({ projectId: ctx.id, sessionId: info.id }, info.directory, ctx.generation)
  deps.relocate?.(ctx.id, info.id, info.directory, ctx.generation)
}

function transferred(info: Session, ctx: ProjectContext, deps: Deps): void {
  const epoch = info.metadata?.["kilocode.transfer"]
  if (
    !epoch ||
    typeof epoch !== "object" ||
    !("directory" in epoch) ||
    typeof epoch.directory !== "string" ||
    !samePath(epoch.directory, info.directory)
  )
    return
  const state = ctx.peekState()
  const tree = state?.findWorktreeByPath(info.directory)
  if (!tree || state?.sessionPlacement(info.id) === tree.id) return
  if (info.parentID != null) {
    reroute(info, ctx, deps)
    return
  }
  state?.transferSession(info.id, tree.id)
  const close = deps.closeBrowser ?? deps.transfer?.closeBrowser
  close?.(info.id)
  reroute(info, ctx, deps)
}

function upsert(info: Session, deps: Deps, projectId?: string): void {
  if (deps.removed.has(info.id)) return
  const dir = info.directory
  if (!info.time || !dir) return
  const ctx = projectId
    ? [...deps.contexts.values()].find((ctx) => ctx.id === projectId)
    : ([...deps.contexts.values()].find((ctx) => ctx.peekState()?.sessionPlacement(info.id) !== undefined) ??
      deps.contexts.byDirectory(dir) ??
      deps.contexts.byDirectory(canonicalizePath(dir)))
  if (!ctx || ctx.lifecycle !== "ready") return
  if (deps.removed.has(JSON.stringify([ctx.id, info.id]))) return
  if (stale(info, ctx)) return
  transferred(info, ctx, deps)
  if (info.parentID != null || !updateView(info, ctx)) return
  ctx.invalidateSessions()
  deps.post({ type: "agentManager.projectSessions", projectId: ctx.id, sessions: [...ctx.sessions()] })
}

function stale(info: Session, ctx: ProjectContext): boolean {
  const previous = ctx.sessions().find((session) => session.id === info.id)
  return previous !== undefined && Date.parse(previous.updatedAt) > info.time.updated
}

function updateView(info: Session, ctx: ProjectContext): boolean {
  const placement = resolvePlacement(ctx, info.id, info.directory)
  if (!placement) return false
  ctx.upsertSession({ ...sessionToWebview(info), worktreeId: placement.worktreeId })
  return true
}

export function handleSessionLifecycle(event: unknown, deps: Deps, directory?: string): void {
  const ev = event as Event
  if (ev.type === "session.error") {
    if (ev.properties?.sessionID) deps.busy.delete(ev.properties.sessionID)
    return
  }
  const info = ev.properties?.info
  const id = ev.properties?.sessionID ?? info?.id
  const owner = id
    ? sessionProject(id, directory ?? info?.directory, deps.contexts, deps.transfer?.sessions(), deps.removed)
    : undefined
  if (ev.type === "session.deleted") {
    if (!id || !owner) return
    remove(id, deps, owner)
    deps.history?.event(event, owner)
    return
  }
  if (!info) return
  if (ev.type === "session.created") {
    deps.removed.delete(info.id)
    if (owner) deps.removed.delete(JSON.stringify([owner, info.id]))
  }
  upsert(info, deps, owner)
  deps.history?.event(event, owner)
}
