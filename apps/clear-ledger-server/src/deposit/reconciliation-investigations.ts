import { randomUUID } from 'node:crypto'
import { ConflictException, NotFoundException } from '@nestjs/common'
import { PaidAiExecution } from '../ai-governance/execution'
import {
  admitAiExecution,
  recoverExpiredAiExecutions,
  settleAiExecution,
  type Reservation,
} from '../ai-governance/ledger'
import { openAiPlan } from '../ai-governance/models'
import { transaction, type IdentityDatabase } from '../user-management/database'
import {
  forbidden,
  lockSession,
  type Session,
} from '../user-management/identity-store'
import {
  evidenceFinding,
  investigateWithAgent,
  type InvestigationFinding,
} from './reconciliation-agent'
import {
  lockReconciliation,
  type ExceptionEvidence,
} from './reconciliation-engine'

type Investigation = {
  id: string
  merchant_id: string
  exception_id: string
  evidence_version: string
  evidence: ExceptionEvidence
  requested_by: string | null
  stale: boolean
}

export async function requestReconciliationInvestigation(
  pool: IdentityDatabase,
  session: Session,
  exception: string,
) {
  return transaction(pool, async (db) => {
    const actor = await lockSession(db, session)
    if (actor.role === 'agent' || actor.is_demo) throw forbidden()
    await lockReconciliation(db, actor.merchant_id)
    const {
      rows: [current],
    } = await db.query<{
      evidence: ExceptionEvidence
      evidence_version: string
    }>(
      `SELECT evidence, evidence_version FROM reconciliation_exceptions
       WHERE merchant_id = $1 AND id = $2 AND resolved_at IS NULL`,
      [actor.merchant_id, exception],
    )
    if (!current)
      throw new NotFoundException('Open reconciliation exception unavailable')
    const busy = await db.query(
      `SELECT 1 FROM reconciliation_investigations
       WHERE exception_id = $1 AND evidence_version = $2 AND status IN ('queued','running')
         AND ai_block_reason IS NULL`,
      [exception, current.evidence_version],
    )
    const requestQuota = await db.query<{ due: Date | null }>(
      `SELECT max(created_at + interval '24 hours') AS due FROM reconciliation_investigations
       WHERE exception_id = $1 AND requested_by IS NOT NULL AND status <> 'superseded' AND ai_block_reason IS NULL
         AND created_at > now() - interval '24 hours'`,
      [exception],
    )
    if (busy.rowCount)
      throw new ConflictException(
        'An investigation is already pending for this evidence',
      )
    const due = requestQuota.rows[0].due
    if (due)
      throw new ConflictException(
        'Another operator investigation is available at ' + due.toISOString(),
      )
    const {
      rows: [run],
    } = await db.query<{ id: string }>(
      `INSERT INTO reconciliation_investigations (merchant_id, exception_id, evidence_version, evidence, requested_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [
        actor.merchant_id,
        exception,
        current.evidence_version,
        JSON.stringify(current.evidence),
        actor.id,
      ],
    )
    return { id: run.id, queued: true }
  })
}

export async function dueInvestigations(db: IdentityDatabase) {
  await recoverExpiredAiExecutions(db)
  await db.query(
    `UPDATE reconciliation_investigations SET status = CASE WHEN agent_started_at IS NULL THEN 'queued' ELSE 'failed' END,
      completed_at = CASE WHEN agent_started_at IS NOT NULL THEN now() END, run_token = NULL,
      result = CASE WHEN agent_started_at IS NOT NULL THEN
        '{"assessment":"insufficient-evidence","summary":"The investigation worker stopped before publishing a result.","recommendation":"review-transaction","evidence":[]}'::jsonb END
     WHERE status = 'running' AND started_at < now() - interval '2 minutes'`,
  )
  const { rows } = await db.query<{ id: string }>(
    `SELECT r.id FROM reconciliation_investigations r JOIN reconciliation_exceptions e ON e.id = r.exception_id
     WHERE r.status = 'queued' AND (r.due_at <= now() OR e.resolved_at IS NOT NULL OR r.evidence_version <> e.evidence_version)
     ORDER BY r.due_at, r.id LIMIT 100`,
  )
  return rows
}

export async function processReconciliationInvestigation(
  pool: IdentityDatabase,
  id: string,
  agent = investigateWithAgent,
) {
  const token = randomUUID()
  const plan = await transaction(pool, async (db) => {
    const {
      rows: [probe],
    } = await db.query<{ merchant_id: string }>(
      "SELECT merchant_id FROM reconciliation_investigations WHERE id = $1 AND status = 'queued'",
      [id],
    )
    if (!probe) return
    await lockReconciliation(db, probe.merchant_id)
    const {
      rows: [run],
    } = await db.query<Investigation>(
      `SELECT r.*, (e.resolved_at IS NOT NULL OR r.evidence_version <> e.evidence_version) AS stale
       FROM reconciliation_investigations r JOIN reconciliation_exceptions e ON e.id = r.exception_id
       WHERE r.id = $1 AND r.status = 'queued' AND (r.due_at <= now() OR e.resolved_at IS NOT NULL OR r.evidence_version <> e.evidence_version)
       FOR UPDATE OF r`,
      [id],
    )
    if (!run) return
    if (run.stale) {
      await db.query(
        "UPDATE reconciliation_investigations SET status = 'superseded', ai_block_reason = NULL, completed_at = now() WHERE id = $1",
        [id],
      )
      return
    }
    const { rowCount: running } = await db.query(
      "SELECT 1 FROM reconciliation_investigations WHERE exception_id = $1 AND status = 'running'",
      [run.exception_id],
    )
    if (running) return
    const finding = evidenceFinding(run.evidence, run.evidence_version)
    const provider = !finding && openAiPlan('reconciliation')
    let reservation: Reservation | undefined
    if (provider) {
      const {
        rows: [budget],
      } = await db.query<{
        merchant_count: number
        case_count: number
        merchant_next: Date | null
        case_next: Date | null
      }>(
        `SELECT count(*)::int AS merchant_count,
           count(*) FILTER (WHERE exception_id = $2 AND (requested_by IS NULL) = $3)::int AS case_count,
           min(agent_started_at + interval '24 hours') AS merchant_next,
           min(agent_started_at + interval '24 hours') FILTER (WHERE exception_id = $2 AND (requested_by IS NULL) = $3) AS case_next
         FROM reconciliation_investigations WHERE merchant_id = $1 AND agent_started_at > now() - interval '24 hours'`,
        [run.merchant_id, run.exception_id, !run.requested_by],
      )
      const next = Math.max(
        budget.merchant_count >= 50
          ? (budget.merchant_next?.getTime() ?? 0)
          : 0,
        budget.case_count >= (run.requested_by ? 1 : 3)
          ? (budget.case_next?.getTime() ?? 0)
          : 0,
      )
      if (next) {
        await db.query(
          'UPDATE reconciliation_investigations SET due_at = $2 WHERE id = $1',
          [id, new Date(next)],
        )
        return
      }
      const admission = await admitAiExecution(
        db,
        run.merchant_id,
        'reconciliation',
        id,
        0,
        provider,
      )
      if (admission.kind === 'admitted') {
        reservation = admission.reservation
      } else if (admission.kind === 'budget' || admission.kind === 'quota') {
        if (run.requested_by) {
          await db.query(
            `UPDATE reconciliation_investigations SET status = 'failed', completed_at = now(),
              ai_block_reason = $2 WHERE id = $1`,
            [id, admission.kind],
          )
        } else {
          await db.query(
            'UPDATE reconciliation_investigations SET due_at = $2, ai_block_reason = $3 WHERE id = $1',
            [id, admission.retryAt, admission.kind],
          )
        }
        return
      } else if (admission.kind === 'busy') {
        await db.query(
          'UPDATE reconciliation_investigations SET due_at = $2 WHERE id = $1',
          [id, admission.retryAt],
        )
        return
      }
    }
    await db.query(
      `UPDATE reconciliation_investigations SET status = 'running', started_at = now(), run_token = $2,
       agent_started_at = CASE WHEN $3 THEN now() END, ai_block_reason = NULL WHERE id = $1`,
      [id, token, Boolean(reservation)],
    )
    return { run, finding, reservation }
  })
  if (!plan) return
  const { run, reservation } = plan
  let finding: InvestigationFinding | null = plan.finding
  let status: 'complete' | 'failed' = 'complete'
  if (!finding) {
    try {
      if (!reservation) throw new Error('Agent unavailable')
      const execution = new PaidAiExecution(pool, reservation)
      finding = await agent(
        execution,
        run.merchant_id,
        run.evidence,
        run.evidence_version,
        async (entry) => {
          await execution.query(
            'UPDATE reconciliation_investigations SET trace = trace || $3::jsonb WHERE id = $1 AND run_token = $2',
            [id, token, JSON.stringify([entry])],
          )
        },
        execution,
      )
      execution.checkDeadline()
    } catch {
      status = 'failed'
      finding = {
        assessment: 'insufficient-evidence',
        summary: reservation
          ? 'The investigation could not finish. An operator can review the available bank evidence.'
          : 'AI investigation is unavailable. An operator can review the available bank evidence.',
        recommendation: 'review-transaction',
        evidence: [],
      }
    } finally {
      if (reservation) await settleAiExecution(pool, reservation.id, status)
    }
  }
  await pool.query(
    `UPDATE reconciliation_investigations r SET
       status = CASE WHEN e.resolved_at IS NOT NULL OR r.evidence_version <> e.evidence_version THEN 'superseded' ELSE $3 END,
       result = $4, completed_at = now(), run_token = NULL
     FROM reconciliation_exceptions e WHERE r.id = $1 AND r.run_token = $2 AND e.id = r.exception_id`,
    [id, token, status, JSON.stringify(finding)],
  )
}
