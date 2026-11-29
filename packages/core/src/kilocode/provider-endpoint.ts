import { isResourceName, resourceNameError } from "@opencode-ai/llm/providers/azure"

const region = /^(?!.*--)[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/

export class EndpointConfigError extends Error {
  override name = "EndpointConfigError"
}

export const nonblank = (value: unknown): value is string => typeof value === "string" && value.trim() !== ""

export function dropBlankEndpoint(options: Record<string, unknown>) {
  if (typeof options.baseURL === "string" && !nonblank(options.baseURL)) delete options.baseURL
}

export function normalizeVertexLocation(value: string) {
  const location = value.trim().toLowerCase()
  return region.test(location) ? location : undefined
}

export function parseVertexLocation(value: string) {
  const location = normalizeVertexLocation(value)
  if (location) return location
  throw new EndpointConfigError(
    `Invalid Google Vertex location "${value}". Use a Google Cloud region or multi-region name: for example, global, eu, or us-central1.`,
  )
}

export function resolveVertexLocation(
  value: unknown,
  env: Record<string, string | undefined>,
  provider: "google-vertex" | "google-vertex-anthropic",
) {
  const vertex = provider === "google-vertex"
  return (
    [value, vertex ? env.GOOGLE_VERTEX_LOCATION : undefined, env.GOOGLE_CLOUD_LOCATION, env.VERTEX_LOCATION].find(
      nonblank,
    ) ?? (vertex ? "us-central1" : "global")
  )
}

export function vertexEndpointDerived(url: unknown) {
  return !nonblank(url) || /\$\{GOOGLE_VERTEX_(?:ENDPOINT|LOCATION)\}/.test(url)
}

export const vertexTemplate =
  "https://${GOOGLE_VERTEX_ENDPOINT}/v1/projects/${GOOGLE_VERTEX_PROJECT}/locations/${GOOGLE_VERTEX_LOCATION}/endpoints/openapi"

export function parseAzureResourceName(value: string) {
  if (!isResourceName(value)) throw new EndpointConfigError(resourceNameError(value))
  return value.trim()
}

const regional = /^([a-z0-9-]+)-aiplatform\.(?:mtls\.)?googleapis\.com$/
const rep = /^aiplatform\.([a-z0-9-]+)\.rep\.googleapis\.com$/

export function isVertexRequest(input: RequestInfo | URL) {
  const url = URL.parse(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
  if (!url || url.protocol !== "https:" || url.port) return false
  const host = url.hostname
  if (host === "aiplatform.googleapis.com" || host === "aiplatform.mtls.googleapis.com") return true
  const label = (regional.exec(host) ?? rep.exec(host))?.at(1)
  return label !== undefined && region.test(label)
}
