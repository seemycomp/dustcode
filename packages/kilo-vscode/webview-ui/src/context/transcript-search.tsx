import { createContext, useContext, createSignal, type Accessor, type ParentComponent } from "solid-js"

export interface SearchMatch {
  key: string
  /** Index (0-based) of this occurrence among all matches within the same row. */
  occurrence: number
  /** id of the message part this occurrence falls within, if it could be
   * attributed to one — lets highlighting scan just that part's DOM subtree
   * instead of every element in the row. */
  partId?: string
}

type History = "idle" | "loading" | "partial"

interface TranscriptSearchContextValue {
  query: Accessor<string>
  setQuery: (value: string) => void
  matchCase: Accessor<boolean>
  setMatchCase: (value: boolean) => void
  wholeWord: Accessor<boolean>
  setWholeWord: (value: boolean) => void
  regex: Accessor<boolean>
  setRegex: (value: boolean) => void
  active: Accessor<boolean>
  setActive: (value: boolean) => void
  /** Bumped only when search closes via an explicit user action (the header
   * toggle button, the Command Palette toggle, or the search bar's own "X"/
   * Escape) — never when `setActive(false)` is called to silently reset the
   * widget because the current session changed. TaskHeader watches this
   * instead of `active()` transitions so a session/tab switch can't trigger
   * the same aggressive focus-restore sequence as a real close. */
  closeSignal: Accessor<number>
  /** Closes search and bumps `closeSignal` — use this for explicit
   * user-initiated closes; use `setActive(false)` for a silent reset. */
  closeSearch: () => void
  index: Accessor<number>
  setIndex: (value: number) => void
  count: Accessor<number>
  setCount: (value: number) => void
  /** Bumped on every explicit next/prev/Enter navigation, even when the
   * resulting index is unchanged (e.g. a single match). MessageList scrolls
   * off this instead of `index` so navigation always jumps to the match. */
  jump: Accessor<number>
  requestJump: () => void
  /** True when "Use Regular Expression" is on and the current query fails to
   * compile — lets the widget show an explicit error instead of looking
   * indistinguishable from a plain "no matches". */
  invalid: Accessor<boolean>
  setInvalid: (value: boolean) => void
  history: Accessor<History>
  setHistory: (value: History) => void
  retries: Accessor<number>
  retry: () => void
}

const TranscriptSearchContext = createContext<TranscriptSearchContextValue>()

export const TranscriptSearchProvider: ParentComponent = (props) => {
  const [query, setQuery] = createSignal("")
  const [matchCase, setMatchCase] = createSignal(false)
  const [wholeWord, setWholeWord] = createSignal(false)
  const [regex, setRegex] = createSignal(false)
  const [active, setActive] = createSignal(false)
  const [closeSignal, setCloseSignal] = createSignal(0)
  const closeSearch = () => {
    setActive(false)
    setCloseSignal((n) => n + 1)
  }
  const [index, setIndex] = createSignal(0)
  const [count, setCount] = createSignal(0)
  const [jump, setJump] = createSignal(0)
  const [invalid, setInvalid] = createSignal(false)
  const [history, setHistory] = createSignal<History>("idle")
  const [retries, setRetries] = createSignal(0)

  return (
    <TranscriptSearchContext.Provider
      value={{
        query,
        setQuery,
        matchCase,
        setMatchCase,
        wholeWord,
        setWholeWord,
        regex,
        setRegex,
        active,
        setActive,
        closeSignal,
        closeSearch,
        index,
        setIndex,
        count,
        setCount,
        jump,
        requestJump: () => setJump((n) => n + 1),
        invalid,
        setInvalid,
        history,
        setHistory,
        retries,
        retry: () => setRetries((n) => n + 1),
      }}
    >
      {props.children}
    </TranscriptSearchContext.Provider>
  )
}

export function useTranscriptSearch(): TranscriptSearchContextValue {
  const ctx = useContext(TranscriptSearchContext)
  if (!ctx) throw new Error("useTranscriptSearch must be used within TranscriptSearchProvider")
  return ctx
}
