import assert from "node:assert/strict"
import { Window } from "happy-dom"
import type { WebviewMessage } from "../../webview-ui/src/types/messages"

const window = new Window({ url: "http://localhost" })
Object.defineProperty(window, "origin", { value: window.location.origin })
const writes: Extract<WebviewMessage, { type: "updateConfig" }>[] = []
const batches: Extract<WebviewMessage, { type: "saveSettings" }>[] = []
Object.assign(globalThis, {
  window,
  document: window.document,
  MessageEvent: window.MessageEvent,
  acquireVsCodeApi: () => ({
    postMessage: (message: WebviewMessage) => {
      if (message.type === "updateConfig") writes.push(message)
      if (message.type === "saveSettings") batches.push(message)
    },
    getState: () => undefined,
  }),
})

const { render } = await import("solid-js/web")
const { VSCodeProvider } = await import("../../webview-ui/src/context/vscode")
const { ConfigProvider, useConfig } = await import("../../webview-ui/src/context/config")
const { post } = await import("../../webview-ui/src/utils/webview-message")
let state!: ReturnType<typeof useConfig>
function Probe() {
  state = useConfig()
  return null
}
const dispose = render(
  () => (
    <VSCodeProvider>
      <ConfigProvider>
        <Probe />
      </ConfigProvider>
    </VSCodeProvider>
  ),
  document.createElement("div"),
)

const base = {
  config: { default_agent: "code" },
  globalConfig: { indexing: { model: "base" } },
  projectConfig: { indexing: { searchMinScore: 0.8 } },
  bindings: {
    global: { id: "global", scope: "global" as const, target: { scope: "global" as const, path: "/global/kilo.jsonc", revision: "1", exists: true, writable: true, raw: {} } },
    project: { id: "project", scope: "project" as const, target: { scope: "project" as const, path: "/project/kilo.jsonc", revision: "1", exists: true, writable: true, raw: {} } },
  },
  features: { indexing: true, speechToText: false, backgroundSubagents: false, sandboxControls: false },
}
post({ ...base, type: "configLoaded" })
state.updateConfig({ model: "saved", snapshot: false })
state.updateGlobalConfig({ indexing: { enabled: true } })
state.updateProjectConfig({ indexing: { searchMaxResults: 10 } })
state.saveConfig()
const first = writes.at(-1)!
state.updateConfig({ model: "edited", default_agent: null })
state.updateGlobalConfig({ indexing: { model: null } })
state.updateProjectConfig({ indexing: { searchMinScore: undefined } })
post({ ...base, type: "configUpdated", config: { ...base.config, username: "external" } })
assert.equal(state.saving(), true, "an external update must not finish Save")
assert.equal(state.config().username, "external")
assert.equal(state.config().model, "edited")
assert.equal(state.config().snapshot, false)
assert.equal(state.globalConfig().indexing?.model, null)
assert.equal(state.projectConfig().indexing?.searchMinScore, undefined)
state.saveConfig()
assert.equal(writes.length, 1)
const saved = {
  ...base,
  config: { ...base.config, username: "external", model: "saved", snapshot: false },
  globalConfig: { indexing: { ...base.globalConfig.indexing, enabled: true } },
  projectConfig: { indexing: { ...base.projectConfig.indexing, searchMaxResults: 10 } },
}
post({ ...saved, type: "configUpdated", requestId: first.requestId })
assert.equal(state.saving(), false)
assert.equal(state.isDirty(), true)
assert.equal(state.config().model, "edited")
assert.equal(state.config().default_agent, undefined)
assert.equal(state.globalConfig().indexing?.model, null)
assert.equal(state.projectConfig().indexing?.searchMinScore, undefined)

state.updateConfig({ commit_message: { prompt: "project" } })
state.saveConfig()
const second = writes.at(-1)!
assert.notEqual(second.requestId, first.requestId)
assert.deepEqual(second.config, { model: "edited", indexing: { model: null } })
assert.deepEqual(second.globalUnset, [["default_agent"]])
assert.deepEqual(second.projectConfig, { commit_message: { prompt: "project" } })
assert.deepEqual(second.projectUnset, [["indexing", "searchMinScore"]])
state.updateConfig({ username: "new" })
state.updateGlobalConfig({ indexing: { enabled: false } })
post({ type: "configUpdateFailed", requestId: first.requestId, message: "stale" })
assert.equal(state.saving(), true)
assert.equal(state.saveError(), null)
post({
  ...saved,
  type: "configUpdateFailed",
  requestId: second.requestId,
  completedScopes: ["global"],
  message: "conflict",
  config: { model: "edited", username: "external", snapshot: false },
  globalConfig: { indexing: { model: null, enabled: true } },
})
assert.equal(state.saving(), false)
assert.equal(state.saveError()?.message, "conflict")
assert.equal(state.globalConfig().indexing?.enabled, false)
assert.equal(state.config().commit_message?.prompt, "project")
state.saveConfig()
const retry = writes.at(-1)!
assert.deepEqual(retry.config, { username: "new", indexing: { enabled: false } })
assert.deepEqual(retry.globalUnset, [])
assert.deepEqual(retry.projectConfig, second.projectConfig)
assert.deepEqual(retry.projectUnset, second.projectUnset)

