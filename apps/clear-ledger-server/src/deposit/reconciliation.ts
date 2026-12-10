import {
  reconciliationException,
  reconciliationOverview,
} from './reconciliation-read'
import { reconciliationOperatorChange } from './reconciliation-operator'
import { requestReconciliationInvestigation } from './reconciliation-investigations'
import {
  evaluateDeposit,
  lockReconciliation,
  recordReceiptRevision,
  recordException,
  receiptEvidence,
} from './reconciliation-engine'
export { classifyReceipt } from './reconciliation-rules'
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
import type {
  ReceiptInput,
  ReconciliationChange,
  ReconciliationFilter,
  SensitiveChange,
} from './schemas'
import {
  logEvent,
  principalLock,
  publicReceipt,
  simulationEnabled,
  transition,
  type DepositRow,
  type Principal,
  type ReceiptRow,
} from './store'

@Injectable()
export class ReconciliationService {
  constructor(@Inject(DATABASE) private readonly db: IdentityDatabase) {}

  overview(session: Session, filter: ReconciliationFilter) {
    return reconciliationOverview(this.db, session.merchant_id, filter)
  }

  exception(session: Session, id: string, page = 1) {
    return reconciliationException(this.db, session, id, page)
  }

  investigate(session: Session, id: string) {
    return requestReconciliationInvestigation(this.db, session, id)
  }

  applyOperatorChange(
    session: Session,
    change: ReconciliationChange,
    grant: string,
  ) {
    return reconciliationOperatorChange(this.db, session, change, grant)
  }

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
      await lockReconciliation(db, merchant)
      const fingerprint = digest(JSON.stringify(input))
      const inserted = await db.query<ReceiptRow>(
        `
        INSERT INTO bank_receipts (merchant_id, external_id, fingerprint, reference, iban, amount_minor,
          currency, fee_minor, fx_rate, received_at, status, actor, bank_references)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending',$11,ARRAY[$4]::text[])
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
        await recordReceiptRevision(db, inserted.rows[0])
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
      await lockReconciliation(db, actor.merchant_id)
      await checkGrant(
        db,
        grant,
        actor,
        operationKey({ kind: 'deposit-sensitive', change }),
      )
      const result = await db.query<ReceiptRow>(
        `
        UPDATE bank_receipts r SET status = 'resolved' WHERE merchant_id = $1 AND id = $2 AND allocated_id IS NULL
          AND (status = 'unmatched' OR (status = 'mismatch' AND EXISTS (
            SELECT 1 FROM reconciliation_exceptions e WHERE e.receipt_id = r.id AND e.resolved_at IS NULL
          )))
        RETURNING r.*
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
      await recordException(
        db,
        actor.merchant_id,
        { receiptId: change.receiptId },
        {
          reasons: [],
          deposit: null,
          transactions: [receiptEvidence(result.rows[0])],
          policy: null,
        },
      )
      const affected = await db.query<{ id: string }>(
        'SELECT id FROM deposits WHERE merchant_id = $1 AND (id = $2 OR transfer_reference = ANY($3::text[]))',
        [
          actor.merchant_id,
          result.rows[0].candidate_id,
          result.rows[0].bank_references,
        ],
      )
      for (const { id } of affected.rows)
        await evaluateDeposit(db, actor.merchant_id, id)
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
      const probe = await db.query<{ merchant_id: string }>(
        'SELECT merchant_id FROM bank_receipts WHERE id = $1 AND status = $2',
        [id, 'pending'],
      )
      if (!probe.rows[0]) return
      const merchant = probe.rows[0].merchant_id
      await lockReconciliation(db, merchant)
      const {
        rows: [receipt],
      } = await db.query<ReceiptRow>(
        "SELECT * FROM bank_receipts WHERE id = $1 AND status = 'pending' FOR UPDATE",
        [id],
      )
      if (!receipt) return
      const deposits = await db.query<{ id: string }>(
        'SELECT id FROM deposits WHERE merchant_id = $1 AND transfer_reference = $2',
        [merchant, receipt.reference],
      )
      for (const deposit of deposits.rows)
        await evaluateDeposit(db, merchant, deposit.id)
      await db.query(
        "UPDATE bank_receipts SET status = 'unmatched' WHERE id = $1 AND status = 'pending'",
        [id],
      )
      if (!deposits.rowCount)
        await logEvent(
          db,
          merchant,
          null,
          'reconciliation',
          'receipt-unmatched',
          id,
        )
    })
  }

  async checkDeposits() {
    const due = await this.db.query<{ id: string; merchant_id: string }>(
      `SELECT id, merchant_id FROM deposits d
       WHERE (reconciliation_checked_at IS NULL OR reconciliation_checked_at <= now() - interval '1 minute')
          AND (state NOT IN ('failed','rejected') OR reconciliation_status NOT IN ('unreconciled','reconciled')
            OR EXISTS (SELECT 1 FROM bank_receipts r WHERE r.candidate_id = d.id AND r.status NOT IN ('matched','resolved')))
       ORDER BY reconciliation_checked_at NULLS FIRST, id LIMIT 100`,
    )
    for (const deposit of due.rows)
      await transaction(this.db, async (db) => {
        await lockReconciliation(db, deposit.merchant_id)
        await evaluateDeposit(db, deposit.merchant_id, deposit.id)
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
