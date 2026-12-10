import { randomUUID } from 'node:crypto'
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common'
import type { z } from 'zod'
import { logEvent } from '../deposit/store'
import type { Currency } from '../merchant-configuration/schemas'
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
  requireAdmin,
  type Session,
} from '../user-management/identity-store'
import {
  BANK_PROVIDER,
  BankProviderError,
  type bankOperation,
  type BankItem,
  type BankProvider,
} from './provider'

type Change = z.infer<typeof bankOperation>
type Status = 'disconnected' | 'connected' | 'reconnect-required'
type Connection = {
  account_id: string
  merchant_id: string
  provider: string
  currency: Currency
  iban: string
  status: Status
  item_id: string | null
  access_token: string | null
  attempt_update: boolean
  fresh_link_required: boolean
  provider_account_id: string | null
}

const expired = () =>
  new ConflictException(
    'This bank consent attempt ended. Start a new connection.',
  )
const clearAttempt =
  'attempt_id = NULL, attempt_session = NULL, attempt_expires_at = NULL, attempt_finishing = false, attempt_update = false'

function providerFailure(failure: unknown) {
  if (failure instanceof BankProviderError) {
    if (failure.kind === 'reauthorize' || failure.kind === 'missing')
      return new UnprocessableEntityException(
        'Bank authorization is unavailable. Reconnect and authorize the receiving account.',
      )
    if (failure.kind === 'permanent')
      return new UnprocessableEntityException(
        'Plaid could not verify this connection. Check the bank and the permissions you selected.',
      )
    return new ServiceUnavailableException(
      'Plaid is temporarily unavailable. Try connecting again shortly.',
    )
  }
  return failure
}

export async function queueRemoval(
  db: IdentityQuery,
  account: string,
  provider: BankProvider,
  item: BankItem,
) {
  await db.query(
    `INSERT INTO bank_connection_removals (account_id, provider, item_id, access_token)
     VALUES ($1, $2, $3, $4) ON CONFLICT (provider, item_id) DO NOTHING`,
    [account, provider.name, item.id, provider.seal(item.token)],
  )
}

function storedItem(connection: Connection, provider: BankProvider) {
  return connection.item_id && connection.access_token
    ? {
        id: connection.item_id,
        token: provider.unseal(connection.access_token),
      }
    : undefined
}

@Injectable()
export class BankConnections {
  constructor(
    @Inject(DATABASE) private readonly db: IdentityDatabase,
    @Inject(BANK_PROVIDER) private readonly provider: BankProvider | null,
  ) {}

  async list(session: Session) {
    const provider = this.provider
    if (!provider || session.is_demo) return { enabled: false, accounts: [] }
    const result = await this.db.query<{
      id: string
      label: string | null
      iban: string
      currency: Currency
      active: boolean
      status: Status | 'awaiting-consent'
      lastSyncAt: Date | null
      nextCheckAt: Date | null
      syncDelayed: boolean
      revocation: 'pending' | 'bank-action' | null
    }>(
      `SELECT a.id, a.label, a.iban, a.currency, a.active,
        CASE WHEN c.attempt_expires_at > now() THEN 'awaiting-consent'
          ELSE coalesce(c.status, 'disconnected') END AS status,
        c.last_sync_at AS "lastSyncAt",
        CASE WHEN c.status = 'connected'
          AND (c.attempt_expires_at IS NULL OR c.attempt_expires_at <= now())
          THEN c.next_sync_at END AS "nextCheckAt",
        coalesce(c.status = 'connected' AND c.failures > 0, false) AS "syncDelayed",
        CASE WHEN r.bank_action THEN 'bank-action' WHEN r.pending THEN 'pending' END AS revocation
      FROM receiving_accounts a
      LEFT JOIN bank_connections c ON c.account_id = a.id AND c.provider = $2
      LEFT JOIN LATERAL (
        SELECT bool_or(needs_bank_action) AS bank_action, count(*) > 0 AS pending
        FROM bank_connection_removals WHERE account_id = a.id AND provider = $2
      ) r ON true
      WHERE a.merchant_id = $1 ORDER BY a.active DESC, a.currency, a.label, a.id`,
      [session.merchant_id, provider.name],
    )
    return {
      enabled: true,
      accounts: result.rows
        .filter((account) => provider.supports(account))
        .map(({ iban, ...account }) => ({
          ...account,
          lastFour: iban.slice(-4),
        })),
    }
  }

  private available() {
    if (!this.provider)
      throw new ServiceUnavailableException('Open banking is not configured')
    return this.provider
  }

