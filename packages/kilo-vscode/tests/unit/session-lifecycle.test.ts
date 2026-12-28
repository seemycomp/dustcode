import { describe, expect, test } from "bun:test"
import {
  handleSessionLifecycle,
  persistCreatedSession,
  sessionProject,
} from "../../src/agent-manager/session-lifecycle"
import { ProjectContexts } from "../../src/agent-manager/project/contexts"
import { pushProjectSessions } from "../../src/agent-manager/project/init"
import { ProjectRegistry } from "../../src/agent-manager/project/registry"
import { ProjectRouteService } from "../../src/agent-manager/project/route"
import { WorktreeStateManager } from "../../src/agent-manager/WorktreeStateManager"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentManagerOutMessage } from "../../src/agent-manager/types"
import type { Session } from "@kilocode/sdk/v2/client"

const info: Session = {
  id: "session",
  slug: "test-session",
  projectID: "project",
  directory: "/repo",
  title: "Browser session",
  version: "1",
  time: { created: 1, updated: 2 },
}

describe("session lifecycle merge integration", () => {
  test.each([false, true])(
    "shows an editor-created session in Main (manager already initialized: %s)",
    async (open) => {
      const root = mkdtempSync(join(tmpdir(), "session-lifecycle-"))
      const contexts = new ProjectContexts({
        registry: new ProjectRegistry({ read: () => undefined, write: () => {} }),
        workspaceRoot: () => root,
        deps: { log: () => {}, exists: () => true },
      })
      const routes = new ProjectRouteService()
      const posted: AgentManagerOutMessage[] = []
      const ready = (project: NonNullable<ReturnType<typeof contexts.pinned>>) =>
        project.ensureReady(async () => ({ ok: true, refsFixed: (await project.stateManager().load()).refsFixed }))
      const session = { ...info, id: "new-task", directory: root, title: "Editor conversation" }
      const view = expect.objectContaining({ id: session.id, worktreeId: null, title: session.title })
      try {
        if (open) {
          const ctx = contexts.pinned()!
          await ready(ctx)
          ctx.setSessions([])
        }
        await persistCreatedSession(session.id, root, {
          contexts,
          ready,
          routes,
          info: session,
          push: (ctx) => {
            if (open)
              posted.push({ type: "agentManager.projectSessions", projectId: ctx.id, sessions: [...ctx.sessions()] })
          },
        })
        const ctx = contexts.pinned()!
        const state = ctx.peekState()
        expect(routes.projectRoot({ projectId: ctx.id }, ctx.generation)).toBe(ctx.root)
        expect(routes.trySessionDirectoryFor({ projectId: ctx.id, sessionId: session.id })).toBe(ctx.root)
        expect(state?.getSessions()).toEqual([expect.objectContaining({ id: session.id, worktreeId: null })])
        if (open)
          expect(posted).toEqual([{ type: "agentManager.projectSessions", projectId: ctx.id, sessions: [view] }])
        else expect(posted).toEqual([])

        const restored = new WorktreeStateManager(root, () => {})
        await restored.load()
        expect(restored.getSessions()).toEqual([expect.objectContaining({ id: session.id, worktreeId: null })])
        await pushProjectSessions(ctx, { listSessions: async () => [session], setSessionDirectory: () => {} }, (msg) =>
          posted.push(msg),
        )
        expect(posted.at(-1)).toEqual({ type: "agentManager.projectSessions", projectId: ctx.id, sessions: [view] })
      } finally {
        await contexts.dispose()
        rmSync(root, { recursive: true, force: true })
      }
    },
  )

  test("finds a root session with a noncanonical backend directory in both listing and live events", async () => {
    const root = mkdtempSync(join(tmpdir(), "session-lifecycle-"))
    const contexts = new ProjectContexts({
      registry: new ProjectRegistry({ read: () => undefined, write: () => {} }),
      workspaceRoot: () => root,
      deps: { log: () => {} },
    })
    const ctx = contexts.pinned()!
    const session = { ...info, directory: `${root}/.` }
    const posted: AgentManagerOutMessage[] = []
    const expected = {
      type: "agentManager.projectSessions",
      projectId: ctx.id,
      sessions: [expect.objectContaining({ id: session.id, worktreeId: null })],
    }
    try {
      await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
      await pushProjectSessions(ctx, { listSessions: async () => [session], setSessionDirectory: () => {} }, (msg) =>
        posted.push(msg),
      )
      expect(posted).toEqual([expected])
      ctx.setSessions([])
      handleSessionLifecycle(
        { type: "session.created", properties: { info: session } },
        { contexts, busy: new Set(), removed: new Set(), post: (msg) => posted.push(msg) },
      )
      expect(posted).toEqual([expected, expected])
    } finally {
      await contexts.dispose()
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a transfer from another client replaces stale placement instead of restoring an override", async () => {
    const contexts = new ProjectContexts({
      registry: new ProjectRegistry({ read: () => undefined, write: () => {} }),
      workspaceRoot: () => "/repo",
      deps: {
        log: () => {},
        exists: () => true,
        state: (root, log) => {
          const state = new WorktreeStateManager(root, log)
          state.save = async () => {}
          return state
        },
      },
    })
    const ctx = contexts.active()!
    await ctx.ensureReady(async () => ({ ok: true, refsFixed: 0 }))
    const state = ctx.stateManager()
    const source = state.addWorktree({ path: `${ctx.root}/a`, branch: "a", parentBranch: "main" })
    const target = state.addWorktree({ path: `${ctx.root}/b`, branch: "b", parentBranch: "main" })
    state.addSession(info.id, source.id)
    const routes: string[] = []
    const closed: string[] = []
    const deps = {
      contexts,
      busy: new Set<string>(),
      removed: new Set<string>(),
      post: () => {},
      closeBrowser: (id: string) => closed.push(id),
      relocate: (_project: string, _session: string, directory: string) => routes.push(directory),
    }
    const moved = {
      ...info,
      directory: target.path,
      metadata: { "kilocode.transfer": { operationID: "external", directory: target.path } },
    }
    handleSessionLifecycle({ type: "session.updated", properties: { info: moved } }, deps)
    expect(state.sessionPlacement(info.id)).toBe(target.id)
    expect(ctx.sessions().find((row) => row.id === info.id)?.worktreeId).toBe(target.id)
    expect(routes).toEqual([target.path])
    expect(closed).toEqual([info.id])
    handleSessionLifecycle({ type: "session.updated", properties: { info: { ...moved, title: "renamed" } } }, deps)
    expect(routes).toHaveLength(1)
    expect(closed).toHaveLength(1)
    await state.flush()
    contexts.dispose()
  })
  test.each(["sessionID", "info"])("preserves deletion guards and browser cleanup for %s events", (shape) => {
    const sessions: Array<{ id: string }> = []
    const closed: string[] = []
    const posted: AgentManagerOutMessage[] = []
    const context = {
      id: "project",
      root: "/repo",
      lifecycle: "ready",
      hasLiveSession: (id: string) => sessions.some((session) => session.id === id),
      peekState: () => undefined,
      sessions: () => sessions,
      upsertSession: (session: { id: string }) => sessions.push(session),
      removeLiveSession: (id: string) =>
        sessions.splice(
          sessions.findIndex((session) => session.id === id),
          1,
        ),
      invalidateSessions: () => {},
    }
    const deps = {
      busy: new Set([info.id]),
      removed: new Set<string>(),
      contexts: {
        values: () => [context].values(),
        byDirectory: () => context,
        byLiveSession: () => context,
      } as unknown as ProjectContexts,
      closeBrowser: (id: string) => closed.push(id),
      post: (message: AgentManagerOutMessage) => posted.push(message),
    }
    handleSessionLifecycle({ type: "session.created", properties: { info } }, deps)
    expect(sessions).toHaveLength(1)
    handleSessionLifecycle(
      { type: "session.deleted", properties: shape === "info" ? { info } : { sessionID: info.id } },
      deps,
    )
    expect(closed).toEqual([info.id])
    expect(deps.removed.has(info.id)).toBe(true)
    expect(deps.busy.has(info.id)).toBe(false)
    expect(sessions).toHaveLength(0)
    const count = posted.length
    handleSessionLifecycle({ type: "session.updated", properties: { info } }, deps)
    expect(sessions).toHaveLength(0)
    expect(posted).toHaveLength(count)
    handleSessionLifecycle({ type: "session.created", properties: { info } }, deps)
    expect(deps.removed.has(info.id)).toBe(false)
    expect(sessions).toHaveLength(1)
  })

  test("qualifies a directory-bearing deletion when two projects share a session id", () => {
    const removed: string[] = []
    const make = (id: string, root: string) => ({
      id,
      root,
      lifecycle: "ready",
      hasLiveSession: (sessionID: string) => sessionID === "same",
      peekState: () => ({
        getWorktrees: () => [],
        forgetSession: (sessionID: string) => removed.push(`${id}:${sessionID}`),
      }),
      sessions: () => [],
      removeLiveSession: (sessionID: string) => removed.push(`${id}:live:${sessionID}`),
    })
    const a = make("a", "/a")
    const b = make("b", "/b")
    const contexts = {
      values: () => [a, b].values(),
      byDirectory: (directory: string) => (directory === "/b" ? b : undefined),
    } as unknown as ProjectContexts
    expect(sessionProject("same", "/b", contexts)).toBe("b")
    expect(sessionProject("same", undefined, contexts)).toBeUndefined()
    handleSessionLifecycle(
      { type: "session.deleted", properties: { sessionID: "same" } },
      { contexts, busy: new Set(), removed: new Set(), post: () => {} },
      "/unknown",
    )
    expect(removed).toEqual([])
    handleSessionLifecycle(
      { type: "session.deleted", properties: { sessionID: "same" } },
      { contexts, busy: new Set(), removed: new Set(), post: () => {} },
      "/b",
    )
    expect(removed).toEqual(["b:same", "b:live:same"])
  })
})
