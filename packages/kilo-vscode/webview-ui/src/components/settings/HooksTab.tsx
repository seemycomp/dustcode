import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Card } from "@kilocode/kilo-ui/card"
import { Icon } from "@kilocode/kilo-ui/icon"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { Select } from "@kilocode/kilo-ui/select"
import { TextField } from "@kilocode/kilo-ui/text-field"
import { useConfig } from "../../context/config"
import { useLanguage } from "../../context/language"
import type { Config } from "../../types/messages"

type Scope = "global" | "project"
type Hooks = NonNullable<Config["hooks"]>
type Event = keyof Hooks
type Group = NonNullable<Hooks[Event]>[number]
type Command = Group["hooks"][number]
type Row = { event: Event; group: number; index: number; matcher?: string; hook: Command }

const scopes: Scope[] = ["global", "project"]
const icons = {
  SessionStart: "branch",
  UserPromptSubmit: "speech-bubble",
  PreToolUse: "arrow-right",
  PostToolUse: "arrow-left",
  PostToolUseFailure: "circle-x",
  Stop: "close",
  GoalComplete: "circle-check",
  PreCompact: "collapse",
} as const satisfies Record<Event, string>
const events = Object.keys(icons) as Event[]
const singletons = new Set<Event>(["GoalComplete", "Stop"])
const hasMatcher = (event: Event | undefined) =>
  event === "SessionStart" || event === "PreCompact" || !!event?.includes("ToolUse")

function checkoutKey(path: string) {
  if (/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path)) return path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase()
  return path.replace(/\/+$/, "")
}

function validRegex(value: string) {
  try {
    new RegExp(`^(?:${value})$`)
    return true
  } catch {
    return false
  }
}

function EventLabel(props: { event: Event }) {
  return (
    <span class="hooks-event">
      <Icon name={icons[props.event]} size="small" />
      {props.event}
    </span>
  )
}

