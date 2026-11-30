import assert from "node:assert/strict"
import { harness } from "../fixtures/comment-harness"
import type { WebviewMessage } from "../../webview-ui/src/types/messages"

const { mount, window } = await harness()
const sent: WebviewMessage[] = []
Object.assign(globalThis, {
  localStorage: window.localStorage,
  acquireVsCodeApi: () => ({
    postMessage: (m: WebviewMessage) => sent.push(m),
    getState: () => undefined,
    setState: () => {},
  }),
})
const { ServerProvider } = await import("../../webview-ui/src/context/server")
const { ProviderProvider } = await import("../../webview-ui/src/context/provider")
const { ConfigProvider } = await import("../../webview-ui/src/context/config")
const { SessionProvider, useSession } = await import("../../webview-ui/src/context/session")
const { drafts, savePromptDraft } = await import("../../webview-ui/src/utils/draft-store")
const { post } = await import("../../webview-ui/src/utils/webview-message")
let session!: ReturnType<typeof useSession>
function Probe() {
  session = useSession()
  return null
}
const dispose = mount(() => (
  <ServerProvider>
    <ConfigProvider>
      <ProviderProvider>
        <SessionProvider>
          <Probe />
        </SessionProvider>
      </ProviderProvider>
    </ConfigProvider>
  </ServerProvider>
))

const request = () => sent.findLast((m) => m.type === "loadMessages")
const createdAt = new Date(0).toISOString()
function history(id: string, count = 1, mode = "replace") {
  post({
    type: "messagesLoaded",
    sessionID: id,
    mode,
    cursor: "earlier",
    hasMore: true,
    messages: Array.from({ length: count }, (_, i) => ({
      id: `${id}-${i}`,
      sessionID: id,
      role: "assistant",
      createdAt,
      parts: [
        {
          id: `part-${id}-${i}`,
          type: "tool",
          tool: "read",
          state: { status: "completed", input: {}, output: "result" },
        },
      ],
    })),
  })
}
function visit(id: string, count = 1) {
  post({ type: "sessionCreated", session: { id, title: id, createdAt, updatedAt: createdAt } })
  session.selectSession(id)
  history(id, count)
}

