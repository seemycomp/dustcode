/**
 * Project message handlers for the Agent Manager multi-project protocol.
 *
 * Extracted from AgentManagerProvider (file-size cap) and kept free of VS Code
 * imports so the flows are unit-testable. All handlers fail closed: unknown
 * projects leave state untouched.
 */

import { GitOps } from "../GitOps"
import type { Host } from "../host"
import type { AgentManagerInMessage, AgentManagerOutMessage } from "../types"
import type { ProjectRegistry } from "./registry"
import type { ProjectContext, ProjectInitResult } from "./context"
import type { ProjectContexts } from "./contexts"
import { canonicalizePath, projectIdFor, resolveProjectRoot, samePath } from "./paths"
import type { SidebarTarget, SessionRef } from "./route"
import { cloneProject, createProject, defaultParent, onboard, type Onboarding } from "./onboarding"
import { runner } from "./prepare"
import type { AgentHistory } from "../history"
import { sessionToWebview } from "../../kilo-provider-utils"
import type { HistoryOpen } from "../../shared/agent-history"
import type { KiloClient } from "@kilocode/sdk/v2/client"
import { handleTransfer } from "./transfer"
import type { SessionProvider } from "../host"
import { isDeepStrictEqual } from "node:util"
import { deleteHistorySession, type SessionDeletion } from "./delete-session"

const pending = new WeakSet<ProjectMessageDeps>()
const selections = new WeakMap<ProjectMessageDeps, symbol>()
const opens = new WeakMap<ProjectMessageDeps, { ref: string; selection?: symbol }>()

/** Route one session to a directory inside a project via the shared session provider. */
export function routeProjectSession(
  sessions:
    | {
        setSessionDirectory(id: string, directory: string): void
        clearSessionDirectory?(id: string): void
        registerSessionRoute?(ref: SessionRef, directory: string, generation: number): void
      }
    | undefined,
  projectId: string,
  sessionId: string,
  directory: string,
  generation: number,
  clear = false,
): void {
  if (!sessions) return
  if (clear) sessions.clearSessionDirectory?.(sessionId)
  if (!clear) sessions.setSessionDirectory(sessionId, directory)
  sessions.registerSessionRoute?.({ projectId, sessionId }, directory, generation)
}

export interface ProjectMessageDeps {
  deletion?: SessionDeletion
  draft?: (
    request: import("../../../webview-ui/src/types/messages/agent-manager").AgentManagerOpenDraftInTabRequest,
  ) => Promise<void>
  native?: (
    request: import("../../../webview-ui/src/types/messages/agent-manager").AgentManagerOpenSessionInTabRequest,
    current: () => boolean,
  ) => Promise<void>
  history?: AgentHistory
  transfer?: {
    client: (directory: string) => Promise<KiloClient>
    sessions: () => SessionProvider | undefined
    closeBrowser: (id: string) => void
    create: (
      ctx: ProjectContext,
      source: string,
      branch?: string,
    ) => Promise<import("../WorktreeStateManager").Worktree>
    reconnect?: () => Promise<void>
  }
  registry: ProjectRegistry
  contexts: ProjectContexts
  /** Show a folder picker; resolves undefined when cancelled. */
  pickFolder: Host["pickFolder"]
  onboarding: Onboarding["host"]
  /** Re-initialize provider state for a freshly activated context. */
  activate: (ctx: ProjectContext) => void
  /** Clear the applied project when the last project is removed. */
  empty?: () => void
  /** Initialize an expanded background context and push its state. */
  expand: (ctx: ProjectContext) => void
  /** Push the current project snapshots to the webview. */
  push: () => void
  /** Push one project's managed state to the webview. */
  pushState?: (ctx: ProjectContext) => void
  /** Acknowledge an atomically validated sidebar selection. */
  selected: (target: SidebarTarget) => void
  /** Post an outbound message to the webview. */
  post: (message: AgentManagerOutMessage) => void
  /** Show a user-facing error. */
  error: (message: string) => void
  /** Open the Kilo Settings editor, optionally on a tab and project. */
  openSettings: (tab?: string, projectId?: string) => void
  /** Ensure a context's repository state is ready (no-op once initialized). */
  ready: (ctx: ProjectContext, options?: { warm?: boolean }) => Promise<ProjectInitResult>
  /** Route one session to a directory inside a project (session override + project route). */
  routeSession?: (projectId: string, sessionId: string, directory: string, generation: number) => void
  git?: GitOps
  log: (...args: unknown[]) => void
}

