import { z } from 'zod'
import type { QueryResultRow } from 'pg'
import {
  transaction,
  type IdentityDatabase,
  type IdentityQuery,
} from '../user-management/database'
import type { Reservation } from './ledger'

const tokenCount = z.number().int().min(0).max(2_147_483_647)
const responseUsage = z.object({
  usage: z.object({
    input_tokens: tokenCount,
    input_tokens_details: z.object({ cached_tokens: tokenCount }).optional(),
    output_tokens: tokenCount,
  }),
})
const localTools = z.array(z.object({ type: z.literal('function') }))
const maxResponseBytes = 1024 * 1024

async function boundedResponse(
  response: Response,
  signal: AbortSignal,
): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('AI response body missing')
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > maxResponseBytes) {
        void reader.cancel().catch(() => undefined)
        throw new Error('AI response exceeds the size limit')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  signal.throwIfAborted()
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
}

export class PaidAiExecution implements IdentityQuery {
  private calls = 0
  private tools = 0
  private readonly deadline: number
  readonly signal: AbortSignal

  constructor(
    private readonly pool: IdentityDatabase,
    private readonly reservation: Reservation,
  ) {
    const remaining = Math.min(
      reservation.durationMs,
      reservation.deadline.getTime() - Date.now(),
    )
    this.deadline = performance.now() + remaining
    this.signal = AbortSignal.timeout(Math.max(0, Math.floor(remaining)))
  }

  checkDeadline() {
    this.signal.throwIfAborted()
    if (performance.now() >= this.deadline)
      throw new Error('AI execution timed out')
  }

  async query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    parameters?: unknown[],
  ) {
    return transaction(this.pool, async (db) => {
      this.checkDeadline()
      const remaining = Math.max(
        1,
        Math.floor(this.deadline - performance.now()),
      )
      await db.query("SELECT set_config('statement_timeout', $1, true)", [
        String(remaining),
      ])
      this.checkDeadline()
      const result = await db.query<T>(sql, parameters)
      this.checkDeadline()
      return result
    })
  }

  async tool() {
    this.checkDeadline()
    if (this.tools >= this.reservation.plan.limits.toolCalls)
      throw new Error('AI tool call limit exceeded')
    const { rowCount } = await this.query(
      `UPDATE ai_executions SET tool_calls = tool_calls + 1
       WHERE id = $1 AND settled_at IS NULL AND deadline_at > clock_timestamp()
         AND tool_calls < $2`,
      [this.reservation.id, this.reservation.plan.limits.toolCalls],
    )
    if (!rowCount) throw new Error('AI tool call unavailable')
    this.tools++
  }

  async call(payload: Record<string, unknown>, request = fetch) {
    this.checkDeadline()
    const { id, plan } = this.reservation
    if (this.calls >= plan.limits.modelCalls)
      throw new Error('AI model call limit exceeded')
    if (payload.tools !== undefined) localTools.parse(payload.tools)
    const body = JSON.stringify({
      ...payload,
      model: plan.model.id,
      store: false,
      background: false,
      service_tier: 'default',
      max_output_tokens: plan.limits.outputTokens,
    })
    const callNumber = ++this.calls
    // A worker crash after this write leaves a conservative cost in the ledger.
    const { rowCount } = await this.query(
      `INSERT INTO ai_model_calls (execution_id, call_number)
       SELECT id, $2 FROM ai_executions WHERE id = $1 AND settled_at IS NULL
         AND deadline_at > clock_timestamp() AND max_calls >= $2`,
      [id, callNumber],
    )
    if (!rowCount) throw new Error('AI reservation expired')
    this.checkDeadline()
    const response = await request('https://api.openai.com/v1/responses', {
      method: 'POST',
      signal: this.signal,
      headers: {
        Authorization: 'Bearer ' + plan.key,
        'Content-Type': 'application/json',
      },
      body,
    })
    const requestId =
      response.headers.get('x-request-id')?.slice(0, 200) ?? null
    if (requestId)
      await this.pool.query(
        'UPDATE ai_model_calls SET provider_request_id = $3 WHERE execution_id = $1 AND call_number = $2',
        [id, callNumber, requestId],
      )
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined)
      throw new Error('OpenAI request failed')
    }

    const result = await boundedResponse(response, this.signal)
    const parsed = responseUsage.safeParse(result)
    if (parsed.success) {
      const usage = parsed.data.usage
      const input = usage.input_tokens
      const output = usage.output_tokens
      const cached = Math.min(
        input,
        usage.input_tokens_details?.cached_tokens ?? 0,
      )
      const cost =
        BigInt(input - cached) * plan.model.input +
        BigInt(cached) * plan.model.cachedInput +
        BigInt(output) * plan.model.output
      await this.pool.query(
        `UPDATE ai_model_calls SET input_tokens = $3, cached_input_tokens = $4, output_tokens = $5, estimated_nanos = $6
         WHERE execution_id = $1 AND call_number = $2`,
        [id, callNumber, input, cached, output, cost.toString()],
      )
      if (cost > plan.perCallBound || output > plan.limits.outputTokens)
        throw new Error('Provider usage exceeded the AI execution limits')
    }
    this.checkDeadline()
    return result
  }
}
