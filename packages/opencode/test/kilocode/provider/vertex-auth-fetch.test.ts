import { expect, spyOn } from "bun:test"
import { Effect } from "effect"
import { GoogleAuth } from "google-auth-library"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Provider } from "@/provider/provider"
import { testEffect } from "../../lib/effect"

const it = testEffect(LayerNode.compile(Provider.node))

it.instance(
  "does not resolve Google credentials for an explicit compatible endpoint",
  Effect.gen(function* () {
    const provider = yield* Provider.Service
    const model = yield* provider.getModel(ProviderV2.ID.googleVertex, ModelV2.ID.make("custom"))
    const language = yield* provider.getLanguage(model)
    yield* Effect.promise(async () => {
      const auth = spyOn(GoogleAuth.prototype, "getClient").mockImplementation(async () => {
        throw new Error("Unexpected Google credential lookup")
      })
      const intercept = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        expect(url).toBe("https://vertex.example/v1/chat/completions")
        expect(new Headers(init?.headers).get("authorization") === "Bearer explicit-key").toBe(true)
        return Response.json({ choices: [{ message: { role: "assistant", content: "Hello" }, finish_reason: "stop" }] })
      }
      const send = spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(intercept, { preconnect: fetch.preconnect }),
      )
      try {
        const result = await language.doGenerate({ prompt: [] })
        expect(result.content).toEqual([{ type: "text", text: "Hello" }])
        expect(auth).not.toHaveBeenCalled()
        expect(send).toHaveBeenCalledTimes(1)
      } finally {
        auth.mockRestore()
        send.mockRestore()
      }
    })
  }),
  {
    config: {
      enabled_providers: ["google-vertex"],
      provider: {
        "google-vertex": {
          options: { project: "project", location: "global", apiKey: "explicit-key" },
          models: { custom: { provider: { npm: "@ai-sdk/openai-compatible", api: "https://vertex.example/v1" } } },
        },
      },
    },
  },
)