post({ type: "configBindingExpired", reason: "project-changed" })
post({ ...base, type: "configUpdated", requestId: retry.requestId })
post({ type: "configUpdateFailed", requestId: retry.requestId, message: "old failure" })
assert.match(state.saveError()!.message, /project changed/)
state.saveConfig()
assert.equal(writes.length, 3)
state.discardConfig()
post({ ...base, type: "configLoaded", config: { username: "new project" } })
assert.equal(state.isDirty(), false)
assert.equal(state.config().username, "new project")
state.updateConfig({ username: "final" })
state.saveConfig()
post({ ...base, type: "configUpdated", requestId: retry.requestId })
assert.equal(state.saving(), true)
post({ ...base, type: "configUpdated", requestId: writes.at(-1)!.requestId, config: { username: "final" } })
assert.equal(state.saving(), false)
assert.equal(state.isDirty(), false)
assert.equal(state.config().username, "final")

state.updateProjectConfig({ username: "local draft" })
state.saveConfig()
const interrupted = writes.at(-1)!
post({ type: "configBindingExpired", reason: "reconnected" })
assert.equal(state.saving(), false)
state.saveConfig()
assert.equal(writes.at(-1), interrupted)
post({ ...base, type: "configLoaded", bindings: { ...base.bindings, project: { ...base.bindings.project, id: "fresh-project" } } })
assert.equal(state.projectConfig().username, "local draft")
state.saveConfig()
const resumed = writes.at(-1)!
assert.equal(resumed.projectBindingId, "fresh-project")
assert.deepEqual(resumed.projectConfig, { username: "local draft" })
post({ ...base, type: "configUpdated", requestId: resumed.requestId })
assert.equal(state.isDirty(), false)

state.updateSetting("agentManager.branchPrefix", "one/")
state.updateSetting("showShortcutHints", false)
state.saveConfig()
assert.equal(state.saving(), true, "posting VS Code settings is not confirmation")
assert.equal(state.isDirty("config"), false, "local-only saves do not interrupt sessions")
const local = batches.at(-1)!
state.updateSetting("agentManager.branchPrefix", "two/")
post({
  ...base,
  type: "configLoaded",
  settings: { "agentManager.branchPrefix": "external/", languageCommitMessage: "de" },
})
assert.equal(state.settings()["agentManager.branchPrefix"], "two/")
assert.equal(state.settings().languageCommitMessage, "de")
post({ type: "settingsSaveResult", requestId: "unrelated", errors: {} })
assert.equal(state.saving(), true)
post({ type: "settingsSaveResult", requestId: local.requestId, errors: { showShortcutHints: "read-only" } })
assert.equal(state.saving(), false)
assert.equal(state.isDirty(), true)
assert.match(state.saveError()!.message, /showShortcutHints.*read-only/)
assert.equal(state.settings().showShortcutHints, false)
state.updateConfig({ username: "mixed" })
assert.equal(state.isDirty("config"), true)
state.saveConfig()
const mixed = writes.at(-1)!
const settings = batches.at(-1)!
assert.deepEqual(settings.settings, [
  { key: "agentManager.branchPrefix", value: "two/" },
  { key: "showShortcutHints", value: false },
])
post({ type: "settingsSaveResult", requestId: settings.requestId, errors: { showShortcutHints: "still read-only" } })
assert.equal(state.saving(), true)
post({ ...base, type: "configUpdated", requestId: mixed.requestId, config: { username: "mixed" } })
assert.equal(state.saving(), false)
assert.match(state.saveError()!.message, /still read-only/)
assert.equal(state.isDirty("config"), false)
state.saveConfig()
const remaining = batches.at(-1)!
assert.deepEqual(remaining.settings, [{ key: "showShortcutHints", value: false }])
assert.equal(writes.at(-1), mixed, "retry must not repeat the successful config write")
const visible = state.settings()
post({ type: "shortcutHintsSettingLoaded", visible: false })
post({ type: "settingsSaveResult", requestId: remaining.requestId, errors: {} })
assert.equal(state.isDirty(), false)
assert.equal(state.saveError(), null)
assert.equal(state.settings(), visible, "a readback and receipt for the visible value need no redraw")

state.updateConfig({ model: "retry" })
state.updateSetting("languageCommitMessage", "en")
state.saveConfig()
post({ type: "configUpdateFailed", requestId: writes.at(-1)!.requestId, message: "Not connected to CLI backend" })
assert.equal(state.saving(), true)
post({ type: "settingsSaveResult", requestId: batches.at(-1)!.requestId, errors: {} })
assert.equal(state.saving(), false)
assert.match(state.saveError()!.message, /Not connected/)
state.discardConfig()
assert.equal(state.settings().languageCommitMessage, "en", "discard retains the part that was saved")

state.updateSetting("languageCommitMessage", "fr")
state.saveConfig()
post({
  type: "settingsSaveResult",
  requestId: batches.at(-1)!.requestId,
  errors: { languageCommitMessage: "read-only" },
})
assert.equal(state.isDirty(), true)
state.discardConfig()
assert.equal(state.settings().languageCommitMessage, "en", "a failed settings-only save never advances Discard")

state.updateSetting("showShortcutHints", true)
state.saveConfig()
post({ type: "configBindingExpired", reason: "project-changed" })
post({ type: "settingsSaveResult", requestId: batches.at(-1)!.requestId, errors: {} })
assert.match(state.saveError()!.message, /project changed/)
assert.equal(state.isDirty(), true)
dispose()
await window.happyDOM.close()
