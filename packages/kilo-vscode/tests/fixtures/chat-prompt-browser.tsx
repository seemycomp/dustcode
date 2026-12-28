import { createSignal, onCleanup, Show } from "solid-js"
import { render } from "solid-js/web"
import { StoryProviders, defaultMockData, mockSessionValue } from "../../webview-ui/src/stories/StoryProviders"
import { SessionContext } from "../../webview-ui/src/context/session"
import { handleWakeupMessage } from "../../webview-ui/src/context/session-wakeup"
import type { SessionContextValue } from "../../webview-ui/src/context/session-types"
import { MessageList } from "../../webview-ui/src/components/chat/MessageList"
import { ChatView } from "../../webview-ui/src/components/chat/ChatView"
import { useForkProgress } from "../../webview-ui/src/hooks/useForkProgress"
import { Toast } from "@kilocode/kilo-ui/toast"
import { PromptInput } from "../../webview-ui/src/components/chat/PromptInput"
import { post } from "../../webview-ui/src/utils/webview-message"
import { TaskHeader } from "../../webview-ui/src/components/chat/TaskHeader"
import { SessionChanges } from "../../webview-ui/src/components/chat/SessionChanges"
import type { ExtensionMessage, Message, Part, SessionStatus } from "../../webview-ui/src/types/messages"
import { applyKiloTheme, applyVscodeTheme } from "../../../kilo-ui/src/stories/theme-decorator"
import "@kilocode/kilo-ui/styles"
import "../../webview-ui/src/styles/chat.css"
import { ContextUsagePanel } from "../../webview-ui/src/components/chat/ContextUsagePanel"
import { LocalTabsProvider, useLocalTabs } from "../../webview-ui/src/context/local-tabs"
import { SessionTabStrip } from "../../webview-ui/src/components/chat/SessionTabStrip"
import { getVSCodeAPI, useVSCode } from "../../webview-ui/src/context/vscode"
import { ActivityIcon } from "../../webview-ui/src/components/shared/ActivityIcon"
import { WorkingIndicator } from "../../webview-ui/src/components/shared/WorkingIndicator"
import type { Activity } from "../../webview-ui/src/utils/session-activity"
import "../../webview-ui/agent-manager/agent-manager.css"

applyKiloTheme("kilo-vscode", applyVscodeTheme("dark-modern"))
const sid = "prompt-browser"
const fork = location.search.includes("fork-chat")
if (location.search.includes("working")) {
  window.addEventListener("fixtureReply", (event) => post((event as CustomEvent).detail))
  const api = getVSCodeAPI()
  const send = api.postMessage
  api.postMessage = (message) => {
    if (fork && message.type === "forkSession") document.body.dataset.fork = JSON.stringify(message)
    if (fork && message.type === "openPromptFork") document.body.dataset.promptFork = JSON.stringify(message)
    if (fork && message.type === "sendMessage") document.body.dataset.sent = "true"
    if (message.type === "retrySession" || message.type === "abort") {
      document.body.dataset.control = JSON.stringify(message)
      document.body.dataset.controls = String(Number(document.body.dataset.controls ?? 0) + 1)
    }
    send(message)
  }
}
if (location.search.includes("tabs") || fork) {
  const api = getVSCodeAPI()
  let state: unknown = { sidebarSessionTabIDs: fork ? [sid] : [sid, "other-session"], sidebarActiveSessionTabID: sid }
  api.getState = () => state
  api.setState = (value) => {
    state = value
  }
  const send = api.postMessage
  api.postMessage = (message) => {
    if (message.type === "forkSession") document.body.dataset.forked = message.sessionId
    send(message)
  }
}
const prompt = Array.from({ length: 8 }, (_, i) => `Prompt line ${i + 1}: preserve this full original text.`).join("\n")
const answer = Array.from({ length: 35 }, (_, i) => `Assistant paragraph ${i + 1}. Readable chat lane proof.`).join(
  "\n\n",
)
const messages: Message[] = Array.from({ length: 31 }, (_, i) => [
  { id: `user-${i}`, sessionID: sid, role: "user" as const, time: { created: i * 100 } },
  {
    id: `assistant-${i}`,
    sessionID: sid,
    role: "assistant" as const,
    parentID: `user-${i}`,
    time: { created: i * 100 + 50 },
    finish: i === 30 ? "tool-calls" : "stop",
    providerID: "kilo",
    modelID: "anthropic/claude-sonnet-4-6",
    agent: "code",
  },
]).flat()
const parts: Record<string, Part[]> = Object.fromEntries(
  messages.map((message) => [
    message.id,
    [
      {
        id: `part-${message.id}`,
        sessionID: sid,
        messageID: message.id,
        type: "text",
        text: message.role === "user" ? prompt : answer,
      },
    ],
  ]),
)
const images = [
  [160, 40],
  [40, 160],
].map(([width, height]) => {
  const canvas = document.createElement("canvas")
  canvas.width = width!
  canvas.height = height!
  const ctx = canvas.getContext("2d")!
  ctx.fillStyle = "#ffffff"
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = "#0066cc"
  ctx.fillRect(0, 0, canvas.width, 4)
  ctx.fillStyle = "#cc3300"
  ctx.fillRect(0, canvas.height - 4, canvas.width, 4)
  return canvas.toDataURL()
})
for (const message of messages.filter((message) => message.role === "user")) {
  parts[message.id]!.push(
    ...images.map(
      (url, index): Part => ({
        id: `image-${message.id}-${index}`,
        sessionID: sid,
        messageID: message.id,
        type: "file",
        mime: "image/png",
        filename: `${index === 0 ? "landscape" : "portrait"}.png`,
        url,
      }),
    ),
  )
}

