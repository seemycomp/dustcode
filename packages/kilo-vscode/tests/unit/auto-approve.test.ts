import { describe, expect, it, onTestFinished } from "bun:test"
import * as vscode from "vscode"
import { registerToggleAutoApprove, type AutoApproveController } from "../../src/commands/toggle-auto-approve"
import { createAutoApproveBridge } from "../../src/kilo-provider/auto-approve"
import type { Event, KiloClient } from "@kilocode/sdk/v2/client"
import { KiloConnectionService } from "../../src/services/cli-backend/connection-service"

type ConfigEvent = { affectsConfiguration(key: string): boolean }
type Permission = { id: string }

function config(
  initial: boolean | undefined,
  info: { workspaceValue?: boolean; workspaceFolderValue?: boolean } = {},
  save?: (value: boolean) => Promise<void>,
) {
  const handlers: Array<(event: ConfigEvent) => void> = []
  const updates: Array<{ key: string; value: boolean; target: unknown }> = []
  const messages: string[] = []
  const warnings: string[] = []
  const commands = new Map<string, (...args: unknown[]) => unknown>()
  const state = { active: initial }
  const api = vscode as unknown as {
    workspace: {
      getConfiguration: (section?: string) => {
        get: <T>(key: string, fallback?: T) => T | boolean
        inspect: (key: string) => { globalValue?: boolean }
        update: (key: string, value: boolean, target: unknown) => Promise<void>
      }
      onDidChangeConfiguration: (listener: (event: ConfigEvent) => void) => { dispose(): void }
    }
    window: {
      showInformationMessage: (message: string) => Promise<undefined>
      showWarningMessage: (message: string) => Promise<undefined>
    }
    commands: { registerCommand: (command: string, callback: (...args: unknown[]) => unknown) => { dispose(): void } }
  }

  api.workspace.getConfiguration = () => ({
    get: (_key, fallback) => info.workspaceFolderValue ?? info.workspaceValue ?? state.active ?? fallback,
    inspect: () => ({ ...info, globalValue: state.active }),
    update: async (key, value, target) => {
      updates.push({ key, value, target })
      await save?.(value)
      if (target === vscode.ConfigurationTarget.Global) state.active = value
    },
  })
  api.workspace.onDidChangeConfiguration = (listener) => {
    handlers.push(listener)
    return {
      dispose() {
        const index = handlers.indexOf(listener)
        if (index >= 0) handlers.splice(index, 1)
      },
    }
  }
  api.window.showInformationMessage = async (message) => {
    messages.push(message)
    return undefined
  }
  api.window.showWarningMessage = async (message) => {
    warnings.push(message)
    return undefined
  }
  api.commands.registerCommand = (command, callback) => {
    commands.set(command, callback)
    return { dispose: () => undefined }
  }

  return {
    updates,
    messages,
    warnings,
    commands,
    set active(value: boolean) {
      state.active = value
    },
    emit(key = "dustcode.autoApprove.enabled") {
      for (const handler of handlers) handler({ affectsConfiguration: (name) => name === key })
    },
  }
}

function write() {
  const start = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  return {
    ...finish,
    started: start.promise,
    save() {
      start.resolve()
      return finish.promise
    },
  }
}

function context() {
  return { subscriptions: [] as Array<{ dispose(): void }> } as vscode.ExtensionContext
}

function connection(client: KiloClient | null, origins = new Map<string, { dir: string; session: string }>()) {
  const svc = new KiloConnectionService(context())
  const backend = svc as unknown as { client: KiloClient | null; setState(state: "connected"): void }
  backend.client = client
  backend.setState("connected")
  onTestFinished(() => svc.dispose())
  for (const [id, origin] of origins) svc.recordPermissionDirectory(id, origin.dir, origin.session)

  return {
    svc,
    state: (value: "connected") => backend.setState(value),
    record: (id: string, dir: string, session = "ses_1") => svc.recordPermissionDirectory(id, dir, session),
  }
}

function client(opts: {
  list?: (dir: string) => Promise<{ data: Permission[] }>
  reply?: (
    args: { requestID: string; directory: string; reply: "once" },
    options?: { throwOnError?: boolean },
  ) => Promise<unknown>
}) {
  return {
    permission: {
      list: async (args: { directory: string }) => opts.list?.(args.directory) ?? { data: [] },
      reply: async (
        args: { requestID: string; directory: string; reply: "once" },
        options?: { throwOnError?: boolean },
      ) => opts.reply?.(args, options),
    },
  } as unknown as KiloClient
}

