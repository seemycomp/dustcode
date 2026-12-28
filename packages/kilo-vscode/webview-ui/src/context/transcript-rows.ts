import type { Message, Part } from "../types/messages"
import { visibleParts, type MessageTurn, type RevertBoundary } from "./session-queue"
import { hasCompaction } from "./session-compaction"

interface TranscriptMeta {
  turn: string
  partial: boolean
  queued: boolean
  live: boolean
}

export interface TranscriptUserRow extends TranscriptMeta {
  type: "user"
  key: string
  message: Message
  parts: Part[]
  interrupted: boolean
  answered: boolean
}

/**
 * Wall-clock finish time and duration for a completed turn, shown as the
 * turn's chat-line timestamp.
 */
export interface TurnTiming {
  completedAt: number
  durationMs?: number
}

export interface TranscriptAssistantRow extends TranscriptMeta {
  type: "assistant"
  key: string
  message: Message
  parts: Part[]
  copy?: string
  timing?: TurnTiming
  process?: boolean
  compaction?: "running" | "completed" | "failed" | "interrupted" | "unconfirmed"
}

export interface TranscriptWorkRow extends TranscriptMeta {
  type: "work"
  key: string
  message: Message
  timing: TurnTiming
}

export interface TranscriptDiffRow extends TranscriptMeta {
  type: "diff"
  key: string
  message: Message
  diffs: unknown[]
}

export interface TranscriptErrorRow extends TranscriptMeta {
  type: "error"
  key: string
  message: Message
  error: NonNullable<Message["error"]>
}

export type TranscriptRow =
  | TranscriptUserRow
  | TranscriptAssistantRow
  | TranscriptDiffRow
  | TranscriptErrorRow
  | TranscriptWorkRow

export interface TranscriptOptions {
  size?: number
  queued?: ReadonlySet<string>
  live?: ReadonlySet<string>
  hidden?: (id: string) => boolean
  revert?: RevertBoundary
}

export interface TranscriptPartition {
  virtual: TranscriptRow[]
  direct: TranscriptRow[]
  queued: TranscriptRow[]
}

export interface TranscriptHold {
  sid: string
  turn: string
}

export function retainTurn(
  prev: TranscriptHold | undefined,
  sid: string | undefined,
  turn: string | undefined,
  paused: boolean,
) {
  if (!sid) return undefined
  if (!turn || paused) return prev?.sid === sid ? prev : turn ? { sid, turn } : undefined
  if (prev?.sid === sid && prev.turn === turn) return prev
  return { sid, turn }
}

function same<T>(a: T[], b: T[]) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function meta(a: TranscriptRow, b: TranscriptRow) {
  return a.turn === b.turn && a.partial === b.partial && a.queued === b.queued && a.live === b.live
}

function sameTiming(a?: TurnTiming, b?: TurnTiming) {
  return a?.completedAt === b?.completedAt && a?.durationMs === b?.durationMs
}

function sameAssistant(a: TranscriptAssistantRow, b: TranscriptAssistantRow) {
  return (
    a.message === b.message &&
    same(a.parts, b.parts) &&
    a.copy === b.copy &&
    a.process === b.process &&
    a.compaction === b.compaction &&
    sameTiming(a.timing, b.timing)
  )
}

function equal(a: TranscriptRow, b: TranscriptRow) {
  if (a.type !== b.type || !meta(a, b)) return false
  if (a.type === "user" && b.type === "user") {
    return (
      a.message === b.message && same(a.parts, b.parts) && a.interrupted === b.interrupted && a.answered === b.answered
    )
  }
  if (a.type === "assistant" && b.type === "assistant") {
    return sameAssistant(a, b)
  }
  if (a.type === "work" && b.type === "work") return a.message === b.message && sameTiming(a.timing, b.timing)
  if (a.type === "diff" && b.type === "diff") {
    return a.message === b.message && same(a.diffs, b.diffs)
  }
  if (a.type === "error" && b.type === "error") {
    return a.message === b.message && a.error === b.error
  }
  return false
}

function diffs(msg: Message) {
  if (!msg.summary || typeof msg.summary === "boolean") return []
  return msg.summary.diffs ?? []
}

/**
 * Finish time and duration for a settled turn, derived the same way as the
 * TUI session view: the last assistant message's completion time minus the
 * user prompt's creation time. Mirrors the TUI's finish guard, because
 * `time.completed` is also set on `tool-calls` steps, and skips partial
 * (not-yet-parented) turns whose synthetic user message reuses an assistant
 * timestamp.
 */