if (location.search.includes("internal")) {
  for (const i of [15, 30]) {
    const id = `internal-${i}`
    const reply = `continuation-${i}`
    const index = messages.findIndex((message) => message.id === `assistant-${i}`)
    messages.splice(
      index + 1,
      0,
      { id, sessionID: sid, role: "user", time: { created: i * 100 + 60 } },
      { ...messages.at(index)!, id: reply, parentID: id, time: { created: i * 100 + 70 } },
    )
    parts[id] =
      i === 15 || location.search.includes("compaction")
        ? [{ id: `part-${id}`, messageID: id, type: "compaction", auto: true }]
        : [
            {
              id: `part-${id}`,
              messageID: id,
              type: "text",
              text: "Internal continuation",
              synthetic: true,
              metadata: location.search.includes("background") ? { background: true } : undefined,
            },
          ]
    parts[reply] = [{ id: `part-${reply}`, messageID: reply, type: "text", text: answer }]
  }
}

if (location.search.includes("compact-layout")) {
  messages.splice(
    0,
    messages.findIndex((message) => message.id === "internal-30"),
  )
  messages.at(-1)!.summary = true
  parts["continuation-30"] = [
    {
      id: "compact-summary",
      messageID: "continuation-30",
      type: "text",
      text: Array.from({ length: 40 }, (_, i) => `Summary line ${i}: ${"docs/long-path/".repeat(30)}`).join("\n"),
    },
  ]
}

if (location.search.includes("todos")) {
  parts["assistant-30"]!.push({
    id: "todo-part",
    type: "tool",
    tool: "todowrite",
    callID: "todo-call",
    messageID: "assistant-30",
    sessionID: sid,
    state: {
      status: "completed",
      input: {},
      output: "Updated todos",
      metadata: {
        todos: location.search.includes("complete")
          ? [{ content: "Create test.txt with content test", status: "completed" }]
          : [
              { content: "Review the sticky tracker", status: "completed" },
              { content: "Keep the conversation in place", status: "in_progress" },
              { content: "Verify the floating list", status: "pending" },
            ],
      },
    },
  })
}

if (location.search.includes("updates")) {
  parts["assistant-29"]!.push({
    id: "previous-todos",
    type: "tool",
    tool: "todowrite",
    callID: "previous-todo-call",
    messageID: "assistant-29",
    sessionID: sid,
    state: {
      status: "completed",
      input: {},
      output: "Updated todos",
      metadata: { todos: [{ content: "Previous independent plan", status: "pending" }] },
    },
  })
}

if (location.search.includes("disclosure")) {
  for (const i of [29, 30]) {
    const msg = messages.find((msg) => msg.id === `assistant-${i}`)!
    if (i === 29) msg.time = { created: 2_950, completed: 6_900 }
    parts[msg.id] = [
      { id: `progress-${i}`, messageID: msg.id, type: "text", text: `Intermediate progress ${i}` },
      { id: `thinking-${i}`, messageID: msg.id, type: "reasoning", text: "Inspect the file before editing it." },
      {
        id: `edit-${i}`,
        messageID: msg.id,
        type: "tool",
        tool: "bash",
        callID: `call-${i}`,
        state: { status: "completed", input: { command: "echo version 1.0" }, output: "version 1.0" },
      },
      { id: `answer-${i}`, messageID: msg.id, type: "text", text: `Final conclusion ${i}` },
    ]
  }
}

