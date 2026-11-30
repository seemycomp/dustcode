import { afterAll, beforeAll, beforeEach, expect, it } from "bun:test"
import { chromium, expect as check, type Browser, type Page } from "@playwright/test"
import type { ExtensionMessage, Message } from "../webview-ui/src/types/messages"
import { historyBrowser } from "./helpers/history-browser"

let server: Awaited<ReturnType<typeof historyBrowser>>
let browser: Browser
let page: Page

beforeAll(async () => {
  server = await historyBrowser("transcript-search")
  browser = await chromium.launch()
  page = await browser.newPage({ reducedMotion: "reduce" })
  page.setDefaultTimeout(5000)
}, 120_000)
afterAll(async () => {
  await browser?.close()
  await server?.stop(true)
}, 30_000)
beforeEach(async () => {
  await page.goto(server.url.href)
  await reply({ type: "messagesLoaded", sessionID: "a", messages: [message("recent", "hit hit")], cursor: "p1" })
  await open()
}, 30_000)

function message(id: string, text: string, sessionID = "a"): Message {
  return {
    id,
    sessionID,
    role: "user",
    createdAt: new Date(0).toISOString(),
    parts: [{ id: `p-${id}`, type: "text", text }],
  }
}
function reply(message: ExtensionMessage) {
  return page.evaluate((detail) => window.dispatchEvent(new CustomEvent("fixtureReply", { detail })), message)
}
function prepend(messages: Message[], cursor?: string) {
  return reply({ type: "messagesLoaded", sessionID: "a", mode: "prepend", messages, cursor })
}
const input = () => page.getByRole("textbox", { name: "Search chat" })
const counter = () => page.locator('[data-slot="transcript-search-counter"]')
const button = (name: string) => page.getByRole("button", { name, exact: true })
const requests = () => page.locator("body").getAttribute("data-requests")
const open = () => page.evaluate(() => window.dispatchEvent(new Event("focusTranscriptSearch")))
const scroll = () => page.locator('[data-slot="message-list"]').dispatchEvent("scroll")

it("does not page for invalid regex, including when an in-flight page completes", async () => {
  await button("Use Regular Expression").click()
  await input().fill("[")
  await check(page.getByText("Invalid regular expression")).toBeVisible()
  await scroll()
  expect(await requests()).toBeNull()
  await input().fill("hit")
  expect(await requests()).toBe("a:p1")
  await input().fill("[")
  await prepend([message("older", "hit")], "p2")
  expect(await requests()).toBe("a:p1")
  await input().fill("hit")
  expect(await requests()).toBe("a:p1,a:p2")
}, 30_000)

it("keeps partial matches navigable and exhausts advancing pages after an explicit retry", async () => {
  await input().fill("hit")
  const partial = await counter().textContent()
  await reply({ type: "messageCreated", message: message("stream", "streaming") })
  await prepend([message("recent", "hit hit")], "p1")
  expect(await requests()).toBe("a:p1")
  expect(partial).toBe("1 / 2+")
  await check(counter()).toHaveText("1 / 2+")
  await input().press("Enter")
  await check(counter()).toHaveText("2 / 2+")
  await scroll()
  await reply({ type: "messageCreated", message: message("tail", "tail") })
  expect(await requests()).toBe("a:p1")
  await button("Retry").press("Enter")
  expect(await requests()).toBe("a:p1,a:p1")
  await prepend([message("older", "hit")], "p2")
  expect(await requests()).toBe("a:p1,a:p1,a:p2")
  await prepend([message("oldest", "hit")])
  await check(counter()).toHaveText("2 / 4")
  await check(button("Retry")).toHaveCount(0)
}, 30_000)

it("does not report no results or keep retrying after a failed or refused request", async () => {
  await input().fill("missing")
  await check(page.getByText("Searching earlier messages…")).toBeVisible()
  await reply({ type: "error", sessionID: "a", message: "Page failed" })
  expect(await requests()).toBe("a:p1")
  await check(page.getByText("Searching earlier messages…")).toHaveCount(0)
  await check(page.getByText("No results")).toHaveCount(0)
  await reply({ type: "connectionState", state: "disconnected" })
  await button("Retry").click()
  await reply({ type: "connectionState", state: "connected" })
  expect(await requests()).toBe("a:p1")
  await button("Retry").click()
  await prepend([])
  await check(page.getByText("No results")).toBeVisible()
  await check(button("Retry")).toHaveCount(0)
}, 30_000)

it("resets on session switch without paging the new session and preserves manual prepend", async () => {
  await reply({ type: "messagesLoaded", sessionID: "b", messages: [message("other", "hit", "b")], cursor: "other" })
  await input().fill("hit")
  await button("Switch session").click()
  await check(input()).toHaveCount(0)
  await prepend([message("older", "hit")], "p2")
  expect(await requests()).toBe("a:p1")
  await button("Load earlier messages").click()
  expect(await requests()).toBe("a:p1,b:other")
  await open()
  await check(input()).toHaveValue("")
  await reply({ type: "messagesLoaded", mode: "prepend", sessionID: "b", messages: [], cursor: "other" })
  await input().press("Escape")
  await scroll()
  expect(await requests()).toBe("a:p1,b:other,b:other")
}, 30_000)

it("leaves composing keys and native button Enter alone, and navigates from the input", async () => {
  await input().fill("hit")
  await prepend([])
  const ignored = await input().evaluate((node) =>
    [
      { key: "Enter", isComposing: true },
      { key: "Escape", isComposing: true },
      { key: "Enter", keyCode: 229 },
    ].map((init) => node.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }))),
  )
  expect(ignored).toEqual([true, true, true])
  await check(counter()).toHaveText("1 / 2")
  await input().press("Shift+Enter")
  await check(counter()).toHaveText("2 / 2")
  await button("Match Case").press("Enter")
  await check(button("Match Case")).toHaveAttribute("aria-pressed", "true")
  await button("Close search").press("Enter")
  await check(input()).toHaveCount(0)
}, 30_000)
