import { expect } from "bun:test"
import { mkdir, rm } from "node:fs/promises"
import path from "node:path"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Database } from "@opencode-ai/core/database/database"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Profile } from "@opencode-ai/core/kilocode/profile"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Cause, Effect, Exit, Fiber } from "effect"
import { Config } from "@/config/config"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { KiloSessions } from "@/kilo-sessions/kilo-sessions"
import { Global } from "@opencode-ai/core/global"
import * as Hooks from "@/kilocode/hooks"
import * as HookConfig from "@/kilocode/hooks/config"
import { Session } from "@/session/session"
import { SessionPrompt } from "@/session/prompt"
import { provideTmpdirServer, seedProject, TestInstance } from "../fixture/fixture"
import { pollWithTimeout, testEffect } from "../lib/effect"
import { TestLLMServer } from "../lib/llm-server"

const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      Hooks.node,
      Config.node,
      Database.node,
      CrossSpawnSpawner.node,
      SessionPrompt.node,
      Session.node,
      SessionProjector.node,
      LayerNode.make({ service: TestLLMServer, layer: TestLLMServer.layer, deps: [] }),
    ]),
    [
      [KiloSessions.node, KiloSessions.testLayer],
      [RuntimeFlags.node, RuntimeFlags.layer({ experimentalEventSystem: true })],
    ],
  ),
)

const command = (line: string) => ({ type: "command" as const, command: line })
const groups = (line: string, matcher?: string) => [{ matcher, hooks: [command(line)] }]
const reject =
  process.platform === "win32"
    ? "[Console]::Error.WriteLine('Hook refused this action'); exit 2"
    : "echo 'Hook refused this action' >&2; exit 2"
const echo = (text: string) => `echo '${text}'`

async function project(dir: string, config: Config.Info) {
  const folder = path.join(dir, Profile.dir())
  await mkdir(folder, { recursive: true })
  await Bun.write(path.join(folder, "kilo.json"), JSON.stringify(config))
}

const global = (data: Config.Info) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const file = path.join(Global.Path.config, "kilo.json")
      const before = (await Bun.file(file).exists()) ? await Bun.file(file).text() : undefined
      await Bun.write(file, JSON.stringify(data))
      return { file, before }
    }),
    ({ file, before }) =>
      Effect.promise(async () => {
        if (before === undefined) await rm(file, { force: true })
        else await Bun.write(file, before)
      }),
  )

it.instance("does not let a project approve its own command hooks", () =>
  Effect.gen(function* () {
    const ctx = yield* TestInstance
    yield* Effect.promise(() =>
      project(ctx.directory, {
        hook_trusted_projects: [ctx.directory],
        hooks: { PreToolUse: groups("unused") },
      }),
    )
    const config = yield* Config.Service
    expect((yield* config.get()).hooks).toBeUndefined()
    expect((yield* config.warnings()).some((warning) => warning.message.includes("Project hooks are disabled"))).toBe(
      true,
    )
  }),
)

it.instance("requires both checkout roots to be approved for inherited worktree hooks", () =>
  Effect.gen(function* () {
    const { directory } = yield* TestInstance
    const primary = path.join(directory, "primary")
    const worktree = path.join(directory, "worktree")
    yield* Effect.promise(() => mkdir(worktree))
    yield* Effect.promise(() => project(primary, {}))
    const source = path.join(primary, Profile.dir(), "kilo.json")
    const personal = Global.Path.config
    expect(HookConfig.allowed(source, personal, worktree, [primary], primary)).toBe(false)
    expect(HookConfig.allowed(source, personal, worktree, [worktree], primary)).toBe(false)
    expect(HookConfig.allowed(source, personal, worktree, [primary, worktree], primary)).toBe(true)
  }),
)

for (const [line, reason, timeout] of [
  ["echo local-check-passed", undefined, 15],
  ["echo local-lint-diagnostic; exit 1", "local-lint-diagnostic", 15],
  ['bun -e "setTimeout(() => {}, 15000)"', "unavailable or timed out", 1],
] as const) {
  it.instance(
    `checks Goal completion with: ${line}`,
    () =>
      Effect.gen(function* () {
        yield* global({ hooks: { GoalComplete: [{ hooks: [{ ...command(line), timeout }] }] } })
        yield* seedProject
        const hooks = yield* Hooks.Service
        const session = yield* (yield* Session.Service).create({ title: "Required local checks" })
        const result = yield* hooks.run({ event: "GoalComplete", sessionID: session.id })
        if (reason) {
          expect(result.checked).toBeUndefined()
          expect(result.block).toContain(reason)
          return
        }
        expect(result.checked).toBe(true)
        expect(result.block).toBeUndefined()
      }),
    25000,
  )
}

it.instance(
  "loads approved project hooks and sends event JSON to the command",
  () =>
    Effect.gen(function* () {
      const ctx = yield* TestInstance
      yield* global({ hook_trusted_projects: [ctx.directory] })
      // Echo one field from stdin rather than returning the whole JSON object as a hook response.
      const read =
        process.platform === "win32"
          ? `([Console]::In.ReadLine() | ConvertFrom-Json).prompt`
          : `bun -e 'console.log(JSON.parse(await Bun.stdin.text()).prompt)'`
      yield* Effect.promise(() =>
        project(ctx.directory, {
          hooks: { UserPromptSubmit: groups(read), PreToolUse: groups(reject, "Edit|Write") },
        }),
      )
      const hooks = yield* Hooks.Service
      const config = yield* Config.Service
      expect((yield* config.get()).hooks?.UserPromptSubmit).toEqual(groups(read))
      yield* seedProject
      const session = yield* (yield* Session.Service).create({ title: "Hooks" })
      const context = yield* hooks.run({
        event: "UserPromptSubmit",
        sessionID: session.id,
        data: { prompt: "supplied over stdin" },
      })
      expect(context.context).toEqual(["supplied over stdin"])
      expect((yield* hooks.run({ event: "PreToolUse", sessionID: session.id, match: "read" })).block).toBeUndefined()
      expect((yield* hooks.run({ event: "PreToolUse", sessionID: session.id, match: "edit" })).block).toBeDefined()
    }),
  20000,
)

