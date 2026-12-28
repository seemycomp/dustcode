/**
 * Config context
 * Manages backend configuration state (permissions, agents, providers, etc.)
 * and exposes an updateConfig method to apply partial updates.
 *
 * Changes are accumulated in a local draft and only sent to the extension
 * when saveConfig() is called. This allows batching multiple settings
 * changes into a single write (which triggers disposeAll on the CLI).
 */

import { batch, createContext, useContext, createSignal, createMemo, onCleanup } from "solid-js"
import type { ParentComponent, Accessor } from "solid-js"
import { useVSCode } from "./vscode"
import type {
  Config,
  ConfigCollections,
  ExtensionMessage,
  FeatureFlags,
  SettingsConfigBinding,
} from "../types/messages"
import {
  configUnsetPaths,
  deepMerge,
  hideRemovedMcp,
  mergeScopedConfig,
  pruneConfigSet,
  removeMcpConfig,
  retainUnconfirmedMcpRemovals,
  stripNulls,
  resolveConfig,
  unconfirmed,
} from "../utils/config-utils"
import { splitConfigByScope } from "../utils/config-scope"

function has(value: object) {
  return Object.keys(value).length > 0
}

export interface SaveError {
  message: string
  details?: string
}

interface ConfigContextValue {
  config: Accessor<Config>
  globalConfig: Accessor<Config>
  globalDraft: Accessor<Partial<Config>>
  projectConfig: Accessor<Config>
  configBindings: Accessor<{ global?: SettingsConfigBinding; project?: SettingsConfigBinding }>
  collections: Accessor<ConfigCollections>
  settings: Accessor<Record<string, unknown>>
  /** Shortcut labels and editor state for prompt shortcut hints. */
  shortcuts: Accessor<{ bindings: Record<string, string>; selection: boolean }>
  features: Accessor<FeatureFlags>
  loading: Accessor<boolean>
  loadFailed?: Accessor<boolean>
  isDirty: (scope?: "config") => boolean
  saving: Accessor<boolean>
  saveError: Accessor<SaveError | null>
  updateConfig: (partial: Partial<Config>) => void
  updateGlobalConfig: (partial: Partial<Config>) => void
  updateProjectConfig: (partial: Partial<Config>) => void
  updateSetting: (key: string, value: unknown) => void
  applySetting: (key: string, value: unknown, writeKey?: string) => void
  saveConfig: () => void
  discardConfig: () => void
}

export const ConfigContext = createContext<ConfigContextValue>()

function loadedSettings(message: ExtensionMessage): Record<string, unknown> | undefined {
  if (message.type === "autocompleteSettingsLoaded") {
    return {
      "autocomplete.enableAutoTrigger": message.settings.enableAutoTrigger,
      "autocomplete.enableSmartInlineTaskKeybinding": message.settings.enableSmartInlineTaskKeybinding,
      "autocomplete.enableChatAutocomplete": message.settings.enableChatAutocomplete,
      "autocomplete.provider": message.settings.provider,
      "autocomplete.model": message.settings.model,
    }
  }
  if (message.type === "indexingSettingsLoaded") {
    return {
      "indexing.showButtonWhenDisabled": message.settings.showButtonWhenDisabled,
      "indexing.consent": message.settings.consent,
      "indexing.projects": message.settings.projects,
      "indexing.projectId": message.settings.projectId,
    }
  }
  if (message.type === "chatSettingsLoaded") {
    return {
      "chat.shiftTabCyclesVariant": message.settings.shiftTabCyclesVariant,
      browserAutomation: message.settings.browserAutomation,
      agentManagerBrowserOpenLinksIn: message.settings.agentManagerBrowserOpenLinksIn,
      workspaceTrusted: message.settings.workspaceTrusted,
    }
  }
  if (message.type === "throughputSettingLoaded") return { showTokenThroughput: message.visible }
  if (message.type === "autoApprovalReasonSettingLoaded") return { showAutoApprovalReason: message.visible }
  if (message.type === "pushFixesSettingLoaded") return { "agentManager.pushFixes": message.enabled }
  if (message.type === "shortcutHintsSettingLoaded") return { showShortcutHints: message.visible }
}

