import { type Component, For, Show, createEffect } from "solid-js"
import { DiffChanges } from "@kilocode/kilo-ui/diff-changes"
import { Button } from "@kilocode/kilo-ui/button"
import { useI18n } from "@kilocode/kilo-ui/context/i18n"
import type { AssistantMessage as SDKAssistantMessage, Part as SDKPart, SnapshotFileDiff } from "@kilocode/sdk/v2"
import type { TranscriptAssistantRow, TranscriptRow } from "../../context/transcript-rows"
import type { TimelineHighlight } from "../../utils/timeline/highlight"
import { useSession } from "../../context/session"
import { useServer } from "../../context/server"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import { useFeedback } from "../../context/feedback"
import { useTranscriptSearch } from "../../context/transcript-search"
import { AssistantMessage } from "./AssistantMessage"
import { ErrorDisplay, type ErrorDisplayProps } from "./ErrorDisplay"
import { VscodeUserMessage } from "./VscodeUserMessage"
import { formatDuration } from "../../utils/message-time"
import { BasicTool } from "@kilocode/kilo-ui/basic-tool"
import { createAutoScroll } from "@kilocode/kilo-ui/hooks"
import { Icon } from "@kilocode/kilo-ui/icon"

interface TranscriptRowViewProps {
  row: TranscriptRow
  index?: number
  onSelectSession?: (id: string) => boolean | void
  isSessionOpen?: (id: string) => boolean
  onForkMessage?: (sessionId: string, messageId: string) => void
  onForkResponse?: (sessionId: string, messageId: string) => void
  onEditMessage?: (sessionID: string, messageID: string) => void
  /** Part behind the currently hovered/focused task-timeline bar, if any. */
  highlight?: () => TimelineHighlight | undefined
  activeSearch?: boolean
  readonly?: boolean
  interactivePrompts?: boolean
  queuedDisabled?: boolean
  editDisabled?: boolean
  expanded?: boolean
  onDisclosure?: (open: boolean) => void
}

const CompactionOutput: Component<{ row: TranscriptAssistantRow }> = (props) => {
  const scroll = createAutoScroll({ working: () => props.row.compaction === "running" })
  return (
    <div data-component="compaction-output" data-scrollable ref={scroll.scrollRef} onScroll={scroll.handleScroll}>
      <div ref={scroll.contentRef}>
        <For each={props.row.parts}>
          {(part) => (
            <Show when={part.type !== "compaction"}>
              <div data-slot="compaction-item">
                {part.type === "tool"
                  ? part.tool
                  : part.type === "reasoning"
                    ? "Thinking"
                    : part.type === "text"
                      ? part.text
                      : "Context update"}
              </div>
            </Show>
          )}
        </For>
      </div>
    </div>
  )
}

