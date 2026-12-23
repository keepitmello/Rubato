import * as z from "zod"

// Mirrors harness/rubato-pi/src/custom-models.mjs validation rules without importing harness code.
const SUPPORTED_CUSTOM_MODEL_PROVIDERS = new Set([
  "openai-codex",
  "xai",
  "cursor",
  "anthropic",
  "kiro",
  "opencode",
  "google-vertex",
  "opengateway",
  "nanogpt",
])
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,198}$/
const ACCOUNT_LANE_SUFFIX = /-(?:sub|sub2)$/

function isValidCustomModelId(value: string): boolean {
  return (
    MODEL_ID_PATTERN.test(value) &&
    !value.endsWith("/") &&
    !value.includes("//") &&
    !value.includes("..") &&
    !ACCOUNT_LANE_SUFFIX.test(value)
  )
}

const CustomModelIdSchema = z
  .string()
  .refine(isValidCustomModelId, "Model ID must start with a letter or number, contain no spaces or '..', and not end in -sub/-sub2.")

export const RubatoCustomModelEntrySchema = z.object({
  id: CustomModelIdSchema,
  baseId: CustomModelIdSchema,
  name: z.string().trim().min(1).max(120).optional(),
}).strict()

const CustomModelsRecordSchema = z.record(z.string().min(1), z.array(RubatoCustomModelEntrySchema))

export const RubatoCustomModelsSchema = z
  .unknown()
  .superRefine((raw, ctx) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "customModels must be an object mapping provider ids to entry arrays.",
      })
      return
    }
    for (const provider of Object.getOwnPropertyNames(raw)) {
      if (!SUPPORTED_CUSTOM_MODEL_PROVIDERS.has(provider)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [provider],
          message: `Custom models are not supported for provider '${provider}'.`,
        })
      }
    }
  })
  .pipe(CustomModelsRecordSchema)

// Providers the user switched off. Their login stays; their models leave the list every picker
// and the Agent/team model lists read. The engine reads it in
// harness/pi-runtime/features/providers/provider-switch.mjs, and `rubato auth disable|enable` writes it.
export const RubatoProvidersSettingsSchema = z.object({
  disabled: z.array(z.string().min(1)).optional(),
  loadBalancing: z.array(z.literal("anthropic")).optional(),
  customModels: RubatoCustomModelsSchema.optional(),
}).strict()

export const RubatoProvidersSettingsLayerSchema = RubatoProvidersSettingsSchema

export type RubatoProvidersSettings = z.infer<typeof RubatoProvidersSettingsSchema>
