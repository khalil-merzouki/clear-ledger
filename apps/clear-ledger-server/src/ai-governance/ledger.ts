import {
  transaction,
  type IdentityClient,
  type IdentityDatabase,
  type IdentityQuery,
} from '../user-management/database'
import {
  executionDurationMs,
  recoveryGraceMs,
  type AiFeature,
  type OpenAiPlan,
} from './models'

export const monthlyBudgetNanos = 20_000_000_000n
export type WorkspaceTier = 'guest' | 'registered'
export type AiBlockReason = 'budget' | 'quota'

type Quotas = { reconciliation: number; proof: number; concurrent: number }

const lockBudget = (db: IdentityQuery) =>
  db.query("SELECT pg_advisory_xact_lock(hashtext('clearledger-ai-budget'))")

const utcNow = "timezone('UTC', clock_timestamp())"
const utcMonth = `date_trunc('month', ${utcNow})::date`
const utcDay = `${utcNow}::date`

// A reservation is always included until the entire execution is settled.
const budgetTotals = (month: string) => `
  SELECT COALESCE(sum(COALESCE(accounted_nanos, reserved_nanos)), 0) AS committed,
         COALESCE(sum(accounted_nanos), 0) AS settled
  FROM ai_executions WHERE budget_month = ${month}
`

export type Reservation = {
  id: string
  durationMs: number
  deadline: Date
  plan: OpenAiPlan
}

type Admission =
  | { kind: 'admitted'; reservation: Reservation }
  | { kind: 'budget' | 'quota' | 'busy'; retryAt: Date }
  | { kind: 'duplicate' | 'unavailable' }

export async function admitAiExecution(
  db: IdentityClient,
  workspace: string,
  feature: AiFeature,
  workId: string,
  attempt: number,
  plan: OpenAiPlan,
): Promise<Admission> {
  await lockBudget(db)
  const {
    rows: [scope],
  } = await db.query<
    Quotas & {
      tier: WorkspaceTier
      now: Date
      day: string
      month: string
      day_end: Date
      month_end: Date
    }
  >(
    `WITH instant AS MATERIALIZED (SELECT clock_timestamp() AS "now")
     SELECT q.*, i.now,
            timezone('UTC', i.now)::date::text AS day,
            date_trunc('month', timezone('UTC', i.now))::date::text AS month,
            (timezone('UTC', i.now)::date + 1)::timestamp AT TIME ZONE 'UTC' AS day_end,
            (date_trunc('month', timezone('UTC', i.now)) + interval '1 month') AT TIME ZONE 'UTC' AS month_end
     FROM merchants m JOIN ai_workspace_quotas q ON q.tier =
       CASE WHEN EXISTS (SELECT 1 FROM demo_workspaces WHERE merchant_id = m.id)
         THEN 'guest' ELSE 'registered' END
     CROSS JOIN instant i WHERE m.id = $1`,
    [workspace],
  )
  if (!scope) return { kind: 'unavailable' }
  const { rowCount } = await db.query(
    'SELECT 1 FROM ai_executions WHERE feature = $1 AND work_id = $2 AND attempt = $3',
    [feature, workId, attempt],
  )
  if (rowCount) return { kind: 'duplicate' }

  const totalBound = plan.perCallBound * BigInt(plan.limits.modelCalls)
  const {
    rows: [budget],
  } = await db.query<{ committed: string; settled: string }>(
    budgetTotals('$1::date'),
    [scope.month],
  )
  const soon = new Date(scope.now.getTime() + recoveryGraceMs)
  if (BigInt(budget.committed) + totalBound > monthlyBudgetNanos) {
    return {
      kind: 'budget',
      retryAt:
        BigInt(budget.settled) + totalBound > monthlyBudgetNanos
          ? scope.month_end
          : soon,
    }
  }

  const {
    rows: [used],
  } = await db.query<{ concurrent: number; feature: number }>(
    `SELECT count(*) FILTER (WHERE settled_at IS NULL)::int AS concurrent,
            count(*) FILTER (WHERE feature = $2 AND ($3 = 'guest' OR quota_day = $4::date)
              AND (settled_at IS NULL OR EXISTS (SELECT 1 FROM ai_model_calls c WHERE c.execution_id = e.id)))::int AS feature
     FROM ai_executions e WHERE workspace_id = $1
       AND ($3 = 'guest' OR quota_day = $4::date OR settled_at IS NULL)`,
    [workspace, feature, scope.tier, scope.day],
  )
  if (used.feature >= scope[feature] || !scope.concurrent)
    return { kind: 'quota', retryAt: scope.day_end }
  if (used.concurrent >= scope.concurrent)
    return { kind: 'busy', retryAt: soon }

  const {
    rows: [execution],
  } = await db.query<{ id: string; deadline: Date }>(
    `INSERT INTO ai_executions
       (workspace_id, tier, feature, work_id, attempt, model, budget_month, quota_day,
        admitted_at, deadline_at, max_calls, per_call_bound, reserved_nanos)
     VALUES ($1, $2, $3, $4, $5, $6, date_trunc('month', timezone('UTC', $7::timestamptz))::date,
       timezone('UTC', $7::timestamptz)::date, $7, $7::timestamptz + $8 * interval '1 millisecond', $9, $10, $11)
     RETURNING id, deadline_at AS deadline`,
    [
      workspace,
      scope.tier,
      feature,
      workId,
      attempt,
      plan.model.id,
      scope.now,
      executionDurationMs,
      plan.limits.modelCalls,
      plan.perCallBound.toString(),
      totalBound.toString(),
    ],
  )
  return {
    kind: 'admitted',
    reservation: {
      id: execution.id,
      durationMs: executionDurationMs,
      deadline: execution.deadline,
      plan,
    },
  }
}

