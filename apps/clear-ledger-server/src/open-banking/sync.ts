import { randomUUID } from 'node:crypto'
import type { Queue } from 'bullmq'
import { logEvent } from '../deposit/store'
import {
  transaction,
  type IdentityDatabase,
  type IdentityQuery,
} from '../user-management/database'
import { digest } from '../user-management/security'
import {
  BankProviderError,
  type BankCredit,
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
  history_from: string
  failures: number
  fetch_credits: boolean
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

async function flagCorrection(
  db: IdentityQuery,
  run: Run,
  id: string,
  reason: string,
) {
  const changed = await db.query<{ id: string; candidate_id: string | null }>(
    `UPDATE bank_receipts SET review_reason = $4,
       status = CASE WHEN status = 'pending' THEN 'mismatch' ELSE status END
     WHERE merchant_id = $1 AND bank_account_id = $2 AND external_id = $3
       AND review_reason IS DISTINCT FROM $4
     RETURNING id, candidate_id`,
    [run.merchant_id, run.account_id, externalId(run, id), reason],
  )
  const receipt = changed.rows[0]
  if (receipt)
    await logEvent(
      db,
      run.merchant_id,
      receipt.candidate_id,
      'open-banking',
      'receipt-provider-correction',
      receipt.id,
    )
}

async function recordCredit(db: IdentityQuery, run: Run, credit: BankCredit) {
  if (credit.date < run.history_from) return
  const { rows } = await db.query<{
    id: string
    reference: string
    created_date: string
  }>(
    `SELECT id, transfer_reference AS reference, (created_at AT TIME ZONE 'UTC')::date::text AS created_date
     FROM deposits WHERE merchant_id = $1 AND transfer_reference = ANY($2::text[])
     ORDER BY (receiving_account_id = $3) DESC, id`,
    [run.merchant_id, credit.references, run.account_id],
  )
  const candidate = rows[0]
  if (!candidate) return
  const fingerprint = digest(
    JSON.stringify([
      candidate.reference,
      credit.amountMinor,
      credit.currency,
      credit.date,
    ]),
  )
  const id = credit.id ? externalId(run, credit.id) : 'ob-review-' + fingerprint
  const previous = await db.query<{
    external_id: string
    fingerprint: string
    provider_item_id: string
  }>(
    `SELECT external_id, fingerprint, provider_item_id FROM bank_receipts
     WHERE merchant_id = $1 AND bank_account_id = $2
       AND (external_id = $3 OR (fingerprint = $4 AND
         (provider_item_id <> $5 OR $6 OR left(external_id, 10) = 'ob-review-')))
     ORDER BY (external_id = $3) DESC, created_at LIMIT 1`,
    [run.merchant_id, run.account_id, id, fingerprint, run.item_id, !credit.id],
  )
  const existing = previous.rows[0]
  if (existing) {
    if (
      credit.id &&
      existing.external_id === id &&
      existing.fingerprint !== fingerprint
    )
      await flagCorrection(
        db,
        run,
        credit.id,
        'The bank changed this transaction after it was imported.',
      )
    return
  }

  let review: string | null = null
  if (!credit.id) review = 'The bank did not supply a reliable transaction ID.'
  else if (rows.length > 1)
    review = 'The transfer contains references to more than one deposit.'
  else if (credit.date < candidate.created_date)
    review = 'The bank booked the transfer before the deposit was created.'

  const inserted = await db.query<{ id: string }>(
    `INSERT INTO bank_receipts (merchant_id, external_id, fingerprint, reference, iban, amount_minor,
        currency, received_at, status, actor, bank_account_id, provider_item_id, review_reason, candidate_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'open-banking',$10,$11,$12,$13)
     ON CONFLICT (merchant_id, external_id) DO NOTHING RETURNING id`,
    [
      run.merchant_id,
      id,
      fingerprint,
      candidate.reference,
      run.iban,
      credit.amountMinor,
      credit.currency,
      new Date(credit.date + 'T00:00:00Z'),
      review ? 'mismatch' : 'pending',
      run.account_id,
      run.item_id,
      review,
      candidate.id,
    ],
  )
  if (inserted.rows[0])
    await logEvent(
      db,
      run.merchant_id,
      candidate.id,
      'open-banking',
      'receipt-imported',
      inserted.rows[0].id,
    )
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
       RETURNING c.*, c.history_from::text AS history_from, a.iban, (c.initial_sync OR EXISTS (
         SELECT 1 FROM deposits d WHERE d.merchant_id = c.merchant_id AND d.receiving_account_id = c.account_id
           AND d.state IN ('created', 'pre-confirmed', 'to-claim')
       )) AS fetch_credits`,
      [accountId, runId, this.provider.name],
    )
    const run = claimed.rows[0]
    if (!run) return
    try {
      const item = {
        id: run.item_id,
        token: this.provider.unseal(run.access_token),
      }
      if (!run.fetch_credits) {
        await this.provider.check(item)
        await this.db.query(
          `UPDATE bank_connections SET next_sync_at = CASE WHEN sandbox_sync_until > now()
            THEN least(sandbox_sync_until, now() + interval '5 seconds') ELSE now() + interval '6 hours' END,
            failures = 0, sync_run_id = NULL, sync_run_until = NULL
           WHERE account_id = $1 AND sync_run_id = $2`,
          [accountId, runId],
        )
        return
      }

      const credits = new Map<string, BankCredit>()
      const removed = new Set<string>()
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
        for (const id of page.removed) {
          removed.add(id)
          credits.delete(id)
        }
        for (const credit of page.credits) {
          if (credit.id) removed.delete(credit.id)
          credits.set(credit.id ?? JSON.stringify(credit), credit)
        }
        cursor = page.cursor || cursor
        historyReady ||= page.historyReady
        if (!page.more) break
        if (cursors.has(cursor)) throw new BankProviderError('temporary')
        cursors.add(cursor)
      }
      await transaction(this.db, async (db) => {
        const active = await db.query(
          `SELECT 1 FROM bank_connections WHERE account_id = $1 AND sync_run_id = $2
           AND status = 'connected' FOR UPDATE`,
          [accountId, runId],
        )
        if (!active.rowCount) return
        for (const id of removed)
          await flagCorrection(
            db,
            run,
            id,
            'The bank withdrew or changed this transaction.',
          )
        for (const credit of credits.values())
          await recordCredit(db, run, credit)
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
