import { describe, expect, it } from "bun:test"
import { inflateSync } from "node:zlib"
import { probeCustomProvider } from "../../src/shared/custom-provider-probe"

describe("custom provider API tests", () => {
  it("returns redacted errors when credentials contain invalid header characters", async () => {
    for (const credentials of [
      { apiKey: "malformed-secret\nsecond-line" },
      { headers: { Authorization: "header-secret\nsecond-line" } },
    ]) {
      const result = await probeCustomProvider(
        {
          npm: "@ai-sdk/openai-compatible",
          baseURL: "http://127.0.0.1:1",
          model: "test-model",
          image: false,
          ...credentials,
        },
        () => {},
      )
      expect(result.error).toBeTruthy()
      expect(JSON.stringify(result)).not.toContain("malformed-secret")
      expect(JSON.stringify(result)).not.toContain("header-secret")
    }
  })

  it("honors custom content-type headers regardless of casing", async () => {
    const received: Array<string | null> = []
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        received.push(request.headers.get("content-type"))
        return Response.json({ ok: true })
      },
    })
    try {
      await probeCustomProvider(
        {
          npm: "@ai-sdk/openai-compatible",
          baseURL: server.url.toString(),
          model: "test-model",
          image: false,
          headers: { "content-type": "application/vnd.example+json" },
        },
        () => {},
      )
      expect(received).toEqual(["application/vnd.example+json"])
    } finally {
      server.stop(true)
    }
  })

  it("sends text and image requests using each transport and reports the HTTP exchange", async () => {
    const received: Array<{ path: string; headers: Headers; body: Record<string, unknown> }> = []
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        received.push({ path: new URL(request.url).pathname, headers: request.headers, body: await request.json() })
        return Response.json({ output: "ok" }, { headers: { "x-request-id": "probe-123" } })
      },
    })
    try {
      for (const npm of ["@ai-sdk/openai-compatible", "@ai-sdk/openai", "@ai-sdk/anthropic"] as const) {
        for (const image of [false, true]) {
          const previews: unknown[] = []
          const result = await probeCustomProvider(
            {
              npm,
              baseURL: `${server.url}v1/`,
              model: "test-model",
              apiKey: "test-secret",
              headers: { "X-Custom": "custom-secret" },
              image,
            },
            (request) => previews.push(request),
          )
          const sent = received.at(-1)!
          expect(sent.path).toBe(
            npm === "@ai-sdk/anthropic"
              ? "/v1/messages"
              : npm === "@ai-sdk/openai"
                ? "/v1/responses"
                : "/v1/chat/completions",
          )
          expect(sent.headers.get(npm === "@ai-sdk/anthropic" ? "x-api-key" : "authorization")).toBe(
            npm === "@ai-sdk/anthropic" ? "test-secret" : "Bearer test-secret",
          )
          expect(sent.headers.get("x-custom")).toBe("custom-secret")
          expect(sent.body.model).toBe("test-model")
          expect(sent.body.stream).toBe(false)
          if (!image) {
            expect(npm === "@ai-sdk/openai" ? sent.body.input : sent.body.messages).toEqual([
              { role: "user", content: "Reply with OK." },
            ])
          }
          const content = JSON.stringify(sent.body)
          expect(content.includes("base64")).toBe(image)
          if (image) {
            const data = Buffer.from(content.match(/iVBORw0KGgo[A-Za-z0-9+/=]+/)![0], "base64")
            expect(data.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a")
            for (let offset = 8; offset < data.length; ) {
              const size = data.readUInt32BE(offset)
              const part = data.subarray(offset + 4, offset + 8 + size)
              let crc = 0xffffffff
              for (const byte of part) {
                crc ^= byte
                for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
              }
              expect(data.readUInt32BE(offset + 8 + size)).toBe((crc ^ 0xffffffff) >>> 0)
              if (part.subarray(0, 4).toString() === "IDAT")
                expect(inflateSync(part.subarray(4)).length).toBeGreaterThan(0)
              offset += size + 12
            }
            expect(content).toContain(
              npm === "@ai-sdk/anthropic"
                ? '"type":"image"'
                : npm === "@ai-sdk/openai"
                  ? '"type":"input_image"'
                  : '"type":"image_url"',
            )
          }
          expect(previews).toEqual([result.request])
          expect(result.response).toMatchObject({ status: 200, body: '{"output":"ok"}' })
          expect(result.response?.headers["x-request-id"]).toBe("probe-123")
          expect(JSON.stringify(result)).not.toContain("test-secret")
          expect(JSON.stringify(result)).not.toContain("custom-secret")
        }
      }
    } finally {
      server.stop(true)
    }
  })

  it("keeps non-JSON API errors and redacts credentials echoed by the endpoint", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () =>
        new Response("invalid probe-secret / header-secret", { status: 401, headers: { "x-echo": "probe-secret" } }),
    })
    try {
      const result = await probeCustomProvider(
        {
          npm: "@ai-sdk/openai-compatible",
          baseURL: server.url.toString(),
          model: "test-model",
          apiKey: "probe-secret",
          headers: { "X-Token": "header-secret" },
          image: false,
        },
        () => {},
      )
      expect(result.response?.status).toBe(401)
      expect(result.response?.body).toContain("invalid")
      expect(JSON.stringify(result)).not.toContain("probe-secret")
      expect(JSON.stringify(result)).not.toContain("header-secret")
    } finally {
      server.stop(true)
    }
  })
})