export const ConfigProvider: ParentComponent = (props) => {
  const vscode = useVSCode()

  const [config, setConfig] = createSignal<Config>({})
  const [globalConfig, setGlobalConfig] = createSignal<Config>({})
  const [projectConfig, setProjectConfig] = createSignal<Config>({})
  const [collections, setCollections] = createSignal<ConfigCollections>({})
  const [settings, setSettings] = createSignal<Record<string, unknown>>({})
  const [shortcuts, setShortcuts] = createSignal({ bindings: {} as Record<string, string>, selection: false })
  const [features, setFeatures] = createSignal<FeatureFlags>({
    indexing: false,
    sandboxControls: false,
    backgroundSubagents: false,
    speechToText: false,
  })
  const [loading, setLoading] = createSignal(true)
  const [loadFailed, setLoadFailed] = createSignal(false)
  let expired = false
  const [draft, setDraft] = createSignal<Partial<Config>>({})
  const [globalDraft, setGlobalDraft] = createSignal<Partial<Config>>({})
  const [projectDraft, setProjectDraft] = createSignal<Partial<Config>>({})
  const [removedMcp, setRemovedMcp] = createSignal<Set<string>>(new Set())
  const [settingsDraft, setSettingsDraft] = createSignal<Record<string, unknown>>({})
  const [bindings, setBindings] = createSignal<{ global?: SettingsConfigBinding; project?: SettingsConfigBinding }>({})
  const configDirty = createMemo(
    () =>
      has(draft() as Record<string, unknown>) ||
      has(globalDraft() as Record<string, unknown>) ||
      has(projectDraft() as Record<string, unknown>),
  )
  const isDirty = (scope?: "config") => configDirty() || (scope !== "config" && has(settingsDraft()))
  // Last config received from the server — used to revert on discard
  const [saved, setSaved] = createSignal<Config>({})
  const [savedGlobal, setSavedGlobal] = createSignal<Config>({})
  const [savedProject, setSavedProject] = createSignal<Config>({})
  const [savedSettings, setSavedSettings] = createSignal<Record<string, unknown>>({})
  const [submitted, setSubmitted] = createSignal<{ id: string; draft: Config; global: Config; project: Config }>()
  const [local, setLocal] = createSignal<{ id: string; settings: Record<string, unknown> }>()
  const saving = () => submitted() !== undefined || local() !== undefined
  // Error from the most recent saveConfig() attempt, or null if no error.
  // Cleared when the user edits the draft again or starts a new save.
  const [saveError, setSaveError] = createSignal<SaveError | null>(null)
  function failed(error: SaveError) {
    setSaveError((prev) =>
      prev ? { message: `${prev.message}; ${error.message}`, details: prev.details ?? error.details } : error,
    )
  }

  function edited() {
    if (!saving() && !expired) setSaveError(null)
  }
  const updateCollections = (next: ConfigCollections | undefined) => {
    if (next !== undefined) setCollections(next)
  }

  // Register handler immediately (not in onMount) so we never miss
  // a configLoaded message that arrives before the DOM mount.
  const unsubscribeSettings = vscode.onMessage((message: ExtensionMessage) => {
    const patch = loadedSettings(message)
    if (patch) mergeSettings(patch)
  })
  const unsubscribeMcpLifecycle = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type === "mcpRemoved") {
      setRemovedMcp((current) => new Set(current).add(message.name))
      setConfig((value) => removeMcpConfig(value, message.name))
      setSaved((value) => removeMcpConfig(value, message.name))
      setDraft((value) => removeMcpConfig(value as Config, message.name))
      setGlobalConfig((value) => removeMcpConfig(value, message.name))
      setSavedGlobal((value) => removeMcpConfig(value, message.name))
      setGlobalDraft((value) => removeMcpConfig(value as Config, message.name))
      setProjectConfig((value) => removeMcpConfig(value, message.name))
      setSavedProject((value) => removeMcpConfig(value, message.name))
      setProjectDraft((value) => removeMcpConfig(value as Config, message.name))
      return
    }
    if (message.type === "mcpInstalled") {
      setRemovedMcp((current) => {
        const next = new Set(current)
        next.delete(message.name)
        return next
      })
      vscode.postMessage({ type: "requestConfig" })
    }
  })
  const unsubscribeShortcuts = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "shortcutContext") return
    setShortcuts({ bindings: message.bindings, selection: message.selection })
  })
  function confirm(id: string, scopes: Array<"global" | "project">) {
    const sent = submitted()
    if (!sent || sent.id !== id) return false
    const global = scopes.includes("global")
    const project = scopes.includes("project")
    const split = splitConfigByScope(sent.draft)
    setDraft((draft) => unconfirmed(draft, { ...(global && split.global), ...(project && split.project) }))
    if (global) setGlobalDraft((draft) => unconfirmed(draft, sent.global))
    if (project) setProjectDraft((draft) => unconfirmed(draft, sent.project))
    setSubmitted(undefined)
    return true
  }

  function confirmSettings(message: Extract<ExtensionMessage, { type: "settingsSaveResult" }>) {
    const sent = local()
    if (!sent || sent.id !== message.requestId) return
    const draft = { ...settingsDraft() }
    const saved = { ...savedSettings() }
    for (const [key, value] of Object.entries(sent.settings)) {
      if (Object.hasOwn(message.errors, key) || !Object.hasOwn(draft, key)) continue
      saved[key] = value
      if (Object.is(draft[key], value)) delete draft[key]
    }
    setSavedSettings(saved)
    setSettingsDraft(draft)
    setLocal(undefined)
    const errors = Object.entries(message.errors).map(([key, error]) => `${key}: ${error}`)
    if (errors.length) failed({ message: errors.join("; ") })
  }

  function receive(message: ExtensionMessage) {
    if (message.type === "settingsSaveResult") return confirmSettings(message)
    if (message.type === "settingsConfigLoadFailed") {
      setLoadFailed(true)
      return
    }
    if (message.type === "configLoaded" || message.type === "configUpdated") {
      if (message.bindings) setLoadFailed(false)
      // Skip if a save is in-flight — a stale configLoaded must not overwrite
      // the optimistically-updated state while the write is being confirmed.
      if (message.type === "configLoaded" && submitted()) return
      if (message.type === "configUpdated" && message.requestId !== undefined) {
        if (!confirm(message.requestId, ["global", "project"])) return
      }
      // Re-apply the draft on top so pending changes (e.g. a toggled switch the
      // user hasn't saved yet) stay visible instead of snapping back.
      const server = hideRemovedMcp(message.config, removedMcp())
      const global = message.globalConfig === undefined ? undefined : hideRemovedMcp(message.globalConfig, removedMcp())
      const project =
        message.projectConfig === undefined ? undefined : hideRemovedMcp(message.projectConfig, removedMcp())
      setConfig(
        resolveConfig(server, hideRemovedMcp(draft() as Config, removedMcp()), has(draft() as Record<string, unknown>)),
      )
      setFeatures(message.features)
      setSaved(server)
      setBindings(message.bindings ?? bindings())
      if (message.settings) mergeSettings(message.settings)
      if (global !== undefined) {
        setGlobalConfig(mergeScopedConfig(global, hideRemovedMcp(globalDraft() as Config, removedMcp())))
        setSavedGlobal(global)
      }
      if (project !== undefined) {
        setProjectConfig(mergeScopedConfig(project, hideRemovedMcp(projectDraft() as Config, removedMcp())))
        setSavedProject(project)
      }
      if (message.type === "configLoaded") {
        setRemovedMcp((current) => retainUnconfirmedMcpRemovals(current, message.config))
        setLoading(false)
      }
      updateCollections(message.collections)
      return
    }
    if (message.type === "globalConfigLoaded") {
      if (submitted()) return
      const server = hideRemovedMcp(message.config, removedMcp())
      setGlobalConfig(mergeScopedConfig(server, hideRemovedMcp(globalDraft() as Config, removedMcp())))
      setSavedGlobal(server)
      return
    }
  }
  // A fresh binding must not make an old project's unsaved draft writable again.
  const unsubscribe = vscode.onMessage((message) => {
    if (!expired) batch(() => receive(message))
  })
  const unsubscribeExpired = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "configBindingExpired") return
    setBindings({})
    setLoading(true)
    if (message.reason === "reconnected") {
      if (submitted()) {
        setSubmitted(undefined)
        setSaveError({ message: "The connection was interrupted. Review the settings and save again if needed." })
      }
      return
    }
    if (message.reason === "project-changed") {
      setSubmitted(undefined)
      setLocal(undefined)
      expired = isDirty()
    }
    if (isDirty()) {
      setSaveError({ message: "The Settings project changed. Discard or reload before saving." })
      return
    }
    vscode.postMessage({ type: "requestConfig" })
  })
  const unsubscribeFailure = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "configUpdateFailed" || !confirm(message.requestId, message.completedScopes ?? [])) return
    if (message.completedScopes?.includes("global") && message.globalConfig) {
      const global = hideRemovedMcp(message.globalConfig, removedMcp())
      setGlobalConfig(mergeScopedConfig(global, globalDraft()))
      setSavedGlobal(global)
    }
    if (message.completedScopes?.includes("project") && message.projectConfig) {
      const project = hideRemovedMcp(message.projectConfig, removedMcp())
      setProjectConfig(mergeScopedConfig(project, projectDraft()))
      setSavedProject(project)
    }
    if (message.config) {
      const server = hideRemovedMcp(message.config, removedMcp())
      setConfig(resolveConfig(server, draft(), has(draft() as Record<string, unknown>)))
      setSaved(server)
    }
    if (message.bindings) setBindings(message.bindings)
    failed({ message: message.message, details: message.details })
  })

  onCleanup(() => {
    unsubscribeSettings()
    unsubscribeMcpLifecycle()
    unsubscribeShortcuts()
    unsubscribe()
    unsubscribeExpired()
    unsubscribeFailure()
  })

  function mergeSettings(patch: Record<string, unknown>) {
    setSavedSettings((prev) => ({ ...prev, ...patch }))
    const draft = settingsDraft()
    const visible = settings()
    if (Object.entries(patch).some(([key, value]) => !Object.hasOwn(draft, key) && !Object.is(visible[key], value))) {
      setSettings({ ...visible, ...patch, ...draft })
    }
  }

  const requestInitialData = () => {
    vscode.postMessage({ type: "requestConfig" })
    vscode.postMessage({ type: "requestAutocompleteSettings" })
    vscode.postMessage({ type: "requestIndexingSettings" })
    vscode.postMessage({ type: "requestChatSettings" })
  }

  // Request config immediately; if the extension's httpClient is not yet ready,
  // extensionDataReady will fire once initialization completes and we retry once.
  requestInitialData()

  const fallback = setTimeout(() => {
    if (loading()) {
      requestInitialData()
    }
  }, 3000)

  const unsubReady = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "extensionDataReady") return
    unsubReady()
    clearTimeout(fallback)
    if (loading()) {
      requestInitialData()
    }
  })

  onCleanup(() => {
    unsubReady()
    clearTimeout(fallback)
  })

  function updateConfig(partial: Partial<Config>) {
    // Optimistically update local state with deep merge + null stripping
    setConfig((prev) => stripNulls(deepMerge(prev, partial)))
    // Accumulate in draft — will be sent on saveConfig()
    setDraft((prev) => deepMerge(prev as Config, partial))
    edited()
  }

  function updateGlobalConfig(partial: Partial<Config>) {
    setGlobalConfig((prev) => mergeScopedConfig(prev, partial))
    setGlobalDraft((prev) => deepMerge(prev as Config, partial))
    edited()
  }

  function updateProjectConfig(partial: Partial<Config>) {
    setProjectConfig((prev) => mergeScopedConfig(prev, partial))
    setProjectDraft((prev) => deepMerge(prev as Config, partial))
    edited()
  }

  function updateSetting(key: string, value: unknown) {
    setSettings((prev) => ({ ...prev, [key]: value }))
    setSettingsDraft((prev) => ({ ...prev, [key]: value }))
    edited()
  }

  /**
   * Write a VS Code setting immediately, bypassing the save-bar draft.
   * For app-level feature gates whose effect lives outside the settings page,
   * where staging the change would make the control feel unresponsive.
   * `key` is the local settings() property; `writeKey` is the VS Code
   * configuration key when the two differ (e.g. namespaced experimental keys).
   */
  function applySetting(key: string, value: unknown, writeKey?: string) {
    setSavedSettings((prev) => ({ ...prev, [key]: value }))
    setSettings((prev) => ({ ...prev, [key]: value }))
    setSettingsDraft((prev) => {
      const next = { ...prev }
      delete next[key]
      return next
    })
    edited()
    vscode.postMessage({ type: "updateSetting", key: writeKey ?? key, value })
  }

  function saveConfig() {
    if (saving()) return
    if (expired) {
      setSaveError({ message: "The Settings project changed. Discard or reload before saving." })
      return
    }
    const changes = draft()
    const globals = globalDraft()
    const projects = projectDraft()
    const pending = settingsDraft()
    if (!isDirty()) return
    const requestId = crypto.randomUUID()
    setSaveError(null)
    if (has(pending)) {
      setLocal({ id: requestId, settings: pending })
      vscode.postMessage({
        type: "saveSettings",
        requestId,
        settings: Object.entries(pending).map(([key, value]) => ({ key, value })),
      })
    }
    if (!configDirty()) return
    // Split so per-project settings (e.g. commit_message.prompt) land in the
    // workspace's kilo.json instead of the global one. Send one message so the
    // extension confirms only after both scopes are saved.
    const split = splitConfigByScope(changes)
    const next = deepMerge(split.global as Config, globals)
    const project = deepMerge(split.project as Config, projects)
    if ((has(next) && !bindings().global?.target.writable) || (has(project) && !bindings().project?.target.writable)) {
      setSaveError({ message: "The configuration file is not ready or is read-only. Check the connection and try again." })
      return
    }
    setSubmitted({ id: requestId, draft: changes, global: globals, project: projects })
    vscode.postMessage({
      type: "updateConfig",
      requestId,
      config: pruneConfigSet(next) as Config,
      projectConfig: pruneConfigSet(project) as Config,
      globalUnset: configUnsetPaths(next),
      projectUnset: configUnsetPaths(project),
      globalBindingId: bindings().global?.id,
      projectBindingId: bindings().project?.id,
    })
  }

  function discardConfig() {
    expired = false
    setConfig(saved())
    setGlobalConfig(savedGlobal())
    setProjectConfig(savedProject())
    setDraft({})
    setGlobalDraft({})
    setProjectDraft({})
    setSettings(savedSettings())
    setSettingsDraft({})
    setSaveError(null)
    if (loading()) vscode.postMessage({ type: "requestConfig" })
  }

  const value: ConfigContextValue = {
    config,
    globalConfig,
    globalDraft,
    projectConfig,
    configBindings: bindings,
    collections,
    settings,
    shortcuts,
    features,
    loading,
    loadFailed,
    isDirty,
    saving,
    saveError,
    updateConfig,
    updateGlobalConfig,
    updateProjectConfig,
    updateSetting,
    applySetting,
    saveConfig,
    discardConfig,
  }

  return <ConfigContext.Provider value={value}>{props.children}</ConfigContext.Provider>
}

export function useConfig(): ConfigContextValue {
  const context = useContext(ConfigContext)
  if (!context) {
    throw new Error("useConfig must be used within a ConfigProvider")
  }
  return context
}
