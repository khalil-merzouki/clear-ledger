import { NotFoundException } from '@nestjs/common'
import type { IdentityQuery } from '../user-management/database'
import type { Session } from '../user-management/identity-store'
import type { ExceptionEvidence } from './reconciliation-engine'
import type { ReconciliationFilter } from './schemas'
import { publicReceipt, type ReceiptRow } from './store'

export type ExceptionRow = {
  id: string
  depositId: string | null
  receiptId: string | null
  reasons: string[]
  updatedAt: Date
  resolvedAt: Date | null
  evidenceVersion: string
  evidence: ExceptionEvidence
}

const exceptionFields = `id, deposit_id AS "depositId", receipt_id AS "receiptId", reasons,
  updated_at AS "updatedAt", resolved_at AS "resolvedAt", evidence_version AS "evidenceVersion", evidence`

export async function reconciliationForDeposit(
  db: IdentityQuery,
  merchant: string,
  deposit: string,
) {
  const {
    rows: [exception],
  } = await db.query<ExceptionRow>(
    `SELECT ${exceptionFields} FROM reconciliation_exceptions WHERE merchant_id = $1 AND deposit_id = $2`,
    [merchant, deposit],
  )
  if (!exception) return null
  const investigations = await investigationResults(
    db,
    merchant,
    exception.id,
    false,
  )
  return { ...exception, investigations: investigations.slice(0, 20) }
}

export async function reconciliationException(
  db: IdentityQuery,
  session: Session,
  id: string,
  page = 1,
) {
  const {
    rows: [exception],
  } = await db.query<ExceptionRow>(
    `SELECT ${exceptionFields} FROM reconciliation_exceptions WHERE merchant_id = $1 AND id = $2`,
    [session.merchant_id, id],
  )
  if (!exception)
    throw new NotFoundException('Reconciliation exception unavailable')
  const elevated = session.role !== 'agent'
  const [history, revisions] = await Promise.all([
    investigationResults(db, session.merchant_id, id, elevated, page),
    elevated
      ? db.query(
          `SELECT receipt_id AS "receiptId", revision, evidence, recorded_at AS "recordedAt"
           FROM bank_receipt_revisions WHERE merchant_id = $1 AND receipt_id = ANY($2::uuid[])
           ORDER BY recorded_at DESC, receipt_id, revision DESC LIMIT 50`,
          [
            session.merchant_id,
            exception.evidence.transactions.map(
              (transaction) => transaction.id,
            ),
          ],
        )
      : null,
  ])
  return {
    ...exception,
    investigations: history.slice(0, 20),
    hasMoreInvestigations: history.length > 20,
    ...(revisions ? { revisions: revisions.rows } : {}),
  }
}

async function investigationResults(
  db: IdentityQuery,
  merchant: string,
  exception: string,
  detailed: boolean,
  page = 1,
) {
  return (
    await db.query(
      `SELECT id, status, evidence_version AS "evidenceVersion", created_at AS "createdAt",
       completed_at AS "completedAt", due_at AS "dueAt", agent_started_at IS NOT NULL AS "usedAgent", result,
       ai_block_reason AS "aiBlockReason"
       ${detailed ? ', evidence, trace, requested_by AS "requestedBy"' : ''}
     FROM reconciliation_investigations WHERE merchant_id = $1 AND exception_id = $2
     ORDER BY created_at DESC, id LIMIT 21 OFFSET $3`,
      [merchant, exception, (page - 1) * 20],
    )
  ).rows
}