  private async authorize(
    db: IdentityQuery,
    session: Session,
    change: Change,
    grant: string,
  ) {
    const provider = this.available()
    const account = (
      await db.query<{ currency: Currency; iban: string }>(
        'SELECT currency, iban FROM receiving_accounts WHERE id = $1 AND merchant_id = $2',
        [change.accountId, session.merchant_id],
      )
    ).rows[0]
    if (!account) throw new NotFoundException('Receiving account unavailable')
    if (!provider.supports(account))
      throw new UnprocessableEntityException(
        'Plaid Sandbox supports Spanish EUR receiving accounts in ClearLedger.',
      )
    await checkGrant(
      db,
      grant,
      session,
      operationKey({ kind: 'open-banking', change }),
    )
    await db.query(
      `INSERT INTO bank_connections (account_id, merchant_id, provider, currency)
       VALUES ($1, $2, $3, $4) ON CONFLICT (account_id) DO NOTHING`,
      [change.accountId, session.merchant_id, provider.name, account.currency],
    )
    const selected = (
      await db.query<Connection>(
        `SELECT c.*, a.iban FROM bank_connections c JOIN receiving_accounts a ON a.id = c.account_id
       WHERE c.account_id = $1 AND c.merchant_id = $2 AND c.provider = $3 FOR UPDATE OF c`,
        [change.accountId, session.merchant_id, provider.name],
      )
    ).rows[0]
    if (!selected)
      throw new ConflictException(
        'A different provider already manages this account',
      )
    return selected
  }

  async begin(session: Session, change: Change, grant: string) {
    const provider = this.available()
    const attemptId = randomUUID()
    const { connection, days } = await transaction(this.db, async (db) => {
      const actor = await lockSession(db, session)
      requireAdmin(actor)
      if (actor.is_demo) throw forbidden()
      const connection = await this.authorize(db, actor, change, grant)
      if (connection.status === 'connected')
        throw new ConflictException(
          'This receiving account is already connected',
        )
      if (
        change.action === 'reconnect' &&
        connection.status !== 'reconnect-required'
      )
        throw new ConflictException(
          'This receiving account does not require reauthorization',
        )
      await db.query(
        `UPDATE bank_connections SET attempt_id = $2, attempt_session = $3,
          attempt_expires_at = now() + interval '30 minutes', attempt_finishing = false, attempt_update = false
          WHERE account_id = $1`,
        [connection.account_id, attemptId, actor.session_digest],
      )
      const history = (
        await db.query<{ days: number }>(
          `SELECT least(730, greatest(30, (now() AT TIME ZONE 'UTC')::date -
          (min(created_at) AT TIME ZONE 'UTC')::date + 1)) AS days
        FROM deposits WHERE merchant_id = $1 AND receiving_account_id = $2
          AND state IN ('created', 'pre-confirmed', 'to-claim')`,
          [actor.merchant_id, connection.account_id],
        )
      ).rows[0]
      return { connection, days: history.days }
    })
    try {
      let existing = connection.fresh_link_required
        ? undefined
        : storedItem(connection, provider)
      let linkToken: string
      try {
        linkToken = await provider.link(session.id, days, existing)
      } catch (failure) {
        if (!(
          existing &&
          failure instanceof BankProviderError &&
          ['missing', 'reauthorize'].includes(failure.kind)
        ))
          throw failure
        existing = undefined
        linkToken = await provider.link(session.id, days)
      }
      const updated = await this.db.query(
        'UPDATE bank_connections SET attempt_update = $3 WHERE account_id = $1 AND attempt_id = $2',
        [change.accountId, attemptId, Boolean(existing)],
      )
      if (!updated.rowCount) throw expired()
      return { attemptId, linkToken }
    } catch (failure) {
      await this.endAttempt(change.accountId, attemptId, session.session_digest)
      throw providerFailure(failure)
    }
  }

  private async endAttempt(
    account: string,
    attempt: string,
    session: string,
    freshLink = false,
  ) {
    await this.db.query(
      `UPDATE bank_connections SET ${clearAttempt}, fresh_link_required = fresh_link_required OR $4
       WHERE account_id = $1 AND attempt_id = $2 AND attempt_session = $3`,
      [account, attempt, session, freshLink],
    )
  }

  async cancel(session: Session, account: string, attempt: string) {
    requireAdmin(session)
    if (session.is_demo) throw forbidden()
    await this.endAttempt(account, attempt, session.session_digest)
    return { cancelled: true }
  }

