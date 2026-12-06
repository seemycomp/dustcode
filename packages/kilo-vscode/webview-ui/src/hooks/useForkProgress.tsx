import { createSignal, onCleanup } from "solid-js"
import { Spinner } from "@kilocode/kilo-ui/spinner"
import { showToast, Toast, toaster } from "@kilocode/kilo-ui/toast"
import { useLanguage } from "../context/language"
import { useVSCode } from "../context/vscode"

export function useForkProgress() {
  const vscode = useVSCode()
  const language = useLanguage()
  const requests = new Map<string, { toast: number; key: string }>()
  const [active, setActive] = createSignal<ReadonlySet<string>>(new Set())
  const finish = (id: string) => {
    const request = requests.get(id)
    if (!request) return
    requests.delete(id)
    toaster.dismiss(request.toast)
    setActive((keys) => new Set([...keys].filter((key) => key !== request.key)))
  }
  onCleanup(
    vscode.onMessage((message) => {
      if (
        message.type !== "error" &&
        message.type !== "promptForked" &&
        message.type !== "sessionForked" &&
        message.type !== "agentManager.sessionForked"
      )
        return
      if (!message.requestId || !requests.has(message.requestId)) return
      finish(message.requestId)
      if (message.type === "error")
        showToast({ variant: "error", title: language.t("common.requestFailed"), description: message.message })
    }),
  )
  onCleanup(() => {
    for (const request of requests.values()) toaster.dismiss(request.toast)
    requests.clear()
  })
  return {
    active,
    start(key: string) {
      if (active().has(key)) return
      const id = crypto.randomUUID()
      const toast = toaster.show(({ toastId }) => (
        <Toast toastId={toastId} persistent>
          <div data-slot="toast-icon">
            <Spinner />
          </div>
          <Toast.Content>
            <Toast.Title>{language.t("chat.fork.creating")}</Toast.Title>
          </Toast.Content>
        </Toast>
      ))
      requests.set(id, { toast, key })
      setActive((keys) => new Set([...keys, key]))
      return id
    },
  }
}
