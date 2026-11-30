import { batch, createEffect, createSignal, on, untrack } from "solid-js"
import type { Message, Part, ToolPart } from "../types/messages"
import type { PartStash } from "./part-stash"

// Four recently left views, in addition to the current view and live work.
const LIMIT = 4

type Transcript = {
  messages: Record<string, Message[]>
  parts: Record<string, Part[]>
  toolParts: Record<string, ToolPart[]>
}

export function createTranscriptRetention(opts: {
  current: () => string | undefined
  local: (id: string) => boolean
  info: (id: string) => object | undefined
  pinned: (id: string) => boolean
  write: (update: (store: Transcript) => void) => void
  unpage: (id: string) => void
  unload: (id: string) => void
  stash: PartStash
  optimisticParts: Map<string, Set<string>>
}) {
  const [views, setViews] = createSignal<string[]>([])
  const synced = new Map<string, Set<string>>()
  // A late snapshot can refill a cold tab. Remember its metadata weakly, not a
  // growing list of session IDs, so deleted sessions need no tombstone cleanup.
  const visited = new WeakSet<object>()
  function initialized(id: string) {
    const info = opts.info(id)
    return !!info && visited.has(info)
  }
  function remove(store: Transcript, ids: string[]) {
    for (const id of ids) {
      opts.stash.remove(id)
      opts.optimisticParts.delete(id)
      delete store.parts[id]
    }
  }
  function clear(id: string, evict = false) {
    opts.write((store) => {
      const messages = store.messages[id] ?? []
      // Session error events can be webview-only: replace loads already carry
      // those forward in withPending. Release the history, not those events.
      const errors = evict ? messages.filter((msg) => msg.sessionErrorID) : []
      remove(
        store,
        messages.filter((msg) => !evict || !msg.sessionErrorID).map((msg) => msg.id),
      )
      if (errors.length) store.messages[id] = errors
      else delete store.messages[id]
      delete store.toolParts[id]
    })
    opts.unpage(id)
  }
  createEffect(
    on(opts.current, (id, prev) => {
      setViews((ids) => {
        const rest = ids.filter((other) => other !== id && other !== prev)
        return prev && opts.local(prev) ? [prev, ...rest] : rest
      })
    }),
  )
  createEffect(() => {
    const ids = views()
    const cold = ids.slice(LIMIT).filter((id) => !synced.has(id) && !opts.pinned(id))
    if (!cold.length) return
    const gone = new Set(cold)
    untrack(() =>
      batch(() => {
        for (const id of gone) {
          const info = opts.info(id)
          if (info) visited.add(info)
          clear(id, true)
          opts.unload(id)
        }
        setViews(ids.filter((id) => !gone.has(id)))
      }),
    )
  })
  return {
    initialized,
    remove: (ids: string[]) => opts.write((store) => remove(store, ids)),
    // A later background turn or snapshot can refill an evicted transcript.
    // Reconsider it at rest, without promoting it ahead of actual visits.
    settle(id: string) {
      if (id === opts.current()) return
      setViews((ids) => {
        const index = ids.indexOf(id)
        if (index >= LIMIT) return [...ids] // Non-reactive optimistic IDs may have just settled.
        if (index >= 0 || !initialized(id)) return ids
        return [...ids, id]
      })
    },
    sync(id: string, scope: string) {
      const scopes = synced.get(id) ?? new Set<string>()
      synced.set(id, scopes.add(scope))
    },
    unsync(id: string, scope: string) {
      const scopes = synced.get(id)
      if (!scopes?.delete(scope) || scopes.size) return
      synced.delete(id)
      if (id === opts.current() || !opts.local(id)) return
      // Inspector-only children may never have been selected as tabs. Include
      // the released transcript in the same bounded cache as closed views.
      setViews((ids) => (ids.includes(id) ? [...ids] : [id, ...ids]))
    },
    forget(id: string) {
      synced.delete(id)
      setViews((ids) => (ids.includes(id) ? ids.filter((other) => other !== id) : ids))
      clear(id)
    },
  }
}