if (location.search.includes("read-grep")) {
  messages.splice(0, messages.length - 2)
  parts["assistant-30"] = Array.from(
    { length: 20 },
    (_, i): Part => ({
      id: `lookup-${i}`,
      messageID: "assistant-30",
      type: "tool",
      tool: i % 2 ? "grep" : "read",
      callID: `lookup-${i}`,
      state: {
        status: "completed",
        input: i % 2 ? { pattern: "compaction", path: "src/session" } : { filePath: "src/session/compaction.ts" },
        output: "Compaction source",
        metadata: {},
      },
    }),
  )
}

if (location.search.includes("tool-lane")) {
  messages.splice(0, messages.length - 2)
  parts["assistant-30"] = (["completed", "completed", "pending", "running"] as const).map(
    (status, index): Part => ({
      id: `tool-lane-${index}`,
      messageID: "assistant-30",
      type: "tool",
      tool: index < 2 ? "bash" : "grep",
      callID: `tool-lane-${index}`,
      state: {
        status,
        input: index < 2 ? { command: "echo test" } : { pattern: "fixture" },
        output: status === "completed" ? "test" : undefined,
      },
    }),
  )
}

if (fork) {
  messages.splice(0, messages.length - 2)
  messages.at(-1)!.finish = "stop"
  messages.at(-1)!.time = { created: 3_050, completed: 7_000 }
}

if (location.search.includes("tool-error")) {
  messages.splice(0, messages.length - 2)
  if (location.search.includes("interrupted")) {
    messages.at(-1)!.error = { name: "MessageAbortedError", data: { message: "Aborted" } }
  }
  parts["assistant-30"] = [
    {
      id: "failed-tool",
      messageID: "assistant-30",
      sessionID: sid,
      type: "tool",
      tool: "bash",
      callID: "failed-call",
      state: {
        status: "error",
        input: {},
        error: "Tool execution aborted",
        metadata: location.search.includes("known")
          ? { interrupted: true, abortCause: { name: "APIError", code: "ECONNRESET", statusCode: 503 } }
          : { interrupted: true },
      },
    },
  ]
}

