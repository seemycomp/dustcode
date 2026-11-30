import type { EventV2 } from "@opencode-ai/core/event"
import type { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Effect, Schema } from "effect"
import { SessionID } from "@/session/schema"
import { ConfigProtection } from "./config-paths"
import type { PermissionProvenance } from "./provenance"

export const SessionGrant = Schema.Struct({ sessionID: SessionID, pattern: Schema.String })
type Request = Omit<PermissionV1.Request, "id">

function offers(request: Request, pattern: string) {
  const rules = request.metadata.rules
  return request.always.includes(pattern) && (rules === undefined || (Array.isArray(rules) && rules.includes(pattern)))
}

export function grantable(request: Request, protectedPath: boolean) {
  return (
    !protectedPath &&
    request.always.length > 0 &&
    request.permission !== "sandbox_escalation" &&
    request.metadata.disableAlways !== true &&
    request.metadata.configProtected !== true &&
    request.metadata.sandboxEscalation !== true &&
    request.metadata.skillShell !== true
  )
}

export function sessionGrants(
  events: EventV2.Interface,
  pending: ReadonlyMap<PermissionV1.ID, { info: PermissionV1.Request }>,
) {
  return Effect.gen(function* () {
    const rules = new Map<string, PermissionProvenance.SourcedRule[]>()
    const deleted = new WeakSet<PermissionV1.Request>()
    const off = yield* events.listen((event) =>
      Effect.sync(() => {
        if (event.type !== SessionV1.Event.Deleted.type) return
        const id = (event.data as { sessionID: string }).sessionID
        rules.delete(id)
        for (const entry of pending.values()) if (entry.info.sessionID === id) deleted.add(entry.info)
      }),
    )
    yield* Effect.addFinalizer(() => off)
    return {
      add(request: PermissionV1.Request, grant: typeof SessionGrant.Type) {
        if (
          request.metadata.sessionGrant !== true ||
          request.sessionID !== grant.sessionID ||
          deleted.has(request) ||
          !offers(request, grant.pattern) ||
          !grantable(request, ConfigProtection.isRequest(request))
        )
          return false
        const list = rules.get(request.sessionID) ?? []
        if (!list.some((rule) => rule.permission === request.permission && rule.pattern === grant.pattern)) {
          list.push({ permission: request.permission, pattern: grant.pattern, action: "allow", source: "session" })
          rules.set(request.sessionID, list)
        }
        return true
      },
      matching(request: Request, protectedPath: boolean) {
        if (!grantable(request, protectedPath)) return []
        // Require the tool to still offer this scope. A subsequent one-shot or narrower ask cannot inherit it.
        return (
          rules
            .get(request.sessionID)
            ?.filter((rule) => rule.permission === request.permission && offers(request, rule.pattern)) ?? []
        )
      },
    }
  })
}