async function handleHistoryMessage(m: AgentManagerInMessage, deps: ProjectMessageDeps): Promise<boolean> {
  if (m.type === "deleteSession" && m.projectId !== undefined) {
    await deleteHistorySession(m, deps)
    return true
  }
  if (m.type === "agentManager.openDraftInTab") {
    try {
      if (!deps.draft) throw new Error("Native chat tabs are unavailable. Reload the extension and try again.")
      await deps.draft(m)
      if (m.requestId) deps.post({ type: "promptForked", requestId: m.requestId })
    } catch (err) {
      const message = `Unable to open New Session: ${err instanceof Error ? err.message : String(err)}`
      if (m.requestId) deps.post({ type: "error", projectId: m.projectId, requestId: m.requestId, message })
      else deps.error(message)
    }
    return true
  }
  if (m.type === "agentManager.openSessionInTab") {
    await openNative(m, deps)
    return true
  }
  if (m.type === "agentManager.requestHistory") {
    await deps.history?.request(m)
    return true
  }
  if (m.type === "agentManager.openHistorySession") {
    await openHistory(m, deps)
    return true
  }
  if (m.type === "agentManager.setHistoryExpanded") {
    const ctx = deps.contexts.resolve(m.projectId)
    const state = ctx?.peekState()
    if (!ctx || !state || (m.worktreeId !== null && !state.getWorktree(m.worktreeId))) return true
    state.setHistoryExpanded(m.worktreeId, m.expanded, m.initialize)
    deps.pushState?.(ctx)
    return true
  }
  return false
}

/** Handle a project-management message. Returns true when the message was consumed. */
export async function handleProjectMessage(m: AgentManagerInMessage, deps: ProjectMessageDeps): Promise<boolean> {
  if (m.type === "agentManager.sessionTransfer") {
    await handleTransfer(m, deps)
    return true
  }
  if (await handleHistoryMessage(m, deps)) return true
  if (m.type === "openSettingsPanel") {
    deps.openSettings(m.tab, m.projectId)
    return true
  }
  if (m.type === "agentManager.requestProjects") {
    deps.push()
    return true
  }
  if (m.type === "agentManager.addProject") {
    await addProject(deps)
    return true
  }
  if (m.type === "agentManager.cloneProject") {
    await cloneNewProject(m.url, m.parent, deps)
    return true
  }
  if (m.type === "agentManager.createProject") {
    await createNewProject(m.parent, m.name, deps)
    return true
  }
  if (m.type === "agentManager.requestProjectParent") {
    await postParent(deps)
    return true
  }
  if (m.type === "agentManager.pickProjectParent") {
    const picked = await deps.pickFolder({
      defaultPath: m.defaultPath || undefined,
      title: "Choose the parent folder for the project",
    })
    deps.post({ type: "agentManager.projectParent", parent: picked })
    return true
  }
  if (m.type === "agentManager.removeProject") {
    await removeProject(m.projectId, deps)
    return true
  }
  if (m.type === "agentManager.selectProject") {
    selectProject(m.projectId, deps)
    return true
  }
  if (m.type === "agentManager.activateSelection") {
    await activateSelection(m.target, deps, m.restore === true)
    return true
  }
  if (m.type === "agentManager.openSessionLocally") {
    if (!m.projectId) return false
    await openSessionLocally(m.projectId, m.sessionId, deps)
    return true
  }
  if (m.type === "agentManager.rememberTarget") {
    rememberTarget(m.projectId, m.target, deps)
    return true
  }
  if (m.type === "agentManager.setProjectExpanded") {
    await setExpanded(m.projectId, m.expanded, deps)
    return true
  }
  if (m.type === "agentManager.setProjectOrder") {
    // Always push, so a failed write replaces the webview's optimistic order with the stored one.
    if (Array.isArray(m.order))
      await deps.registry
        .reorder(m.order.filter((id) => typeof id === "string"))
        .catch((err) => deps.log("Failed to save project order:", err))
    deps.push()
    return true
  }
  return false
}

