import { describe, it } from "bun:test"
import { prepared } from "../fixtures/render"

describe("transcript parts", () => {
  it("keeps timeline candidates aligned with visible transcript parts", prepared("transcript-parts"), 15_000)
})
