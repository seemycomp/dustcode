import assert from "node:assert/strict"
import type { AssistantMessage, Part, ToolPart } from "@kilocode/sdk/v2"
import { Window } from "happy-dom"

const window = new Window()
Object.assign(globalThis, { window, document: window.document, Node: window.Node, CustomEvent: window.CustomEvent })
const { isRenderable } = await import("../../webview-ui/src/utils/transcript-parts")

const message: AssistantMessage = {
  id: "message-1",
  sessionID: "session-1",
  role: "assistant",
  time: { created: 1, completed: 2 },
  parentID: "prompt",
  modelID: "test",
  providerID: "test",
  agent: "code",
  mode: "code",
  path: { cwd: "/test", root: "/test" },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
}
const owner = { sessionID: message.sessionID, messageID: message.id }
const time = { start: 1, end: 2 }
const tool = (id: string, tool: string, state: ToolPart["state"]): ToolPart => ({
  ...owner,
  id,
  type: "tool",
  callID: id,
  tool,
  state,
})
const parts: Part[] = [
  { ...owner, id: "step-finish", type: "step-finish", reason: "stop", cost: 0, tokens: message.tokens },
  { ...owner, id: "empty-text", type: "text", text: "   " },
  { ...owner, id: "synthetic-text", type: "text", text: "Synthetic", synthetic: true },
  { ...owner, id: "visible-text", type: "text", text: "Visible transcript text" },
  { ...owner, id: "redacted-reasoning", type: "reasoning", text: "[REDACTED]", time },
  { ...owner, id: "visible-reasoning", type: "reasoning", text: "Inspect the implementation", time },
  tool("todo-pending", "todowrite", { status: "pending", input: {}, raw: "" }),
  tool("todo-completed", "todowrite", {
    status: "completed",
    input: {},
    output: "done",
    title: "Updated todos",
    metadata: {},
    time,
  }),
  tool("read-running", "read", { status: "running", input: {}, time }),
  tool("memory-running", "kilo_memory_recall", { status: "running", input: {}, time }),
  tool("memory-completed", "kilo_memory_recall", {
    status: "completed",
    input: {},
    output: "memory",
    title: "Memory recalled",
    metadata: {},
    time,
  }),
]
assert.deepEqual(
  parts.filter((part) => isRenderable(part, message)).map((part) => part.id),
  ["visible-text", "visible-reasoning", "todo-completed", "read-running", "memory-running", "memory-completed"],
)
await window.happyDOM.close()
