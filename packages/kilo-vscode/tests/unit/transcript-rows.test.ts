import { describe, expect, it } from "bun:test"
import { messageTurns } from "../../webview-ui/src/context/session-queue"
import { disclosedRows, partitionRows, retainTurn, transcriptRows } from "../../webview-ui/src/context/transcript-rows"
import type { Message, Part } from "../../webview-ui/src/types/messages"

const base = {
  sessionID: "session",
  createdAt: "2026-01-01T00:00:00.000Z",
  time: { created: 1 },
}

const user = (id: string, opts: Partial<Message> = {}): Message => ({ ...base, id, role: "user", ...opts })
const assistant = (id: string, parentID: string, opts: Partial<Message> = {}): Message => ({
  ...base,
  id,
  parentID,
  role: "assistant",
  ...opts,
})
const part = (id: string, messageID: string): Part => ({ id, messageID, type: "text", text: id })
const tool = (id: string, messageID: string): Part => ({
  id,
  messageID,
  type: "tool",
  callID: id,
  tool: "bash",
  state: { status: "completed", input: {}, output: "" },
})
const lookup = (values: Record<string, Part[]>) => (id: string) => values[id] ?? []

describe("transcriptRows", () => {
  it("keeps a compaction response in one stable row from empty through completion", () => {
    const marker: Part = { id: "compact", messageID: "u1", type: "compaction", auto: true }
    const msg = assistant("a1", "u1", { summary: true })
    const turns = messageTurns([user("u1"), msg])
    const initial = transcriptRows(turns, lookup({ u1: [marker] }), { live: new Set(["u1"]) })
    const content = Array.from({ length: 20 }, (_, i) => part(`summary-${i}`, "a1"))
    const streamed = transcriptRows(
      turns,
      lookup({ u1: [marker], a1: content }),
      { size: 2, live: new Set(["u1"]) },
      initial,
    )
    expect(initial).toMatchObject([{ compaction: "running" }])
    expect(streamed).toHaveLength(1)
    expect(streamed[0]).toMatchObject({
      key: initial[0]!.key,
      type: "assistant",
      compaction: "running",
      parts: content,
    })
    const summary = { ...msg, finish: "stop", time: { created: 1, completed: 20 } }
    const continuing = transcriptRows(
      messageTurns([user("u1"), summary, assistant("a2", "u1")]),
      lookup({ u1: [marker], a1: content, a2: [part("resumed", "a2")] }),
      { live: new Set(["u1"]) },
      streamed,
    )
    expect(continuing[0]).toMatchObject({ key: initial[0]!.key, compaction: "completed", live: true })
    const complete = transcriptRows(
      messageTurns([user("u1"), summary, assistant("a2", "u1")]),
      lookup({ u1: [marker], a1: content, a2: [part("resumed", "a2")] }),
    )
    expect(complete[0]).toMatchObject({ key: initial[0]!.key, compaction: "completed", live: false })
    expect(complete.filter((row) => row.type === "assistant" && row.message.id === "a2")).toHaveLength(1)
    expect(complete.find((row) => row.type === "assistant" && row.message.id === "a2")).not.toHaveProperty("compaction")
  })

  it.each([
    { opts: { finish: "stop" }, status: "running", live: true },
    { opts: { finish: "stop" }, status: "unconfirmed", live: false },
    { opts: { finish: "length", time: { created: 1, completed: 2 } }, status: "failed", live: false },
    { opts: { error: { name: "ProviderError" } }, status: "failed", live: false },
    { opts: { error: { name: "MessageAbortedError" } }, status: "interrupted", live: false },
  ])("reports $status for the compaction summary", ({ opts, status, live }) => {
    const marker: Part = { id: "compact", messageID: "u1", type: "compaction", auto: false }
    const turns = messageTurns([user("u1"), assistant("a1", "u1", { summary: true, ...opts })])
    const rows = transcriptRows(turns, lookup({ u1: [marker] }), { live: new Set(live ? ["u1"] : []) })
    expect(rows[0]).toMatchObject({ compaction: status })
  })

  it("keeps trailing tools inside work and all final text outside, across messages and chunks", () => {
    const turns = messageTurns([
      user("u1"),
      assistant("a1", "u1"),
      assistant("a2", "u1", { finish: "stop", time: { created: 2, completed: 10 } }),
    ])
    for (const size of [1, 8]) {
      const rows = transcriptRows(
        turns,
        lookup({
          a1: [tool("before", "a1"), part("answer1", "a1"), part("answer2", "a1"), tool("after", "a1")],
          a2: [tool("last", "a2")],
        }),
        { size },
      )
      expect(
        disclosedRows(rows, new Set()).flatMap((row) =>
          row.type === "assistant" ? row.parts.map((part) => part.id) : [],
        ),
      ).toEqual(["answer1", "answer2"])
      expect(
        rows
          .filter((row) => row.type === "assistant" && row.process)
          .flatMap((row) => row.parts.map((part) => part.id)),
      ).toEqual(["before", "after", "last"])
    }
  })

  it("leaves partially reverted work visible without promoting commentary to a final answer", () => {
    const u1 = user("message_1")
    const a1 = assistant("message_2", "message_1", { finish: "stop", time: { created: 2, completed: 10 } })
    const revert = { messageID: "message_2", partID: "next" }
    const rows = transcriptRows(
      messageTurns([u1, a1], revert),
      lookup({
        message_2: [
          tool("first", "message_2"),
          part("commentary", "message_2"),
          tool("next", "message_2"),
          part("final", "message_2"),
        ],
      }),
      { revert },
    )
    expect(rows.some((row) => row.type === "work")).toBe(false)
    expect(disclosedRows(rows, new Set())).toEqual(rows)
  })

  it("does not create a work disclosure for reasoning hidden by the renderer", () => {
    const turns = messageTurns([
      user("u1"),
      assistant("a1", "u1", { finish: "stop", time: { created: 2, completed: 10 } }),
    ])
    const rows = transcriptRows(
      turns,
      lookup({
        a1: [{ id: "redacted", messageID: "a1", type: "reasoning", text: "[REDACTED]" }, part("answer", "a1")],
      }),
    )
    expect(rows.some((row) => row.type === "work")).toBe(false)
  })

  it("does not create an empty work disclosure for todos summarized on the user prompt", () => {
    const turns = messageTurns([
      user("u1"),
      assistant("a1", "u1", { finish: "stop", time: { created: 2, completed: 10 } }),
    ])
    const rows = transcriptRows(
      turns,
      lookup({
        a1: [
          {
            ...tool("todos", "a1"),
            tool: "todowrite",
            state: { status: "completed", input: { todos: [] }, output: "" },
          },
          part("answer", "a1"),
        ],
      }),
    )
    expect(rows.some((row) => row.type === "work")).toBe(false)
  })

  it("groups completed work separately from the final answer, even within one chunk", () => {
    const turns = messageTurns([
      user("u1", { time: { created: 1_000 } }),
      assistant("a1", "u1", { finish: "stop", time: { created: 1_500, completed: 5_000 } }),
    ])
    const rows = transcriptRows(
      turns,
      lookup({ a1: [part("progress", "a1"), tool("edit", "a1"), part("answer", "a1")] }),
    )
    expect(rows.map((row) => row.type)).toEqual(["work", "assistant", "assistant"])
    expect(rows[0]).toMatchObject({ timing: { durationMs: 4_000 } })
    expect(rows[1]).toMatchObject({ process: true, parts: [{ id: "progress" }, { id: "edit" }] })
    expect(rows[2]).toMatchObject({ process: false, copy: "answer", parts: [{ id: "answer" }] })
    expect(disclosedRows(rows, new Set()).map((row) => row.type)).toEqual(["work", "assistant"])
    expect(disclosedRows(rows, new Set(["session:u1"]))).toEqual(rows)
    expect(disclosedRows(rows, new Set(["another-session:u1"]))).toHaveLength(2)
  })

  it("keeps all text in the final response outside the preceding work", () => {
    const turns = messageTurns([
      user("u1"),
      assistant("a1", "u1", { finish: "tool-calls" }),
      assistant("a2", "u1", { finish: "stop", time: { created: 2, completed: 10 } }),
    ])
    const rows = transcriptRows(
      turns,
      lookup({
        a1: [part("progress", "a1"), tool("edit", "a1")],
        a2: [part("answer1", "a2"), part("answer2", "a2")],
      }),
      { size: 1 },
    )
    expect(
      rows.filter((row) => row.type === "assistant" && !row.process).flatMap((row) => row.parts.map((part) => part.id)),
    ).toEqual(["answer1", "answer2"])
    expect(rows.filter((row) => row.type === "assistant" && row.process)).toHaveLength(2)
  })

  it("folds work across an automatic compaction and its internal continuation", () => {
    const messages = [
      user("u1", { time: { created: 1_000 } }),
      assistant("a1", "u1", { finish: "tool-calls", time: { created: 1_100, completed: 2_000 } }),
      user("compact"),
      assistant("summary", "compact", { summary: true, finish: "stop", time: { created: 2_100, completed: 3_000 } }),
      user("resume"),
      assistant("a2", "resume", { finish: "stop", time: { created: 3_100, completed: 5_000 } }),
    ]
    const parts = lookup({
      u1: [part("prompt", "u1")],
      a1: [tool("read", "a1"), part("progress", "a1"), tool("grep", "a1")],
      compact: [{ id: "marker", messageID: "compact", type: "compaction", auto: true }],
      summary: [part("context summary", "summary")],
      resume: [{ ...part("continuation", "resume"), synthetic: true, metadata: { compaction_continue: true } }],
      a2: [tool("shell", "a2"), part("answer", "a2")],
    })
    const turns = messageTurns(messages, undefined, (msg) => parts(msg.id))
    const rows = transcriptRows(turns, parts, { size: 1 })

    expect(disclosedRows(rows, new Set())).toMatchObject([
      { type: "user", turn: "u1" },
      { type: "work", turn: "u1", timing: { durationMs: 4_000 } },
      { type: "assistant", turn: "u1", copy: "answer", parts: [{ id: "answer" }] },
    ])
    expect(
      rows.filter((row) => row.type === "assistant" && row.process).flatMap((row) => row.parts.map((p) => p.id)),
    ).toEqual(["read", "progress", "grep", "context summary", "shell"])
    expect(disclosedRows(rows, new Set(["session:u1"]))).toEqual(rows)
  })

  it("does not merge a later background result into a turn that already answered", () => {
    const time = { created: 2, completed: 10 }
    const turns = messageTurns([
      user("u1"),
      assistant("a1", "u1", { finish: "stop", time }),
      user("result"),
      assistant("a2", "result", { finish: "stop", time }),
    ])
    const rows = transcriptRows(
      turns,
      lookup({
        u1: [part("prompt", "u1")],
        a1: [tool("start", "a1"), part("answer", "a1")],
        result: [{ ...part("result", "result"), synthetic: true, metadata: { background: true } }],
        a2: [tool("review", "a2"), part("follow-up", "a2")],
      }),
    )

    expect(disclosedRows(rows, new Set()).map((row) => [row.turn, row.type])).toEqual([
      ["u1", "user"],
      ["u1", "work"],
      ["u1", "assistant"],
      ["result", "work"],
      ["result", "assistant"],
    ])
  })

  it("collapses read and grep work as soon as an explicitly final answer starts streaming", () => {
    const turns = messageTurns([
      user("u1", { time: { created: 1_000 } }),
      assistant("a1", "u1", { finish: "tool-calls", time: { created: 1_100, completed: 4_000 } }),
      assistant("a2", "u1", { time: { created: 4_100 } }),
    ])
    const tools = Array.from({ length: 20 }, (_, i) => ({
      ...tool(`tool-${i}`, "a1"),
      tool: i % 2 ? "grep" : "read",
    }))
    const answer: Part = {
      ...part("answer", "a2"),
      time: { start: 5_000 },
      metadata: { openai: { phase: "final_answer" } },
    }
    const opts = { live: new Set(["u1"]), size: 2 }
    const rows = transcriptRows(turns, lookup({ a1: tools, a2: [answer] }), opts)
    expect(rows.find((row) => row.type === "work")).toMatchObject({ timing: { durationMs: 4_000 } })
    expect(disclosedRows(rows, new Set()).map((row) => row.type)).toEqual(["work", "assistant"])
    expect(rows.filter((row) => row.type === "assistant" && row.process).flatMap((row) => row.parts)).toEqual(tools)
    expect(rows.at(-1)).toMatchObject({ process: false, parts: [answer], copy: undefined })
    expect(rows.find((row) => row.type === "assistant" && !row.process)?.timing).toBeUndefined()
    const next = transcriptRows(
      turns,
      lookup({ a1: tools, a2: [{ ...answer, text: "More final answer text" }] }),
      opts,
      rows,
    )
    expect(next.find((row) => row.type === "work")).toBe(rows.find((row) => row.type === "work"))
    expect(disclosedRows(next, new Set(["session:u1"]))).toEqual(next)
  })

  it("groups a final answer from any provider namespace when its start time is absent", () => {
    const turns = messageTurns([
      user("u1", { time: { created: 1_000 } }),
      assistant("a1", "u1", { finish: "tool-calls", time: { created: 1_100, completed: 4_000 } }),
      assistant("a2", "u1", { time: { created: 4_100 } }),
    ])
    const answer: Part = {
      ...part("answer", "a2"),
      metadata: { gateway: { phase: "final_answer" } },
    }
    const rows = transcriptRows(turns, lookup({ a1: [tool("read", "a1")], a2: [answer] }), {
      live: new Set(["u1"]),
    })

    expect(rows.find((row) => row.type === "work")).toMatchObject({ timing: { durationMs: 3_100 } })
    expect(disclosedRows(rows, new Set()).map((row) => row.type)).toEqual(["work", "assistant"])
    expect(rows.at(-1)).toMatchObject({ process: false, parts: [answer] })
  })

  it("keeps streaming commentary visible and does not mistake it for a final answer", () => {
    const turns = messageTurns([user("u1"), assistant("a1", "u1")])
    for (const phase of ["commentary", undefined]) {
      const rows = transcriptRows(
        turns,
        lookup({
          a1: [tool("read", "a1"), { ...part("progress", "a1"), time: { start: 5 }, metadata: { openai: { phase } } }],
        }),
        { live: new Set(["u1"]) },
      )
      expect(rows.some((row) => row.type === "work")).toBe(false)
      expect(disclosedRows(rows, new Set())).toEqual(rows)
    }
  })

  it("keeps every final text part outside work and commentary both while streaming and after completion", () => {
    const answers: Part[] = ["first", "second"].map((id) => ({
      ...part(id, "a1"),
      time: { start: 10 },
      metadata: { openai: { phase: "final_answer" } },
    }))
    for (const live of [true, false]) {
      const turns = messageTurns([
        user("u1"),
        assistant("a1", "u1", live ? {} : { finish: "stop", time: { created: 2, completed: 20 } }),
      ])
      const rows = transcriptRows(turns, lookup({ a1: [tool("read", "a1"), part("commentary", "a1"), ...answers] }), {
        live: new Set(live ? ["u1"] : []),
        size: 1,
      })
      expect(disclosedRows(rows, new Set()).flatMap((row) => (row.type === "assistant" ? row.parts : []))).toEqual(
        answers,
      )
    }
  })

  it("does not collapse live, failed, interrupted, partial, or answer-only turns", () => {
    for (const opts of [{ live: new Set(["u1"]) }, {}, { partial: true }]) {
      for (const error of [undefined, { name: "ProviderError" }, { name: "MessageAbortedError" }]) {
        const msg = assistant("a1", "u1", { finish: "stop", error, time: { created: 2, completed: 10 } })
        const turns = messageTurns(opts.partial ? [msg] : [user("u1"), msg])
        const rows = transcriptRows(turns, lookup({ a1: [tool("edit", "a1"), part("answer", "a1")] }), opts)
        if (opts.live || opts.partial || error) expect(rows.some((row) => row.type === "work")).toBe(false)
      }
    }
    const rows = transcriptRows(
      messageTurns([user("u1"), assistant("a1", "u1", { finish: "stop", time: { created: 2, completed: 10 } })]),
      lookup({ a1: [part("answer", "a1")] }),
    )
    expect(rows.map((row) => row.type)).toEqual(["assistant"])
  })

  it("preserves turn order across user, bounded assistant, diff, and error rows", () => {
    const u1 = user("u1", { summary: { diffs: [{ file: "a.ts" }] } })
    const a1 = assistant("a1", "u1")
    const a2 = assistant("a2", "u1", { error: { name: "ProviderError" } })
    const u2 = user("u2")
    const a3 = assistant("a3", "u2")
    const parts = {
      u1: [part("up1", "u1")],
      u2: [part("up2", "u2")],
      a1: Array.from({ length: 10 }, (_, i) => part(`p${i}`, "a1")),
      a2: [part("p10", "a2")],
      a3: [part("p11", "a3")],
    }

    const rows = transcriptRows(messageTurns([u1, a1, a2, u2, a3]), lookup(parts))

    expect(rows.map((row) => `${row.turn}:${row.type}`)).toEqual([
      "u1:user",
      "u1:assistant",
      "u1:assistant",
      "u1:assistant",
      "u1:diff",
      "u1:error",
      "u2:user",
      "u2:assistant",
    ])
    expect(rows.filter((row) => row.type === "assistant").map((row) => row.parts.length)).toEqual([8, 2, 1, 1])
  })

  it("uses the configured bound and keeps an empty assistant renderable", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const a2 = assistant("a2", "u1")
    const rows = transcriptRows(
      messageTurns([u1, a1, a2]),
      lookup({ a1: Array.from({ length: 7 }, (_, i) => part(`p${i}`, "a1")) }),
      { size: 3 },
    )

    expect(rows.filter((row) => row.type === "assistant").map((row) => row.parts.length)).toEqual([3, 3, 1, 0])
  })

  it("omits synthetic users for partial turns and carries row metadata", () => {
    const a1 = assistant("a1", "u1")
    const rows = transcriptRows(messageTurns([a1]), lookup({ a1: [part("p1", "a1")] }), {
      queued: new Set(["u1"]),
      live: new Set(["u1"]),
    })

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ type: "assistant", turn: "u1", partial: true, queued: true, live: true })
  })

  it("omits user rows without visible content in every lifecycle state", () => {
    const cases: Part[][] = [
      [],
      [{ ...part("context", "u1"), synthetic: true }],
      [{ ...part("blank", "u1"), text: " \n\t" }],
      [{ id: "compact", messageID: "u1", type: "compaction", auto: true }],
      [{ id: "file", messageID: "u1", type: "file", mime: "text/plain", url: "data:,context" }],
    ]

    for (const opts of [{}, { live: new Set(["u1"]) }, { queued: new Set(["u1"]) }]) {
      for (const parts of cases) {
        const rows = transcriptRows(messageTurns([user("u1")]), lookup({ u1: parts }), opts)
        if (parts.some((part) => part.type === "compaction")) {
          expect(rows).toMatchObject([{ type: "assistant", compaction: opts.live ? "running" : "unconfirmed" }])
        } else {
          expect(rows).toEqual([])
        }
      }
    }
  })

  it("keeps scheduled wakeup notes visible even when their text is synthetic", () => {
    const parts: Part[] = [{ ...part("note", "u1"), synthetic: true, metadata: { wakeup: true } }]
    const rows = transcriptRows(messageTurns([user("u1")]), lookup({ u1: parts }))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ type: "user", parts })
  })

  for (const state of ["queued", "live", "completed"] as const) {
    it(`shows a ${state} message when its visible text arrives after metadata and context`, () => {
      const turns = messageTurns([user("u1")])
      const opts = state === "completed" ? {} : { [state]: new Set(["u1"]) }
      const parts: Record<string, Part[]> = {}
      const get = lookup(parts)
      const empty = transcriptRows(turns, get, opts)
      expect(empty).toEqual([])

      parts.u1 = [{ ...part("context", "u1"), synthetic: true }]
      const hidden = transcriptRows(turns, get, opts, empty)
      expect(hidden).toEqual([])

      parts.u1 = [...parts.u1, part("prompt", "u1")]
      const ready = transcriptRows(turns, get, opts, hidden)
      expect(ready).toHaveLength(1)
      expect(ready[0]).toMatchObject({ type: "user", key: "u1:user", queued: state === "queued", parts: parts.u1 })
      expect(turns[0]?.user.id).toBe("u1")
    })

    it(`keeps ${state} image and PDF attachments visible without prompt text`, () => {
      for (const mime of ["image/png", "application/pdf"]) {
        const parts: Part[] = [
          { ...part("context", "u1"), synthetic: true },
          { id: "file", messageID: "u1", type: "file", mime, url: "data:,attachment" },
        ]
        const opts = state === "completed" ? {} : { [state]: new Set(["u1"]) }
        const rows = transcriptRows(messageTurns([user("u1")]), lookup({ u1: parts }), opts)

        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({ type: "user", queued: state === "queued", parts })
      }
    })

    it(`preserves assistant, diff, and error rows when an internal ${state} user row is hidden`, () => {
      const u1 = user("u1", { summary: { diffs: [{ file: "a.ts" }] } })
      const a1 = assistant("a1", "u1", { error: { name: "ProviderError" } })
      const rows = transcriptRows(
        messageTurns([u1, a1]),
        lookup({ u1: [{ ...part("context", "u1"), synthetic: true }], a1: [part("reply", "a1")] }),
        state === "completed" ? {} : { [state]: new Set(["u1"]) },
      )

      expect(rows.map((row) => `${row.turn}:${row.type}`)).toEqual(["u1:assistant", "u1:diff", "u1:error"])
      expect(rows[0]?.message).toBe(a1)
    })
  }

  it("does not show a blank queued row when only a later text part has content", () => {
    const rows = transcriptRows(
      messageTurns([user("u1")]),
      lookup({ u1: [{ ...part("first", "u1"), text: "" }, part("later", "u1")] }),
      { queued: new Set(["u1"]) },
    )

    expect(rows).toEqual([])
  })

  it("places only the first visible non-abort error after diffs", () => {
    const u1 = user("u1", { summary: { diffs: [{ file: "a.ts" }] } })
    const a1 = assistant("a1", "u1", { error: { name: "MessageAbortedError" } })
    const a2 = assistant("a2", "u1", { error: { name: "HiddenError" } })
    const a3 = assistant("a3", "u1", { error: { name: "ShownError" } })
    const rows = transcriptRows(messageTurns([u1, a1, a2, a3]), lookup({}), { hidden: (id) => id === "a2" })

    expect(rows.slice(-2).map((row) => row.type)).toEqual(["diff", "error"])
    expect(rows.at(-1)).toMatchObject({ type: "error", message: a3, error: a3.error })
  })

  it("hides provider errors at and after an assistant part boundary", () => {
    const revert = { messageID: "message_2", partID: "part_2" }
    const u1 = user("message_1")
    const a1 = assistant("message_2", "message_1", { error: { name: "ProviderError" } })
    const a2 = assistant("message_3", "message_1", { error: { name: "ProviderError" } })
    const parts = {
      message_1: [part("prompt", "message_1")],
      message_2: [part("part_1", "message_2"), part("part_2", "message_2")],
    }
    const rows = transcriptRows(messageTurns([u1, a1, a2], revert), lookup(parts), { revert })

    expect(rows.map((row) => row.type)).toEqual(["user", "assistant"])
    expect(rows.filter((row) => row.type === "assistant").flatMap((row) => row.parts.map((item) => item.id))).toEqual([
      "part_1",
    ])
    expect(rows.some((row) => row.message.id === "message_3")).toBe(false)
  })

  it("keeps provider errors before an assistant part boundary", () => {
    const revert = { messageID: "message_3", partID: "part_2" }
    const u1 = user("message_1")
    const a1 = assistant("message_2", "message_1", { error: { name: "ProviderError" } })
    const a2 = assistant("message_3", "message_1")
    const parts = { message_3: [part("part_1", "message_3"), part("part_2", "message_3")] }
    const rows = transcriptRows(messageTurns([u1, a1, a2], revert), lookup(parts), { revert })

    expect(rows.at(-1)).toMatchObject({ type: "error", message: a1 })
  })

  it("keeps keys stable when older turns are prepended and parts are appended", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const parts = Array.from({ length: 8 }, (_, i) => part(`p${i}`, "a1"))
    const prompt = part("prompt", "u1")
    const current = transcriptRows(messageTurns([u1, a1]), lookup({ u1: [prompt], a1: parts }))
    const older = user("u0")
    const next = transcriptRows(
      messageTurns([older, u1, a1]),
      lookup({
        u0: [part("older", "u0")],
        u1: [prompt],
        a1: [...parts, part("p8", "a1")],
      }),
    )

    expect(next.find((row) => row.type === "user" && row.turn === "u1")?.key).toBe(current[0]?.key)
    expect(next.find((row) => row.type === "assistant" && row.parts[0]?.id === "p0")?.key).toBe(current[1]?.key)
  })

  it("reuses unchanged rows across prepend and append updates", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const u2 = user("u2")
    const p1 = part("p1", "a1")
    const parts = { u0: [part("up0", "u0")], u1: [part("up1", "u1")], u2: [part("up2", "u2")], a1: [p1] }
    const first = transcriptRows(messageTurns([u1, a1, u2]), lookup(parts))
    const u0 = user("u0")
    const a2 = assistant("a2", "u2")
    const second = transcriptRows(messageTurns([u0, u1, a1, u2, a2]), lookup(parts), {}, first)

    expect(second[1]).toBe(first[0])
    expect(second[2]).toBe(first[1])
    expect(second[3]).not.toBe(first[2])
    expect(second[4]).not.toBe(first[2])
  })

  it("selects the last real assistant text part as the copy target", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const a2 = assistant("a2", "u1")
    const synthetic: Part = { ...part("p2", "a2"), synthetic: true }
    const blank: Part = { ...part("p3", "a2"), text: " " }
    const rows = transcriptRows(messageTurns([u1, a1, a2]), lookup({ a1: [part("p1", "a1")], a2: [synthetic, blank] }))

    expect(rows.filter((row) => row.type === "assistant").map((row) => row.copy)).toEqual(["p1", "p1"])
  })

  it("keeps historical copy rows while hiding the live turn copy row", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const u2 = user("u2")
    const a2 = assistant("a2", "u2")
    const rows = transcriptRows(
      messageTurns([u1, a1, u2, a2]),
      lookup({ a1: [part("p1", "a1")], a2: [part("p2", "a2")] }),
      { live: new Set(["u2"]) },
    )

    expect(rows.filter((row) => row.type === "assistant").map((row) => ({ turn: row.turn, copy: row.copy }))).toEqual([
      { turn: "u1", copy: "p1" },
      { turn: "u2", copy: undefined },
    ])
  })

  it("keeps compaction replies ordered under the compacted turn and respects revert turns", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const u2 = user("u2", {
      parts: [{ id: "compact", messageID: "u2", type: "compaction", auto: false }],
    })
    const a2 = assistant("a2", "u1")
    const u3 = user("u3")
    const turns = messageTurns([u1, a1, u2, a2, u3], { messageID: "u3" })
    const rows = transcriptRows(turns, lookup({ u1: [part("prompt", "u1")], u2: u2.parts ?? [] }))

    expect(rows.map((row) => `${row.turn}:${row.message.id}`)).toEqual(["u1:u1", "u1:a1", "u2:a2"])
  })

  it("replaces only rows whose data or metadata changed", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const p1 = part("p1", "a1")
    const prompt = part("prompt", "u1")
    const first = transcriptRows(messageTurns([u1, a1]), lookup({ u1: [prompt], a1: [p1] }))
    const changed = { ...p1, text: "changed" }
    const second = transcriptRows(messageTurns([u1, a1]), lookup({ u1: [prompt], a1: [changed] }), {}, first)

    expect(second[0]).toBe(first[0])
    expect(second[1]).not.toBe(first[1])

    const live = transcriptRows(
      messageTurns([u1, a1]),
      lookup({ u1: [prompt], a1: [changed] }),
      { live: new Set(["u1"]) },
      second,
    )
    expect(live[0]).not.toBe(second[0])
    expect(live[1]).not.toBe(second[1])
  })

  it("attaches finish time and duration to the row that carries the copy part", () => {
    const u1 = user("u1", { time: { created: 1_000 } })
    const a1 = assistant("a1", "u1", { finish: "stop", time: { created: 1_500, completed: 3_500 } })
    const rows = transcriptRows(messageTurns([u1, a1]), lookup({ a1: [part("p1", "a1")] }))

    expect(rows.find((row) => row.type === "assistant")).toMatchObject({
      timing: { completedAt: 3_500, durationMs: 2_500 },
    })
  })

  it("keeps timing on the copy row when non-text parts follow in a later chunk", () => {
    const u1 = user("u1", { time: { created: 1_000 } })
    const a1 = assistant("a1", "u1", { finish: "stop", time: { created: 1_500, completed: 3_500 } })
    const rows = transcriptRows(
      messageTurns([u1, a1]),
      lookup({ a1: [part("p0", "a1"), part("p1", "a1"), tool("t2", "a1"), tool("t3", "a1")] }),
      { size: 2 },
    )
    const assistants = rows.filter((row) => row.type === "assistant")

    expect(assistants).toHaveLength(2)
    expect(assistants.find((row) => row.parts.some((part) => part.id === "p1"))?.timing).toEqual({
      completedAt: 3_500,
      durationMs: 2_500,
    })
    expect(assistants.find((row) => row.parts.some((part) => part.id === "t2"))?.timing).toBeUndefined()
  })

  it("keeps timing on the copy row when a later assistant message has no visible parts", () => {
    const u1 = user("u1", { time: { created: 1_000 } })
    const a1 = assistant("a1", "u1")
    const a2 = assistant("a2", "u1", { finish: "stop", time: { created: 1_600, completed: 3_600 } })
    const rows = transcriptRows(messageTurns([u1, a1, a2]), lookup({ a1: [part("p1", "a1")] }))
    const assistants = rows.filter((row) => row.type === "assistant")

    expect(assistants[0]?.timing).toEqual({ completedAt: 3_600, durationMs: 2_600 })
    expect(assistants[1]?.timing).toBeUndefined()
  })

  it("omits turn timing while the last assistant message is still running", () => {
    const u1 = user("u1", { time: { created: 1_000 } })
    const a1 = assistant("a1", "u1", { time: { created: 1_500 } })
    const rows = transcriptRows(messageTurns([u1, a1]), lookup({ a1: [part("p1", "a1")] }))

    expect(rows.find((row) => row.type === "assistant")?.timing).toBeUndefined()
  })

  it("omits turn timing when the turn ends on a tool call", () => {
    const u1 = user("u1", { time: { created: 1_000 } })
    const a1 = assistant("a1", "u1", { finish: "tool-calls", time: { created: 1_500, completed: 3_500 } })
    const rows = transcriptRows(messageTurns([u1, a1]), lookup({ a1: [part("p1", "a1")] }))

    expect(rows.find((row) => row.type === "assistant")?.timing).toBeUndefined()
  })
})

