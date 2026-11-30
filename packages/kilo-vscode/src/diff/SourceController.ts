import { hashFileDiffs } from "./shared/hash"
import { DIFF_POLL_INTERVAL_MS } from "./polling"
import type { DiffSource, DiffSourceCapabilities, DiffSourceDescriptor, DiffSourceNotice } from "./sources/types"
import type { DiffFile } from "./types"
import type { PanelContext } from "./types"

type Messages = {
  available?: (descriptors: DiffSourceDescriptor[], id: string, revision: string) => unknown
  capabilities?: (capabilities: DiffSourceCapabilities) => unknown
  loading?: (source: DiffSource, loading: boolean) => unknown
  diffs: (source: DiffSource, diffs: DiffFile[]) => unknown
  notice?: (source: DiffSource, notice: DiffSourceNotice | undefined) => unknown
  diffFile: (source: DiffSource | undefined, file: string, diff: DiffFile | null) => unknown
  revertFileResult: (
    source: DiffSource | undefined,
    file: string,
    result: { ok: boolean; message: string; requestId?: string; revision?: string },
  ) => unknown
  unsupportedRevert: (source: DiffSource | undefined, file: string) => unknown
  error?: (source: DiffSource, message?: string) => unknown
  ready?: (source: DiffSource, revision: string) => unknown
}

type ActivateOptions = { poll?: boolean; fetch?: boolean }

const viewerMessages: Messages = {
  available: (descriptors, id, revision) => ({
    type: "setAvailableSources",
    descriptors,
    currentId: id,
    revision,
  }),
  capabilities: (capabilities) => ({
    type: "diffViewer.capabilities",
    capabilities,
  }),
  loading: (_source, loading) => ({ type: "diffViewer.loading", loading }),
  diffs: (_source, diffs) => ({ type: "diffViewer.diffs", diffs }),
  notice: (_source, notice) => ({ type: "diffViewer.notice", notice }),
  diffFile: (_source, file, diff) => ({ type: "diffViewer.diffFile", file, diff }),
  revertFileResult: (_source, file, result) => ({
    type: "diffViewer.revertFileResult",
    file,
    status: result.ok ? "success" : "error",
    message: result.message,
    requestId: result.requestId ?? "",
    revision: result.revision,
  }),
  error: (_source, message) => ({ type: "diffViewer.error", message }),
  ready: (_source, revision) => ({ type: "diffViewer.ready", revision }),
  unsupportedRevert: (_source, file) => ({
    type: "diffViewer.revertFileResult",
    file,
    status: "error",
    message: "Revert is not supported for the current source",
    requestId: "",
  }),
}

/**
 * Owns the active DiffSource for a panel: builds it via the injected `build`
 * function, runs an initial fetch, and then polls with idle backoff and
 * hash-dedup. Posts loading / diffs / notice messages to the webview, and
 * disposes the source on swap or teardown.
 *
 * Sources are declarative — they only implement `fetch()` (and optionally
 * `fetchFile` / `revert` / `dispose`). All lifecycle, polling, and message
 * posting lives here so that concrete sources can be plain factory functions
 * with closure state instead of classes with a `post`/`start`/`dispose` dance.
 *
 * Stale results are filtered via an internal epoch counter that bumps on
 * every stop/activate, so in-flight fetches from a disposed source are
 * dropped.
 */
export class SourceController {
  private ctx: PanelContext | undefined
  private activeId: string | undefined
  private active: DiffSource | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private delay = DIFF_POLL_INTERVAL_MS
  private lastHash: string | undefined
  private epoch = 0
  private revision = crypto.randomUUID()
  private loaded = false
  private visible = true
  private options: ActivateOptions = {}
  private readonly fetches = new Map<DiffSource, Promise<boolean>>()

  constructor(
    private readonly build: (id: string, ctx: PanelContext) => DiffSource,
    private readonly listAvailable: (ctx: PanelContext) => DiffSourceDescriptor[],
    private readonly post: (msg: unknown) => void,
    private readonly messages: Messages = viewerMessages,
    private readonly background: (task: () => void) => void = (task) => task(),
  ) {}

  setContext(ctx: PanelContext): void {
    this.loaded = false
    this.revision = crypto.randomUUID()
    this.ctx = ctx
  }

  get currentId(): string | undefined {
    return this.activeId
  }

  get isPolling(): boolean {
    return this.timer !== undefined
  }

  async setVisible(visible: boolean): Promise<void> {
    if (this.visible === visible) return
    this.visible = visible
    if (!visible) {
      this.stopPolling()
      return
    }
    await this.resume()
  }

  /** Dispose the active source and bump the epoch so in-flight fetches are dropped. */
  stop(): void {
    this.loaded = false
    this.epoch++
    this.revision = crypto.randomUUID()
    this.stopPolling()
    this.fetches.clear()
    this.active?.dispose?.()
    this.active = undefined
    this.activeId = undefined
    this.lastHash = undefined
  }

  /**
   * Build, initial-fetch, and start polling source `id` in the current context.
   * Disposes any previously active source. Throws if the catalog can't build
   * the id — callers should catch and log.
   */
  async activate(id: string, opts: ActivateOptions = {}): Promise<void> {
    const ctx = this.ctx
    if (!ctx) return
    this.stop()
    this.activeId = id
    this.options = opts

    const source = this.build(id, ctx)
    this.active = source

    this.send(this.messages.available?.(this.listAvailable(ctx), id, this.revision))
    this.send(this.messages.capabilities?.(source.descriptor.capabilities))

    await this.resume()
  }

