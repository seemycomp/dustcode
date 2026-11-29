import { Effect } from "effect"
import type { Agent } from "@/agent/agent"
import type { Provider } from "@/provider/provider"
import { MessageV2 } from "@/session/message-v2"
import type { SessionProcessor } from "@/session/processor"
import type { SessionID } from "@/session/schema"

type UpdateMessage = <T extends MessageV2.Info>(msg: T) => Effect.Effect<T>

const pattern = /request entity too large|function_payload_too_large/i

export namespace KiloCompactionPayloadRecovery {
  export function matches(error: MessageV2.Assistant["error"]) {
    if (!error) return false
    if (error.name !== "ContextOverflowError" && error.name !== "APIError") return false
    return pattern.test([error.data.message, error.data.responseBody].filter(Boolean).join("\n"))
  }

  export function prompt(text: string) {
    return [
      "The previous compaction request exceeded the provider's 4MB payload limit.",
      "Older tool outputs and media attachments were removed from this compaction request.",
      text,
    ].join("\n\n")
  }

  export function strip(messages: MessageV2.WithParts[]): MessageV2.WithParts[] {
    return messages.map((msg) => ({
      ...msg,
      parts: msg.parts.map((part) => {
        if (part.type === "tool" && part.state.status === "completed") {
          return {
            ...part,
            state: {
              ...part.state,
              output: "",
              attachments: [],
              time: { ...part.state.time, compacted: part.state.time.compacted ?? Date.now() },
            },
          }
        }
        if (part.type === "file" && MessageV2.isMedia(part.mime)) {
          return {
            id: part.id,
            messageID: part.messageID,
            sessionID: part.sessionID,
            type: "text",
            text: `[Attached ${part.mime}: ${part.filename ?? "file"}]`,
          }
        }
        return part
      }),
    }))
  }

  export function process(input: {
    processor: SessionProcessor.Handle
    user: MessageV2.User
    agent: Agent.Info
    sessionID: SessionID
    model: Provider.Model
    prompt: (context: string[]) => string
    messages: MessageV2.WithParts[]
    serialize: (message: MessageV2.WithParts) => string
    updateMessage: UpdateMessage
  }) {
    const build = (items: MessageV2.WithParts[]) => {
      const conversation = items.map(input.serialize).filter(Boolean).join("\n\n")
      return input.prompt(conversation ? [conversation] : [])
    }

    const run = Effect.fn("KiloCompactionPayloadRecovery.process")(function* (text: string) {
      return yield* input.processor.process({
        user: input.user,
        agent: input.agent,
        sessionID: input.sessionID,
        tools: {},
        system: [],
        messages: [
          {
            role: "user",
            content: [{ type: "text", text }],
          },
        ],
        model: input.model,
      })
    })

    return run(build(input.messages)).pipe(
      Effect.flatMap((result) => {
        if (result !== "compact" && (result !== "stop" || !matches(input.processor.message.error))) {
          return Effect.succeed(result)
        }
        if (result === "compact" && !matches(input.processor.compactError?.())) {
          return Effect.succeed(result)
        }
        return Effect.gen(function* () {
          input.processor.message.error = undefined
          input.processor.message.finish = undefined
          yield* input.updateMessage(input.processor.message)
          return yield* run(prompt(build(strip(input.messages))))
        })
      }),
    )
  }
}
