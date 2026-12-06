import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"
import { createTwoFilesPatch } from "diff"
import type { KiloConnectionService } from "../../src/services/cli-backend"
import { configureSessionReview, sessionReview } from "../../src/kilo-provider/session-review-host"

async function main() {
  const root = fs.realpathSync(process.cwd())
  const gap = "context\n".repeat(12)
  const before = `a\n${gap}b\n`
  const after = `A\n${gap}B\n`
  const file = path.join(root, "a")
  fs.writeFileSync(file, after)
  const patch = createTwoFilesPatch("a", "a", before, after)
  const history = [
    {
      info: { id: "msg", role: "assistant" },
      parts: [
        {
          id: "part",
          type: "tool",
          tool: "edit",
          state: { status: "completed", metadata: { filediff: { file: "a", patch } }, output: () => "not cloneable" },
        },
      ],
    },
  ]
  let messages = history
  const service = () => {
    const connection = {
      getClient: () => ({
        session: {
          messages: async () => ({ data: messages }),
          status: async () => ({ data: {} }),
        },
      }),
    } as unknown as KiloConnectionService
    configureSessionReview(connection, path.join(root, "storage"))
    return sessionReview(connection)
  }

  let workers = 0
  let active = 0
  process.on("worker", (worker) => {
    workers++
    assert.equal(++active, 1)
    worker.once("exit", () => {
      active--
    })
  })
  const first = service()
  const [initial, duplicate] = await Promise.all([first.load("s", root), first.load("s", root)])
  assert.deepEqual(initial, duplicate)
  assert.equal(workers, 1)
  assert.equal(active, 0)
  const [poll] = await Promise.all([first.load("s", root), first.load("another", root)])
  assert.deepEqual(poll, initial)
  assert.equal(workers, 3)
  assert.equal(initial.files[0]?.before, before)
  assert.equal(initial.files[0]?.after, after)
  assert.equal(initial.files[0]?.hunks?.length, 2)
  const kept = await first.decide("s", root, initial.revision, "accept", "a", initial.files[0]!.hunks![0]!.id)
  assert.equal(workers, 3) // Decisions do not use a worker snapshot.
  assert.deepEqual(await first.load("s", root), kept)

  const restored = service()
  const view = await restored.load("s", root)
  assert.equal(view.files[0]?.before, `A\n${gap}b\n`)
  messages = []
  await assert.rejects(restored.load("s", root), /history conflict/)
  messages = history
  assert.deepEqual(await restored.load("s", root), view)
  fs.appendFileSync(file, "outside\n")
  await assert.rejects(restored.decide("s", root, view.revision, "undo-all"), /Stale/)
  assert.equal(fs.readFileSync(file, "utf8"), `${after}outside\n`)
  const fresh = await restored.load("s", root)
  await restored.decide("s", root, fresh.revision, "reject", "a", fresh.files[0]!.hunks![0]!.id)
  assert.equal(fs.readFileSync(file, "utf8"), `A\n${gap}b\noutside\n`)
}

void main()