  /**
   * Rebuild the active source with current catalog state. Used when an
   * external setting changes (e.g. base branch override) and the source
   * needs to refetch with the new params, but the source id stays the same.
   * No-op when nothing is active.
   */
  async reactivate(): Promise<void> {
    const id = this.activeId
    if (!id) return
    await this.activate(id)
  }

  async revertFile(file: string, request?: { revision: string; requestId: string }): Promise<void> {
    const source = this.active
    if (request && (request.revision !== this.revision || !this.loaded)) {
      this.send(
        this.messages.revertFileResult(source, file, {
          ok: false,
          message: "The review source changed. Refresh before reverting.",
          ...request,
        }),
      )
      return
    }
    if (!source?.revert || !source.descriptor.capabilities.revert) {
      if (request) {
        this.send(
          this.messages.revertFileResult(source, file, {
            ok: false,
            message: "Revert is not supported for the current source",
            ...request,
          }),
        )
        return
      }
      this.send(this.messages.unsupportedRevert(source, file))
      return
    }

    const epoch = this.epoch
    const result = await source.revert(file).catch((err) => {
      const message = err instanceof Error ? err.message : String(err)
      return { ok: false, message }
    })
    this.send(this.messages.revertFileResult(source, file, { ...result, ...request }))
    // Push fresh diffs immediately after a successful revert so the webview
    // doesn't have to wait for the next polling tick.
    if (result.ok && this.epoch === epoch && this.active === source) {
      await this.fetch(source, epoch, true, true)
    }
  }

  /** Run an immediate fetch against the active source without changing polling state. */
  async refresh(): Promise<void> {
    const source = this.active
    if (!source) return
    const epoch = this.epoch
    await this.fetch(source, epoch, true, true)
  }

  /**
   * Lazy detail load for a single file. Forwards to the active source's
   * `fetchFile`. Posts `diff: null` when the source can't resolve the file
   * or doesn't support per-file detail, so the webview can clear its
   * pending-loading indicator either way.
   */
  async requestFile(file: string): Promise<void> {
    const source = this.active
    const epoch = this.epoch
    if (!source) return
    if (!source.fetchFile) {
      this.send(this.messages.diffFile(source, file, null))
      return
    }
    // Yield once so a worktree switch can advance the epoch before queued
    // detail work enters the shared Git semaphore.
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    if (this.epoch !== epoch) return
    const diff = await source.fetchFile(file).catch(() => null)
    if (this.epoch !== epoch) return
    this.send(this.messages.diffFile(source, file, diff))
  }

  dispose(): void {
    this.stop()
  }

  /**
   * Run one fetch against the source and post results. Returns whether the
   * controller should keep polling this source — false when the source
   * requests a stop or the epoch has moved on.
   */
  private async runFetch(source: DiffSource, epoch: number, initial: boolean): Promise<boolean> {
    if (initial) this.send(this.messages.loading?.(source, true))

    try {
      const result = await source.fetch()
      if (this.epoch !== epoch) return false
      this.send(this.messages.error?.(source))

      if (result.notice !== undefined) {
        this.send(this.messages.notice?.(source, result.notice))
      }

      const hash = hashFileDiffs(result.diffs)
      this.delay = initial || hash !== this.lastHash ? DIFF_POLL_INTERVAL_MS : Math.min(15_000, this.delay * 2)
      if (initial || hash !== this.lastHash) {
        this.lastHash = hash
        this.send(this.messages.diffs(source, result.diffs))
      }
      this.loaded = true
      this.send(this.messages.ready?.(source, this.revision))

      return !result.stopPolling
    } catch (err) {
      if (this.epoch !== epoch) return false
      // Surface fetch failures without terminating polling, so the next refresh can recover.
      console.log("[Dustcode] SourceController.fetch error", { initial, err })
      this.send(this.messages.error?.(source, err instanceof Error ? err.message : String(err)))
      return true
    } finally {
      if (initial && this.epoch === epoch) {
        this.send(this.messages.loading?.(source, false))
      }
    }
  }

  private send(msg: unknown): void {
    if (msg === undefined) return
    this.post(msg)
  }

  private async resume(): Promise<void> {
    const source = this.active
    const epoch = this.epoch
    if (!source || !this.visible || this.options.fetch === false) return
    const keep = await this.fetch(source, epoch, true)
    if (this.epoch !== epoch || this.active !== source || !this.visible) return
    if (this.options.poll !== false && keep) this.startPolling(source, epoch)
  }

  private startPolling(source: DiffSource, epoch: number): void {
    this.stopPolling()
    // Polling outlives the request that activated or resumed this source.
    this.background(() => {
      const timer = setTimeout(async () => {
        const keep = await this.fetch(source, epoch, false)
        // Hiding or switching the panel invalidates this chain, even mid-fetch.
        if (this.timer !== timer) return
        this.timer = undefined
        if (keep) this.startPolling(source, epoch)
      }, this.delay)
      this.timer = timer
    })
  }

  private stopPolling(): void {
    clearTimeout(this.timer)
    this.timer = undefined
  }

  private fetch(source: DiffSource, epoch: number, initial: boolean, force = false): Promise<boolean> {
    if (!this.visible) return Promise.resolve(false)
    const current = this.fetches.get(source)
    if (current && !force) return current
    if (current) {
      return current.then(() => {
        if (this.epoch !== epoch || this.active !== source) return false
        return this.fetch(source, epoch, initial)
      })
    }
    const work = this.runFetch(source, epoch, initial)
    this.fetches.set(source, work)
    const clear = () => {
      if (this.fetches.get(source) === work) this.fetches.delete(source)
    }
    void work.finally(clear).catch(() => undefined)
    return work
  }
}
