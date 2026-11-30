/**
 * PermissionCommand component
 * Renders a bash command with preserved newlines, scrollable when long.
 * Includes a copy-to-clipboard button that appears on hover.
 */

import { Component, createEffect, onCleanup } from "solid-js"
import { useCopyFeedback } from "@kilocode/kilo-ui/context/clipboard"
import { deferredHighlight } from "@kilocode/kilo-ui/context/marked"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { useLanguage } from "../../context/language"

export const PermissionCommand: Component<{ command: string; plain?: boolean }> = (props) => {
  const language = useLanguage()
  const { copied, copy } = useCopyFeedback()
  const state = { signal: { aborted: false } }
  let ref: HTMLDivElement | undefined

  createEffect(() => {
    state.signal.aborted = true
    const command = props.command
    if (!ref || !command) return

    const pre = document.createElement("pre")
    const code = document.createElement("code")
    if (!props.plain) code.dataset.lang = "shellscript"
    code.textContent = command
    pre.append(code)
    ref.replaceChildren(pre)
    if (props.plain) return

    const signal = { aborted: false }
    state.signal = signal
    void deferredHighlight(ref, undefined, signal)
  })

  onCleanup(() => {
    state.signal.aborted = true
  })

  return (
    <div data-slot="permission-command">
      <div data-slot="permission-command-code" ref={ref} />
      <Tooltip value={language.t("ui.permission.copyCommand")} placement="top">
        <IconButton
          icon={copied() ? "check-small" : "copy"}
          variant="ghost"
          size="small"
          data-slot="permission-command-copy"
          data-copied={copied() ? "" : undefined}
          onClick={() => copy(props.command)}
          aria-label={language.t("ui.permission.copyCommand")}
        />
      </Tooltip>
    </div>
  )
}
