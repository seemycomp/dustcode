import { Context, Duration, Effect, Layer } from "effect"
import { ChildProcess } from "effect/unstable/process"
import { AppProcess } from "@opencode-ai/core/process"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { Shell } from "@opencode-ai/core/shell"
import { Config } from "@/config/config"
import { InstanceState } from "@/effect/instance-state"
import * as SandboxPolicy from "@/kilocode/sandbox/policy"
import type { SessionID } from "@/session/schema"
import { isRecord } from "@/util/record"
import { goalApproval, workspaceMatches, type HookEvent } from "./config"

type Input = {
  sessionID: SessionID
  event: HookEvent
  match?: string
  data?: Record<string, unknown>
  signal?: AbortSignal
}

export type Result = { block?: string; context: string[]; checked?: boolean }

export class Blocked extends Error {
  constructor(event: HookEvent, reason: string) {
    super(`${event} hook blocked the action: ${reason}`)
  }
}

export class Service extends Context.Service<
  Service,
  {
    readonly run: (input: Input) => Effect.Effect<Result>
  }
>()("@dustcode/Hooks") {}

const aliases: Record<string, string> = {
  bash: "Bash",
  read: "Read",
  edit: "Edit",
  write: "Write",
  glob: "Glob",
  grep: "Grep",
  task: "Agent",
  webfetch: "WebFetch",
  websearch: "WebSearch",
  apply_patch: "ApplyPatch",
}

export function toolName(tool: string) {
  return Object.hasOwn(aliases, tool) ? aliases[tool]! : tool
}

function matches(matcher: string | undefined, value?: string) {
  if (!matcher || matcher === "*") return true
  if (value === undefined) return false
  const regex = new RegExp(`^(?:${matcher})$`)
  return regex.test(value) || regex.test(toolName(value))
}

function json(text: string) {
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) ? value : undefined
  } catch {
    return
  }
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const database = yield* Database.Service
    const proc = yield* AppProcess.Service
    const run = Effect.fn("Hooks.run")(function* (input: Input) {
      const cfg = yield* config.get()
      const groups = cfg.hooks?.[input.event]
      const result: Result = { context: [] }
      const required = input.event === "GoalComplete"
      if (required && (yield* config.warnings()).some((warning) => warning.message === goalApproval)) {
        return { ...result, block: goalApproval }
      }
      if (!groups?.length || input.signal?.aborted) return result
      const ctx = yield* InstanceState.context
      const root = ctx.worktree === "/" ? ctx.directory : ctx.worktree
      const cwd = required ? root : ctx.directory
      // A project must not be able to choose the executable for a personal hook.
      const shell = Shell.acceptable()
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          ([key, value]) =>
            value !== undefined &&
            /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|HOME|USERPROFILE|TMP|TEMP|TMPDIR|LANG|LC_[A-Z_]+)$/i.test(key),
        ),
      ) as Record<string, string>
      const stdin =
        JSON.stringify({
          ...input.data,
          session_id: input.sessionID,
          cwd: ctx.directory,
          hook_event_name: input.event,
        }) + "\n"
      const blockable = input.event === "UserPromptSubmit" || input.event === "PreToolUse" || input.event === "Stop"
      const seen = new Set<string>()
      for (const group of groups) {
        try {
          if (!required && !matches(group.matcher, input.match)) continue
        } catch {
          yield* Effect.logWarning("Invalid hook matcher", { event: input.event, matcher: group.matcher })
          continue
        }
        for (const hook of group.hooks) {
          if (input.signal?.aborted) return result
          const applies = workspaceMatches(hook.workspace, root)
          if (applies === undefined) {
            if (required) return { ...result, block: `Invalid workspace regex for required local check: ${hook.command}` }
            yield* Effect.logWarning("Invalid hook workspace regex", { event: input.event })
            continue
          }
          if (!applies) continue
          if (seen.has(hook.command)) continue
          seen.add(hook.command)
          const args =
            Shell.name(shell) === "bash" || Shell.name(shell) === "zsh"
              ? ["-c", hook.command]
              : Shell.args(shell, hook.command, cwd)
          const command = ChildProcess.make(shell, args, {
            cwd,
            env: { ...env, DUSTCODE_PROJECT_DIR: root, CLAUDE_PROJECT_DIR: root },
            extendEnv: false,
            forceKillAfter: "3 seconds",
          })
          const run = proc.run(command, {
            stdin,
            signal: input.signal,
            timeout: Duration.seconds(hook.timeout ?? 60),
            maxOutputBytes: 64 * 1024,
            maxErrorBytes: 8 * 1024,
          })
          const output = yield* SandboxPolicy.executeTool(input.sessionID, { id: "bash" }, run).pipe(
            Effect.provideService(Config.Service, config),
            Effect.provideService(Database.Service, database),
            Effect.catch((error) =>
              Effect.logWarning("Hook could not run", {
                event: input.event,
                error: error instanceof Error ? error.name : "unknown",
              }).pipe(Effect.as(undefined)),
            ),
          )
          if (required) {
            if (!output || input.signal?.aborted) {
              return { ...result, block: `Could not run required local check (unavailable or timed out): ${hook.command}` }
            }
            if (output.exitCode !== 0) {
              const detail = [
                output.stdout.toString("utf8").trim().slice(-2600),
                output.stderr.toString("utf8").trim().slice(-1400),
              ]
                .filter(Boolean)
                .join("\n")
              return {
                ...result,
                block: `Required local check failed (exit ${output.exitCode}): ${hook.command}${detail ? `\n${detail}` : ""}`,
              }
            }
            result.checked = true
            continue
          }
          if (!output || input.signal?.aborted) continue
          if (blockable && output.exitCode === 2) {
            result.block = output.stderr.toString("utf8").trim() || "Command exited with status 2."
            return result
          }
          if (output.exitCode !== 0 || output.stdoutTruncated) {
            yield* Effect.logWarning("Hook failed or exceeded output limit", {
              event: input.event,
              exit: output.exitCode,
            })
            continue
          }
          const text = output.stdout.toString("utf8").trim()
          if (!text) continue
          const value = json(text)
          const extra =
            isRecord(value?.hookSpecificOutput) && value.hookSpecificOutput.hookEventName === input.event
              ? value.hookSpecificOutput
              : undefined
          if (input.event === "Stop" && value?.continue === false) return result
          if (
            blockable &&
            (value?.continue === false ||
              value?.decision === "block" ||
              (input.event === "PreToolUse" && extra?.permissionDecision === "deny"))
          ) {
            const reason = extra?.permissionDecisionReason ?? value?.stopReason ?? value?.reason
            result.block =
              typeof reason === "string" && reason.trim() ? reason : "Command returned a blocking decision."
            return result
          }
          const context = extra?.additionalContext
          if (typeof context === "string" && context.trim()) result.context.push(context)
          else if (
            !value &&
            (input.event === "UserPromptSubmit" || input.event === "SessionStart" || input.event === "PreCompact")
          )
            result.context.push(text)
        }
      }
      return result
    })
    return Service.of({ run })
  }),
)

export const node = LayerNode.make({ service: Service, layer, deps: [Config.node, Database.node, AppProcess.node] })
