/**
 * Background job list of the current session.
 *
 * One poller per foreground chat view asks the extension for the job list.
 * Readers only listen to the replies, so the dock stack, the Stop tooltip, and
 * the swarm board share one request stream.
 */

import { createComputed, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { useServer } from "../../context/server"
import { useSession } from "../../context/session"
import { useVSCode } from "../../context/vscode"
import type { BackgroundJobInfo } from "../../types/messages"
import { backgroundAgents, backgroundJobAgents, showBackgroundAgent, type BackgroundAgent } from "./background-agents"

// A late reply from a previous focus/session or a timed-out request must not
// overwrite the stack's newer snapshot. Other (e.g. cancellation) replies have no poll prefix.
const polls = new WeakMap<ReturnType<typeof useSession>, string>()
let revision = 0

export function pollBackgroundJobs() {
  const session = useSession()
  const vscode = useVSCode()
  const server = useServer()
  const visible = () => !document.hidden && document.hasFocus()
  const [foreground, setForeground] = createSignal(visible())
  const update = () => setForeground(visible())
  document.addEventListener("visibilitychange", update)
  window.addEventListener("focus", update)
  window.addEventListener("blur", update)
  onCleanup(() => {
    document.removeEventListener("visibilitychange", update)
    window.removeEventListener("focus", update)
    window.removeEventListener("blur", update)
  })

  const scope = createMemo(() => foreground() && vscode.active() && server.isConnected() && session.currentSessionID())
  createEffect(
    on(scope, (id) => {
      if (!id) return
      const busy = createMemo(() => session.status() === "busy" || session.status() === "retry")
      let pending: string | undefined
      let timer: number | undefined
      let failures = 0
      let changed = false

      const clear = () => {
        window.clearTimeout(timer)
        polls.delete(session)
        pending = undefined
      }
      const retry = () => {
        clear()
        if (++failures <= 3) timer = window.setTimeout(request, 1000 * 2 ** (failures - 1))
      }
      const request = () => {
        if (pending || !visible()) return
        window.clearTimeout(timer)
        changed = false
        pending = `poll:${++revision}`
        polls.set(session, pending)
        timer = window.setTimeout(retry, 10_000)
        vscode.postMessage({ type: "requestBackgroundJobs", sessionID: id, requestID: pending })
      }

      const unsub = vscode.onMessage((message) => {
        if (message.type !== "backgroundJobsLoaded" || message.sessionID !== id || message.requestID !== pending) return
        if (message.error) return retry()
        window.clearTimeout(timer)
        pending = undefined
        failures = 0
        const running = message.jobs.some((job) => job.status === "running")
        // A turn may have launched a job after this snapshot was requested.
        timer = window.setTimeout(request, running || changed ? 1000 : busy() ? 5000 : 30_000)
      })
      createEffect(
        on(
          busy,
          () => {
            changed = true
            if (failures > 0 && failures <= 3) return
            failures = 0
            request()
          },
          { defer: true },
        ),
      )
      request()
      onCleanup(() => {
        unsub()
        clear()
      })
    }),
  )
}

/**
 * The background agents of the current session that are not dismissed.
 *
 * Job status is the source of truth. Child session status is the fallback
 * until a successful reply arrives, because a webview does not
 * always receive status for every child session.
 */
export function useBackgroundAgents() {
  const session = useSession()
  const vscode = useVSCode()
  const [jobs, setJobs] = createSignal<BackgroundJobInfo[]>()
  createEffect(on(session.currentSessionID, () => setJobs(undefined), { defer: true }))
  onCleanup(
    vscode.onMessage((message) => {
      if (message.type !== "backgroundJobsLoaded") return
      if (message.sessionID !== session.currentSessionID()) return
      // Cancellation and other non-poll replies are also valid job snapshots.
      if (message.error || (message.requestID.startsWith("poll:") && polls.get(session) !== message.requestID)) return
      setJobs(message.jobs)
    }),
  )
  const next = createMemo(() => {
    const id = session.currentSessionID()
    if (!id) return []
    const list = jobs()
    if (!list) return backgroundAgents(session.getSessionToolParts(id), session.allStatusMap())
    const hidden = session.dismissedBackgroundJobs(id)
    return backgroundJobAgents(list, id, session.scopedPermissions(id), session.scopedQuestions(id)).filter((agent) =>
      showBackgroundAgent(agent, hidden),
    )
  })
  // Every poll reply builds new agent objects. Reconciling by ID keeps each
  // agent the same object while it exists, so lists keyed by reference keep
  // their rows, and a row changes only the fields that changed. Without
  // this, every reply would rebuild each row and restart its animations.
  const [store, setStore] = createStore<{ list: BackgroundAgent[] }>({ list: [] })
  createComputed(() => setStore("list", reconcile(next(), { key: "id" })))
  return () => store.list
}
