import { beforeAll, describe, expect, it } from "bun:test"
import { bundle, render } from "../fixtures/render"

describe("SessionProvider activity", () => {
  let source: Uint8Array
  beforeAll(async () => {
    source = await bundle("session-provider-activity")
  }, 60_000)

  it("covers real session activity and composer send acceptance", () => {
    const child = render(source)
    expect(child.exitCode, child.stdout.toString() + child.stderr.toString()).toBe(0)
  }, 60_000)
})
