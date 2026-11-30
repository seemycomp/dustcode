import { type ChildProcess } from "child_process"
import { spawn } from "../../util/process"
import * as crypto from "crypto"
import * as fs from "fs"
import * as path from "path"
import * as vscode from "vscode"
import { resolveLocalBwrapEnv, resolveTreeSitterEnv } from "./cli-resources"
import { t } from "./i18n"
import { ensureServerCwd, scanServerPort } from "./server-utils"
import { environment } from "../../isolation"

export interface ServerInstance {
  port: number
  password: string
  process: ChildProcess
}

const STARTUP_TIMEOUT_SECONDS = 30
const STARTUP_OUTPUT_LIMIT = 1024
const STARTUP_STDERR_LIMIT = 16 * 1024

type WorkspaceFolderLike = { uri: { fsPath: string } }
type ServerExitListener = (code: number | null, signal: NodeJS.Signals | null) => void

export function resolveServerCwd(folders: readonly WorkspaceFolderLike[] | undefined, storage: string): string {
  return folders?.[0]?.uri.fsPath ?? storage
}

export function resolveIndexingEnv(folders: readonly WorkspaceFolderLike[] | undefined): Record<string, string> {
  if (folders && folders.length > 0) return {}
  return { KILO_DISABLE_CODEBASE_INDEXING: "vscode-no-workspace" }
}

export function resolveManagedServerEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...environment(env),
    KILO_DISABLE_CHANNEL_DB: "true",
    // VS Code does not consume the backend's file.watcher.updated events.
    KILO_EXPERIMENTAL_DISABLE_FILEWATCHER: "true",
  }
}

export function resolveClaudeMigrationEnv(env: NodeJS.ProcessEnv, enabled: boolean): string {
  return env.KILO_EXPERIMENTAL_CLAUDE_MIGRATION ?? String(enabled)
}

