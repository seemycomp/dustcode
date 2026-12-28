import { describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createCatalogRetry } from "../../src/kilo-provider/catalog-retry"

// vscode mock is provided by the shared preload (tests/setup/vscode-mock.ts)
const { KiloProvider } = await import("../../src/KiloProvider")

type State = "connecting" | "connected" | "disconnected" | "error"

type Internals = {
  connectionState: State
  settingsCatalogRetry: ReturnType<typeof createCatalogRetry>
  setProjectDirectory: (directory: string | null) => void
  providersRefresh: Promise<void> | null
  handleProviderAction: (message: Record<string, unknown>) => Promise<void>
  webview: { postMessage: (message: unknown) => Promise<unknown> } | null
  providersRetry: boolean
  cachedConfigMessage: unknown
  cachedConfigDirectory: string | null
  retryInitialization: () => Promise<void>
  refreshConfig: (type: "configLoaded" | "configUpdated", dir?: string) => Promise<void>
  initializeConnection: () => Promise<void>
  fetchAndSendProviders: (reuse?: boolean) => Promise<void>
  authCtx: { invalidateProviders: () => void }
  fetchAndSendIndexingStatus: (directory?: string, projectId?: string) => void
  flushPendingKiloModel: () => void
  checkConfigWarnings: (reason: string) => Promise<void>
  syncWebviewState: (reason: string) => Promise<void>
  flushPendingSessionRefresh: (reason: string) => Promise<void>
  recoverPendingPrompts: () => void
  fetchAndSendAgents: () => Promise<void>
  fetchAndSendSkills: () => Promise<void>
  fetchAndSendCommands: () => Promise<void>
  fetchAndSendConfig: () => Promise<void>
  fetchAndSendMcpBundles: () => Promise<void>
  setupWebviewMessageHandler: (webview: unknown) => void
  fetchAndSendNotifications: () => Promise<void>
  seedSessionStatusMap: () => Promise<void>
  sendNotificationSettings: () => void
  startStatsPolling: () => void
}

function connection(online = true, custom?: unknown) {
  let listener: ((state: State, error?: Error) => void | Promise<void>) | undefined
  const client = custom ?? { kilo: { profile: async () => ({ data: null }) } }
  return {
    emitState(next: State) {
      if (!listener) throw new Error("expected a connection state subscription")
      return listener(next)
    },
    connect: async () => {},
    getClient: () => {
      if (!online) throw new Error("Not connected — call connect() first")
      return client as never
    },
    onEventFiltered: () => () => undefined,
    onStateChange: (next: typeof listener) => {
      listener = next
      return () => undefined
    },
    onNotificationDismissed: () => () => undefined,
    onClearPendingPrompts: () => () => undefined,
    onSessionAcknowledged: () => () => undefined,
    onLanguageChanged: () => () => undefined,
    onProfileChanged: () => () => undefined,
    onFavoritesChanged: () => () => undefined,
    onModelSelectorExpandedChanged: () => () => undefined,
    registerDirectoryProvider: () => () => undefined,
    unregisterVisible: () => undefined,
    unregisterAttached: () => undefined,
    getServerInfo: () => ({ port: 12345 }),
    getServerConfig: () => ({ baseUrl: "http://127.0.0.1:12345", password: "test" }),
    getConnectionState: () => "connected" as const,
    getConnectionError: () => null,
  }
}

function provider(service: ReturnType<typeof connection>, root = () => "/repo") {
  return new KiloProvider({} as never, service as never, undefined, {
    rootDirectory: root,
  }) as unknown as Internals
}

function stub(internal: Internals) {
  internal.webview = { postMessage: async () => true }
  internal.fetchAndSendIndexingStatus = () => {}
  internal.flushPendingKiloModel = () => {}
  internal.checkConfigWarnings = async () => {}
  internal.syncWebviewState = async () => {}
  internal.flushPendingSessionRefresh = async () => {}
  internal.recoverPendingPrompts = () => {}
  internal.fetchAndSendAgents = async () => {}
  internal.fetchAndSendSkills = async () => {}
  internal.fetchAndSendCommands = async () => {}
  internal.fetchAndSendConfig = async () => {}
  internal.fetchAndSendNotifications = async () => {}
  internal.seedSessionStatusMap = async () => {}
  internal.sendNotificationSettings = () => {}
  internal.startStatsPolling = () => {}
}

