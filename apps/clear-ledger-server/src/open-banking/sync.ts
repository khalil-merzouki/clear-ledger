import {
  evaluateDeposit,
  lockReconciliation,
  receiptEvidence,
  recordException,
  recordReceiptRevision,
} from '../deposit/reconciliation-engine'
import { randomUUID } from 'node:crypto'
import type { Queue } from 'bullmq'
import { logEvent, type ReceiptRow } from '../deposit/store'
import {
  transaction,
  type IdentityDatabase,
  type IdentityQuery,
} from '../user-management/database'
import { digest } from '../user-management/security'
import {
  BankProviderError,
  type ImportedBankTransaction,
  type BankProvider,
} from './provider'

type Run = {
  account_id: string
  merchant_id: string
  item_id: string
  access_token: string
  provider_account_id: string
  cursor: string | null
  history_ready: boolean
  failures: number
  iban: string
}

function retrySeconds(failures: number, error: unknown) {
  const providerDelay =
    error instanceof BankProviderError ? error.retryAfter : 0
  return Math.max(
    providerDelay,
    Math.min(3600, 60 * 2 ** Math.min(failures, 6)),
  )
}

function externalId(run: Run, creditId: string) {
  return 'ob-' + digest(JSON.stringify([run.account_id, creditId]))
}

type ProviderChange = 'removed' | 'reversed' | 'unsupported'

async function recordProviderChange(
  db: IdentityQuery,
  run: Run,
  id: string,
  status: ProviderChange,
) {
  const change = await db.query<ReceiptRow>(
    `UPDATE bank_receipts SET bank_status = $4, evidence_revision = evidence_revision + 1,
       review_reason = $5
     WHERE merchant_id = $1 AND bank_account_id = $2 AND external_id = $3 AND bank_status <> $4
     RETURNING *, bank_date::text AS bank_date`,
    [
      run.merchant_id,
      run.account_id,
      externalId(run, id),
      status,
      status === 'removed'
        ? 'The bank removed this transaction.'
        : status === 'reversed'
          ? 'The bank reversed this transaction.'
          : 'The bank changed transaction eligibility.',
    ],
  )
  const receipt = change.rows[0]
  if (!receipt) return
  await recordReceiptRevision(db, receipt)
  await recordReceiptException(db, receipt, [])
  await logEvent(
    db,
    run.merchant_id,
    receipt.allocated_id ?? receipt.candidate_id,
    'open-banking',
    'receipt-provider-correction',
    receipt.id,
  )
}

async function recordReceiptException(
  db: IdentityQuery,
  receipt: ReceiptRow,
  reasons: string[],
  related: ReceiptRow[] = [],
) {
  await recordException(
    db,
    receipt.merchant_id,
    { receiptId: receipt.id },
    {
      reasons,
      deposit: null,
      transactions: [receipt, ...related].map(receiptEvidence),
      policy: null,
    },
  )
}

