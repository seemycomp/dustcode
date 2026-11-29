import { it } from "bun:test"
import { prepared } from "../fixtures/render"

it(
  "collapses the leftover-worktree explanation behind a Show more / Show less toggle",
  prepared("orphan-help-toggle"),
  15_000,
)
