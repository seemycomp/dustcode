import { describe, it } from "bun:test"
import { prepared } from "../fixtures/render"

describe("QuestionDock lifecycle", () => {
  it("preserves text focus and disposes without reading a stale Show accessor", prepared("question-dock-disposal"), 15_000)
})