const external = { id: "external", name: "External", models: { model: { id: "model" } } }
const catalog = { data: { all: [external], connected: ["external"], default: { external: "model" } } }

function backend(list: (input: { directory: string }) => Promise<typeof catalog>) {
  return connection(true, {
    kilo: { authStatus: async () => ({ data: { authenticated: false } }) },
    provider: { list },
  })
}

describe("KiloProvider provider startup", () => {
  it("loads, saves, and refreshes Local settings without reloading the backend", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "dustcode-settings-"))
    const file = path.join(root, ".dustcode", "kilo.jsonc")
    const target = { scope: "project", path: file, revision: "first", exists: false, writable: true, raw: {} }
    const snapshot = { effective: {}, targets: { global: { ...target, scope: "global" }, project: target } }
    const writes: unknown[] = []
    const lifecycle: string[] = []
    const ready = Promise.withResolvers<void>()
    let connected = false
    const service = connection(true, {
      app: { skills: async () => ({ data: [] }) },
      mcp: { status: async () => ({ data: {} }) },
      global: {
        config: { get: async () => ({ data: {} }) },
        dispose: async () => lifecycle.push("dispose"),
      },
      instance: { reload: async () => lifecycle.push("reload") },
      config: {
        get: async () => ({ data: snapshot.effective }),
        overlay: async () => ({ data: snapshot }),
        overlayUpdate: async (patch: { set: object }) => {
          writes.push(patch)
          snapshot.effective = patch.set
          snapshot.targets.project = { ...target, revision: "saved", exists: true, raw: patch.set }
          return { data: snapshot }
        },
      },
    })
    const getClient = service.getClient
    service.getClient = () => {
      if (connected) return getClient()
      throw new Error("Not connected")
    }
    service.connect = async () => {
      await ready.promise
      connected = true
    }
    Object.assign(service, { drainPendingPrompts: async () => {} })
    const panel = new KiloProvider({} as never, service as never, undefined, {
      rootDirectory: () => root,
      projectDirectory: root,
      settingsPanel: () => ({}),
    })
    try {
      const internal = panel as unknown as Internals
      const fetch = internal.fetchAndSendConfig.bind(panel)
      stub(internal)
      internal.fetchAndSendConfig = fetch
      internal.fetchAndSendProviders = async () => {}
      let receive!: (message: object) => Promise<void>
      internal.setupWebviewMessageHandler({
        onDidReceiveMessage(callback: typeof receive) {
          receive = callback
          return { dispose() {} }
        },
      })
      type Snapshot = { type: string; bindings?: { project?: { id: string; target: typeof target } }; requestId?: string }
      const messages: Snapshot[] = []
      let refreshed: ReturnType<typeof Promise.withResolvers<Snapshot>> | undefined
      panel.postMessage = (message) => {
        const snapshot = message as Snapshot
        messages.push(snapshot)
        if (snapshot.type === "configLoaded") refreshed?.resolve(snapshot)
      }
      const startup = internal.initializeConnection()
      const load = receive({ type: "requestConfig" })
      expect(messages.some((message) => message.type === "configLoaded")).toBe(false)
      ready.resolve()
      await Promise.all([startup, load])
      const binding = () => messages.findLast((message) => message.type === "configLoaded")?.bindings?.project
      const first = binding()
      expect(first?.target).toMatchObject({ path: file, writable: true })

      connected = false
      await service.emitState("disconnected")
      connected = true
      await service.emitState("connected")
      const fresh = binding()
      expect(fresh).toBeDefined()
      expect(fresh?.id).not.toBe(first?.id)

      const hooks = { GoalComplete: [{ hooks: [{ type: "command", command: "bun run lint" }] }] }
      await receive({ type: "updateConfig", config: {}, projectConfig: { hooks }, projectBindingId: fresh?.id, requestId: "save" })
      expect(writes).toEqual([
        expect.objectContaining({ scope: "project", expected: { path: file, revision: "first" }, set: { hooks } }),
      ])
      expect(messages.find((message) => message.type === "configUpdated")).toMatchObject({
        requestId: "save",
        bindings: { project: { target: { revision: "saved", raw: { hooks } } } },
      })

      refreshed = Promise.withResolvers<Snapshot>()
      await receive({ type: "refreshSettings" })
      expect(await refreshed.promise).toMatchObject({ bindings: { project: { target: { revision: "saved" } } } })
      expect(lifecycle).toEqual([])
    } finally {
      panel.dispose()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("uses global storage for unscoped Settings providers and keeps project config unavailable", async () => {
    const reads: string[] = []
    const service = backend(async ({ directory }) => {
      reads.push(directory)
      return catalog
    })
    const panel = new KiloProvider(
      {} as never,
      service as never,
      { globalStorageUri: { fsPath: "/storage" } } as never,
      { rootDirectory: () => "/window", projectDirectory: null, settingsPanel: () => ({}) },
    )
    const internal = panel as unknown as Internals & { configProject: (dir: string) => unknown }
    const messages: unknown[] = []
    internal.webview = { postMessage: async (message) => messages.push(message) }

    await internal.fetchAndSendProviders()

    expect(reads).toEqual(["/storage"])
    expect(messages).toEqual([expect.objectContaining({ type: "providersLoaded" })])
    expect(internal.configProject("/window")).toBeUndefined()
    panel.dispose()
  })

  it("waits for the cold backend on initial Settings catalog and MCP requests", async () => {
    const gate = Promise.withResolvers<void>()
    let connected = false
    let reads = 0
    const service = backend(async () => {
      reads++
      return catalog
    })
    const getClient = service.getClient
    service.getClient = () => {
      if (!connected) throw new Error("Not connected")
      return getClient()
    }
    service.connect = async () => {
      await gate.promise
      connected = true
    }
    const panel = new KiloProvider({} as never, service as never, undefined, {
      projectDirectory: "/settings-project",
      settingsPanel: () => ({}),
    })
    const internal = panel as unknown as Internals
    stub(internal)
    const mcp = Promise.withResolvers<void>()
    internal.fetchAndSendMcpBundles = async () => {
      expect(connected).toBe(true)
      mcp.resolve()
    }
    let receive!: (message: unknown) => Promise<void>
    internal.setupWebviewMessageHandler({
      onDidReceiveMessage(callback: typeof receive) {
        receive = callback
        return { dispose() {} }
      },
    })

    const startup = internal.initializeConnection()
    const providers = receive({ type: "requestProviders" })
    const bundles = receive({ type: "requestMcpBundles" })
    expect(reads).toBe(0)
    gate.resolve()
    await Promise.all([startup, providers, bundles, mcp.promise])

    expect(reads).toBe(1)
    panel.dispose()
  })

  it("recovers a failed first Settings catalog read without another connection event", async () => {
    const requests: string[] = []
    const service = backend(async ({ directory }) => {
      requests.push(directory)
      if (requests.length === 1) throw new Error("Catalog not ready")
      return catalog
    })
    service.connect = async () => {
      throw new Error("A catalog retry must not reconnect the shared backend")
    }
    const panel = new KiloProvider({} as never, service as never, undefined, {
      projectDirectory: "/settings-project",
      settingsPanel: () => ({}),
    })
    try {
      const internal = panel as unknown as Internals
      // The shared client has recovered; the panel still has its last local state.
      internal.connectionState = "error"
      const messages: unknown[] = []
      panel.postMessage = (message) => void messages.push(message)
      const scheduled: Array<() => void> = []
      internal.settingsCatalogRetry.dispose()
      internal.settingsCatalogRetry = createCatalogRetry({
        refresh: () => void internal.fetchAndSendProviders(),
        limit: 3,
        schedule: (run) => {
          scheduled.push(run)
          return () => {}
        },
      })

      await internal.fetchAndSendProviders()
      expect(messages).toEqual([])
      expect(scheduled).toHaveLength(1)

      scheduled[0]!()
      await internal.providersRefresh
      expect(requests).toEqual(["/settings-project", "/settings-project"])
      expect(messages).toEqual([
        expect.objectContaining({ type: "providersLoaded", providers: { external } }),
      ])
      expect(scheduled).toHaveLength(1)
    } finally {
      panel.dispose()
    }
  })

  it("keeps native chat startup on the bound worktree", async () => {
    const reads: string[] = []
    const service = backend(async ({ directory }) => {
      reads.push(directory)
      return catalog
    })
    const panel = new KiloProvider({} as never, service as never, undefined, {
      rootDirectory: () => "/window",
      nativeSessionScope: { root: "/project", directory: "/worktree", validate: () => {} } as never,
    }) as unknown as Internals
    stub(panel)
    await panel.fetchAndSendProviders(true)
    expect(reads).toEqual(["/worktree"])
  })

  it("starts loading providers before pending session refresh completes", async () => {
    const requests: string[] = []
    const internal = provider(
      backend(async ({ directory }) => {
        requests.push(directory)
        return catalog
      }),
    )
    stub(internal)
    const entered = Promise.withResolvers<void>()
    const pending = Promise.withResolvers<void>()
    internal.flushPendingSessionRefresh = () => {
      entered.resolve()
      return pending.promise
    }

    const init = internal.initializeConnection()
    await entered.promise
    try {
      expect(requests).toEqual(["/repo"])
    } finally {
      pending.resolve()
      await init
    }
  })

  it("does not restart a provider fetch when the webview requests it during initialization", async () => {
    const pending = Promise.withResolvers<typeof catalog>()
    let calls = 0
    const internal = provider(
      backend(() => {
        calls++
        return pending.promise
      }),
    )
    stub(internal)
    const messages: unknown[] = []
    internal.webview = { postMessage: async (message) => messages.push(message) }

    const first = internal.fetchAndSendProviders(true)
    const second = internal.fetchAndSendProviders(true)
    pending.resolve(catalog)
    await Promise.all([first, second])

    expect(calls).toBe(1)
    expect(messages).toEqual([expect.objectContaining({ type: "providersLoaded" })])
  })

  it("reuses a recent catalog across views only for the same backend and directory", async () => {
    const requests: string[] = []
    const list = async ({ directory }: { directory: string }) => {
      requests.push(directory)
      return catalog
    }
    const service = backend(list)
    const sidebar = provider(service)
    const tab = provider(service)
    stub(sidebar)
    stub(tab)
    const messages: unknown[] = []
    tab.webview = { postMessage: async (message) => messages.push(message) }

    await sidebar.fetchAndSendProviders()
    await tab.fetchAndSendProviders(true)
    expect(requests).toEqual(["/repo"])
    expect(messages).toEqual([expect.objectContaining({ type: "providersLoaded", providers: { external } })])

    await provider(service, () => "/worktree").fetchAndSendProviders(true)
    await provider(backend(list)).fetchAndSendProviders(true)
    sidebar.authCtx.invalidateProviders()
    await tab.fetchAndSendProviders(true)
    expect(requests).toEqual(["/repo", "/worktree", "/repo", "/repo"])
    await tab.fetchAndSendProviders()
    expect(requests).toHaveLength(5)
  })
})

