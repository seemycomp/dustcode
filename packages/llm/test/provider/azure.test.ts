// kilocode_change - new file
import { expect, test } from "bun:test"
import * as Azure from "../../src/providers/azure"

test("derives Azure endpoints from a resource when the supplied endpoint is blank", () => {
  const model = Azure.configure({ resourceName: " My-Resource ", baseURL: "  " }).model("deployment")
  expect(model.route.endpoint.baseURL).toBe("https://My-Resource.openai.azure.com/openai/v1")
})

test("validates only the Azure resource used to derive an endpoint", () => {
  expect(() => {
    Azure.configure({ resourceName: "not a name" }).model("deployment")
  }).toThrow("Invalid Azure resource name")
  expect(() => Azure.configure({ baseURL: " ", resourceName: " " }).model("deployment")).toThrow(
    "requires a resourceName or baseURL",
  )
  const model = Azure.configure({ resourceName: "not a name", baseURL: "https://azure.example/v1" }).model("deployment")
  expect(model.route.endpoint.baseURL).toBe("https://azure.example/v1")
})
