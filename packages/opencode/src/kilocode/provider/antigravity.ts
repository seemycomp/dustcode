import type { LanguageModelV3 } from "@ai-sdk/provider"
import { wrapLanguageModel } from "ai"
import { isRecord } from "@/util/record"

const maps = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas", "dependencies"])
const children = new Set([
  "items",
  "prefixItems",
  "additionalItems",
  "additionalProperties",
  "unevaluatedItems",
  "unevaluatedProperties",
  "contains",
  "propertyNames",
  "anyOf",
  "oneOf",
  "allOf",
  "not",
  "if",
  "then",
  "else",
])

function lower(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(lower)
  if (!isRecord(value)) return value

  const { $schema: _schema, exclusiveMinimum: min, exclusiveMaximum: max, ...rest } = value
  const schema = Object.fromEntries(
    Object.entries(rest).map(([key, item]) => {
      if (maps.has(key) && isRecord(item)) {
        return [key, Object.fromEntries(Object.entries(item).map(([name, child]) => [name, lower(child)]))]
      }
      return [key, children.has(key) ? lower(item) : item]
    }),
  )
  // Gemini only accepts inclusive bounds here. Keep the strongest supported
  // hint on the wire; the tool's original schema still validates the input.
  if (typeof min === "number") {
    schema.minimum = typeof schema.minimum === "number" ? Math.max(min, schema.minimum) : min
  }
  if (typeof max === "number") {
    schema.maximum = typeof schema.maximum === "number" ? Math.min(max, schema.maximum) : max
  }
  return schema
}

export function antigravityLanguage(model: LanguageModelV3, npm: string, id: string): LanguageModelV3 {
  if (npm !== "@ai-sdk/openai-compatible" && npm !== "@ai-sdk/openai") return model
  if (!/^antigravity-gemini-/i.test(id)) return model
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v3",
      async transformParams({ params }) {
        if (!params.tools?.length) return params
        return {
          ...params,
          tools: params.tools.map((tool) => {
            if (tool.type !== "function") return tool
            const schema = lower(tool.inputSchema)
            return isRecord(schema) ? { ...tool, inputSchema: schema } : tool
          }),
        }
      },
    },
  })
}
