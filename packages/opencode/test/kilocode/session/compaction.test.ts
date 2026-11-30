import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { expect } from "bun:test"
import { Effect } from "effect"
import { KiloSessionCompaction } from "@/kilocode/session/compaction"
import { MessageV2 } from "@/session/message-v2"
import { MessageID, SessionID } from "@/session/schema"
import { Session } from "@/session/session"
import { NotFoundError } from "@/storage/storage"
import { testEffect } from "../../lib/effect"

const it = testEffect(LayerNode.compile(LayerNode.group([Session.node, MessageV2.node, SessionProjector.node])))

it.instance("a missing summary is empty only if its session still exists", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({})
    const messageID = MessageID.ascending()
    expect(yield* KiloSessionCompaction.summary(sessions, { sessionID: chat.id, messageID })).toBeUndefined()
    const sessionID = SessionID.make("ses_missing")
    const error = yield* Effect.flip(KiloSessionCompaction.summary(sessions, { sessionID, messageID }))
    expect(error).toBeInstanceOf(NotFoundError)
    expect(error.message).toBe(`Session not found: ${sessionID}`)
  }),
)
