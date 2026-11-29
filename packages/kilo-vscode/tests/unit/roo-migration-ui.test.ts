import { describe, expect, it } from "bun:test"
import path from "node:path"
import { prepared } from "../fixtures/render"

const root = path.resolve(import.meta.dir, "../..")
const webview = path.join(root, "webview-ui")

describe("Roo migration UI", () => {
  it("does not handle startup migration state or expose legacy actions", async () => {
    const files = [
      "src/App.tsx",
      "src/types/messages/migration.ts",
      "src/types/messages/extension-messages.ts",
      "src/types/messages/webview-messages.ts",
    ]
    for (const file of files) {
      const text = await Bun.file(path.join(webview, file)).text()
      for (const action of ["migrationState", "clearLegacyData", "skipLegacyMigration", "finalizeLegacyMigration"]) {
        expect(text).not.toContain(action)
      }
    }
  })

  it(
    "imports only Roo sessions with scoped progress, results, and confirmation dialogs",
    prepared("../unit/roo-migration-ui.fixture"),
  )
})
