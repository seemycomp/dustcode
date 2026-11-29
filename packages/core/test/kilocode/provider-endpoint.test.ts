import { expect, test } from "bun:test"
import { isVertexRequest, parseVertexLocation, resolveVertexLocation } from "../../src/kilocode/provider-endpoint"

test("Vertex region derivation skips blank settings, not invalid nonblank settings", () => {
  const env = { GOOGLE_VERTEX_LOCATION: " ", GOOGLE_CLOUD_LOCATION: " EU ", VERTEX_LOCATION: "us-central1" }
  expect(parseVertexLocation(resolveVertexLocation(" ", env, "google-vertex"))).toBe("eu")
  expect(() => parseVertexLocation(resolveVertexLocation("eu--west1", env, "google-vertex"))).toThrow(
    "Invalid Google Vertex location",
  )
  expect(resolveVertexLocation(undefined, {}, "google-vertex")).toBe("us-central1")
  expect(resolveVertexLocation(undefined, {}, "google-vertex-anthropic")).toBe("global")
})

test("Vertex audience requires a recognized HTTPS API origin", () => {
  expect(isVertexRequest(new Request("https://aiplatform.eu.rep.googleapis.com/v1"))).toBe(true)
  expect(isVertexRequest("https://US-CENTRAL1-AIPLATFORM.MTLS.GOOGLEAPIS.COM/v1")).toBe(true)
  expect(isVertexRequest("https://aiplatform.example/v1")).toBe(false)
  expect(isVertexRequest("https://aiplatform.eu-.rep.googleapis.com/v1")).toBe(false)
  expect(isVertexRequest("http://aiplatform.googleapis.com/v1")).toBe(false)
  expect(isVertexRequest("/v1")).toBe(false)
})
