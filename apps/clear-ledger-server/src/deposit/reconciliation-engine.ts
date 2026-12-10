import { digest } from '../user-management/security'
import type { IdentityQuery } from '../user-management/database'
import type { DepositPolicy } from './schemas'
import { classifyReceipt } from './reconciliation-rules'
import {
  isOpen,
  logEvent,
  readPolicy,
  transition,
  type DepositRow,
  type ReceiptRow,
  type ReconciliationStatus,
} from './store'

export async function lockReconciliation(db: IdentityQuery, merchant: string) {
  await db.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('reconciliation:' || $1, 0))",
    [merchant],
  )
}

export function receiptEvidence(receipt: ReceiptRow) {
  return {
    id: receipt.id,
    revision: receipt.evidence_revision,
    receivingAccountId: receipt.bank_account_id ?? null,
    amountMinor: receipt.amount_minor,
    currency: receipt.currency,
    references: receipt.bank_references,
    bookingDate: receipt.bank_date,
    bookingTime:
      receipt.bank_timestamp ??
      (receipt.bank_account_id ? null : receipt.received_at),
    authorizedTime: receipt.bank_authorized_at,
    direction: receipt.bank_direction,
    bookingStatus: receipt.bank_status,
    reliableIdentity: receipt.reliable_identity,
    allocatedDepositId: receipt.allocated_id,
    feeMinor: receipt.fee_minor,
    executedRate: receipt.fx_rate,
    reviewReason: receipt.review_reason ?? null,
  }
}

export async function recordReceiptRevision(
  db: IdentityQuery,
  receipt: ReceiptRow,
) {
  await db.query(
    `INSERT INTO bank_receipt_revisions (merchant_id, receipt_id, revision, evidence)
       VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
    [
      receipt.merchant_id,
      receipt.id,
      receipt.evidence_revision,
      JSON.stringify({
        ...receiptEvidence(receipt),
        reportedReference: receipt.reference,
      }),
    ],
  )
}

export type ExceptionEvidence = {
  reasons: string[]
  deposit: {
    id: string
    reference: string
    amountMinor: string
    currency: string
    receivingAccountId: string
    createdAt: Date
    deadline: Date
    closed: boolean
  } | null
  transactions: ReturnType<typeof receiptEvidence>[]
  policy: Pick<DepositPolicy, 'fees' | 'fx' | 'timezone'> | null
}

type ExceptionSubject = { depositId: string } | { receiptId: string }

export async function recordException(
  db: IdentityQuery,
  merchant: string,
  subject: ExceptionSubject,
  evidence: ExceptionEvidence,
) {
  const deposit = 'depositId' in subject
  const column = deposit ? 'deposit_id' : 'receipt_id'
  const id = deposit ? subject.depositId : subject.receiptId
  if (!evidence.reasons.length) {
    const changed = await db.query(
      `UPDATE reconciliation_exceptions SET resolved_at = now(), updated_at = now()
       WHERE merchant_id = $1 AND ${column} = $2 AND resolved_at IS NULL`,
      [merchant, id],
    )
    if (changed.rowCount)
      await logEvent(
        db,
        merchant,
        deposit ? id : null,
        'reconciliation',
        'reconciliation-exception-resolved',
        id,
      )
    return
  }
  const contents = JSON.stringify(evidence)
  const version = digest(contents)
  const result = await db.query<{ id: string }>(
    `INSERT INTO reconciliation_exceptions (merchant_id, ${column}, reasons, evidence, evidence_version)
       VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (${column}) DO UPDATE SET reasons = excluded.reasons, evidence = excluded.evidence,
       evidence_version = excluded.evidence_version, resolved_at = NULL, updated_at = now()
     WHERE reconciliation_exceptions.resolved_at IS NOT NULL
       OR reconciliation_exceptions.evidence_version <> excluded.evidence_version
     RETURNING id`,
    [merchant, id, evidence.reasons, contents, version],
  )
  const exception = result.rows[0]
  if (!exception) return
  await db.query(
    `INSERT INTO reconciliation_investigations (merchant_id, exception_id, evidence_version, evidence)
     VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
    [merchant, exception.id, version, contents],
  )
  await logEvent(
    db,
    merchant,
    deposit ? id : null,
    'reconciliation',
    'reconciliation-exception',
    evidence.reasons.join(', '),
  )
}

