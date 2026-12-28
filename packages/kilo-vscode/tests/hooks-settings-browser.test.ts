import { it } from "bun:test"
import { chromium, expect } from "@playwright/test"
import { historyBrowser } from "./helpers/history-browser"

it("adds and edits hook rows, restricts singleton events, and saves by scope", async () => {
  const server = await historyBrowser("hooks-settings")
  const browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1024, height: 850 } })
  page.setDefaultTimeout(5000)
  const add = page.getByRole("button", { name: "Add", exact: true })
  const row = page.getByRole("form", { name: "Hook settings" })
  const apply = row.getByRole("button", { name: "Apply row" })
  const scope = page.getByRole("button", { name: /Configuration scope/ })
  const event = row.getByRole("button", { name: /^Event\b/ })
  const label = row.locator('[data-slot="input-label"]').filter({ hasText: /^Command$/ })
  const header = page.locator(".hooks-grid-head")
  const choose = async (name: string) => {
    await event.click()
    await page.getByRole("option", { name, exact: true }).click()
  }
  try {
    await page.goto(server.url.toString())
    await expect(page.getByText("No hooks configured.")).toBeVisible()
    await expect(row).toHaveCount(0)
    await add.click()
    await event.click()
    const options = page.getByRole("option")
    await expect(options).toHaveCount(8)
    const descriptions = options.locator('[data-slot="select-select-item-description"]')
    await expect(descriptions).toHaveCount(8)
    const submit = page.getByRole("option", { name: "UserPromptSubmit", exact: true })
    await expect(submit).toHaveAccessibleDescription("Before processing a prompt.")
    const sizes = await submit.evaluate((option) => ({
      label: parseFloat(getComputedStyle(option.querySelector('[data-slot="select-select-item-label"]')!).fontSize),
      description: parseFloat(
        getComputedStyle(option.querySelector('[data-slot="select-select-item-description"]')!).fontSize,
      ),
    }))
    expect(sizes.description).toBeLessThan(sizes.label)
    await submit.click()
    await expect(event).toHaveText("UserPromptSubmit")
    await row.getByRole("button", { name: "Cancel", exact: true }).click()
    await page.getByText("Approved checkouts", { exact: true }).click()
    await page.getByLabel("Checkout root").fill("relative/project")
    await expect(page.getByText("Enter an absolute path.")).toBeVisible()
    await page.getByLabel("Checkout root").fill("C:\\repos\\project")
    await page.getByRole("button", { name: "Approve", exact: true }).click()
    await scope.click()
    await page.getByRole("option", { name: "Local" }).click()
    await expect(page.getByLabel("Checkout root")).toHaveCount(0)
    await page.getByRole("button", { name: "Edit", exact: true }).click()
    await expect(header).toBeVisible()
    await expect(label).toHaveCSS("clip-path", "inset(50%)")
    const command = row.getByRole("textbox", { name: "Command", exact: true })
    const timeout = row.getByLabel("Timeout (s)")
    const height = await timeout.evaluate((input) => input.getBoundingClientRect().height)
    await command.fill("echo first\necho second\necho third")
    await expect.poll(() => command.evaluate((input) => input.getBoundingClientRect().height)).toBe(height)
    await expect(command).toHaveCSS("overflow-y", "auto")
    expect(await command.evaluate((input) => input.scrollHeight > input.clientHeight)).toBe(true)
    const box = (await command.boundingBox())!
    const x = box.x + box.width - 4
    const y = box.y + box.height - 4
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 25, y + 70, { steps: 5 })
    await page.mouse.up()
    await expect.poll(async () => (await command.boundingBox())!.height).toBeGreaterThan(height + 40)
    await expect.poll(async () => (await command.boundingBox())!.width).toBe(box.width)
    await command.fill("bun run --cwd packages/kilo-vscode lint")
    await expect.poll(async () => (await command.boundingBox())!.height).toBeGreaterThan(height + 40)
    await row.getByLabel("Timeout (s)").fill("0")
    await expect(apply).toBeDisabled()
    await row.getByLabel("Timeout (s)").fill("180")
    await row.getByLabel("Workspace path regex").fill("[")
    await expect(apply).toBeDisabled()
    await row.getByLabel("Workspace path regex").fill("C:/repos/.*")
    await apply.click()
    await expect(page.getByText("C:/repos/.*", { exact: true })).toBeVisible()

    await page.setViewportSize({ width: 420, height: 850 })
    await add.click()
    await expect(header).toBeHidden()
    await expect(label).toHaveCSS("clip-path", "none")
    await event.click()
    await expect(page.getByRole("option", { name: "GoalComplete" })).toHaveCount(0)
    const option = page.getByRole("option", { name: "PreToolUse", exact: true })
    await expect(option.locator("svg")).toHaveCount(1)
    await option.click()
    await row.getByLabel("Command", { exact: true }).fill("echo before tool")
    await row.getByLabel("Matcher", { exact: true }).fill("Bash")
    await apply.click()
    await add.click()
    await choose("PreToolUse")
    await row.getByLabel("Command", { exact: true }).fill("echo second command")
    await apply.click()
    await expect(page.getByText("echo second command", { exact: true })).toBeVisible()
    await page.getByRole("button", { name: "Save Settings" }).click()
    await expect
      .poll(async () => JSON.parse((await page.locator("body").getAttribute("data-messages")) ?? "[]"))
      .toMatchObject([
        {
          globalBindingId: "global",
          projectBindingId: "project",
          config: { hook_trusted_projects: ["C:\\repos\\project"] },
          projectConfig: {
            hooks: {
              GoalComplete: [
                {
                  hooks: [
                    {
                      type: "command",
                      command: "bun run --cwd packages/kilo-vscode lint",
                      timeout: 180,
                      workspace: "C:/repos/.*",
                    },
                  ],
                },
              ],
              PreToolUse: [
                { matcher: "Bash", hooks: [{ type: "command", command: "echo before tool" }] },
                { hooks: [{ type: "command", command: "echo second command" }] },
              ],
            },
          },
        },
      ])

    await page.goto(new URL("?no-project", server.url).toString())
    await scope.click()
    await page.getByRole("option", { name: "Local" }).click()
    await expect(page.getByText("No writable config in this scope.")).toBeVisible()
    await expect(add).toBeDisabled()
  } finally {
    await browser.close()
    server.stop(true)
  }
}, 120_000)

