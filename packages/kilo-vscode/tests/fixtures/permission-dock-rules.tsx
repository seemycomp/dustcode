import assert from "node:assert/strict"
import { Window } from "happy-dom"
import type { PermissionRequest } from "../../webview-ui/src/types/messages"

const window = new Window({ url: "http://localhost" })
Object.defineProperty(window, "origin", { value: window.location.origin })
Object.assign(globalThis, {
  window,
  document: window.document,
  Node: window.Node,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  SVGElement: window.SVGElement,
  customElements: window.customElements,
  Event: window.Event,
  MessageEvent: window.MessageEvent,
  acquireVsCodeApi: () => ({ postMessage: () => {}, getState: () => undefined }),
  MutationObserver: window.MutationObserver,
  getComputedStyle: window.getComputedStyle.bind(window),
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
})

const { render } = await import("solid-js/web")
const { createSignal } = await import("solid-js")
const { SessionContext } = await import("../../webview-ui/src/context/session")
const { LanguageContext } = await import("../../webview-ui/src/context/language")
const { VSCodeProvider } = await import("../../webview-ui/src/context/vscode")
const { ConfigProvider, useConfig } = await import("../../webview-ui/src/context/config")
const { post } = await import("../../webview-ui/src/utils/webview-message")
const { PermissionDock } = await import("../../webview-ui/src/components/chat/PermissionDock")

const request: PermissionRequest = {
  id: "permission-1",
  sessionID: "session-1",
  toolName: "edit",
  patterns: ["demo.txt"],
  always: ["demo.txt", "*.txt"],
  args: { sessionGrant: true },
}
const session = { currentSessionID: () => request.sessionID }
const language = { t: (key: string) => key }
const features = { indexing: false, speechToText: false, backgroundSubagents: false, sandboxControls: false }
let config!: ReturnType<typeof useConfig>
function Probe() {
  config = useConfig()
  return null
}
Object.defineProperty(document, "hasFocus", { value: () => true })

for (const mode of ["reject", "once", "approve", "deny", "undo", "keyboard", "session", "replace"] as const) {
  const [current, replace] = createSignal(request)
  const root = document.createElement("div")
  document.body.append(root)
  const calls: Array<{ response: string; approved: string[]; denied: string[]; feedback?: string; pattern?: string }> =
    []
  const dispose = render(
    () => (
      <SessionContext.Provider value={session as never}>
        <LanguageContext.Provider value={language as never}>
          <VSCodeProvider>
            <ConfigProvider>
              <Probe />
              <PermissionDock
                request={current()}
                responding={false}
                onDecide={(id, response, approved, denied, feedback, pattern) => {
                  assert.equal(id, current().id)
                  calls.push({ response, approved, denied, feedback, ...(pattern && { pattern }) })
                }}
              />
            </ConfigProvider>
          </VSCodeProvider>
        </LanguageContext.Provider>
      </SessionContext.Provider>
    ),
    root,
  )
  const dock = root.querySelector('[data-component="permission-shortcuts"]')
  assert(dock)
  // Happy DOM has no layout; make the mounted dock visible to its shortcut listener.
  Object.defineProperty(dock, "getClientRects", { value: () => [{ width: 800, height: 400 }] })
  const enter = () =>
    document.body.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
  const click = (selector: string) => {
    const button = root.querySelector<HTMLButtonElement>(selector)
    assert(button, `Missing button: ${selector}`)
    button.click()
  }
  try {
    const badges = () => [...root.querySelectorAll('[data-slot="permission-rule-saved"]')].map((el) => el.textContent)
    const effective = { permission: { edit: { "*.txt": "allow" } } } as const
    post({ type: "configLoaded", config: effective, globalConfig: {}, features })
    assert.deepEqual(badges(), [], "Do not label project or inherited rules as saved global rules")
    post({
      type: "configUpdated",
      config: effective,
      globalConfig: { permission: { edit: { "demo.txt": "allow" } } },
      features,
    })
    const allow = "settings.config.scope.global: settings.autoApprove.level.allow"
    const deny = "settings.config.scope.global: settings.autoApprove.level.deny"
    assert.deepEqual(badges(), [allow], "Late global configuration must update the mounted dock")
    assert.equal(root.querySelector('[aria-pressed="true"]'), null, "Saved entries are not selections")
    config.updateGlobalConfig({ permission: { edit: { "demo.txt": "deny" } } })
    assert(!badges().includes(deny), "An unsaved draft is not a global rule")
    config.discardConfig()
    assert.deepEqual(badges(), [allow])
    if (mode === "approve" || mode === "undo") click('[aria-label="ui.permission.rule.addToAllowed"]')
    if (mode === "undo") click('[data-slot="permission-rule-toggle"][aria-pressed="true"]')
    if (mode === "deny") click('[aria-label="ui.permission.rule.addToDenied"]')
    post({
      type: "configUpdated",
      config: effective,
      globalConfig: { permission: { edit: { "*.txt": "deny" } } },
      features,
    })
    assert.deepEqual(badges(), [deny], "Refresh must remove deleted global entries and show changed ones")
    assert.equal(calls.length, 0, "Neither config changes nor toggles answer the request")
    if (mode === "replace") {
      click('[aria-label="ui.permission.rule.addToAllowed"]')
      replace({ ...request, id: "permission-2", always: ["new.txt"] })
      enter()
      assert.deepEqual(calls, [{ response: "once", approved: [], denied: [], feedback: undefined }])
      continue
    }
    if (mode === "approve" || mode === "deny")
      assert(root.querySelector<HTMLButtonElement>('[data-slot="permission-session"]')?.disabled)
    if (mode === "session") {
      click('[data-slot="permission-session"]')
      enter()
      assert.equal(calls.length, 0, "Opening the picker or pressing the global Enter shortcut must not grant anything")
      const choices = [...root.querySelectorAll<HTMLButtonElement>('[data-slot="permission-session-pattern"]')]
      assert.deepEqual(
        choices.map((choice) => choice.textContent),
        ["edit: demo.txt", "edit: *.txt"],
      )
      choices.at(0)!.click()
      assert.deepEqual(calls, [
        { response: "once", approved: [], denied: [], feedback: undefined, pattern: "demo.txt" },
      ])
      continue
    }
    if (mode === "once") {
      enter()
    }
    if (mode !== "once") {
      click('[data-slot="permission-actions"] button:last-child')
      assert.equal(calls.length, 0, "Opening feedback must not submit a response")
      const input = root.querySelector<HTMLTextAreaElement>('[data-slot="permission-feedback-input"]')
      assert(input)
      input.value = "Use spaces, not tabs"
      input.dispatchEvent(new window.Event("input", { bubbles: true }))
      if (mode === "keyboard") {
        input.blur()
        enter()
        assert.equal(calls.length, 0, "Global Enter must not approve while rejection feedback is open")
        assert(root.querySelector('[data-slot="permission-feedback-input"]'))
      }
      click('[data-slot="permission-reject-confirm"]')
    }
    assert.deepEqual(calls, [
      {
        response: mode === "once" ? "once" : "reject",
        approved: mode === "approve" ? ["demo.txt"] : [],
        denied: mode === "deny" ? ["demo.txt"] : [],
        feedback: mode === "once" ? undefined : "Use spaces, not tabs",
      },
    ])
  } finally {
    dispose()
    root.remove()
  }
}
await window.happyDOM.close()
