import { describe, expect, it } from "bun:test"

// vscode mock is provided by the shared preload (tests/setup/vscode-mock.ts)
const { KiloProvider } = await import("../../src/KiloProvider")

type State = "connecting" | "connected" | "disconnected" | "error"

type Internals = {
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
  fetchAndSendNotifications: () => Promise<void>
  seedSessionStatusMap: () => Promise<void>
  sendNotificationSettings: () => void
  startStatsPolling: () => void
}

function connection(online = true, custom?: unknown) {
  let listener: ((state: State, error?: Error) => void) | undefined
  const client = custom ?? { kilo: { profile: async () => ({ data: null }) } }
  return {
    emitState(next: State) {
      if (!listener) throw new Error("expected a connection state subscription")
      listener(next)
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
