import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import {
  DATABASE,
  transaction,
  type IdentityDatabase,
} from '../user-management/database'
import {
  checkGrant,
  operationKey,
  forbidden,
  lockSession,
  type Session,
} from '../user-management/identity-store'
import { digest } from '../user-management/security'
import type { DepositPolicy, ReceiptInput, SensitiveChange } from './schemas'
import {
  isOpen,
  logEvent,
  principalLock,
  publicReceipt,
  readPolicy,
  simulationEnabled,
  transition,
  type DepositRow,
  type Principal,
  type ReceiptRow,
} from './store'

export function classifyReceipt(
  deposit: DepositRow,
  receipt: ReceiptRow,
  policy: DepositPolicy,
) {
  if (receipt.review_reason) return 'mismatch'
  if (!isOpen(deposit.state)) return 'late'
  if (deposit.iban !== receipt.iban) return 'mismatch'
  if (
    receipt.bank_account_id &&
    deposit.receiving_account_id !== receipt.bank_account_id
  )
    return 'mismatch'
  const expected = BigInt(deposit.amount_minor)
  const received = BigInt(receipt.amount_minor)
  const fee = BigInt(receipt.fee_minor ?? 0)
  if (deposit.currency !== receipt.currency) {
    const allowed = policy.fx.some(
      ({ from, to }) => from === receipt.currency && to === deposit.currency,
    )
    if (!allowed || !receipt.fx_rate || fee > 0) return 'mismatch'
    const [whole, fraction = ''] = receipt.fx_rate.split('.')
    const divisor = 10n ** BigInt(fraction.length)
    const converted =
      (received * BigInt(whole + fraction) + divisor / 2n) / divisor
    return converted === expected ? 'fx' : 'mismatch'
  }
  if (received === expected) return 'exact'
  if (received > expected) return 'overpayment'
  const limit = BigInt(policy.fees[deposit.currency] ?? 0)
  if (
    fee > 0n &&
    fee <= limit &&
    received + fee === expected &&
    !receipt.fx_rate
  )
    return 'fee'
  return 'shortfall'
}

@Injectable()
export class ReconciliationService {
  constructor(@Inject(DATABASE) private readonly db: IdentityDatabase) {}

  async submit(
    actor: { key: Principal } | { session: Session },
    input: ReceiptInput,
  ) {
    if ('session' in actor && actor.session.is_demo) throw forbidden()
    if (!simulationEnabled()) throw forbidden()
    return transaction(this.db, async (db) => {
      let merchant: string
      let author: string
      if ('key' in actor) {
        await principalLock(db, actor.key, 'simulation:receipt')
        merchant = actor.key.merchant_id
        author = `simulator:${actor.key.id}`
      } else {
        const user = await lockSession(db, actor.session)
        if (user.is_demo) throw forbidden()
        if (user.role === 'agent') throw forbidden()
        merchant = user.merchant_id
        author = user.email
      }
      const fingerprint = digest(JSON.stringify(input))
      const inserted = await db.query<ReceiptRow>(
        `
        INSERT INTO bank_receipts (merchant_id, external_id, fingerprint, reference, iban, amount_minor,
          currency, fee_minor, fx_rate, received_at, status, actor)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending',$11)
        ON CONFLICT (merchant_id, external_id) DO NOTHING RETURNING *
      `,
        [
          merchant,
          input.externalId,
          fingerprint,
          input.reference,
          input.iban,
          input.amount,
          input.currency,
          input.documentedFee ?? null,
          input.executedRate ?? null,
          input.receivedAt,
          author,
        ],
      )
      if (inserted.rows[0]) {
        await logEvent(
          db,
          merchant,
          null,
          author,
          'receipt-imported',
          inserted.rows[0].id,
        )
        return publicReceipt(inserted.rows[0])
      }
      const existing = await db.query<ReceiptRow>(
        'SELECT * FROM bank_receipts WHERE merchant_id = $1 AND external_id = $2',
        [merchant, input.externalId],
      )
      if (existing.rows[0].fingerprint !== fingerprint)
        throw new ConflictException(
          'Receipt ID already used with different data',
        )
      return publicReceipt(existing.rows[0])
    })
  }