export async function allocateReceipt(
  db: IdentityQuery,
  deposit: DepositRow,
  receipt: ReceiptRow,
  actor: string,
  mode: 'automatic' | 'manual',
  reason: string,
) {
  await db.query(
    `UPDATE bank_receipts SET allocated_id = $2, candidate_id = $2, allocated_revision = evidence_revision,
       status = 'matched' WHERE id = $1 AND merchant_id = $3`,
    [receipt.id, deposit.id, deposit.merchant_id],
  )
  await logEvent(
    db,
    deposit.merchant_id,
    deposit.id,
    actor,
    'reconciliation-allocated-' + mode,
    JSON.stringify({
      receiptId: receipt.id,
      revision: receipt.evidence_revision,
      reason,
    }),
  )
}

function dateOnly(value: string | Date | null) {
  return value instanceof Date ? value.toISOString().slice(0, 10) : value
}

function nearReference(observed: string, expected: string) {
  if (observed === expected || Math.abs(observed.length - expected.length) > 1)
    return false
  let mismatch = 0
  while (
    mismatch < Math.min(observed.length, expected.length) &&
    observed[mismatch] === expected[mismatch]
  )
    mismatch++
  if (observed.length > expected.length)
    return observed.slice(mismatch + 1) === expected.slice(mismatch)
  if (observed.length < expected.length)
    return observed.slice(mismatch) === expected.slice(mismatch + 1)
  return (
    observed.slice(mismatch + 1) === expected.slice(mismatch + 1) ||
    (observed[mismatch] === expected[mismatch + 1] &&
      observed[mismatch + 1] === expected[mismatch] &&
      observed.slice(mismatch + 2) === expected.slice(mismatch + 2))
  )
}

function bookedBeforeDeposit(
  receipt: ReceiptRow,
  deposit: DepositRow,
  createdDay: string,
) {
  const time =
    receipt.bank_timestamp ??
    (receipt.bank_account_id ? null : receipt.received_at)
  const day = dateOnly(receipt.bank_date)
  return (
    (time ? time < deposit.created_at : Boolean(day && day < createdDay)) ||
    Boolean(
      receipt.bank_authorized_at &&
      receipt.bank_timestamp &&
      receipt.bank_authorized_at > receipt.bank_timestamp,
    )
  )
}

type Candidate = ReceiptRow & {
  blocked: boolean
  plausible_deposits: string[]
  known_references: string[]
  feed_ready: boolean
}

