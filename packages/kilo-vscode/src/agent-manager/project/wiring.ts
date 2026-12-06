/**
 * Factory for the Agent Manager multi-project wiring: registry, context
 * coordinator, message-handler dependencies, and host change listeners.
 *
 * Extracted from AgentManagerProvider (file-size cap). VS Code-free; the Host
 * interface abstracts all platform capabilities.
 */

import type { Host, Disposable, SessionProvider } from "../host"
import type { GitOps } from "../GitOps"
import { ProjectRegistry } from "./registry"
import type { ProjectContext, ProjectInitResult } from "./context"
import { ProjectContexts, type ProjectSnapshot } from "./contexts"
import type { ProjectMessageDeps } from "./messages"
import { adoptHistory } from "./messages"
import { createSettingsHandler, type SettingsHandler } from "./settings"
import { poolHome } from "../pool/home"
import { AgentHistory } from "../history"
import { createTransferTarget } from "./transfer-target"
import { reconnectTransfers } from "./transfer"
import { pickSetupTask } from "../setup-script-task"
import type { ScriptTerminalManager } from "../ScriptTerminalManager"
import type { RunTask } from "../SetupScriptRunner"
import type { TerminalDestination } from "../terminal-destination"
import type { KiloClient } from "@kilocode/sdk/v2/client"
import { resolveNativeDraft, resolveNativeSession, restoreNativeScope } from "./native"

export interface ProjectWiring {
  registry: ProjectRegistry
  contexts: ProjectContexts
  /** Project-scoped settings handler shared with the Kilo Settings editor. */
  settings: SettingsHandler
  messages: ProjectMessageDeps
  /** Payload for the agentManager.projects webview message. */
  snapshots(): { type: "agentManager.projects"; projects: ProjectSnapshot[] }
  dispose(): void
}

