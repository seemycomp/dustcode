import { expect, it } from "bun:test"
import path from "node:path"
import { build } from "esbuild"
import { solidPlugin } from "esbuild-plugin-solid"
import { chromium, expect as check } from "@playwright/test"

it("copies only custom providers into an editable new-provider dialog without changing the source", async () => {
  const result = await build({
    entryPoints: [path.join(import.meta.dir, "fixtures/custom-provider-copy-browser.tsx")],
    bundle: true,
    conditions: ["browser"],
    platform: "browser",
    format: "iife",
    outfile: "app.js",
    loader: { ".svg": "dataurl", ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl" },
    plugins: [
      {
        name: "worker-url",
        setup(build) {
          build.onResolve({ filter: /(?:worker\.js|markdown-shiki\.worker\.ts)\?worker&url$/ }, () => ({
            path: "worker",
            namespace: "stub",
          }))
          build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export default ''", loader: "js" }))
        },
      },
      {
        name: "css-packages",
        setup(build) {
          build.onResolve({ filter: /^@/ }, (args) =>
            args.kind === "import-rule"
              ? build.resolve(args.path, { kind: "import-statement", resolveDir: args.resolveDir })
              : undefined,
          )
        },
      },
      solidPlugin(),
    ],
    write: false,
  })
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      const pathname = new URL(request.url).pathname
      const suffix = pathname === "/app.js" ? ".js" : pathname === "/app.css" ? ".css" : undefined
      if (suffix)
        return new Response(result.outputFiles.find((file) => file.path.endsWith(suffix))!.contents, {
          headers: { "Content-Type": suffix === ".js" ? "application/javascript" : "text/css" },
        })
      return new Response(
        '<!doctype html><html><head><link rel="stylesheet" href="/app.css"></head><body><script src="/app.js"></script></body></html>',
        {
          headers: { "Content-Type": "text/html" },
        },
      )
    },
  })
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.addInitScript(() =>
      Object.assign(window, {
        acquireVsCodeApi: () => {
          const channel = new MessageChannel()
          channel.port2.onmessage = (event) =>
            window.dispatchEvent(new CustomEvent("fixture-outgoing", { detail: event.data }))
          return {
            postMessage: (message: unknown) => channel.port1.postMessage(message),
            getState: () => undefined,
            setState: () => undefined,
          }
        },
      }),
    )
    page.setDefaultTimeout(15000)
    for (const width of [1100, 420]) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto(server.url.toString())
      await check(page.getByRole("button", { name: "Copy", exact: true })).toHaveCount(2)
      const source = page
        .locator("div")
        .filter({ has: page.getByText("Custom Source", { exact: true }) })
        .filter({ has: page.getByRole("button", { name: "Edit provider", exact: true }) })
        .last()
      const copy = source.getByRole("button", { name: "Copy", exact: true })
      const bounds = await copy.boundingBox()
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width)
      await copy.click()
      const dialog = page.getByRole("dialog")
      await check(dialog).toBeVisible()
      const id = dialog.getByRole("textbox", { name: "Provider ID", exact: true })
      await check(id).toBeEnabled()
      await check(id).toHaveValue("custom-copy-3")
      await check(dialog.getByRole("textbox", { name: "Display name", exact: true })).toHaveValue("Custom Source")
      await check(dialog.getByRole("textbox", { name: "Base URL", exact: true })).toHaveValue("https://example.com/v1")
      await check(dialog.locator('input[type="password"]')).toHaveValue("")
      for (const taken of ["custom", "custom-copy", "custom-copy-2"]) {
        await id.fill(taken)
        await dialog.getByRole("button", { name: "Submit", exact: true }).click()
        await check(id).toHaveAttribute("aria-invalid", "true")
        expect(await page.evaluate(() => document.body.dataset.saved)).toBeUndefined()
      }
      await id.fill("new-provider")
      await dialog.getByRole("button", { name: "Submit", exact: true }).click()
      await check.poll(() => page.evaluate(() => document.body.dataset.saved)).toBeTruthy()
      const saved = await page.evaluate(() => JSON.parse(document.body.dataset.saved!))
      expect(saved.providerID).toBe("new-provider")
      expect(saved.scope).toBe("project-a")
      expect(saved.config).toEqual({
        npm: "@ai-sdk/anthropic",
        name: "Custom Source",
        options: { baseURL: "https://example.com/v1", headers: { "X-Custom": "header-value" } },
        models: {
          "model-one": {
            name: "Model One",
            reasoning: true,
            modalities: { input: ["text", "image"], output: ["text"] },
            variants: { high: { thinking: { type: "adaptive" }, customOption: true } },
          },
        },
      })
      expect(saved.apiKey).toBeUndefined()
      expect(saved.apiKeyChanged).toBe(false)
      await page.keyboard.press("Escape")
      await source.getByRole("button", { name: "Edit provider", exact: true }).click()
      await check(dialog.getByRole("textbox", { name: "Provider ID", exact: true })).toHaveValue("custom")
      await check(dialog.getByRole("textbox", { name: "Provider ID", exact: true })).toBeDisabled()
      await check(dialog.locator('input[type="password"]')).toHaveValue("********")
      const table = dialog.getByRole("table", { name: "Selected models" })
      await check(table).toBeVisible()
      await check(table.getByRole("columnheader")).toHaveText(["ID", "Name", "Reasoning Effort", "Image", "Action"])
      await table.getByRole("button", { name: "Test", exact: true }).click()
      const popup = page.getByRole("dialog").last()
      await check(popup).toContainText("Request")
      await check(popup).toContainText("Response")
      await check.poll(() => page.evaluate(() => document.body.dataset.probe)).toBeTruthy()
      const probe = await page.evaluate(() => JSON.parse(document.body.dataset.probe!))
      expect(probe).toMatchObject({ npm: "@ai-sdk/anthropic", model: "model-one", providerID: "custom", image: false })
      expect(probe.apiKey).toBeUndefined()
      await page.evaluate(
        (requestId) =>
          window.dispatchEvent(
            new CustomEvent("fixture-response", {
              detail: {
                type: "customProviderModelTested",
                requestId,
                request: {
                  method: "POST",
                  url: "https://example.com/v1/messages",
                  headers: {},
                  body: { model: "model-one" },
                },
              },
            }),
          ),
        probe.requestId,
      )
      await check(popup).toContainText("https://example.com/v1/messages")
      await check(popup.locator("[aria-busy]")).toHaveAttribute("aria-busy", "true")
      await page.evaluate(
        (requestId) =>
          window.dispatchEvent(
            new CustomEvent("fixture-response", {
              detail: {
                type: "customProviderModelTested",
                requestId,
                request: {
                  method: "POST",
                  url: "https://example.com/v1/messages",
                  headers: {},
                  body: { model: "model-one" },
                },
                response: { status: 200, statusText: "OK", headers: {}, body: '{"content":"ok"}' },
              },
            }),
          ),
        probe.requestId,
      )
      await check(popup).toContainText('"content": "ok"')
      await popup.getByRole("button", { name: "Close", exact: true }).click()
      await check(page.getByRole("dialog")).toHaveCount(1)
      await table.getByRole("button", { name: "Test Image", exact: true }).click()
      await check.poll(() => page.evaluate(() => JSON.parse(document.body.dataset.probe!).image)).toBe(true)
      await page.keyboard.press("Escape")
      await check(page.getByRole("dialog")).toHaveCount(1)
      await check(dialog.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Model One")
      await page.goto(server.url.toString())
      await page.getByRole("button", { name: "Copy", exact: true }).nth(1).click()
      await check(page.getByRole("dialog").locator('input[type="password"]')).toHaveValue("{env:CUSTOM_API_KEY}")
      await page.getByRole("dialog").getByRole("button", { name: "Submit", exact: true }).click()
      await check.poll(() => page.evaluate(() => document.body.dataset.saved)).toBeTruthy()
      const env = await page.evaluate(() => JSON.parse(document.body.dataset.saved!))
      expect(env.providerID).toBe("env-copy")
      expect(env.config.env).toEqual(["CUSTOM_API_KEY"])
      expect(env.apiKey).toBeUndefined()
    }
    await page.goto(server.url.toString())
    const environment = page
      .locator("div")
      .filter({ has: page.getByText("Environment Source", { exact: true }) })
      .filter({ has: page.getByRole("button", { name: "Edit provider", exact: true }) })
      .last()
    await environment.getByRole("button", { name: "Edit provider", exact: true }).click()
    await page
      .getByRole("dialog")
      .getByRole("textbox", { name: "Base URL", exact: true })
      .fill("https://changed.example.com/v1")
    await page.getByRole("dialog").getByRole("button", { name: "Test", exact: true }).click()
    await check.poll(() => page.evaluate(() => document.body.dataset.probe)).toBeTruthy()
    const environmentProbe = await page.evaluate(() => JSON.parse(document.body.dataset.probe!))
    expect(environmentProbe.providerID).toBe("env")
    expect(environmentProbe.env).toBeUndefined()
    expect(environmentProbe.apiKey).toBeUndefined()
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("fixture-response", { detail: { type: "providersReset", scope: "project-b" } }),
      ),
    )
    await check(page.getByRole("dialog")).toHaveCount(0)
    await check(page.getByText("Environment Source", { exact: true })).toHaveCount(0)
    await page.getByText("Open unrelated dialog").click()
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("fixture-response", { detail: { type: "providersReset", scope: "project-a-again" } }),
      ),
    )
    await check(page.getByText("Unrelated dialog fixture")).toBeVisible()

    for (const width of [1100, 420]) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto(server.url.toString())
      const source = page
        .locator("div")
        .filter({ has: page.getByText("Custom Source", { exact: true }) })
        .filter({ has: page.getByRole("button", { name: "Edit provider", exact: true }) })
        .last()
      await source.getByRole("button", { name: "Edit provider", exact: true }).click()
      const dialog = page.getByRole("dialog")
      await dialog.getByRole("button", { name: "Anthropic Messages", exact: true }).click()
      await page
        .locator('[data-slot="select-select-item"]')
        .filter({ hasText: /^OpenAI Compatible$/ })
        .click()
      const fetched = dialog.getByRole("table", { name: "Fetched models", exact: true })
      const selected = dialog.getByRole("table", { name: "Selected models", exact: true })
      await check(fetched).toBeVisible()
      await check(fetched.getByRole("columnheader")).toHaveText(["ID", "Name", "Reasoning Effort", "Image", "Action"])
      await check(dialog.getByRole("table")).toHaveCount(2)
      expect(
        await fetched.evaluate(
          (node) =>
            !!(
              node.compareDocumentPosition(document.querySelector('table[aria-label="Selected models"]')!) &
              Node.DOCUMENT_POSITION_FOLLOWING
            ),
        ),
      ).toBe(true)
      const bounds = await dialog.boundingBox()
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width)
      for (const table of [fetched, selected]) {
        const region = table.locator("..")
        expect(await region.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(width === 420)
        expect(
          await table.locator("tbody td:last-child").evaluateAll((cells) =>
            cells.every((cell) => {
              const bounds = cell.getBoundingClientRect()
              const buttons = Array.from(cell.querySelectorAll("button"), (button) => button.getBoundingClientRect())
              const first = buttons.at(0)!
              return buttons.every(
                (rect) =>
                  rect.left >= bounds.left &&
                  rect.right <= bounds.right &&
                  Math.abs(rect.top + rect.height / 2 - (first.top + first.height / 2)) < 1,
              )
            }),
          ),
        ).toBe(true)
      }
      const row = fetched.getByRole("row").filter({ hasText: "Fetched Two" })
      const cells = row.getByRole("cell")
      const choice = cells.first().getByRole("checkbox", { name: /^fetched-two-with-a-very-long-unbroken-segment-/ })
      await check(choice).toBeChecked()
      await check(cells.last().getByRole("checkbox")).toHaveCount(0)
      expect(await cells.first().evaluate((node) => node.scrollWidth === node.clientWidth)).toBe(true)
      await fetched.getByRole("row").nth(1).getByRole("button", { name: "Test Image", exact: true }).click()
      await check.poll(() => page.evaluate(() => JSON.parse(document.body.dataset.probe!).model)).toBe("fetched-one")
      const probe = await page.evaluate(() => JSON.parse(document.body.dataset.probe!))
      expect(probe.image).toBe(true)
      await page.evaluate(
        (requestId) =>
          window.dispatchEvent(
            new CustomEvent("fixture-response", {
              detail: { type: "customProviderModelTested", requestId, error: "Connection refused" },
            }),
          ),
        probe.requestId,
      )
      await check(page.getByRole("dialog").last().getByRole("alert")).toHaveText("Connection refused")
      await page.keyboard.press("Escape")
      await check(page.getByRole("dialog")).toHaveCount(1)
      await choice.press("Space")
      await check(choice).not.toBeChecked()
      await dialog.getByRole("button", { name: "Add 1 model(s)", exact: true }).click()
      await check(selected.getByRole("textbox", { name: "ID", exact: true }).last()).toHaveValue("fetched-one")
      await check(fetched.getByRole("row")).toHaveCount(2)
      const model = selected.getByRole("row").last()
      const checkbox = (name: string) => model.getByRole("checkbox", { name, exact: true })
      const toggle = async (name: string) => {
        const box = checkbox(name).locator("..").locator('[data-slot="checkbox-checkbox-control"]')
        await box.scrollIntoViewIfNeeded()
        await check(box).toBeInViewport()
        await box.click()
        await check(box).toBeInViewport()
        expect(await dialog.locator('[data-slot="dialog-body"]').evaluate((node) => node.scrollTop)).toBe(0)
      }
      const levels = ["Low", "Medium", "High", "Extra High"]
      for (const name of levels) await check(checkbox(name)).toBeDisabled()
      await toggle("Reasoning")
      await check(checkbox("Reasoning")).toBeChecked()
      await check(model.getByText(/Choose the efforts this model supports/)).toHaveCount(0)
      for (const name of levels) await check(checkbox(name)).toBeEnabled()
      await toggle("High")
      await check(checkbox("High")).not.toBeChecked()
      await toggle("Reasoning")
      await check(checkbox("Reasoning")).not.toBeChecked()
      for (const name of levels) await check(checkbox(name)).toBeDisabled()
      await toggle("Reasoning")
      await check(checkbox("High")).toBeEnabled()
      await check(checkbox("High")).not.toBeChecked()
      await check(checkbox("Low")).toBeChecked()
      await toggle("Image")
      await check(checkbox("Image")).toBeChecked()
      await toggle("Image")
      await check(checkbox("Image")).not.toBeChecked()
      await toggle("Image")
      await dialog.getByRole("button", { name: "Submit", exact: true }).click()
      await check.poll(() => page.evaluate(() => document.body.dataset.saved)).toBeTruthy()
      const saved = await page.evaluate(() => JSON.parse(document.body.dataset.saved!))
      expect(saved.config.models["fetched-one"]).toMatchObject({
        reasoning: true,
        modalities: { input: ["text", "image"] },
        variants: { high: { disabled: true } },
      })
    }
    await page.clock.install()
    for (const width of [1100, 420]) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto(server.url.toString())
      const source = page
        .locator("div")
        .filter({ has: page.getByText("Custom Source", { exact: true }) })
        .filter({ has: page.getByRole("button", { name: "Edit provider", exact: true }) })
        .last()
      await source.getByRole("button", { name: "Edit provider", exact: true }).click()
      const dialog = page.getByRole("dialog")
      await dialog.getByRole("button", { name: "Add model", exact: true }).click()
      await dialog.getByRole("textbox", { name: "ID", exact: true }).last().fill("added-model")
      await dialog.getByRole("textbox", { name: "Name", exact: true }).last().fill("Added Model")
      await dialog.getByRole("button", { name: "Submit", exact: true }).click()
      await check(dialog.getByRole("button", { name: "Saving...", exact: true })).toBeDisabled()
      await check.poll(() => page.evaluate(() => document.body.dataset.saved)).toBeTruthy()
      const expired = await page.evaluate(() => JSON.parse(document.body.dataset.saved!))
      expect(expired.config.models["model-one"]).toEqual({
        name: "Model One",
        reasoning: true,
        modalities: { input: ["text", "image"], output: ["text"] },
        variants: { high: { thinking: { type: "adaptive" }, customOption: true } },
      })
      expect(expired.config.models["added-model"]).toMatchObject({ name: "Added Model" })
      expect(expired.apiKeyChanged).toBe(false)
      await page.clock.fastForward(30_000)
      await check(dialog).toBeVisible()
      await check(dialog.getByRole("button", { name: "Submit", exact: true })).toBeEnabled()
      await check(dialog.getByRole("textbox", { name: "ID", exact: true }).last()).toHaveValue("added-model")
      await check(dialog.getByRole("textbox", { name: "Base URL", exact: true })).toHaveValue("https://example.com/v1")
      await check(page.getByText(/The save could not be confirmed/)).toBeVisible()
      await dialog.getByRole("button", { name: "Submit", exact: true }).click()
      await check
        .poll(() => page.evaluate(() => JSON.parse(document.body.dataset.saved!).requestId))
        .not.toBe(expired.requestId)
      const retry = await page.evaluate(() => JSON.parse(document.body.dataset.saved!))
      expect(retry.requestId).not.toBe(expired.requestId)
      await page.evaluate(
        (requestId) =>
          window.dispatchEvent(
            new CustomEvent("fixture-response", {
              detail: { type: "providerConnected", requestId, providerID: "custom" },
            }),
          ),
        expired.requestId,
      )
      await check(dialog.getByRole("button", { name: "Saving...", exact: true })).toBeDisabled()
      await page.evaluate(
        (requestId) =>
          window.dispatchEvent(
            new CustomEvent("fixture-response", {
              detail: {
                type: "providerActionError",
                requestId,
                providerID: "custom",
                action: "connect",
                message: "Config unavailable",
              },
            }),
          ),
        retry.requestId,
      )
      await check(dialog.getByRole("button", { name: "Submit", exact: true })).toBeEnabled()
      await check(dialog.getByRole("textbox", { name: "ID", exact: true }).last()).toHaveValue("added-model")
      await dialog.getByRole("button", { name: "Submit", exact: true }).click()
      await check
        .poll(() => page.evaluate(() => JSON.parse(document.body.dataset.saved!).requestId))
        .not.toBe(retry.requestId)
      const saved = await page.evaluate(() => JSON.parse(document.body.dataset.saved!))
      await page.evaluate(
        (requestId) =>
          window.dispatchEvent(
            new CustomEvent("fixture-response", {
              detail: { type: "providerConnected", requestId, providerID: "custom" },
            }),
          ),
        saved.requestId,
      )
      await check(dialog).toHaveCount(0)
    }
  } finally {
    await browser.close()
    server.stop(true)
  }
}, 240000)