function asked(id: string, sessionID = "ses_1") {
  return { type: "permission.asked", properties: { id, sessionID } } as Extract<Event, { type: "permission.asked" }>
}

describe("registerToggleAutoApprove", () => {
  it.each(["live", "drain"])("does not send a %s reply for a manually claimed request", async (source) => {
    config(source === "live")
    const replies: string[] = []
    const conn = connection(
      client({
        list: async () => ({ data: [{ id: "claimed" }, { id: "other" }] }),
        reply: async (args) => replies.push(args.requestID),
      }),
    )
    conn.record("claimed", "/repo")
    const ctrl = registerToggleAutoApprove(context(), conn.svc, () => ["/repo"])
    const gate = Promise.withResolvers<void>()
    const manual = conn.svc.runPermissionResponse("claimed", "ses_1", async () => {
      await gate.promise
      return { kind: "resolved", sessionID: "ses_1", response: "reject" }
    })
    try {
      if (source === "live") expect(await ctrl.approve(asked("claimed"), "/repo")).toBe(false)
      else await ctrl.toggle()
      expect(replies).toEqual(source === "live" ? [] : ["other"])
    } finally {
      gate.resolve()
      await manual
    }
  })

  it.each(["live", "drain"])("yields a %s retry to a manual claim", async (source) => {
    config(source === "live")
    const attempt = write()
    let calls = 0
    const conn = connection(
      client({
        list: async () => ({ data: [{ id: "pending" }] }),
        reply: async () => {
          if (++calls !== 1) return
          await attempt.save()
          throw new TypeError("terminated")
        },
      }),
    )
    conn.record("pending", "/repo")
    const ctrl = registerToggleAutoApprove(context(), conn.svc, () => ["/repo"])
    const automatic = source === "live" ? ctrl.approve(asked("pending"), "/repo") : ctrl.toggle()
    await attempt.started
    const decision = conn.svc.runPermissionResponse("pending", "ses_1", async () => ({
      kind: "resolved", sessionID: "ses_1", response: "reject",
    }))
    attempt.resolve()
    expect(await automatic).toBe(source === "drain")
    expect(await decision).toMatchObject({ kind: "resolved", response: "reject" })
    expect(calls).toBe(1)
  })

  it.each(["reconnect", "configuration"])(
    "drains pending requests after %s enables automatic approval",
    async (trigger) => {
      const env = config(trigger === "reconnect")
      const replied = Promise.withResolvers<void>()
      const replies: unknown[] = []
      const conn = connection(
        client({
          list: async () => ({ data: [{ id: "perm_pending" }] }),
          reply: async (args) => {
            replies.push(args)
            replied.resolve()
          },
        }),
      )
      registerToggleAutoApprove(context(), conn.svc, () => ["/workspace"])

      if (trigger === "reconnect") conn.state("connected")
      if (trigger === "configuration") {
        env.active = true
        env.emit()
      }
      await replied.promise

      expect(replies).toEqual([{ requestID: "perm_pending", directory: "/workspace", reply: "once" }])
    },
  )

  it("shares pending replies only within the same directory, request and enable generation", async () => {
    config(true)
    const gate = Promise.withResolvers<void>()
    const replies: unknown[] = []
    const conn = connection(
      client({
        reply: async (args) => {
          replies.push(args)
          await gate.promise
        },
      }),
    )
    const ctrl = registerToggleAutoApprove(context(), conn.svc, () => ["/workspace"])

    conn.record("perm_1", "/one")
    const first = ctrl.approve(asked("perm_1"), "/one")
    const duplicate = ctrl.approve(asked("perm_1"), "/one")
    conn.record("perm_1", "/two")
    const other = ctrl.approve(asked("perm_1"), "/two")
    conn.record("perm_2", "/one")
    const distinct = ctrl.approve(asked("perm_2"), "/one")
    await ctrl.toggle()
    await ctrl.toggle()
    conn.record("perm_1", "/one")
    const resumed = ctrl.approve(asked("perm_1"), "/one")
    gate.resolve()

    await Promise.all([first, duplicate, other, distinct, resumed])
    expect(await duplicate).toBe(await first)
    expect(await resumed).toBe(true)
    expect(replies).toEqual([
      { requestID: "perm_1", directory: "/one", reply: "once" },
      { requestID: "perm_1", directory: "/two", reply: "once" },
      { requestID: "perm_2", directory: "/one", reply: "once" },
      { requestID: "perm_1", directory: "/one", reply: "once" },
    ])
  })

  it.each(["sandboxEscalation", "skillShell"])(
    "keeps %s requests manual in live events and pending drains",
    async (key) => {
      config(false)
      const replies: unknown[] = []
      const perm = { ...asked("perm_manual").properties, metadata: { [key]: true } }
      const conn = connection(
        client({
          list: async () => ({ data: [perm] }),
          reply: async (args) => replies.push(args),
        }),
      )
      const ctrl = registerToggleAutoApprove(context(), conn.svc, () => ["/workspace"])

      await ctrl.toggle()
      expect(await ctrl.approve({ type: "permission.asked", properties: perm })).toBe(false)
      expect(replies).toEqual([])
    },
  )

  it("cancels live approval retries when automatic approval is disabled", async () => {
    const env = config(true)
    const replies: unknown[] = []
    const conn = connection(
      client({
        reply: async (args) => {
          replies.push(args)
          env.active = false
          env.emit()
          throw new TypeError("terminated")
        },
      }),
    )
    const ctrl = registerToggleAutoApprove(context(), conn.svc, () => ["/workspace"])

    conn.record("perm_retry", "/workspace")
    expect(await ctrl.approve(asked("perm_retry"))).toBe(false)
    expect(replies).toHaveLength(1)
  })

  it("uses the global choice over a workspace false and writes only to User settings", async () => {
    const env = config(true, { workspaceValue: false, workspaceFolderValue: false })
    const replies: unknown[] = []
    const conn = connection(client({ reply: async (args) => replies.push(args) }))
    const ctrl = registerToggleAutoApprove(context(), conn.svc, () => ["/repo"])
    const changes: boolean[] = []
    ctrl.onChange((active) => changes.push(active))

    expect(ctrl.active()).toBe(true)
    conn.record("perm_1", "/repo")
    expect(await ctrl.approve(asked("perm_1"), "/repo")).toBe(true)
    expect(replies).toEqual([{ requestID: "perm_1", directory: "/repo", reply: "once" }])

    env.active = false
    env.emit()
    expect(ctrl.active()).toBe(false)
    expect(changes).toEqual([false])

    expect(await ctrl.approve(asked("perm_2"))).toBe(false)
    expect(replies).toHaveLength(1)

    await ctrl.toggle()
    expect(ctrl.active()).toBe(true)
    expect(changes).toEqual([false, true])
    expect(env.updates).toEqual([{ key: "enabled", value: true, target: vscode.ConfigurationTarget.Global }])
    expect(env.messages).toEqual([expect.stringMatching(/User settings.*pending requests.*tracked projects/i)])
    expect(env.messages.at(0)).toMatch(/sandbox escalation.*skill shell.*excluded/i)
  })

  it("does not enable or copy a workspace-only true", async () => {
    const env = config(undefined, { workspaceValue: true })
    const dirs: string[] = []
    const replies: unknown[] = []
    const conn = connection(
      client({
        list: async (dir) => (dirs.push(dir), { data: [] }),
        reply: async (args) => replies.push(args),
      }),
    )
    const ctrl = registerToggleAutoApprove(context(), conn.svc, () => ["/repo"])

    env.emit()
    conn.state("connected")
    expect(ctrl.active()).toBe(false)
    expect(await ctrl.approve(asked("perm_1"), "/repo")).toBe(false)
    expect(dirs).toEqual([])
    expect(replies).toEqual([])
    expect(env.updates).toEqual([])
  })

  it("keeps new requests manual until the enable save succeeds despite matching config and reconnect events", async () => {
    const gate = write()
    const env = config(false, {}, gate.save)
    const dirs: string[] = []
    const replies: unknown[] = []
    const changes: boolean[] = []
    const conn = connection(
      client({
        list: async (dir) => (dirs.push(dir), { data: [{ id: "perm_pending" }] }),
        reply: async (args) => replies.push(args),
      }),
    )
    const ctrl = registerToggleAutoApprove(context(), conn.svc, () => ["/one", "/two", "/one"])
    ctrl.onChange((active) => changes.push(active))

    const toggle = ctrl.toggle()
    await gate.started
    env.active = true
    env.emit()
    conn.state("connected")
    try {
      expect(ctrl.active()).toBe(false)
      expect(await ctrl.approve(asked("perm_new"), "/two")).toBe(false)
      expect(changes).toEqual([])
      expect(env.messages).toEqual([])
      expect(dirs).toEqual([])
      expect(replies).toEqual([])
    } finally {
      gate.resolve()
      await toggle
    }

    expect(await toggle).toBe(true)
    expect(changes).toEqual([true])
    expect(dirs).toEqual(["/one", "/two"])
    expect(replies).toEqual([
      { requestID: "perm_pending", directory: "/one", reply: "once" },
      { requestID: "perm_pending", directory: "/two", reply: "once" },
    ])
  })

  it.each([true, false])("ignores config events and reconnects after a save from %s fails", async (initial) => {
    const gate = write()
    const env = config(initial, {}, gate.save)
    const dirs: string[] = []
    const replies: unknown[] = []
    const changes: boolean[] = []
    const conn = connection(
      client({
        list: async (dir) => (dirs.push(dir), { data: [{ id: "perm_pending" }] }),
        reply: async (args) => replies.push(args),
      }),
    )
    const ctrl = registerToggleAutoApprove(context(), conn.svc, () => ["/repo"])
    ctrl.onChange((active) => changes.push(active))

    const toggle = ctrl.toggle().catch((err: unknown) => err)
    const immediate = ctrl.active()
    await gate.started
    // A matching read or an old saved true is not proof that this write succeeded.
    env.active = true
    env.emit()
    conn.state("connected")
    const during = await ctrl.approve(asked("perm_new"), "/repo")
    gate.reject(new Error("settings write failed"))

    expect(await toggle).toBe(false)
    expect(immediate).toBe(false)
    expect(during).toBe(false)
    env.emit()
    conn.state("connected")
    expect(ctrl.active()).toBe(false)
    expect(await ctrl.approve(asked("perm_next"), "/repo")).toBe(false)
    expect(changes).toEqual(initial ? [false] : [])
    expect(dirs).toEqual([])
    expect(replies).toEqual([])
    expect(env.messages).toEqual([])
    expect(env.warnings).toEqual([
      expect.stringMatching(initial ? /may re-enable.*after restart/i : /could not enable/i),
    ])
  })

  it("serializes rapid toggles and applies only the last confirmed enable", async () => {
    const first = write()
    const second = write()
    const third = write()
    const jobs = [first, second, third]
    const env = config(false, {}, () => {
      const job = jobs.shift()
      if (!job) throw new Error("Unexpected preference write")
      return job.save()
    })
    const dirs: string[] = []
    const changes: boolean[] = []
    const conn = connection(client({ list: async (dir) => (dirs.push(dir), { data: [] }) }))
    const ctrl = registerToggleAutoApprove(context(), conn.svc, () => ["/repo"])
    ctrl.onChange((active) => changes.push(active))

    const enable = ctrl.toggle()
    const disable = ctrl.toggle()
    const resume = ctrl.toggle()
    const requests = () => env.updates.map((update) => update.value)
    await first.started
    try {
      expect(requests()).toEqual([true])
      first.resolve()
      await second.started
      expect(requests()).toEqual([true, false])
      env.emit()
      conn.state("connected")
      expect(ctrl.active()).toBe(false)
      second.reject(new Error("settings write failed"))
      await third.started
      expect(requests()).toEqual([true, false, true])
      expect(changes).toEqual([])
      expect(dirs).toEqual([])
    } finally {
      first.resolve()
      second.resolve()
      third.resolve()
      await Promise.all([enable, disable, resume])
    }

    expect(await resume).toBe(true)
    expect(changes).toEqual([true])
    expect(dirs).toEqual(["/repo"])
    expect(env.messages).toHaveLength(1)
  })

  it("uses the SSE directory for worktree permissions before session mappings are available", async () => {
    config(true)
    const replies: unknown[] = []
    const conn = connection(client({ reply: async (args) => replies.push(args) }))
    const ctrl = registerToggleAutoApprove(context(), conn.svc, () => ["/workspace"])

    conn.record("perm_worktree", "/workspace/.kilo/worktrees/feature", "ses_worktree")
    conn.record("perm_child", "/workspace/.kilo/worktrees/feature", "ses_child")
    await ctrl.approve(asked("perm_worktree", "ses_worktree"), "/workspace/.kilo/worktrees/feature")
    await ctrl.approve(asked("perm_child", "ses_child"), "/workspace/.kilo/worktrees/feature")

    expect(replies).toEqual([
      { requestID: "perm_worktree", directory: "/workspace/.kilo/worktrees/feature", reply: "once" },
      { requestID: "perm_child", directory: "/workspace/.kilo/worktrees/feature", reply: "once" },
    ])
  })

  it("requires an origin for the same request and session, never guessing from the visible workspace", async () => {
    config(true)
    const replies: unknown[] = []
    const conn = connection(
      client({ reply: async (args) => replies.push(args) }),
      new Map([["perm_shared", { dir: "/workspace/.kilo/worktrees/shared", session: "ses_child" }]]),
    )
    const ctrl = registerToggleAutoApprove(context(), conn.svc, () => ["/workspace"])

    expect(await ctrl.approve(asked("perm_unknown"))).toBe(false)
    expect(await ctrl.approve(asked("perm_shared", "ses_wrong"))).toBe(false)
    expect(await ctrl.approve(asked("perm_shared", "ses_child"), "/other")).toBe(false)
    expect(await ctrl.approve(asked("perm_shared", "ses_child"), "global")).toBe(false)
    expect(await ctrl.approve(asked("perm_shared", "ses_child"))).toBe(true)

    expect(replies).toEqual([
      { requestID: "perm_shared", directory: "/workspace/.kilo/worktrees/shared", reply: "once" },
    ])
  })

  it("returns unhandled when an automatic reply fails", async () => {
    config(true)
    const conn = connection(
      client({
        reply: async (_args, options) => {
          expect(options).toMatchObject({ throwOnError: true, signal: expect.any(AbortSignal) })
          throw new Error("offline")
        },
      }),
    )
    const ctrl = registerToggleAutoApprove(context(), conn.svc, () => ["/workspace"])

    conn.record("perm_1", "/workspace")
    expect(await ctrl.approve(asked("perm_1"))).toBe(false)
  })

  it("cancels pending permission drains when disabled during an enable generation", async () => {
    config(false)
    const gate = Promise.withResolvers<{ data: Permission[] }>()
    const started = Promise.withResolvers<void>()
    const dirs: string[] = []
    const replies: unknown[] = []
    const conn = connection(
      client({
        list: async (dir) => {
          dirs.push(dir)
          if (dir === "/one") {
            started.resolve()
            return gate.promise
          }
          return { data: [{ id: "perm_other" }] }
        },
        reply: async (args) => replies.push(args),
      }),
    )
    const ctrl = registerToggleAutoApprove(context(), conn.svc, () => ["/one", "/two"])

    const enable = ctrl.toggle()
    await started.promise
    const disable = ctrl.toggle()
    gate.resolve({ data: [{ id: "perm_1" }] })
    await Promise.all([enable, disable])

    expect(ctrl.active()).toBe(false)
    expect(dirs).toEqual(["/one"])
    expect(replies).toEqual([])
  })
})

