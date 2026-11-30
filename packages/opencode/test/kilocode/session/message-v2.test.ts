import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { MessageTable } from "@opencode-ai/core/session/sql"
import { expect } from "bun:test"
import { Effect, Tracer } from "effect"
import { KiloSessionMessageOrder } from "@/kilocode/session/message-order"
import { MessageV2 } from "@/session/message-v2"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { Session } from "@/session/session"
import { testEffect } from "../../lib/effect"

const it = testEffect(LayerNode.compile(LayerNode.group([Session.node, SessionProjector.node, Database.node])))

for (const [scenario, pages] of [
  ["marker", 2],
  ["retained tail", 3],
  ["missing tail", 4],
  ["failed summary", 4],
] as const) {
  it.instance(`compacted history: ${scenario}`, () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const { id: sessionID } = yield* sessions.create({})
      const { db } = yield* Database.Service
      const ids = Array.from({ length: 180 }, () => MessageID.ascending()).sort()
      // The summary is the last row on page one; its marker starts page two.
      const marker = ids[129]!
      const summary = ids[130]!
      const tail = ids[79]!
      const model = { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test") }
      const user = { role: "user", agent: "build", model, time: { created: 1 } } as const
      const assistant = {
        ...model,
        role: "assistant",
        agent: "compaction",
        mode: "compaction",
        summary: true,
        parentID: marker,
        finish: scenario === "failed summary" ? "length" : "stop",
        path: { cwd: "/", root: "/" },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: 1 },
      } as const
      yield* db
        .insert(MessageTable)
        .values(
          ids.map((id) => ({ id, session_id: sessionID, time_created: 1, data: id === summary ? assistant : user })),
        )
      yield* sessions.updatePart({
        id: PartID.ascending(),
        sessionID,
        messageID: marker,
        type: "compaction",
        auto: false,
        tail_start_id: scenario === "marker" ? undefined : scenario === "missing tail" ? MessageID.ascending() : tail,
      })

      let reads = 0
      const result = yield* MessageV2.filterCompactedEffect(sessionID).pipe(
        Effect.withTracer({
          span(options) {
            if (options.name === "MessageV2.page") reads++
            return new Tracer.NativeSpan(options)
          },
        }),
      )
      const history = yield* MessageV2.stream(sessionID)
      expect(history.map((msg) => msg.info.id)).toEqual(ids.toReversed())
      expect(result).toEqual(MessageV2.filterCompacted(history))
      const expected =
        scenario === "marker"
          ? ids.slice(129)
          : scenario === "retained tail"
            ? [marker, summary, ...ids.slice(79, 129), ...ids.slice(131)]
            : ids
      expect(result.map((msg) => msg.info.id)).toEqual(expected)
      if (scenario === "retained tail")
        expect(KiloSessionMessageOrder.compare(result[0]!, result[2]!)).toBeGreaterThan(0)
      expect(reads).toBe(pages)
    }),
  )
}

it.instance("compacted history: missing session is empty", () =>
  Effect.gen(function* () {
    expect(yield* MessageV2.filterCompactedEffect(SessionID.make("ses_missing"))).toEqual([])
  }),
)
