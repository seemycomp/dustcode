import { createSignal } from "solid-js"
import type { ExtensionMessage } from "../types/messages"

type Wakeup = { pending: number; since: number }
const [wakeups, setWakeups] = createSignal<Record<string, Wakeup>>({})

export { wakeups }

export function scheduledSince(id: string | undefined) {
  return id ? wakeups()[id]?.since : undefined
}

function remove(map: Record<string, Wakeup>, sessionID: string) {
  if (map[sessionID] === undefined) return map
  const next = { ...map }
  delete next[sessionID]
  return next
}

export function handleWakeupMessage(message: ExtensionMessage): boolean {
  if (message.type === "sessionDeleted") {
    setWakeups((prev) => remove(prev, message.sessionID))
    return false
  }
  if (message.type !== "sessionWakeup") return false
  setWakeups((prev) => {
    if (message.pending <= 0) return remove(prev, message.sessionID)
    const prior = prev[message.sessionID]
    if (prior?.pending === message.pending) return prev
    return { ...prev, [message.sessionID]: { pending: message.pending, since: prior?.since ?? Date.now() } }
  })
  return true
}
