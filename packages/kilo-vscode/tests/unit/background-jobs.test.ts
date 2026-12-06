import { it } from "bun:test"
import { fixture } from "../fixtures/run"

it(
  "polls only the foreground session and bounds retries without losing running jobs",
  () => fixture("background-jobs"),
  60_000,
)
