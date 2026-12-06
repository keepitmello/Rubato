import { Type } from "typebox"
import type { Static } from "typebox"

export const TaskSendParams = Type.Object({
  agentId: Type.String({ description: "Child agentId to send the follow-up to." }),
  message: Type.String({ description: "The follow-up instruction." }),
  allowCold: Type.Optional(
    Type.Boolean({
      description:
        "Confirm resuming an idle, finished, suspended, or cancelled child whose prompt cache is cold/unknown and context exceeds 100,000 tokens.",
    }),
  ),
})

export const MemberScopedTaskSendParams = TaskSendParams

export type TaskSendInput = Static<typeof TaskSendParams>
export type MemberScopedTaskSendInput = TaskSendInput