  async complete(
    session: Session,
    account: string,
    attempt: string,
    publicToken?: string,
  ) {
    const provider = this.available()
    const connection = await transaction(this.db, async (db) => {
      const actor = await lockSession(db, session)
      requireAdmin(actor)
      if (actor.is_demo) throw forbidden()
      const claimed = await db.query<Connection>(
        `UPDATE bank_connections c SET attempt_finishing = true FROM receiving_accounts a
         WHERE a.id = c.account_id AND c.account_id = $1 AND c.attempt_id = $2 AND c.attempt_session = $3
           AND c.merchant_id = $4 AND c.provider = $5 AND c.attempt_expires_at > now() AND NOT c.attempt_finishing
         RETURNING c.*, a.iban`,
        [
          account,
          attempt,
          actor.session_digest,
          actor.merchant_id,
          provider.name,
        ],
      )
      if (!claimed.rows[0]) throw expired()
      return claimed.rows[0]
    })
    let newItem: BankItem | undefined
    let freshLink = false
    try {
      const oldItem = storedItem(connection, provider)
      if (!connection.attempt_update && publicToken)
        newItem = await provider.exchange(publicToken)
      const item = connection.attempt_update ? oldItem : newItem
      if (!item)
        throw new UnprocessableEntityException(
          'Plaid did not return authorization for this attempt',
        )
      if (connection.attempt_update) await provider.check(item)
      const authorized = await provider.accounts(item)
      const matches = [
        ...new Set(
          authorized
            .filter(
              (candidate) =>
                candidate.iban === connection.iban &&
                candidate.currency === connection.currency,
            )
            .map(({ id }) => id),
        ),
      ]
      if (matches.length !== 1) {
        freshLink = connection.attempt_update
        throw new UnprocessableEntityException(
          'Authorize exactly the receiving account configured in ClearLedger, with the same IBAN and currency.',
        )
      }
      await transaction(this.db, async (db) => {
        const actor = await lockSession(db, session)
        requireAdmin(actor)
        if (actor.is_demo) throw forbidden()
        const sameFeed = Boolean(
          connection.attempt_update &&
          connection.provider_account_id === matches[0],
        )
        const updated = await db.query(
          `UPDATE bank_connections c SET status = 'connected', item_id = $5, access_token = $6,
            provider_account_id = $7, next_sync_at = now(), sync_run_id = NULL, sync_run_until = NULL,
            cursor = CASE WHEN $8 THEN cursor END, history_ready = $8 AND history_ready,
            history_from = CASE WHEN $8 THEN history_from ELSE (
              SELECT coalesce((min(d.created_at) AT TIME ZONE 'UTC')::date, (now() AT TIME ZONE 'UTC')::date)
              FROM deposits d WHERE d.merchant_id = c.merchant_id AND d.receiving_account_id = c.account_id
                AND d.state IN ('created', 'pre-confirmed', 'to-claim')
            ) END,
            failures = 0, initial_sync = true, fresh_link_required = false,
            sandbox_sync_until = NULL, ${clearAttempt}
          WHERE account_id = $1 AND attempt_id = $2 AND attempt_session = $3 AND merchant_id = $4
            AND attempt_expires_at > now()`,
          [
            account,
            attempt,
            actor.session_digest,
            actor.merchant_id,
            item.id,
            provider.seal(item.token),
            matches[0],
            sameFeed,
          ],
        )
        if (!updated.rowCount) throw expired()
        if (oldItem && oldItem.id !== item.id)
          await queueRemoval(db, account, provider, oldItem)
        await logEvent(
          db,
          actor.merchant_id,
          null,
          actor.email,
          'bank-connected',
          account,
        )
      })
      return { connected: true }
    } catch (failure) {
      if (newItem) await queueRemoval(this.db, account, provider, newItem)
      freshLink ||=
        connection.attempt_update &&
        failure instanceof BankProviderError &&
        failure.kind === 'missing'
      await this.endAttempt(account, attempt, session.session_digest, freshLink)
      throw providerFailure(failure)
    }
  }

  async disconnect(session: Session, change: Change, grant: string) {
    const provider = this.available()
    await transaction(this.db, async (db) => {
      const actor = await lockSession(db, session)
      requireAdmin(actor)
      if (actor.is_demo) throw forbidden()
      const connection = await this.authorize(db, actor, change, grant)
      const item = storedItem(connection, provider)
      await db.query(
        `UPDATE bank_connections SET status = 'disconnected', ${clearAttempt}, item_id = NULL,
          access_token = NULL, provider_account_id = NULL, cursor = NULL, history_ready = false,
          next_sync_at = NULL, failures = 0, initial_sync = false, fresh_link_required = false,
          sync_run_id = NULL, sync_run_until = NULL, sandbox_sync_until = NULL
          WHERE account_id = $1`,
        [connection.account_id],
      )
      if (item) await queueRemoval(db, connection.account_id, provider, item)
      await logEvent(
        db,
        actor.merchant_id,
        null,
        actor.email,
        'bank-disconnected',
        change.accountId,
      )
    })
    return { disconnected: true }
  }
}
