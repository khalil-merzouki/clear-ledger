import { ConflictException, NotFoundException } from '@nestjs/common'
import type { IdentityQuery } from '../user-management/database'
import { forbidden } from '../user-management/identity-store'
import {
  defaultPolicy,
  type DepositPolicy,
  type DepositState,
  type ReceiptInput,
  type Scope,
} from './schemas'

export type ReconciliationStatus =
  | 'awaiting-funds'
  | 'evidence-unavailable'
  | 'unreconciled'
  | 'reconciled'
  | 'review-required'

export interface DepositRow {
  id: string
  merchant_id: string
  order_reference: string
  customer_reference: string
  trust: string | null
  amount_minor: string
  currency: ReceiptInput['currency']
  account_currency: ReceiptInput['currency']
  receiving_account_id: string
  iban: string
  bic: string
  account_label: string | null
  transfer_reference: string
  replaces_id: string | null
  state: DepositState
  version: number
  created_at: Date
  claim_due_at: Date | null
  failure_reason: string | null
  confirmation_kind: string | null
  reconciliation_status: ReconciliationStatus
}

export type Principal = { id: string; merchant_id: string; scopes: Scope[] }

export interface ReceiptRow {
  id: string
  merchant_id: string
  external_id: string
  reference: string
  iban: string
  amount_minor: string
  currency: ReceiptInput['currency']
  fee_minor: string | null
  fx_rate: string | null
  status: string
  fingerprint: string
  candidate_id: string | null
  allocated_id: string | null
  attempts: number
  received_at: Date
  bank_account_id?: string | null
  review_reason?: string | null
  bank_status: 'booked' | 'pending' | 'removed' | 'reversed' | 'unsupported'
  bank_direction: 'credit' | 'debit'
  bank_references: string[]
  bank_date: string | Date | null
  bank_timestamp: Date | null
  bank_authorized_at: Date | null
  reliable_identity: boolean
  evidence_revision: number
  allocated_revision: number | null
  provider_item_id: string | null
}

export const openStates = ['created', 'pre-confirmed', 'to-claim'] as const
export const isOpen = (state: DepositState) =>
  openStates.some((open) => open === state)

export function amount(value: string | number) {
  const minor = Number(value)
  return (minor / 100).toFixed(2)
}

export function publicDeposit(row: DepositRow) {
  return {
    id: row.id,
    orderReference: row.order_reference,
    customerReference: row.customer_reference,
    trust: row.trust,
    amount: amount(row.amount_minor),
    currency: row.currency,
    state: row.state,
    version: row.version,
    createdAt: row.created_at,
    claimDueAt: row.claim_due_at,
    replacesDepositId: row.replaces_id,
    failureReason: row.failure_reason,
    confirmationKind: row.confirmation_kind,
    reconciliationStatus: row.reconciliation_status,
    instructions: {
      receivingAccountId: row.receiving_account_id,
      accountCurrency: row.account_currency,
      iban: row.iban,
      bic: row.bic,
      label: row.account_label,
      currency: row.currency,
      amount: amount(row.amount_minor),
      reference: row.transfer_reference,
    },
  }
}

export function publicReceipt(row: ReceiptRow) {
  return {
    id: row.id,
    externalId: row.external_id,
    reference: row.reference,
    ibanLastFour: row.iban.slice(-4),
    amount: amount(row.amount_minor),
    currency: row.currency,
    receivedAt: row.received_at,
    status:
      row.status === 'pending' && row.attempts >= 5
        ? 'processing-error'
        : row.status,
    candidateId: row.candidate_id,
    allocatedDepositId: row.allocated_id,
    bankStatus: row.bank_status,
    direction: row.bank_direction,
    evidenceRevision: row.evidence_revision,
    reliableIdentity: row.reliable_identity,
    source: row.bank_account_id ? 'plaid-sandbox' : 'simulator',
    ...(row.review_reason ? { reviewReason: row.review_reason } : {}),
  }
}

export async function depositById(
  db: IdentityQuery,
  merchant: string,
  id: string,
  lock = false,
) {
  const result = await db.query<DepositRow>(
    `
    SELECT * FROM deposits WHERE merchant_id = $1 AND id = $2 ${lock ? 'FOR UPDATE' : ''}
  `,
    [merchant, id],
  )
  if (!result.rows[0]) throw new NotFoundException('Deposit unavailable')
  return result.rows[0]
}

export async function readPolicy(db: IdentityQuery, merchant: string) {
  const result = await db.query<{ policy: DepositPolicy }>(
    'SELECT policy FROM merchant_deposit_policies WHERE merchant_id = $1',
    [merchant],
  )
  return result.rows[0]?.policy ?? defaultPolicy
}

export async function logEvent(
  db: IdentityQuery,
  merchant: string,
  deposit: string | null,
  actor: string,
  action: string,
  detail?: string,
) {
  await db.query(
    `
    INSERT INTO deposit_events (merchant_id, deposit_id, actor, action, detail) VALUES ($1, $2, $3, $4, $5)
  `,
    [merchant, deposit, actor, action, detail ?? null],
  )
}

export async function principalLock(
  db: IdentityQuery,
  key: Principal,
  scope: Scope,
) {
  const result = await db.query(
    'SELECT 1 FROM merchant_api_keys WHERE id = $1 AND merchant_id = $2 AND revoked_at IS NULL AND $3 = ANY(scopes) FOR SHARE',
    [key.id, key.merchant_id, scope],
  )
  if (!result.rowCount) throw forbidden()
}

export async function transition(
  db: IdentityQuery,
  row: DepositRow,
  state: DepositState,
  actor: string,
  reason?: string,
  confirmation?: string,
) {
  const zone =
    state === 'pre-confirmed'
      ? (await readPolicy(db, row.merchant_id)).timezone
      : 'UTC'
  const result = await db.query<DepositRow>(
    `
    UPDATE deposits SET state = $3, version = version + 1, reconciliation_checked_at = NULL,
      failure_reason = CASE WHEN $3 IN ('failed', 'rejected') THEN $4 ELSE failure_reason END,
      confirmation_kind = $5,
      preconfirmed_at = CASE WHEN $3 = 'pre-confirmed' THEN now() ELSE preconfirmed_at END,
      claim_due_at = CASE WHEN $3 = 'pre-confirmed' THEN (
        SELECT (now() AT TIME ZONE $6 + candidate * interval '1 day') AT TIME ZONE $6
        FROM generate_series(1, 7) AS candidate
        WHERE extract(isodow FROM now() AT TIME ZONE $6 + candidate * interval '1 day') <= 5
        ORDER BY candidate OFFSET 2 LIMIT 1
      ) ELSE claim_due_at END
    WHERE merchant_id = $1 AND id = $2 AND version = $7 RETURNING *
  `,
    [
      row.merchant_id,
      row.id,
      state,
      reason ?? null,
      confirmation ?? null,
      zone,
      row.version,
    ],
  )
  if (!result.rows[0])
    throw new ConflictException('The deposit changed; reload its current state')
  await db.query('DELETE FROM deposit_review_leases WHERE deposit_id = $1', [
    row.id,
  ])
  await logEvent(db, row.merchant_id, row.id, actor, state, reason)
  return result.rows[0]
}

export function simulationEnabled(env = process.env) {
  return env.DEPOSIT_SIMULATION === 'true' && env.NODE_ENV !== 'production'
}
