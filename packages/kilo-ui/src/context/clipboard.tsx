import { createContext, createSignal, onCleanup, type ParentComponent, useContext } from "solid-js"

type ClipboardContextValue = {
  write: (text: string) => void | Promise<void>
}

const ClipboardContext = createContext<ClipboardContextValue>({
  write: (text) => navigator.clipboard.writeText(text),
})

export const ClipboardProvider: ParentComponent<ClipboardContextValue> = (props) => (
  <ClipboardContext.Provider value={{ write: props.write }}>{props.children}</ClipboardContext.Provider>
)

export function useClipboard() {
  return useContext(ClipboardContext)
}

export function useCopyFeedback() {
  const clipboard = useClipboard()
  const [copied, setCopied] = createSignal(false)
  let version = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  onCleanup(() => {
    version++
    clearTimeout(timer)
  })

  async function copy(text: string) {
    if (!text) return
    const current = ++version
    clearTimeout(timer)
    setCopied(false)
    try {
      await clipboard.write(text)
    } catch (err) {
      console.warn("[Dustcode] Clipboard write failed", err)
      return
    }
    if (current !== version) return
    setCopied(true)
    timer = setTimeout(() => setCopied(false), 2000)
  }

  return { copied, copy }
}