function turnTiming(turn: MessageTurn, revert?: RevertBoundary, started?: number) {
  if (turn.partial) return undefined
  if (turn.assistant.some((msg) => revert?.partID && msg.id === revert.messageID)) return undefined
  const last = turn.assistant.at(-1)
  const settled = last?.finish && last.finish !== "tool-calls" && last.finish !== "unknown"
  const end = settled ? last.time?.completed : started
  if (typeof end !== "number") return undefined
  const start = turn.user.time?.created
  if (typeof start !== "number") return { completedAt: end }
  return { completedAt: end, durationMs: Math.max(0, end - start) }
}

/**
 * Attach turn timing to the row whose action row carries the copy button,
 * because that is where it renders rather than on the turn's last row: the
 * copy part can sit in an earlier chunk, and a tool-only or empty trailing
 * message has no action row at all. Only the current turn's assistant rows are
 * scanned, and the lookup is skipped when there is no timing to show, so the
 * per-part streaming path stays cheap.
 */
function attachTiming(rows: TranscriptAssistantRow[], copied: string | undefined, timing: TurnTiming | undefined) {
  if (!timing || !copied) return
  const owner = rows.find((row) => row.parts.some((part) => part.id === copied))
  if (owner) owner.timing = timing
}

function compactionGroup(turn: MessageTurn, user: Part[], parts: (id: string) => Part[]) {
  if (!hasCompaction(user)) return undefined
  const msgs = turn.assistant.filter((msg) => msg.summary === true)
  const group = msgs.length > 0 ? msgs : turn.assistant
  return {
    message: group.at(-1) ?? turn.user,
    parts: group.flatMap((msg) => parts(msg.id)),
    messages: group,
  }
}

function compaction(msg: Message, live: boolean, terminal: boolean): NonNullable<TranscriptAssistantRow["compaction"]> {
  if (!terminal) return "unconfirmed"
  if (msg.summary === true) {
    if (msg.error?.name === "MessageAbortedError") return "interrupted"
    if (msg.error || msg.finish === "error") return "failed"
    if (msg.time?.completed != null && msg.finish) return msg.finish === "length" ? "failed" : "completed"
  }
  return live ? "running" : "unconfirmed"
}

function finalAnswer(part: Part) {
  if (part.type !== "text" || part.synthetic || !part.text.trim()) return false
  const metadata = part.metadata
  if (!metadata || typeof metadata !== "object") return false
  if (metadata.phase === "final_answer") return true
  return Object.values(metadata).some(
    (value) =>
      value && typeof value === "object" && !Array.isArray(value) && "phase" in value && value.phase === "final_answer",
  )
}

function continuation(turn: MessageTurn, next: Part[], parts: (id: string) => Part[]) {
  const auto = (parts: Part[]) => parts.some((part) => part.type === "compaction" && part.auto)
  const last = turn.assistant.at(-1)
  if (last?.error) return false
  if (userContent(next)) return false
  const internal = next.find((part) => part.type === "text" && part.synthetic === true)
  if (auto(parts(turn.user.id))) {
    return internal?.type === "text" && internal.metadata?.background !== true
  }
  if (!auto(next) && (!internal || !last)) return false
  if (!last?.finish || last.finish === "tool-calls" || last.finish === "unknown") return true
  // Some providers mark a step that hands off to tools as "stop".
  return (
    last.finish === "stop" &&
    parts(last.id).findLast(
      (part) => part.type === "tool" || (part.type === "text" && !part.synthetic && part.text.trim()),
    )?.type === "tool"
  )
}

// A visible prompt can span several backend turns when the agent resumes by itself.
function* workTurns(turns: MessageTurn[], parts: (id: string) => Part[], queued?: ReadonlySet<string>) {
  let group: MessageTurn[] = []
  for (const turn of turns) {
    const prev = group.at(-1)
    if (
      prev &&
      !prev.partial &&
      !turn.partial &&
      prev.user.sessionID === turn.user.sessionID &&
      !queued?.has(prev.id) &&
      !queued?.has(turn.id) &&
      continuation(prev, parts(turn.user.id), parts)
    ) {
      group.push(turn)
      continue
    }
    if (group.length) yield group
    group = [turn]
  }
  if (group.length) yield group
}

export function userContent(parts: Part[]) {
  const text = parts.find((part) => part.type === "text" && (!part.synthetic || part.metadata?.wakeup === true))
  if (text?.type === "text" && text.text.trim()) return true
  return parts.some(
    (part) => part.type === "file" && (part.mime.startsWith("image/") || part.mime === "application/pdf"),
  )
}

function copy(messages: Message[], getParts: (id: string) => Part[], live: boolean) {
  // While the session streams, the last non-empty text part changes at every
  // part boundary and the copy/feedback row would hop between parts (mount/
  // unmount churn next to the streamed text). Anchor it only once idle.
  if (live) return undefined
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const parts = getParts(messages[i]!.id)
    for (let j = parts.length - 1; j >= 0; j -= 1) {
      const part = parts[j]
      if (part?.type !== "text" || part.synthetic || !part.text.trim()) continue
      return part.id
    }
  }
  return undefined
}