it("offers approvals only for a Local checkout with hooks and no approval", async () => {
  const server = await historyBrowser("hooks-settings")
  const browser = await chromium.launch({ headless: true })
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  const scope = page.getByRole("button", { name: /Configuration scope/ })
  const manage = page.getByRole("button", { name: "Manage approvals" })
  const notice = page.getByText("Approve this checkout to run local hooks.")
  const local = async () => {
    await scope.click()
    await page.getByRole("option", { name: "Local", exact: true }).click()
  }
  try {
    await page.goto(new URL("?empty", server.url).toString())
    await local()
    await expect(page.getByText("No hooks configured.")).toBeVisible()
    await expect(notice).toHaveCount(0)

    await page.goto(server.url.toString())
    await local()
    await expect(notice).toBeVisible()
    await manage.click()
    await expect(scope).toHaveText("Global")
    await expect(page.getByText("Approved checkouts", { exact: true })).toBeFocused()
    const path = page.getByLabel("Checkout root")
    await expect(path).toBeVisible()
    await expect(path).toHaveValue("")
    await expect(page.locator("body")).not.toHaveAttribute("data-messages", /./)
    await path.fill("c:\\REPOS\\project\\")
    await page.getByRole("button", { name: "Approve", exact: true }).click()
    await local()
    await expect(page.getByText("bun run lint", { exact: true })).toBeVisible()
    await expect(notice).toHaveCount(0)
  } finally {
    await browser.close()
    server.stop(true)
  }
}, 120_000)