async function recordTransaction(
  db: IdentityQuery,
  run: Run,
  incoming: ImportedBankTransaction,
) {
  const references = incoming.references.slice().sort()
  const providerId = incoming.id
  const fingerprint = digest(JSON.stringify(incoming))
  const id = providerId
    ? externalId(run, providerId)
    : 'ob-review-' + digest(JSON.stringify([run.account_id, fingerprint]))
  const previous = await db.query<ReceiptRow>(
    `SELECT *, bank_date::text AS bank_date FROM bank_receipts
      WHERE merchant_id = $1 AND bank_account_id = $2 AND external_id = $3`,
    [run.merchant_id, run.account_id, id],
  )
  const overlap =
    providerId && incoming.direction === 'credit' && !incoming.pending
      ? (
          await db.query<ReceiptRow>(
            `SELECT *, bank_date::text AS bank_date FROM bank_receipts
       WHERE merchant_id = $1 AND bank_account_id = $2 AND external_id <> $3
         AND provider_item_id <> $4 AND bank_date = $5 AND amount_minor = $6 AND currency = $7
         AND bank_status = 'booked' AND bank_direction = 'credit' AND bank_references = $8::text[]
         AND ($8::text[] <> '{}' OR reference = $9)
         AND status <> 'resolved' AND provider_item_id IS NOT NULL
       ORDER BY id LIMIT 20`,
            [
              run.merchant_id,
              run.account_id,
              id,
              run.item_id,
              incoming.date,
              incoming.amountMinor,
              incoming.currency,
              references,
              incoming.reportedReference ?? '',
            ],
          )
        ).rows
      : []
  const review = !providerId
    ? 'The bank did not supply a reliable transaction ID.'
    : overlap.length &&
        (!previous.rowCount ||
          previous.rows[0].review_reason ===
            'Possible duplicate across bank connections.')
      ? 'Possible duplicate across bank connections.'
      : null
  const booking = incoming.pending ? 'pending' : 'booked'
  const {
    rows: [receipt],
  } = await db.query<ReceiptRow>(
    `INSERT INTO bank_receipts (merchant_id, external_id, fingerprint, reference, iban, amount_minor,
       currency, received_at, status, actor, bank_account_id, provider_item_id, review_reason,
       bank_status, bank_direction, bank_references, bank_date, bank_timestamp, bank_authorized_at,
       reliable_identity, fee_minor, fx_rate)
     VALUES ($1,$2,$3,$4,$5,$6,$7,coalesce($15::timestamptz, $14::date::timestamp AT TIME ZONE 'UTC'),
       CASE WHEN $11::text = 'pending' THEN 'unmatched' WHEN $10::text IS NOT NULL THEN 'mismatch' ELSE 'unmatched' END,
       'open-banking',$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
     ON CONFLICT (merchant_id, external_id) DO UPDATE SET fingerprint = excluded.fingerprint,
       status = CASE WHEN bank_receipts.status = 'resolved' AND NOT bank_receipts.terminal_disposition
         THEN excluded.status ELSE bank_receipts.status END,
       reference = excluded.reference, amount_minor = excluded.amount_minor, currency = excluded.currency,
       received_at = excluded.received_at, provider_item_id = excluded.provider_item_id,
       review_reason = excluded.review_reason, bank_status = excluded.bank_status,
       bank_direction = excluded.bank_direction, bank_references = excluded.bank_references,
       bank_date = excluded.bank_date, bank_timestamp = excluded.bank_timestamp,
       bank_authorized_at = excluded.bank_authorized_at, reliable_identity = excluded.reliable_identity,
       fee_minor = excluded.fee_minor, fx_rate = excluded.fx_rate,
       evidence_revision = bank_receipts.evidence_revision + 1
     WHERE bank_receipts.bank_account_id = $8 AND (bank_receipts.amount_minor, bank_receipts.currency, bank_receipts.reference, bank_receipts.review_reason,
       bank_receipts.bank_status, bank_receipts.bank_direction, bank_receipts.bank_references,
       bank_receipts.bank_date, bank_receipts.bank_timestamp, bank_receipts.bank_authorized_at,
       bank_receipts.reliable_identity, bank_receipts.fee_minor, bank_receipts.fx_rate)
     IS DISTINCT FROM (excluded.amount_minor, excluded.currency, excluded.reference, excluded.review_reason, excluded.bank_status,
       excluded.bank_direction, excluded.bank_references, excluded.bank_date, excluded.bank_timestamp,
       excluded.bank_authorized_at, excluded.reliable_identity, excluded.fee_minor, excluded.fx_rate)
     RETURNING *, bank_date::text AS bank_date`,
    [
      run.merchant_id,
      id,
      fingerprint,
      incoming.reportedReference || references[0] || '',
      run.iban,
      incoming.amountMinor,
      incoming.currency,
      run.account_id,
      run.item_id,
      review,
      booking,
      incoming.direction,
      references,
      incoming.date,
      incoming.timestamp,
      incoming.authorizedAt,
      Boolean(providerId),
      incoming.documentedFeeMinor ?? null,
      incoming.executedRate ?? null,
    ],
  )
  if (receipt) {
    await recordReceiptRevision(db, receipt)
    if (receipt.evidence_revision === 1)
      await logEvent(
        db,
        run.merchant_id,
        null,
        'open-banking',
        'receipt-imported',
        receipt.id,
      )
    else
      await logEvent(
        db,
        run.merchant_id,
        receipt.allocated_id ?? receipt.candidate_id,
        'open-banking',
        'receipt-provider-correction',
        receipt.id,
      )
  } else if (
    previous.rows[0] &&
    previous.rows[0].provider_item_id !== run.item_id
  ) {
    await db.query(
      'UPDATE bank_receipts SET provider_item_id = $2 WHERE id = $1',
      [previous.rows[0]?.id, run.item_id],
    )
  }
  const current = receipt ?? previous.rows[0]
  if (current && !incoming.pending && current.status !== 'resolved') {
    const reasons = !providerId
      ? ['transaction-identity']
      : overlap.length && review
        ? ['uncertain-duplicate']
        : []
    await recordReceiptException(db, current, reasons, overlap)
  }
}