it.live("rejects a prompt before persisting it or contacting the model", () =>
  Effect.gen(function* () {
    yield* global({ hooks: { UserPromptSubmit: groups(reject) } })
    yield* provideTmpdirServer(({ llm }) =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const session = yield* sessions.create({ title: "Hooks" })
        const prompt = yield* SessionPrompt.Service
        const exit = yield* Effect.exit(
          prompt.prompt({ sessionID: session.id, parts: [{ type: "text", text: "hello" }] }),
        )
        expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBeInstanceOf(Hooks.Blocked)
        expect(yield* sessions.messages({ sessionID: session.id })).toEqual([])
        expect(yield* llm.hits).toHaveLength(0)
      }),
    )
  }),
)

it.instance(
  "filters hooks by workspace path and rejects invalid required filters",
  () =>
    Effect.gen(function* () {
      yield* global({
        hooks: {
          GoalComplete: [
            {
              hooks: [
                { ...command("exit 1"), workspace: "/nonexistent-workspace" },
                { ...command("exit 0"), workspace: "[" },
              ],
            },
          ],
          SessionStart: [
            {
              hooks: [
                { ...command(echo("unfiltered")), workspace: "  " },
                { ...command(echo("matched")), workspace: ".*opencode-test-.*" },
                { ...command(echo("unmatched")), workspace: "/nonexistent-workspace" },
              ],
            },
          ],
        },
      })
      yield* seedProject
      const hooks = yield* Hooks.Service
      const session = yield* (yield* Session.Service).create({ title: "Workspace hook filters" })
      const started = yield* hooks.run({ event: "SessionStart", sessionID: session.id })
      expect(started.context).toEqual(["unfiltered", "matched"])
      const complete = yield* hooks.run({ event: "GoalComplete", sessionID: session.id })
      expect(complete.block).toContain("Invalid workspace regex")
    }),
  30000,
)

it.live(
  "does not admit a prompt after the session is stopped during its submit hook",
  () =>
    Effect.gen(function* () {
      const script =
        process.platform === "win32"
          ? "New-Item -Path hook-ready -ItemType File; Start-Sleep -Seconds 30"
          : "touch hook-ready; sleep 30"
      yield* global({ hooks: { UserPromptSubmit: groups(script) } })
      yield* provideTmpdirServer(({ dir, llm }) =>
        Effect.gen(function* () {
          const sessions = yield* Session.Service
          const session = yield* sessions.create({ title: "Hooks" })
          const prompt = yield* SessionPrompt.Service
          const fiber = yield* prompt
            .prompt({ sessionID: session.id, parts: [{ type: "text", text: "hello" }] })
            .pipe(Effect.forkChild)
          yield* pollWithTimeout(
            Effect.promise(async () => (await Bun.file(path.join(dir, "hook-ready")).exists()) || undefined),
            "Submit hook did not start",
            "8 seconds",
          )
          yield* prompt.cancel(session.id, "session")
          const exit = yield* Fiber.await(fiber).pipe(Effect.timeout("5 seconds"))
          expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true)
          expect(yield* sessions.messages({ sessionID: session.id })).toEqual([])
          expect(yield* llm.hits).toHaveLength(0)
        }),
      )
    }),
  20000,
)

it.live(
  "blocks a tool and allows a single continuation from the Stop hook",
  () =>
    Effect.gen(function* () {
      const llm = yield* TestLLMServer
      yield* global({
        hooks: {
          SessionStart: groups(echo("startup hook context"), "startup"),
          PreToolUse: groups(reject, "Glob"),
          PostToolUse: groups(
            echo('{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"post-tool context"}}'),
            "Grep",
          ),
          Stop: groups(echo('{"decision":"block","reason":"check the result once more"}')),
        },
        model: "test/test-model",
        provider: {
          test: {
            name: "Test",
            npm: "@ai-sdk/openai-compatible",
            options: { baseURL: llm.url, apiKey: "test-key" },
            models: { "test-model": { name: "Test", tool_call: true, limit: { context: 100000, output: 10000 } } },
          },
        },
      })
      yield* provideTmpdirServer(({ llm }) =>
        Effect.gen(function* () {
          const sessions = yield* Session.Service
          const session = yield* sessions.create({
            title: "Hooks",
            permission: [{ permission: "grep", pattern: "*", action: "allow" }],
          })
          const prompt = yield* SessionPrompt.Service
          yield* llm.tool("glob", { pattern: "*.txt" })
          yield* llm.tool("grep", { pattern: "sample" })
          yield* llm.text("initial answer")
          yield* llm.text("final answer")
          const result = yield* prompt.prompt({
            sessionID: session.id,
            parts: [{ type: "text", text: "find text files" }],
          })
          expect(result.parts.some((part) => part.type === "text" && part.text === "final answer")).toBe(true)
          const hits = yield* llm.hits
          expect(hits).toHaveLength(4)
          expect(JSON.stringify(hits[0]?.body)).toContain("startup hook context")
          expect(JSON.stringify(hits[1]?.body)).toContain("PreToolUse hook blocked the action")
          expect(JSON.stringify(hits[2]?.body)).toContain("post-tool context")
          expect(JSON.stringify(hits[3]?.body)).toContain("check the result once more")
        }),
      )
    }),
  40000,
)