export async function reconciliationOverview(
  db: IdentityQuery,
  merchant: string,
  filter: ReconciliationFilter,
) {
  const pageSize = 25
  const skip = (filter.page - 1) * pageSize
  const search = filter.search.toUpperCase()
  const [cases, deposits, receipts, statuses, reasons, unmatched, activity] =
    await Promise.all([
      db.query<ExceptionRow>(
        `SELECT ${exceptionFields} FROM reconciliation_exceptions
       WHERE merchant_id = $1 AND resolved_at IS NULL
         AND ($2 = '' OR strpos(upper(coalesce(evidence->'deposit'->>'reference', '')), $2) > 0
           OR strpos(upper(coalesce(deposit_id::text, receipt_id::text)), $2) > 0
           OR strpos(upper(replace(array_to_string(reasons, ', '), '-', ' ')), replace($2, '-', ' ')) > 0
           OR EXISTS (
             SELECT 1
             FROM jsonb_array_elements(evidence->'transactions') AS bank_transaction
             CROSS JOIN LATERAL jsonb_array_elements_text(bank_transaction->'references') AS reference
             WHERE strpos(upper(reference), $2) > 0
           ))
       ORDER BY updated_at DESC, id LIMIT 26 OFFSET $3`,
        [merchant, search, skip],
      ),
      db.query(
        `SELECT id, version, transfer_reference AS reference, amount_minor AS "amountMinor", currency,
         receiving_account_id AS "receivingAccountId", reconciliation_status AS status, state
       FROM deposits
       WHERE merchant_id = $1 AND state NOT IN ('failed','rejected') AND reconciliation_status <> 'reconciled'
         AND ($2 = '' OR strpos(upper(transfer_reference), $2) > 0 OR upper(id::text) = $2)
       ORDER BY created_at DESC, id LIMIT 26 OFFSET $3`,
        [
          merchant,
          filter.depositSearch?.toUpperCase() ?? search,
          filter.depositPage === undefined
            ? skip
            : (filter.depositPage - 1) * pageSize,
        ],
      ),
      db.query<ReceiptRow>(
        `SELECT * FROM bank_receipts WHERE merchant_id = $1 AND allocated_id IS NULL AND status <> 'resolved'
         AND bank_status IN ('booked','pending') AND bank_direction = 'credit'
         AND ($2 = '' OR strpos(upper(reference), $2) > 0 OR strpos(upper(external_id), $2) > 0 OR upper(id::text) = $2)
       ORDER BY received_at DESC, id LIMIT 26 OFFSET $3`,
        [
          merchant,
          filter.transactionSearch?.toUpperCase() ?? search,
          filter.transactionPage === undefined
            ? skip
            : (filter.transactionPage - 1) * pageSize,
        ],
      ),
      db.query<{ status: string; count: number }>(
        `SELECT reconciliation_status AS status, count(*)::int FROM deposits WHERE merchant_id = $1
       GROUP BY reconciliation_status`,
        [merchant],
      ),
      db.query<{ reason: string; count: number; total: number }>(
        `SELECT reasons[1] AS reason, count(*) FILTER (WHERE deposit_id IS NOT NULL)::int AS count,
         count(*)::int AS total FROM reconciliation_exceptions
       WHERE merchant_id = $1 AND resolved_at IS NULL GROUP BY reasons[1] ORDER BY count DESC, reason`,
        [merchant],
      ),
      db.query<{ count: number }>(
        `SELECT count(*)::int FROM bank_receipts WHERE merchant_id = $1 AND allocated_id IS NULL
       AND status <> 'resolved' AND bank_direction = 'credit' AND bank_status IN ('booked','pending')`,
        [merchant],
      ),
      db.query<{ action: string; count: number }>(
        `SELECT action, count(*)::int FROM (
         SELECT action, created_at FROM deposit_events
         WHERE merchant_id = $1 AND action IN ('reconciliation-allocated-automatic','reconciliation-allocated-manual','reconciliation-reversed')
         UNION ALL
         SELECT evidence->'allocationBeforeRollout'->>'action', (evidence->'allocationBeforeRollout'->>'occurredAt')::timestamptz
         FROM bank_receipt_revisions WHERE merchant_id = $1 AND revision = 1
           AND evidence->'allocationBeforeRollout'->>'action' IS NOT NULL
       ) activity WHERE ($2::date IS NULL OR created_at >= $2::date::timestamp AT TIME ZONE 'UTC')
         AND ($3::date IS NULL OR created_at < ($3::date + 1)::timestamp AT TIME ZONE 'UTC')
       GROUP BY action`,
        [merchant, filter.from ?? null, filter.through ?? null],
      ),
    ])
  const next = {
    cases: cases.rows.length > pageSize,
    deposits: deposits.rows.length > pageSize,
    transactions: receipts.rows.length > pageSize,
  }
  return {
    cases: cases.rows.slice(0, pageSize),
    deposits: deposits.rows.slice(0, pageSize),
    transactions: receipts.rows.slice(0, pageSize).map((receipt) => ({
      ...publicReceipt(receipt),
      receivingAccountId: receipt.bank_account_id ?? null,
    })),
    hasNext: Object.values(next).some(Boolean),
    next,
    stats: {
      statuses: statuses.rows,
      openExceptions: reasons.rows.reduce(
        (total, item) => total + item.total,
        0,
      ),
      exceptionReasons: reasons.rows
        .filter(({ count }) => count > 0)
        .map(({ reason, count }) => ({ reason, count })),
      unmatchedTransactions: unmatched.rows[0]?.count ?? 0,
      activity: activity.rows,
    },
  }
}
