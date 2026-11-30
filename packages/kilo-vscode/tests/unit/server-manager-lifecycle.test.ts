import { afterEach, beforeEach, expect, it, jest, mock, spyOn } from "bun:test"
import type { ChildProcess } from "node:child_process"
import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import type * as vscode from "vscode"
import { ServerManager, ServerStartupError } from "../../src/services/cli-backend/server-manager"

const context = {} as vscode.ExtensionContext
const launcher = ServerManager.prototype as unknown as { getCliPath(): string; spawn(): ChildProcess }
const ready = "listening on http://127.0.0.1:43123\n"

beforeEach(() => {
  jest.useFakeTimers()
  spyOn(console, "log").mockImplementation(() => {})
  spyOn(console, "warn").mockImplementation(() => {})
  spyOn(console, "error").mockImplementation(() => {})
  spyOn(launcher, "getCliPath").mockReturnValue(process.execPath)
  spyOn(launcher, "spawn").mockImplementation(() => {
    throw new Error("unexpected spawn")
  })
  // Never send real signals: Unix targets the detached process group, Windows the child handle.
  spyOn(process, "kill").mockReturnValue(true)
})

afterEach(() => {
  jest.useRealTimers()
  mock.restore()
})

function child(pid = 42) {
  const proc = Object.assign(new EventEmitter(), {
    pid,
    exitCode: null,
    signalCode: null,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: mock((_signal: NodeJS.Signals) => true),
  })
  const spawned = Promise.withResolvers<void>()
  spyOn(launcher, "spawn").mockImplementationOnce(() => {
    spawned.resolve()
    return proc as unknown as ChildProcess
  })
  return { proc, spawned: spawned.promise }
}

it("keeps the initial failure diagnostic without retaining unlimited startup stderr", async () => {
  const { proc, spawned } = child()
  const pending = new ServerManager(context).getServer()
  await spawned
  proc.stderr.write("Error: invalid configuration\n")
  proc.stderr.write("x".repeat(256 * 1024))
  proc.stderr.write("last noisy chunk")
  proc.emit("exit", 1, null)
  const err = await pending.catch((error: unknown) => error)
  expect(err).toBeInstanceOf(ServerStartupError)
  if (!(err instanceof ServerStartupError)) throw err
  expect(err.userMessage).toBe("invalid configuration")
  expect(err.userDetails).toContain("CLI path:")
  expect(err.userDetails.length).toBeLessThan(64 * 1024)
  expect(console.error).toHaveBeenCalledWith(expect.any(String), "last noisy chunk")
  jest.advanceTimersByTime(60_000)
  expect(process.kill).not.toHaveBeenCalled()
  expect(proc.kill).not.toHaveBeenCalled()
})

it("still reports startup failure if the stderr cap cuts off an Error: line", async () => {
  const { proc, spawned } = child()
  const pending = new ServerManager(context).getServer()
  await spawned
  proc.stderr.write("x".repeat(16 * 1024 - 8) + "\nError: more detail")
  proc.emit("exit", 1, null)
  await expect(pending).rejects.toBeInstanceOf(ServerStartupError)
})

it("stops capturing stderr at readiness but keeps logging and can replace an exited server", async () => {
  const { proc, spawned } = child()
  const exit = mock(() => {})
  const manager = new ServerManager(context, exit)
  const pending = manager.getServer()
  await spawned
  const listeners = proc.stderr.listenerCount("data")
  proc.stdout.write(ready)
  const server = await pending
  proc.stderr.write("runtime stderr")
  proc.stdout.write("runtime stdout")
  expect(console.error).toHaveBeenCalledWith(expect.any(String), "runtime stderr")
  expect(console.log).toHaveBeenCalledWith(expect.any(String), "runtime stdout")
  expect(proc.stderr.listenerCount("data")).toBeLessThan(listeners)
  expect(await manager.getServer()).toBe(server)
  proc.emit("exit", 1, null)
  expect(exit).toHaveBeenCalledWith(1, null)
  const next = child(43)
  const retry = manager.getServer()
  await next.spawned
  next.proc.stdout.write(ready)
  expect((await retry).process).toBe(next.proc as unknown as ChildProcess)
  next.proc.emit("exit", 0, null)
})

it("does not spawn if disposed while the startup environment is pending", async () => {
  const env = Promise.withResolvers<Record<string, string>>()
  const manager = new ServerManager(context, undefined, () => env.promise)
  const pending = manager.getServer()
  manager.dispose()
  await expect(pending).rejects.toThrow(/disposed/i)
  env.resolve({})
  await expect(manager.getServer()).rejects.toThrow(/disposed/i)
  expect(launcher.spawn).not.toHaveBeenCalled()
})

for (const when of ["before", "at"]) {
  it(`disposal ${when} readiness rejects both waiters and signals only the owned child once`, async () => {
    const { proc, spawned } = child()
    const exit = mock(() => {})
    const manager = new ServerManager(context, exit)
    const pending = Promise.allSettled([manager.getServer(), manager.getServer()])
    await spawned
    const other = new ServerManager(context)
    const second = child(43)
    const active = other.getServer()
    await second.spawned
    second.proc.stdout.write(ready)
    const survivor = await active
    if (when === "at") proc.stdout.write(ready)
    manager.dispose()
    manager.dispose()
    for (const result of await pending) {
      expect(result.status).toBe("rejected")
      if (result.status === "rejected") expect(result.reason.message).toMatch(/disposed/i)
    }
    if (when === "before") proc.stdout.write(ready)
    proc.emit("exit", null, "SIGTERM")
    jest.advanceTimersByTime(60_000)
    expect(exit).not.toHaveBeenCalled()
    if (process.platform === "win32") {
      expect(proc.kill.mock.calls).toEqual([["SIGTERM"]])
      expect(process.kill).not.toHaveBeenCalled()
    } else {
      expect(process.kill).toHaveBeenCalledTimes(1)
      expect(process.kill).toHaveBeenCalledWith(-proc.pid, "SIGTERM")
    }
    await expect(manager.getServer()).rejects.toThrow(/disposed/i)
    expect(await other.getServer()).toBe(survivor)
    expect(second.proc.kill).not.toHaveBeenCalled()
    second.proc.emit("exit", 0, null)
  })
}
