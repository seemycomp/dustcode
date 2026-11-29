import { expect } from "bun:test"
import { Effect } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Provider } from "@/provider/provider"
import { testEffect } from "../../lib/effect"

const it = testEffect(LayerNode.compile(Provider.node))

it.instance(
  "validates derived endpoints at model preparation without hiding providers or overriding concrete URLs",
  Effect.gen(function* () {
    const provider = yield* Provider.Service
    const models = yield* provider.list()
    expect(Object.keys(models).sort()).toEqual(["azure", "google-vertex"])
    for (const [id, error] of [
      ["azure", "Invalid Azure resource name"],
      ["google-vertex", "Invalid Google Vertex location"],
    ]) {
      const model = yield* provider.getModel(ProviderV2.ID.make(id), ModelV2.ID.make("derived"))
      const exit = yield* provider.getLanguage(model).pipe(Effect.exit)
      expect(String(exit)).toContain(error)
    }
    const model = yield* provider.getModel(ProviderV2.ID.googleVertex, ModelV2.ID.make("custom"))
    const language = yield* provider.getLanguage(model)
    expect(language.modelId).toBe("custom")
  }),
  {
    config: {
      enabled_providers: ["azure", "google-vertex"],
      provider: {
        azure: { options: { resourceName: "not a name", baseURL: " " }, models: { derived: {} } },
        "google-vertex": {
          options: { project: "project", location: "not a region", baseURL: " " },
          models: {
            derived: {},
            custom: { provider: { npm: "@ai-sdk/openai-compatible", api: "https://vertex.example/v1" } },
          },
        },
      },
    },
  },
)