function finalizing(turn: MessageTurn, parts: (id: string) => Part[], live: boolean) {
  if (!live) return undefined
  const last = turn.assistant.at(-1)
  if (!last) return undefined
  const visible = parts(last.id)
  const content = visible.slice(visible.findLastIndex((part) => part.type === "tool" || part.type === "reasoning") + 1)
  const end = content.findLast((part) => part.type === "text" && !part.synthetic && part.text.trim())
  if (!end || !finalAnswer(end)) return undefined
  return { start: content.find(finalAnswer)!, end }
}

function conclusion(
  turn: MessageTurn,
  parts: (id: string) => Part[],
  copied: string | undefined,
  timing: TurnTiming | undefined,
  live: boolean,
  explicit?: Part,
  compacted?: boolean,
) {
  if (live || !timing || !copied) return undefined
  const index = turn.assistant.findIndex((msg) => parts(msg.id).some((part) => part.id === copied))
  const msg = turn.assistant.at(index)
  if (!msg) return undefined
  const visible = parts(msg.id)
  const end = visible.findIndex((part) => part.id === copied)
  const boundary = visible.slice(0, end).findLastIndex((part) => part.type === "tool" || part.type === "reasoning") + 1
  const content = visible.slice(boundary, end + 1)
  const start =
    explicit ??
    content.find(finalAnswer) ??
    content.find((part) => part.type === "text" && !part.synthetic && part.text.trim())
  if (!start) return undefined
  const renderable = (part: Part) => {
    if (part.type === "tool") {
      return !(
        part.tool === "todowrite" &&
        part.state.status === "completed" &&
        Array.isArray(part.state.metadata?.todos ?? part.state.input.todos)
      )
    }
    if (part.type === "reasoning") return !!part.text.replace("[REDACTED]", "").trim()
    return part.type === "text" && !part.synthetic && !!part.text.trim()
  }
  const prefix = visible.indexOf(start)
  const work =
    compacted ||
    turn.assistant.some((msg, i) =>
      i === index
        ? visible.some((part, j) => (j < prefix || j > end) && renderable(part))
        : parts(msg.id).some(renderable),
    )
  return work ? start.id : undefined
}

function chunks(parts: Part[], size: number, final: string | undefined, copied: string | undefined) {
  const boundary = final === undefined ? -1 : parts.findIndex((part) => part.id === final)
  const finish = boundary < 0 ? -1 : parts.findIndex((part) => part.id === copied) + 1
  const result: Part[][] = []
  for (let start = 0; start < parts.length; ) {
    const limit = boundary > start ? boundary : finish > start ? finish : parts.length
    const end = Math.min(start + size, limit)
    result.push(parts.slice(start, end))
    start = end
  }
  return result
}

export function disclosure(row: TranscriptRow) {
  return `${row.message.sessionID}:${row.turn}`
}

export function disclosedRows(rows: TranscriptRow[], expanded: ReadonlySet<string>) {
  return rows.filter((row) => row.type !== "assistant" || !row.process || expanded.has(disclosure(row)))
}

