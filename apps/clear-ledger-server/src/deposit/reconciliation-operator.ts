import { ConflictException, NotFoundException } from '@nestjs/common'
import { transaction, type IdentityDatabase } from '../user-management/database'
import {
  checkGrant,
  forbidden,
  lockSession,
  operationKey,
  type Session,
} from '../user-management/identity-store'
import {
  allocateReceipt,
  evaluateDeposit,
  lockReconciliation,
} from './reconciliation-engine'
import type { ReconciliationChange } from './schemas'
import {
  depositById,
  logEvent,
  publicDeposit,
  readPolicy,
  type ReceiptRow,
} from './store'

export async function reconciliationOperatorChange(
  pool: IdentityDatabase,
  session: Session,
  change: ReconciliationChange,
  grant: string,
) {
  return transaction(pool, async (db) => {
    const actor = await lockSession(db, session)
    if (actor.role === 'agent' || actor.is_demo) throw forbidden()
    const merchant = actor.merchant_id
    await lockReconciliation(db, merchant)
    await checkGrant(
      db,
      grant,
      actor,
      operationKey({ kind: 'deposit-sensitive', change }),
    )
    const {
      rows: [receipt],
    } = await db.query<ReceiptRow>(
      'SELECT * FROM bank_receipts WHERE merchant_id = $1 AND id = $2 FOR UPDATE',
      [merchant, change.receiptId],
    )
    if (!receipt) throw new NotFoundException('Bank transaction unavailable')
    const deposit = await depositById(db, merchant, change.depositId, true)
    if (
      deposit.version !== change.version ||
      receipt.evidence_revision !== change.evidenceRevision
    )
      throw new ConflictException(
        'The deposit or bank transaction changed. Refresh and verify again.',
      )
    const audit = (action: string, reason: string) =>
      logEvent(
        db,
        merchant,
        deposit.id,
        actor.email,
        action,
        JSON.stringify({
          receiptId: receipt.id,
          revision: receipt.evidence_revision,
          reason,
        }),
      )
    const closed = deposit.state === 'failed' || deposit.state === 'rejected'

    if (change.action === 'reverse-reconciliation') {
      if (receipt.allocated_id !== deposit.id)
        throw new ConflictException(
          'This transaction is no longer allocated to the deposit',
        )
      await db.query(
        "UPDATE bank_receipts SET allocated_id = NULL, allocated_revision = NULL, status = 'unmatched' WHERE id = $1",
        [receipt.id],
      )
      await db.query(
        `INSERT INTO reconciliation_reversed_pairs (merchant_id, deposit_id, receipt_id)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [merchant, deposit.id, receipt.id],
      )
      await audit('reconciliation-reversed', change.reason)
    } else if (change.action === 'record-late-payment') {
      if (
        !closed ||
        receipt.allocated_id ||
        receipt.status === 'resolved' ||
        receipt.bank_status !== 'booked' ||
        receipt.bank_direction !== 'credit' ||
        (!receipt.bank_references.includes(deposit.transfer_reference) &&
          receipt.reference !== deposit.transfer_reference)
      )
        throw new ConflictException(
          'This transaction is no longer available for late-payment disposition',
        )
      await db.query(
        "UPDATE bank_receipts SET status = 'resolved', candidate_id = $2, terminal_disposition = true WHERE id = $1",
        [receipt.id, deposit.id],
      )
      await audit(
        'reconciliation-late-payment',
        `${change.disposition}: ${change.reason}`,
      )
      await db.query(
        `UPDATE reconciliation_exceptions SET resolved_at = now(), updated_at = now()
          WHERE merchant_id = $1 AND receipt_id = $2 AND resolved_at IS NULL`,
        [merchant, receipt.id],
      )
    } else {
      const current = await db.query(
        'SELECT 1 FROM bank_receipts WHERE allocated_id = $1',
        [deposit.id],
      )
      if (
        closed ||
        current.rowCount ||
        receipt.allocated_id ||
        receipt.status === 'resolved' ||
        receipt.bank_status !== 'booked' ||
        receipt.bank_direction !== 'credit' ||
        !receipt.reliable_identity ||
        receipt.review_reason ||
        receipt.iban !== deposit.iban ||
        (receipt.bank_account_id &&
          receipt.bank_account_id !== deposit.receiving_account_id)
      )
        throw new ConflictException(
          'This deposit and bank transaction are no longer eligible for reconciliation',
        )
      if (receipt.currency !== deposit.currency) {
        const { fx } = await readPolicy(db, merchant)
        if (
          !receipt.fx_rate ||
          !fx.some(
            ({ from, to }) =>
              from === receipt.currency && to === deposit.currency,
          )
        )
          throw new ConflictException(
            'This cross-currency allocation requires documented FX evidence and a configured currency pair',
          )
      }
      await allocateReceipt(
        db,
        deposit,
        receipt,
        actor.email,
        'manual',
        change.reason,
      )
      await db.query(
        'DELETE FROM reconciliation_reversed_pairs WHERE deposit_id = $1 AND receipt_id = $2',
        [deposit.id, receipt.id],
      )
    }
    await db.query('UPDATE deposits SET version = version + 1 WHERE id = $1', [
      deposit.id,
    ])
    for (const id of new Set(
      [deposit.id, receipt.candidate_id].filter((value) => value !== null),
    ))
      await evaluateDeposit(db, merchant, id)
    if (
      change.action !== 'record-late-payment' &&
      receipt.bank_references.length
    ) {
      const affected = await db.query<{ id: string }>(
        'SELECT id FROM deposits WHERE merchant_id = $1 AND id <> $2 AND transfer_reference = ANY($3::text[])',
        [merchant, deposit.id, receipt.bank_references],
      )
      for (const candidate of affected.rows)
        if (candidate.id !== receipt.candidate_id)
          await evaluateDeposit(db, merchant, candidate.id)
    }
    return publicDeposit(await depositById(db, merchant, deposit.id))
  })
}