function App() {
  const [selected, setSelected] = createSignal<string | undefined>(sid)
  if (location.search.includes("activity")) {
    const states: Activity[] = ["idle", "busy", "retry", "waiting", "error", "done", "scheduled"]
    return states.map((state) => (
      <div data-testid={`activity-${state}`}>
        <div class="am-local-item am-local-item-active">
          <span class="am-local-status" data-activity={state}>
            <ActivityIcon state={state} />
          </span>
        </div>
        <div class="am-worktree-item am-worktree-item-active">
          <span class="am-wt-icon" data-activity={state}>
            <ActivityIcon state={state} />
          </span>
        </div>
        <div class="am-history-row" aria-current="page">
          <span class="am-history-status am-local-status" data-activity={state}>
            <ActivityIcon state={state} />
          </span>
        </div>
      </div>
    ))
  }
  const [revision, refresh] = createSignal(0)
  const [work, update] = createSignal({
    type: (fork ? "idle" : "busy") as SessionStatus,
    label: "Thinking",
    submitting: false,
    blocked: false,
    next: Date.now() + 30000,
    since: undefined as number | undefined,
  })
  const working = location.search.includes("working")
  const timing = { active: 2000, since: Date.now() }
  if (location.search.includes("read-grep") || location.search.includes("tool-lane")) {
    const append = () => {
      if (location.search.includes("tool-lane")) {
        parts["assistant-30"] = parts["assistant-30"]!.map((part) =>
          part.type === "tool" ? { ...part, state: { ...part.state, status: "completed", output: "test" } } : part,
        )
      }
      messages.at(-1)!.time = { created: 3_050, completed: 6_000 }
      const previous = messages.at(-1)!
      const continued = location.search.includes("after-compaction")
      if (continued) {
        messages.push(
          { id: "auto-compact", sessionID: sid, role: "user", time: { created: 6_010 } },
          {
            ...previous,
            id: "auto-summary",
            parentID: "auto-compact",
            summary: true,
            finish: "stop",
            time: { created: 6_020, completed: 6_050 },
          },
          { id: "auto-resume", sessionID: sid, role: "user", time: { created: 6_060 } },
        )
        parts["auto-compact"] = [{ id: "compact-request", messageID: "auto-compact", type: "compaction", auto: true }]
        parts["auto-summary"] = [
          { id: "context-summary", messageID: "auto-summary", type: "text", text: "Condensed context" },
        ]
        parts["auto-resume"] = [
          {
            id: "resume-message",
            messageID: "auto-resume",
            type: "text",
            text: "Continue",
            synthetic: true,
            metadata: { compaction_continue: true },
          },
        ]
      }
      messages.push({
        ...previous,
        id: "final-answer",
        parentID: continued ? "auto-resume" : previous.parentID,
        finish: undefined,
        time: { created: 6_100 },
      })
      parts["final-answer"] = [
        ...(continued
          ? [{ id: "last-progress", messageID: "final-answer", type: "text" as const, text: "Wrapping up the work." }]
          : []),
        {
          id: "final-text",
          messageID: "final-answer",
          type: "text",
          text: "Compact context replaces older history with a summary.",
          time: { start: 7_000 },
          metadata: { openai: { phase: "final_answer" } },
        },
      ]
      refresh((value) => value + 1)
    }
    window.addEventListener("fixtureAnswer", append)
    onCleanup(() => window.removeEventListener("fixtureAnswer", append))
  }
  const change = (event: Event) => {
    const next = (event as CustomEvent<Partial<ReturnType<typeof work>>>).detail
    if (location.search.includes("disclosure") && next.type === "idle") {
      const index = messages.findIndex((msg) => msg.id === "assistant-30")
      messages[index] = { ...messages.at(index)!, finish: "stop", time: { created: 3_050, completed: 7_000 } }
      refresh((value) => value + 1)
    }
    if (location.search.includes("after-compaction") && next.type === "idle") {
      const index = messages.findIndex((msg) => msg.id === "final-answer")
      if (index >= 0) {
        messages[index] = { ...messages.at(index)!, finish: "stop", time: { created: 6_100, completed: 7_000 } }
        refresh((value) => value + 1)
      }
    }
    update((prev) => ({ ...prev, ...next }))
  }
  window.addEventListener("fixtureStatus", change)
  onCleanup(() => window.removeEventListener("fixtureStatus", change))
  const wakeup = (event: Event) => handleWakeupMessage((event as CustomEvent<ExtensionMessage>).detail)
  window.addEventListener("fixtureWakeup", wakeup)
  onCleanup(() => window.removeEventListener("fixtureWakeup", wakeup))
  if (location.search.includes("compact-layout")) {
    const append = () => {
      const part = parts["continuation-30"]!.at(0)!
      if (part.type === "text") part.text += `\n${"Additional summary detail. ".repeat(500)}`
      refresh((value) => value + 1)
    }
    window.addEventListener("fixtureCompaction", append)
    onCleanup(() => window.removeEventListener("fixtureCompaction", append))
  }
  const session = {
    ...mockSessionValue({ id: sid, status: "busy" }),
    messages: () => {
      revision()
      return [...messages]
    },
    visibleMessages: () => messages,
    contextUsage: () => ({ tokens: 25533, percentage: 13 }),
    status: () => (working ? work().type : location.search.includes("composer") ? "idle" : "busy"),
    submitting: () => working && work().submitting,
    statusText: () => (working ? work().label : "Thinking"),
    searchSince: () => work().since,
    abort: () => getVSCodeAPI().postMessage({ type: "abort", sessionID: sid, scope: "session" }),
    busyTiming: () => timing,
    compact: () => document.body.setAttribute("data-compacted", "true"),
    sessions: () => [
      { id: sid, title: "Active session" },
      { id: "other-session", title: "Other session" },
    ],
    activityFor: (id: string) => (location.search.includes("tabs-busy") && id === "other-session" ? "busy" : "idle"),
    isSubmitting: () => false,
    userMessages: () => messages.filter((message) => message.role === "user"),
    statusInfo: () => {
      if (!working) return { type: "busy" as const }
      const type = work().type
      if (type === "retry") return { type, attempt: 1, message: work().label, next: work().next }
      if (type === "offline") return { type, message: work().label }
      return { type }
    },
    getParts: (message: string | Message) => {
      revision()
      const id = typeof message === "string" ? message : message.id
      return (parts[id] ?? []).map((part) => ({ ...part }))
    },
    resubmitMessage: async () => true,
    ...(fork && {
      currentSessionID: selected,
      selectSession: setSelected,
      clearCurrentSession: () => setSelected(undefined),
    }),
  }
  if (fork) {
    return (
      <StoryProviders data={{ ...defaultMockData, message: { [sid]: messages }, part: parts }} noPadding config={{}}>
        <SessionContext.Provider value={session as unknown as SessionContextValue}>
          <LocalTabsProvider>
            <ForkChat />
          </LocalTabsProvider>
        </SessionContext.Provider>
      </StoryProviders>
    )
  }
  if (location.search.includes("retry"))
    return (
      <StoryProviders noPadding config={{}}>
        <SessionContext.Provider value={session as unknown as SessionContextValue}>
          <WorkingIndicator />
        </SessionContext.Provider>
      </StoryProviders>
    )
  return (
    <StoryProviders data={{ ...defaultMockData, message: { [sid]: messages }, part: parts }} noPadding config={{}}>
      <SessionContext.Provider value={session as unknown as SessionContextValue}>
        <button
          data-testid="refresh-parts"
          onClick={() => refresh((value) => value + 1)}
          style={{ position: "fixed", right: "20px", bottom: "20px", "z-index": 20 }}
        >
          Refresh parts
        </button>
        <Show when={location.search.includes("updates")}>
          <button
            data-testid="finish-todos"
            onClick={() => {
              const part = parts["assistant-30"]?.find((part) => part.type === "tool" && part.tool === "todowrite")
              if (part?.type !== "tool" || part.state.status !== "completed") return
              const items = part.state.metadata?.todos
              if (!Array.isArray(items)) return
              const id = location.search.includes("internal") ? "continuation-30" : "assistant-30"
              parts[id] = [
                ...(parts[id] ?? []),
                {
                  ...part,
                  id: "todo-final",
                  messageID: id,
                  state: {
                    ...part.state,
                    metadata: { todos: items.map((item) => ({ ...item, status: "completed" })) },
                  },
                },
              ]
              refresh((value) => value + 1)
            }}
            style={{ position: "fixed", right: "20px", bottom: "60px", "z-index": 20 }}
          >
            Finish todos
          </button>
        </Show>
        <div class="chat-view" style={{ height: "100vh" }}>
          <Show when={location.search.includes("disclosure")}>
            <TaskHeader />
          </Show>
          <Show
            when={location.search.includes("composer")}
            fallback={<MessageList blocked={working && work().blocked} />}
          >
            <TaskHeader />
            <SessionChanges
              files={[{ file: "example.txt", additions: 1, deletions: 0 }]}
              onAccept={() => {}}
              onReject={() => {}}
              onKeepAll={() => {}}
              onUndoAll={() => {}}
              onReview={() => {}}
              onRetry={() => {}}
            />
            <Show when={location.search.includes("tabs")} fallback={<Composer />}>
              <LocalTabsProvider>
                <SessionTabStrip
                  onMoveToWorktree={(id) => {
                    document.body.dataset.moved = id
                  }}
                />
                <Composer />
              </LocalTabsProvider>
            </Show>
          </Show>
          <Show when={location.search.includes("compact-layout")}>
            <Composer />
          </Show>
        </div>
      </SessionContext.Provider>
    </StoryProviders>
  )
}

function ForkChat() {
  const tabs = useLocalTabs()
  const vscode = useVSCode()
  const forks = useForkProgress()
  onCleanup(
    vscode.onMessage((message) => {
      if (message.type === "sessionForked") {
        tabs?.openAfter(message.forkedFromID ?? sid, message.sessionID)
        document.body.dataset.openedFork = tabs?.active()
      }
    }),
  )
  return (
    <>
      <Toast.Region />
      <ChatView
        onForkResponse={(sessionId, throughMessageId) => {
          const requestId = forks.start(sessionId)
          vscode.postMessage({ type: "forkSession", sessionId, throughMessageId, requestId })
        }}
        onForkDraft={
          location.search.includes("fork-host")
            ? (draft, requestId) => vscode.postMessage({ type: "openPromptFork", draft, requestId })
            : undefined
        }
      />
    </>
  )
}

function Composer() {
  const [usage, setUsage] = createSignal(false)
  return (
    <PromptInput
      contextUsage={usage()}
      onContextUsage={() => setUsage((value) => !value)}
      contextUsagePanel={<ContextUsagePanel onClose={() => setUsage(false)} />}
    />
  )
}
render(() => <App />, document.body)
post({ type: "connectionState", state: "connected" })