  async list(session: Session, page: number) {
    const result = await this.db.query<ReceiptRow>(
      `
      SELECT * FROM bank_receipts WHERE merchant_id = $1 ORDER BY created_at DESC, id LIMIT 26 OFFSET $2
    `,
      [session.merchant_id, (page - 1) * 25],
    )
    return {
      items: result.rows.slice(0, 25).map(publicReceipt),
      hasNext: result.rows.length > 25,
      simulationEnabled: simulationEnabled(),
    }
  }

  async dismiss(
    session: Session,
    change: Extract<SensitiveChange, { action: 'dismiss-unmatched' }>,
    grant: string,
  ) {
    return transaction(this.db, async (db) => {
      const actor = await lockSession(db, session)
      if (actor.is_demo) throw forbidden()
      if (actor.role === 'agent') throw forbidden()
      await checkGrant(
        db,
        grant,
        actor,
        operationKey({ kind: 'deposit-sensitive', change }),
      )
      const result = await db.query<ReceiptRow>(
        `
        UPDATE bank_receipts SET status = 'resolved' WHERE merchant_id = $1 AND id = $2 AND status = 'unmatched'
        RETURNING *
      `,
        [actor.merchant_id, change.receiptId],
      )
      if (!result.rows[0])
        throw new ConflictException('This receipt is no longer unmatched')
      await logEvent(
        db,
        actor.merchant_id,
        null,
        actor.email,
        'receipt-dismissed',
        `${change.receiptId}: ${change.reason}`,
      )
      return publicReceipt(result.rows[0])
    })
  }

  async requeue(session: Session, id: string) {
    return transaction(this.db, async (db) => {
      const actor = await lockSession(db, session)
      if (actor.is_demo) throw forbidden()
      if (actor.role === 'agent') throw forbidden()
      const changed = await db.query(
        `
        UPDATE bank_receipts SET status = 'pending', attempts = 0, next_attempt_at = now()
        WHERE merchant_id = $1 AND id = $2 AND (status = 'unmatched' OR (status = 'pending' AND attempts >= 5))
      `,
        [actor.merchant_id, id],
      )
      if (!changed.rowCount)
        throw new NotFoundException('Receipt unavailable for retry')
      await logEvent(
        db,
        actor.merchant_id,
        null,
        actor.email,
        'receipt-requeued',
        id,
      )
      return { queued: true }
    })
  }

  async process(id: string) {
    return transaction(this.db, async (db) => {
      const result = await db.query<ReceiptRow>(
        "SELECT * FROM bank_receipts WHERE id = $1 AND status = 'pending' FOR UPDATE",
        [id],
      )
      const receipt = result.rows[0]
      if (!receipt) return
      const deposits = await db.query<DepositRow>(
        'SELECT * FROM deposits WHERE merchant_id = $1 AND transfer_reference = $2 FOR UPDATE',
        [receipt.merchant_id, receipt.reference],
      )
      const row = deposits.rows[0]
      if (!row) {
        await db.query(
          "UPDATE bank_receipts SET status = 'unmatched' WHERE id = $1",
          [id],
        )
        await logEvent(
          db,
          receipt.merchant_id,
          null,
          'reconciliation',
          'receipt-unmatched',
          id,
        )
        return
      }
      const match = classifyReceipt(
        row,
        receipt,
        await readPolicy(db, row.merchant_id),
      )
      if (match === 'exact' || match === 'fee' || match === 'fx') {
        await db.query(
          "UPDATE bank_receipts SET status = 'matched', candidate_id = $2, allocated_id = $2 WHERE id = $1",
          [receipt.id, row.id],
        )
        await transition(
          db,
          row,
          'confirmed',
          'reconciliation',
          `${match} receipt ${receipt.external_id}`,
          match,
        )
        return
      }
      await db.query(
        'UPDATE bank_receipts SET status = $3, candidate_id = $2 WHERE id = $1',
        [receipt.id, row.id, match],
      )
      await logEvent(
        db,
        row.merchant_id,
        row.id,
        'reconciliation',
        `receipt-${match}`,
        receipt.external_id,
      )
    })
  }

  async claims() {
    return transaction(this.db, async (db) => {
      const candidates = await db.query<DepositRow>(`
        SELECT * FROM deposits WHERE state = 'pre-confirmed' AND claim_due_at <= now()
        ORDER BY claim_due_at LIMIT 100 FOR UPDATE SKIP LOCKED
      `)
      for (const row of candidates.rows)
        await transition(
          db,
          row,
          'to-claim',
          'claim-scheduler',
          'Three business days elapsed',
        )
    })
  }
}
