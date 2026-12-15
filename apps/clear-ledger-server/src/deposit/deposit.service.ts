import {
  allocateReceipt,
  evaluateDeposit,
  lockReconciliation,
} from './reconciliation-engine'
import { reconciliationForDeposit } from './reconciliation-read'
import { randomBytes } from 'node:crypto'
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { resolveReceivingAccount } from '../merchant-configuration/configuration.service'
import {
  DATABASE,
  transaction,
  type IdentityDatabase,
  type IdentityQuery,
} from '../user-management/database'
import {
  checkGrant,
  forbidden,
  lockSession,
  operationKey,
  type Session,
} from '../user-management/identity-store'
import { digest, token } from '../user-management/security'
import {
  depositById,
  isOpen,
  logEvent,
  principalLock,
  publicDeposit,
  publicReceipt,
  transition,
  type DepositRow,
  type Principal,
  type ReceiptRow,
} from './store'
import type {
  DepositFilter,
  DepositInput,
  SensitiveChange,
  leaseRequest,
  reviewDecision,
} from './schemas'
import type { z } from 'zod'

@Injectable()
export class DepositService {
  constructor(@Inject(DATABASE) private readonly db: IdentityDatabase) {}

  async create(key: Principal, requestKey: string, data: DepositInput) {
    return transaction(this.db, async (db) => {
      const merchant = key.merchant_id
      // Serialize merchant creates and configuration writes so the selected instructions are current at commit.
      await db.query('SELECT id FROM merchants WHERE id = $1 FOR UPDATE', [
        merchant,
      ])
      await principalLock(db, key, 'deposit:create')
      const keyHash = digest(requestKey)
      const payloadHash = digest(JSON.stringify(data))
      const previous = await db.query<{
        deposit_id: string
        payload_digest: string
      }>(
        `
        SELECT deposit_id, payload_digest FROM deposit_requests WHERE merchant_id = $1 AND key_digest = $2
      `,
        [merchant, keyHash],
      )
      if (previous.rows[0]) {
        if (previous.rows[0].payload_digest !== payloadHash)
          throw new ConflictException(
            'Idempotency key already used with different data',
          )
        return {
          replay: true,
          deposit: publicDeposit(
            await depositById(db, merchant, previous.rows[0].deposit_id),
          ),
        }
      }
      if (data.replacesDepositId) {
        const prior = await depositById(
          db,
          merchant,
          data.replacesDepositId,
          true,
        )
        if (
          prior.state !== 'failed' ||
          prior.order_reference !== data.orderReference ||
          prior.customer_reference !== data.customerReference
        )
          throw new ConflictException(
            'A replacement must match the failed deposit’s order and customer references',
          )
      }
      const account = await resolveReceivingAccount(db, merchant, data.currency)
      if (!account)
        throw new ConflictException(
          'Set up a current EUR receiving account before creating deposits',
        )
      const created = await db.query<DepositRow>(
        `
        INSERT INTO deposits (merchant_id, order_reference, customer_reference, trust, amount_minor, currency,
          receiving_account_id, iban, bic, account_label, account_currency, transfer_reference, replaces_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT DO NOTHING RETURNING *
      `,
        [
          merchant,
          data.orderReference,
          data.customerReference,
          data.trust,
          data.amount,
          data.currency,
          account.id,
          account.iban,
          account.bic,
          account.label,
          account.currency,
          'CL' + randomBytes(12).toString('hex').toUpperCase(),
          data.replacesDepositId ?? null,
        ],
      )
      const row = created.rows[0]
      if (!row)
        throw new ConflictException(
          'Order already exists or the earlier deposit already has a replacement',
        )
      await db.query(
        'INSERT INTO deposit_requests (merchant_id,key_digest,payload_digest,deposit_id) VALUES ($1,$2,$3,$4)',
        [merchant, keyHash, payloadHash, row.id],
      )
      await logEvent(
        db,
        merchant,
        row.id,
        `api:${key.id}`,
        data.replacesDepositId ? 'replacement-created' : 'created',
        data.replacesDepositId,
      )
      return { replay: false, deposit: publicDeposit(row) }
    })
  }

  async read(merchant: string, id: string) {
    return publicDeposit(await depositById(this.db, merchant, id))
  }

