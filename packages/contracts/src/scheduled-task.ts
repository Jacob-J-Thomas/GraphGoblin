import { z } from 'zod';
import { JsonValueSchema, UlidSchema } from './common.js';

/** An explicit reference, interpreted and retrieved only by the owning loop. */
export const TaskContextReferenceSchema = z.strictObject({
  kind: z.enum(['source', 'prior-result', 'preferences', 'session-history']),
  reference: z.string().min(1).max(4096),
});
export type TaskContextReference = z.infer<typeof TaskContextReferenceSchema>;

/** Saved meaning, not a snapshot of the source data or a live provider conversation. */
export const ScheduledTaskSchema = z.strictObject({
  id: UlidSchema,
  instructions: z
    .string()
    .min(1)
    .max(16_000)
    .refine((value) => /\S/u.test(value), 'must not be blank'),
  inputs: JsonValueSchema,
  contextReferences: z.array(TaskContextReferenceSchema).max(100),
});
export type ScheduledTask = z.infer<typeof ScheduledTaskSchema>;

/** Delivery/provenance records are never an implicit inference history selection. */
export const ScheduledTaskInvocationSchema = z.strictObject({
  task: ScheduledTaskSchema,
  resultDestination: z
    .strictObject({ kind: z.literal('conversation'), conversationId: UlidSchema })
    .optional(),
  provenance: z
    .strictObject({ conversationId: UlidSchema, requestId: z.uuid().optional() })
    .optional(),
});
export type ScheduledTaskInvocation = z.infer<typeof ScheduledTaskInvocationSchema>;