async function openNative(
  m: Extract<AgentManagerInMessage, { type: "agentManager.openSessionInTab" }>,
  deps: ProjectMessageDeps,
): Promise<void> {
  const request = { ...m }
  const ref = JSON.stringify([request.projectId, request.sessionId])
  const previous = opens.get(deps)
  const selection = selections.get(deps)
  const opening = previous?.ref === ref ? previous : { ref, selection }
  opening.selection = selection
  opens.set(deps, opening)
  const current = () => opens.get(deps) === opening && selections.get(deps) === opening.selection
  try {
    if (!deps.native) throw new Error("Native chat tabs are unavailable.")
    await deps.native(request, current)
  } catch (err) {
    if (!current()) return
    const error = err instanceof Error ? err.message : "Could not open this conversation."
    if (request.requestId && request.worktreeId !== undefined)
      deps.post({
        type: "agentManager.historyOpenFailed",
        projectId: request.projectId,
        worktreeId: request.worktreeId,
        requestId: request.requestId,
        error,
      })
    deps.error(error)
  }
}

async function openHistory(request: HistoryOpen, deps: ProjectMessageDeps): Promise<void> {
  const token = Symbol()
  selections.set(deps, token)
  try {
    if (!deps.history) throw new Error("History is unavailable.")
    const target = await deps.history.validate(request)
    if (selections.get(deps) !== token) return
    adoptHistory(target, request.worktreeId, deps)
  } catch (err) {
    if (selections.get(deps) !== token) return
    deps.post({
      type: "agentManager.historyOpenFailed",
      projectId: request.projectId,
      worktreeId: request.worktreeId,
      requestId: request.requestId,
      error: err instanceof Error ? err.message : "Could not open this conversation.",
    })
  }
}

/** Preserve the existing history adoption/selection protocol for validated native history opens. */
export function adoptHistory(
  target: Awaited<ReturnType<AgentHistory["validate"]>>,
  worktreeId: string | null,
  deps: ProjectMessageDeps,
): void {
  const { ctx, info, directory } = target
  const state = ctx.peekState()
  if (!state) throw new Error("The project is not ready.")
  const added = !state.getSession(info.id)
  if (added) state.addSession(info.id, worktreeId)
  deps.routeSession?.(ctx.id, info.id, directory, ctx.generation)
  const view = { ...sessionToWebview(info), parentID: null, worktreeId }
  const changed = !isDeepStrictEqual(
    ctx.sessions().find((session) => session.id === info.id),
    view,
  )
  if (changed) ctx.upsertSession(view)
  if (added) deps.pushState?.(ctx)
  if (changed) deps.post({ type: "agentManager.projectSessions", projectId: ctx.id, sessions: [...ctx.sessions()] })
  finish({ projectId: ctx.id, kind: "session", sessionId: info.id }, deps)
}

