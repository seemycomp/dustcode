import { it } from "bun:test"
import { prepared } from "../fixtures/render"

it(
  "bounds previously viewed transcripts without deleting sessions or interrupting live work",
  prepared("../unit/session-retention"),
  60_000,
)
