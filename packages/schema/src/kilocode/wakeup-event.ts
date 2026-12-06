export * as WakeupEvent from "./wakeup-event"

import { Schema } from "effect"
import { Event } from "../event"
import { NonNegativeInt, optional } from "../schema"
import { SessionID } from "../session-id"

/** Pending one-shot wakeups (for Keep Awake) and the next resume, including cron. */
export const Pending = Event.define({
  type: "session.wakeup",
  schema: {
    sessionID: SessionID,
    pending: NonNegativeInt,
    next: optional(Schema.Struct({ dueAt: NonNegativeInt, description: Schema.String })),
  },
})

/** Shared payload struct so the event and the wakeups route cannot drift. */
export const PendingInfo = Pending.data

export const Definitions = Event.inventory(Pending)
