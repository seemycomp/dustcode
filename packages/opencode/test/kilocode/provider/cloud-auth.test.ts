import { describe, expect, spyOn, test } from "bun:test"
import { GoogleAuth, JWT } from "google-auth-library"
import {
  bedrockAuth,
  providerKey,
  vertexAuth,
  vertexAuthFetch,
  vertexCredentials,
  vertexOptions,
} from "@/kilocode/provider/cloud-auth"

describe("cloud provider auth", () => {
  test("resolves Bedrock access key credentials", () => {
    expect(
      bedrockAuth({
        type: "api",
        key: "AKIATEST",
        metadata: {
          authType: "accessKey",
          secretAccessKey: "secret",
          sessionToken: "token",
          region: "eu-west-1",
        },
      }),
    ).toEqual({
      credentials: {
        accessKeyId: "AKIATEST",
        secretAccessKey: "secret",
        sessionToken: "token",
      },
      region: "eu-west-1",
    })
  })

  test("resolves Vertex service-account credentials", () => {
    const credentials = {
      type: "service_account",
      project_id: "json-project",
      client_email: "test@example.com",
      private_key: "private-key",
    }
    expect(
      vertexAuth({
        type: "api",
        key: JSON.stringify(credentials),
        metadata: { project: "override-project", location: "europe-west1" },
      }),
    ).toEqual({ credentials, project: "override-project", location: "europe-west1" })
  })

  test("rejects malformed Vertex credentials", () => {
    expect(vertexAuth({ type: "api", key: "not json" })).toBeUndefined()
  })

  test("keeps Vertex service accounts separate from API keys when project is configured elsewhere", () => {
    const credentials = { type: "service_account", client_email: "fixture@example.invalid", private_key: "fixture" }
    const auth = { type: "api", key: JSON.stringify(credentials) } as const
    expect(providerKey("google-vertex", auth)).toBeUndefined()
    expect(vertexAuth(auth)?.credentials).toEqual(credentials)
    const partial = { type: "api", key: JSON.stringify({ type: "service_account" }) } as const
    expect(vertexAuth(partial)).toBeUndefined()
    expect(providerKey("google-vertex", partial)).toBeUndefined()
    expect(providerKey("google-vertex", { type: "api", key: "fixture-key" })).toBe("fixture-key")
  })

  test("does not expose structured credentials as generic provider API keys", () => {
    expect(
      providerKey("amazon-bedrock", {
        type: "api",
        key: "AKIATEST",
        metadata: { authType: "accessKey", secretAccessKey: "secret" },
      }),
    ).toBeUndefined()
    expect(
      providerKey("google-vertex", {
        type: "api",
        key: JSON.stringify({
          type: "service_account",
          project_id: "test-project",
          client_email: "test@example.com",
          private_key: "private-key",
        }),
      }),
    ).toBeUndefined()
    expect(providerKey("anthropic", { type: "api", key: "sk-test" })).toBe("sk-test")
  })

  test("keeps Vertex credentials out of serialized provider options", () => {
    const credentials = {
      type: "service_account",
      client_email: "test@example.com",
      private_key: "private-key",
    }
    const options: Record<string, unknown> = { project: "test-project", ...vertexCredentials(credentials) }

    expect(JSON.stringify(options)).toBe('{"project":"test-project"}')
    const compatible = { ...options }
    vertexOptions("google-vertex", "@ai-sdk/openai-compatible", compatible)
    expect(compatible).toEqual({ project: "test-project" })
    vertexOptions("google-vertex", "@ai-sdk/google-vertex", options)
    expect(options).toEqual({ project: "test-project", googleAuthOptions: { credentials } })
  })

  test("uses a stored service account on compatible Vertex API requests", async () => {
    const stored = vertexAuth({
      type: "api",
      key: JSON.stringify({
        type: "service_account",
        project_id: "test-project",
        client_email: "test@example.com",
        private_key: "synthetic-key",
      }),
    })
    expect(stored).toBeDefined()
    const client = new JWT()
    client.setCredentials({ access_token: "synthetic-token", expiry_date: Date.now() + 3600_000 })
    const auth = spyOn(GoogleAuth.prototype, "getClient").mockImplementation(async function (this: GoogleAuth) {
      expect(this.jsonContent === stored?.credentials).toBe(true)
      return client
    })
    const intercept = async (_: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      expect(headers.get("authorization") === "Bearer synthetic-token").toBe(true)
      expect(headers.has("x-test")).toBe(true)
      return new Response("ok")
    }
    const send = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(intercept, { preconnect: fetch.preconnect }),
    )
    try {
      const request = new Request("https://us-central1-aiplatform.mtls.googleapis.com/v1", {
        headers: { "x-test": "1" },
      })
      await vertexAuthFetch(stored?.credentials)(request)
      expect(auth).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledTimes(1)
    } finally {
      auth.mockRestore()
      send.mockRestore()
    }
  })
})