const finishSql = `
  UPDATE ai_executions e SET settled_at = clock_timestamp(), outcome = $1,
    accounted_nanos = COALESCE((
      SELECT sum(COALESCE(c.estimated_nanos, e.per_call_bound))
      FROM ai_model_calls c WHERE c.execution_id = e.id
    ), 0)
  WHERE e.settled_at IS NULL
`

export async function settleAiExecution(
  pool: IdentityDatabase,
  id: string,
  outcome: 'complete' | 'failed',
) {
  await transaction(pool, async (db) => {
    await lockBudget(db)
    await db.query(finishSql + ' AND e.id = $2', [outcome, id])
  })
}

export async function recoverExpiredAiExecutions(pool: IdentityDatabase) {
  const expiry = ` AND e.deadline_at <= clock_timestamp() - ${recoveryGraceMs} * interval '1 millisecond'`
  const expired = await pool.query(
    `SELECT 1 FROM ai_executions e WHERE e.settled_at IS NULL ${expiry} LIMIT 1`,
  )
  if (!expired.rowCount) return
  await transaction(pool, async (db) => {
    await lockBudget(db)
    await db.query(finishSql + expiry, ['expired'])
  })
}

const percentage = (used: number, limit: number) =>
  limit > 0 ? Math.min(100, Math.floor((used / limit) * 100)) : null

export async function aiWorkspaceUsage(
  db: IdentityQuery,
  workspace: string,
  admin: boolean,
  guest: boolean,
) {
  const tier = guest ? 'guest' : 'registered'
  const {
    rows: [status],
  } = await db.query<{
    committed: string
    reconciliation: number
    proof: number
    reconciliation_used: number
    proof_used: number
  }>(
    `SELECT b.committed, q.reconciliation, q.proof, u.*
     FROM (${budgetTotals(utcMonth)}) b CROSS JOIN ai_workspace_quotas q
     CROSS JOIN LATERAL (
       SELECT count(*) FILTER (WHERE feature = 'reconciliation')::int AS reconciliation_used,
              count(*) FILTER (WHERE feature = 'proof')::int AS proof_used
       FROM ai_executions e WHERE $2::boolean AND workspace_id = $1
         AND (q.tier = 'guest' OR quota_day = ${utcDay})
         AND (settled_at IS NULL OR EXISTS (SELECT 1 FROM ai_model_calls c WHERE c.execution_id = e.id))
     ) u WHERE q.tier = $3`,
    [workspace, admin, tier],
  )
  const committed = BigInt(status.committed)
  return {
    warning: committed * 5n >= monthlyBudgetNanos * 4n,
    exhausted: committed >= monthlyBudgetNanos,
    ...(admin && {
      percentages: {
        global: percentage(Number(committed), Number(monthlyBudgetNanos)),
        reconciliation: percentage(
          status.reconciliation_used,
          status.reconciliation,
        ),
        proof: percentage(status.proof_used, status.proof),
      },
    }),
  }
}

export async function updateAiQuotas(
  pool: IdentityDatabase,
  tier: WorkspaceTier,
  quotas: Quotas,
) {
  const result = await transaction(pool, async (db) => {
    await lockBudget(db)
    return db.query<Quotas>(
      `UPDATE ai_workspace_quotas SET reconciliation = $2, proof = $3, concurrent = $4
       WHERE tier = $1 RETURNING *`,
      [tier, quotas.reconciliation, quotas.proof, quotas.concurrent],
    )
  })
  await pool.query(
    `UPDATE reconciliation_investigations SET due_at = LEAST(due_at, clock_timestamp())
     WHERE status = 'queued' AND ai_block_reason = 'quota'`,
  )
  return result.rows[0]
}

export async function aiOperatorStatistics(db: IdentityQuery, month?: string) {
  const [quotas, usage] = await Promise.all([
    db.query('SELECT * FROM ai_workspace_quotas ORDER BY tier'),
    db.query(
      `
      SELECT e.budget_month::text, e.tier, e.feature, e.model, count(*)::int AS executions,
        count(*) FILTER (WHERE e.settled_at IS NULL)::int AS in_flight,
        sum(CASE WHEN e.settled_at IS NULL THEN e.reserved_nanos ELSE 0 END)::text AS reserved_nanos,
        coalesce(sum(e.accounted_nanos), 0)::text AS accounted_nanos,
        sum(e.tool_calls)::text AS tool_calls,
        sum(c.model_calls)::text AS model_calls,
        coalesce(sum(c.input_tokens), 0)::text AS input_tokens,
        coalesce(sum(c.cached_input_tokens), 0)::text AS cached_input_tokens,
        coalesce(sum(c.output_tokens), 0)::text AS output_tokens,
        coalesce(sum(c.estimated_nanos), 0)::text AS estimated_cost_nanos,
        sum(c.unknown_calls)::text AS calls_without_cost
      FROM ai_executions e CROSS JOIN LATERAL (
        SELECT count(*) AS model_calls, sum(input_tokens) AS input_tokens,
          sum(cached_input_tokens) AS cached_input_tokens, sum(output_tokens) AS output_tokens,
          sum(estimated_nanos) AS estimated_nanos,
          count(*) FILTER (WHERE estimated_nanos IS NULL) AS unknown_calls
        FROM ai_model_calls WHERE execution_id = e.id
      ) c
      WHERE e.budget_month = coalesce($1::date, ${utcMonth})
      GROUP BY e.budget_month, e.tier, e.feature, e.model
      ORDER BY e.budget_month, e.tier, e.feature, e.model
    `,
      [month ? `${month}-01` : null],
    ),
  ])
  return {
    monthlyBudgetNanos: monthlyBudgetNanos.toString(),
    quotas: quotas.rows,
    usage: usage.rows,
  }
}
