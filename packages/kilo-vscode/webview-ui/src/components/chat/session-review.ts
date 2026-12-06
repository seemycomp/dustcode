import { createEffect, createSignal, on, onCleanup, type Accessor } from "solid-js"
import { useVSCode } from "../../context/vscode"
import type { WorktreeFileDiff } from "../../types/messages"
import { useLanguage } from "../../context/language"

type File = WorktreeFileDiff & { reviewStatus: "pending" | "accepted" | "rejected"; rejectable: boolean }

export function createSessionReview(
  id: Accessor<string | null | undefined>,
  status: Accessor<string>,
  enabled: Accessor<boolean> = () => true,
  scope: Accessor<string | undefined> = () => undefined,
) {
  const vscode = useVSCode()
  const { t } = useLanguage()
  const [files, setFiles] = createSignal<File[]>([])
  const [loading, setLoading] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [revision, setRevision] = createSignal("")
  const [count, setCount] = createSignal<number>()
  const [open, expand] = createSignal(false)
  const [visible, setVisible] = createSignal(document.visibilityState !== "hidden")
  let pending: string | undefined
  let queued = false
  let stale = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const clear = () => {
    clearTimeout(timer)
    pending = undefined
    queued = false
    stale = false
    setFiles([])
    setRevision("")
    setLoading(false)
    setBusy(false)
    setError(undefined)
  }
  const request = (action?: "accept" | "accept-all" | "reject" | "undo-all", file?: string) => {
    const sessionID = id()
    if (!open() || !visible() || !enabled() || !sessionID) return
    if (pending) {
      if (!action) queued = true
      return
    }
    if (action && (!revision() || status() !== "idle")) return
    const requestId = crypto.randomUUID()
    pending = requestId
    setError(undefined)
    if (action) setBusy(true)
    else setLoading(true)
    timer = setTimeout(() => {
      if (pending !== requestId) return
      pending = undefined
      queued = false
      setLoading(false)
      setBusy(false)
      setRevision("")
      setCount(undefined)
      setError(t("review.sessionTimeout"))
    }, 30_000)
    vscode.postMessage(
      action
        ? { type: "sessionReview.decide", sessionID, requestId, revision: revision(), action, file }
        : { type: "sessionReview.load", sessionID, requestId },
    )
  }
  const unsubscribe = vscode.onMessage((message) => {
    if (message.type !== "sessionReview.result" || message.sessionID !== id() || message.requestId !== pending) return
    if (timer) clearTimeout(timer)
    pending = undefined
    setLoading(false)
    setBusy(false)
    if (message.error) {
      queued = false
      setError(message.error)
      setRevision("")
      setCount(undefined)
      return
    }
    setFiles(message.files ?? [])
    setCount(message.files?.length ?? 0)
    setRevision(message.revision ?? "")
    if (queued) {
      queued = false
      refreshVisible()
    }
  })
  // A sidebar can remain visible in a background VS Code window. Defer its
  // automatic refresh until the user comes back, even if the agent finishes.
  const refreshVisible = () => {
    if (!open()) return
    stale = !visible() || !document.hasFocus()
    if (!stale) request()
  }
  createEffect(
    on([id, enabled, scope], () => {
      setCount(undefined)
      expand(false)
      clear()
    }),
  )
  // No idle polling. A disclosed review refreshes on return or after a turn;
  // external edits are also revalidated by the host before every decision.
  createEffect(
    on(open, (expanded) => {
      if (expanded) request()
    }),
  )
  createEffect(
    on(
      status,
      (state) => {
        setCount(undefined)
        if (state === "idle") refreshVisible()
      },
      { defer: true },
    ),
  )
  const visibility = () => {
    setVisible(document.visibilityState !== "hidden")
    refreshVisible()
  }
  const focus = () => {
    if (stale) refreshVisible()
  }
  document.addEventListener("visibilitychange", visibility)
  window.addEventListener("focus", focus)
  onCleanup(() => {
    unsubscribe()
    document.removeEventListener("visibilitychange", visibility)
    window.removeEventListener("focus", focus)
    clearTimeout(timer)
  })
  const toggle = () => {
    if (!enabled() || !id() || busy()) return
    if (open()) clear()
    expand(!open())
  }
  return { open, toggle, count, files, loading, busy, error, revision, refresh: () => request(), decide: request }
}