export const TranscriptRowView: Component<TranscriptRowViewProps> = (props) => {
  const session = useSession()
  const server = useServer()
  const language = useLanguage()
  const vscode = useVSCode()
  const feedback = useFeedback()
  const search = useTranscriptSearch()
  const i18n = useI18n()

  createEffect(() => session.hydrateParts([props.row.message.id]))

  const open = () => vscode.postMessage({ type: "openChanges", turnId: props.row.message.id })

  const label = (state: TranscriptAssistantRow["compaction"]) => {
    if (state === "running") return language.t("ui.sessionTurn.status.compacting")
    if (state === "completed") return i18n.t("ui.messagePart.compaction")
    const title = language.t("settings.context.compaction.title")
    if (state === "failed") return `${title}: ${i18n.t("ui.toolErrorCard.failed")}`
    if (state === "interrupted") return `${title}: ${i18n.t("ui.message.interrupted")}`
    return title
  }

  return (
    <div
      class="vscode-session-turn"
      data-message={props.row.type === "work" ? undefined : props.row.message.id}
      data-row={props.row.type}
      data-row-key={props.row.key}
      data-row-index={props.index}
      data-turn={props.row.turn}
      data-live={props.row.live ? "" : undefined}
      data-search-active={props.activeSearch ? "" : undefined}
    >
      <Show when={props.row.type === "work" ? props.row : undefined}>
        {(row) => (
          <div class="turn-work">
            <Button
              variant="ghost"
              size="small"
              class="turn-work-trigger"
              aria-expanded={props.expanded ?? false}
              onClick={() => props.onDisclosure?.(!props.expanded)}
            >
              {language.t("chat.workedFor", { duration: formatDuration(row().timing.durationMs ?? 0) })}
              <Icon name={props.expanded ? "chevron-down" : "chevron-right"} size="small" />
            </Button>
          </div>
        )}
      </Show>
      <Show when={props.row.type === "user" ? props.row : undefined}>
        {(row) => (
          <div
            class="vscode-session-turn-user"
            data-revert-disabled={row().answered && session.status() !== "idle" ? "" : undefined}
            title={row().answered && session.status() !== "idle" ? language.t("revert.disabled.agentBusy") : undefined}
          >
            <VscodeUserMessage
              message={row().message}
              parts={row().parts}
              revertDisabled={session.status() !== "idle" || !server.isConnected()}
              onSelectSession={props.onSelectSession}
              isSessionOpen={props.isSessionOpen}
              interrupted={row().interrupted}
              queued={row().queued}
              onResubmit={
                !props.readonly && server.isConnected()
                  ? (text, images, model, options) =>
                      session.resubmitMessage(row().message.id, text, images, model, options)
                  : undefined
              }
              onEdit={
                row().queued && !props.readonly && props.onEditMessage
                  ? () => props.onEditMessage?.(row().message.sessionID, row().message.id)
                  : undefined
              }
              queuedDisabled={props.queuedDisabled || !server.isConnected()}
              editDisabled={props.editDisabled}
              onFork={
                props.onForkMessage ? () => props.onForkMessage?.(row().message.sessionID, row().message.id) : undefined
              }
              onDelete={
                row().queued && !props.readonly
                  ? () => session.deleteQueuedMessage(row().message.sessionID, row().message.id)
                  : undefined
              }
              onRevert={
                row().answered && !props.readonly
                  ? () => {
                      if (session.status() !== "idle") return
                      session.revertSession(row().message.id)
                    }
                  : undefined
              }
            />
          </div>
        )}
      </Show>

      <Show when={props.row.type === "assistant" ? props.row : undefined}>
        {(row) => (
          <div class="vscode-session-turn-assistant">
            <Show
              when={row().compaction}
              fallback={
                <AssistantMessage
                  message={row().message as unknown as SDKAssistantMessage}
                  parts={row().parts as unknown as SDKPart[]}
                  groupTools={row().process && !search.active()}
                  showAssistantCopyPartID={row().copy}
                  timing={row().timing}
                  onFork={
                    props.onForkResponse && !props.readonly && row().timing && row().message.time?.completed
                      ? () => props.onForkResponse?.(row().message.sessionID, row().message.id)
                      : undefined
                  }
                  highlight={props.highlight}
                  readonly={props.readonly}
                  interactivePrompts={props.interactivePrompts}
                  feedback={{
                    enabled: feedback.telemetryEnabled(),
                    rating: feedback.getRating(row().message.id),
                    onRate: (next) =>
                      feedback.rate({
                        messageID: row().message.id,
                        sessionID: row().message.sessionID,
                        parentMessageID: row().message.parentID ?? "",
                        providerID: row().message.providerID ?? row().message.model?.providerID ?? "",
                        modelID: row().message.modelID ?? row().message.model?.modelID ?? "",
                        variant: row().message.model?.variant,
                        next,
                      }),
                  }}
                />
              }
            >
              <div data-component="tool-part-wrapper" data-tool="compaction">
                <BasicTool
                  icon="brain"
                  tool="compaction"
                  partID={row().key}
                  trigger={<span data-slot="compaction-trigger">{label(row().compaction)}</span>}
                  defaultOpen={row().compaction === "running"}
                >
                  <CompactionOutput row={row()} />
                </BasicTool>
              </div>
            </Show>
          </div>
        )}
      </Show>

      <Show when={props.row.type === "diff" ? props.row : undefined}>
        {(row) => (
          <Show when={server.gitInstalled()}>
            <div class="vscode-session-turn-diffs" data-component="session-turn">
              <button
                type="button"
                class="vscode-session-turn-diffs-trigger"
                onClick={open}
                aria-label={i18n.t("ui.sessionReview.change.modified")}
              >
                <span data-slot="session-turn-diffs-label">{i18n.t("ui.sessionReview.change.modified")}</span>
                <span data-slot="session-turn-diffs-count">
                  {row().diffs.length}{" "}
                  {i18n.t(row().diffs.length === 1 ? "ui.common.file.one" : "ui.common.file.other")}
                </span>
                <span data-slot="session-turn-diffs-meta">
                  <DiffChanges changes={row().diffs as SnapshotFileDiff[]} variant="bars" />
                </span>
                <span data-slot="session-turn-diffs-chevron" aria-hidden="true">
                  <Icon name="chevron-right" size="small" />
                </span>
              </button>
            </div>
          </Show>
        )}
      </Show>

      <Show when={props.row.type === "error" ? props.row : undefined}>
        {(row) => <ErrorDisplay error={row().error as ErrorDisplayProps["error"]} onLogin={server.goToLogin} />}
      </Show>
    </div>
  )
}
