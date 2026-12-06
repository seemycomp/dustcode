import assert from "node:assert/strict"
import type { SessionContextValue } from "../../webview-ui/src/context/session"
import type { RequestBackgroundJobsMessage, WebviewMessage } from "../../webview-ui/src/types/messages"
import { harness } from "./comment-harness"

const { window, mount } = await harness()
const requests: RequestBackgroundJobsMessage[] = []
globalThis.acquireVsCodeApi = () => ({
  postMessage: (message: WebviewMessage) => {
    if (message.type === "requestBackgroundJobs") requests.push(message)
  },
  getState: () => undefined,
  setState: () => {},
})
const { createSignal } = await import("solid-js")
const { SessionContext } = await import("../../webview-ui/src/context/session")
const { ServerProvider } = await import("../../webview-ui/src/context/server")
const { post } = await import("../../webview-ui/src/utils/webview-message")
const { pollBackgroundJobs, useBackgroundAgents } = await import("../../webview-ui/src/components/chat/background-jobs")
const [id, select] = createSignal("parent")
const [status, change] = createSignal("idle")
const session = {
  currentSessionID: id,
  status,
  getSessionToolParts: () => [],
  allStatusMap: () => ({}),
  dismissedBackgroundJobs: () => new Set(),
  scopedPermissions: () => [],
  scopedQuestions: () => [],
} as unknown as SessionContextValue
let focused = true
let hidden = false
Object.defineProperty(document, "hasFocus", { value: () => focused })
Object.defineProperty(document, "hidden", { get: () => hidden })
let agents: ReturnType<typeof useBackgroundAgents>
const View = () => {
  pollBackgroundJobs()
  agents = useBackgroundAgents()
  return null
}
const dispose = mount(() => (
  <ServerProvider>
    <SessionContext.Provider value={session}>
      <View />
    </SessionContext.Provider>
  </ServerProvider>
))

const timers = new Map<number, { fn: () => void; ms: number }>()
let sequence = 0
Object.assign(window, {
  setTimeout(fn: () => void, ms: number) {
    timers.set(++sequence, { fn, ms })
    return sequence
  },
  clearTimeout: (key: number) => timers.delete(key),
})
const tick = (delay: number) => {
  assert.equal(timers.size, 1, "only one timer may be armed")
  const [key, timer] = [...timers][0]!
  assert.equal(timer.ms, delay)
  timers.delete(key)
  timer.fn()
}
const active = (active: boolean) => post({ type: "webviewActiveChanged", active })
const visibility = (value: boolean) => {
  hidden = value
  document.dispatchEvent(new window.Event("visibilitychange"))
}
const latest = () => requests.at(-1)!
const reply = (status?: string, request = latest()) =>
  post({
    ...request,
    type: "backgroundJobsLoaded",
    error: status === "failed" ? "unavailable" : undefined,
    jobs:
      status && status !== "failed"
        ? [
            {
              id: "job",
              type: "task",
              status,
              started_at: 1,
              metadata: { parentSessionId: request.sessionID, sessionId: "worker", background: true },
            },
          ]
        : [],
  })
post({ type: "connectionState", state: "connected" })
assert.equal(requests.length, 0)
active(true)
assert.equal(requests.length, 1)
reply()
tick(30_000)
reply()
change("busy")
assert.equal(requests.length, 3, "new turn wakes idle discovery immediately")
reply()
tick(5000)
change("idle")
assert.equal(requests.length, 4, "turn end does not overlap the in-flight discovery request")
reply()
tick(1000) // recheck even though the snapshot from before turn end had no jobs
reply("running")
tick(1000)
const old = latest()
active(false)
visibility(true)
active(true)
assert.equal(latest(), old)
assert.equal(timers.size, 0)
visibility(false)
assert.notEqual(latest(), old)
reply("completed")
reply("running", old)
assert.equal(agents!()[0]?.status, "completed", "a late reply must not resurrect a finished agent")
focused = false
window.dispatchEvent(new window.Event("blur"))
select("second")
assert.equal(timers.size, 0)
assert.equal(latest().sessionID, "parent")
focused = true
window.dispatchEvent(new window.Event("focus"))
assert.equal(latest().sessionID, "second")
assert.equal(agents!().length, 0)
reply("running")
tick(1000)
reply("failed")
assert.equal(agents!()[0]?.status, "running", "a transient error is not a completed job")
tick(1000)
tick(10_000) // dropped reply
tick(2000)
reply("failed")
tick(4000)
reply("failed")
assert.equal(timers.size, 0, "persistent failures stop until new activity")
const failed = latest()
post({ type: "connectionState", state: "disconnected" })
post({ type: "connectionState", state: "connected" })
assert.notEqual(latest(), failed)
dispose()
assert.equal(timers.size, 0)
window.happyDOM.abort()
