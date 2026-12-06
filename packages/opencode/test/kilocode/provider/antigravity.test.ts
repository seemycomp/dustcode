import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import * as CrossSpawnSpawner from "@opencode-ai/core/cross-spawn-spawner"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import type { JSONSchema7 } from "@ai-sdk/provider"
import { jsonSchema, streamText, tool } from "ai"
import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Provider } from "@/provider/provider"
import { provideTmpdirServer } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"
import { TestLLMServer } from "../../lib/llm-server"

const it = testEffect(
  Layer.mergeAll(
    AppNodeBuilder.build(LayerNode.group([Provider.node, CrossSpawnSpawner.node, Database.node])),
    TestLLMServer.layer,
  ),
)
const antigravity = "antigravity-gemini-4-neon-low"
const control = "antigravity-claude-opus-5-5-low"
const providers = [
  { name: "fixture-antigravity-responses", npm: "@ai-sdk/openai", endpoint: "responses" },
  { name: "fixture-antigravity-chat", npm: "@ai-sdk/openai-compatible", endpoint: "chat/completions" },
]
const schema: JSONSchema7 = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  required: ["$schema", "exclusiveMinimum", "steps"],
  properties: {
    $schema: { type: "string" },
    exclusiveMinimum: { type: "number", minimum: 4, exclusiveMinimum: 0 },
    steps: {
      type: "array",
      items: {
        anyOf: [{ type: "number", exclusiveMinimum: 0, exclusiveMaximum: 10 }, { type: "string" }],
      },
    },
  },
}

it.live("lowers only Antigravity Gemini tool schemas on chat completions and responses", () =>
  provideTmpdirServer(
    ({ llm }) =>
      Effect.gen(function* () {
        const provider = yield* Provider.Service
        const tools = { example: tool({ inputSchema: jsonSchema(schema) }) }
        for (const { name, npm } of providers) {
          for (const id of [antigravity, control]) {
            const model = yield* provider.getModel(ProviderV2.ID.make(name), ModelV2.ID.make(id))
            expect(model.api.npm).toBe(npm)
            expect(model.api.url).toBe(llm.url)
            const language = yield* provider.getLanguage(model)
            const text = yield* Effect.promise(() => streamText({ model: language, prompt: "Reply with ok", tools }).text)
            expect(text).toBe("ok")
          }
        }

        const expected = {
          type: "object",
          required: ["$schema", "exclusiveMinimum", "steps"],
          properties: {
            $schema: { type: "string" },
            exclusiveMinimum: { type: "number", minimum: 4 },
            steps: { type: "array", items: { anyOf: [{ type: "number", minimum: 0, maximum: 10 }, { type: "string" }] } },
          },
        }
        const hits = (yield* llm.hits).map(({ url, body }) => ({ path: url.pathname, body }))
        expect(hits).toEqual(
          providers.flatMap(({ endpoint }) =>
            [antigravity, control].map((id) => {
              const fn = { name: "example", parameters: id === antigravity ? expected : schema }
              return {
                path: `/v1/${endpoint}`,
                body: expect.objectContaining({
                  model: id,
                  stream: true,
                  tools: [endpoint === "responses" ? { type: "function", ...fn } : { type: "function", function: fn }],
                }),
              }
            }),
          ),
        )
        expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema")
        expect(schema.properties?.exclusiveMinimum).toEqual({ type: "number", minimum: 4, exclusiveMinimum: 0 })
      }),
    {
      config: (url) => ({
        enabled_providers: providers.map(({ name }) => name),
        disabled_providers: ["kilo", "apertis"],
        provider: Object.fromEntries(
          providers.map(({ name, npm }) => [
            name,
            {
              npm,
              api: url,
              options: { apiKey: "test-key", baseURL: url },
              models: { [antigravity]: { tool_call: true }, [control]: { tool_call: true } },
            },
          ]),
        ),
      }),
    },
  ),
)