describe("KiloProvider providers on reconnect", () => {
  it("does not use the window root for an unresolved Settings project", async () => {
    const reads: string[] = []
    const service = backend(async ({ directory }) => {
      reads.push(directory)
      return catalog
    })
    const panel = new KiloProvider({} as never, service as never, undefined, {
      rootDirectory: () => "/window",
      projectDirectory: null,
      settingsPanel: () => ({ projectId: "missing" }),
    }) as unknown as Internals
    const messages: unknown[] = []
    panel.webview = { postMessage: async (message) => messages.push(message) }
    await panel.fetchAndSendProviders()
    expect(reads).toEqual([])
    expect(messages).toEqual([expect.objectContaining({ type: "providersLoadFailed" })])
  })

  it("reconnects to B with the same client and ignores a pre-disconnect read", async () => {
    const reads: string[] = []
    const gate = Promise.withResolvers<typeof catalog>()
    const service = backend(async ({ directory }) => {
      reads.push(directory)
      return reads.length === 2 ? gate.promise : catalog
    })
    const panel = provider(service)
    stub(panel)
    const messages: Array<Record<string, unknown>> = []
    panel.webview = { postMessage: async (message) => messages.push(message as Record<string, unknown>) }
    await panel.initializeConnection()
    const stale = panel.fetchAndSendProviders()
    service.emitState("disconnected")
    panel.setProjectDirectory("/b")
    await panel.fetchAndSendProviders(true)
    expect(messages.at(-1)?.type).toBe("providersLoadFailed")
    service.emitState("connected")
    await panel.providersRefresh
    expect(reads).toEqual(["/repo", "/repo", "/b"])
    const count = messages.filter((m) => String(m.type).startsWith("providers")).length
    gate.reject(new Error("disconnected"))
    await stale
    expect(messages.filter((m) => String(m.type).startsWith("providers"))).toHaveLength(count)
  })

  it("binds OAuth to the displayed directory, not the workspace root", async () => {
    const calls: string[] = []
    const service = connection(true, {
      provider: {
        list: async () => catalog,
        oauth: {
          authorize: async ({ directory }: { directory: string }) => {
            calls.push(directory)
            return { data: { method: "code" } }
          },
        },
      },
      kilo: { authStatus: async () => ({ data: { authenticated: false } }) },
    })
    const panel = provider(service)
    const messages: Array<Record<string, unknown>> = []
    panel.webview = { postMessage: async (message) => messages.push(message as Record<string, unknown>) }
    panel.setProjectDirectory("/b")
    await panel.providersRefresh
    await panel.handleProviderAction({
      type: "authorizeProviderOAuth",
      requestId: "fixture",
      providerID: "external",
      scope: messages.at(-1)?.scope,
    })
    expect(calls).toEqual(["/b"])
    expect(messages.at(-1)?.type).toBe("providerOAuthReady")
  })

  it.each([false, true])("isolates retained A -> B -> A reads and submitted actions (reject: %s)", async (reject) => {
    const first = Promise.withResolvers<typeof catalog>()
    const write = Promise.withResolvers<void>()
    const reads: string[] = []
    const writes: string[] = []
    const service = connection(true, {
      kilo: { authStatus: async () => ({ data: { authenticated: false } }) },
      provider: {
        list: async ({ directory }: { directory: string }) => {
          reads.push(directory)
          return reads.length === 2 ? first.promise : catalog
        },
      },
      auth: {
        set: async () => {
          writes.push("set")
          await write.promise
        },
      },
      global: { dispose: async () => {} },
    })
    const panel = provider(service)
    const messages: Array<Record<string, unknown>> = []
    panel.webview = { postMessage: async (msg) => messages.push(msg as Record<string, unknown>) }
    panel.setProjectDirectory("/a")
    await panel.providersRefresh
    expect(reads).toEqual(["/a"])
    const action = {
      type: "connectProvider",
      requestId: "fixture",
      providerID: "external",
      apiKey: "fixture-only",
      scope: messages.find((msg) => msg.type === "providersLoaded")?.scope,
    }
    const sending = panel.handleProviderAction(action)
    expect(writes).toEqual(["set"])
    const pending = panel.fetchAndSendProviders()
    panel.setProjectDirectory("/b")
    await panel.providersRefresh
    await panel.handleProviderAction(action)
    panel.setProjectDirectory("/a")
    await panel.providersRefresh
    await panel.handleProviderAction(action)
    expect(writes).toEqual(["set"])
    const count = messages.length
    if (reject) {
      first.reject(new Error("old read"))
      write.reject(new Error("old save"))
    } else {
      first.resolve(catalog)
      write.resolve()
    }
    await Promise.all([pending, sending])
    expect(reads).toEqual(["/a", "/a", "/b", "/a"])
    expect(messages).toHaveLength(count)
  })

  it("recovers providers against the selected project without reconnecting", async () => {
    let dir = "/unavailable"
    const requests: string[] = []
    const messages: unknown[] = []
    const internal = provider(
      connection(true, {
        kilo: { authStatus: async () => ({ data: { authenticated: false } }) },
        provider: {
          list: async (input: { directory: string }) => {
            requests.push(input.directory)
            if (input.directory === "/unavailable") throw new Error("PermissionDenied")
            return { data: { all: [], connected: [], default: {} } }
          },
        },
      }),
      () => dir,
    )
    stub(internal)
    internal.webview = { postMessage: async (message) => messages.push(message) }
    const configs: string[] = []
    internal.fetchAndSendConfig = async () => {
      configs.push(dir)
      internal.cachedConfigMessage = { type: "configLoaded", config: {} }
      internal.cachedConfigDirectory = dir
    }
    await internal.fetchAndSendProviders()
    expect(internal.providersRetry).toBe(true)

    dir = "/healthy"
    await internal.retryInitialization()

    expect(requests).toEqual(["/unavailable", "/healthy"])
    expect(configs).toEqual(["/healthy"])
    expect(internal.providersRetry).toBe(false)
    expect(messages).toContainEqual(expect.objectContaining({ type: "providersLoaded", ready: true }))

    await internal.retryInitialization()
    expect(requests).toHaveLength(2)
    expect(configs).toHaveLength(1)
  })

  it("drops a config snapshot that resolves for a previous project directory", async () => {
    let dir = "/project-a"
    const messages: unknown[] = []
    const internal = provider(
      connection(true, {
        config: {
          get: async () => ({ data: {} }),
          overlay: async () => ({ data: { collections: [] } }),
        },
        global: { config: { get: async () => ({ data: {} }) } },
        experimental: { capabilities: { get: async () => ({ data: { backgroundSubagents: false } }) } },
      }),
      () => dir,
    )
    stub(internal)
    internal.webview = { postMessage: async (message) => messages.push(message) }

    await internal.refreshConfig("configLoaded", "/project-a")
    expect(messages).toContainEqual(expect.objectContaining({ type: "configLoaded" }))
    const published = messages.length

    dir = "/project-b"
    await internal.refreshConfig("configLoaded", "/project-a")

    expect(messages).toHaveLength(published)
  })

  it("marks a retry when providers are fetched without a client", async () => {
    const internal = provider(connection(false))
    stub(internal)

    await internal.fetchAndSendProviders()

    expect(internal.providersRetry).toBe(true)
  })

  it("marks a retry when the provider fetch rejects with a client", async () => {
    const reject = {
      kilo: { authStatus: async () => ({ data: undefined }) },
      provider: {
        list: async () => {
          throw new Error("backend gone")
        },
      },
    }
    const internal = provider(connection(true, reject))
    stub(internal)

    await internal.fetchAndSendProviders()

    expect(internal.providersRetry).toBe(true)
  })

  it("fetches providers on connect when a previous fetch had no client", async () => {
    const service = connection()
    const internal = provider(service)
    let providers = 0
    stub(internal)
    internal.fetchAndSendProviders = async () => {
      providers++
    }
    await internal.initializeConnection()
    internal.providersRetry = true
    const before = providers

    service.emitState("connected")
    await Bun.sleep(0)

    expect(providers).toBe(before + 1)
  })

  it("does not refetch providers on connect when none are pending", async () => {
    const service = connection()
    const internal = provider(service)
    let providers = 0
    stub(internal)
    internal.fetchAndSendProviders = async () => {
      providers++
    }
    await internal.initializeConnection()
    const before = providers

    service.emitState("connected")
    await Bun.sleep(0)

    expect(providers).toBe(before)
  })
})
