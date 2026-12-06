import { parentPort, workerData } from "node:worker_threads"
import { scanReview, type ScanInput } from "./session-review"

// One read per isolate. No message listener, dynamic imports, store or mutation commands.
if (!parentPort) throw new Error("Session review requires a worker thread")
const result = scanReview(workerData as ScanInput)
parentPort.postMessage(result)
