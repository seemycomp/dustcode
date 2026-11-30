/**
 * WorkingIndicator component
 * Shows a spinner, status text, and elapsed time counter while the agent is active.
 * Matches the v1.0.25 working indicator UX.
 *
 * The transcript or standalone dock decides visibility through `showsWorking`.
 */

import { type Component, Show, createSignal, createEffect, createMemo, onCleanup } from "solid-js"
import { Spinner } from "@kilocode/kilo-ui/spinner"
import { Button } from "@kilocode/kilo-ui/button"
import { useSession } from "../../context/session"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import { StatusText } from "./StatusText"
import { tracksElapsed } from "./working-indicator-utils"
import { active as activeTiming, running } from "../../context/session-timing"
import { scheduledSince } from "../../context/session-wakeup"

interface WorkingIndicatorProps {
  onScrollToBottom?: () => void
  onStop?: () => void
}

const SLOW_SEARCH_SECONDS = 10

export const WorkingIndicator: Component<WorkingIndicatorProps> = (props) => {
  const session = useSession()
  const language = useLanguage()
  const vscode = useVSCode()

  const [now, setNow] = createSignal(Date.now())
  const [retryCountdown, setRetryCountdown] = createSignal(0)
  const [pending, setPending] = createSignal<string>()
  const [error, setError] = createSignal<string>()
  const goal = () => running(session.currentSession()?.goal, session.status(), session.closeReason())
  const scheduled = () => {
    if (session.status() !== "idle" || session.submitting()) return undefined
    return scheduledSince(session.currentSessionID())
  }

  const search = createMemo(() => (session.status() === "busy" ? session.searchSince() : undefined))
  const clock = createMemo(() => {
    const start = search()
    if (start !== undefined) return { active: 0, since: start }
    const since = scheduled()
    if (since !== undefined) return { active: 0, since }
    const timing = session.busyTiming()
    if (tracksElapsed(session.status(), session.submitting(), timing, goal())) return timing
  })

  createEffect(() => {
    const timing = clock()
    if (!timing) return
    setNow(Date.now())

    // A paused turn (parked on a permission/question) has no running stretch to
    // tick — the counter holds its value until the family is cleared.
    if (timing.since === undefined) return

    const id = setInterval(() => setNow(Date.now()), 1000)

    onCleanup(() => clearInterval(id))
  })

  const elapsed = createMemo(() => {
    const timing = clock()
    return timing ? Math.floor(activeTiming(timing, now()) / 1000) : 0
  })

  const wait = createMemo(() => {
    const info = session.statusInfo()
    return `${session.currentSessionID()}:${info.type === "retry" ? `${info.attempt}:${info.next}` : info.type}`
  })
  createEffect(() => {
    // Stream updates may replace status objects without starting a new wait.
    wait()
    setPending(undefined)
    setError(undefined)
  })

  onCleanup(
    vscode.onMessage((message) => {
      if (
        message.type !== "sessionRetryResult" ||
        message.sessionID !== session.currentSessionID() ||
        message.requestID !== pending()
      )
        return
      setPending(undefined)
      setError(message.accepted ? undefined : message.error || "Retry wait is no longer active")
    }),
  )

  const retry = () => {
    const sessionID = session.currentSessionID()
    const info = session.statusInfo()
    if (!sessionID || info.type !== "retry" || pending()) return
    const requestID = crypto.randomUUID()
    setPending(requestID)
    setError(undefined)
    vscode.postMessage({ type: "retrySession", sessionID, requestID, attempt: info.attempt, next: info.next })
  }

  createEffect(() => {
    const info = session.statusInfo()
    if (info.type !== "retry") {
      setRetryCountdown(0)
      return
    }

    const target = info.next
    setRetryCountdown(Math.max(0, Math.ceil((target - Date.now()) / 1000)))

    const id = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((target - Date.now()) / 1000))
      setRetryCountdown(remaining)
      if (remaining <= 0) clearInterval(id)
    }, 1000)

    onCleanup(() => clearInterval(id))
  })

  // Memoized so an unchanged label never reaches `StatusText`: the status is
  // recomputed on every streamed part, and each pass through would otherwise
  // replay the swap animation.
  const statusText = createMemo(() => {
    const info = session.statusInfo()
    if (info.type === "retry") return info.message || language.t("session.status.retry")
    if (info.type === "offline") return info.message || language.t("session.status.offline")
    if (scheduled() !== undefined) return language.t("session.tabs.switcher.scheduled")
    return session.statusText() ?? language.t("ui.sessionTurn.status.thinking")
  })

  const formatElapsed = () => {
    const s = elapsed()
    if (s < 60) return `${s}s`
    const m = Math.floor(s / 60)
    const rem = s % 60
    return `${m}m ${rem}s`
  }

  const isRetrying = () => session.statusInfo().type === "retry"

  const handleCancelRetry = () => {
    const sid = session.currentSessionID()
    if (sid) {
      vscode.postMessage({ type: "abort", sessionID: sid, scope: "session" })
    }
  }

  return (
    <div class="working-indicator">
      <Button variant="ghost" size="small" class="working-indicator-scroll" onClick={() => props.onScrollToBottom?.()}>
        <Spinner />
        <StatusText text={statusText()} />
        {/* Kept out of the label: a countdown inside the morphing text would swap it
            once a second, and every tick would read as a new status. */}
        <Show when={isRetrying() && retryCountdown() > 0}>
          <span class="working-count">({retryCountdown()}s)</span>
        </Show>
        {/* Laid out for the whole turn and only faded until the first tick: mounting
            the counter a second in shifted the whole cluster sideways. */}
        <Show when={clock()}>
          <span class="working-elapsed" data-empty={elapsed() > 0 ? undefined : ""}>
            {formatElapsed()}
          </span>
        </Show>
        <span class="sr-only">{language.t("session.messages.scrollToBottom")}</span>
      </Button>
      <Show when={search() !== undefined && elapsed() >= SLOW_SEARCH_SECONDS}>
        <div class="working-search-wait">
          <span role="status">{language.t("session.status.waitingForSearchResults")}</span>
          <Show when={props.onStop}>
            <Button variant="secondary" size="small" onClick={() => props.onStop?.()}>
              {language.t("prompt.action.stop")}
            </Button>
          </Show>
        </div>
      </Show>
      <Show when={isRetrying()}>
        <Button variant="secondary" size="small" onClick={retry} disabled={!!pending()} class="working-retry">
          {language.t("common.retry")}
        </Button>
        <Button
          variant="secondary"
          size="small"
          onClick={handleCancelRetry}
          class="working-cancel"
          style={{ "font-weight": "600", color: "var(--vscode-errorForeground, #f85149)" }}
        >
          {language.t("ui.sessionTurn.cancel") || "Cancel"}
        </Button>
      </Show>
      <Show when={error()}>
        <span class="working-error" role="alert">
          {error()}
        </span>
      </Show>
    </div>
  )
}
