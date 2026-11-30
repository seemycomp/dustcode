import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { expect } from "bun:test"
import { Effect, Fiber } from "effect"
import { Config } from "../../../src/config/config"
import { Permission } from "../../../src/permission"
import { Server } from "../../../src/server/server"
import { Session } from "../../../src/session/session"
import { provideInstance, reloadInstance, TestInstance, tmpdirScoped } from "../../fixture/fixture"
import { pollWithTimeout, testEffectShared } from "../../lib/effect"

const it = testEffectShared(
  LayerNode.compile(
    LayerNode.group([Permission.node, Session.node, SessionProjector.node, Config.node, CrossSpawnSpawner.node]),
  ),
)

it.instance(
  "an interactive session grant answers only its request and never escapes its policy, directory or lifetime",
  () =>
    Effect.gen(function* () {
      const svc = yield* Permission.Service
      const sessions = yield* Session.Service
      const cfg = yield* Config.Service
      const before = (yield* cfg.getGlobal()).permission
      const session = yield* sessions.create({})
      const child = yield* sessions.create({ parentID: session.id })
      const sibling = yield* sessions.create({})
      const { directory } = yield* TestInstance
      const other = yield* tmpdirScoped()
      const pattern = "/external/demo/*"
      const input = {
        sessionID: session.id,
        permission: "external_directory",
        patterns: [pattern],
        always: [pattern],
        ruleset: [],
        metadata: {},
      }
      const ask = Effect.fn(function* (patch: Partial<Permission.AskInput> = {}) {
        const id = PermissionV1.ID.ascending()
        const fiber = yield* svc.ask({ ...input, ...patch, id }).pipe(Effect.forkScoped)
        const request = yield* pollWithTimeout(svc.pending(id), "expected a pending ask")
        return { id, fiber, request }
      })
      const first = yield* ask()
      const queued = yield* ask()
      const grant = { sessionID: session.id, pattern }
      const body = { reply: "once", interactive: true, sessionGrant: grant }
      const post = (payload: unknown, dir = directory) =>
        Effect.promise(
          async () =>
            (
              await Server.Default().app.request(`/permission/${first.id}/reply`, {
                method: "POST",
                headers: { "Content-Type": "application/json", "x-kilo-directory": dir },
                body: JSON.stringify(payload),
              })
            ).status,
        )
      expect(first.request.metadata.sessionGrant).toBe(true)
      expect(yield* post(body, other)).toBe(404)
      for (const invalid of [
        { ...body, sessionGrant: { ...grant, sessionID: child.id } },
        { ...body, sessionGrant: { ...grant, pattern: "*" } },
        { ...body, interactive: false },
        { ...body, reply: "always" },
        { ...body, reply: "reject" },
      ])
        expect(yield* post(invalid)).toBe(400)
      expect(yield* svc.pending(first.id)).toBeDefined()
      expect(yield* post(body)).toBe(200)
      expect(yield* Fiber.join(first.fiber)).toEqual({ manual: true })
      expect(yield* post(body)).toBe(404)
      expect(yield* svc.pending(queued.id)).toBeDefined()
      yield* svc.reply({ requestID: queued.id, reply: "once" })
      expect(yield* svc.ask(input)).toMatchObject({
        manual: false,
        rule: { permission: input.permission, pattern, source: "session" },
      })
      expect((yield* cfg.getGlobal()).permission).toEqual(before)
      expect((yield* sessions.get(session.id)).permission).toEqual(session.permission)

      const once = Effect.fn(function* (patch: Partial<Permission.AskInput>) {
        const { id } = yield* ask(patch)
        yield* svc.reply({ requestID: id, reply: "once", interactive: true })
      })
      yield* once({}).pipe(provideInstance(other))
      for (const patch of [
        { sessionID: child.id },
        { sessionID: sibling.id },
        { permission: "edit" },
        { patterns: ["/different"], always: [pattern] },
        { always: ["/external/demo/narrow"] },
      ])
        yield* once(patch)

      const deny = [{ permission: input.permission, pattern, action: "deny" as const }]
      for (const patch of [{ ruleset: deny }, { hardRuleset: deny }]) {
        expect(yield* svc.ask({ ...input, ...patch }).pipe(Effect.flip)).toBeInstanceOf(Permission.DeniedError)
      }
      const read = { permission: "read", patterns: ["README.md"], always: ["*"] }
      const ordinary = yield* ask(read)
      yield* svc.grant({ requestID: ordinary.id, reply: "once", interactive: true }, { ...grant, pattern: "*" })
      expect((yield* svc.ask({ ...input, ...read })).manual).toBe(false)
      yield* once({ ...read, patterns: ["private.env"] })
      const narrow = yield* ask({ permission: "edit", always: ["*", "demo.txt"], metadata: { rules: ["demo.txt"] } })
      expect(
        yield* svc.grant({ requestID: narrow.id, reply: "once", interactive: true }, { ...grant, pattern: "*" }),
      ).toBe(false)
      expect(
        yield* svc.grant({ requestID: narrow.id, reply: "once", interactive: true }, { ...grant, pattern: "demo.txt" }),
      ).toBe(true)
      for (const patch of [
        { always: [] },
        { metadata: { disableAlways: true } },
        { metadata: { skillShell: true } },
        { metadata: { sandboxEscalation: true } },
        { permission: "edit", patterns: ["AGENTS.md"], always: ["*"] },
      ]) {
        const askOnce = yield* ask(patch)
        expect(askOnce.request.metadata.sessionGrant).toBe(false)
        expect(
          yield* svc.grant(
            { requestID: askOnce.id, reply: "once", interactive: true },
            { ...grant, pattern: askOnce.request.always.at(0) ?? pattern },
          ),
        ).toBe(false)
        expect(yield* svc.pending(askOnce.id)).toBeDefined()
        yield* svc.reply({ requestID: askOnce.id, reply: "once", interactive: true })
      }
      const stale = yield* ask({ permission: "edit" })
      yield* sessions.remove(session.id)
      expect(yield* svc.grant({ requestID: stale.id, reply: "once", interactive: true }, grant)).toBe(false)
      yield* once({})
      const last = yield* ask({ sessionID: sibling.id })
      yield* svc.grant({ requestID: last.id, reply: "once", interactive: true }, { ...grant, sessionID: sibling.id })
      expect((yield* svc.ask({ ...input, sessionID: sibling.id })).manual).toBe(false)
      yield* reloadInstance({ directory })
      yield* once({ sessionID: sibling.id }).pipe(provideInstance(directory))
    }),
  30_000,
)
