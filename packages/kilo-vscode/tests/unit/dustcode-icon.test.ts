import { beforeAll, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const root = new URL("../../", import.meta.url)
const asset = "assets/icons/dustcode.png"

describe("Dustcode icon", () => {
  test("packages the supplied PNG and uses it in extension contributions", async () => {
    const manifest = await Bun.file(new URL("package.json", root)).json()
    const image = Buffer.from(await Bun.file(new URL(asset, root)).arrayBuffer())
    const source = Buffer.from(await Bun.file(new URL("../kilo-docs/public/img/code.png", root)).arrayBuffer())

    expect(image.equals(source)).toBe(true)
    expect(image.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a")
    expect(image.readUInt32BE(16)).toBe(512)
    expect(image.readUInt32BE(20)).toBe(512)
    expect(manifest.icon).toBe(asset)
    const activity = manifest.contributes.viewsContainers.activitybar.find(
      (view: { id: string }) => view.id === "dustcode-ActivityBar",
    )
    expect(activity?.icon).toBe("assets/icons/dustcode-activity.svg")
    expect(await Bun.file(new URL(activity.icon, root)).exists()).toBe(true)
    for (const id of ["dustcode.openInTab", "dustcode.generateCommitMessage"]) {
      expect(manifest.contributes.commands.find((command: { command: string }) => command.command === id)?.icon).toBe(
        asset,
      )
    }
    expect(manifest.contributes.icons["dustcode-logo"].default).toBe("code")
  })

  const panels = new Map<string, string>()
  beforeAll(() => {
    for (const path of new Bun.Glob("src/**/*.ts").scanSync(fileURLToPath(root))) {
      const text = readFileSync(new URL(path, root), "utf8")
      if (text.includes("panel.iconPath =")) panels.set(path, text)
    }
  }, 60_000)

  test("uses the new icon for branded editor panels", () => {
    expect(panels.size).toBeGreaterThan(0)
    for (const [path, text] of panels) {
      expect(text, path).not.toMatch(/kilo-(light|dark)\.svg/)
      expect(text, path).toContain('"dustcode.png"')
    }
  })

  test("keeps the new webview logo visible without the old hover animation", async () => {
    for (const path of [
      "webview-ui/src/components/chat/WelcomeEmptyState.tsx",
      "webview-ui/src/components/chat/FeedbackDialog.tsx",
      "webview-ui/src/components/migration/MigrationWizard.tsx",
    ]) {
      const text = await Bun.file(new URL(path, root)).text()
      expect(text).toContain("dustcode.png")
      expect(text).not.toMatch(/kilo-(light|dark)\.svg|AnimatedKiloLogo/)
    }
  })
})
