import { beforeAll, describe, expect, test } from "bun:test"
import { bundle, render } from "../fixtures/render"

describe("reusable browser view", () => {
  let source: Uint8Array
  beforeAll(async () => {
    source = await bundle("browser-panel-render")
  }, 60_000)

  test("renders and emits commands without Agent Manager or VS Code providers", () => {
    const child = render(source)
    expect(child.exitCode, child.stdout.toString() + child.stderr.toString()).toBe(0)
  })
})
