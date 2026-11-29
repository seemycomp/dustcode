import type { Auth } from "@/auth"
import { isVertexRequest } from "@opencode-ai/core/kilocode/provider-endpoint"

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

export function bedrockAuth(auth: Auth.Info | undefined) {
  if (auth?.type !== "api" || auth.metadata?.authType !== "accessKey") return
  const secret = auth.metadata.secretAccessKey
  if (!auth.key || !secret) return
  return {
    credentials: {
      accessKeyId: auth.key,
      secretAccessKey: secret,
      ...(auth.metadata.sessionToken ? { sessionToken: auth.metadata.sessionToken } : {}),
    },
    region: auth.metadata.region,
  }
}

function account(key: string) {
  try {
    const value: unknown = JSON.parse(key)
    if (record(value) && value.type === "service_account") return value
  } catch {
    return undefined
  }
}

export function vertexAuth(auth: Auth.Info | undefined) {
  if (auth?.type !== "api") return
  const credentials = account(auth.key)
  if (!credentials || typeof credentials.client_email !== "string" || !credentials.client_email.trim()) return
  if (typeof credentials.private_key !== "string" || !credentials.private_key.trim()) return
  const project =
    auth.metadata?.project ??
    (typeof credentials.project_id === "string" && credentials.project_id.trim() ? credentials.project_id : undefined)
  return {
    credentials,
    project,
    location: auth.metadata?.location,
  }
}

export function providerKey(providerID: string, auth: Auth.Info) {
  if (auth.type !== "api") return
  if (providerID === "amazon-bedrock" && auth.metadata?.authType === "accessKey") return
  if (
    providerID === "google-vertex" &&
    (auth.metadata?.authType === "serviceAccount" || account(auth.key) !== undefined)
  )
    return
  return auth.key
}

const VERTEX_CREDENTIALS = "kiloVertexCredentials"
const TOOL_CONTENT = "kiloOpenAICompatibleToolCallContent"

type RequestBody = Record<string, unknown>
type RequestTransform = (body: RequestBody) => RequestBody

function isRequestTransform(value: unknown): value is RequestTransform {
  return typeof value === "function"
}

function patchToolContent(npm: string, options: Record<string, unknown>) {
  const mode = options[TOOL_CONTENT]
  delete options[TOOL_CONTENT]
  if (!npm.includes("@ai-sdk/openai-compatible") || mode !== "empty-string") return

  const prev = isRequestTransform(options.transformRequestBody) ? options.transformRequestBody : undefined
  options.transformRequestBody = (body: RequestBody) => {
    const next = prev?.(body) ?? body
    if (!Array.isArray(next.messages)) return next
    return {
      ...next,
      messages: next.messages.map((msg) => {
        if (!record(msg)) return msg
        if (msg.role !== "assistant" || msg.content !== null) return msg
        if (!Array.isArray(msg.tool_calls) || msg.tool_calls.length === 0) return msg
        return { ...msg, content: "" }
      }),
    }
  }
}

export function vertexOptions(providerID: string, npm: string, options: Record<string, unknown>) {
  patchToolContent(npm, options)
  const getter = options[VERTEX_CREDENTIALS]
  delete options[VERTEX_CREDENTIALS]
  if (providerID !== "google-vertex" || npm.includes("@ai-sdk/openai-compatible")) return
  if (typeof getter !== "function") return
  options.googleAuthOptions = { credentials: getter() }
}

export function vertexCredentials(credentials: Record<string, unknown>) {
  return { [VERTEX_CREDENTIALS]: () => credentials }
}

export function vertexAuthFetch(credentials?: Record<string, unknown>) {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!isVertexRequest(input)) return fetch(input, init)
    const { GoogleAuth } = await import("google-auth-library")
    const auth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"], credentials })
    const client = await auth.getClient()
    const token = await client.getAccessToken()
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    headers.set("Authorization", `Bearer ${token.token}`)
    return fetch(input, { ...init, headers })
  }
}