describe("retainTurn", () => {
  it("keeps the completed turn mounted until another turn takes ownership", () => {
    const active = retainTurn(undefined, "session", "u1", false)
    expect(retainTurn(active, "session", undefined, false)).toBe(active)
    expect(retainTurn(active, "session", "u2", false)).toEqual({ sid: "session", turn: "u2" })
  })

  it("keeps the paused turn and clears it when the session changes", () => {
    const active = { sid: "session", turn: "u1" }
    expect(retainTurn(active, "session", "u2", true)).toBe(active)
    expect(retainTurn(active, "other", undefined, false)).toBeUndefined()
  })
})

describe("partitionRows", () => {
  it("keeps completed history and the active user row virtualized", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const u2 = user("u2")
    const a2 = assistant("a2", "u2")
    const parts = Array.from({ length: 18 }, (_, i) => part(`p${i}`, "a2"))
    const rows = transcriptRows(
      messageTurns([u1, a1, u2, a2]),
      lookup({ u1: [part("up1", "u1")], u2: [part("up2", "u2")], a1: [part("old", "a1")], a2: parts }),
      {
        live: new Set(["u2"]),
      },
    )
    const result = partitionRows(rows, new Set(["u2"]))

    // The whole live turn renders directly; only completed turns are virtualized.
    expect(result.virtual.map((row) => `${row.turn}:${row.type}`)).toEqual(["u1:user", "u1:assistant"])
    expect(result.direct.map((row) => `${row.turn}:${row.type}`)).toEqual([
      "u2:user",
      "u2:assistant",
      "u2:assistant",
      "u2:assistant",
    ])
    expect(result.direct.flatMap((row) => (row.type === "assistant" ? row.parts : [])).map((item) => item.id)).toEqual(
      parts.map((item) => item.id),
    )
  })

  it("keeps trailing diff and error rows after the direct assistant suffix", () => {
    const u1 = user("u1", { summary: { diffs: [{ file: "a.ts" }] } })
    const a1 = assistant("a1", "u1", { error: { name: "ProviderError" } })
    const rows = transcriptRows(
      messageTurns([u1, a1]),
      lookup({ u1: [part("prompt", "u1")], a1: [part("p1", "a1")] }),
      {
        live: new Set(["u1"]),
      },
    )
    const result = partitionRows(rows, new Set(["u1"]))

    expect(result.virtual).toEqual([])
    expect(result.direct.map((row) => row.type)).toEqual(["user", "assistant", "diff", "error"])
  })

  it("returns a completed suffix to virtual history after queue handoff", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const u2 = user("u2")
    const parts = { u1: [part("up1", "u1")], a1: [part("p1", "a1")], u2: [part("up2", "u2")] }
    const first = transcriptRows(messageTurns([u1, a1, u2]), lookup(parts), {
      live: new Set(["u1"]),
      queued: new Set(["u2"]),
    })
    const active = partitionRows(first, new Set(["u1"]))
    expect(active.virtual).toEqual([])
    expect(active.direct.map((row) => row.turn)).toEqual(["u1", "u1"])
    expect(active.queued.map((row) => row.turn)).toEqual(["u2"])

    const second = transcriptRows(messageTurns([u1, a1, u2]), lookup(parts), {
      live: new Set(["u2"]),
    })
    const handed = partitionRows(second, new Set(["u2"]))

    expect(handed.direct).toEqual([])
    expect(handed.virtual.filter((row) => row.turn === "u1")).toHaveLength(2)
    expect(handed.virtual.filter((row) => row.turn === "u2")).toHaveLength(1)
  })

  it("does not retain an older turn after a newer visible turn", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const u2 = user("u2")
    const rows = transcriptRows(
      messageTurns([u1, a1, u2]),
      lookup({ u1: [part("up1", "u1")], u2: [part("up2", "u2")], a1: [part("p1", "a1")] }),
    )
    const result = partitionRows(rows, new Set(["u1"]))

    expect(result.virtual.map((row) => `${row.turn}:${row.type}`)).toEqual(["u1:user", "u1:assistant", "u2:user"])
    expect(result.direct).toEqual([])
  })

  it("skips a held turn without assistant output", () => {
    const u1 = user("u1")
    const u2 = user("u2")
    const a2 = assistant("a2", "u2")
    const rows = transcriptRows(
      messageTurns([u1, u2, a2]),
      lookup({ u1: [part("up1", "u1")], u2: [part("up2", "u2")], a2: [part("p1", "a2")] }),
    )
    const result = partitionRows(rows, new Set(["u1", "u2"]))

    expect(result.virtual.map((row) => row.turn)).toEqual(["u1"])
    expect(result.direct.map((row) => `${row.turn}:${row.type}`)).toEqual(["u2:user", "u2:assistant"])
  })

  it("keeps queued rows after virtual and direct rows", () => {
    const u1 = user("u1")
    const a1 = assistant("a1", "u1")
    const u2 = user("u2")
    const rows = transcriptRows(
      messageTurns([u1, a1, u2]),
      lookup({ u1: [part("up1", "u1")], a1: [part("p1", "a1")], u2: [part("up2", "u2")] }),
      {
        live: new Set(["u1"]),
        queued: new Set(["u2"]),
      },
    )
    const result = partitionRows(rows, new Set(["u1"]))

    expect(result.virtual).toEqual([])
    expect(result.direct.map((row) => row.type)).toEqual(["user", "assistant"])
    expect(result.queued.map((row) => row.turn)).toEqual(["u2"])
    expect(result.queued[0]).toMatchObject({ type: "user", queued: true })
  })
})