async function activateSelection(requested: SidebarTarget, deps: ProjectMessageDeps, restore = false): Promise<void> {
  const ctx = deps.contexts.resolve(requested.projectId)
  if (!ctx) {
    deps.error("The project is unavailable. Check that the repository still exists.")
    return
  }
  // Record the token only for an actionable target, so a click on an
  // unavailable project cannot discard a pending valid selection.
  const token = Symbol()
  selections.set(deps, token)
  const result = await deps.ready(ctx, { warm: true })
  // A newer click can finish while this project's readiness is pending.
  if (selections.get(deps) !== token) return
  if (!result.current || !result.ok) {
    deps.error("The project is not ready yet. Expand it before selecting a worktree or session.")
    deps.push()
    return
  }
  const state = ctx.peekState()
  // Restoring a project returns the user to their persisted target for it.
  const persisted = restore ? state?.getActiveTarget() : undefined
  const target = persisted?.projectId === requested.projectId ? persisted : requested
  // A missing target is not actionable: the user clicked a sidebar row the
  // extension itself offered, or the persisted restore target went stale.
  // Fall back to the project's local context instead of an error toast.
  if (target.kind === "worktree" && !state?.getWorktree(target.worktreeId)) {
    deps.log(`selection target worktree ${target.worktreeId} is gone, falling back to local`)
    return finish({ projectId: target.projectId, kind: "local" }, deps)
  }
  if (target.kind === "session" && !state?.getSession(target.sessionId) && !ctx.hasLiveSession(target.sessionId)) {
    deps.log(`selection target session ${target.sessionId} is gone, falling back to local`)
    return finish({ projectId: target.projectId, kind: "local" }, deps)
  }
  finish(target, deps)
}

/**
 * Move a worktree-bound session back to the project root and open it in the
 * project's local tabs. Fall back to local gracefully when the worktree is
 * already gone (the session may be live only).
 */
async function openSessionLocally(projectId: string, sessionId: string, deps: ProjectMessageDeps): Promise<void> {
  const ctx = deps.contexts.resolve(projectId)
  if (!ctx) {
    deps.error("The project is unavailable. Check that the repository still exists.")
    return
  }
  const result = await deps.ready(ctx, { warm: true })
  if (!result.current || !result.ok) {
    deps.error("The project is not ready yet. Expand it before selecting a worktree or session.")
    deps.push()
    return
  }
  const state = ctx.peekState()
  if (!state?.getSession(sessionId) && !ctx.hasLiveSession(sessionId)) {
    deps.log(`openSessionLocally: unknown session ${sessionId}`)
    return
  }
  state?.moveSession(sessionId, null)
  deps.routeSession?.(projectId, sessionId, ctx.root, ctx.generation)
  deps.pushState?.(ctx)
  finish({ projectId, kind: "session", sessionId }, deps)
}

/** Commit the active project, persist the target, and acknowledge the selection. */
function finish(target: SidebarTarget, deps: ProjectMessageDeps): void {
  const previous = deps.contexts.active()?.id
  const activated = deps.contexts.activate(target.projectId)
  if (!activated) {
    deps.error("The project is unavailable. Check that the repository still exists.")
    return
  }
  activated.peekState()?.setActiveTarget(target)
  if (previous !== activated.id) {
    deps.activate(activated)
    deps.push()
  }
  deps.selected(target)
}

/** Persist the webview's current selection without activating or validating anything. */
function rememberTarget(projectId: string, target: SidebarTarget, deps: ProjectMessageDeps): void {
  if (target.projectId !== projectId) return
  const state = deps.contexts.get(projectId)?.peekState()
  if (!state) return
  // Never persist a target the project does not have: the webview can race a
  // project switch and still hold the previous project's selection.
  if (target.kind === "worktree" && !state.getWorktree(target.worktreeId)) return
  if (
    target.kind === "session" &&
    !state.getSession(target.sessionId) &&
    !deps.contexts.get(projectId)?.hasLiveSession(target.sessionId)
  )
    return
  state.setActiveTarget(target)
}

function onboardingDeps(deps: ProjectMessageDeps, git: GitOps): Onboarding {
  return {
    host: deps.onboarding,
    pickFolder: deps.pickFolder,
    primary: deps.contexts.pinned()?.root,
    git,
    registered: (dir) => Boolean(deps.registry.get(projectIdFor(canonicalizePath(dir)))),
  }
}

async function addProject(deps: ProjectMessageDeps): Promise<void> {
  await attachPrepared((git) => onboard(onboardingDeps(deps, git)), deps)
}

async function cloneNewProject(url: string, parent: string, deps: ProjectMessageDeps): Promise<void> {
  await attachPrepared((git) => cloneProject(url, parent, onboardingDeps(deps, git)), deps)
}

