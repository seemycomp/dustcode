import * as path from "node:path"
import { Worker } from "node:worker_threads"
import type { ScanInput, ScanResult } from "./session-review"

// One active worker per extension host. The tail never retains a completed view.
let tail = Promise.resolve()
let queued = 0
const budget = 64 * 1024 * 1024

export async function threaded(input: ScanInput): Promise<ScanResult> {
  // Budget queued strings conservatively (UTF-16), without serializing the request twice.
  let size = 1024
  for (const item of input.candidates) {
    size += 128 + 2 * (item.patch.length + item.file.length)
    for (const id of [item.message, item.part]) {
      if (id == null) continue
      if (typeof id !== "string") throw new Error("Invalid session review identifier")
      size += 2 * id.length
    }
  }
  for (const [file, checkpoint] of input.checkpoints) {
    size += 128 + 2 * (file.length + (checkpoint.pending?.patch.length ?? 0)) + 144 * checkpoint.cursor.length
  }
  if (queued + size > budget) throw new Error("Session review worker capacity reached")
  queued += size
  const pending = tail.then(() => run(input))
  tail = pending.then(
    () => undefined,
    () => undefined,
  )
  try {
    return await pending
  } finally {
    queued -= size
  }
}

function run(input: ScanInput): Promise<ScanResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, "session-review-worker.js"), {
      workerData: input,
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 192 },
    })
    let result: ScanResult | undefined
    let failure: Error | undefined
    const timer = setTimeout(() => {
      failure = new Error("Session review scan timed out")
      void worker.terminate()
    }, 30_000)
    worker.once("message", (message: ScanResult) => {
      result = message
    })
    worker.once("error", (err) => {
      failure = err
    })
    worker.once("exit", (code) => {
      clearTimeout(timer)
      if (failure || code !== 0 || !result) reject(failure ?? new Error(`Session review worker exited (${code})`))
      else resolve(result)
    })
  })
}
