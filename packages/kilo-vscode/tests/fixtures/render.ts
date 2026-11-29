import path from "node:path"
import { beforeAll, expect } from "bun:test"
import { build } from "esbuild"
import { solidPlugin } from "esbuild-plugin-solid"

// Compile the fixture before timing its DOM assertions. Use the webview's
// browser build of Solid for the fixture and every workspace dependency.
export async function bundle(name: string) {
  const root = path.resolve(import.meta.dir, "../..")
  const solid = path.dirname(Bun.resolveSync("solid-js/package.json", path.join(root, "webview-ui")))
  const result = await build({
    entryPoints: [path.join(import.meta.dir, `${name}.tsx`)],
    bundle: true,
    conditions: ["browser"],
    external: ["happy-dom"],
    format: "esm",
    platform: "node",
    logLevel: "silent",
    loader: { ".css": "empty", ".svg": "dataurl" },
    plugins: [
      {
        name: "fixture-browser",
        setup(ctx) {
          const aliases: Record<string, string> = {
            "solid-js": "dist/solid.js",
            "solid-js/web": "web/dist/web.js",
            "solid-js/store": "store/dist/store.js",
          }
          ctx.onResolve({ filter: /^solid-js(\/web|\/store)?$/ }, (args) => ({
            path: path.join(solid, aliases[args.path]!),
          }))
          if (name === "browser-panel-render") return
          ctx.onResolve({ filter: /pierre\/worker$/ }, (args) =>
            args.path.includes("@pierre") ? undefined : { path: path.join(root, "webview-ui/pierre-worker.ts") },
          )
          ctx.onResolve({ filter: /\?worker&url$/ }, (args) => ({ path: args.path, namespace: "worker-url" }))
          ctx.onLoad({ filter: /.*/, namespace: "worker-url" }, () => ({ contents: "export default undefined" }))
        },
      },
      solidPlugin(),
    ],
    target: "es2022",
    write: false,
  })
  return result.outputFiles[0]!.contents
}

export function render(bundle: Uint8Array) {
  return Bun.spawnSync([process.execPath, "-"], {
    cwd: path.resolve(import.meta.dir, "../../webview-ui"),
    stdin: bundle,
    stdout: "pipe",
    stderr: "pipe",
  })
}

export function prepared(name: string) {
  let source: Uint8Array
  beforeAll(async () => {
    source = await bundle(name)
  }, 60_000)
  return () => {
    const child = render(source)
    expect(child.exitCode, child.stdout.toString() + child.stderr.toString()).toBe(0)
  }
}
