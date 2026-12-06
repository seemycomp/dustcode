import { For, createMemo, createSignal, type JSX } from "solid-js"
import { Collapsible } from "@kilocode/kilo-ui/collapsible"
import { getToolInfo } from "@kilocode/kilo-ui/message-part"
import type { Part, ToolPart } from "@kilocode/sdk/v2"
import { useSession } from "../../context/session"
import type { TimelineHighlight } from "../../utils/timeline/highlight"

export function WorkParts(props: {
  parts: Part[]
  grouped?: boolean
  highlight?: () => TimelineHighlight | undefined
  children: (part: Part) => JSX.Element
}) {
  const session = useSession()
  const eligible = (part: Part): part is ToolPart =>
    part.type === "tool" &&
    part.state.status === "completed" &&
    !session.permissions().some((p) => p.tool && p.tool.messageID === part.messageID && p.tool.callID === part.callID)

  const layout = createMemo(() => {
    const parts = props.parts
    if (!props.grouped) return { rows: parts }
    const rows: (Part | string)[] = []
    const groups = new Map<string, ToolPart[]>()
    let first: ToolPart | undefined
    for (const part of parts) {
      const tool = eligible(part) ? part : undefined
      if (!tool || first?.tool !== tool.tool) {
        rows.push(part)
        first = tool
        continue
      }
      const run = groups.get(first.id)
      if (run) {
        run.push(tool)
        continue
      }
      // Promote the singleton in place. The first ID stays stable as the run grows.
      rows[rows.length - 1] = first.id
      groups.set(first.id, [first, tool])
    }
    return { rows, groups }
  })

  return (
    <For each={layout().rows}>
      {(row) => {
        if (typeof row !== "string") return props.children(row)
        const run = () => layout().groups!.get(row)!
        const [open, setOpen] = createSignal(false)
        const targeted = () => {
          const h = props.highlight?.()
          return !!h && run().some((p) => p.messageID === h.msgId && p.id === h.partId)
        }
        return (
          <Collapsible class="turn-tool-group" variant="ghost" open={open() || targeted()} onOpenChange={setOpen}>
            <Collapsible.Trigger>
              <span class="truncate">
                {getToolInfo(run()[0]!.tool).title} &times; {run().length}
              </span>
              <Collapsible.Arrow />
            </Collapsible.Trigger>
            <Collapsible.Content class="vscode-session-turn-assistant">
              <For each={run()}>{props.children}</For>
            </Collapsible.Content>
          </Collapsible>
        )
      }}
    </For>
  )
}
