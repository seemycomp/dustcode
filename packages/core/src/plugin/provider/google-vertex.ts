import { Effect } from "effect"
import { define } from "../internal"
import { ProviderV2 } from "../../provider"
// kilocode_change start
import {
  dropBlankEndpoint,
  isVertexRequest,
  normalizeVertexLocation,
  parseVertexLocation,
  resolveVertexLocation,
  vertexEndpointDerived,
  vertexTemplate,
} from "../../kilocode/provider-endpoint"
// kilocode_change end

function resolveProject(options: Record<string, any>) {
  // models.dev advertises GOOGLE_VERTEX_PROJECT for Vertex, while Google SDKs
  // and ADC examples commonly use the broader Google Cloud project aliases.
  return (
    options.project ??
    process.env.GOOGLE_VERTEX_PROJECT ??
    process.env.GOOGLE_CLOUD_PROJECT ??
    process.env.GCP_PROJECT ??
    process.env.GCLOUD_PROJECT
  )
}

function vertexEndpoint(location: string) {
  if (location === "global") return "aiplatform.googleapis.com"
  return `${location}-aiplatform.googleapis.com`
}

function replaceVertexVars(value: string, project: string | undefined, location: string) {
  // Vertex OpenAI-compatible endpoints are stored as templates in the catalog;
  // expand them after provider config/env project and location have been resolved.
  return value
    .replaceAll("${GOOGLE_VERTEX_PROJECT}", project ?? "${GOOGLE_VERTEX_PROJECT}")
    .replaceAll("${GOOGLE_VERTEX_LOCATION}", location)
    .replaceAll("${GOOGLE_VERTEX_ENDPOINT}", vertexEndpoint(location))
}

// kilocode_change start - inspect the outgoing URL before touching ambient credentials
function authFetch(runtime?: unknown) {
  // Native Vertex SDKs handle ADC internally. OpenAI-compatible Vertex endpoints
  // do not, so inject a Google access token into their fetch path.
  return async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const send = typeof runtime === "function" ? runtime : fetch
    if (!isVertexRequest(input)) return send(input, init)
    const { GoogleAuth } = await import("google-auth-library")
    const auth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] })
    const client = await auth.getClient()
    const token = await client.getAccessToken()
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    headers.set("Authorization", `Bearer ${token.token}`)
    return send(input, { ...init, headers })
  }
}
// kilocode_change end

export const GoogleVertexPlugin = define({
  id: "google-vertex",
  effect: Effect.fn(function* (ctx) {
    yield* ctx.catalog.transform(
      Effect.fn(function* (evt) {
        for (const item of evt.provider.list()) {
          if (item.provider.api.type !== "aisdk") continue
          if (
            item.provider.api.package !== "@ai-sdk/google-vertex" &&
            !(
              item.provider.id === ProviderV2.ID.googleVertex &&
              item.provider.api.package.includes("@ai-sdk/openai-compatible")
            )
          )
            continue
          const project = resolveProject(item.provider.request.body)
          // kilocode_change start - leave invalid catalog inputs for selected-model validation
          const location = normalizeVertexLocation(
            resolveVertexLocation(item.provider.request.body.location, process.env, "google-vertex"),
          )
          // kilocode_change end
          evt.provider.update(item.provider.id, (provider) => {
            if (project) provider.request.body.project = project
            // kilocode_change start
            if (location) provider.request.body.location = location
            if (location && provider.api.type === "aisdk" && provider.api.url) {
              provider.api.url = replaceVertexVars(provider.api.url, project, location)
            }
            // kilocode_change end
          })
        }
      }),
    )
    yield* ctx.aisdk.sdk(
      Effect.fn(function* (evt) {
        if (evt.model.providerID === ProviderV2.ID.googleVertex && evt.package.includes("@ai-sdk/openai-compatible")) {
          // kilocode_change start - resolve catalog templates only after checking the region
          dropBlankEndpoint(evt.options)
          if (vertexEndpointDerived(evt.options.baseURL)) {
            const location = parseVertexLocation(
              resolveVertexLocation(evt.options.location, process.env, "google-vertex"),
            )
            const project = resolveProject(evt.options)
            const url = evt.options.baseURL ?? (project ? vertexTemplate : undefined)
            evt.options.location = location
            if (url) evt.options.baseURL = replaceVertexVars(url, project, location)
          }
          // kilocode_change end
          evt.options.fetch = authFetch(evt.options.fetch)
          return
        }
        if (evt.package !== "@ai-sdk/google-vertex") return
        const mod = yield* Effect.promise(() => import("@ai-sdk/google-vertex"))
        const project = resolveProject(evt.options)
        // kilocode_change start
        dropBlankEndpoint(evt.options)
        const raw = resolveVertexLocation(evt.options.location, process.env, "google-vertex")
        const location = vertexEndpointDerived(evt.options.baseURL) ? parseVertexLocation(raw) : raw
        // kilocode_change end
        const options = { ...evt.options }
        delete options.fetch
        evt.sdk = mod.createVertex({
          ...options,
          project,
          location,
        })
      }),
    )
    yield* ctx.aisdk.language(
      Effect.fn(function* (evt) {
        if (evt.model.providerID !== ProviderV2.ID.googleVertex) return
        evt.language = evt.sdk.languageModel(String(evt.model.api.id).trim())
      }),
    )
  }),
})

