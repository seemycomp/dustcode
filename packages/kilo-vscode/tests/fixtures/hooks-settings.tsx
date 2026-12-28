import "@kilocode/kilo-ui/styles"
import "../../webview-ui/src/styles/chat.css"
import { render } from "solid-js/web"
import HooksTab from "../../webview-ui/src/components/settings/HooksTab"
import { ConfigProvider, useConfig } from "../../webview-ui/src/context/config"
import { LanguageProvider } from "../../webview-ui/src/context/language"
import { VSCodeProvider } from "../../webview-ui/src/context/vscode"
import { post } from "../../webview-ui/src/utils/webview-message"
import type { SettingsConfigBinding, WebviewMessage } from "../../webview-ui/src/types/messages"

function target(scope: "global" | "project"): SettingsConfigBinding {
  return {
    id: scope,
    scope,
    target: { scope, path: `/${scope}/kilo.jsonc`, revision: "1", exists: true, writable: true, raw: {} },
    ...(scope === "project" && { project: { id: "project", root: "C:/repos/project", generation: 0, pinned: true } }),
  }
}

const messages: WebviewMessage[] = []
Object.assign(window, {
  acquireVsCodeApi: () => ({
    getState: () => undefined,
    setState: () => undefined,
    postMessage: (message: WebviewMessage) => {
      if (message.type !== "updateConfig") return
      messages.push(message)
      document.body.dataset.messages = JSON.stringify(messages)
    },
  }),
})

function Save() {
  const { saveConfig } = useConfig()
  return <button onClick={saveConfig}>Save Settings</button>
}

document.documentElement.dataset.theme = "kilo-vscode"
const params = new URLSearchParams(location.search)
render(
  () => (
    <VSCodeProvider>
      <LanguageProvider>
        <ConfigProvider>
          <HooksTab />
          <Save />
        </ConfigProvider>
      </LanguageProvider>
    </VSCodeProvider>
  ),
  document.body,
)

post({
  type: "configLoaded",
  config: {},
  globalConfig: {},
  projectConfig: params.has("empty")
    ? {}
    : { hooks: { GoalComplete: [{ hooks: [{ type: "command", command: "bun run lint" }] }] } },
  bindings: {
    global: target("global"),
    ...(!params.has("no-project") && { project: target("project") }),
  },
  features: { indexing: false, sandboxControls: false, backgroundSubagents: false, speechToText: false },
})