export async function evaluateDeposit(
  db: IdentityQuery,
  merchant: string,
  depositId: string,
) {
  const policy = await readPolicy(db, merchant)
  const {
    rows: [deposit],
  } = await db.query<
    DepositRow & {
      created_day: string
      deadline: Date
      deadline_day: string
      covered: boolean
      overdue_covered: boolean
    }
  >(
    `SELECT d.*, to_char(d.created_at AT TIME ZONE $3, 'YYYY-MM-DD') AS created_day,
       deadline.time AS deadline, to_char(deadline.time AT TIME ZONE $3, 'YYYY-MM-DD') AS deadline_day,
       coalesce(coverage.ready, false) AS covered,
       coalesce(coverage.ready AND b.last_sync_at >= deadline.time, false) AS overdue_covered
     FROM deposits d
     CROSS JOIN LATERAL (SELECT coalesce(d.claim_due_at, (
       SELECT (d.created_at AT TIME ZONE $3 + n * interval '1 day') AT TIME ZONE $3
       FROM generate_series(1,7) n
       WHERE extract(isodow FROM d.created_at AT TIME ZONE $3 + n * interval '1 day') <= 5
       ORDER BY n OFFSET 2 LIMIT 1)) AS time) deadline
     LEFT JOIN bank_connections b ON b.account_id = d.receiving_account_id AND b.merchant_id = d.merchant_id
     CROSS JOIN LATERAL (SELECT b.status = 'connected' AND b.history_ready
       AND b.history_from <= (d.created_at AT TIME ZONE 'UTC')::date
       AND b.last_sync_at >= now() - interval '12 hours'
       AND b.failures = 0 AS ready) coverage
     WHERE d.merchant_id = $1 AND d.id = $2 FOR UPDATE OF d`,
    [merchant, depositId, policy.timezone],
  )
  if (!deposit) return

  const { rows: candidates } = await db.query<Candidate>(
    `SELECT r.*, r.bank_date::text AS bank_date,
       NOT EXISTS (SELECT 1 FROM bank_connections feed WHERE feed.account_id = r.bank_account_id
         AND feed.initial_sync AND NOT feed.history_ready AND feed.status = 'connected') AS feed_ready,
       EXISTS (SELECT 1 FROM reconciliation_reversed_pairs p WHERE p.deposit_id = $2 AND p.receipt_id = r.id) AS blocked,
       ARRAY(SELECT known.transfer_reference FROM deposits known WHERE known.merchant_id = r.merchant_id
         AND known.transfer_reference = ANY(r.bank_references) ORDER BY known.id) AS known_references,
       ARRAY(SELECT other.transfer_reference FROM deposits other
         WHERE other.merchant_id = r.merchant_id AND other.iban = r.iban AND other.currency = r.currency
           AND (r.bank_account_id IS NULL OR other.receiving_account_id = r.bank_account_id)
           AND other.amount_minor = r.amount_minor AND other.state NOT IN ('failed','rejected')
           AND (other.created_at AT TIME ZONE $7)::date <= r.bank_date
           AND (other.claim_due_at IS NULL OR (other.claim_due_at AT TIME ZONE $7)::date >= r.bank_date)
         ORDER BY other.id) AS plausible_deposits
     FROM bank_receipts r WHERE r.merchant_id = $1 AND
       (r.allocated_id = $2 OR (r.status <> 'resolved' AND r.bank_status NOT IN ('removed','reversed') AND
        (r.bank_references @> ARRAY[$3]::text[] OR r.reference = $3 OR
         (r.iban = $4 AND r.currency = $5 AND r.amount_minor = $6 AND r.bank_date >= $8::date))))
     ORDER BY r.id`,
    [
      merchant,
      deposit.id,
      deposit.transfer_reference,
      deposit.iban,
      deposit.currency,
      deposit.amount_minor,
      policy.timezone,
      deposit.created_day,
    ],
  )
  const closed = deposit.state === 'failed' || deposit.state === 'rejected'
  const allocated = candidates.find((r) => r.allocated_id === deposit.id)
  const reasons = new Set<string>()
  const relevant: Candidate[] = []
  const matches: { receipt: Candidate; kind: 'exact' | 'fee' | 'fx' }[] = []
  for (const receipt of candidates) {
    if (receipt === allocated) {
      relevant.push(receipt)
      if (receipt.bank_status === 'removed') reasons.add('transaction-removed')
      else if (receipt.bank_status === 'reversed')
        reasons.add('transaction-reversed')
      else if (
        receipt.review_reason ||
        receipt.evidence_revision !== receipt.allocated_revision
      )
        reasons.add('transaction-corrected')
      continue
    }
    const exactReference =
      receipt.reference === deposit.transfer_reference ||
      receipt.bank_references.includes(deposit.transfer_reference)
    const plausibleTypo =
      !exactReference &&
      receipt.known_references.length === 0 &&
      !closed &&
      receipt.bank_status === 'booked' &&
      receipt.bank_direction === 'credit' &&
      (dateOnly(receipt.bank_date) ?? '') <= deposit.deadline_day &&
      receipt.plausible_deposits.filter((reference) =>
        receipt.bank_references.some((value) =>
          nearReference(value, reference),
        ),
      ).length === 1 &&
      receipt.bank_references.some((value) =>
        nearReference(value, deposit.transfer_reference),
      )
    if (receipt.blocked) {
      if (!allocated && (exactReference || plausibleTypo)) {
        relevant.push(receipt)
      }
      continue
    }
    if (!exactReference && !plausibleTypo) {
      if (
        deposit.overdue_covered &&
        !closed &&
        receipt.bank_direction === 'credit' &&
        (receipt.bank_status === 'booked' ||
          receipt.bank_status === 'pending') &&
        !receipt.bank_references.length &&
        (dateOnly(receipt.bank_date) ?? '') <= deposit.deadline_day
      )
        relevant.push(receipt)
      continue
    }
    if (receipt.bank_status === 'pending') {
      if (deposit.overdue_covered && !closed) {
        relevant.push(receipt)
        reasons.add('funds-pending')
      }
      continue
    }
    if (receipt.bank_direction !== 'credit') continue
    relevant.push(receipt)
    let status: 'matched' | 'late' | 'shortfall' | 'overpayment' | 'mismatch' =
      'mismatch'
    if (closed) {
      reasons.add('late-payment')
      status = 'late'
    } else if (receipt.allocated_id)
      reasons.add('transaction-already-allocated')
    else if (
      !receipt.reliable_identity ||
      receipt.bank_status !== 'booked' ||
      receipt.review_reason
    )
      reasons.add('transaction-identity-or-evidence')
    else if (receipt.known_references.length > 1)
      reasons.add('ambiguous-reference')
    else if (plausibleTypo) reasons.add('reference-discrepancy')
    else if (bookedBeforeDeposit(receipt, deposit, deposit.created_day))
      reasons.add('booking-time-discrepancy')
    else {
      if (!receipt.feed_ready) continue
      const match = classifyReceipt(deposit, receipt, policy)
      if (match === 'exact' || match === 'fee' || match === 'fx') {
        matches.push({ receipt, kind: match })
        continue
      }
      status = match
      if (
        deposit.iban !== receipt.iban ||
        (receipt.bank_account_id &&
          receipt.bank_account_id !== deposit.receiving_account_id)
      ) {
        reasons.add('account-discrepancy')
      } else if (receipt.currency !== deposit.currency)
        reasons.add('currency-discrepancy')
      else reasons.add('amount-discrepancy')
    }
    if (!receipt.allocated_id)
      await db.query(
        `UPDATE bank_receipts SET status = $2,
        candidate_id = CASE WHEN $4 THEN $3 ELSE candidate_id END
        WHERE id = $1 AND (status IS DISTINCT FROM $2 OR candidate_id IS DISTINCT FROM $3)`,
        [receipt.id, status, deposit.id, receipt.known_references.length <= 1],
      )
  }

  if (matches.length > 1 || (allocated && matches.length))
    reasons.add(allocated ? 'competing-credit' : 'ambiguous-match')

  if (matches.length > 1 || allocated)
    for (const { receipt } of matches)
      await db.query(
        "UPDATE bank_receipts SET status = 'mismatch', candidate_id = $2 WHERE id = $1",
        [receipt.id, deposit.id],
      )

  let funded = Boolean(allocated)
  if (
    !funded &&
    matches.length === 1 &&
    !reasons.has('ambiguous-reference') &&
    !reasons.has('transaction-identity-or-evidence')
  ) {
    const { receipt, kind } = matches[0]
    await allocateReceipt(
      db,
      deposit,
      receipt,
      'reconciliation',
      'automatic',
      kind,
    )
    funded = true
    if (isOpen(deposit.state))
      await transition(
        db,
        deposit,
        'confirmed',
        'reconciliation',
        `${kind} receipt ${receipt.external_id}`,
        kind,
      )
    if (reasons.has('funds-pending')) reasons.delete('funds-pending')
  }

  if (!funded && !closed && deposit.overdue_covered && !reasons.size)
    reasons.add('funds-missing')
  if (!funded && !closed && relevant.some((r) => r.blocked))
    reasons.add('allocation-reversed')
  if (!funded && !closed && !deposit.overdue_covered && !reasons.size) {
    // Loss of coverage cannot resolve a case already established by a completed bank sync.
    const undecided = await db.query(
      `SELECT 1 FROM reconciliation_exceptions WHERE deposit_id = $1 AND resolved_at IS NULL
       AND reasons && ARRAY['funds-missing','funds-pending']::text[]`,
      [deposit.id],
    )
    if (undecided.rowCount) {
      await db.query(
        "UPDATE deposits SET reconciliation_status = 'review-required', reconciliation_checked_at = now() WHERE id = $1",
        [deposit.id],
      )
      return
    }
  }
  const status: ReconciliationStatus = reasons.size
    ? 'review-required'
    : funded
      ? 'reconciled'
      : closed
        ? 'unreconciled'
        : deposit.covered
          ? 'awaiting-funds'
          : 'evidence-unavailable'
  await db.query(
    'UPDATE deposits SET reconciliation_status = $2, reconciliation_checked_at = now() WHERE id = $1',
    [deposit.id, status],
  )
  await recordException(
    db,
    merchant,
    { depositId },
    {
      reasons: [...reasons].sort(
        (a, b) => priority(a) - priority(b) || a.localeCompare(b),
      ),
      deposit: {
        id: deposit.id,
        reference: deposit.transfer_reference,
        amountMinor: deposit.amount_minor,
        currency: deposit.currency,
        receivingAccountId: deposit.receiving_account_id,
        createdAt: deposit.created_at,
        deadline: deposit.deadline,
        closed,
      },
      transactions: relevant.map(receiptEvidence),
      policy: {
        fees: { [deposit.currency]: policy.fees[deposit.currency] },
        fx: policy.fx.filter((pair) => pair.to === deposit.currency),
        timezone: policy.timezone,
      },
    },
  )
}

const primaryReasons = [
  'transaction-removed',
  'transaction-reversed',
  'transaction-corrected',
  'allocation-reversed',
  'transaction-already-allocated',
  'competing-credit',
  'ambiguous-match',
  'ambiguous-reference',
  'late-payment',
]

function priority(reason: string) {
  const index = primaryReasons.indexOf(reason)
  return index < 0 ? primaryReasons.length : index
}
