import { afterAll, beforeAll, expect, it } from "bun:test"
import { chromium, expect as check, type Browser, type Page } from "@playwright/test"
import { historyBrowser } from "./helpers/history-browser"

const command = "  printf '%s\\n' 'a & b'\n  echo \"<end>\"  "
const output = "first <line>  \n\n  last & line\n"
let server: Awaited<ReturnType<typeof historyBrowser>>
let browser: Browser
let page: Page
const errors: Error[] = []

beforeAll(async () => {
  server = await historyBrowser("command-clipboard")
  browser = await chromium.launch()
  page = await browser.newPage({ reducedMotion: "reduce" })
  page.on("pageerror", (error) => errors.push(error))
  await page.goto(`${server.url}?${new URLSearchParams({ command, output })}`)
}, 120_000)

afterAll(async () => {
  await browser?.close()
  await server?.stop(true)
}, 30_000)

it.each([
  ["bash command", '[data-slot="bash-section"][data-kind="command"] button[aria-label="Copy"]', command],
  ["bash output", '[data-slot="bash-section"][data-kind="output"] button[aria-label="Copy"]', output],
  ["rolling shell", ".shell-expanded-copy", `$ ${command}\n\n${output}`],
  ["permission command", '[data-slot="permission-command-copy"]', command],
])(
  "copies %s verbatim and only confirms a successful host reply",
  async (_, selector, text) => {
    const button = page.locator(selector)
    const request = async () => {
      await page.evaluate(() => delete document.body.dataset.request)
      await button.press("Enter")
      const saved = await page.locator("body").getAttribute("data-request")
      expect(saved).not.toBeNull()
      const message = JSON.parse(saved!)
      expect(message.text).toBe(text)
      await check(button).toHaveAttribute("data-icon", "copy")
      return message.id as string
    }
    const reply = (id: string, ok: boolean) =>
      page.evaluate(
        async ({ id, ok }) => {
          const delivered = Promise.withResolvers<void>()
          window.addEventListener("message", () => delivered.resolve(), { once: true })
          window.postMessage({ type: "clipboardWriteResult", id, ok }, location.origin)
          await delivered.promise
        },
        { id, ok },
      )

    const stale = await request()
    const first = await request()
    await reply(first, false)
    await reply(stale, true)
    await check(button).toHaveAttribute("data-icon", "copy")
    const second = await request()
    expect(second).not.toBe(first)
    await reply(second, true)
    await check(button).toHaveAttribute("data-icon", /^check/)
    await check(button).toHaveAttribute("data-icon", "copy")
    expect(errors).toEqual([])
  },
  15_000,
)
