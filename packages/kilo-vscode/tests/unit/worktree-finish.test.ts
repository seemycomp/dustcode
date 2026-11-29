import { it } from "bun:test"
import { prepared } from "../fixtures/render"

it("requires explicit worktree confirmation and preserves activity and dismissal", prepared("worktree-finish"), 15_000)
