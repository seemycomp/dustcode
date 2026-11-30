import { expect, it } from "bun:test"
import type { WebviewMessage } from "../../webview-ui/src/types/messages"
import { prepared } from "../fixtures/render"

const vscode = await import("vscode")
const { KiloProvider } = await import("../../src/KiloProvider")

it("keeps post-save edits and settles only the matching Settings write", prepared("config-save"))

it("reports rejected and invalid VS Code settings without acknowledging before persistence", async () => {
  const host = new KiloProvider({} as never, {} as never)
  const messages: unknown[] = []
  host.postMessage = (message) => void messages.push(message)
  const persisted = Promise.withResolvers<void>()
  const writes: string[] = []
  const original = vscode.workspace.getConfiguration
  vscode.workspace.getConfiguration = (() => ({
    update: async (key: string) => {
      writes.push(key)
      if (key === "showShortcutHints") throw new Error("read-only")
      await persisted.promise
    },
  })) as typeof original
  try {
    const request = {
      type: "saveSettings" as const,
      requestId: "local",
      settings: [
        { key: "agentManager.branchPrefix", value: "team/" },
        { key: "showShortcutHints", value: false },
        { key: "chat.shiftTabCyclesVariant", value: "invalid" },
      ],
    }
    const provider = host as unknown as {
      handleSaveSettings(message: Extract<WebviewMessage, { type: "saveSettings" }>): Promise<void>
    }
    const save = provider.handleSaveSettings(request)
    expect(messages).toEqual([])
    persisted.resolve()
    await save
    expect(writes).toEqual(["branchPrefix", "showShortcutHints"])
    expect(messages).toEqual([
      {
        type: "settingsSaveResult",
        requestId: "local",
        errors: { showShortcutHints: "read-only", "chat.shiftTabCyclesVariant": expect.any(String) },
      },
    ])
  } finally {
    persisted.resolve()
    vscode.workspace.getConfiguration = original
  }
})
