/**
 * PromptInput component
 * Text input with send/abort buttons, ghost-text autocomplete, and @ file mention support
 */

import {
  batch,
  createSignal,
  createEffect,
  createMemo,
  on,
  onMount,
  For,
  Index,
  onCleanup,
  Show,
  untrack,
  type Component,
  type JSX,
} from "solid-js"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { Button } from "@kilocode/kilo-ui/button"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { Popover } from "@kilocode/kilo-ui/popover"
import { FileIcon } from "@kilocode/kilo-ui/file-icon"
import { Icon } from "@kilocode/kilo-ui/icon"
import { showToast } from "@kilocode/kilo-ui/toast"
import {
  createHold,
  hasPopup,
  hasTextSelection,
  isTextControl,
  ownsFocusRegion,
  pasteToPrompt,
} from "../../utils/focus"
import { useSession } from "../../context/session"
import { revertPromptState } from "../../context/session-utils"
import { useLocalTabs } from "../../context/local-tabs"
import { showTabStrip } from "../../utils/local-tabs"
import { useServer } from "../../context/server"
import { useIndexing } from "../../context/indexing"
import { indexingButtonVisible } from "../../context/indexing-utils"
import { mcpAuthIssues } from "./session-issues"
import { SessionIssues } from "./SessionIssues"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import { useConfig } from "../../context/config"
import { recommend, type ManagerContext } from "../../utils/shortcut-hint"
import { PromptHint } from "./PromptHint"
import { useProvider } from "../../context/provider"
import { ModelSelector, ModelSelectorBase } from "../shared/ModelSelector"
import { ModeSwitcher } from "../shared/ModeSwitcher"
import { ThinkingSelector } from "../shared/ThinkingSelector"
import { SandboxButtonBase, SandboxTooltipContent } from "../shared/SandboxButton"
import { SpeechToTextButton } from "../speech-to-text/SpeechToTextButton"
import { canUseSpeechToText, selectedSpeechToTextModel } from "../speech-to-text/availability"
import { PromptSelectors } from "./PromptSelectors"
import { PromptOverflow, type OverflowItem } from "./PromptOverflow"
import { fold, reserve } from "./prompt-fold"
import { useFileMention } from "../../hooks/useFileMention"
import { usePasteCollapse } from "../../hooks/usePasteCollapse"
import { useForkProgress } from "../../hooks/useForkProgress"
import { Spinner } from "@kilocode/kilo-ui/spinner"
import type { MentionResult, WorktreeReference } from "../../hooks/file-mention-utils"
import { isMentionEntry } from "../../hooks/file-mention-utils"
import { useTerminalContext } from "../../hooks/useTerminalContext"
import { useGitChangesContext } from "../../hooks/useGitChangesContext"
import { hasTerminalMention } from "../../hooks/terminal-context-utils"
import { hasGitChangesMention } from "../../hooks/git-changes-context-utils"
import { useSlashCommand, skill as isSkill } from "../../hooks/useSlashCommand"
import { useGoalComposer } from "./goal/useGoalComposer"
import { GoalHeader } from "./goal/GoalHeader"
import { useGhostText } from "../../hooks/useGhostText"
import { useSpeechToText } from "../speech-to-text/useSpeechToText"
import { useSpeechToTextModels } from "../../context/speech-to-text-models"
import { createSpeechShortcut } from "../speech-to-text/shortcut"
import { useImageAttachments, type ImageAttachment } from "../../hooks/useImageAttachments"
import { convertToMentionPath, insertPathMentions } from "../../utils/path-mentions"
import { promptMentionOver, registerPromptMentionDrop } from "../../utils/prompt-mention-drop"
import { SessionMentionPicker } from "./SessionMentionPicker"
import { formatRelativeDate } from "../../utils/date"
import { WorktreeMentionPicker } from "./WorktreeMentionPicker"
import { usePromptHistory } from "../../hooks/usePromptHistory"
import { cycleVariant } from "../../context/session-variant-store"
import {
  fileName,
  dirName,
  atEnd,
  insertSpacedText,
  isPromptBusy,
  isPathMention,
  memoryRest,
  type SandboxDefaultState,
  type SandboxState,
  type PromptSkill,
  undoKey,
} from "./prompt-input-utils"
import { sandboxMessages } from "./prompt-sandbox-messages"
import type {
  ExtensionMessage,
  FileAttachment,
  ForkDraft,
  Message,
  ModelSelection,
  Part,
  ResubmitMessageRequest,
  ReviewCommentEntry,
  SendMessageFailedMessage,
  TextPart,
} from "../../types/messages"
import { formatReviewCommentsMarkdown, pushInstruction } from "../../utils/review-comment-markdown"
import {
  createdDraftKey,
  failedPrompt,
  movePromptDraft,
  pendingDraftKey,
  promotePromptDraft,
  promptDraftKey,
  scopeDraftKey,
  sessionDraftKey,
} from "../../utils/prompt-drafts"
import {
  beginPendingSend,
  browserDrafts as references,
  clearPendingDraftDiscarded,
  clearSessionDraftDiscarded,
  contextDrafts,
  drafts,
  finishPendingSend,
  imageDrafts,
  mentionDrafts,
  isPendingDraftDiscarded,
  isSessionDraftDiscarded,
  pasteDrafts,
  reviewDrafts,
  savePromptDraft,
  scrollDrafts,
} from "../../utils/draft-store"
import { ReviewComments } from "./ReviewComments"
import { useRunningAgents } from "./AgentStack"
import { BrowserReferences } from "./BrowserReferences"
import { CodeContextChips } from "./CodeContextChips"
import {
  browserFeedbackData,
  formatBrowserFeedback,
  mergeBrowserReferences,
  partFeedback,
  type BrowserReference,
} from "../../../../src/shared/browser-feedback"
import { partInjected } from "../../../../src/shared/injected-prompt"
import { formatCodeContexts, mergeCodeContexts, type CodeContext } from "../../../../src/shared/code-context"
import { isEnterKeyCommitNotIme } from "../../utils/ime-enter"
import { parseMemoryCommand, type ParsedMemoryCommand } from "../../utils/memory-command"
import { useMemory } from "../../context/memory"
import { useTranscriptSearch } from "../../context/transcript-search"
import { MessageImage } from "./MessageImage"

function mergeReviewComments(current: ReviewCommentEntry[], incoming: ReviewCommentEntry[]): ReviewCommentEntry[] {
  if (incoming.length === 0) return current
  const map = new Map(current.map((item) => [item.id, item]))
  for (const item of incoming) {
    map.set(item.id, item)
  }
  return [...map.values()]
}

function finishPending(id: string | undefined): boolean {
  if (!id) return false
  finishPendingSend(id)
  if (!isPendingDraftDiscarded(id)) return false
  clearPendingDraftDiscarded(id)
  return true
}

function beginPending(id: string | undefined) {
  if (id) beginPendingSend(id)
}

function readTerminalContext(read: (() => string | undefined) | undefined): string | undefined {
  return read?.()
}

export interface PromptInputProps {
  inline?: {
    message: Message
    parts: Part[]
    expanded?: boolean
    onSubmit: (
      text: string,
      images: ImageAttachment[],
      model: ModelSelection | null,
      options: Pick<ResubmitMessageRequest, "agent" | "variant" | "files" | "command">,
    ) => Promise<boolean>
    onCancel: () => void
  }
  contextUsage?: boolean
  onContextUsage?: () => void
  contextUsagePanel?: JSX.Element
  leadingAction?: JSX.Element
  blocked?: () => boolean
  edit?: { sessionID: string; messageID: string }
  onEditReady?: (ready: boolean) => void
  onEditComplete?: () => void
  /** When true, session is busy only because a suggestion is pending — treat as idle for input */
  suggesting?: () => boolean
  /** When true, session is busy only because a question is pending — treat as idle for input */
  questioning?: () => boolean
  /** When true, defer prompt focus while switching to a pending question */
  deferFocusToQuestion?: () => boolean
  worktree?: boolean
  onUpdateBase?: () => void
  boxId?: string
  onForkDraft?: (draft: ForkDraft, requestId: string) => void
  terminalContext?: () => string | undefined
  worktrees?: () => WorktreeReference[]
  pendingSessionID?: string
  /** Agent Manager can suppress automatic prompt focus when this session last
   *  used its side terminal instead. Other callers retain the old behavior. */
  focusOnDraftChange?: () => boolean
  onFocusChange?: (focused: boolean) => void
  resolveEmbeddedTerminal?: (context?: string) => Promise<string | undefined>
  /** Agent Manager state for the shortcut hint. Omitted in the sidebar and editor tabs. */
  manager?: () => ManagerContext | undefined
}

// The `@` model entry reopens the shared model selector through its
// programmatic-open event, keyed to this prompt scope so the chat model
// selector and slash-command opens are unaffected.
const MENTION_MODEL_TRIGGER = "mention-model"

function MentionItemContent(props: { item: MentionResult }) {
  const item = props.item
  const language = useLanguage()
  if (item.type === "terminal")
    return (
      <>
        <Icon name="console" class="file-mention-icon" />
        <span class="file-mention-name">{item.label}</span>
        <span class="file-mention-dir">{item.description}</span>
      </>
    )
  if (item.type === "git-changes" || item.type === "worktrees")
    return (
      <>
        <Icon name="branch" class="file-mention-icon" />
        <span class="file-mention-name">
          {item.type === "worktrees" ? language.t("prompt.worktrees.title") : item.label}
        </span>
        <span class="file-mention-dir">
          {item.type === "worktrees" ? language.t("prompt.worktrees.search") : item.description}
        </span>
      </>
    )
  if (item.type === "past-chats")
    return (
      <>
        <Icon name="history" class="file-mention-icon" />
        <span class="file-mention-name">{item.label}</span>
        <span class="file-mention-dir">{item.description}</span>
      </>
    )
  if (item.type === "model")
    return (
      <>
        <Icon name="models" class="file-mention-icon" />
        <span class="file-mention-name">{item.label}</span>
        <span class="file-mention-dir">{item.description}</span>
      </>
    )
  if (item.type === "session")
    return (
      <>
        <Icon name="history" class="file-mention-icon" />
        <span class="file-mention-name">{item.session.title}</span>
        <span class="file-mention-dir">
          {item.session.worktreeName ?? formatRelativeDate(new Date(item.session.updated).toISOString())}
        </span>
      </>
    )
  if (item.type === "file-picker")
    return (
      <>
        <Icon name="folder" class="file-mention-icon" />
        <span class="file-mention-name">{item.label}</span>
        <span class="file-mention-dir">{item.description}</span>
      </>
    )
  return (
    <>
      <FileIcon
        node={{ path: item.value, type: item.type === "folder" ? "directory" : "file" }}
        class="file-mention-icon"
      />
      <span class="file-mention-name">
        {item.type === "folder" ? `${fileName(item.value)}/` : fileName(item.value)}
      </span>
      {/* Without the folder name, two roots holding the same relative path render identically. */}
      <Show when={item.root}>{(root) => <span class="file-mention-root">{root()}</span>}</Show>
      {/* Shown relative to its own folder: the badge already names the folder, and
          the absolute form would spell out the local filesystem layout instead. */}
      <span class="file-mention-dir">{dirName(item.relative ?? item.value)}</span>
    </>
  )
}

