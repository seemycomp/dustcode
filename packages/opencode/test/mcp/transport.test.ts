import { expect, test } from "bun:test"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { createRequire } from "node:module" // kilocode_change

test("does not reconnect an SSE stream after a JSON-RPC error response", async () => {
  let requests = 0
  const transport = new StreamableHTTPClientTransport(new URL("http://mcp.invalid"), {
    fetch: async () => {
      requests += 1
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("id: prime\nretry: 1\ndata:\n\n"))
            controller.enqueue(
              new TextEncoder().encode(
                'id: error\ndata: {"jsonrpc":"2.0","error":{"code":-32601,"message":"Method not found"},"id":1}\n\n',
              ),
            )
            controller.close()
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      )
    },
    reconnectionOptions: {
      initialReconnectionDelay: 1,
      maxReconnectionDelay: 1,
      reconnectionDelayGrowFactor: 1,
      maxRetries: 2,
    },
  })

  await transport.start()
  await transport.send({ jsonrpc: "2.0", method: "resources/list", id: 1 })
  await Bun.sleep(25)
  await transport.close()

  expect(requests).toBe(1)
})

// kilocode_change start - verify the redirect policy in both shipped SDK builds
const cjs = createRequire(import.meta.url)(
  "@modelcontextprotocol/sdk/client/streamableHttp.js",
) as typeof import("@modelcontextprotocol/sdk/client/streamableHttp.js")

for (const [name, Transport] of [
  ["ESM", StreamableHTTPClientTransport],
  ["CJS", cjs.StreamableHTTPClientTransport],
] as const) {
  test(`${name} transport follows same-origin redirects only`, async () => {
    const seen: string[] = []
    using other = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        seen.push("other origin")
        return new Response(null, { status: 202 })
      },
    })
    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname
        if (path === "/same") return Response.redirect(new URL("/mcp", req.url), 307)
        if (path === "/other") return Response.redirect(other.url, 307)
        seen.push(`${req.method} ${path}`)
        return new Response(null, { status: 202 })
      },
    })
    const message = { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } } as const
    for (const path of ["/same", "/other"]) {
      const transport = new Transport(new URL(path, server.url))
      await transport.start()
      try {
        const sent = transport.send(message)
        if (path === "/same") await sent
        else await expect(sent).rejects.toThrow("not followed")
      } finally {
        await transport.close()
      }
    }
    expect(seen).toEqual(["POST /mcp"])
  })
}
// kilocode_change end
