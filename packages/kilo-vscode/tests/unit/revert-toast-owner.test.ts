import { it } from "bun:test"
import { prepared } from "../fixtures/render"

it("shows one revert failure toast per webview when a second session provider is nested", prepared("revert-toast-owner"))