export const GoogleVertexAnthropicPlugin = define({
  id: "google-vertex-anthropic",
  effect: Effect.fn(function* (ctx) {
    yield* ctx.catalog.transform(
      Effect.fn(function* (evt) {
        for (const item of evt.provider.list()) {
          if (item.provider.api.type !== "aisdk") continue
          if (item.provider.api.package !== "@ai-sdk/google-vertex/anthropic") continue
          const project =
            item.provider.request.body.project ??
            process.env.GOOGLE_CLOUD_PROJECT ??
            process.env.GCP_PROJECT ??
            process.env.GCLOUD_PROJECT
          // kilocode_change start
          const location = normalizeVertexLocation(
            resolveVertexLocation(item.provider.request.body.location, process.env, "google-vertex-anthropic"),
          )
          // kilocode_change end
          evt.provider.update(item.provider.id, (provider) => {
            if (project) provider.request.body.project = project
            if (location) provider.request.body.location = location // kilocode_change
          })
        }
      }),
    )
    yield* ctx.aisdk.sdk(
      Effect.fn(function* (evt) {
        if (evt.package !== "@ai-sdk/google-vertex/anthropic") return
        const mod = yield* Effect.promise(() => import("@ai-sdk/google-vertex/anthropic"))
        const project =
          typeof evt.options.project === "string"
            ? evt.options.project
            : (process.env.GOOGLE_CLOUD_PROJECT ?? process.env.GCP_PROJECT ?? process.env.GCLOUD_PROJECT)
        // kilocode_change start
        dropBlankEndpoint(evt.options)
        const raw = resolveVertexLocation(evt.options.location, process.env, "google-vertex-anthropic")
        const location = vertexEndpointDerived(evt.options.baseURL) ? parseVertexLocation(raw) : raw
        // kilocode_change end
        evt.sdk = mod.createVertexAnthropic({
          ...evt.options,
          project,
          location,
          // Continental multi-regions (eu, us) require Regional Endpoint Platform
          // domains; the default {region}-aiplatform.googleapis.com does not resolve.
          ...((location === "eu" || location === "us") && project && !evt.options.baseURL
            ? {
                baseURL: `https://aiplatform.${location}.rep.googleapis.com/v1/projects/${project}/locations/${location}/publishers/anthropic/models`,
              }
            : {}),
        })
      }),
    )
    yield* ctx.aisdk.language(
      Effect.fn(function* (evt) {
        if (evt.model.providerID !== ProviderV2.ID.make("google-vertex-anthropic")) return
        evt.language = evt.sdk.languageModel(String(evt.model.api.id).trim())
      }),
    )
  }),
})
