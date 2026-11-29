import { Config, Effect, Option, Redacted } from "effect" // kilocode_change
import * as OpenAICompatibleChat from "../protocols/openai-compatible-chat"
import { Auth, MissingCredentialError } from "../route/auth" // kilocode_change
import { AuthOptions, type AtLeastOne, type ProviderAuthOption } from "../route/auth-options"
import type { RouteDefaultsInput } from "../route/client"
import { ProviderID, type ModelID } from "../schema"

export const aiGatewayID = ProviderID.make("cloudflare-ai-gateway")
export const workersAIID = ProviderID.make("cloudflare-workers-ai")
export const aiGatewayAuthEnvVars = ["CLOUDFLARE_API_TOKEN", "CF_AIG_TOKEN"] as const
export const workersAIAuthEnvVars = ["CLOUDFLARE_API_KEY", "CLOUDFLARE_WORKERS_AI_TOKEN"] as const

type CloudflareSecret = string | Redacted.Redacted | Config.Config<string | Redacted.Redacted>

type GatewayURL = AtLeastOne<{
  readonly accountId: string
  readonly baseURL: string
}> & {
  readonly gatewayId?: string
}

export type AIGatewayOptions = GatewayURL &
  RouteDefaultsInput &
  ProviderAuthOption<"optional"> & {
    /** Cloudflare AI Gateway authentication token. Sent as `cf-aig-authorization`. */
    readonly gatewayApiKey?: CloudflareSecret
  }

type WorkersAIURL = AtLeastOne<{
  readonly accountId: string
  readonly baseURL: string
}>

export type WorkersAIOptions = WorkersAIURL & RouteDefaultsInput & ProviderAuthOption<"optional">

export const aiGatewayBaseURL = (input: GatewayURL) => {
  if (input.baseURL?.trim()) return input.baseURL.trim() // kilocode_change
  if (!input.accountId) throw new Error("CloudflareAIGateway.configure requires accountId unless baseURL is supplied")
  return `https://gateway.ai.cloudflare.com/v1/${encodeURIComponent(input.accountId)}/${encodeURIComponent(input.gatewayId?.trim() || "default")}/compat`
}

// kilocode_change start - look up ambient auth only for the outgoing gateway origin
const ambient = Auth.effect(
  Effect.gen(function* () {
    for (const name of aiGatewayAuthEnvVars) {
      const token = yield* Config.option(Config.redacted(name))
      if (Option.isSome(token) && Redacted.value(token.value) !== "") return token.value
    }
    return yield* Effect.fail(new MissingCredentialError("gatewayApiKey"))
  }),
)

const aiGatewayAuth = (input: AIGatewayOptions) => {
  if ("auth" in input && input.auth) return input.auth
  const header = "cf-aig-authorization"
  const key = input.apiKey
  const gateway = input.gatewayApiKey
  const auth =
    gateway !== undefined
      ? Auth.bearerHeader(header, Auth.optional(gateway, "gatewayApiKey"))
      : Auth.custom((request) => {
          if (request.headers[header] !== undefined) return Effect.succeed(request.headers)
          const canonical = URL.parse(request.url)?.origin === "https://gateway.ai.cloudflare.com"
          const credential = canonical
            ? ambient
            : Auth.optional(
                undefined,
                "gatewayApiKey (the environment token is sent only to gateway.ai.cloudflare.com)",
              )
          return Auth.toEffect(Auth.bearerHeader(header, credential))(request).pipe(
            Effect.catchIf(
              (error) => key !== undefined && error.reason._tag === "Authentication" && error.reason.kind === "missing",
              () => Effect.succeed(request.headers),
            ),
          )
        })
  return key === undefined ? auth : auth.andThen(Auth.bearer(key))
}
// kilocode_change end

export const workersAIBaseURL = (input: WorkersAIURL) => {
  if (input.baseURL?.trim()) return input.baseURL.trim() // kilocode_change
  if (!input.accountId) throw new Error("CloudflareWorkersAI.configure requires accountId unless baseURL is supplied")
  return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(input.accountId)}/ai/v1`
}

const workersAIAuth = (input: WorkersAIOptions) => {
  return AuthOptions.bearer(input, workersAIAuthEnvVars)
}

export const aiGatewayRoute = OpenAICompatibleChat.route.with({
  id: "cloudflare-ai-gateway",
  provider: aiGatewayID,
})

export const workersAIRoute = OpenAICompatibleChat.route.with({
  id: "cloudflare-workers-ai",
  provider: workersAIID,
})

export const routes = [aiGatewayRoute, workersAIRoute]

const aiGatewayDefaults = (options: AIGatewayOptions) => {
  const {
    accountId: _accountId,
    gatewayId: _gatewayId,
    apiKey: _apiKey,
    gatewayApiKey: _gatewayApiKey,
    baseURL: _baseURL,
    auth: _auth,
    ...rest
  } = options
  return rest
}

const workersAIDefaults = (options: WorkersAIOptions) => {
  const { accountId: _accountId, apiKey: _apiKey, auth: _auth, baseURL: _baseURL, ...rest } = options
  return rest
}

const configureAIGateway = (options: AIGatewayOptions) => {
  const route = aiGatewayRoute.with({
    ...aiGatewayDefaults(options),
    endpoint: { baseURL: aiGatewayBaseURL(options) },
    auth: aiGatewayAuth(options),
  })
  return {
    id: aiGatewayID,
    model: (modelID: string | ModelID) => route.model({ id: modelID }),
    configure: configureAIGateway,
  }
}

const configureWorkersAI = (options: WorkersAIOptions) => {
  const route = workersAIRoute.with({
    ...workersAIDefaults(options),
    endpoint: { baseURL: workersAIBaseURL(options) },
    auth: workersAIAuth(options),
  })
  return {
    id: workersAIID,
    model: (modelID: string | ModelID) => route.model({ id: modelID }),
    configure: configureWorkersAI,
  }
}

export const CloudflareAIGateway = {
  id: aiGatewayID,
  configure: configureAIGateway,
}

export const CloudflareWorkersAI = {
  id: workersAIID,
  configure: configureWorkersAI,
}