  async list(merchant: string, filters: DepositFilter, operator: boolean) {
    const params: unknown[] = [merchant]
    const where = ['d.merchant_id = $1']
    const condition = (value: unknown, term: string) => {
      if (value === undefined) return
      params.push(value)
      where.push(term.replace('?', '$' + params.length))
    }
    condition(
      filters.reference &&
        '%' + filters.reference.replace(/[\\%_]/g, '\\$&') + '%',
      "concat_ws(' ', d.transfer_reference, d.id, d.order_reference, d.customer_reference) ILIKE ?",
    )
    condition(filters.customerReference, 'd.customer_reference = ?')
    condition(filters.orderReference, 'd.order_reference = ?')
    condition(filters.currency, 'd.currency = ?')
    condition(filters.status, 'd.state = ?')
    condition(
      filters.from,
      "d.created_at >= (?::date::timestamp AT TIME ZONE 'UTC')",
    )
    condition(
      filters.through,
      "d.created_at < ((?::date + 1)::timestamp AT TIME ZONE 'UTC')",
    )
    condition(filters.minAmount, 'd.amount_minor >= ?')
    condition(filters.maxAmount, 'd.amount_minor <= ?')
    if (operator && filters.queue === 'claims')
      where.push("d.state = 'to-claim'")
    if (operator && filters.queue === 'waiting')
      where.push("d.state = 'pre-confirmed'")
    if (operator && filters.queue === 'review')
      where.push(
        "d.state = 'created' AND EXISTS (SELECT 1 FROM deposit_proofs p WHERE p.deposit_id = d.id AND p.status IN ('clean','assessed','assessment-error'))",
      )
    const reviewCondition =
      "EXISTS (SELECT 1 FROM deposit_proofs p WHERE p.deposit_id = d.id AND p.status IN ('clean','assessed','assessment-error'))"
    const order = {
      createdAt: 'd.created_at',
      amount: 'd.amount_minor',
      state: 'd.state',
      id: 'd.id',
      customer: 'd.customer_reference',
      account: 'd.account_label',
    }[filters.sort]
    const counts = operator
      ? await this.db.query<{
          all: number
          review: number
          waiting: number
          claims: number
        }>(
          `
      SELECT count(*)::int AS "all", count(*) FILTER (WHERE d.state = 'created' AND ${reviewCondition})::int AS review,
        count(*) FILTER (WHERE state = 'pre-confirmed')::int AS waiting, count(*) FILTER (WHERE state = 'to-claim')::int AS claims
      FROM deposits d WHERE merchant_id = $1
    `,
          [merchant],
        )
      : undefined
    params.push(filters.limit + 1, (filters.page - 1) * filters.limit)
    const result = await this.db.query<
      DepositRow & {
        review_ready: boolean
        total: number
        last_updated_at: Date
        last_updated_by: string
      }
    >(
      `
      SELECT d.*, ${reviewCondition} AS review_ready, count(*) OVER ()::int AS total,
        COALESCE(latest_event.created_at, d.created_at) AS last_updated_at,
        COALESCE(latest_event.actor, 'System') AS last_updated_by
      FROM deposits d
      LEFT JOIN LATERAL (
        SELECT e.actor, e.created_at
        FROM deposit_events e
        WHERE e.merchant_id = d.merchant_id AND e.deposit_id = d.id
        ORDER BY e.id DESC LIMIT 1
      ) latest_event ON true
      WHERE ${where.join(' AND ')} ORDER BY ${order} ${filters.direction === 'asc' ? 'ASC' : 'DESC'}, d.id
      LIMIT $${params.length - 1} OFFSET $${params.length}
    `,
      params,
    )
    const rows = result.rows.slice(0, filters.limit)
    return {
      items: rows.map((row) => ({
        ...publicDeposit(row),
        ...(operator
          ? {
              reviewReady: row.review_ready,
              lastUpdatedAt: row.last_updated_at,
              lastUpdatedBy: row.last_updated_by,
            }
          : {}),
      })),
      hasNext: result.rows.length > filters.limit,
      total: rows[0]?.total ?? 0,
      ...(counts ? { counts: counts.rows[0] } : {}),
    }
  }