try {
  post({ type: "ready", serverInfo: { port: 1 } })
  post({
    type: "providersLoaded",
    providers: { test: { id: "test", models: { one: { id: "one" } } } },
    connected: ["test"],
    defaults: { test: "one" },
  })
  for (const id of ["busy", "retry", "approval", "sending", "goal", "question", "inspected"]) {
    visit(id)
    if (id === "busy" || id === "retry") post({ type: "sessionStatus", sessionID: id, status: id })
    if (id === "approval") {
      post({ type: "sessionUpdated", session: { id: "child", parentID: id } })
      session.syncSession("child", id, "inspector")
      history("child")
      post({
        type: "permissionRequest",
        permission: { id: "ask", sessionID: "child", toolName: "read", patterns: [], always: [], args: {} },
      })
    }
    if (id === "sending") {
      session.submit({ type: "sendMessage", sessionID: id, messageID: "optimistic", text: "queued" })
      post({
        type: "messagesLoaded",
        sessionID: id,
        messages: [
          {
            id: "answer",
            sessionID: id,
            role: "assistant",
            parentID: "optimistic",
            createdAt,
            finish: "stop",
            time: { created: 1, completed: 2 },
          },
        ],
      })
      assert.equal(
        session.isSubmitting(id),
        false,
        "history can complete submission before confirming the optimistic user row",
      )
    }
    if (id === "goal") post({ type: "sessionUpdated", session: { id, goal: { active: true, text: "continue" } } })
    if (id === "question") post({ type: "questionRequest", question: { id: "q", sessionID: id, questions: [] } })
    if (id === "inspected") session.syncSession(id, "parent", "inspector") // metadata can lag the subscription
  }
  visit("old", 20)
  assert.equal(session.getParts("old-0").length, 1, "unhydrated history is in the stash")
  assert.equal(session.allParts()["old-0"], undefined)
  assert.equal(session.allParts()["old-19"]?.length, 1)
  session.setSessionAgent("old", "plan")
  session.setSessionModel("old", "test", "one")
  savePromptDraft("box:session:old", "unfinished", [], [])
  session.clearCurrentSession()
  for (const id of ["a", "b", "c", "d"]) visit(id)
  assert.equal(
    session.allMessages().old?.length,
    20,
    "four previously viewed transcripts stay warm alongside the current one",
  )
  visit("e")
  assert.equal(session.allMessages().old, undefined, "cold transcript was not evicted")
  assert.equal(session.getParts("old-0").length, 0)
  assert.equal(session.getParts("old-19").length, 0)
  assert.equal(session.getSessionToolCount("old"), 0)
  assert.equal(drafts.get("box:session:old"), "unfinished")
  assert.equal(session.getSessionAgent("old"), "plan")
  assert.deepEqual(session.selected("old"), { providerID: "test", modelID: "one" })
  assert.equal(session.sessions().find((s) => s.id === "old")?.title, "old")
  for (const id of ["busy", "retry", "approval", "child", "sending", "goal", "question", "inspected", "d"])
    assert.ok(session.allMessages()[id]?.length, id)
  assert.equal(session.getParts("optimistic")[0]?.type, "text")
  assert.equal(session.scopedPermissions("approval")[0]?.id, "ask")
  assert.equal(session.respondToPermission("ask", "once", [], []), true)
  assert.equal(sent.at(-1)?.type, "permissionResponse")
  post({ type: "permissionResolved", permissionID: "ask" })
  assert.equal(session.allMessages().approval, undefined, "prompt resolution makes a cold parent eligible")
  assert.equal(session.allMessages().child?.length, 1, "child cache belongs to its own subscription")
  post({ type: "sessionStatus", sessionID: "busy", status: "idle" })
  assert.equal(session.allMessages().busy, undefined, "completed work does not remain pinned")
  assert.equal(
    sent.some((m) => m.type === "deleteSession" || m.type === "unsyncSession"),
    false,
  )

  session.selectSession("a")
  assert.equal(request()?.mode, "focus", "a recent transcript stays warm")
  visit("f")
  assert.equal(session.allMessages().b, undefined, "a revisit promotes the tab, not its neighbor")
  history("old", 20)
  assert.equal(session.allMessages().old, undefined, "late snapshot does not repopulate a cold cache")
  post({ type: "sessionStatus", sessionID: "old", status: "busy" })
  post({ type: "messageCreated", message: { id: "late", sessionID: "old", role: "assistant", createdAt } })
  assert.equal(session.allMessages().old?.at(0)?.id, "late", "background activity can resume after eviction")
  post({ type: "sessionStatus", sessionID: "old", status: "idle" })
  assert.equal(session.allMessages().old, undefined)
  history("old", 1, "reconcile")
  session.selectSession("old")
  assert.deepEqual(request(), { type: "loadMessages", sessionID: "old", mode: "replace", limit: 80 })
  history("old", 1, "prepend")
  assert.equal(session.loading(), true, "an old page cannot satisfy the new initial load")
  history("old", 20)
  assert.equal(session.messages().length, 20)
  assert.equal(session.hasOlderMessages(), true)
  assert.equal(session.loadOlderMessages(), true)
  assert.equal(request()?.before, "earlier")
  session.syncSession("child", "approval", "task")
  session.unsyncSession("child", "task")
  for (const id of ["g", "h", "i", "j", "k"]) visit(id)
  assert.equal(session.allMessages().child?.length, 1, "the inspector still owns the child")
  session.unsyncSession("child", "inspector")
  for (const id of ["l", "m", "n", "o", "p"]) visit(id)
  assert.equal(session.allMessages().child, undefined, "an idle, released child has no permanent retention exemption")
  visit("pruned", 20)
  for (const i of [0, 19]) {
    post({ type: "partRemoved", sessionID: "pruned", messageID: `pruned-${i}`, partID: `part-pruned-${i}` })
  }
  await new Promise<void>((done) => requestAnimationFrame(() => done()))
  assert.deepEqual(session.getParts("pruned-0"), [])
  assert.deepEqual(session.getParts("pruned-19"), [])
  assert.equal(session.allMessages().pruned?.some((msg) => msg.parts?.length), false, "message metadata must not retain removed bodies")
} finally {
  dispose()
  await window.happyDOM.abort()
}