export class BankSync {
  constructor(
    private readonly db: IdentityDatabase,
    private readonly provider: BankProvider,
  ) {}

  async dispatch(queue: Pick<Queue, 'addBulk'>) {
    const [syncs, removals] = await Promise.all([
      this.db.query<{ id: string }>(
        `SELECT account_id AS id FROM bank_connections
         WHERE provider = $1 AND status = 'connected' AND next_sync_at <= now()
           AND (sync_run_until IS NULL OR sync_run_until <= now())
         ORDER BY next_sync_at LIMIT 100`,
        [this.provider.name],
      ),
      this.db.query<{ id: string }>(
        `SELECT id FROM bank_connection_removals
         WHERE provider = $1 AND NOT needs_bank_action AND due_at <= now()
         ORDER BY due_at LIMIT 100`,
        [this.provider.name],
      ),
    ])
    const jobs = [
      ...syncs.rows.map(({ id }) => ({ name: 'bank-sync', id })),
      ...removals.rows.map(({ id }) => ({ name: 'bank-remove', id })),
    ]
    if (jobs.length)
      await queue.addBulk(
        jobs.map(({ name, id }) => ({
          name,
          data: { id },
          opts: {
            jobId: `${name}-${id}`,
            removeOnComplete: true,
            removeOnFail: true,
          },
        })),
      )
  }