  async detail(session: Session, id: string) {
    const row = await depositById(this.db, session.merchant_id, id)
    const [events, proofs, receipts, lease, reconciliation] = await Promise.all(
      [
        this.db.query(
          'SELECT action, actor, detail, created_at AS "createdAt" FROM deposit_events WHERE deposit_id = $1 ORDER BY id DESC LIMIT 100',
          [id],
        ),
        this.db.query(
          `SELECT id, status, content_type AS "contentType", outcome, assessment, created_at AS "createdAt",
            ai_block_reason AS "aiBlockReason"
        FROM deposit_proofs WHERE deposit_id = $1 ORDER BY created_at DESC, id DESC`,
          [id],
        ),
        this.db.query<ReceiptRow>(
          'SELECT * FROM bank_receipts WHERE merchant_id = $1 AND candidate_id = $2 ORDER BY created_at DESC',
          [session.merchant_id, id],
        ),
        this.db.query<{ owner: string; mine: boolean; expiresAt: Date }>(
          `
        SELECT u.email AS owner, l.user_id = $2 AS mine, l.expires_at AS "expiresAt"
        FROM deposit_review_leases l JOIN merchant_users u ON u.id = l.user_id WHERE l.deposit_id = $1 AND l.expires_at > now()
      `,
          [id, session.id],
        ),
        reconciliationForDeposit(this.db, session.merchant_id, id),
      ],
    )
    return {
      deposit: publicDeposit(row),
      events: events.rows,
      proofs: proofs.rows,
      receipts: receipts.rows.map(publicReceipt),
      lease: lease.rows[0] ?? null,
      reconciliation,
    }
  }

  async lease(
    session: Session,
    id: string,
    request: z.output<typeof leaseRequest>,
  ) {
    return transaction(this.db, async (db) => {
      const actor = await lockSession(db, session)
      const row = await depositById(db, actor.merchant_id, id, true)
      if (request.action === 'release') {
        await db.query(
          'DELETE FROM deposit_review_leases WHERE deposit_id = $1 AND user_id = $2 AND token_digest = $3',
          [id, actor.id, digest(request.token)],
        )
        return { released: true }
      }
      if (!isOpen(row.state))
        throw new ConflictException('This deposit is closed')
      if (request.action === 'renew') {
        const renewed = await db.query<{ expiresAt: Date }>(
          `
          UPDATE deposit_review_leases SET expires_at = now() + interval '5 minutes'
          WHERE deposit_id = $1 AND user_id = $2 AND token_digest = $3 AND expires_at > now()
          RETURNING expires_at AS "expiresAt"
        `,
          [id, actor.id, digest(request.token)],
        )
        if (!renewed.rows[0])
          throw new ConflictException('Your review lease is no longer active')
        return { token: request.token, ...renewed.rows[0] }
      }
      if (request.action !== 'take') throw forbidden()
      const existing = await db.query<{ user_id: string }>(
        'SELECT user_id FROM deposit_review_leases WHERE deposit_id = $1 AND expires_at > now()',
        [id],
      )
      if (existing.rows[0] && existing.rows[0].user_id !== actor.id) {
        if (actor.role === 'agent' || !request.takeoverReason)
          throw new ConflictException(
            'Another operator is reviewing this deposit',
          )
        await logEvent(
          db,
          actor.merchant_id,
          id,
          actor.email,
          'review-takeover',
          request.takeoverReason,
        )
      }
      const raw = token()
      const leased = await db.query<{ expiresAt: Date }>(
        `
        INSERT INTO deposit_review_leases (deposit_id,user_id,token_digest,expires_at) VALUES ($1,$2,$3,now() + interval '5 minutes')
        ON CONFLICT (deposit_id) DO UPDATE SET user_id = EXCLUDED.user_id, token_digest = EXCLUDED.token_digest, expires_at = EXCLUDED.expires_at
        RETURNING expires_at AS "expiresAt"
      `,
        [id, actor.id, digest(raw)],
      )
      return { token: raw, ...leased.rows[0] }
    })
  }

  private async checkReview(
    db: IdentityQuery,
    actor: Session,
    row: DepositRow,
    version: number,
    lease: string,
  ) {
    if (row.version !== version || !isOpen(row.state))
      throw new ConflictException(
        'The deposit changed; reload its current state',
      )
    const active = await db.query(
      'SELECT 1 FROM deposit_review_leases WHERE deposit_id = $1 AND user_id = $2 AND token_digest = $3 AND expires_at > now()',
      [row.id, actor.id, digest(lease)],
    )
    if (!active.rowCount)
      throw new ConflictException('Your review lease is no longer active')
  }

