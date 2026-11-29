import { beforeAll, describe, expect, it } from "bun:test"
import { bundle, render } from "../fixtures/render"

describe("Board tool transcript rendering", () => {
  let source: Uint8Array
  beforeAll(async () => {
    source = await bundle("board-tool-render")
  }, 60_000)

  it("defers collapsed bodies and shows current routes and Markdown when opened", () => {
    const child = render(source)
    expect(child.exitCode, child.stdout.toString() + child.stderr.toString()).toBe(0)
  }, 15_000)
})