export function createProjectWiring(opts: {
  host: Host
  git: GitOps
  log: (...args: unknown[]) => void
  output: (msg: string) => void
  /** Re-initialize provider state for a freshly activated context. */
  activate: (ctx: ProjectContext) => void
  /** Clear the applied project when the last project is removed. */
  empty: () => void
  /** Initialize an expanded background context and push its state. */
  expand: (ctx: ProjectContext) => void
  /** Ensure a context's repository state is ready (no-op once initialized). */
  ready: (ctx: ProjectContext, opts?: { warm?: boolean }) => Promise<ProjectInitResult>
  /** Push the project catalog to the webview. */
  push: () => void
  /** Push one project's state (or every context when omitted) to the webview. */
  pushState: (ctx?: ProjectContext) => void
  /** Re-derive the pinned project after workspace folder changes. */
  changed: () => void
  removed?: (id: string) => void
  /** Acknowledge an atomically validated sidebar selection. */
  selected: (target: import("./route").SidebarTarget) => void
  /** Post an outbound message to the webview. */
  post: (message: import("../types").AgentManagerOutMessage) => void
  /** Route one session to a directory inside a project (override + project route). */
  routeSession?: (projectId: string, sessionId: string, directory: string, generation: number) => void
  sessions?: () => SessionProvider | undefined
  connection?: {
    onStateChange(listener: (state: string) => void): () => void
    getClientAsync?: (directory: string) => Promise<KiloClient>
  }
  setup?: { manager: ScriptTerminalManager; run: RunTask }
  destination?: () => TerminalDestination
  closeBrowser?: (id: string) => void
}): ProjectWiring {
  const registry = new ProjectRegistry(
    { read: () => opts.host.readProjects(), write: (value) => opts.host.writeProjects(value) },
    (msg) => opts.log(msg),
  )
  const contexts = new ProjectContexts({
    workspaceRoot: () => opts.host.workspacePath(),
    registry,
    changed: () => opts.push(),
    remove: (id) => {
      opts.host.unregisterProjectRoutes(id)
      opts.removed?.(id)
    },
    deps: {
      log: opts.output,
      git: opts.git,
      worktreePool: () => opts.host.worktreePool(),
      poolHome: poolHome(),
      sized: (ctx) => opts.pushState(ctx),
    },
  })
  const messages: ProjectMessageDeps = {
    deletion: opts.connection?.getClientAsync
      ? {
          client: (directory) => opts.connection!.getClientAsync!(directory),
          confirm: (message, action) => opts.host.confirm(message, action),
          sessions: () => opts.sessions?.(),
          deleted: (ref) => opts.host.deleteNativeSession?.(ref),
        }
      : undefined,
    history: new AgentHistory({
      contexts,
      ready: opts.ready,
      sessions: () => opts.host.historySessions?.() ?? opts.sessions?.(),
      post: opts.post,
    }),
    registry,
    contexts,
    pickFolder: (input) => opts.host.pickFolder(input),
    onboarding: opts.host,
    activate: (ctx) => {
      opts.post({ type: "workspaceDirectoryChanged", directory: ctx.root })
      opts.activate(ctx)
    },
    empty: () => {
      opts.post({ type: "workspaceDirectoryChanged", directory: "" })
      opts.empty()
    },
    expand: opts.expand,
    ready: opts.ready,
    push: opts.push,
    pushState: opts.pushState,
    selected: opts.selected,
    post: opts.post,
    routeSession: opts.routeSession,
    git: opts.git,
    error: (message) => opts.host.showError(message),
    openSettings: (tab, projectId) => opts.host.openSettings(tab, projectId),
    log: opts.log,
  }
  opts.host.setNativeSessionResolver?.(async (request) => {
    const routes = opts.host.projectRoutes?.()
    if (!routes || !messages.history) throw new Error("Native chat tabs are unavailable.")
    return resolveNativeSession(request, { contexts, ready: opts.ready, history: messages.history, routes })
  })
  opts.host.setNativeScopeResolver?.(async (binding) => {
    const routes = opts.host.projectRoutes?.()
    if (!routes) throw new Error("Native chat tabs are unavailable.")
    return restoreNativeScope(binding, { contexts, ready: opts.ready, routes })
  })
  messages.draft = async (request) => {
    const routes = opts.host.projectRoutes?.()
    if (!routes || !opts.host.openDraftInTab) throw new Error("Native chat tabs are unavailable.")
    const scope = resolveNativeDraft(request, { contexts, ready: opts.ready, routes })
    opts.host.openDraftInTab(scope, request.draft)
  }
  messages.native = async (request, current) => {
    const routes = opts.host.projectRoutes?.()
    if (!routes || !messages.history || !opts.host.openSessionInTab)
      throw new Error("Native chat tabs are unavailable.")
    const target = await resolveNativeSession(request, {
      contexts,
      ready: opts.ready,
      history: messages.history,
      routes,
    })
    if (!current()) return
    if (request.requestId && request.worktreeId !== undefined) adoptHistory(target, request.worktreeId, messages)
    await opts.host.openSessionInTab(Object.freeze({ ...target, current }))
  }
  if (opts.setup && opts.destination && opts.closeBrowser && opts.connection?.getClientAsync)
    messages.transfer = {
      client: (dir) => opts.connection!.getClientAsync!(dir),
      sessions: () => opts.sessions?.(),
      closeBrowser: opts.closeBrowser,
      reconnect: () => reconnectTransfers(messages),
      create: (ctx, source, branch) =>
        createTransferTarget(ctx, {
          source,
          branch,
          run: (id) =>
            pickSetupTask({
              destination: opts.destination!(),
              worktreeId: id,
              projectId: ctx.id,
              manager: opts.setup!.manager,
              trusted: () => opts.host.isTrusted(),
              log: (message) => opts.log(message),
              vscode: opts.setup!.run,
            }),
          // Transfer provisioning must not emit ordinary worktree-setup events; those
          // events are selection-affecting for normal creation flows.
          post: () => {},
          push: () => opts.pushState(ctx),
          log: opts.log,
        }),
    }
  const settings = createSettingsHandler({
    contexts,
    open: (path) => opts.host.openDocument(path),
    push: opts.pushState,
    log: opts.log,
  })
  const listeners: Disposable[] = [
    opts.host.onDidChangeWorkspaceFolders(() => opts.changed()),
    opts.host.onDidChangeWorktreePool((enabled) => {
      for (const project of contexts.snapshots()) {
        const manager = contexts.get(project.id)?.peekWorktrees()
        if (!manager) continue
        if (enabled) manager.warmPool()
        else manager.disposePool().catch((err) => opts.log("Failed to clear worktree pool:", err))
      }
    }),
  ]
  const reconnect = opts.connection?.onStateChange((state) => {
    if (state === "connected") {
      messages.history?.reconnect()
      void messages.transfer?.reconnect?.()
    }
  })
  return {
    registry,
    contexts,
    settings,
    messages,
    snapshots: () => ({
      type: "agentManager.projects",
      projects: contexts.snapshots(),
    }),
    dispose: () => {
      reconnect?.()
      messages.history?.dispose()
      for (const listener of listeners) listener.dispose()
    },
  }
}