describe("createAutoApproveBridge", () => {
  it("syncs initial state, consumes toggle requests, forwards unrelated messages, and disposes listeners", async () => {
    const posts: unknown[] = []
    const forwarded: unknown[] = []
    const recover = () => posts.push("recover")
    const listeners = new Set<(active: boolean) => void>()
    const state = { active: false }
    const ctrl: AutoApproveController = {
      active: () => state.active,
      approve: async () => false,
      toggle: async () => {
        state.active = !state.active
        for (const listener of listeners) listener(state.active)
        return state.active
      },
      onChange(listener) {
        listeners.add(listener)
        return { dispose: () => listeners.delete(listener) }
      },
    }
    const bridge = createAutoApproveBridge(
      ctrl,
      (msg) => posts.push(msg),
      async (msg) => {
        forwarded.push(msg)
        return { type: "forwarded" }
      },
      recover,
    )

    expect(await bridge.handle({ type: "webviewReady" })).toEqual({ type: "forwarded" })
    expect(await bridge.handle({ type: "requestAutoApproveState" })).toBeNull()
    expect(await bridge.handle({ type: "toggleAutoApprove" })).toBeNull()
    expect(await bridge.handle({ type: "other" })).toEqual({ type: "forwarded" })

    expect(posts).toEqual([
      { type: "autoApproveState", active: false },
      { type: "autoApproveState", active: false },
      { type: "autoApproveState", active: true },
      "recover",
    ])
    expect(forwarded).toEqual([{ type: "webviewReady" }, { type: "other" }])

    bridge.dispose()
    state.active = false
    for (const listener of listeners) listener(state.active)
    expect(posts).toHaveLength(4)
  })
})