  async sync(accountId: string) {
    const runId = randomUUID()
    const claimed = await this.db.query<Run>(
      `UPDATE bank_connections c SET sync_run_id = $2, sync_run_until = now() + interval '2 minutes'
       FROM receiving_accounts a
       WHERE a.id = c.account_id AND c.account_id = $1 AND c.provider = $3 AND c.status = 'connected'
         AND c.next_sync_at <= now() AND (c.sync_run_until IS NULL OR c.sync_run_until <= now())
       RETURNING c.*, a.iban`,
      [accountId, runId, this.provider.name],
    )
    const run = claimed.rows[0]
    if (!run) return
    try {
      const item = {
        id: run.item_id,
        token: this.provider.unseal(run.access_token),
      }
      const transactions = new Map<string, ImportedBankTransaction>()
      const changes = new Map<string, ProviderChange>()
      const cursors = new Set([run.cursor])
      let cursor = run.cursor
      let historyReady = run.history_ready
      for (;;) {
        const active = await this.db.query(
          `UPDATE bank_connections SET sync_run_until = now() + interval '2 minutes'
           WHERE account_id = $1 AND sync_run_id = $2 AND status = 'connected'`,
          [accountId, runId],
        )
        if (!active.rowCount) return
        const page = await this.provider.page(
          item,
          run.provider_account_id,
          cursor,
        )
        for (const [ids, change] of [
          [page.removed, 'removed'],
          [page.invalidated, 'unsupported'],
        ] as const) {
          for (const id of ids) {
            changes.set(id, change)
            transactions.delete(id)
          }
        }
        for (const transaction of page.transactions) {
          if (transaction.id) changes.delete(transaction.id)
          transactions.set(
            transaction.id ?? JSON.stringify(transaction),
            transaction,
          )
        }
        cursor = page.cursor || cursor
        historyReady ||= page.historyReady
        if (!page.more) break
        if (cursors.has(cursor)) throw new BankProviderError('temporary')
        cursors.add(cursor)
      }
      await transaction(this.db, async (db) => {
        await lockReconciliation(db, run.merchant_id)
        const active = await db.query(
          `SELECT 1 FROM bank_connections WHERE account_id = $1 AND sync_run_id = $2
           AND status = 'connected' FOR UPDATE`,
          [accountId, runId],
        )
        if (!active.rowCount) return
        for (const [id, change] of changes)
          await recordProviderChange(db, run, id, change)
        for (const incoming of transactions.values())
          await recordTransaction(db, run, incoming)
        for (const incoming of transactions.values()) {
          if (incoming.pendingId)
            await recordProviderChange(db, run, incoming.pendingId, 'removed')
          if (incoming.reversesId)
            await recordProviderChange(db, run, incoming.reversesId, 'reversed')
        }
        await db.query(
          `UPDATE bank_connections SET cursor = $3, history_ready = $4, initial_sync = NOT $4,
            last_sync_at = CASE WHEN $4 THEN now() ELSE last_sync_at END,
            next_sync_at = CASE WHEN sandbox_sync_until > now()
              THEN least(sandbox_sync_until, now() + interval '5 seconds')
              ELSE now() + CASE WHEN $4 THEN interval '6 hours' ELSE interval '1 minute' END END,
            failures = 0, sync_run_id = NULL, sync_run_until = NULL
           WHERE account_id = $1 AND sync_run_id = $2`,
          [accountId, runId, cursor, historyReady],
        )
        if (!historyReady) return
        const affected = await db.query<{ id: string }>(
          `SELECT d.id FROM deposits d WHERE d.merchant_id = $1 AND
            ((d.receiving_account_id = $2 AND d.state NOT IN ('failed','rejected')) OR EXISTS (
              SELECT 1 FROM bank_receipts r WHERE r.bank_account_id = $2 AND r.merchant_id = $1
                AND (r.candidate_id = d.id OR r.allocated_id = d.id OR r.bank_references @> ARRAY[d.transfer_reference])
            )) ORDER BY d.id`,
          [run.merchant_id, run.account_id],
        )
        for (const { id } of affected.rows)
          await evaluateDeposit(db, run.merchant_id, id)
      })
    } catch (failure) {
      const reconnect =
        failure instanceof BankProviderError &&
        ['reauthorize', 'missing'].includes(failure.kind)
      await this.db.query(
        `UPDATE bank_connections SET status = CASE WHEN $3 THEN 'reconnect-required' ELSE status END,
           failures = failures + 1, sync_run_id = NULL, sync_run_until = NULL,
           next_sync_at = CASE WHEN $3 THEN NULL ELSE now() + $4 * interval '1 second' END
         WHERE account_id = $1 AND sync_run_id = $2`,
        [accountId, runId, reconnect, retrySeconds(run.failures, failure)],
      )
      if (!(failure instanceof BankProviderError)) throw failure
    }
  }

  async remove(id: string) {
    const result = await this.db.query<{
      item_id: string
      access_token: string
      failures: number
    }>(
      `UPDATE bank_connection_removals SET due_at = now() + interval '2 minutes'
       WHERE id = $1 AND provider = $2 AND NOT needs_bank_action AND due_at <= now()
       RETURNING item_id, access_token, failures`,
      [id, this.provider.name],
    )
    const row = result.rows[0]
    if (!row) return
    try {
      await this.provider.remove({
        id: row.item_id,
        token: this.provider.unseal(row.access_token),
      })
    } catch (failure) {
      if (!(
        failure instanceof BankProviderError && failure.kind === 'missing'
      )) {
        const bankAction =
          failure instanceof BankProviderError &&
          ['permanent', 'reauthorize'].includes(failure.kind)
        await this.db.query(
          `UPDATE bank_connection_removals SET needs_bank_action = $2, failures = failures + 1,
             due_at = now() + $3 * interval '1 second',
             access_token = CASE WHEN $2 THEN NULL ELSE access_token END WHERE id = $1`,
          [id, bankAction, retrySeconds(row.failures, failure)],
        )
        if (!(failure instanceof BankProviderError)) throw failure
        return
      }
    }
    await this.db.query('DELETE FROM bank_connection_removals WHERE id = $1', [
      id,
    ])
  }
}
