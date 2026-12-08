import { ConflictException, Inject, Injectable } from '@nestjs/common'
import {
  DATABASE,
  transaction,
  type IdentityClient,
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
import { currencies, type ConfigurationChange, type Currency } from './schemas'

interface Account {
  id: string
  iban: string
  bic: string
  label: string | null
  active: boolean
}

interface CurrencyConfiguration {
  currency: Currency
  revision: number
  accounts: Account[]
}

async function readConfiguration(
  db: IdentityQuery,
  merchant: string,
  codes: readonly Currency[],
) {
  const result = await db.query<CurrencyConfiguration>(
    `
    SELECT available.currency, COALESCE(c.revision, 0) AS revision,
      COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id', a.id, 'iban', a.iban, 'bic', a.bic, 'label', a.label, 'active', a.active)
                        ORDER BY a.active DESC, COALESCE(a.label, a.iban), a.id)
        FROM receiving_accounts a WHERE a.merchant_id = c.merchant_id AND a.currency = c.currency
      ), '[]'::jsonb) AS accounts
    FROM unnest($2::text[]) WITH ORDINALITY AS available(currency, position)
    LEFT JOIN merchant_currencies c ON c.currency = available.currency AND c.merchant_id = $1
    ORDER BY available.position
  `,
    [merchant, codes],
  )
  return result.rows
}

/** Require EUR readiness and select a destination from the same snapshot. */
export async function resolveReceivingAccount(
  db: IdentityQuery,
  merchant: string,
  currency: Currency,
) {
  const result = await db.query<
    Omit<Account, 'active'> & { currency: Currency }
  >(
    `
    SELECT id, currency, iban, bic, label
    FROM receiving_accounts
    WHERE merchant_id = $1 AND active AND currency IN ('EUR', $2)
      AND EXISTS (
        SELECT 1 FROM receiving_accounts fallback
        WHERE fallback.merchant_id = $1 AND fallback.currency = 'EUR' AND fallback.active
      )
    ORDER BY (currency = $2) DESC
    LIMIT 1
    `,
    [merchant, currency],
  )
  return result.rows[0]
}

function requireAccount(current: CurrencyConfiguration, id: string) {
  const account = current.accounts.find((account) => account.id === id)
  if (!account) throw forbidden()
  return account
}

@Injectable()
export class ConfigurationService {
  constructor(@Inject(DATABASE) private readonly pool: IdentityDatabase) {}

  async list(session: Session) {
    requireAdmin(session)
    return readConfiguration(this.pool, session.merchant_id, currencies)
  }

  async change(session: Session, change: ConfigurationChange, grant: string) {
    return transaction(this.pool, async (db) => {
      // Other configuration writers for the merchant must take this same lock.
      await db.query('SELECT 1 FROM merchants WHERE id = $1 FOR UPDATE', [
        session.merchant_id,
      ])
      const actor = await lockSession(db, session)
      requireAdmin(actor)
      if (actor.is_demo) throw forbidden()
      const merchant = actor.merchant_id
      const [current] = await readConfiguration(db, merchant, [change.currency])
      if (current.revision !== change.revision)
        throw new ConflictException(
          'Configuration changed. Reload before trying again.',
        )
      await checkGrant(
        db,
        grant,
        actor,
        operationKey({ kind: 'merchant-configuration', change }),
      )
      await db.query(
        `
        INSERT INTO merchant_currencies (merchant_id, currency) VALUES ($1, $2) ON CONFLICT DO NOTHING
      `,
        [merchant, change.currency],
      )
      const entity = await applyChange(db, merchant, current, change)
      await db.query(
        `
        UPDATE merchant_currencies SET revision = revision + 1 WHERE merchant_id = $1 AND currency = $2
      `,
        [merchant, change.currency],
      )
      await db.query(
        `
        INSERT INTO merchant_configuration_events (merchant_id, currency, actor_id, action, entity_id, revision)
        VALUES ($1, $2, $3, $4, $5, $6)
      `,
        [
          merchant,
          change.currency,
          actor.id,
          change.kind,
          entity,
          current.revision + 1,
        ],
      )
      const [updated] = await readConfiguration(db, merchant, [change.currency])
      return updated
    })
  }
}

async function applyChange(
  db: IdentityClient,
  merchant: string,
  current: CurrencyConfiguration,
  change: ConfigurationChange,
) {
  const scope = [merchant, change.currency]
  const selected = current.accounts.find((account) => account.active)
  switch (change.kind) {
    case 'add-account':
      if (selected)
        throw new ConflictException(
          'This currency already has a current receiving account',
        )
      return insertAccount(db, scope, change)
    case 'replace-account':
      if (!requireAccount(current, change.accountId).active)
        throw new ConflictException('Select the current account to replace')
      await setAccountActive(db, scope, change.accountId, false)
      return insertAccount(db, scope, change)
    case 'retire-account':
      if (!requireAccount(current, change.accountId).active)
        throw new ConflictException('Select the current account to retire')
      if (change.currency === 'EUR')
        throw new ConflictException(
          'Replace the current EUR account to keep deposits available',
        )
      await setAccountActive(db, scope, change.accountId, false)
      return change.accountId
    case 'select-account':
      if (requireAccount(current, change.accountId).active)
        throw new ConflictException('This account is already current')
      if (selected) await setAccountActive(db, scope, selected.id, false)
      await setAccountActive(db, scope, change.accountId, true)
      return change.accountId
    case 'relabel-account':
      requireAccount(current, change.accountId)
      await db.query(
        'UPDATE receiving_accounts SET label = $4 WHERE merchant_id = $1 AND currency = $2 AND id = $3',
        [...scope, change.accountId, change.label],
      )
      return change.accountId
  }
}

async function setAccountActive(
  db: IdentityQuery,
  scope: string[],
  id: string,
  active: boolean,
) {
  await db.query(
    'UPDATE receiving_accounts SET active = $4 WHERE merchant_id = $1 AND currency = $2 AND id = $3',
    [...scope, id, active],
  )
}

async function insertAccount(
  db: IdentityQuery,
  scope: string[],
  change: Pick<
    Extract<ConfigurationChange, { kind: 'add-account' }>,
    'iban' | 'bic' | 'label'
  >,
) {
  const result = await db.query<{ id: string }>(
    `
    INSERT INTO receiving_accounts (merchant_id, currency, iban, bic, label) VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (merchant_id, currency, iban) DO NOTHING RETURNING id
    `,
    [...scope, change.iban, change.bic, change.label],
  )
  const account = result.rows[0]
  if (!account)
    throw new ConflictException(
      'This IBAN is already registered for this currency',
    )
  return account.id
}

export async function provisionReceivingAccount(
  db: IdentityClient,
  admin: { id: string; merchant_id: string },
  account: Pick<
    Extract<ConfigurationChange, { kind: 'add-account' }>,
    'currency' | 'iban' | 'bic' | 'label'
  >,
) {
  const scope = [admin.merchant_id, account.currency]
  await db.query(
    'INSERT INTO merchant_currencies (merchant_id, currency, revision) VALUES ($1, $2, 1)',
    scope,
  )
  const id = await insertAccount(db, scope, account)
  await db.query(
    "INSERT INTO merchant_configuration_events (merchant_id, currency, actor_id, action, entity_id, revision) VALUES ($1, $2, $3, 'add-account', $4, 1)",
    [...scope, admin.id, id],
  )
}
