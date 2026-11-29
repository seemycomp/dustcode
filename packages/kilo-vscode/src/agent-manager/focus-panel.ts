import type { PanelContext } from "./host"

export async function waitForPanel(
  panel: PanelContext,
  wait: () => Promise<void>,
  current: () => boolean,
): Promise<boolean> {
  const closed = Promise.withResolvers<boolean>()
  const sub = panel.onDidDispose(() => closed.resolve(false))
  try {
    return (await Promise.race([wait().then(() => true), closed.promise])) && current()
  } finally {
    sub.dispose()
  }
}

export function focusPanelPrompt(panel: PanelContext, ready: Promise<boolean>, active: Promise<boolean>): void {
  void Promise.all([ready, active]).then(([ready, active]) => {
    if (!ready || !active) return
    panel.postMessage({ type: "action", action: "focusInput" })
  })
}

export function revealPanel(panel: PanelContext, preserve: boolean | undefined, focus?: () => void): void {
  panel.reveal(preserve)
  if (!preserve) focus?.()
}