export class ServerManager {
  private readonly lifetime = new AbortController()
  private instance: ServerInstance | null = null
  private startupPromise: Promise<ServerInstance> | null = null

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly onExit?: ServerExitListener,
    private readonly env?: () => Promise<Record<string, string>>,
  ) {}

  /**
   * Get or start the server instance
   */
  async getServer(): Promise<ServerInstance> {
    this.lifetime.signal.throwIfAborted()
    console.log("[Dustcode] ServerManager: 🔍 getServer called")
    if (this.instance) {
      console.log("[Dustcode] ServerManager: ♻️ Returning existing instance:", { port: this.instance.port })
      return this.instance
    }

    if (this.startupPromise) {
      console.log("[Dustcode] ServerManager: ⏳ Startup already in progress, waiting...")
      return this.startupPromise
    }

    console.log("[Dustcode] ServerManager: 🚀 Starting new server instance...")
    this.startupPromise = this.startServer()
    try {
      return await this.startupPromise
    } finally {
      this.startupPromise = null
    }
  }

  private async startServer(): Promise<ServerInstance> {
    const password = crypto.randomBytes(32).toString("hex")
    const cliPath = this.getCliPath()
    console.log("[Dustcode] ServerManager: 📍 CLI path:", cliPath)
    console.log("[Dustcode] ServerManager: 🔐 Generated password (length):", password.length)

    // Verify the CLI binary exists
    if (!fs.existsSync(cliPath)) {
      throw new Error(
        `CLI binary not found at expected path: ${cliPath}. Please ensure the CLI is built and bundled with the extension.`,
      )
    }

    const stat = fs.statSync(cliPath)
    console.log("[Dustcode] ServerManager: 📄 CLI isFile:", stat.isFile())
    console.log("[Dustcode] ServerManager: 📄 CLI mode (octal):", (stat.mode & 0o777).toString(8))

    const signal = this.lifetime.signal
    const canceled = Promise.withResolvers<never>()
    const abort = () => canceled.reject(signal.reason)
    signal.addEventListener("abort", abort, { once: true })
    try {
      const extraEnv = await Promise.race([this.env?.(), canceled.promise])
      signal.throwIfAborted()
      const server = await this.wait(this.spawn(cliPath, password, extraEnv), cliPath, password)
      signal.throwIfAborted()
      return server
    } finally {
      signal.removeEventListener("abort", abort)
    }
  }

  private spawn(cliPath: string, password: string, extraEnv?: Record<string, string>): ChildProcess {
    console.log("[Dustcode] ServerManager: 🎬 Spawning CLI process:", cliPath, ["serve", "--port", "0"])
    const cfg = vscode.workspace.getConfiguration("dustcode")
    const claudeCompat = cfg.get<boolean>("claudeCodeCompat", false)
    const claudeMigration = resolveClaudeMigrationEnv(
      { ...environment(), ...(extraEnv ?? {}) },
      cfg.get<boolean>("experimental.claudeMigration", false),
    )
    // Pin cwd so the CLI doesn't inherit the extension host's cwd ("/" under F5 debug)
    // or "$HOME" in empty VS Code windows.
    const folders = vscode.workspace.workspaceFolders
    const spawnCwd = resolveServerCwd(folders, this.context.globalStorageUri.fsPath)
    ensureServerCwd(spawnCwd)
    const indexingEnv = resolveIndexingEnv(folders)
    const localCli =
      this.context.extensionMode === vscode.ExtensionMode.Development ||
      fs.existsSync(path.join(this.context.extensionPath, "bin", ".cli-version"))
    const bwrapEnv = resolveLocalBwrapEnv(this.context.extensionPath, localCli)
    // TLS / corporate-proxy support:
    //   - Default NODE_USE_SYSTEM_CA=1 so the bundled Bun CLI trusts the OS
    //     trust store (Windows cert store, macOS keychain, Linux /etc/ssl).
    //     Mirrors VS Code's `http.systemCertificates` default (true).
    //   - Allow users behind MITM proxies to point at a custom CA bundle via
    //     `kilo-code.new.extraCaCerts` (NODE_EXTRA_CA_CERTS).
    //   - Honor VS Code's `http.proxyStrictSSL=false` as an explicit opt-out
    //     from verification, matching what VS Code already does for its own
    //     requests. Users explicitly set that; we don't flip it ourselves.
    // All three are overridable by the user's environment.
    const extraCaCerts = cfg.get<string>("extraCaCerts", "").trim()
    const proxyStrictSSL = vscode.workspace.getConfiguration("http").get<boolean>("proxyStrictSSL", true)
    return spawn(cliPath, ["serve", "--port", "0"], {
      cwd: spawnCwd,
      env: {
        NODE_USE_SYSTEM_CA: "1",
        ...(extraCaCerts && { NODE_EXTRA_CA_CERTS: extraCaCerts }),
        ...(!proxyStrictSSL && { NODE_TLS_REJECT_UNAUTHORIZED: "0" }),
        ...resolveManagedServerEnv(process.env),
        // VS Code's http.proxy / http.noProxy settings are not reflected in
        // process.env, so spawned children bypass the user's configured proxy
        // and fail behind corporate firewalls. Forward them as the standard
        // HTTP_PROXY / HTTPS_PROXY / NO_PROXY env vars that Bun's fetch and
        // most HTTP clients already respect.
        ...buildProxyEnv(),
        // Force mimalloc (the allocator Bun ships with) to return freed pages
        // to the OS immediately instead of retaining them in its arenas.
        // Agent Manager polls Git in the host, but CLI tools still use piped
        // children, where allocator retention is particularly visible on Windows.
        // See oven-sh/bun#18265 and Jarred's workaround note in #21560.
        MIMALLOC_PURGE_DELAY: "0",
        KILO_SERVER_PASSWORD: password,
        // The CLI watches this PID and exits if the extension host is hard-killed without a
        // chance to run dispose(), so it is never orphaned. See parent-watchdog.ts.
        KILO_PARENT_PID: String(process.pid),
        KILO_CLIENT: "vscode",
        KILO_ENABLE_QUESTION_TOOL: "true",
        KILOCODE_FEATURE: "vscode-extension",
        ...indexingEnv,
        KILO_TELEMETRY_LEVEL: "off",
        KILO_APP_NAME: "dustcode",
        KILO_EDITOR_NAME: vscode.env.appName,
        KILO_PLATFORM: "vscode",
        KILO_MACHINE_ID: vscode.env.machineId,
        KILO_APP_VERSION: this.context.extension.packageJSON.version,
        KILO_VSCODE_VERSION: vscode.version,
        KILOCODE_VERSION: this.context.extension.packageJSON.version,
        KILOCODE_EDITOR_NAME: `${vscode.env.appName} ${vscode.version}`,
        ...(!claudeCompat && { KILO_DISABLE_CLAUDE_CODE: "true" }),
        ...resolveTreeSitterEnv(this.context.extensionPath),
        ...bwrapEnv,
        ...extraEnv,
        KILO_EXPERIMENTAL_CLAUDE_MIGRATION: claudeMigration,
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    })
  }

  private wait(serverProcess: ChildProcess, cliPath: string, password: string): Promise<ServerInstance> {
    return new Promise((resolve, reject) => {
      console.log("[Dustcode] ServerManager: 📦 Process spawned with PID:", serverProcess.pid)

      let output = ""
      // Copy the prefix so a short diagnostic never pins a larger incoming chunk.
      let stderr: Buffer | null = Buffer.alloc(STARTUP_STDERR_LIMIT)
      let used = 0
      const capture = (chunk: Buffer) => {
        if (stderr) used += chunk.copy(stderr, used)
      }
      const cleanup = () => {
        clearTimeout(timer)
        this.lifetime.signal.removeEventListener("abort", abort)
        serverProcess.stderr?.off("data", capture)
        stderr = null
        output = ""
      }
      const fail = (message: string, lines: string[] = []) => {
        if (!stderr) return
        const { userMessage, userDetails } = toErrorMessage(
          message,
          [...lines, stderr.toString("utf8", 0, used)],
          cliPath,
        )
        cleanup()
        reject(new ServerStartupError(userMessage, userDetails))
      }
      const abort = () => {
        cleanup()
        reject(this.lifetime.signal.reason)
        ServerManager.stop(serverProcess)
      }
      this.lifetime.signal.addEventListener("abort", abort, { once: true })
      const timer = setTimeout(() => {
        console.error(`[Dustcode] ServerManager: ⏰ Server startup timeout (${STARTUP_TIMEOUT_SECONDS}s)`)
        fail(t("server.startupTimeout", { seconds: STARTUP_TIMEOUT_SECONDS }))
        ServerManager.stop(serverProcess)
      }, STARTUP_TIMEOUT_SECONDS * 1000)

      serverProcess.stdout?.on("data", (data: Buffer) => {
        const chunk = data.toString()
        console.log("[Dustcode] ServerManager: 📥 CLI Server stdout:", chunk)
        if (!stderr) return
        const state = scanServerPort(output, chunk, STARTUP_OUTPUT_LIMIT)
        output = state.output
        const port = state.port
        if (port !== null) {
          cleanup()
          console.log("[Dustcode] ServerManager: 🎯 Port detected:", port)
          // Hand ownership to dispose() before waking any startup waiter.
          this.instance = { port, password, process: serverProcess }
          resolve(this.instance)
        }
      })

      serverProcess.stderr?.on("data", (data: Buffer) => {
        const errorOutput = data.toString()
        console.error("[Dustcode] ServerManager: ⚠️ CLI Server stderr:", errorOutput)
      })
      serverProcess.stderr?.on("data", capture)

      serverProcess.on("error", (err: NodeJS.ErrnoException) => {
        console.error("[Dustcode] ServerManager: ❌ Process error:", err)
        if (stderr) {
          const spawnErr = err as NodeJS.ErrnoException & { spawnargs?: string[] }
          const code = err.code || err.name || "UNKNOWN"
          const header = t("server.spawnFailed", { code })
          const lines = [
            `Error: ${err.message}`,
            ...(err.code ? [`Code: ${err.code}`] : []),
            ...(err.errno !== undefined ? [`Errno: ${err.errno}`] : []),
            ...(err.syscall ? [`Syscall: ${err.syscall}`] : []),
            ...(err.path ? [`Path: ${err.path}`] : []),
            ...(Array.isArray(spawnErr.spawnargs) ? [`Spawn args: ${JSON.stringify(spawnErr.spawnargs)}`] : []),
          ]
          fail(header, lines)
        }
      })

      serverProcess.on("exit", (code, signal) => {
        console.warn("[Dustcode] ServerManager: 🛑 Process exited:", { code, signal })
        if (this.instance?.process === serverProcess) {
          this.instance = null
          this.onExit?.(code, signal)
        }
        if (stderr) {
          const msg = signal
            ? t("server.processSignaled", { signal })
            : t("server.processExited", { code: code ?? "unknown" })
          fail(msg)
        }
      })
    })
  }

  private getCliPath(): string {
    // Always use the bundled binary from the extension directory
    const binName = process.platform === "win32" ? "kilo.exe" : "kilo"
    const cliPath = path.join(this.context.extensionPath, "bin", binName)
    console.log("[Dustcode] ServerManager: 📦 Using CLI path:", cliPath)
    return cliPath
  }

  /**
   * Kill a process and its entire process group.
   * On Unix, we send the signal to -pid (negative) to reach the whole group.
   * On Windows, process.kill() on the child handle is sufficient.
   */
  private static killProcess(proc: ChildProcess, signal: NodeJS.Signals = "SIGTERM"): void {
    if (proc.pid === undefined || proc.exitCode !== null || proc.signalCode !== null) {
      return
    }
    try {
      if (process.platform !== "win32") {
        // Negative PID targets the entire process group
        process.kill(-proc.pid, signal)
      } else {
        proc.kill(signal)
      }
    } catch {
      // Process already gone — ignore
    }
  }

  dispose(): void {
    const proc = this.instance?.process
    this.instance = null
    this.lifetime.abort(new Error("Server manager disposed"))
    if (proc) ServerManager.stop(proc)
  }

  private static stop(proc: ChildProcess): void {
    console.log("[Dustcode] ServerManager: 🔴 Disposing — sending SIGTERM to process group, PID:", proc.pid)
    ServerManager.killProcess(proc, "SIGTERM")

    // SIGKILL fallback after 5s. Ensures the process tree dies even if SIGTERM is ignored
    // or Instance.disposeAll() hangs past the serve.ts shutdown timeout.
    const timer = setTimeout(() => {
      if (proc.exitCode === null && proc.signalCode === null) {
        console.warn("[Dustcode] ServerManager: ⚠️ Process did not exit after SIGTERM, sending SIGKILL")
        ServerManager.killProcess(proc, "SIGKILL")
      }
    }, 5000)
    // unref so this timer doesn't prevent the extension host from exiting
    timer.unref()
    proc.once("exit", () => clearTimeout(timer))
  }
}

