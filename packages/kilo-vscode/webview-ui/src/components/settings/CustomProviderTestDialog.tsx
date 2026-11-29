import { Dialog } from "@kilocode/kilo-ui/dialog"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import { bindProviderDialog, useProvider } from "../../context/provider"
import { Spinner } from "@kilocode/kilo-ui/spinner"
import { Show, createSignal, onCleanup, onMount } from "solid-js"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import type { TestCustomProviderModelMessage, CustomProviderModelTestedMessage } from "../../types/messages"

function pretty(value: string) {
  try {
    return JSON.stringify(JSON.parse(value), null, 2)
  } catch {
    return value
  }
}

export function CustomProviderTestDialog(props: {
  request: Omit<TestCustomProviderModelMessage, "type" | "requestId">
}) {
  const language = useLanguage()
  bindProviderDialog(useProvider().scope, useDialog())
  const vscode = useVSCode()
  const rid = crypto.randomUUID()
  const [result, setResult] = createSignal<CustomProviderModelTestedMessage>()
  const [expired, setExpired] = createSignal(false)
  const pending = () => !result()?.response && !result()?.error && !expired()
  const unsub = vscode.onMessage((message) => {
    if (message.type !== "customProviderModelTested" || message.requestId !== rid) return
    setResult(message)
    if (message.response || message.error) clearTimeout(timer)
  })
  const timer = setTimeout(() => setExpired(true), 65_000)
  onCleanup(() => {
    unsub()
    clearTimeout(timer)
  })
  onMount(() => vscode.postMessage({ type: "testCustomProviderModel", requestId: rid, ...props.request }))

  return (
    <Dialog
      size="large"
      title={`${language.t(props.request.image ? "provider.custom.models.testImage" : "provider.custom.models.test")}: ${props.request.model}`}
    >
      <div class="custom-provider-test" aria-busy={pending()}>
        <section>
          <h3>{language.t("provider.custom.models.test.request")}</h3>
          <pre>
            <Show when={result()?.request} fallback={language.t("common.loading")}>
              {(request) => JSON.stringify(request(), null, 2)}
            </Show>
          </pre>
        </section>
        <section>
          <h3>{language.t("provider.custom.models.test.response")}</h3>
          <Show when={pending()}>
            <Spinner />
          </Show>
          <Show when={result()?.response}>
            {(response) => (
              <pre>{`HTTP ${response().status} ${response().statusText}\n${JSON.stringify(response().headers, null, 2)}\n\n${pretty(response().body)}`}</pre>
            )}
          </Show>
          <Show when={result()?.error || expired()}>
            <pre role="alert" class="custom-provider-error">
              {result()?.error || language.t("provider.custom.models.test.timeout")}
            </pre>
          </Show>
        </section>
      </div>
    </Dialog>
  )
}
