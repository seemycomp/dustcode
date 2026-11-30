import { expect, test, type Page } from "@playwright/test"

const GLOBALS = "colorScheme:dark;theme:kilo-vscode;vscodeTheme:dark-modern"

function story(id: string) {
  return `/iframe.html?id=${id}&viewMode=story&globals=${GLOBALS}`
}

async function load(page: Page, id: string) {
  await page.goto(story(id), { waitUntil: "load" })
  await page.waitForSelector("#storybook-root *", { state: "attached" })
}

test("model selector exposes combobox relationships and active option movement", async ({ page }) => {
  await load(page, "shared--model-selector-accessible")

  await page.getByRole("button", { name: "Review model: Alpha" }).click()
  const combobox = page.getByRole("combobox", { name: "Review model: Alpha. Search models" })
  const tree = page.getByRole("tree", { name: "Review model" })
  const alpha = page.getByRole("treeitem", { name: "Alpha" })
  const bravo = page.getByRole("treeitem", { name: "Bravo" })

  await expect(combobox).toBeFocused()
  await expect(combobox).toHaveAttribute("aria-expanded", "true")
  await expect(combobox).toHaveAttribute("aria-haspopup", "tree")
  await expect(combobox).toHaveAttribute("aria-controls", await tree.getAttribute("id"))
  await expect(combobox).toHaveAttribute("aria-activedescendant", await alpha.getAttribute("id"))
  await expect(combobox).toHaveAccessibleDescription("Choose the model used for code review tasks.")
  await expect(alpha.locator(".model-selector-item-provider-tag")).toHaveText("Kilo")
  await expect(bravo.locator(".model-selector-item-provider-tag")).toHaveText("Kilo")
  await expect(alpha.locator("button")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Add to favorites: Alpha" })).toBeVisible()
  await expect(page.locator(".model-selector-group-label").nth(0)).toContainText("Auto Models")
  await expect(page.locator(".model-selector-group-label").nth(1)).toContainText("Recommended")
  await expect(page.getByRole("treeitem", { name: "Kilo", exact: true })).toHaveAttribute("aria-expanded", "true")
  for (const name of ["Auto Models", "Recommended", "NVIDIA"]) {
    await expect(page.getByRole("treeitem", { name, exact: true })).toHaveAttribute("aria-expanded", "false")
  }
  await page.getByRole("treeitem", { name: "Auto Models", exact: true }).click()
  const auto = page.getByRole("treeitem", { name: /Kilo Auto Efficient/ })
  await expect(auto).toBeVisible()
  await expect(auto.locator(".model-selector-auto-icon")).toHaveAttribute(
    "aria-label",
    "Routes each request to the cheapest model that gets the job done, based on continuously benchmarked accuracy and cost.",
  )
  const kilo = page.getByRole("treeitem", { name: "Kilo", exact: true })
  const legacy = page.getByRole("treeitem", { name: /Kilo Auto Legacy/ })
  await expect(legacy).toBeVisible()
  const legacyAfterKilo = await kilo.evaluate(
    (group, id) => {
      const model = document.getElementById(id!)
      return !!model && !!(group.compareDocumentPosition(model) & Node.DOCUMENT_POSITION_FOLLOWING)
    },
    await legacy.getAttribute("id"),
  )
  expect(legacyAfterKilo).toBe(true)
  await page.getByRole("treeitem", { name: "Recommended", exact: true }).click()
  await expect(page.getByRole("treeitem", { name: "Omega" })).toBeVisible()
  await page.getByRole("treeitem", { name: "Recommended", exact: true }).click()
  await page.getByRole("treeitem", { name: "Auto Models", exact: true }).click()
  await alpha.click()

  await combobox.press("ArrowDown")
  await expect(combobox).toBeFocused()
  await expect(combobox).toHaveAttribute("aria-activedescendant", await bravo.getAttribute("id"))

  const collapse = page.getByRole("button", { name: "Collapse", exact: true })
  const controls = await collapse.getAttribute("aria-controls")
  const preview = page.locator(`[id="${controls}"]`)
  await expect(collapse).toHaveAttribute("aria-expanded", "true")
  await expect(preview).toHaveAttribute("aria-hidden", "false")
  await expect(preview.getByRole("button", { name: "Add to favorites" })).toBeVisible()
  const listBeforePreview = await tree.evaluate((el, id) => {
    const node = document.getElementById(id!)
    return !!node && !!(el.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)
  }, controls)
  const treeBox = await tree.boundingBox()
  const previewBox = await preview.boundingBox()
  expect(listBeforePreview).toBe(true)
  expect(previewBox!.y).toBeLessThan(treeBox!.y)
  await collapse.click()
  const expand = page.getByRole("button", { name: "Expand" })
  await expect(expand).toHaveAttribute("aria-controls", controls!)
  await expect(expand).toHaveAttribute("aria-expanded", "false")
  await expect(preview).toHaveAttribute("aria-hidden", "true")
  await expect(preview.locator("button, a, [tabindex]")).toHaveCount(0)
})

test("auto efficient details show server description and model choices", async ({ page }) => {
  await load(page, "shared--model-selector-accessible")

  await page.getByRole("button", { name: "Review model: Alpha" }).click()
  await page.getByRole("treeitem", { name: "Auto Models", exact: true }).click()
  await page.getByRole("treeitem", { name: /Kilo Auto Efficient/ }).click()

  const preview = page.locator(".model-selector-preview")
  await expect(preview).toContainText(
    "Routes each request to the cheapest model that gets the job done, based on continuously benchmarked accuracy and cost.",
  )
  await expect(preview).toContainText("Model choices")
  await expect(preview).toContainText("google/gemini-2.5-flash")
  await expect(preview).toContainText("anthropic/claude-sonnet-4.6")
  await expect(preview).not.toContainText("openai/gpt-5.5")
})

test("auto frontier details show model choices when routes are present", async ({ page }) => {
  await load(page, "shared--model-selector-accessible")

  await page.getByRole("button", { name: "Review model: Alpha" }).click()
  await page.getByRole("treeitem", { name: "Auto Models", exact: true }).click()
  await page.getByRole("treeitem", { name: /Kilo Auto Frontier/ }).click()

  const preview = page.locator(".model-selector-preview")
  await expect(preview).toContainText("Routes each request to the strongest available models.")
  await expect(preview).toContainText("Model choices")
  await expect(preview).toContainText("openai/gpt-5.5")
  await expect(preview).toContainText("anthropic/claude-opus-4.6")
  await expect(preview).not.toContainText("google/gemini-2.5-flash")
})

test("search uses a flat relevance-ranked result list with provider labels", async ({ page }) => {
  await load(page, "shared--model-selector-accessible")

  await page.getByRole("button", { name: "Review model: Alpha" }).click()
  const combobox = page.getByRole("combobox", { name: "Review model: Alpha. Search models" })
  await combobox.fill("nov")

  const nova = page.getByRole("treeitem", { name: "Nova" })
  await expect(nova).toBeVisible()
  await expect(combobox).toHaveAttribute("aria-activedescendant", await nova.getAttribute("id"))
  await expect(page.locator(".model-selector-group-label").filter({ hasText: "NVIDIA" })).toHaveCount(0)
  await expect(nova).toContainText("NVIDIA")
})

test("provider groups collapse, expand, and skip their model rows", async ({ page }) => {
  await load(page, "shared--model-selector-accessible")

  await page.getByRole("button", { name: "Review model: Alpha" }).click()
  const combobox = page.getByRole("combobox", { name: "Review model: Alpha. Search models" })
  const kilo = page.getByRole("treeitem", { name: "Kilo", exact: true })
  const nvidia = page.getByRole("treeitem", { name: "NVIDIA", exact: true })

  await combobox.press("ArrowDown")
  await combobox.press("ArrowLeft")
  await expect(combobox).toHaveAttribute("aria-activedescendant", await kilo.getAttribute("id"))
  await combobox.press("ArrowLeft")
  await expect(kilo).toHaveAttribute("aria-expanded", "false")
  await expect(page.getByRole("treeitem", { name: "Bravo" })).toBeHidden()

  await combobox.press("ArrowDown")
  await expect(combobox).toHaveAttribute("aria-activedescendant", await nvidia.getAttribute("id"))
  await combobox.press("ArrowLeft")
  await expect(nvidia).toHaveAttribute("aria-expanded", "false")
  await combobox.press("ArrowRight")
  await expect(nvidia).toHaveAttribute("aria-expanded", "true")
  await combobox.press("ArrowRight")
  await expect(combobox).toHaveAttribute(
    "aria-activedescendant",
    await page.getByRole("treeitem", { name: "Nemotron" }).getAttribute("id"),
  )
})

test("active descendant always identifies a visible tree item", async ({ page }) => {
  await load(page, "shared--model-selector-accessible")

  await page.getByRole("button", { name: "Review model: Alpha" }).click()
  const combobox = page.getByRole("combobox", { name: "Review model: Alpha. Search models" })
  const active = async () => {
    await expect.poll(() => combobox.getAttribute("aria-activedescendant")).toBeTruthy()
    const id = await combobox.getAttribute("aria-activedescendant")
    await expect(page.locator(`[id="${id}"]`)).toBeVisible()
  }

  await active()
  await combobox.press("ArrowDown")
  await active()
  await combobox.press("ArrowLeft")
  await active()
  await combobox.press("ArrowRight")
  await active()
  await combobox.fill("N")
  await active()
  await combobox.press("ArrowDown")
  await active()
  await combobox.fill("no matching model")
  await expect(combobox).toHaveAttribute(
    "aria-activedescendant",
    await page.getByRole("treeitem", { name: "Use default model" }).getAttribute("id"),
  )
})

test("expanded preview waits for explicit pointer selection", async ({ page }) => {
  await load(page, "shared--model-selector-accessible")

  await page.getByRole("button", { name: "Review model: Alpha" }).click()
  await expect(page.locator(".model-selector-preview")).toContainText("Alpha")
  await page.getByRole("treeitem", { name: "Bravo" }).hover()
  await page.waitForTimeout(250)
  await expect(page.locator(".model-selector-preview")).toContainText("Alpha")
  await page.getByRole("treeitem", { name: "Bravo" }).click()

  await expect(page.getByTestId("model-selector-value")).toHaveText("alpha")
  await expect(page.getByRole("combobox", { name: "Review model: Alpha. Search models" })).toBeVisible()
  await expect(page.locator(".model-selector-preview")).toContainText("Bravo")

  await page.getByRole("button", { name: "Select: Bravo" }).click()
  await expect(page.getByTestId("model-selector-value")).toHaveText("bravo")
})

test("selected favorite remains selected when its duplicate group is collapsed", async ({ page }) => {
  await load(page, "shared--model-selector-selected-favorite")

  await page.getByRole("button", { name: "Review model: Alpha" }).click()
  const combobox = page.getByRole("combobox", { name: "Review model: Alpha. Search models" })
  const alpha = page.getByRole("treeitem", { name: "Alpha" })
  const favorites = page.getByRole("treeitem", { name: "Favorites" })
  await expect(alpha.first()).toHaveAttribute("aria-selected", "true")
  await expect.poll(() => favorites.evaluate((el) => getComputedStyle(el).borderTopStyle)).toBe("solid")

  await expect(favorites).toHaveAttribute("aria-expanded", "true")
  const kilo = page.getByRole("treeitem", { name: "Kilo", exact: true })
  await expect(kilo).toHaveAttribute("aria-expanded", "false")
  await kilo.click()
  await expect(alpha).toHaveCount(2)
  await favorites.click()
  await expect(alpha).toHaveCount(1)
  await expect(alpha).toHaveAttribute("aria-selected", "true")
  await expect(combobox).toHaveAttribute("aria-activedescendant", await favorites.getAttribute("id"))
})

test("clearing search confirms the existing favorite and collapsing it keeps a visible descendant", async ({
  page,
}) => {
  await load(page, "shared--model-selector-selected-favorite")
  const trigger = page.getByRole("button", { name: "Review model: Alpha" })
  await trigger.click()
  const combobox = page.getByRole("combobox")
  await combobox.fill("bravo")
  await expect(page.locator(".model-selector-preview")).toContainText("Bravo")
  await combobox.fill("")
  const alpha = page.getByRole("treeitem", { name: "Alpha" })
  await expect(combobox).toHaveAttribute("aria-activedescendant", await alpha.getAttribute("id"))
  await expect(page.locator(".model-selector-preview")).toContainText("Alpha")
  await combobox.press("Enter")
  await expect(page.getByTestId("model-selector-value")).toHaveText("alpha")
  await expect(trigger).toBeFocused()
  await trigger.click()
  const favorites = page.getByRole("treeitem", { name: "Favorites", exact: true })
  await favorites.click()
  await expect(alpha).toHaveCount(0)
  await expect(combobox).toHaveAttribute("aria-activedescendant", await favorites.getAttribute("id"))
  await combobox.press("Enter")
  await expect(alpha).toBeVisible()
  await combobox.press("Escape")
  await expect(trigger).toBeFocused()
})

test("large catalogs keep the rendered tree bounded and navigate to distant models", async ({ page }) => {
  await load(page, "shared--model-selector-large-catalog")

  await page.getByRole("button", { name: "Select model: Model 300" }).click()
  const combobox = page.getByRole("combobox", { name: "Select model: Model 300. Search models" })
  const tree = page.getByRole("tree", { name: "Select model" })

  // The window mounts before we measure it, yet stays far smaller than the catalog.
  await expect.poll(() => tree.getByRole("treeitem").count()).toBeGreaterThan(0)
  await expect.poll(() => tree.getByRole("treeitem").count()).toBeLessThan(50)
  await expect(page.getByRole("treeitem", { name: "Model 300" })).toBeVisible()

  // Searching from deep in the catalog scrolls the first active match into view.
  await tree.getByRole("treeitem").last().hover()
  await tree.evaluate((el) => el.scrollTo({ top: el.scrollHeight }))
  await combobox.pressSequentially("Model 5")
  const first = page.getByRole("treeitem", { name: "Model 500" })
  await expect(first).toBeVisible()
  await expect(combobox).toHaveAttribute("aria-activedescendant", await first.getAttribute("id"))
  const hovered = page.getByRole("treeitem", { name: "Model 501" })
  await hovered.hover()
  await expect(combobox).toHaveAttribute("aria-activedescendant", await hovered.getAttribute("id"))

  // Reaching a distant model scrolls it into the mounted window and activates it.
  await combobox.fill("Model 599")
  const last = page.getByRole("treeitem", { name: "Model 599" })
  await expect(last).toBeVisible()
  await expect(combobox).toHaveAttribute("aria-activedescendant", await last.getAttribute("id"))
})

for (const navigation of [false, true]) {
  test(`provider recovery preserves visible focus (navigation=${navigation})`, async ({ page }) => {
    await load(page, "shared--model-selector-recovery")
    await page.getByRole("button", { name: /^Recovery model:/ }).click()
    const combobox = page.getByRole("combobox")
    await expect(combobox).toBeFocused()
    if (navigation) await combobox.press("ArrowDown")
    const previous = await combobox.getAttribute("aria-activedescendant")
    // Trigger a reactive catalog update without moving focus or dismissing the popup.
    await page.getByRole("button", { name: "Recover provider" }).evaluate((el) => el.click())
    await expect(combobox).toBeFocused()
    if (navigation) await expect(combobox).toHaveAttribute("aria-activedescendant", previous!)
    if (!navigation) {
      const nova = page.getByRole("treeitem", { name: "Nova NVIDIA", exact: true })
      await expect(nova).toBeVisible()
      await expect(combobox).toHaveAttribute("aria-activedescendant", await nova.getAttribute("id"))
      await expect(page.locator(".model-selector-preview")).toContainText("Nova")
      await combobox.press("Enter")
      await expect(page.getByTestId("model-selector-value")).toHaveText("nova")
    }
    if (navigation) {
      const id = await combobox.getAttribute("aria-activedescendant")
      await expect(page.locator(`[id="${id}"]`)).toBeVisible()
    }
  })
}

test("popup buttons keep their keyboard events while the combobox owns tree navigation", async ({ page }) => {
  await load(page, "shared--model-selector-accessible")
  const trigger = page.getByRole("button", { name: "Review model: Alpha" })
  await trigger.click()
  const combobox = page.getByRole("combobox")
  await combobox.press("ArrowDown")
  const bravo = await page.getByRole("treeitem", { name: "Bravo" }).getAttribute("id")
  await expect(combobox).toHaveAttribute("aria-activedescendant", bravo!)
  await combobox.dispatchEvent("keydown", { key: "Enter", isComposing: true })
  await combobox.press("Tab")
  const collapse = page.getByRole("button", { name: "Collapse", exact: true })
  await expect(collapse).toBeFocused()
  await page.keyboard.press("ArrowDown")
  await expect(combobox).toHaveAttribute("aria-activedescendant", bravo!)
  await page.keyboard.press("Enter")
  const expand = page.getByRole("button", { name: "Expand", exact: true })
  await expect(expand).toHaveAttribute("aria-expanded", "false")
  await expect(page.getByTestId("model-selector-value")).toHaveText("alpha")
  await expand.press("Escape")
  await expect(trigger).toBeFocused()
})

test("Enter selects the active option and Escape restores selector focus", async ({ page }) => {
  await load(page, "shared--model-selector-accessible")

  await page.getByRole("button", { name: "Review model: Alpha" }).click()
  const combobox = page.getByRole("combobox", { name: "Review model: Alpha. Search models" })
  await combobox.press("ArrowDown")
  await combobox.press("Enter")

  const trigger = page.getByRole("button", { name: "Review model: Bravo" })
  await expect(page.getByTestId("model-selector-value")).toHaveText("bravo")
  await expect(trigger).toBeFocused()

  await trigger.click()
  const reopened = page.getByRole("combobox", { name: "Review model: Bravo. Search models" })
  await reopened.press("ArrowDown")
  await reopened.press("Escape")

  await expect(page.getByTestId("model-selector-value")).toHaveText("bravo")
  await expect(trigger).toBeFocused()
})

test("no-match search announces the empty result and can choose the default option", async ({ page }) => {
  await load(page, "shared--model-selector-accessible")

  await page.getByRole("button", { name: "Review model: Alpha" }).click()
  const combobox = page.getByRole("combobox", { name: "Review model: Alpha. Search models" })
  await combobox.fill("no matching model")

  await expect(page.locator(".model-selector-empty")).toHaveText("No model results")
  const clear = page.getByRole("treeitem", { name: "Use default model" })
  await expect(combobox).toHaveAttribute("aria-activedescendant", await clear.getAttribute("id"))
  await combobox.press("Enter")

  await expect(page.getByTestId("model-selector-value")).toHaveText("default")
  await expect(page.getByRole("button", { name: "Review model: Use default model" })).toBeFocused()
})

test("settings and mode editing expose distinct model field purposes", async ({ page }) => {
  await load(page, "settings--models-accessible-labels")

  await expect(page.getByRole("button", { name: "Default Model: Not set" })).toHaveAccessibleDescription(
    "Primary model for conversations",
  )
  await expect(page.getByRole("button", { name: "Small Model: Not set" })).toHaveAccessibleDescription(
    /Lightweight model/,
  )
  await expect(page.getByRole("button", { name: "Subagent Model: Not set" })).toHaveAccessibleDescription(
    /Default model and reasoning effort/,
  )
  await expect(page.getByRole("button", { name: "Autocomplete model: Not set" })).toHaveAccessibleDescription(
    "Select the model used for inline code completions",
  )
  await expect(page.getByRole("button", { name: "Model per Mode: code: Not set" })).toHaveAccessibleDescription(
    /Override the default model for specific modes/,
  )

  await load(page, "settings--models-speech-to-text")
  const speech = page.getByRole("button", { name: "Speech to Text Model: Chirp 3" })
  await expect(speech).toBeEnabled()
  await speech.click()
  await page.getByRole("option", { name: "Parakeet TDT 0.6B v3 (NVIDIA)" }).click()
  await expect(page.getByRole("button", { name: "Speech to Text Model: Parakeet TDT 0.6B v3" })).toBeVisible()

  await load(page, "settings--mode-edit-export")
  await expect(page.getByRole("button", { name: /Model Override:/ })).toHaveAccessibleDescription(
    "Override the default model for this agent",
  )
})

test("mode picker focuses the selected mode as it opens", async ({ page }) => {
  await load(page, "prompt-input--default-420")

  await page.getByRole("button", { name: "Code", exact: true }).click()
  await expect(page.locator(".mode-switcher-item.selected")).toBeFocused()
})

test("prompt selectors switch open menus on hover without opening idle menus", async ({ page }) => {
  await load(page, "prompt-input--with-thinking-420")

  const mode = page.getByRole("button", { name: "Code", exact: true })
  const effort = page.getByRole("button", { name: "Medium", exact: true })
  const popup = page.locator(".popup-selector[data-expanded]")
  await mode.hover()
  await expect(popup).toHaveCount(0)
  await mode.click()
  await expect(page.locator(".mode-switcher-list")).toBeVisible()
  // The segment/tooltip wrapper can extend beyond the actual trigger button.
  const segment = page.locator('.prompt-selector[data-part="model"]')
  await segment.evaluate((el) => (el.style.paddingTop = "8px"))
  await segment.hover({ position: { x: 4, y: 2 } })
  await expect(page.locator(".model-selector-search")).toBeVisible()
  await expect(page.locator(".mode-switcher-list")).toBeHidden()
  await effort.hover()
  await expect(page.locator(".thinking-selector-item.selected")).toBeVisible()
  await expect(page.locator(".model-selector-search")).toBeHidden()
  await mode.hover()
  await expect(page.locator(".mode-switcher-list")).toBeVisible()
  await expect(popup).toHaveCount(1)
  await page.keyboard.press("Escape")
  await expect(popup).toHaveCount(0)
  await effort.hover()
  await expect(popup).toHaveCount(0)
})

test("variant picker focuses the selected effort as it opens", async ({ page }) => {
  await load(page, "prompt-input--with-thinking-420")

  await page.getByRole("button", { name: "Medium", exact: true }).click()
  await expect(page.locator(".thinking-selector-item.selected")).toBeFocused()
})

for (const picker of ["model", "variant"]) {
  test(`${picker} picker keeps focus during automatic prompt restoration`, async ({ page }) => {
    await load(page, "prompt-input--with-thinking-420")

    const trigger = page.getByRole("button", {
      name: picker === "model" ? /^Select model:/ : "Medium",
      exact: picker === "variant",
    })
    const prompt = page.locator("textarea.prompt-input")
    await prompt.evaluate((el) => el.setAttribute("aria-disabled", "false"))
    const popup = page.locator(".popup-selector[data-expanded]")
    await trigger.click()
    const choice =
      picker === "model"
        ? popup.locator(".model-selector-search-wrapper button")
        : popup.locator(".thinking-selector-item.selected")
    if (picker === "model") await popup.getByRole("combobox").press("Tab")
    await expect(choice).toBeFocused()
    await prompt.hover()
    await expect(popup).toBeVisible()

    await page.evaluate(() => window.dispatchEvent(new CustomEvent("focusPrompt", { detail: { restore: true } })))
    await page.waitForTimeout(100)
    await expect(popup).toBeVisible()
    await expect(choice).toBeFocused()
    await choice.press("Escape")
    await expect(popup).toBeHidden()
    await expect(prompt).toBeFocused()

    await trigger.click()
    await expect(popup).toBeVisible()
    await prompt.click()
    await expect(popup).toBeHidden()
    await expect(prompt).toBeFocused()
  })
}

test("mode badges preserve their colors when selected, hovered or keyboard focused", async ({ page }) => {
  await load(page, "shared--mode-picker")

  const trigger = page.locator("button:has(.mode-switcher-trigger-badge)")
  const output = page.getByRole("status", { name: "Selected mode" })
  for (const colors of [
    { background: "#005fb8", foreground: "#ffffff", hover: "#e8e8e8", text: "rgb(51, 51, 51)" },
    { background: "#04395e", foreground: "#ffffff", hover: "#2a2d2e", text: "rgb(204, 204, 204)" },
  ]) {
    await page.evaluate((colors) => {
      const root = document.documentElement.style
      root.setProperty("--surface-interactive-active", colors.background)
      root.setProperty("--text-on-interactive-base", colors.foreground)
      root.setProperty("--surface-interactive-hover", colors.hover)
      root.setProperty("--vscode-list-hoverForeground", colors.text)
      root.setProperty("--vscode-textLink-foreground", "#007acc")
      root.setProperty("--vscode-charts-green", "#388a34")
      root.setProperty("--vscode-charts-red", "#e51400")
      root.setProperty("--vscode-editorWarning-foreground", "#bf8803")
    }, colors)
    for (const [name, color] of [
      ["Code", "rgb(0, 122, 204)"],
      ["Ask", "rgb(56, 138, 52)"],
      ["Debug", "rgb(229, 20, 0)"],
      ["Plan", "rgb(191, 136, 3)"],
      ["Custom", "rgb(206, 56, 150)"],
    ] as const) {
      await trigger.click()
      const option = page.getByRole("option", { name: new RegExp(`^${name}( deprecated)?$`) })
      const badge = option.locator(".mode-switcher-item-badge")
      const label = option.locator(".mode-switcher-item-name")
      await output.hover()
      await page.keyboard.press(name === "Code" ? "End" : "Home")
      await expect(badge).toHaveCSS("color", color)
      await expect(label).toHaveCSS("color", color)
      const idle = await badge.evaluate((el) => {
        const style = getComputedStyle(el)
        return { background: style.backgroundColor, border: style.borderTopColor }
      })
      await option.hover()
      await expect(badge).toHaveCSS("color", color)
      await expect(label).toHaveCSS("color", color)
      await expect(badge).toHaveCSS("background-color", idle.background)
      await expect(badge).toHaveCSS("border-top-color", idle.border)
      await output.hover()
      await page.keyboard.press("Home")
      for (const mode of ["Code", "Ask", "Debug", "Plan", "Custom"]) {
        if (mode === name) break
        await page.keyboard.press("ArrowDown")
      }
      await expect(option).toBeFocused()
      await expect(label).toHaveCSS("color", color)
      await expect(badge).toHaveCSS("background-color", idle.background)
      await expect(badge).toHaveCSS("border-top-color", idle.border)
      await page.keyboard.press("Enter")
      await expect(output).toHaveText(name.toLowerCase())
      await expect(trigger.locator(".mode-switcher-trigger-badge")).toHaveCSS("color", color)
      const tint = await trigger.locator(".mode-switcher-trigger-badge").evaluate((el) => {
        const style = getComputedStyle(el)
        return { background: style.backgroundColor, border: style.borderTopColor }
      })
      await trigger.click()
      await expect(label).toHaveCSS("color", color)
      expect(tint).toEqual(idle)
      await expect(badge).toHaveCSS("background-color", tint.background)
      await expect(badge).toHaveCSS("border-top-color", tint.border)
      await option.hover()
      await expect(label).toHaveCSS("color", color)
      await expect(badge).toHaveCSS("background-color", tint.background)
      await expect(badge).toHaveCSS("border-top-color", tint.border)
      await page.keyboard.press("Escape")
    }
  }
})

test("mode picker excludes Orchestrator without shifting keyboard selection or changing legacy sessions", async ({
  page,
}) => {
  await load(page, "shared--mode-picker-legacy")

  const trigger = page.locator("button:has(.mode-switcher-trigger-badge)")
  const output = page.getByRole("status", { name: "Selected mode" })
  await expect(trigger).toHaveText("Orchestrator")
  await trigger.click()
  await expect(page.getByRole("option", { name: /Orchestrator/ })).toHaveCount(0)
  await expect(page.locator(".mode-switcher-item-name")).toHaveText(["Code", "Ask", "Debug", "Plan", "Custom"])
  await expect(page.getByRole("option", { name: "Code", exact: true })).toBeFocused()
  await expect(output).toHaveText("orchestrator")
  await page.keyboard.press("End")
  await expect(page.getByRole("option", { name: /Custom/ })).toBeFocused()
  await page.keyboard.press("ArrowDown")
  await expect(page.getByRole("option", { name: "Code", exact: true })).toBeFocused()
  await page.keyboard.press("ArrowUp")
  await page.keyboard.press("ArrowUp")
  await expect(page.getByRole("option", { name: "Plan", exact: true })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(output).toHaveText("plan")
  await trigger.click()
  await page.keyboard.press("c")
  await expect(page.getByRole("option", { name: "Code", exact: true })).toBeFocused()
  await page.keyboard.press("u")
  await expect(page.getByRole("option", { name: /Custom/ })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(output).toHaveText("custom")
})

test("slash mode picker Escape returns focus to the prompt", async ({ page }) => {
  await load(page, "prompt-input--default-420")

  const prompt = page.locator("textarea.prompt-input")
  await prompt.evaluate((el) => el.setAttribute("aria-disabled", "false"))
  await prompt.fill("/agents")
  await prompt.press("Enter")

  const selected = page.locator(".mode-switcher-item.selected")
  await expect(selected).toBeFocused()
  await selected.press("Escape")

  await expect(prompt).toBeFocused()
})

test("chat picker Escape returns focus to the prompt", async ({ page }) => {
  await load(page, "prompt-input--default-420")

  await page.getByRole("button", { name: /^Select model:/ }).click()
  const combobox = page.getByRole("combobox", { name: /^Select model:.*Search models$/ })
  await expect(combobox).toBeFocused()
  await combobox.press("Escape")

  await expect(page.locator("textarea.prompt-input")).toBeFocused()
})

test("slash model picker Escape returns focus to the prompt", async ({ page }) => {
  await load(page, "prompt-input--default-420")

  const prompt = page.locator("textarea.prompt-input")
  await prompt.evaluate((el) => el.setAttribute("aria-disabled", "false"))
  await prompt.fill("/model")
  await prompt.press("Enter")
  const combobox = page.getByRole("combobox", { name: /^Select model:.*Search models$/ })
  await expect(combobox).toBeFocused()
  await combobox.press("Escape")

  await expect(prompt).toBeFocused()
})