export class ServerStartupError extends Error {
  readonly userMessage: string
  readonly userDetails: string
  constructor(userMessage: string, userDetails: string) {
    super(userDetails)
    this.name = "ServerStartupError"
    this.userMessage = userMessage
    this.userDetails = userDetails
  }
}

function stripAnsi(str: string): string {
  return str.replace(/\x1b\[[0-9;]*m/g, "")
}

/**
 * Translate VS Code's `http.proxy` / `http.noProxy` / `http.proxySupport`
 * settings into the standard proxy env vars, so the spawned CLI honors the
 * user's proxy configuration. Returns an empty object when no override is
 * needed, so callers can spread unconditionally.
 *
 * `http.proxySupport: "off"` is VS Code's opt-in way to disable proxy support
 * entirely; when set, we explicitly clear the env vars so ambient shell
 * HTTP_PROXY/http_proxy doesn't leak into the spawned child.
 */
export function buildProxyEnv(): Record<string, string> {
  const httpConfig = vscode.workspace.getConfiguration("http")
  const proxyInfo = httpConfig.inspect<string>("proxy")
  const noProxyInfo = httpConfig.inspect<string[]>("noProxy")
  const proxySupport = httpConfig.get<string>("proxySupport")

  if (proxySupport === "off") {
    return { HTTP_PROXY: "", HTTPS_PROXY: "", NO_PROXY: "", http_proxy: "", https_proxy: "", no_proxy: "" }
  }

  const proxy = httpConfig.get<string>("proxy")
  const noProxy = httpConfig.get<string[]>("noProxy")
  const proxySet =
    proxyInfo !== undefined &&
    [
      proxyInfo.globalValue,
      proxyInfo.workspaceValue,
      proxyInfo.workspaceFolderValue,
      proxyInfo.globalLanguageValue,
      proxyInfo.workspaceLanguageValue,
      proxyInfo.workspaceFolderLanguageValue,
    ].some((value) => value !== undefined)
  const noProxySet =
    noProxyInfo !== undefined &&
    [
      noProxyInfo.globalValue,
      noProxyInfo.workspaceValue,
      noProxyInfo.workspaceFolderValue,
      noProxyInfo.globalLanguageValue,
      noProxyInfo.workspaceLanguageValue,
      noProxyInfo.workspaceFolderLanguageValue,
    ].some((value) => value !== undefined)
  const env: Record<string, string> = {}
  if (proxy && proxy.trim() !== "") {
    env.HTTP_PROXY = proxy
    env.HTTPS_PROXY = proxy
    env.http_proxy = proxy
    env.https_proxy = proxy
  }
  if (proxySet && proxy !== undefined && proxy.trim() === "") {
    env.HTTP_PROXY = ""
    env.HTTPS_PROXY = ""
    env.http_proxy = ""
    env.https_proxy = ""
  }
  if (Array.isArray(noProxy) && noProxy.length > 0) {
    env.NO_PROXY = noProxy.join(",")
    env.no_proxy = noProxy.join(",")
  }
  if (noProxySet && Array.isArray(noProxy) && noProxy.length === 0) {
    env.NO_PROXY = ""
    env.no_proxy = ""
  }
  return env
}

export function toErrorMessage(
  error: string,
  stderrLines: string[],
  cliPath?: string,
): {
  userMessage: string
  userDetails: string
  error: string
} {
  let lines = stderrLines.flatMap((line) => line.split("\n"))

  const message = lines.map((line) => stripAnsi(line).match(/Error:\s+(\S.*)/)?.[1]).find(Boolean)
  const userMessage =
    message?.trim() ?? stripAnsi([...lines].reverse().find((line) => line.trim() !== "") ?? error).trim()

  lines = [error, ...lines]
  if (cliPath && cliPath.trim() !== "") {
    lines = [`CLI path: ${cliPath}`, ...lines]
  }

  const detailsText = lines.map(stripAnsi).join("\n").trim()

  return {
    userMessage,
    userDetails: detailsText,
    error,
  }
}