export const PromptInput: Component<PromptInputProps> = (props) => {
  const session = useSession()
  const tabs = useLocalTabs()
  const server = useServer()
  const indexing = useIndexing()
  const { config, globalConfig, settings, features, shortcuts } = useConfig()
  const provider = useProvider()
  const language = useLanguage()
  const vscode = useVSCode()
  const projectMemory = useMemory()
  const sid = () => session.currentSessionID() ?? props.pendingSessionID ?? session.draftSessionID() ?? undefined
  const [sending, setSending] = createSignal(false)
  const [compactConfirm, setCompactConfirm] = createSignal(false)
  const trigger = props.inline ? `edit:${props.inline.message.id}` : undefined
  const mentionTrigger = props.inline ? `${trigger}:mention` : MENTION_MODEL_TRIGGER
  const ctx = () => {
    const id = props.boxId
    if (!id || !id.startsWith("agent-manager:")) return undefined
    const rest = id.slice("agent-manager:".length)
    return rest === "unassigned" ? undefined : rest
  }
  const hasGit = () => server.gitInstalled()
  const modelKeys = createMemo(() => new Set(provider.models().map((model) => `${model.providerID}/${model.id}`)))
  const mention = useFileMention(vscode, sid, hasGit, props.worktrees, modelKeys, server.workspaceDirectory)
  // Picking the `@` model entry reuses the shared model selector: it is
  // mounted hidden and opened through its programmatic-open event. The mention
  // latch resets immediately because the selector owns its own open state, so
  // dismissing it by clicking outside cannot leave the latch stuck open.
  createEffect(() => {
    if (!mention.modelPicker()) return
    mention.closeMention()
    window.dispatchEvent(new CustomEvent("openModelPicker", { detail: { source: mentionTrigger } }))
  })
  const terminal = useTerminalContext(props.resolveEmbeddedTerminal)
  const git = useGitChangesContext(vscode, ctx, hasGit)
  const imageAttach = useImageAttachments()
  imageAttach.setFilePathDropHandler((paths) => {
    if (readonly()) return
    const cwd = server.workspaceDirectory()
    const resolved = paths.map((p) => convertToMentionPath(p, cwd))
    const ref = textareaRef
    if (!ref) return
    const result = insertPathMentions(ref.value, ref.selectionStart ?? ref.value.length, resolved)
    ref.value = result.text
    setText(result.text)
    mention.addPaths(resolved, cwd)
    ref.setSelectionRange(result.pos, result.pos)
    ref.focus()
    adjustHeight()
  })
  // Shared across conversations unless the user opts in to a separate history per conversation.
  const scoped = () => settings().conversationPromptHistory === true
  const history = usePromptHistory(sid, () => !scoped())
  let textareaRef: HTMLTextAreaElement | undefined
  let highlightRef: HTMLDivElement | undefined
  let dropdownRef: HTMLDivElement | undefined
  let slashDropdownRef: HTMLDivElement | undefined
  let containerRef: HTMLDivElement | undefined

  /**
   * True after the last menu entry of a bare `@`, which lists the entries above
   * the files. A query ranks entries among the results it finds, so there is no
   * group boundary left to draw.
   */
  const divides = (index: number) => {
    if (mention.mentionQuery()) return false
    const items = mention.mentionResults()
    const item = items.at(index)
    const next = items.at(index + 1)
    return item !== undefined && next !== undefined && isMentionEntry(item) && !isMentionEntry(next)
  }

  const boxKey = () => props.boxId ?? "prompt:default"
  const rawKey = () =>
    sessionDraftKey(session.currentSessionID()) ??
    pendingDraftKey(props.pendingSessionID ?? session.draftSessionID()) ??
    "new"
  const draftKey = () => scopeDraftKey(boxKey(), rawKey())
  const goal = useGoalComposer(draftKey, {
    send: (...args) => session.sendCommand(...args),
    fingerprint: (key) => fingerprint(key),
    clear: (key, historyKey) => clearDraft(key, undefined, historyKey),
  })
  const fingerprint = (key: string) =>
    JSON.stringify(
      key === draftKey()
        ? [text().trim(), reviewComments(), imageAttach.images(), browsers()]
        : [
            (drafts.get(key) ?? "").trim(),
            reviewDrafts.get(key) ?? [],
            imageDrafts.get(key) ?? [],
            references.get(key) ?? [],
          ],
    )
  const locked = () => !!props.edit && props.edit.sessionID === session.currentSessionID()
  const readonly = () => sending() || locked() || (goal.active() && goal.pending())
  // Host-supplied drafts and attachments must wait, not disappear during Goal admission.
  const deferred = new Map<string, ((key: string) => void)[]>()
  let flushing = false
  const defer = (key: string, work: (key: string) => void) => {
    if (flushing || !goal.pending(key)) return false
    deferred.set(key, [...(deferred.get(key) ?? []), work])
    return true
  }
  createEffect(() => {
    const key = draftKey()
    if (goal.pending(key)) return
    queueMicrotask(() => {
      if (draftKey() !== key || goal.pending(key)) return
      const work = deferred.get(key)
      deferred.delete(key)
      work?.forEach((apply) => apply(key))
    })
  })
  const saveDraft = (
    key: string,
    next: string,
    comments: ReviewCommentEntry[],
    imgs: ImageAttachment[],
    scroll = textareaRef?.scrollTop ?? scrollDrafts.get(key) ?? 0,
    browser: BrowserReference[] = browsers(),
    codeContexts: CodeContext[] = contexts(),
    pastes = key === draftKey() ? paste.pastes().map((item) => item.text) : undefined,
    mentions = mention.snapshot(next),
  ) => savePromptDraft(key, next, comments, imgs, scroll, browser, codeContexts, pastes, mentions)
  const readDraft = () => ({
    text: text().trim(),
    comments: reviewComments(),
    images: imageAttach.images(),
    browsers: browsers(),
    pastes: paste.pastes().map((item) => item.text),
    mentions: mention.snapshot(text()),
    contexts: contexts(),
    scroll: textareaRef?.scrollTop ?? scrollDrafts.get(draftKey()) ?? 0,
  })
  const forks = useForkProgress()

  const [text, setText] = createSignal("")
  const [focused, setFocused] = createSignal(false)
  const [away, setAway] = createSignal(!document.hasFocus())
  const onWindowFocus = () => setAway(false)
  const onWindowBlur = () => setAway(true)
  window.addEventListener("focus", onWindowFocus)
  window.addEventListener("blur", onWindowBlur)
  onCleanup(() => {
    window.removeEventListener("focus", onWindowFocus)
    window.removeEventListener("blur", onWindowBlur)
  })
  const hint = () => {
    if (settings().showShortcutHints === false || readonly() || props.blocked?.()) return undefined
    return recommend({
      bindings: shortcuts().bindings,
      focused: focused(),
      away: away(),
      draft: !!text(),
      busy: isBusy(),
      selection: shortcuts().selection,
      tabs: !tabs?.native && showTabStrip(tabs?.display() ?? []),
      manager: props.manager?.(),
    })
  }
  const modeHint = () => {
    const keybind = shortcuts().bindings.cycleAgentMode
    return keybind ? { title: language.t("prompt.shortcutHint.mode"), keybind } : undefined
  }
  const [reviewComments, setReviewComments] = createSignal<ReviewCommentEntry[]>([])
  const [browsers, setBrowsers] = createSignal<BrowserReference[]>([])
  // Large pastes collapse into a `[Pasted ~N lines]` chip, matching the CLI and
  // JetBrains plugin. Honor the same experimental opt-out.
  const paste = usePasteCollapse({
    enabled: () => globalConfig()?.experimental?.disable_paste_summary !== true,
    text,
  })
  const [contexts, setContexts] = createSignal<CodeContext[]>([])
  const [enhancing, setEnhancing] = createSignal(false)
  const [autoApprove, setAutoApprove] = createSignal(false)
  const [sandboxes, setSandboxes] = createSignal<Record<string, SandboxState>>({})
  const [sandboxDefault, setSandboxDefault] = createSignal<SandboxDefaultState>()
  const [sandboxRequests, setSandboxRequests] = createSignal<Record<string, string>>({})
  let sandboxRetry: ReturnType<typeof setTimeout> | undefined
  let sandboxAttempts = 0
  const sandboxID = () => {
    const id = session.currentSessionID()
    return id?.startsWith("cloud:") ? undefined : id
  }
  const sandboxVisible = () =>
    features().sandboxControls &&
    globalConfig().sandbox?.enabled === true &&
    !session.currentSessionID()?.startsWith("cloud:")
  const sandbox = () => {
    const id = sandboxID()
    return id ? sandboxes()[id] : undefined
  }
  const sandboxEnabled = () => (sandboxID() ? sandbox()?.enabled : sandboxDefault()?.enabled) ?? false
  const sandboxAvailable = () => (sandboxID() ? sandbox()?.available : sandboxDefault()?.available) ?? false
  const sandboxReason = () => (sandboxID() ? sandbox()?.reason : sandboxDefault()?.reason)
  const sandboxReady = () => (sandboxID() ? sandbox() !== undefined : sandboxDefault() !== undefined)
  const sandboxNetworkEnabled = () => config().sandbox?.network !== "allow"
  const sandboxRequest = (sessionID?: string) => sandboxRequests()[sessionID ?? ""]
  const sandboxDisabled = () =>
    !server.isConnected() || !sandboxReady() || !sandboxAvailable() || sandboxRequest(sandboxID()) !== undefined
  const requestSandbox = () => {
    if (server.connectionState() !== "connected") return
    const sessionID = sandboxID()
    if (sessionID) {
      vscode.postMessage({ type: "requestSandboxStatus", sessionID })
      return
    }
    vscode.postMessage({ type: "requestSandboxDefault", agentManagerContext: ctx() })
  }
  const toggleSandbox = () => {
    const sessionID = sandboxID()
    if (!sandboxVisible() || sandboxDisabled()) return
    const requestID = crypto.randomUUID()
    if (!sessionID) saveDraft(draftKey(), text(), reviewComments(), imageAttach.images())
    setSandboxRequests((current) => ({ ...current, [sessionID ?? ""]: requestID }))
    if (!sessionID) {
      vscode.postMessage({
        type: "setSandboxDefault",
        enabled: !sandboxDefault()!.desired,
        requestID,
        agentManagerContext: ctx(),
      })
      return
    }
    vscode.postMessage({
      type: "toggleSandbox",
      sessionID,
      requestID,
      agentManagerContext: ctx(),
    })
  }
  const slash = useSlashCommand(
    vscode,
    { action: toggleSandbox, enabled: () => sandboxVisible() && !sandboxDisabled() },
    () => {
      const hidden = new Set<string>()
      if (session.variantList(sid()).length === 0) hidden.add("variant")
      if (!sandboxVisible()) hidden.add("sandbox")
      if (props.worktree !== true) hidden.add("review worktree")
      if (!props.onUpdateBase || props.worktree !== true) hidden.add("update-from-base")
      if (props.inline) for (const name of ["new", "sessions", "compact", "goal", "update-from-base"]) hidden.add(name)
      return hidden
    },
    undefined,
    trigger,
    [
      {
        name: "goal",
        description: language.t("prompt.goal.set"),
        hints: [],
        select: () => {
          goal.activate()
          ghost.dismiss()
          textareaRef?.focus()
        },
      },
      {
        name: "update-from-base",
        description: "Ask the worktree agent to fetch and merge its saved base branch",
        hints: [],
        action: () => props.onUpdateBase?.(),
        enabled: () => props.worktree === true && server.isConnected() && !locked() && !props.blocked?.(),
      },
      {
        name: "caffeinate",
        description: "Keep the computer awake while Dustcode agents work",
        hints: ["caffenate", "keep-awake"],
        action: () => vscode.postMessage({ type: "toggleCaffeination" }),
      },
    ],
  )
  const clearSandboxRequest = (sessionID: string | undefined, requestID: string) => {
    setSandboxRequests((current) => {
      const key = sessionID ?? ""
      if (current[key] !== requestID) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }
  const retrySandbox = (sessionID: string) => {
    if (sandboxAttempts >= 2) return
    sandboxAttempts++
    if (sandboxRetry) clearTimeout(sandboxRetry)
    sandboxRetry = setTimeout(() => {
      sandboxRetry = undefined
      if (sandboxID() === sessionID) requestSandbox()
    }, 1000)
  }
  let enhanceCounter = 0
  let preEnhanceText: string | null = null
  // Backing text of collapsed pastes, restored alongside preEnhanceText on undo.
  let preEnhancePastes: string[] | null = null

  createEffect(() => {
    const sessionID = sandboxID()
    const connected = server.connectionState() === "connected"
    if (sandboxRetry) clearTimeout(sandboxRetry)
    sandboxRetry = undefined
    sandboxAttempts = 0
    if (!connected) {
      setSandboxRequests({})
      setSandboxes({})
      setSandboxDefault(undefined)
      return
    }
    if (!sessionID) {
      if (sandboxRequest(undefined)) return
      requestSandbox()
      return
    }
    requestSandbox()
  })

  const ghost = useGhostText(vscode, text, () => server.isConnected())
  const speech = useSpeechToText(vscode, server, language)
  const speechModels = useSpeechToTextModels()

  const replaceReviewComments = (next: ReviewCommentEntry[]) => {
    setReviewComments(next)
    if (next.length === 0) {
      reviewDrafts.delete(draftKey())
      return
    }
    reviewDrafts.set(draftKey(), next)
  }

  const clearReviewComments = () => replaceReviewComments([])

  const replace = (next: BrowserReference[]) => {
    setBrowsers(next)
    if (next.length === 0) {
      references.delete(draftKey())
      return
    }
    references.set(draftKey(), next)
  }

  const remove = (id: string) => {
    if (!readonly()) replace(browsers().filter((item) => item.id !== id))
  }
  const clear = () => replace([])

  const replaceContexts = (next: CodeContext[]) => {
    setContexts(next)
    if (next.length === 0) {
      contextDrafts.delete(draftKey())
      return
    }
    contextDrafts.set(draftKey(), next)
  }

  const removeContext = (id: string) => {
    if (!readonly()) replaceContexts(contexts().filter((item) => item.id !== id))
  }
  const clearContexts = () => replaceContexts([])

  const removeReviewComment = (id: string) => {
    if (readonly()) return
    replaceReviewComments(reviewComments().filter((item) => item.id !== id))
  }

  let seeded = false
  let loaded: string | undefined
  // Save/restore input text when switching sessions.
  // Uses `on()` to track only draftKey — avoids re-running on every keystroke.
  createEffect(
    on(draftKey, (key, prev) => {
      if (props.inline) {
        if (seeded) return
        seeded = true
        const state = revertPromptState(props.inline.parts)
        setText(state.text)
        paste.load(state.text, [])
        mention.seedFromParts(state.paths, state.text, state.files)
        mention.seedSessions(state.sessions, state.text)
        imageAttach.replace(
          props.inline.parts.flatMap((part) =>
            part.type === "file" && part.mime.startsWith("image/") && part.source?.type !== "file"
              ? [{ id: part.id, filename: part.filename ?? "image", mime: part.mime, dataUrl: part.url }]
              : [],
          ),
        )
        queueMicrotask(() => {
          if (textareaRef) textareaRef.value = state.text
          adjustHeight()
          textareaRef?.focus({ preventScroll: true })
        })
        return
      }
      if (prev !== undefined && prev !== key) {
        const val = untrack(text)
        const comments = untrack(reviewComments)
        const imgs = untrack(imageAttach.images)
        const browser = untrack(browsers)
        const codeContexts = untrack(contexts)
        if (
          val ||
          comments.length > 0 ||
          imgs.length > 0 ||
          browser.length > 0 ||
          codeContexts.length > 0 ||
          drafts.has(prev)
        ) {
          saveDraft(
            prev,
            val,
            comments,
            imgs,
            undefined,
            browser,
            codeContexts,
            untrack(paste.pastes).map((item) => item.text),
          )
        }
      }
      const draft = drafts.get(key) ?? ""
      loaded = key
      const pending = reviewDrafts.get(key) ?? []
      const scroll = scrollDrafts.get(key) ?? 0
      setText(draft)
      paste.load(draft, pasteDrafts.get(key) ?? [])
      mention.restore(draft, mentionDrafts.get(key))
      setReviewComments(pending)
      setBrowsers(references.get(key) ?? [])
      setContexts(contextDrafts.get(key) ?? [])
      imageAttach.replace(imageDrafts.get(key) ?? [])
      setEnhancing(false)
      preEnhanceText = null
      preEnhancePastes = null
      history.reset()
      if (textareaRef) {
        if (textareaRef.value !== draft) textareaRef.value = draft
        adjustHeight()
        textareaRef.scrollTop = scroll
        if (highlightRef) highlightRef.scrollTop = scroll
      }
      if (!props.deferFocusToQuestion?.() && (props.focusOnDraftChange?.() ?? true)) {
        window.dispatchEvent(new Event("focusPrompt"))
      }
    }),
  )

  // Seed prompt history from the current session's user messages (e.g., when a
  // session is loaded that has existing conversation). Tracks userMessages()
  // reactively so newly loaded sessions automatically contribute to history.
  // Strip review-comment markdown prefix so only the user's draft is stored.
  const REVIEW_PREFIX = /^## Review Comments\n[\s\S]*?\n\n/
  createEffect(() => {
    const msgs = session.userMessages()
    if (msgs.length === 0) return
    const timer = setTimeout(() => {
      const texts = msgs.map((m) => {
        const parts = session.getParts(m.id)
        return parts
          .filter((part): part is TextPart => part.type === "text")
          .map((part) => {
            const injected = partInjected(part.metadata)
            if (injected) return injected.title.startsWith("/") ? injected.title : ""
            return partFeedback(part.metadata, part.text)?.body ?? part.text.replace(REVIEW_PREFIX, "")
          })
          .join("")
      })
      history.seed(texts)
    }, 100)
    onCleanup(() => clearTimeout(timer))
  })

  // Focus textarea when any part of the app requests it
  const onFocusPrompt = (event: Event) => {
    const source = event instanceof CustomEvent ? event.detail?.source : undefined
    if (source !== trigger) return
    if (!props.inline && document.querySelector(".user-message-editor")) return
    const force = event instanceof CustomEvent && event.detail?.force === true
    const defer = () =>
      event instanceof CustomEvent && event.detail?.deferFocusToQuestion && props.deferFocusToQuestion?.()
    const ownsFocus = (explicit = false) => {
      const active = document.activeElement
      return (
        (!explicit && ownsFocusRegion(active)) ||
        hasPopup() ||
        (active !== textareaRef && isTextControl(active)) ||
        hasTextSelection()
      )
    }
    const focus = (explicit = false) => {
      if (defer() || ownsFocus(explicit)) return
      const ref = textareaRef
      if (!ref) return
      ref.focus({ preventScroll: true })
    }
    focus(force)
    if (!(event instanceof CustomEvent) || !event.detail?.restore) return
    const restore = () => {
      if (defer() || ownsFocus()) return
      window.focus()
      focus()
    }
    queueMicrotask(restore)
    requestAnimationFrame(() => {
      restore()
      requestAnimationFrame(restore)
      setTimeout(restore, 0)
      setTimeout(restore, 50)
    })
  }
  window.addEventListener("focusPrompt", onFocusPrompt)
  onCleanup(() => window.removeEventListener("focusPrompt", onFocusPrompt))

  const hold = createHold({
    target: () => textareaRef,
    busy: () => hasPopup() || hasTextSelection(),
  })
  window.addEventListener("focus", hold.reclaim)
  onCleanup(() => window.removeEventListener("focus", hold.reclaim))

  // Start a new task, carrying over the current prompt text (without auto-sending it)
  const onNewTaskRequest = () => {
    if (props.inline) return
    const draft = text().trim()
    const comments = reviewComments()
    const imgs = imageAttach.images()
    const browser = browsers()
    const scroll = textareaRef?.scrollTop ?? 0
    // Capture paste backing before tabs.add() switches the draft and clears it.
    const pastes = paste.pastes().map((item) => item.text)
    // Restore the new scope only after its carried draft has been stored.
    batch(() => {
      const id = tabs?.add()
      if (!id) session.clearCurrentSession()
      const key = id ? scopeDraftKey(boxKey(), pendingDraftKey(id) ?? "new") : draftKey()
      saveDraft(key, draft, comments, imgs, scroll, browser, undefined, pastes)
    })
  }
  window.addEventListener("newTaskRequest", onNewTaskRequest)
  onCleanup(() => window.removeEventListener("newTaskRequest", onNewTaskRequest))

  const captured = new Map<string, ReturnType<typeof readDraft>>()
  const onAgentManagerCaptureDraft = (event: Event) => {
    if (props.inline) return
    if (!(event instanceof CustomEvent) || typeof event.detail?.id !== "string") return
    captured.set(event.detail.id, readDraft())
  }
  window.addEventListener("agentManagerCaptureDraft", onAgentManagerCaptureDraft)
  onCleanup(() => window.removeEventListener("agentManagerCaptureDraft", onAgentManagerCaptureDraft))

  const onAgentManagerApplyDraft = (event: Event) => {
    if (props.inline) return
    if (!(event instanceof CustomEvent)) return
    const id = event.detail?.id
    const sid = event.detail?.sessionId
    const box = event.detail?.boxId
    if (typeof id !== "string" || typeof sid !== "string" || typeof box !== "string") return
    const draft = captured.get(id)
    captured.delete(id)
    if (!draft) return
    saveDraft(
      scopeDraftKey(box, sessionDraftKey(sid)),
      draft.text,
      draft.comments,
      draft.images,
      draft.scroll,
      draft.browsers,
      draft.contexts,
      draft.pastes,
      draft.mentions,
    )
  }
  window.addEventListener("agentManagerApplyDraft", onAgentManagerApplyDraft)
  onCleanup(() => window.removeEventListener("agentManagerApplyDraft", onAgentManagerApplyDraft))

  const onAgentManagerDiscardDraft = (event: Event) => {
    if (!(event instanceof CustomEvent) || typeof event.detail?.id !== "string") return
    captured.delete(event.detail.id)
  }
  window.addEventListener("agentManagerDiscardDraft", onAgentManagerDiscardDraft)
  onCleanup(() => window.removeEventListener("agentManagerDiscardDraft", onAgentManagerDiscardDraft))

  // Keyboard commands use the same confirmation as the toolbar.
  const onCompact = () => {
    if (props.inline) return
    if (!canCompact()) return
    setCompactConfirm(true)
  }
  window.addEventListener("compactSession", onCompact)
  onCleanup(() => window.removeEventListener("compactSession", onCompact))

  const onExport = () => {
    if (props.inline) return
    const id = session.currentSessionID()
    if (id) session.exportSessionTranscript(id)
  }
  window.addEventListener("exportSessionTranscript", onExport)
  onCleanup(() => window.removeEventListener("exportSessionTranscript", onExport))

  const isBusy = () =>
    isPromptBusy(session.status(), !!props.suggesting?.(), !!props.questioning?.(), session.submitting())
  const showIndexing = () =>
    !props.inline &&
    indexingButtonVisible(
      features().indexing,
      Boolean(settings()["indexing.showButtonWhenDisabled"] ?? true),
      config(),
      globalConfig(),
    )
  const isDisabled = () => sending() || !server.isConnected() || locked() || goal.pending()
  const canUseSpeech = () => canUseSpeechToText(config(), provider.authStates(), features().speechToText)
  const speechModel = () => selectedSpeechToTextModel(config(), speechModels.models())
  const hasInput = () =>
    text().trim().length > 0 ||
    imageAttach.images().length > 0 ||
    reviewComments().length > 0 ||
    browsers().length > 0 ||
    contexts().length > 0 ||
    !!props.inline?.parts.some((part) => part.type === "file" && !part.mime.startsWith("image/"))
  const forkVisible = () => !props.inline && !readonly() && !!(props.onForkDraft || tabs) && !session.cloudPreviewId()
  const forking = () => forks.active().has("prompt")
  const canFork = () =>
    forkVisible() &&
    !forking() &&
    (text().trim().length > 0 || imageAttach.images().length > 0) &&
    !imageAttach.pending() &&
    !speech.active()
  const forkPrompt = () => {
    if (!canFork()) return
    const draft = {
      text: paste.plainText(text()),
      images: imageAttach.images().map(({ dataUrl, mime, filename }) => ({ dataUrl, mime, filename })),
    }
    if (props.onForkDraft || tabs?.native) {
      const requestId = forks.start("prompt")
      if (!requestId) return
      if (props.onForkDraft) props.onForkDraft(draft, requestId)
      else vscode.postMessage({ type: "openPromptFork", requestId, draft })
      return
    }
    batch(() => {
      const id = tabs?.add()
      if (!id) return
      const images = draft.images.map((image) => ({ ...image, id: crypto.randomUUID() }))
      saveDraft(scopeDraftKey(boxKey(), pendingDraftKey(id)), draft.text, [], images, undefined, [])
    })
    showToast({ title: language.t("chat.fork.draftOpened") })
  }
  // Review, browser, and code context all need the composed message instead of
  // the server slash-command branch, which sends the raw args only.
  const hasStructuredInput = (data: unknown, browser: unknown) =>
    data != null || browser != null || contexts().length > 0
  const sendReady = () => !isDisabled() && goalReady() && !terminal.pending() && !git.pending() && !props.blocked?.()
  const canContinue = () =>
    !props.inline && !goal.active() && speech.state() === "idle" && !hasInput() && session.canResume()
  const goalReady = () => !goal.pending() && (!goal.active() || (!enhancing() && !imageAttach.pending()))
  const canSend = () =>
    sendReady() &&
    (speech.state() === "recording" ||
      (!speech.active() && (goal.active() ? goal.ready(text()) : hasInput() || canContinue())))
  const canSendContinue = () => sendReady() && !speech.active() && canContinue()
  const sendLabel = () => {
    if (props.blocked?.()) return language.t("prompt.action.send.permission")
    if (speech.state() === "recording") return language.t("prompt.action.send.recording")
    if (goal.active()) return language.t("prompt.goal.start")
    if (canSendContinue()) return language.t("prompt.action.continue")
    return language.t("prompt.action.send")
  }
  const agents = useRunningAgents()
  const mainRunning = () => isBusy() || session.currentSession()?.goal?.active === true
  const showStop = () =>
    !props.inline &&
    !goal.active() &&
    (mainRunning() || agents().length > 0) &&
    (!hasInput() || !!props.blocked?.()) &&
    speech.state() !== "recording"
  // Stop only ends the main agent's turn. Say so while background agents run.
  const stopLabel = () => {
    const count = agents().length
    if (!count) return language.t("prompt.action.stop")
    if (mainRunning()) return language.t("prompt.action.stop.background")
    return language.t("prompt.action.stop.agents")
  }
  const stop = () => {
    if (mainRunning()) return session.abort()
    for (const agent of agents()) vscode.postMessage({ type: "abort", sessionID: agent.id, scope: "tree" })
  }
  const isAtEnd = () =>
    textareaRef ? atEnd(textareaRef.selectionStart, textareaRef.selectionEnd, textareaRef.value.length) : false
  const highlightMentions = () => {
    const paths = new Set(mention.mentionedPaths())
    for (const token of mention.mentionedSessions().keys()) paths.add(token)
    for (const token of mention.mentionedModels()) paths.add(token)
    if (hasTerminalMention(text())) paths.add("terminal")
    if (hasGit() && hasGitChangesMention(text())) paths.add("git-changes")
    return paths
  }
  const skillLinks = (): PromptSkill[] =>
    session
      .skills()
      .filter(
        (skill) =>
          skill.location !== "builtin" &&
          skill.location !== "<built-in>" &&
          /(?:^|[\\/])SKILL\.md$/i.test(skill.location),
      )
      .map((skill) => ({ name: skill.name, location: skill.location }))
  const skillCommands = () =>
    new Set(
      slash
        .commands()
        .filter((cmd) => !isSkill(cmd))
        .map((cmd) => cmd.name),
    )
  // Model references are inline text tokens, not files, so they must not be
  // styled as or behave like clickable path mentions.
  const isModelMention = (text: string) => mention.mentionedModels().has(text.replace(/^@/, ""))
  const placeholder = () => {
    switch (server.connectionState()) {
      case "connecting":
        return language.t("prompt.placeholder.connecting")
      case "error":
        return language.t("prompt.placeholder.error")
      default: {
        // The contextual shortcut replaces the generic key help in the same template.
        const next = hint()
        if (!next) return language.t("prompt.placeholder.default")
        return language.t("prompt.placeholder.hint", {
          // Keep chords like "⌘K ⌘A" on one line.
          key: next.binding.replaceAll(" ", "\u00a0"),
          action: language.t(`prompt.shortcutHint.${next.label}`),
        })
      }
    }
  }
  // The same template as the placeholder, split around the key so it can render as keycaps.
  const keycaps = createMemo(
    () => {
      const state = server.connectionState()
      if (state === "connecting" || state === "error") return undefined
      const next = hint()
      if (!next) return undefined
      const mark = "\u0001"
      const parts = language
        .t("prompt.placeholder.hint", { key: mark, action: language.t(`prompt.shortcutHint.${next.label}`) })
        .split(mark)
      return { before: parts.at(0) ?? "", after: parts.at(1) ?? "", binding: next.binding }
    },
    undefined,
    // Recreate the overlay only when the visible tip changes, so its fade-in runs once per tip.
    { equals: (a, b) => a?.before === b?.before && a?.after === b?.after && a?.binding === b?.binding },
  )

  const canEdit = () =>
    server.isConnected() && !hasInput() && !enhancing() && !speech.active() && !terminal.pending() && !git.pending()
  createEffect(() => props.onEditReady?.(canEdit()))

  const edit = async (request: NonNullable<PromptInputProps["edit"]>) => {
    try {
      if (!canEdit() || request.sessionID !== session.currentSessionID()) return
      const parts = session.getParts(request.messageID)
      if (
        parts.some(
          (part) =>
            part.type !== "text" &&
            (part.type !== "file" ||
              (!part.source && !(part.mime.startsWith("image/") && part.url.startsWith("data:")))),
        )
      )
        return
      const state = revertPromptState(parts)
      if (!state.text.trim() && state.images.length === 0) return
      const key = draftKey()
      mention.closeMention()
      slash.close()
      ghost.dismiss()
      if (!(await session.deleteQueuedMessage(request.sessionID, request.messageID))) return
      if (!session.sessions().some((item) => item.id === request.sessionID)) return
      const active = draftKey() === key && textareaRef?.isConnected
      const value = [state.text, active ? text() : drafts.get(key)].filter(Boolean).join("\n\n")
      const images = [
        ...state.images.map((image) => ({ ...image, id: crypto.randomUUID(), filename: image.filename ?? "image" })),
        ...(active ? imageAttach.images() : (imageDrafts.get(key) ?? [])),
      ]
      const comments = active ? reviewComments() : (reviewDrafts.get(key) ?? [])
      const pastes = active ? paste.pastes().map((item) => item.text) : undefined
      const codeContexts = active ? contexts() : (contextDrafts.get(key) ?? [])
      savePromptDraft(key, value, comments, images, undefined, undefined, codeContexts, pastes, {
        paths: state.paths,
        sessions: state.sessions,
        files: state.files,
      })
      if (!active) return
      enhanceCounter++
      preEnhanceText = null
      preEnhancePastes = null
      history.reset()
      setText(value)
      mention.seedFromParts(state.paths, value, state.files)
      mention.seedSessions(state.sessions, value)
      replaceReviewComments(comments)
      setContexts(codeContexts)
      imageAttach.replace(images)
      adjustHeight()
      textareaRef?.focus()
      textareaRef?.setSelectionRange(value.length, value.length)
    } finally {
      props.onEditComplete?.()
    }
  }
  createEffect(
    on(
      () => props.edit,
      (request) => {
        if (request) void edit(request)
      },
    ),
  )

  const unsubAutoApprove = vscode.onMessage((message) => {
    if (message.type === "autoApproveState") {
      setAutoApprove(message.active)
    }
  })

  const restoreFailed = (failed: SendMessageFailedMessage) => {
    const restored = failedPrompt(failed)
    if (!restored) return
    const draft = restored.text
    if (
      (failed.draftID && isPendingDraftDiscarded(failed.draftID)) ||
      (failed.sessionID && isSessionDraftDiscarded(failed.sessionID))
    ) {
      if (failed.draftID) clearPendingDraftDiscarded(failed.draftID)
      if (failed.sessionID) clearSessionDraftDiscarded(failed.sessionID)
      return
    }
    if (failed.sessionID && !session.sessions().some((item) => item.id === failed.sessionID)) return
    const target = failed.sessionID
      ? scopeDraftKey(boxKey(), sessionDraftKey(failed.sessionID))
      : failed.draftID
        ? scopeDraftKey(boxKey(), pendingDraftKey(failed.draftID))
        : !session.currentSessionID() && !session.draftSessionID() && !session.userClearedSession()
          ? scopeDraftKey(boxKey(), "new")
          : undefined
    if (!target) return
    const comments = restored.comments
    const browser = restored.browsers
    const images = (failed.files ?? [])
      .filter((file) => file.mime.startsWith("image/") && file.url.startsWith("data:"))
      .map((file) => ({
        id: crypto.randomUUID(),
        filename: file.filename ?? "image",
        mime: file.mime,
        dataUrl: file.url,
      }))
    const files = (failed.files ?? []).flatMap((part) =>
      part.source?.type === "file" && part.url.startsWith("file:") ? [{ path: part.source.path, url: part.url }] : [],
    )
    const mentions = { paths: files.map((file) => file.path), files, sessions: [] }
    if (target !== draftKey()) {
      saveDraft(target, draft, comments, images, scrollDrafts.get(target) ?? 0, browser, [], undefined, mentions)
      return
    }
    // Do not overwrite a new draft the user started while the send was in flight.
    if (
      text().trim() ||
      reviewComments().length > 0 ||
      imageAttach.images().length > 0 ||
      browsers().length > 0 ||
      contexts().length > 0
    )
      return
    replaceReviewComments(comments)
    replace(browser)
    clearContexts()
    if (draft) {
      setText(draft)
      mention.restore(draft, mentions)
      if (textareaRef) {
        textareaRef.value = draft
        adjustHeight()
        textareaRef.focus()
      }
    }
    if (images.length === 0) return
    imageAttach.replace(images)
    imageDrafts.set(target, images)
  }

  const handleSandboxMessage = sandboxMessages({
    connected: server.isConnected,
    session: sandboxID,
    pending: sandboxRequest,
    clear: clearSandboxRequest,
    defaults: sandboxDefault,
    setDefault: setSandboxDefault,
    states: sandboxes,
    setStates: setSandboxes,
    reset: () => {
      sandboxAttempts = 0
      if (sandboxRetry) clearTimeout(sandboxRetry)
      sandboxRetry = undefined
    },
    retry: retrySandbox,
    refresh: requestSandbox,
    error: (reason) =>
      showToast({
        variant: "error",
        title: language.t("common.requestFailed"),
        description: reason,
      }),
  })

  const restoreBox = (message: Extract<ExtensionMessage, { type: "setChatBoxMessage" }>, key = draftKey()) => {
    if (defer(key, (key) => restoreBox(message, key))) return
    const mentions = { paths: message.paths ?? [], sessions: message.sessions ?? [], files: message.files }
    if (key !== draftKey()) {
      savePromptDraft(
        key,
        message.text,
        message.review ?? reviewDrafts.get(key) ?? [],
        message.images?.map((image) => ({ ...image, id: crypto.randomUUID(), filename: image.filename ?? "image" })) ??
          imageDrafts.get(key) ??
          [],
        scrollDrafts.get(key),
        message.browser ?? references.get(key) ?? [],
        undefined,
        undefined,
        mentions,
      )
      return
    }
    setText(message.text)
    paste.load(message.text, pasteDrafts.get(key) ?? [])
    mention.restore(message.text, mentions)
    if (textareaRef) {
      textareaRef.value = message.text
      adjustHeight()
    }
    if (message.review || message.browser) {
      replaceReviewComments(message.review ?? [])
      replace(message.browser ?? [])
    }
    if (message.images) {
      const imgs = message.images.map((img) => ({
        id: crypto.randomUUID(),
        filename: img.filename ?? "image",
        mime: img.mime,
        dataUrl: img.dataUrl,
      }))
      imageAttach.replace(imgs)
      imageDrafts.set(draftKey(), imgs)
    }
  }

  const appendBox = (message: Extract<ExtensionMessage, { type: "appendChatBoxMessage" }>, key = draftKey()) => {
    if (defer(key, (key) => appendBox(message, key))) return
    if (key !== draftKey()) {
      if (message.browser) {
        references.set(key, mergeBrowserReferences(references.get(key) ?? [], message.browser))
        return
      }
      const current = drafts.get(key) ?? ""
      drafts.set(key, current + (current && !current.endsWith("\n") ? "\n\n" : "") + message.text)
      return
    }
    const reference = message.browser
    if (reference) {
      if (reference.sessionId !== sid()) return
      replace(mergeBrowserReferences(browsers(), reference))
      textareaRef?.focus()
      return
    }
    const current = text()
    const separator = current && !current.endsWith("\n") ? "\n\n" : ""
    const next = current + separator + message.text
    setText(next)
    if (textareaRef) {
      textareaRef.value = next
      adjustHeight()
      textareaRef.focus()
      textareaRef.scrollTop = textareaRef.scrollHeight
      syncHighlightScroll()
    }
  }

  const appendContext = (message: Extract<ExtensionMessage, { type: "appendChatContext" }>, key = draftKey()) => {
    if (defer(key, (key) => appendContext(message, key))) return
    if (key !== draftKey()) {
      contextDrafts.set(key, mergeCodeContexts(contextDrafts.get(key) ?? [], [message.context]))
      return
    }
    replaceContexts(mergeCodeContexts(contexts(), [message.context]))
    textareaRef?.focus()
  }

  const appendReviews = (message: Extract<ExtensionMessage, { type: "appendReviewComments" }>, key?: string) => {
    const target =
      key ??
      (message.sessionID
        ? promptDraftKey(boxKey(), message.sessionID, {
            draft: props.pendingSessionID ?? session.draftSessionID(),
            current: session.currentSessionID(),
          })
        : draftKey())
    if (!target) return
    if (defer(target, (key) => appendReviews(message, key))) return
    if (target !== draftKey()) {
      reviewDrafts.set(target, mergeReviewComments(reviewDrafts.get(target) ?? [], message.comments))
      return
    }
    const empty =
      !text().trim() && reviewComments().length === 0 && imageAttach.images().length === 0 && browsers().length === 0
    replaceReviewComments(mergeReviewComments(reviewComments(), message.comments))
    if (message.autoSend && empty && !isDisabled() && !props.blocked?.()) {
      void handleSend()
      return
    }
    textareaRef?.focus()
  }

  const created = (message: Extract<ExtensionMessage, { type: "sessionCreated" }>) => {
    const raw = createdDraftKey(message.draftID, sandboxRequest(undefined) !== undefined)
    if (!raw) return
    const source = scopeDraftKey(boxKey(), raw)
    const target = scopeDraftKey(boxKey(), sessionDraftKey(message.session.id))
    goal.move(source, target, message.session.id)
    if (message.draftID) history.move(message.draftID, message.session.id)
    const queued = deferred.get(source)
    if (queued) {
      deferred.set(target, [...queued, ...(deferred.get(target) ?? [])])
      deferred.delete(source)
    }
    if (source === draftKey()) saveDraft(source, text(), reviewComments(), imageAttach.images())
    const from = reviewDrafts.get(source)
    const to = reviewDrafts.get(target)
    if (from && to) {
      reviewDrafts.set(target, mergeReviewComments(from, to))
      reviewDrafts.delete(source)
    }
    // Mention origins follow the text; movePromptDraft keeps an existing target draft.
    const mentions = mentionDrafts.get(source)
    if (mentions && !drafts.has(target)) mentionDrafts.set(target, mentions)
    mentionDrafts.delete(source)
    movePromptDraft(
      {
        text: drafts,
        comments: reviewDrafts,
        images: imageDrafts,
        scrolls: scrollDrafts,
        browsers: references,
        pastes: pasteDrafts,
        contexts: contextDrafts,
      },
      source,
      target,
    )
    if (message.draftID) promotePromptDraft(boxKey(), message.draftID, message.session.id)
    if (
      message.draftID &&
      !session.currentSessionID() &&
      (props.pendingSessionID ?? session.draftSessionID()) === message.draftID
    ) {
      session.setDraftSessionID(message.session.id)
    }
  }

  const unsubscribe = vscode.onMessage((message) => {
    if (handleSandboxMessage(message)) return
    if (props.inline && !["enhancePromptResult", "enhancePromptError", "filePickerResult"].includes(message.type))
      return

    if (message.type === "setChatBoxMessage") {
      restoreBox(message)
    }

    if (message.type === "appendChatBoxMessage") appendBox(message)

    if (message.type === "appendChatContext") appendContext(message)

    if (message.type === "appendReviewComments") appendReviews(message)

    if (message.type === "triggerTask") {
      if (isDisabled()) return
      const sel = session.selected(sid())
      session.sendMessage(
        message.text,
        sel?.providerID,
        sel?.modelID,
        undefined,
        undefined,
        ctx(),
        undefined,
        undefined,
        undefined,
        message.injectedTitle,
      )
    }

    if (message.type === "sendMessageFailed") {
      if (message.messageID && goal.finish(message.messageID, false)) {
        return
      }
      restoreFailed(message as SendMessageFailedMessage)
    }

    if (message.type === "sessionCommandCompleted") {
      goal.finish(message.messageID, true)
    }

    if (message.type === "sessionCreated") created(message)

    if (message.type === "action" && message.action === "focusInput") {
      textareaRef?.focus()
    }

    if (message.type === "action" && message.action === "restoreInput") {
      if (hasPopup() || hasTextSelection()) return
      const active = document.activeElement
      if (ownsFocusRegion(active)) return
      if (active && active !== textareaRef && isTextControl(active)) return
      textareaRef?.focus({ preventScroll: true })
    }

    if (message.type === "enhancePromptResult") {
      const result = message as import("../../types/messages").EnhancePromptResultMessage
      if (result.requestId === `enhance-${draftKey()}-${enhanceCounter}`) {
        setText(result.text)
        mention.seedFromText(result.text)
        setEnhancing(false)
        if (textareaRef) {
          textareaRef.value = result.text
          adjustHeight()
          textareaRef.focus()
        }
      }
    }

    if (message.type === "enhancePromptError") {
      const result = message as import("../../types/messages").EnhancePromptErrorMessage
      if (result.requestId === `enhance-${draftKey()}-${enhanceCounter}`) {
        setEnhancing(false)
      }
    }

    if (message.type === "filePickerResult") {
      if (defer(draftKey(), () => mention.insertFilePickerResult(message.path, message.requestId))) return
      mention.insertFilePickerResult(message.path, message.requestId)
    }
  })
  vscode.postMessage({ type: "requestAutoApproveState" })

  onCleanup(() => {
    props.onEditReady?.(false)
    // Keep delayed host input in its draft even if the composer unmounts before acknowledgement.
    flushing = true
    for (const [key, work] of deferred) work.forEach((apply) => apply(key))
    deferred.clear()
    // Persist current draft before unmounting
    if (loaded) saveDraft(loaded, text(), reviewComments(), imageAttach.images())
    if (sandboxRetry) clearTimeout(sandboxRetry)
    unsubAutoApprove()
    unsubscribe()
  })

  const acceptSuggestion = () => {
    if (readonly()) return
    const result = ghost.accept()
    if (!result) return

    const val = text() + result.text
    setText(val)

    if (textareaRef) {
      textareaRef.value = val
      adjustHeight()
      syncHighlightScroll()
    }
  }

  const syncGhost = () => ghost.sync(textareaRef)

  const scrollToActiveItem = () => {
    if (!dropdownRef) return
    const items = dropdownRef.querySelectorAll(".file-mention-item")
    const active = items[mention.mentionIndex()] as HTMLElement | undefined
    if (active) active.scrollIntoView({ block: "nearest" })
  }

  const scrollToActiveSlashItem = () => {
    if (!slashDropdownRef) return
    const items = slashDropdownRef.querySelectorAll(".slash-command-item")
    const active = items[slash.index()] as HTMLElement | undefined
    if (active) active.scrollIntoView({ block: "nearest" })
  }

  const syncHighlightScroll = () => {
    if (!textareaRef) return
    scrollDrafts.set(draftKey(), textareaRef.scrollTop)
    if (highlightRef) highlightRef.scrollTop = textareaRef.scrollTop
  }

  const adjustHeight = () => {
    if (!textareaRef) return
    textareaRef.style.height = "auto"
    // Empty drafts use rows=1 and the CSS minimum without forcing layout.
    if (!textareaRef.value) return
    const style = getComputedStyle(textareaRef)
    const limit =
      props.inline && !props.inline.expanded
        ? parseFloat(style.lineHeight) * 3 + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
        : 200
    textareaRef.style.height = `${Math.min(textareaRef.scrollHeight, limit)}px`
  }

  const handlePaste = (e: ClipboardEvent) => {
    if (readonly()) {
      e.preventDefault()
      return
    }
    imageAttach.handlePaste(e)
    // Collapse a large plain-text paste into a chip before the browser inserts
    // it; images and files keep the default path.
    if (
      textareaRef &&
      paste.paste(e, textareaRef, setText, () => {
        adjustHeight()
        syncHighlightScroll()
      })
    ) {
      return
    }
    // After pasting text, the textarea content changes but the layout may not
    // have reflowed yet, causing the caret position to be visually out of sync.
    // Defer height recalculation to after the browser completes the reflow.
    requestAnimationFrame(() => {
      adjustHeight()
      syncHighlightScroll()
    })
  }
  const onPaste = (event: ClipboardEvent) => {
    if (!props.inline && document.querySelector(".user-message-editor")) return
    pasteToPrompt(event, textareaRef, handlePaste)
  }
  window.addEventListener("paste", onPaste)
  onCleanup(() => window.removeEventListener("paste", onPaste))

  const handleInput = (e: InputEvent) => {
    const target = e.target as HTMLTextAreaElement
    if (readonly()) {
      target.value = text()
      paste.afterInput()
      return
    }
    const val = target.value
    setText(val)
    // setText has reconciled by here, so the span this edit recorded is spent.
    paste.afterInput()
    preEnhanceText = null
    preEnhancePastes = null
    adjustHeight()
    syncHighlightScroll()
    history.reset()

    if (!goal.active()) slash.onInput(val, target.selectionStart ?? val.length)
    mention.onInput(val, target.selectionStart ?? val.length)
    ghost.setMentionOpen(slash.show() || mention.showMention())
    ghost.scheduleRequest(val, textareaRef)
  }

  const escape = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return false
    if (hasPopup()) return true
    if (props.inline && !ghost.text() && !slash.show() && !mention.showMention()) {
      e.preventDefault()
      e.stopPropagation()
      if (!sending()) props.inline.onCancel()
      return true
    }
    if (!ghost.text() && !goal.active() && !isBusy()) return false
    e.preventDefault()
    e.stopPropagation()
    if (ghost.text()) ghost.dismiss()
    else if (goal.active()) goal.cancel()
    else session.abort()
    return true
  }

  // Native undo/redo. Plain undo falls through to handleKeyDown when an
  // Enhance result can be reverted first.
  const undo = (e: KeyboardEvent): boolean => {
    const action = undoKey(e)
    if (!action) return false
    e.stopPropagation()
    if (action === "undo" && preEnhanceText !== null) return false
    e.preventDefault()
    if (readonly()) return true
    document.execCommand(action)
    return true
  }

  const handleKeyDown = (e: KeyboardEvent) => {
    if (goal.pending()) {
      escape(e)
      return
    }
    if (locked()) return
    // Undo enhanced prompt with Ctrl+Z / ⌘Z
    if (undoKey(e) === "undo" && preEnhanceText !== null) {
      e.preventDefault()
      const restored = preEnhanceText
      const pastes = preEnhancePastes
      preEnhanceText = null
      preEnhancePastes = null
      setText(restored)
      if (textareaRef) {
        textareaRef.value = restored
        paste.load(restored, pastes ?? [])
        adjustHeight()
      }
      return
    }

    // Atomic mention removal on backspace
    if (
      mention.handleBackspace(e, textareaRef, setText, () => {
        adjustHeight()
        syncHighlightScroll()
      })
    )
      return

    // Atomic collapsed-paste removal on backspace
    if (paste.backspace(e, textareaRef, setText)) {
      adjustHeight()
      syncHighlightScroll()
      return
    }

    // Skip cursor over mentions and collapsed pastes on arrow keys
    paste.arrow(e, textareaRef)
    if (mention.handleArrowKey(e, textareaRef)) return

    if (slash.onKeyDown(e, textareaRef, setText, adjustHeight)) {
      ghost.setMentionOpen(slash.show())
      queueMicrotask(scrollToActiveSlashItem)
      return
    }

    if (mention.onKeyDown(e, textareaRef, setText, adjustHeight)) {
      ghost.setMentionOpen(mention.showMention())
      queueMicrotask(scrollToActiveItem)
      return
    }

    // Prompt history: ArrowUp/ArrowDown at cursor boundaries cycles through sent prompts
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      const start = textareaRef?.selectionStart ?? 0
      const end = textareaRef?.selectionEnd ?? 0
      if (start !== end) return // don't replace active text selection
      const cursor = start
      const direction = e.key === "ArrowUp" ? ("up" as const) : ("down" as const)
      const backing = paste.pastes().map((item) => item.text)
      const entry = history.navigate(direction, text(), cursor, backing)
      if (entry !== null) {
        e.preventDefault()
        setText(entry.text)
        paste.load(entry.text, entry.pastes)
        if (textareaRef) {
          textareaRef.value = entry.text
          adjustHeight()
          const pos = direction === "up" ? 0 : entry.text.length
          textareaRef.setSelectionRange(pos, pos)
        }
        return
      }
    }

    // Shift+Tab cycles reasoning effort variants (setting: chat.shiftTabCyclesVariant).
    // When disabled or no variants exist, fall through to default focus navigation.
    if (e.key === "Tab" && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (settings()["chat.shiftTabCyclesVariant"] === false) return
      const list = session.variantList(sid())
      if (list.length === 0) return
      const next = cycleVariant(session.currentVariant(sid()), list)
      e.preventDefault()
      session.selectVariant(next, sid())
      return
    }

    if (e.key === "Tab" && !e.shiftKey && ghost.text()) {
      if (!isAtEnd()) return
      e.preventDefault()
      acceptSuggestion()
      return
    }
    if (e.key === "ArrowRight" && ghost.text()) {
      if (!isAtEnd()) return
      e.preventDefault()
      acceptSuggestion()
      return
    }
    if (escape(e)) return
    if (isEnterKeyCommitNotIme(e) && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  const canEnhance = () => !isBusy() && !isDisabled() && !enhancing()

  const handleOpenIndexingSettings = () => {
    vscode.postMessage({ type: "openSettingsTab", tab: "indexing" })
  }

  const handleOpenMcpSettings = (name: string) => {
    vscode.postMessage({ type: "openSettingsTab", tab: "agentBehaviour", subtab: "mcpServers", focus: name })
  }

  const sessionIssues = createMemo(() =>
    mcpAuthIssues(session.mcpAuth().needsAuth, session.mcpAuth().busy, language.t, {
      signIn: (name) => session.signInMcp(name),
      openSettings: handleOpenMcpSettings,
    }),
  )

  const handleEnhance = () => {
    if (isDisabled() || enhancing() || isBusy()) return
    const draft = paste.plainText(text()).trim()
    if (!draft) {
      const description = language.t("prompt.action.enhanceDescription")
      setText(description)
      if (textareaRef) {
        textareaRef.value = description
        adjustHeight()
        textareaRef.focus()
      }
      return
    }
    preEnhanceText = text()
    preEnhancePastes = paste.pastes().map((item) => item.text)
    enhanceCounter++
    setEnhancing(true)
    vscode.postMessage({ type: "enhancePrompt", text: draft, requestId: `enhance-${draftKey()}-${enhanceCounter}` })
  }

  const insertSpeechText = (value: string) => {
    const ref = textareaRef
    const current = text()
    const start = ref?.selectionStart ?? current.length
    const end = ref?.selectionEnd ?? start
    const result = insertSpacedText(current, value, start, end)

    setText(result.text)
    if (!ref) return
    ref.value = result.text
    ref.setSelectionRange(result.pos, result.pos)
    ref.focus()
    adjustHeight()
    syncHighlightScroll()
    ghost.scheduleRequest(result.text, ref)
  }

  const startSpeech = () => {
    speech.start({ model: speechModel(), insert: insertSpeechText })
  }

  const transcribeAndSend = () => {
    const key = draftKey()
    const id = sid()
    const context = ctx()
    const value = text()
    const comments = reviewComments()
    const browser = browsers()
    const images = imageAttach.images()
    speech.stop({
      done: () => void handleSend(),
      ready: () =>
        draftKey() === key &&
        sid() === id &&
        ctx() === context &&
        text() === value &&
        reviewComments() === comments &&
        browsers() === browser &&
        imageAttach.images() === images,
    })
  }

  const shortcut = createSpeechShortcut({
    speech,
    disabled: () => !canUseSpeech() || isDisabled(),
    start: startSpeech,
    finish: (submit) => {
      if (submit) {
        transcribeAndSend()
        return
      }
      speech.stop()
    },
  })
  const speechDown = (e: KeyboardEvent): boolean => {
    if (!shortcut.down(e)) return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }
  const speechUp = (e: KeyboardEvent): boolean => {
    if (!shortcut.up(e)) return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }
  onCleanup(shortcut.reset)

  const handleSendClick = () => {
    if (speech.state() !== "recording" || !canSend()) {
      void handleSend()
      return
    }
    transcribeAndSend()
  }

  const runMemory = (memory: NonNullable<ReturnType<typeof parseMemoryCommand>>) => {
    if (memory.kind === "usage") {
      showToast({ variant: "error", title: language.t("chat.memory.command.failed"), description: memory.reason })
      return false
    }
    if (memory.kind === "help") {
      const value = "/memory "
      setText(value)
      if (textareaRef) {
        textareaRef.value = value
        textareaRef.setSelectionRange(value.length, value.length)
        textareaRef.focus()
      }
      slash.onInput(value, value.length)
      adjustHeight()
      return false
    }
    if (isDisabled() || speech.active() || terminal.pending() || git.pending() || props.blocked?.()) return false
    const status = projectMemory.status()
    if (
      memory.kind === "operation" &&
      (memory.operation === "remember" || memory.operation === "correct" || memory.operation === "forget") &&
      status &&
      !status.state.enabled
    ) {
      showToast({ variant: "error", title: language.t("chat.memory.project.disabled") })
      return false
    }
    if (memory.kind === "show") vscode.postMessage({ type: "memoryShow", mode: "show", sessionID: sid() })
    if (memory.kind === "operation") {
      if (memory.operation === "status") {
        vscode.postMessage({ type: "memoryShow", mode: "status", sessionID: sid() })
        return true
      }
      vscode.postMessage({
        type: "memoryOperation",
        operation: memory.operation,
        sessionID: sid(),
        ...(memory.operation === "auto" ? { mode: memory.mode } : {}),
        ...(memory.operation === "purge" ? { confirm: memory.confirm } : {}),
        ...(memory.operation === "remember" || memory.operation === "correct" ? { text: memory.text } : {}),
        ...(memory.operation === "forget" ? { query: memory.query } : {}),
      })
    }
    return true
  }

  const setMemoryText = (memory: ParsedMemoryCommand) => {
    const rest = memoryRest(memory)
    mention.restore(rest, mention.snapshot(rest))
    setText(rest)
    if (textareaRef) {
      textareaRef.value = rest
      textareaRef.setSelectionRange(0, 0)
      textareaRef.focus()
    }
  }

  const command = (draft: string) => {
    const match = draft.match(/^\/(\S+)/)
    const word = match?.[1]
    const entry = word
      ? (slash.commands().find((c) => c.name === word) ?? slash.commands().find((c) => c.hints.includes(word)))
      : undefined
    return { match, entry }
  }

  const submitEdit = async (message: string, files: FileAttachment[]) => {
    if (!props.inline) return
    setSending(true)
    try {
      const parsed = command(message)
      const entry = parsed.entry
      const accepted = await props.inline.onSubmit(message, imageAttach.images(), session.selected(sid()), {
        agent: session.selectedAgent(sid()),
        variant: session.currentVariant(sid()) ?? null,
        files: files.filter((file) => !imageAttach.images().some((image) => image.dataUrl === file.url)),
        ...(entry && !entry.action && parsed.match
          ? { command: { name: entry.name, args: message.slice(parsed.match[0].length).trim() } }
          : {}),
      })
      if (accepted) props.inline.onCancel()
    } catch (error) {
      showToast({ variant: "error", title: language.t("common.requestFailed"), description: String(error) })
    } finally {
      setSending(false)
    }
  }

  const prepare = (draft: string) =>
    props.inline ||
    goal.prepare(draft, () => {
      setText("")
      slash.close()
      ghost.dismiss()
      adjustHeight()
    })
  const memoryCommand = (draft: string) => (goal.active() || props.inline ? undefined : parseMemoryCommand(draft))
  const clientCommand = (entry: ReturnType<typeof command>["entry"]) => !props.inline && !!entry?.action
  const empty = (message: string, images: ImageAttachment[]) => !message && images.length === 0 && !hasInput()

  const handleSend = async () => {
    if (sending()) return
    // Collapsed pastes are expanded to their full content before anything reads
    // the draft: sending, attachments, slash detection, and history all see the
    // real text, never the placeholder.
    const draft = paste.plainText(text()).trim()
    if (!prepare(draft)) return
    const objective = goal.active()

    const memory = memoryCommand(draft)
    if (memory) {
      if (!runMemory(memory)) return
      history.append(draft)
      setMemoryText(memory)
      clearReviewComments()
      clear()
      clearContexts()
      imageAttach.clear()
      mention.closeMention()
      slash.close()
      drafts.delete(draftKey())
      reviewDrafts.delete(draftKey())
      contextDrafts.delete(draftKey())
      imageDrafts.delete(draftKey())
      mentionDrafts.delete(draftKey())
      scrollDrafts.delete(draftKey())
      pasteDrafts.delete(draftKey())
      if (textareaRef) textareaRef.style.height = "auto"
      return
    }

    // Detect slash command (hoisted for both client and server command checks).
    // Prioritize exact name matches over hint/alias matches so that a server
    // command named e.g. "continue" is not hijacked by a client alias.
    const parsed = command(objective ? "" : draft)
    const cmdMatch = parsed.match
    const matched = parsed.entry

    // Client-side slash command — runs locally without a backend round-trip
    if (clientCommand(matched) && matched) {
      if (matched.enabled && !matched.enabled()) return
      setText("")
      mention.restore("")
      clearReviewComments()
      clear()
      clearContexts()
      imageAttach.clear()
      mention.closeMention()
      slash.close()
      drafts.delete(draftKey())
      reviewDrafts.delete(draftKey())
      contextDrafts.delete(draftKey())
      imageDrafts.delete(draftKey())
      mentionDrafts.delete(draftKey())
      scrollDrafts.delete(draftKey())
      pasteDrafts.delete(draftKey())
      if (textareaRef) textareaRef.style.height = "auto"
      matched.action?.()
      return
    }

    const imgs = imageAttach.images()
    const pending = reviewComments()
    const review = pending.length > 0 ? formatReviewCommentsMarkdown(pending) : ""
    // The user's own text comes last so it can override the default push behavior.
    const push = pushInstruction(pending, settings()["agentManager.pushFixes"] !== false)
    const browserData = browserFeedbackData(browsers())
    const browserText = browserData ? formatBrowserFeedback(browserData.references) : ""
    const contextText = formatCodeContexts(contexts())
    const message = [review, browserText, push, contextText, draft].filter(Boolean).join("\n\n")
    if (canSendContinue()) {
      session.resume()
      return
    }
    const data = review ? { version: 1 as const, comments: pending } : undefined
    if (empty(message, imgs) || !sendReady() || speech.active()) return

    const mentionFiles = mention.parseFileAttachments(draft)
    const imgFiles = imgs.map((img) => ({ mime: img.mime, url: img.dataUrl, filename: img.filename }))
    const origin = session.currentSessionID()
    const pendingId = props.pendingSessionID ?? (!origin ? session.draftSessionID() : undefined)
    const id = origin ?? pendingId
    beginPending(pendingId)
    const sel = session.selected(id)
    const context = ctx()
    const key = draftKey()
    const stamp = fingerprint(key)

    const terminalFile = await terminal
      .resolveAttachment(message, id, readTerminalContext(props.terminalContext))
      .catch((err: Error) => {
        showToast({ variant: "error", title: "Terminal context unavailable", description: err.message })
        return undefined
      })
    if (hasTerminalMention(message) && !terminalFile) {
      finishPending(pendingId)
      return
    }

    const gitFile = await git.resolveAttachment(message, id, context).catch((err: Error) => {
      showToast({ variant: "error", title: "Git changes unavailable", description: err.message })
      return undefined
    })
    if (hasGit() && hasGitChangesMention(message) && !gitFile) {
      finishPending(pendingId)
      return
    }
    if (isDisabled()) {
      finishPending(pendingId)
      return
    }
    if (finishPending(pendingId)) return

    const allFiles = [
      ...mentionFiles,
      ...imgFiles,
      ...(terminalFile ? [terminalFile] : []),
      ...(gitFile ? [gitFile] : []),
    ]
    const attachments = allFiles.length > 0 ? allFiles : undefined

    if (props.inline) {
      await submitEdit(message, allFiles)
      return
    }

    if (objective) {
      mention.closeMention()
      slash.close()
      ghost.dismiss()
      goal.send(
        key,
        stamp,
        ["goal", `-- ${message}`, sel?.providerID, sel?.modelID, attachments, pendingId, context, origin ?? null],
        id,
      )
      return
    }

    // Server-side slash command (cmdMatch/matched already computed above)
    if (matched && !hasStructuredInput(data, browserData)) {
      const args = draft.slice(cmdMatch![0].length).trim()
      const accepted = session.sendCommand(
        matched.name,
        args,
        sel?.providerID,
        sel?.modelID,
        attachments,
        pendingId,
        context,
        origin ?? null,
        {
          agent: matched.agent,
          model: matched.model,
          variant: matched.variant,
        },
      )
      if (!accepted) return
    } else {
      const accepted = session.sendMessage(
        message,
        sel?.providerID,
        sel?.modelID,
        attachments,
        pendingId,
        context,
        data,
        origin ?? null,
        browserData,
      )
      if (!accepted) return
    }

    // `id` was captured before the terminal/git attachment awaits above, so it still
    // names the conversation this message was actually sent to even if the user has
    // since switched to a different conversation.
    clearDraft(key, draft, id)
  }

  const clearDraft = (key: string, value?: string, historyKey?: string) => {
    if (value === undefined) {
      const active = key === draftKey()
      const source = active ? text() : (drafts.get(key) ?? "")
      const backing = active ? paste.pastes().map((item) => item.text) : (pasteDrafts.get(key) ?? [])
      value = paste.plainTextFor(source, backing).trim()
    }
    history.append(value, historyKey)
    drafts.delete(key)
    reviewDrafts.delete(key)
    references.delete(key)
    contextDrafts.delete(key)
    imageDrafts.delete(key)
    mentionDrafts.delete(key)
    scrollDrafts.delete(key)
    pasteDrafts.delete(key)
    if (draftKey() !== key) return

    history.reset()
    setText("")
    mention.restore("")
    clearReviewComments()
    setBrowsers([])
    clearContexts()
    imageAttach.clear()
    mention.closeMention()
    slash.close()

    if (textareaRef) textareaRef.style.height = "auto"
  }

  onMount(() => {
    vscode.postMessage({ type: "requestSkills" })
    if (props.inline) return
    registerPromptMentionDrop(containerRef, (drop) => {
      const ref = textareaRef
      if (!ref || !ref.isConnected || readonly()) return false
      return mention.insertDrop(drop, ref, setText, server.workspaceDirectory(), adjustHeight)
    })
    onCleanup(() => registerPromptMentionDrop(undefined, undefined))
  })

  // Progressive toolbar fold, driven by the toolbar width and font size only.
  // The list goes from low to high priority, so low priority actions fold first
  // and the actions next to voice and send stay in place. All sizes are read
  // from the DOM, so a larger font scales the fold steps.
  let hintRef: HTMLDivElement | undefined
  let pinnedRef: HTMLDivElement | undefined
  let usageRef: HTMLDivElement | undefined
  let controls: HTMLDivElement | undefined
  const search = useTranscriptSearch()
  const hasMessages = createMemo(() => session.messages().length > 0)
  const canCompact = createMemo(
    () => session.status() === "idle" && session.visibleMessages().length > 0 && !!session.selected(),
  )
  createEffect(on(sid, () => setCompactConfirm(false), { defer: true }))
  createEffect(() => {
    if (!canCompact()) setCompactConfirm(false)
  })
  const tokens = createMemo(() => session.contextUsage()?.tokens.toLocaleString(language.locale()))
  const toggleSearch = () => (search.active() ? search.closeSearch() : search.setActive(true))
  const [metrics, setMetrics] = createSignal({ width: Number.POSITIVE_INFINITY, pinned: 0, slot: 26, reserve: 210 })
  onMount(() => {
    const measure = () => {
      const hint = hintRef
      const pinned = pinnedRef
      if (!hint || !pinned) return
      const box = getComputedStyle(hint)
      const actions = pinned.parentElement
      const button = actions?.querySelector<HTMLElement>(".prompt-action [data-component='icon-button']")
      const gap = actions ? parseFloat(getComputedStyle(actions).columnGap) || 0 : 0
      setMetrics({
        width:
          hint.clientWidth -
          parseFloat(box.paddingLeft) -
          parseFloat(box.paddingRight) -
          (parseFloat(box.columnGap) || 0),
        pinned:
          pinned.getBoundingClientRect().width +
          (usageRef?.getBoundingClientRect().width ?? 0) +
          (controls?.getBoundingClientRect().width ?? 0) +
          gap * 2,
        slot: (button?.getBoundingClientRect().width ?? 22) + gap,
        reserve: reserve(hint),
      })
    }
    const observer = new ResizeObserver(measure)
    if (hintRef) observer.observe(hintRef)
    if (pinnedRef) observer.observe(pinnedRef)
    if (usageRef) observer.observe(usageRef)
    if (controls) observer.observe(controls)
    onCleanup(() => observer.disconnect())
  })
  const foldable = createMemo(() => {
    const list: OverflowItem[] = []
    if (showIndexing()) {
      const tone = indexing.tone()
      list.push({
        key: "indexing",
        icon: "database",
        label: language.t("prompt.action.indexing"),
        description: indexing.status().message || indexing.label(),
        tone: tone === "muted" ? undefined : tone,
        dot: tone === "error" || tone === "warning" ? tone : undefined,
        run: handleOpenIndexingSettings,
      })
    }
    list.push({
      key: "search",
      icon: "magnifying-glass",
      label: language.t("chat.search.toggle"),
      disabled: !hasMessages(),
      run: toggleSearch,
    })
    if (sandboxVisible())
      list.push({
        key: "sandbox",
        icon: "lock",
        label: language.t(sandboxEnabled() ? "prompt.action.sandbox.disable" : "prompt.action.sandbox.enable"),
        description:
          sandboxReady() && !sandboxAvailable() ? (sandboxReason() ?? language.t("common.requestFailed")) : undefined,
        disabled: sandboxDisabled(),
        tone: sandboxEnabled() ? "success" : undefined,
        dot: sandboxEnabled() ? "success" : undefined,
        run: toggleSandbox,
      })
    list.push({
      key: "enhance",
      icon: "wand-sparkles",
      label: language.t("prompt.action.enhance"),
      disabled: !canEnhance(),
      busy: enhancing(),
      run: handleEnhance,
    })
    list.push({
      key: "approve",
      icon: "shield",
      label: language.t(autoApprove() ? "prompt.action.autoApprove.disable" : "prompt.action.autoApprove.enable"),
      description: language.t("prompt.action.autoApprove.sandboxExcluded"),
      tone: autoApprove() ? "success" : undefined,
      dot: autoApprove() ? "success" : undefined,
      run: () => vscode.postMessage({ type: "toggleAutoApprove" }),
    })
    return props.inline ? list.filter((item) => !["compact", "search", "indexing"].includes(item.key)) : list
  })
  const shown = createMemo(() => fold({ ...metrics(), count: foldable().length }))
  const hidden = createMemo(() => foldable().slice(0, foldable().length - shown()))
  const folded = (key: string) => hidden().some((item) => item.key === key)

  return (
    <div
      ref={containerRef}
      class="prompt-input-container"
      data-inline={props.inline ? "" : undefined}
      aria-busy={sending()}
      onPaste={(event) => {
        if (props.inline) event.stopPropagation()
      }}
      classList={{
        "prompt-input-container--dragging": imageAttach.dragging(),
        "prompt-input-container--mention-drop": promptMentionOver(),
        "prompt-input-container--fork": forkVisible(),
      }}
      onDragOver={imageAttach.handleDragOver}
      onDragLeave={imageAttach.handleDragLeave}
      onDrop={(event) => {
        if (readonly()) {
          event.preventDefault()
          return
        }
        imageAttach.handleDrop(event)
      }}
    >
      <Show when={goal.active()}>
        <GoalHeader
          onCancel={() => {
            goal.cancel()
            textareaRef?.focus()
          }}
        />
      </Show>
      <Show when={contexts().length > 0}>
        <CodeContextChips
          contexts={contexts()}
          sessionID={sid()}
          onRemove={removeContext}
          onClear={() => {
            if (!readonly()) clearContexts()
          }}
        />
      </Show>
      <Show when={reviewComments().length > 0}>
        <ReviewComments
          comments={reviewComments()}
          sessionID={sid()}
          onRemove={removeReviewComment}
          onClear={(ids) => {
            if (!readonly()) replaceReviewComments(reviewComments().filter((item) => !ids.includes(item.id)))
          }}
        />
      </Show>
      <Show when={browsers().length > 0}>
        <div data-component="browser-references">
          <BrowserReferences
            references={browsers()}
            onRemove={remove}
            onClear={() => {
              if (!readonly()) clear()
            }}
          />
        </div>
      </Show>
      <div class="mention-model-anchor" aria-hidden="true">
        <ModelSelectorBase
          value={null}
          trigger={mentionTrigger}
          collapsed
          onSelect={(providerID, modelID) => {
            if (providerID && modelID) mention.selectModelReference(providerID, modelID, adjustHeight)
          }}
          onCancel={() => {
            mention.closeMention()
            textareaRef?.focus()
          }}
        />
      </div>
      <Show when={mention.showMention()}>
        <div class="file-mention-dropdown" ref={dropdownRef}>
          <Show
            when={!mention.sessionPicker()}
            fallback={
              <SessionMentionPicker
                sessions={mention.sessionCandidates()}
                onSelect={(picked) => {
                  if (textareaRef) mention.selectSession(picked, textareaRef, setText, adjustHeight)
                }}
                onClose={() => {
                  mention.closeMention()
                  textareaRef?.focus()
                }}
              />
            }
          >
            <Show
              when={!mention.worktreePicker() && mention.mentionResults().length > 0}
              fallback={
                <Show
                  when={mention.worktreePicker()}
                  fallback={<div class="file-mention-empty">No files or folders found</div>}
                >
                  <WorktreeMentionPicker
                    worktrees={mention.worktreeCandidates()}
                    onSelect={(picked) => {
                      if (textareaRef) mention.selectWorktree(picked, textareaRef, setText, adjustHeight)
                    }}
                    onClose={() => {
                      mention.closeMention()
                      textareaRef?.focus()
                    }}
                  />
                </Show>
              }
            >
              <For each={mention.mentionResults()}>
                {(item, index) => (
                  <>
                    {/* Rendered in the webview rather than as a native `title`, which
                        macOS does not reliably show inside VS Code webviews. */}
                    <Tooltip
                      value={
                        item.type === "file" || item.type === "folder" || item.type === "opened-file"
                          ? item.value
                          : undefined
                      }
                      placement="top-start"
                      contentClass="file-mention-tooltip"
                    >
                      <div
                        class="file-mention-item"
                        data-type={item.type}
                        classList={{ "file-mention-item--active": index() === mention.mentionIndex() }}
                        onMouseDown={(e) => {
                          e.preventDefault()
                          if (textareaRef) mention.selectMention(item, textareaRef, setText, adjustHeight)
                        }}
                        onMouseEnter={() => mention.setMentionIndex(index())}
                      >
                        <MentionItemContent item={item} />
                      </div>
                    </Tooltip>
                    <Show when={divides(index())}>
                      <div class="file-mention-separator" />
                    </Show>
                  </>
                )}
              </For>
            </Show>
          </Show>
        </div>
      </Show>
      <Show when={slash.show()}>
        <div class="slash-command-dropdown" ref={slashDropdownRef}>
          <Show when={slash.results().length > 0} fallback={<div class="slash-command-empty">No commands found</div>}>
            {(() => {
              const all = slash.results()
              const actions = all.filter((c) => c.action)
              const commands = all.filter((c) => !c.action && !isSkill(c))
              const skills = all.filter(isSkill)
              // results() is ordered actions, commands, skills; keyboard indexes follow that order.
              const groups = [
                { label: "Actions", items: actions, offset: 0 },
                { label: "Commands", items: commands, offset: actions.length },
                { label: "Skills", items: skills, offset: actions.length + commands.length },
              ].filter((group) => group.items.length > 0)
              return (
                <For each={groups}>
                  {(group, g) => (
                    <>
                      <Show when={g() > 0}>
                        <div class="slash-command-separator" />
                      </Show>
                      <div class="slash-command-group-label">{group.label}</div>
                      <For each={group.items}>
                        {(cmd, idx) => (
                          <div
                            class="slash-command-item"
                            classList={{ "slash-command-item--active": idx() + group.offset === slash.index() }}
                            onMouseDown={(e) => {
                              e.preventDefault()
                              if (textareaRef) slash.select(cmd, textareaRef, setText, adjustHeight)
                            }}
                            onMouseEnter={() => slash.setIndex(idx() + group.offset)}
                          >
                            <span class="slash-command-name">/{cmd.name}</span>
                            <Show when={cmd.description}>
                              <span class="slash-command-desc">{cmd.description}</span>
                            </Show>
                          </div>
                        )}
                      </For>
                    </>
                  )}
                </For>
              )
            })()}
          </Show>
        </div>
      </Show>
      <Show when={imageAttach.images().length > 0}>
        <div class="image-attachments prompt-image-attachments">
          <For each={imageAttach.images()}>
            {(img) => (
              <div class="image-attachment">
                <MessageImage url={img.dataUrl} filename={img.filename} />
                <IconButton
                  icon="close-small"
                  variant="ghost"
                  size="small"
                  class="image-attachment-remove"
                  disabled={readonly()}
                  onClick={(event) => {
                    event.stopPropagation()
                    if (!readonly()) imageAttach.remove(img.id)
                  }}
                  aria-label={language.t("chat.image.remove", { name: img.filename })}
                />
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={forkVisible()}>
        <div class="prompt-input-fork">
          <Tooltip value={language.t("prompt.action.fork")} placement="top" openDelay={0}>
            <IconButton
              type="button"
              icon="fork"
              variant="ghost"
              size="small"
              aria-label={language.t("prompt.action.fork")}
              aria-busy={forking()}
              disabled={!canFork()}
              onClick={forkPrompt}
            />
          </Tooltip>
          <Show when={forking()}>
            <span class="prompt-fork-spinner" aria-hidden="true">
              <Spinner />
            </span>
          </Show>
        </div>
      </Show>
      <div class="prompt-input-wrapper">
        <div class="prompt-input-ghost-wrapper">
          <Show when={keycaps()} keyed>
            {(caps) => <PromptHint before={caps.before} binding={caps.binding} after={caps.after} />}
          </Show>
          <div class="prompt-input-highlight-overlay" ref={highlightRef} aria-hidden="true" dir="auto">
            <Index each={paste.segments(text(), highlightMentions(), skillLinks(), skillCommands())}>
              {(seg) => (
                <Show
                  when={seg().kind !== "paste"}
                  fallback={
                    <span
                      class="prompt-input-paste"
                      title={language.t("prompt.paste.expand")}
                      onClick={(e) => {
                        if (readonly()) return
                        if (!textareaRef) return
                        e.preventDefault()
                        e.stopPropagation()
                        paste.expand(seg().paste!, textareaRef, setText, () => {
                          // A large expansion writes the textarea value directly
                          // and skips the input handler. Reset the enhance and
                          // history state a manual edit would reset, but leave
                          // mention, slash, and ghost alone: restored paste
                          // content is not new input, so it should not rerun
                          // autocomplete or request a suggestion.
                          preEnhanceText = null
                          preEnhancePastes = null
                          history.reset()
                          adjustHeight()
                          syncHighlightScroll()
                        })
                      }}
                    >
                      {seg().text}
                    </span>
                  }
                >
                  <Show
                    when={seg().kind === "skill"}
                    fallback={
                      <Show when={seg().kind === "mention"} fallback={<span>{seg().text}</span>}>
                        <span
                          class="prompt-input-file-mention"
                          classList={{
                            "prompt-input-file-mention--file": isPathMention(seg().text) && !isModelMention(seg().text),
                          }}
                          onClick={(e) => {
                            if (!isPathMention(seg().text)) return
                            if (isModelMention(seg().text)) return
                            if (mention.mentionedSessions().has(seg().text.replace(/^@/, ""))) return
                            e.preventDefault()
                            e.stopPropagation()
                            vscode.postMessage({ type: "openFile", filePath: seg().text.replace(/^@/, "") })
                          }}
                        >
                          {seg().text}
                        </span>
                      </Show>
                    }
                  >
                    <span
                      class="prompt-input-skill-link"
                      title={seg().skill?.location}
                      onMouseDown={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                      }}
                      onClick={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        const skill = seg().skill
                        if (skill) vscode.postMessage({ type: "openFile", filePath: skill.location, sessionID: sid() })
                      }}
                    >
                      {seg().text}
                    </span>
                  </Show>
                </Show>
              )}
            </Index>
            <Show when={ghost.text()}>
              <span class="prompt-input-ghost-text">{ghost.text()}</span>
            </Show>
            {/* A <div> with white-space: pre-wrap collapses a trailing newline,
                but a <textarea> renders it as a real empty line. This <br> is
                added in that case so the overlay and textarea heights match. */}
            <Show when={text().endsWith("\n")}>
              <br />
            </Show>
          </div>
          <textarea
            ref={textareaRef}
            class="prompt-input"
            classList={{
              "prompt-input--disabled": !server.isConnected() || readonly(),
              "prompt-input--keycaps": !!keycaps(),
            }}
            data-hint={hint()?.label}
            placeholder={placeholder()}
            value={text()}
            onBeforeInput={(e) => paste.beforeInput(e, textareaRef)}
            onInput={handleInput}
            onKeyDown={(e) => {
              if (speechDown(e)) return
              if (undo(e)) return
              handleKeyDown(e)
            }}
            onKeyUp={(e) => {
              if (speechUp(e)) return
              syncGhost()
            }}
            onPaste={handlePaste}
            onCopy={(e) => {
              if (paste.clipboard(e, textareaRef, setText)) syncGhost()
            }}
            onCut={(e) => {
              if (!paste.clipboard(e, textareaRef, setText, true)) return
              adjustHeight()
              syncHighlightScroll()
              syncGhost()
            }}
            onClick={syncGhost}
            onFocus={() => {
              hold.claim()
              syncGhost()
              setFocused(true)
              props.onFocusChange?.(true)
            }}
            onBlur={() => {
              hold.release()
              syncGhost()
              setFocused(false)
              props.onFocusChange?.(false)
            }}
            onSelect={() => {
              syncGhost()
              if (textareaRef) mention.snapSelection(textareaRef)
            }}
            onScroll={syncHighlightScroll}
            aria-disabled={!server.isConnected() || readonly()}
            readOnly={readonly()}
            rows={1}
            dir="auto"
          />
          <div class="prompt-input-issues-overlay">
            <SessionIssues issues={sessionIssues()} />
          </div>
        </div>
      </div>
      <div class="prompt-input-hint" ref={hintRef}>
        <PromptSelectors
          agent={
            <ModeSwitcher
              sessionID={sid}
              trigger={trigger}
              blocked={readonly() || (props.blocked?.() ?? false)}
              hint={modeHint()}
            />
          }
          model={
            <ModelSelector sessionID={sid} trigger={trigger} blocked={readonly() || (props.blocked?.() ?? false)} />
          }
          variant={
            <ThinkingSelector sessionID={sid} trigger={trigger} blocked={readonly() || (props.blocked?.() ?? false)} />
          }
        />
        <div class="prompt-input-hint-actions">
          <div class="prompt-action" data-folded={hidden().length === 0 ? "" : undefined}>
            <PromptOverflow items={hidden()} />
          </div>
          <Show when={!props.inline}>
            <div class="prompt-action prompt-action--usage" ref={usageRef}>
              <Tooltip
                value={tokens() ? `${tokens()} tokens` : language.t("prompt.action.contextUsage")}
                placement="top"
                openDelay={0}
              >
                <Popover
                  class="prompt-usage-popover"
                  open={props.contextUsage ?? false}
                  onOpenChange={(open) => {
                    if (open !== (props.contextUsage ?? false)) props.onContextUsage?.()
                  }}
                  placement="top-end"
                  gutter={8}
                  triggerAs={Button}
                  triggerProps={{
                    size: "small",
                    variant: "ghost",
                    class: "prompt-context-usage",
                    "aria-label": language.t("prompt.action.contextUsage"),
                    "aria-expanded": props.contextUsage ?? false,
                  }}
                  trigger={
                    <Show when={tokens()} fallback={<Icon name="gauge" size="small" />}>
                      {tokens()}
                    </Show>
                  }
                >
                  <Show when={props.contextUsagePanel}>{props.contextUsagePanel}</Show>
                </Popover>
              </Tooltip>
            </div>
            <div class="prompt-session-controls" ref={controls}>
              {props.leadingAction}
              <Tooltip value={language.t("command.session.compact")} placement="top" openDelay={0}>
                <Popover
                  open={compactConfirm()}
                  onOpenChange={(next) => setCompactConfirm(next && canCompact())}
                  placement="top-end"
                  gutter={8}
                  class="compact-session-popover"
                  contentLabel={language.t("command.session.compact")}
                  triggerAs={IconButton}
                  triggerProps={{
                    icon: "compress",
                    size: "small",
                    variant: "ghost",
                    disabled: !canCompact(),
                    "aria-label": language.t("command.session.compact"),
                  }}
                >
                  <div class="compact-session-confirm">
                    <p>{language.t("command.session.compact.confirm")}</p>
                    <div class="compact-session-confirm-actions">
                      <Button size="small" variant="ghost" data-autofocus onClick={() => setCompactConfirm(false)}>
                        {language.t("command.session.compact.no")}
                      </Button>
                      <Button
                        size="small"
                        variant="primary"
                        disabled={!compactConfirm() || !canCompact()}
                        onClick={() => {
                          if (!compactConfirm() || !canCompact()) return
                          setCompactConfirm(false)
                          session.compact()
                        }}
                      >
                        {language.t("command.session.compact.yes")}
                      </Button>
                    </div>
                  </div>
                </Popover>
              </Tooltip>
            </div>
            <div class="prompt-action" data-folded={folded("search") ? "" : undefined}>
              <Tooltip value={language.t("chat.search.toggle")} placement="top" openDelay={0}>
                <IconButton
                  icon="magnifying-glass"
                  size="small"
                  variant="ghost"
                  disabled={!hasMessages()}
                  onClick={toggleSearch}
                  aria-label={language.t("chat.search.toggle")}
                  aria-pressed={search.active()}
                />
              </Tooltip>
            </div>
          </Show>
          <Show when={showIndexing()}>
            <div class="prompt-action" data-folded={folded("indexing") ? "" : undefined}>
              <Tooltip value={indexing.status().message || indexing.label()} placement="top" openDelay={0}>
                <IconButton
                  icon="database"
                  variant="ghost"
                  size="small"
                  onClick={handleOpenIndexingSettings}
                  aria-label={language.t("prompt.action.indexing")}
                  class={`prompt-indexing-button prompt-indexing-button--${indexing.tone()}`}
                />
              </Tooltip>
            </div>
          </Show>
          <Show when={sandboxVisible()}>
            <div class="prompt-action" data-folded={folded("sandbox") ? "" : undefined}>
              <SandboxButtonBase
                enabled={sandboxEnabled()}
                available={sandboxReady() ? sandboxAvailable() : undefined}
                reason={sandboxReason()}
                disabled={sandboxDisabled()}
                tooltip={<SandboxTooltipContent enabled={sandboxEnabled()} network={sandboxNetworkEnabled()} />}
                tooltipClass="prompt-sandbox-tooltip-content"
                onToggle={toggleSandbox}
              />
            </div>
          </Show>
          <div class="prompt-action" data-folded={folded("enhance") ? "" : undefined}>
            <Tooltip value={language.t("prompt.action.enhance")} placement="top" openDelay={0}>
              <IconButton
                icon="wand-sparkles"
                variant="ghost"
                size="small"
                onClick={handleEnhance}
                disabled={!canEnhance()}
                loading={enhancing()}
                aria-label={language.t("prompt.action.enhance")}
              />
            </Tooltip>
          </div>
          <div class="prompt-action" data-folded={folded("approve") ? "" : undefined}>
            <Tooltip
              value={`${language.t(
                autoApprove() ? "prompt.action.autoApprove.enabled" : "prompt.action.autoApprove.disabled",
              )} ${language.t("prompt.action.autoApprove.sandboxExcluded")}`}
              placement="top"
              openDelay={0}
            >
              <IconButton
                icon="shield"
                variant="ghost"
                size="small"
                onClick={() => vscode.postMessage({ type: "toggleAutoApprove" })}
                aria-label={
                  autoApprove()
                    ? language.t("prompt.action.autoApprove.disable")
                    : language.t("prompt.action.autoApprove.enable")
                }
                aria-pressed={autoApprove()}
                class={`prompt-status-button ${autoApprove() ? "prompt-status-button--active" : ""}`}
              />
            </Tooltip>
          </div>
          <div class="prompt-input-hint-pinned" ref={pinnedRef}>
            <Show when={props.inline}>
              <Button
                variant="ghost"
                size="small"
                data-action="cancel-edit"
                disabled={sending()}
                onClick={() => props.inline?.onCancel()}
              >
                {language.t("common.cancel")}
              </Button>
            </Show>
            <Show when={canUseSpeech()}>
              <SpeechToTextButton speech={speech} disabled={isDisabled()} start={startSpeech} label={language.t} />
            </Show>
            <Show
              when={showStop()}
              fallback={
                <Tooltip value={sendLabel()} placement="top" openDelay={0}>
                  <Show
                    when={goal.active()}
                    fallback={
                      <IconButton
                        icon="send"
                        data-action={props.inline ? "resubmit-message" : undefined}
                        variant="ghost"
                        size="small"
                        onClick={handleSendClick}
                        disabled={!canSend()}
                        aria-label={sendLabel()}
                      />
                    }
                  >
                    <IconButton
                      icon="send"
                      variant="ghost"
                      size="small"
                      onClick={handleSendClick}
                      disabled={!canSend()}
                      aria-label={sendLabel()}
                    >
                      {language.t("prompt.goal.start")}
                    </IconButton>
                  </Show>
                </Tooltip>
              }
            >
              <Tooltip value={stopLabel()} placement="top" openDelay={0}>
                <IconButton
                  icon="stop"
                  variant="ghost"
                  size="small"
                  onClick={stop}
                  aria-label={mainRunning() ? language.t("prompt.action.stop") : stopLabel()}
                />
              </Tooltip>
            </Show>
          </div>
        </div>
      </div>
    </div>
  )
}
