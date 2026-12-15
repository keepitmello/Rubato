import { availableParallelism } from "node:os"

import * as z from "zod"

// 0 is the numeric spelling of "unlimited" for every cap below: the senpi-task engine maps a 0
// concurrency limit to Infinity and treats a 0 residency cap exactly like the "unlimited" literal.
const ResidencyMaxChildrenInputSchema = z.union([z.number().int().nonnegative(), z.literal("unlimited")])

export const DEFAULT_TASK_CONCURRENCY = 30
export const DEFAULT_GLOBAL_CONCURRENCY = 30
export const DEFAULT_RESIDENCY_MAX_CHILDREN = 30

export const RubatoTaskWaitSchema = z.object({
  min_ms: z.number().int().positive().default(5000),
  default_ms: z.number().int().positive().default(60000),
  max_ms: z.number().int().positive().default(600000),
}).strict()

export const RubatoTaskTeamSettingsSchema = z.object({
  max_members: z.number().int().min(1).max(8).default(8),
  max_parallel_members: z.number().int().min(1).max(8).default(4),
  max_wall_clock_minutes: z.number().int().positive().default(120),
}).strict()

// `warnings.unavailable_categories` toggled a notice about task categories, which no longer exist.
// Existing configs still carry it, so `warnings` is dropped on load instead of failing strict parsing.
function dropLegacyWarnings(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value) || !("warnings" in value)) return value
  const { warnings: _warnings, ...rest } = value as Record<string, unknown>
  return rest
}

export const RubatoTaskSettingsSchema = z.preprocess(dropLegacyWarnings, z.object({
  default_execution_mode: z.enum(["in-process", "process"]).default("in-process"),
  default_concurrency: z.number().int().nonnegative().default(DEFAULT_TASK_CONCURRENCY),
  global_concurrency: z.number().int().nonnegative().default(DEFAULT_GLOBAL_CONCURRENCY),
  provider_concurrency: z.record(z.string(), z.number().int().nonnegative()).optional(),
  model_concurrency: z.record(z.string(), z.number().int().nonnegative()).optional(),
  max_depth: z.number().int().nonnegative().default(1),
  residency_max_children: ResidencyMaxChildrenInputSchema.default(DEFAULT_RESIDENCY_MAX_CHILDREN),
  ttl_ms: z.number().int().positive().default(86400000),
  state_dir: z.string().optional(),
  reattach_on_reconcile: z.boolean().optional(),
  resume_children: z.boolean().default(true),
  wait: RubatoTaskWaitSchema.default({ min_ms: 5000, default_ms: 60000, max_ms: 600000 }),
  team: RubatoTaskTeamSettingsSchema.default({
    max_members: 8,
    max_parallel_members: 4,
    max_wall_clock_minutes: 120,
  }),
}).strict())

export const RubatoTaskWaitLayerSchema = z.object({
  min_ms: z.number().int().positive().optional(),
  default_ms: z.number().int().positive().optional(),
  max_ms: z.number().int().positive().optional(),
}).strict()

export const RubatoTaskTeamSettingsLayerSchema = z.object({
  max_members: z.number().int().min(1).max(8).optional(),
  max_parallel_members: z.number().int().min(1).max(8).optional(),
  max_wall_clock_minutes: z.number().int().positive().optional(),
}).strict()

export const RubatoTaskSettingsLayerSchema = z.preprocess(dropLegacyWarnings, z.object({
  default_execution_mode: z.enum(["in-process", "process"]).optional(),
  default_concurrency: z.number().int().nonnegative().optional(),
  global_concurrency: z.number().int().nonnegative().optional(),
  provider_concurrency: z.record(z.string(), z.number().int().nonnegative()).optional(),
  model_concurrency: z.record(z.string(), z.number().int().nonnegative()).optional(),
  max_depth: z.number().int().nonnegative().optional(),
  residency_max_children: ResidencyMaxChildrenInputSchema.optional(),
  ttl_ms: z.number().int().positive().optional(),
  state_dir: z.string().optional(),
  reattach_on_reconcile: z.boolean().optional(),
  resume_children: z.boolean().optional(),
  wait: RubatoTaskWaitLayerSchema.optional(),
  team: RubatoTaskTeamSettingsLayerSchema.optional(),
}).strict())

export type RubatoTaskSettings = z.infer<typeof RubatoTaskSettingsSchema>
export type RubatoTaskSettingsLayer = z.infer<typeof RubatoTaskSettingsLayerSchema>

export function resolveRubatoTaskSettings(
  input: unknown,
  resolveParallelism: () => number = availableParallelism,
): RubatoTaskSettings {
  const record = z.record(z.string(), z.unknown()).parse(input)
  return RubatoTaskSettingsSchema.parse({
    ...record,
    residency_max_children: record["residency_max_children"] ?? Math.max(DEFAULT_RESIDENCY_MAX_CHILDREN, resolveParallelism() * 3),
    global_concurrency: record["global_concurrency"] ?? Math.max(DEFAULT_GLOBAL_CONCURRENCY, resolveParallelism() * 2),
  })
}
