export const executionLimits = {
  reconciliation: { modelCalls: 9, toolCalls: 8, outputTokens: 3000 },
  proof: { modelCalls: 1, toolCalls: 0, outputTokens: 800 },
} as const
export type AiFeature = keyof typeof executionLimits
export const executionDurationMs = 60_000
export const recoveryGraceMs = 5_000

// Standard USD rates expressed as nanodollars per token. Pin model versions
// because the context window bounds billable input, including PDF page images.
const models = {
  'gpt-5.4-mini': {
    id: 'gpt-5.4-mini-2026-03-17',
    context: 400_000,
    input: 750n,
    cachedInput: 75n,
    output: 4500n,
  },
  'gpt-4o-mini': {
    id: 'gpt-4o-mini-2024-07-18',
    context: 128_000,
    input: 150n,
    cachedInput: 75n,
    output: 600n,
  },
  'gpt-4.1-mini': {
    id: 'gpt-4.1-mini-2025-04-14',
    context: 1_047_576,
    input: 400n,
    cachedInput: 100n,
    output: 1600n,
  },
} as const

export function openAiPlan(feature: AiFeature) {
  const key = process.env.OPENAI_API_KEY
  const name =
    feature === 'reconciliation'
      ? process.env.OPENAI_RECONCILIATION_MODEL
      : process.env.OPENAI_PROOF_MODEL
  const model = Object.entries(models).find(
    ([alias, snapshot]) => name === alias || name === snapshot.id,
  )?.[1]
  if (!model || !key) return
  const limits = executionLimits[feature]
  return {
    key,
    model,
    limits,
    perCallBound:
      BigInt(model.context) * model.input +
      BigInt(limits.outputTokens) * model.output,
  }
}

export type OpenAiPlan = NonNullable<ReturnType<typeof openAiPlan>>
