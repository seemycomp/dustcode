import { expect, it } from "bun:test"
import { chromium, expect as check, type Page } from "@playwright/test"
import { historyBrowser } from "./helpers/history-browser"

type Create = { type: string; createId: string; placement: string; worktreeId: string | null }
const creates = async (page: Page) => {
  const messages = await page.locator("body").getAttribute("data-messages")
  return (JSON.parse(messages ?? "[]") as Create[]).filter((msg) => msg.type === "agentManager.terminal.create")
}
const deliver = (page: Page, detail: unknown) =>
  page.evaluate((detail) => window.dispatchEvent(new CustomEvent("native-fixture", { detail })), detail)

it("opens a terminal from the empty Main menu and reveals compact detail for the shortcut", async () => {
  const server = await historyBrowser("agent-manager-native-chat")
  const browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
  page.setDefaultTimeout(5000)
  const create = async (id: string) => {
    await check.poll(() => creates(page)).toMatchObject([{ placement: "tab", worktreeId: null }])
    const [request] = await creates(page)
    expect(request?.createId).toStartWith("terminal:")
    await deliver(page, {
      ...request,
      type: "agentManager.terminal.created",
      projectId: "a",
      terminalId: request!.createId,
      title: id,
      wsUrl: "",
      font: { fontFamily: "monospace", fontSize: 13 },
    })
    await check(page.getByRole("tab", { name: id })).toBeVisible()
    await check(page.getByRole("tab", { name: id })).toHaveAttribute("aria-selected", "true")
    await check(page.locator(".am-terminal-slot-visible")).toBeVisible()
  }
  try {
    const url = new URL("?empty-main", server.url)
    await page.goto(url.toString())
    await check(page.locator('[data-sidebar-id="a:local"]')).toBeVisible()
    await page.getByRole("button", { name: "More new-tab options" }).click({ timeout: 3000 })
    await page.getByRole("menuitem", { name: /New Terminal Tab/ }).click()
    await create("Main terminal")

    url.searchParams.set("compact", "")
    await page.goto(url.toString())
    await check(page.locator('[data-sidebar-id="a:local"]')).toBeVisible()
    await check(page.locator(".am-detail")).toBeHidden()
    await deliver(page, { type: "action", action: "newTerminalTab" })
    await create("Sidebar terminal")
    await check(page.locator(".am-detail")).toBeVisible()
  } finally {
    await browser.close()
    server.stop(true)
  }
}, 120_000)