async function createNewProject(parent: string, name: string, deps: ProjectMessageDeps): Promise<void> {
  await attachPrepared((git) => createProject(parent, name, onboardingDeps(deps, git)), deps)
}

/** Post the canonical parent folder for a new project: the primary checkout's parent. */
async function postParent(deps: ProjectMessageDeps): Promise<void> {
  const git = deps.git ?? new GitOps({ log: deps.log })
  try {
    deps.post({
      type: "agentManager.projectParent",
      parent: await defaultParent(deps.contexts.pinned()?.root, git),
    })
  } catch (err) {
    deps.log("defaultProjectParent failed:", err)
    deps.post({ type: "agentManager.projectParent" })
  } finally {
    if (!deps.git) git.dispose()
  }
}

/** Prepare a root through a native flow, then register and select it. */
async function attachPrepared(
  prepare: (git: GitOps) => Promise<string | undefined>,
  deps: ProjectMessageDeps,
): Promise<void> {
  if (pending.has(deps)) return
  pending.add(deps)
  const git = deps.git ?? new GitOps({ log: deps.log })
  let root: string | undefined
  try {
    root = await prepare(git)
    if (root) await attach(root, deps, git)
  } catch (err) {
    deps.log("addProject failed:", err)
    const message = err instanceof Error ? err.message : "Failed to add the project."
    deps.error(
      root
        ? `Could not add the project at ${root}. The repository has been kept; use Open local folder to retry. ${message}`
        : message,
    )
  } finally {
    pending.delete(deps)
    if (!deps.git) git.dispose()
  }
}

/** Register a prepared root, then select it without warming a worktree of its own. */
async function attach(root: string, deps: ProjectMessageDeps, git: GitOps): Promise<void> {
  root = canonicalizePath(root)
  const pinned = deps.contexts.pinned()
  const primary = pinned && (await resolveProjectRoot(pinned.root, runner(git)))
  const id = pinned && samePath(primary ?? pinned.root, root) ? pinned.id : projectIdFor(root)
  const existing = id === pinned?.id || deps.registry.has(id)
  if (!existing) await deps.registry.add({ id, root })
  await deps.registry.setExpanded(id, true)
  const ctx = deps.contexts.expand(id)
  if (!ctx) throw new Error("The project is unavailable.")
  const result = await deps.ready(ctx, { warm: false })
  deps.push()
  if (!result.current || !result.ok) throw new Error("Expand the project to retry initialization.")
  finish({ projectId: id, kind: "local" }, deps)
  if (existing) deps.onboarding.notify("info", `Opened the existing project at ${root}.`)
}

async function removeProject(id: string, deps: ProjectMessageDeps): Promise<void> {
  if (deps.contexts.pinned()?.id === id) return
  const active = deps.contexts.active()?.id === id
  await deps.registry.remove(id)
  await deps.contexts.remove(id)
  deps.history?.pauseProject(id)
  deps.push()
  if (!active) return
  const next = deps.contexts.active()
  if (next) deps.activate(next)
  else deps.empty?.()
}

function selectProject(id: string, deps: ProjectMessageDeps): void {
  const ctx = deps.contexts.activate(id)
  if (!ctx) {
    deps.error("The project is unavailable. Check that the repository still exists.")
    deps.push()
    return
  }
  selections.set(deps, Symbol())
  deps.activate(ctx)
  ctx.warmPool()
  deps.push()
}

async function setExpanded(id: string, expanded: boolean, deps: ProjectMessageDeps): Promise<void> {
  const ctx = deps.contexts.resolve(id)
  if (!ctx) {
    deps.push()
    return
  }
  await deps.registry.setExpanded(id, expanded)
  if (expanded) {
    const next = deps.contexts.expand(id)
    if (next) {
      await deps.ready(next, { warm: true }).catch((err) => deps.log("Failed to initialize expanded project:", err))
      deps.expand(next)
    }
  }
  if (!expanded) deps.contexts.collapse(id)
  if (!expanded) deps.history?.pauseProject(id)
  deps.push()
}
