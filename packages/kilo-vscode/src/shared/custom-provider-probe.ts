import type { CustomProviderPackage } from "./provider-model"

type ProviderProbeRequest = {
  method: string
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
}

export type ProviderProbeResult = {
  request?: ProviderProbeRequest
  response?: { status: number; statusText: string; headers: Record<string, string>; body: string }
  error?: string
}

export async function probeCustomProvider(
  opts: {
    npm: CustomProviderPackage
    baseURL: string
    model: string
    image: boolean
    apiKey?: string
    headers?: Record<string, string>
  },
  preview: (request: ProviderProbeRequest) => void,
): Promise<ProviderProbeResult> {
  const anthropic = opts.npm === "@ai-sdk/anthropic"
  const responses = opts.npm === "@ai-sdk/openai"
  const url = `${opts.baseURL.trim().replace(/\/+$/, "")}/${anthropic ? "messages" : responses ? "responses" : "chat/completions"}`
  const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="
  const text = opts.image ? "Describe this image in one sentence." : "Reply with OK."
  const content = (() => {
    if (!opts.image) return text
    if (anthropic)
      return [
        { type: "text", text },
        { type: "image", source: { type: "base64", media_type: "image/png", data: image } },
      ]
    if (responses)
      return [
        { type: "input_text", text },
        { type: "input_image", image_url: `data:image/png;base64,${image}` },
      ]
    return [
      { type: "text", text },
      { type: "image_url", image_url: { url: `data:image/png;base64,${image}` } },
    ]
  })()
  const body = {
    model: opts.model,
    stream: false,
    ...(responses ? { input: [{ role: "user", content }] } : { messages: [{ role: "user", content }] }),
    ...(anthropic ? { max_tokens: 256 } : {}),
  }
  const secrets = [opts.apiKey, ...Object.values(opts.headers ?? {})]
    .filter((value): value is string => !!value)
    .flatMap((value) => [value, JSON.stringify(value).slice(1, -1)])
    .sort((a, b) => b.length - a.length)
  const redact = (value: string) => secrets.reduce((text, secret) => text.split(secret).join("[REDACTED]"), value)
  const mask = (value: Headers) => Object.fromEntries(Array.from(value, ([key, value]) => [key, redact(value)]))
  const request: ProviderProbeRequest = {
    method: "POST",
    url: redact(url),
    headers: {},
    body,
  }
  try {
    const headers = new Headers(opts.headers)
    if (!headers.has("content-type")) headers.set("Content-Type", "application/json")
    if (anthropic && !headers.has("anthropic-version")) headers.set("anthropic-version", "2023-06-01")
    if (opts.apiKey)
      headers.set(anthropic ? "x-api-key" : "Authorization", anthropic ? opts.apiKey : `Bearer ${opts.apiKey}`)
    request.headers = mask(headers)
    preview(request)
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
      redirect: "error",
    })
    return {
      request,
      response: {
        status: response.status,
        statusText: redact(response.statusText),
        headers: mask(response.headers),
        body: redact(await response.text()),
      },
    }
  } catch (error) {
    return { request, error: redact(error instanceof Error ? error.message : String(error)) }
  }
}
