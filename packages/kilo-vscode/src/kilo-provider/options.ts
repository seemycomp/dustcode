import type { Session } from "@kilocode/sdk/v2/client"
import type { ProjectRouteService } from "../agent-manager/project/route"
import type { SettingsHandler } from "../agent-manager/project/settings"
import type { ForkDraft } from "../../webview-ui/src/types/messages"

export type AgentManagerSettingsHandler = SettingsHandler

/** Host-issued authority. A native provider must retain it even after New Task clears its session. */
export type NativeSessionScope = Readonly<{
  projectId: string
  root: string
  directory: string
  worktreeId: string | null
  projectLabel: string
  label: string
  generation: number
  routes: ProjectRouteService
  ready?: () => Promise<void>
  validate: (id?: string) => void
  register: (id: string) => void
}>

export type KiloProviderOptions = {
  /** Context key updated from focus events reported by this provider's webview. */
  focusContext?: string
  /**
   * This provider's webview gained focus. Only gains are reported: transient UI
   * such as the Command Palette blurs the webview, so a `false` report says
   * nothing about which surface the user considers current.
   */
  onFocused?: () => void
  /** The sidebar view holding this provider was hidden. */
  onHidden?: () => void
  /** Context keys updated by Agent Manager prompt and terminal focus events. */
  focusTargetContext?: {
    prompt: string
    mainTerminal: string
    sideTerminal: string
  }
  projectDirectory?: string | null
  platform?: string
  snapshotInitialization?: "wait"
  slimEditMetadata?: boolean
  tabTitle?: (title: string) => void
  tabLabel?: string
  worktreeDirectories?: () => string[]
  /**
   * Dynamic root directory override. When present, it replaces the
   * workspaceFolders[0] fallback so the provider's sessions, prompts, and
   * refreshes follow the host's active project (Agent Manager).
   */
  rootDirectory?: () => string | undefined
  /** Composite hosts (Agent Manager) own viewed/presence registration themselves. */
  disableViewedRegistration?: boolean
  disableStatsPolling?: boolean
  /**
   * Project route registry shared by all Agent Manager panels. When set, the
   * provider resolves project-qualified session refs to exact directories and
   * refuses to silently retarget an ambiguous raw session id to the active
   * root. Non-Agent-Manager providers leave this undefined and behave exactly
   * as before.
   */
  routeService?: ProjectRouteService
  /**
   * Resolve the active Agent Manager project for a raw session id, so a
   * project-qualified {@link SessionRef} can be built when the caller does not
   * already carry one. Returns undefined when no project is active or the id
   * is ambiguous.
   */
  projectQualifier?: () => { projectId: string } | undefined
  /**
   * Hides the in-webview sidebar top bar (New Task, History, Agent Manager,
   * etc.) for dedicated single-purpose panels — Settings, Profile, and the
   * Sub-Agent Viewer — where it doesn't apply and would let users navigate
   * away from the panel's one job. Sidebar and "Open in Tab" leave this unset.
   */
  hideTopBar?: boolean
  /** Reports "Open in Tab" as the top bar's telemetry surface instead of the sidebar default. */
  topBarSurface?: "tab"
  /** Per-panel initialization; restored tabs let LocalTabs initiate the single restore request. */
  nativeSessionTab?: { sessionID?: string; restore: boolean; context?: string; unavailable?: boolean }
  nativeSessionContext?: (sessionID: string, directory: string) => string
  nativeSessionScope?: NativeSessionScope
  persistSession?: (id: string, directory: string, session: Session) => Promise<void>
  openSessionInTab?: (sessionID: string) => Promise<void>
  openDraftInTab?: (draft: ForkDraft) => void
  initialDraft?: ForkDraft
  /** Project-aware settings used by the standalone Agent Manager settings tab. */
  agentManagerSettings?: AgentManagerSettingsHandler
  /** Dedicated Settings entry and its current route, including webview reloads. */
  settingsPanel?: () => { tab?: string; projectId?: string }
}