// eslint-disable-next-line complexity
export function transcriptRows(
  turns: MessageTurn[],
  getParts: (id: string) => Part[],
  opts: TranscriptOptions = {},
  prev: TranscriptRow[] = [],
): TranscriptRow[] {
  const size = Math.max(1, Math.floor(opts.size ?? 8))
  const rows: TranscriptRow[] = []
  const parts = (id: string) => visibleParts(id, getParts(id), opts.revert)
  const terminal = (msg: Message) => !(opts.revert?.partID && msg.id === opts.revert.messageID)

  for (const group of workTurns(turns, parts, opts.queued)) {
    const first = group[0]!
    const entries = group.flatMap((source) => {
      const card = compactionGroup(source, parts(source.user.id), parts)
      const messages = source.assistant.filter((msg) => !card?.messages.includes(msg))
      return [
        ...(card ? [{ source, message: card.message, card }] : []),
        ...messages.map((message) => ({ source, message, card: undefined })),
      ]
    })
    const turn = { ...first, assistant: entries.filter((entry) => !entry.card).map((entry) => entry.message) }
    const meta = {
      turn: turn.id,
      partial: turn.partial === true,
      queued: opts.queued?.has(turn.id) === true,
      live: group.some((turn) => opts.live?.has(turn.id)),
    }
    const complete = group.every((turn) => turn.assistant.every((msg) => terminal(msg) && !msg.error))
    const reply = entries.at(-1)
    const answering = reply && reply.source === group.at(-1) && !reply.card
    const copied = copy(turn.assistant, parts, meta.live)
    // Explicit final-answer metadata lets us fold tools before generation ends,
    // without mistaking streamed progress text for the conclusion.
    const streamed = finalizing(turn, parts, meta.live && !!answering)
    const anchor = copied ?? streamed?.end.id
    const timing = answering
      ? turnTiming(
          turn,
          opts.revert,
          streamed?.start.type === "text"
            ? (streamed.start.time?.start ?? reply.message.time?.created ?? turn.user.time?.created)
            : undefined,
        )
      : undefined
    const final = complete
      ? conclusion(
          turn,
          parts,
          anchor,
          timing,
          meta.live && !streamed,
          streamed?.start,
          entries.some((entry) => entry.card),
        )
      : undefined
    const user = turn.partial ? [] : parts(turn.user.id)

    if (!turn.partial && userContent(user)) {
      rows.push({
        ...meta,
        type: "user",
        key: `${turn.id}:user`,
        message: turn.user,
        parts: user,
        interrupted: group.some((turn) =>
          turn.assistant.some((msg) => terminal(msg) && msg.error?.name === "MessageAbortedError"),
        ),
        answered: entries.length > 0,
      })
    }

    if (final) rows.push({ ...meta, type: "work", key: `${turn.id}:work`, message: turn.user, timing: timing! })
    let process = !!final
    const assistant: TranscriptAssistantRow[] = []
    for (const { source, message: msg, card } of entries) {
      if (card) {
        assistant.push({
          ...meta,
          type: "assistant",
          key: `${source.id}:compaction`,
          message: card.message,
          parts: card.parts,
          process: !!final,
          compaction: compaction(card.message, opts.live?.has(source.id) === true, terminal(card.message)),
        })
        continue
      }
      const visible = parts(msg.id)
      if (visible.length === 0) {
        assistant.push({
          ...meta,
          type: "assistant",
          key: `${source.id}:assistant:${msg.id}:empty`,
          message: msg,
          parts: visible,
          copy: copied,
          process,
        })
        continue
      }
      for (const chunk of chunks(visible, size, final, anchor)) {
        if (chunk.at(0)!.id === final) process = false
        const row: TranscriptAssistantRow = {
          ...meta,
          type: "assistant",
          key: `${source.id}:assistant:${msg.id}:${chunk.at(0)!.id}`,
          message: msg,
          parts: chunk,
          copy: copied,
          process,
        }
        assistant.push(row)
        if (chunk.some((part) => part.id === anchor)) process = !!final
      }
    }

    attachTiming(assistant, copied, timing)
    rows.push(...assistant.filter((row) => row.process), ...assistant.filter((row) => !row.process))

    for (const source of group) {
      const changes = diffs(source.user)
      if (changes.length > 0) {
        rows.push({ ...meta, type: "diff", key: `${source.id}:diff`, message: source.user, diffs: changes })
      }
    }

    const failed = group
      .flatMap((turn) => turn.assistant)
      .find(
        (msg) =>
          terminal(msg) && msg.error && msg.error.name !== "MessageAbortedError" && opts.hidden?.(msg.id) !== true,
      )
    if (failed?.error) {
      rows.push({ ...meta, type: "error", key: `${turn.id}:error:${failed.id}`, message: failed, error: failed.error })
    }
  }

  if (prev.length === 0) return rows
  const prior = new Map(prev.map((row) => [row.key, row]))
  return rows.map((row) => {
    const old = prior.get(row.key)
    return old && equal(old, row) ? old : row
  })
}

export function partitionRows(rows: TranscriptRow[], direct: ReadonlySet<string> = new Set()): TranscriptPartition {
  const queued = rows.filter((row) => row.queued)
  const visible = rows.filter((row) => !row.queued)
  const turn = visible.at(-1)?.turn
  // Only the latest visible turn can render directly.
  if (!turn || !direct.has(turn)) return { virtual: visible, direct: [], queued }

  // The selected turn has no renderable assistant row.
  if (!visible.some((row) => row.turn === turn && row.type === "assistant")) {
    return { virtual: visible, direct: [], queued }
  }

  // The whole live turn renders directly. Handing each finished step to the
  // virtualizer mid-turn mounted those rows at the 260px estimate while their
  // real height (a collapsed tool row is ~28px) was only known once measured;
  // the correction fought the bottom pin and rows near the range edge blinked
  // in and out of the DOM. One handoff happens when the next turn starts.
  const boundary = visible.findIndex((row) => row.turn === turn)

  return {
    virtual: visible.slice(0, boundary),
    direct: visible.slice(boundary),
    queued,
  }
}
