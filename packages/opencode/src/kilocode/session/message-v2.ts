import type { MessageV2 } from "@/session/message-v2"
import type { MessageID } from "@/session/schema"
import { KiloSessionMessageOrder } from "./message-order"

/** Inclusive cutoff for a newest-first scan, carried across page boundaries. */
export function boundary() {
  const completed = new Set<MessageID>()
  let retain: MessageID | undefined
  function reached(msg: MessageV2.WithParts) {
    if (retain) return msg.info.id === retain
    if (KiloSessionMessageOrder.completedSummary(msg.info)) completed.add(msg.info.parentID)
    if (msg.info.role !== "user" || !completed.has(msg.info.id)) return false
    const part = msg.parts.find((item) => item.type === "compaction")
    if (!part) return false
    retain = part.tail_start_id
    return !retain || msg.info.id === retain
  }
  return { completed, reached }
}