export default function HooksTab() {
  const { t } = useLanguage()
  const { configBindings, globalConfig, projectConfig, updateGlobalConfig, updateProjectConfig, loading, saving } =
    useConfig()
  const [scope, setScope] = createSignal<Scope>("global")
  const [editing, setEditing] = createSignal<Row | "new">()
  const [event, setEvent] = createSignal<Event>()
  const [command, setCommand] = createSignal("")
  const [matcher, setMatcher] = createSignal("")
  const [timeout, setTimeout] = createSignal("")
  const [workspace, setWorkspace] = createSignal("")
  const [path, setPath] = createSignal("")
  let approvals: HTMLDetailsElement | undefined

  const target = () => configBindings()[scope()]?.target
  const writable = () => !loading() && !saving() && target()?.writable === true
  const scoped = () => (scope() === "global" ? globalConfig() : projectConfig())
  const rows = createMemo(() =>
    events.flatMap((event) =>
      (scoped().hooks?.[event] ?? []).flatMap(({ matcher, hooks }, group) =>
        hooks.map((hook, index): Row => ({ event, group, index, matcher, hook })),
      ),
    ),
  )
  const paths = () => globalConfig().hook_trusted_projects ?? []
  const needsApproval = () => {
    if (scope() !== "project" || loading() || !rows().length) return false
    const root = configBindings().project?.project?.root
    return !!root && !paths().some((path) => checkoutKey(path) === checkoutKey(root))
  }
  const invalidMatcher = () => hasMatcher(event()) && matcher().trim() !== "*" && !validRegex(matcher().trim())
  const invalidWorkspace = () => !validRegex(workspace().trim())
  const invalidTimeout = () =>
    !!timeout().trim() && (!/^\d+$/.test(timeout()) || !Number.isSafeInteger(+timeout()) || +timeout() < 1)
  const invalidPath = () => !!path().trim() && !/^(?:\/|[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(path().trim())

  const start = (row: Row | "new") => {
    const value = row === "new" ? undefined : row
    setEvent(value?.event)
    setCommand(value?.hook.command ?? "")
    setMatcher(value?.matcher ?? "")
    setTimeout(value?.hook.timeout?.toString() ?? "")
    setWorkspace(value?.hook.workspace ?? "")
    setEditing(row)
  }
  const cancel = () => setEditing(undefined)
  createEffect(on([scope, () => target()?.path], cancel, { defer: true }))

  const original = () => {
    const row = editing()
    return row !== "new" ? row : undefined
  }
  const current = (row: Row) => scoped().hooks?.[row.event]?.[row.group]?.hooks[row.index] === row.hook
  const allowed = (name: Event) =>
    !singletons.has(name) || original()?.event === name || !rows().some((row) => row.event === name)
  const canApply = () => {
    const name = event()
    const row = original()
    return (
      writable() &&
      !!name &&
      allowed(name) &&
      (!row || current(row)) &&
      !!command().trim() &&
      !invalidMatcher() &&
      !invalidWorkspace() &&
      !invalidTimeout()
    )
  }

  const update = (hooks: Hooks) => {
    if (scope() === "global") updateGlobalConfig({ hooks })
    else updateProjectConfig({ hooks })
    cancel()
  }

  const replace = (row: Row, next?: Group) =>
    (scoped().hooks?.[row.event] ?? []).flatMap((group, i) => {
      if (i !== row.group) return [group]
      if (next?.matcher === group.matcher && next) {
        return [{ ...group, hooks: group.hooks.map((hook, j) => (j === row.index ? next.hooks[0]! : hook)) }]
      }
      const before = group.hooks.slice(0, row.index)
      const after = group.hooks.slice(row.index + 1)
      if (!next) {
        const hooks = [...before, ...after]
        return hooks.length ? [{ ...group, hooks }] : []
      }
      return [
        ...(before.length ? [{ ...group, hooks: before }] : []),
        next,
        ...(after.length ? [{ ...group, hooks: after }] : []),
      ]
    })

  const apply = () => {
    const name = event()
    if (!name || !canApply()) return
    const row = original()
    const match = hasMatcher(name) ? matcher().trim() : row?.event === name ? row.matcher : undefined
    const pattern = workspace().trim()
    const next: Group = {
      ...(match && { matcher: match }),
      hooks: [
        {
          type: "command",
          command: command(),
          ...(timeout() && { timeout: +timeout() }),
          ...(pattern && { workspace: pattern }),
        },
      ],
    }
    if (row?.event === name) {
      update({ [name]: replace(row, next) })
      return
    }
    update({ ...(row && { [row.event]: replace(row) }), [name]: [...(scoped().hooks?.[name] ?? []), next] })
  }

  const editor = () => (
    <form
      class="hooks-grid-row hooks-grid-edit"
      aria-label={t("settings.hooks.editRow")}
      onSubmit={(e) => {
        e.preventDefault()
        apply()
      }}
    >
      <div class="hooks-cell">
        <Select
          options={events.filter(allowed)}
          class="hooks-event-picker"
          current={event()}
          onSelect={setEvent}
          description={(name) => t(`settings.hooks.events.${name}`)}
          disabled={!writable()}
          placeholder={t("settings.hooks.selectEvent")}
          triggerProps={{ "aria-label": t("settings.hooks.event") }}
        >
          {(value) => value && <EventLabel event={value} />}
        </Select>
      </div>
      <TextField
        label={t("settings.hooks.command")}
        multiline
        autoResize={false}
        value={command()}
        onChange={setCommand}
        disabled={!writable()}
      />
      <TextField
        label={t("settings.hooks.timeout")}
        placeholder="60"
        inputMode="numeric"
        value={timeout()}
        onChange={setTimeout}
        disabled={!writable()}
        validationState={invalidTimeout() ? "invalid" : "valid"}
        error={invalidTimeout() ? t("settings.hooks.invalidTimeout") : undefined}
      />
      <TextField
        label={t("settings.hooks.matcher")}
        placeholder={t("settings.hooks.all")}
        value={hasMatcher(event()) ? matcher() : ""}
        onChange={setMatcher}
        disabled={!writable() || !hasMatcher(event())}
        validationState={invalidMatcher() ? "invalid" : "valid"}
        error={invalidMatcher() ? t("settings.hooks.invalidMatcher") : undefined}
      />
      <TextField
        label={t("settings.hooks.workspace")}
        placeholder={t("settings.hooks.anyWorkspace")}
        value={workspace()}
        onChange={setWorkspace}
        disabled={!writable()}
        validationState={invalidWorkspace() ? "invalid" : "valid"}
        error={invalidWorkspace() ? t("settings.hooks.invalidWorkspace") : undefined}
      />
      <div class="hooks-settings-controls">
        <IconButton
          type="submit"
          icon="check"
          variant="ghost"
          aria-label={t("settings.hooks.apply")}
          disabled={!canApply()}
        />
        <IconButton type="button" icon="close" variant="ghost" aria-label={t("common.cancel")} onClick={cancel} />
      </div>
    </form>
  )

  const approve = () => {
    const value = path().trim()
    if (scope() !== "global" || !writable() || !value || invalidPath() || paths().includes(value)) return
    updateGlobalConfig({ hook_trusted_projects: [...paths(), value] })
    setPath("")
  }

  const manageApprovals = () => {
    setScope("global")
    queueMicrotask(() => {
      if (!approvals?.isConnected) return
      approvals.open = true
      approvals.querySelector("summary")?.focus()
    })
  }

  return (
    <div class="hooks-settings">
      <div class="hooks-settings-controls hooks-toolbar">
        <Select
          options={scopes}
          current={scope()}
          onSelect={(value) => value && setScope(value)}
          triggerProps={{ "aria-label": t("settings.hooks.scope") }}
          label={(value) => t(value === "global" ? "settings.config.scope.global" : "settings.config.scope.local")}
        />
        <Button
          icon="plus"
          size="small"
          variant="secondary"
          onClick={() => start("new")}
          disabled={!writable() || !!editing()}
        >
          {t("common.add")}
        </Button>
      </div>
      <Show when={!loading() && !target()?.writable}>
        <p>{t("settings.hooks.unavailable")}</p>
      </Show>
      <Show when={needsApproval()}>
        <div class="hooks-settings-controls">
          <p>{t("settings.hooks.projectNotice")}</p>
          <Button type="button" size="small" variant="ghost" onClick={manageApprovals}>
            {t("settings.hooks.trust.manage")}
          </Button>
        </div>
      </Show>
      <Card class="hooks-grid">
        <div class="hooks-grid-row hooks-grid-head" aria-hidden="true">
          <span>{t("settings.hooks.event")}</span>
          <span>{t("settings.hooks.command")}</span>
          <span>{t("settings.hooks.timeout")}</span>
          <span>{t("settings.hooks.matcher")}</span>
          <span>{t("settings.hooks.workspace")}</span>
          <span />
        </div>
        <For each={rows()}>
          {(row) => (
            <Show
              when={
                original()?.hook === row.hook &&
                original()?.event === row.event &&
                original()?.group === row.group &&
                original()?.index === row.index
              }
              fallback={
                <div class="hooks-grid-row">
                  <EventLabel event={row.event} />
                  <code>{row.hook.command}</code>
                  <span>{row.hook.timeout ?? 60}</span>
                  <code>{hasMatcher(row.event) ? row.matcher || t("settings.hooks.all") : "-"}</code>
                  <code>{row.hook.workspace || t("settings.hooks.anyWorkspace")}</code>
                  <div class="hooks-settings-controls">
                    <IconButton
                      icon="edit"
                      variant="ghost"
                      size="small"
                      aria-label={t("common.edit")}
                      disabled={!writable() || !!editing()}
                      onClick={() => start(row)}
                    />
                    <IconButton
                      icon="close"
                      variant="ghost"
                      size="small"
                      aria-label={t("settings.hooks.remove")}
                      disabled={!writable() || !!editing()}
                      onClick={() => writable() && current(row) && update({ [row.event]: replace(row) })}
                    />
                  </div>
                </div>
              }
            >
              {editor()}
            </Show>
          )}
        </For>
        <Show when={editing() === "new"}>{editor()}</Show>
        <Show when={!rows().length && !editing()}>
          <p class="hooks-grid-empty">{t("settings.hooks.empty")}</p>
        </Show>
      </Card>
      <Show when={scope() === "global"}>
        <details class="hooks-approvals" ref={approvals}>
          <summary>{t("settings.hooks.trust.title")}</summary>
          <p>{t("settings.hooks.trust.description")}</p>
          <form
            class="hooks-settings-controls"
            onSubmit={(e) => {
              e.preventDefault()
              approve()
            }}
          >
            <TextField
              label={t("settings.hooks.trust.path")}
              value={path()}
              onChange={setPath}
              disabled={!writable()}
              validationState={invalidPath() ? "invalid" : "valid"}
              error={invalidPath() ? t("settings.hooks.trust.invalid") : undefined}
            />
            <Button
              type="submit"
              variant="secondary"
              disabled={!writable() || !path().trim() || invalidPath() || paths().includes(path().trim())}
            >
              {t("settings.hooks.trust.add")}
            </Button>
          </form>
          <For each={paths()}>
            {(value) => (
              <div class="hooks-settings-controls hooks-approval">
                <code>{value}</code>
                <IconButton
                  icon="close"
                  variant="ghost"
                  size="small"
                  aria-label={t("settings.hooks.trust.remove", { path: value })}
                  disabled={!writable()}
                  onClick={() =>
                    writable() &&
                    updateGlobalConfig({ hook_trusted_projects: paths().filter((item) => item !== value) })
                  }
                />
              </div>
            )}
          </For>
        </details>
      </Show>
    </div>
  )
}