  async decide(
    session: Session,
    id: string,
    decision: z.output<typeof reviewDecision>,
    lease: string,
  ) {
    return transaction(this.db, async (db) => {
      const actor = await lockSession(db, session)
      const row = await depositById(db, actor.merchant_id, id, true)
      await this.checkReview(db, actor, row, decision.version, lease)
      if (decision.action === 'pre-confirm' && row.state === 'created') {
        const proof = await db.query(
          "SELECT 1 FROM deposit_proofs WHERE deposit_id = $1 AND status IN ('clean','assessed','assessment-error')",
          [id],
        )
        if (!proof.rowCount)
          throw new ConflictException('A clean payment proof is required')
        return publicDeposit(
          await transition(
            db,
            row,
            'pre-confirmed',
            actor.email,
            decision.reason,
          ),
        )
      }
      if (decision.action === 'reject' && row.state === 'created')
        return publicDeposit(
          await transition(db, row, 'rejected', actor.email, decision.reason),
        )
      if (
        decision.action === 'fail' &&
        (row.state === 'to-claim' || row.state === 'created')
      )
        return publicDeposit(
          await transition(db, row, 'failed', actor.email, decision.reason),
        )
      if (decision.action === 'follow-up' && row.state === 'to-claim') {
        await logEvent(
          db,
          actor.merchant_id,
          id,
          actor.email,
          'follow-up',
          decision.reason,
        )
        return publicDeposit(row)
      }
      throw new ConflictException(
        'This decision is unavailable in the current state',
      )
    })
  }

  async sensitive(
    session: Session,
    change: Extract<
      SensitiveChange,
      { action: 'resolve-receipt' | 'manual-confirm' }
    >,
    grant: string,
    lease: string,
  ) {
    return transaction(this.db, async (db) => {
      const actor = await lockSession(db, session)
      if (actor.role === 'agent') throw forbidden()
      if (actor.is_demo && change.action !== 'resolve-receipt')
        throw forbidden()
      await lockReconciliation(db, actor.merchant_id)
      // Receipt modifications lock the receipt before the deposit, as the worker does.
      let receipt: ReceiptRow | undefined
      if (change.action === 'resolve-receipt') {
        const result = await db.query<ReceiptRow>(
          'SELECT * FROM bank_receipts WHERE merchant_id = $1 AND id = $2 FOR UPDATE',
          [actor.merchant_id, change.receiptId],
        )
        receipt = result.rows[0]
        if (!receipt || receipt.candidate_id !== change.depositId)
          throw new NotFoundException('Receipt unavailable')
      }
      const row = await depositById(
        db,
        actor.merchant_id,
        change.depositId,
        true,
      )
      await checkGrant(
        db,
        grant,
        actor,
        operationKey({ kind: 'deposit-sensitive', change }),
      )
      if (change.action === 'resolve-receipt' && receipt) {
        const logOnly =
          change.disposition === 'late-receipt-logged' ||
          change.disposition === 'mismatch-dismissed'
        if (logOnly) {
          const expected =
            change.disposition === 'late-receipt-logged' ? 'late' : 'mismatch'
          if (receipt.status !== expected || row.version !== change.version)
            throw new ConflictException('This exception changed')
          await db.query(
            "UPDATE bank_receipts SET status = 'resolved', terminal_disposition = $2 WHERE id = $1",
            [receipt.id, change.disposition === 'late-receipt-logged'],
          )
          await logEvent(
            db,
            actor.merchant_id,
            row.id,
            actor.email,
            change.disposition,
            change.reason,
          )
          await evaluateDeposit(db, actor.merchant_id, row.id)
          return publicDeposit(await depositById(db, actor.merchant_id, row.id))
        }
        await this.checkReview(db, actor, row, change.version, lease)
        const expected =
          change.disposition === 'shortfall-accepted'
            ? 'shortfall'
            : 'overpayment'
        if (receipt.status !== expected)
          throw new ConflictException(
            'This disposition does not match the receipt',
          )
        if (
          receipt.bank_status !== 'booked' ||
          receipt.bank_direction !== 'credit' ||
          !receipt.reliable_identity ||
          receipt.review_reason ||
          receipt.allocated_id ||
          receipt.iban !== row.iban ||
          receipt.currency !== row.currency ||
          (receipt.bank_account_id &&
            receipt.bank_account_id !== row.receiving_account_id)
        )
          throw new ConflictException('This transaction is no longer eligible')
        const allocated = await db.query(
          'SELECT 1 FROM bank_receipts WHERE allocated_id = $1',
          [row.id],
        )
        if (allocated.rowCount)
          throw new ConflictException('This deposit already has an allocation')
        const reason = `${change.disposition}: ${change.reason}`
        await allocateReceipt(db, row, receipt, actor.email, 'manual', reason)
        await transition(db, row, 'confirmed', actor.email, reason, 'exception')
        await evaluateDeposit(db, actor.merchant_id, row.id)
        return publicDeposit(await depositById(db, actor.merchant_id, row.id))
      }
      await this.checkReview(db, actor, row, change.version, lease)
      return publicDeposit(
        await transition(
          db,
          row,
          'confirmed',
          actor.email,
          change.reason,
          'exception',
        ),
      )
    })
  }
}
