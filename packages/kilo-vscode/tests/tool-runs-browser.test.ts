import { afterAll, beforeAll, expect, it } from "bun:test"
import { chromium, expect as check, type Browser, type Page } from "@playwright/test"
import type { ExtensionMessage, Part, ToolPart } from "../webview-ui/src/types/messages"
import { historyBrowser } from "./helpers/history-browser"

let server: Awaited<ReturnType<typeof historyBrowser>>
let browser: Browser
let page: Page

beforeAll(async () => {
  server = await historyBrowser("tool-runs")
  browser = await chromium.launch()
  page = await browser.newPage({ viewport: { width: 420, height: 850 }, reducedMotion: "reduce" })
}, 120_000)
afterAll(async () => {
  await browser?.close()
  await server?.stop(true)
})

function call(id: string, tool = "read", status: ToolPart["state"]["status"] = "completed"): ToolPart {
  const input =
    tool === "bash" ? { command: `echo ${id}` } : tool === "grep" ? { pattern: id } : { filePath: `${id}.ts` }
  const state =
    status === "completed"
      ? { status, input, title: id, output: `result ${id}`, metadata: {} }
      : status === "error"
        ? { status, input, error: "read failed" }
        : { status, input }
  return { id, type: "tool", sessionID: "s", messageID: "m", callID: id, tool, state }
}

const send = (message: ExtensionMessage) => page.evaluate((data) => window.postMessage(data, location.origin), message)
const part = (id: string) => page.locator(`[data-part-id="${id}"]`)
const button = (name: RegExp) => page.getByRole("button", { name })

async function mount(parts: Part[]) {
  await page.goto(server.url.href)
  const createdAt = new Date(0).toISOString()
  await send({
    type: "messagesLoaded",
    sessionID: "s",
    messages: [
      {
        id: "u",
        sessionID: "s",
        role: "user",
        createdAt,
        time: { created: 1 },
        parts: [{ id: "prompt", type: "text", text: "Inspect" }],
      },
      {
        id: "m",
        sessionID: "s",
        role: "assistant",
        parentID: "u",
        createdAt,
        time: { created: 2, completed: 3000 },
        finish: "stop",
        parts: [...parts, { id: "answer", type: "text", text: "Finished" }],
      },
    ],
  })
  await button(/Worked for/).click()
}

it("groups only adjacent completed calls in expanded work and reveals timeline and search targets", async () => {
  await mount([
    call("a"),
    call("b"),
    call("c", "grep"),
    call("d"),
    { id: "note", type: "text", text: "Checkpoint" },
    call("e"),
    call("f", "read", "error"),
    call("g", "read", "running"),
  ])
  const reads = button(/^Read \u00d7 2$/)
  await check(reads).toHaveAttribute("aria-expanded", "false")
  await check(part("a")).toHaveCount(0)
  await check(part("f")).toContainText("read failed")
  await check(part("g")).toBeVisible()
  const order = () =>
    page
      .locator('[data-message="m"] [data-part-id]')
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-part-id")))
  expect(await order()).toEqual(["c", "d", "note", "e", "f", "g", "answer"])
  await reads.press("Enter")
  expect(await order()).toEqual(["a", "b", "c", "d", "note", "e", "f", "g", "answer"])

  // Updating another call in the same chunk must not remount the open cards.
  const node = await part("b").elementHandle()
  await send({ type: "partUpdated", sessionID: "s", messageID: "m", part: call("g") })
  await check(part("g")).toHaveAttribute("data-tool-status", "completed")
  expect(await node!.evaluate((el) => el.isConnected)).toBe(true)
  await reads.click()
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("timelineHighlight", { detail: { msgId: "m", partId: "b" } })),
  )
  await check(part("b")).toBeVisible()
  await check(part("b")).toHaveAttribute("data-timeline-highlight", "")

  await page.evaluate(() => window.dispatchEvent(new Event("focusTranscriptSearch")))
  await page.getByRole("textbox", { name: "Search chat" }).fill("Checkpoint")
  await check(reads).toHaveCount(0)
  await check(part("b")).toBeVisible()
  await check(part("note")).toBeVisible()
  await check(page.locator('[data-slot="transcript-search-counter"]')).toHaveText("1 / 1")
}, 30_000)

it("keeps per-call command and output copy actions and separates a waiting call", async () => {
  await mount([call("one", "bash"), call("two", "bash"), call("three", "bash", "pending")])
  const shell = button(/^Shell \u00d7 2$/)
  await check(shell).toHaveAttribute("aria-expanded", "false")
  await check(part("three")).toBeVisible()
  await shell.press("Space")
  for (const [kind, text] of [
    ["command", "echo two"],
    ["output", "result two"],
  ] as const) {
    await part("two").locator(`[data-kind="${kind}"]`).getByRole("button", { name: "Copy" }).press("Enter")
    await check(page.locator("body")).toHaveAttribute("data-copied", text)
  }
  await send({ type: "partUpdated", sessionID: "s", messageID: "m", part: call("three", "bash") })
  const grown = button(/^Shell \u00d7 3$/)
  await check(grown).toHaveAttribute("aria-expanded", "true")
  await grown.click()
  await send({
    type: "permissionRequest",
    permission: {
      id: "ask",
      sessionID: "s",
      toolName: "bash",
      patterns: [],
      always: [],
      args: {},
      tool: { messageID: "m", callID: "two" },
    },
  })
  await check(part("two")).toBeVisible()
  await check(part("one")).toBeVisible()
  await check(part("three")).toBeVisible()
  await check(grown).toHaveCount(0)
}, 30_000)
