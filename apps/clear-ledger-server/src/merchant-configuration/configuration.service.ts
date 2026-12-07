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
import {
  currencies,
  type ConfigurationChange,
  type Currency,
  type RoutingInput,
} from './schemas'

interface Account {
  id: string
  iban: string
  bic: string
  label: string | null
  active: boolean
}

interface Rule {
  id: string
  accountId: string
  active: boolean
  priority: number
  minMinor: number | null
  maxMinor: number | null
  trust: string | null
}

interface CurrencyConfiguration {
  currency: Currency
  enabled: boolean
  defaultAccountId: string | null
  revision: number
  accounts: Account[]
  rules: Rule[]
}

async function readConfiguration(
  db: IdentityQuery,
  merchant: string,
  codes: readonly Currency[],
) {
  const result = await db.query<CurrencyConfiguration>(
    `
    SELECT available.currency, COALESCE(c.enabled, false) AS enabled,
      c.default_account_id AS "defaultAccountId", COALESCE(c.revision, 0) AS revision,
      COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id', a.id, 'iban', a.iban, 'bic', a.bic, 'label', a.label, 'active', a.active)
                        ORDER BY a.active DESC, COALESCE(a.label, a.iban), a.id)
        FROM receiving_accounts a WHERE a.merchant_id = c.merchant_id AND a.currency = c.currency
      ), '[]'::jsonb) AS accounts,
      COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'id', r.id, 'accountId', r.account_id, 'active', r.active, 'priority', r.priority,
          'minMinor', r.min_minor, 'maxMinor', r.max_minor, 'trust', r.trust
        ) ORDER BY r.priority)
        FROM routing_rules r WHERE r.merchant_id = c.merchant_id AND r.currency = c.currency
      ), '[]'::jsonb) AS rules
    FROM unnest($2::text[]) WITH ORDINALITY AS available(currency, position)
    LEFT JOIN merchant_currencies c ON c.currency = available.currency AND c.merchant_id = $1
    ORDER BY available.position
  `,
    [merchant, codes],
  )
  return result.rows
}

/** Resolve from one PostgreSQL snapshot. The caller can reuse its deposit transaction. */
export async function resolveReceivingAccount(
  db: IdentityQuery,
  merchant: string,
  input: RoutingInput,
) {
  const [configuration] = await readConfiguration(db, merchant, [
    input.currency,
  ])
  if (!configuration.enabled) return { kind: 'currency-disabled' } as const
  const active = new Map(
    configuration.accounts
      .filter(({ active }) => active)
      .map((account) => [account.id, account]),
  )
  const matched = configuration.rules.find(
    (rule) =>
      rule.active &&
      active.has(rule.accountId) &&
      (rule.minMinor === null || input.amount >= rule.minMinor) &&
      (rule.maxMinor === null || input.amount <= rule.maxMinor) &&
      (rule.trust === null || rule.trust === input.trust),
  )
  const account = active.get(
    matched?.accountId ?? configuration.defaultAccountId ?? '',
  )
  if (!account) return { kind: 'no-eligible-account' } as const
  return matched
    ? ({
        kind: 'rule',
        ruleId: matched.id,
        priority: matched.priority,
        account,
      } as const)
    : ({ kind: 'default', account } as const)
}

function requireRecord<T extends { id: string }>(records: T[], id: string) {
  const target = records.find((record) => record.id === id)
  if (!target) throw forbidden()
  return target
}

function requireActiveAccount(
  configuration: CurrencyConfiguration,
  id: string | null,
) {
  if (
    !configuration.accounts.some(
      (account) => account.id === id && account.active,
    )
  )
    throw new ConflictException(
      'Select an active receiving account for this currency',
    )
}

@Injectable()
export class ConfigurationService {
  constructor(@Inject(DATABASE) private readonly pool: IdentityDatabase) {}

  async list(session: Session) {
    requireAdmin(session)
    return readConfiguration(this.pool, session.merchant_id, currencies)
  }

  async testRouting(session: Session, input: RoutingInput) {
    requireAdmin(session)
    return resolveReceivingAccount(this.pool, session.merchant_id, input)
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
  switch (change.kind) {
    case 'currency-status':
      if (change.enabled)
        requireActiveAccount(current, current.defaultAccountId)
      await db.query(
        'UPDATE merchant_currencies SET enabled = $3 WHERE merchant_id = $1 AND currency = $2',
        [...scope, change.enabled],
      )
      return null
    case 'set-default':
      requireActiveAccount(current, change.accountId)
      await db.query(
        'UPDATE merchant_currencies SET default_account_id = $3 WHERE merchant_id = $1 AND currency = $2',
        [...scope, change.accountId],
      )
      return change.accountId
    case 'add-account': {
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
      if (!current.accounts.length) {
        await db.query(
          'UPDATE merchant_currencies SET default_account_id = $3 WHERE merchant_id = $1 AND currency = $2',
          [...scope, account.id],
        )
      }
      return account.id
    }
    case 'relabel-account':
      requireRecord(current.accounts, change.accountId)
      await db.query(
        'UPDATE receiving_accounts SET label = $4 WHERE merchant_id = $1 AND currency = $2 AND id = $3',
        [...scope, change.accountId, change.label],
      )
      return change.accountId
    case 'account-status': {
      requireRecord(current.accounts, change.accountId)
      if (!change.active) {
        if (
          current.rules.some(
            (rule) => rule.active && rule.accountId === change.accountId,
          )
        )
          throw new ConflictException(
            'Deactivate the routing rules targeting this account first',
          )
        if (current.defaultAccountId === change.accountId) {
          if (current.enabled)
            throw new ConflictException(
              'Choose another default or disable the currency first',
            )
          await db.query(
            'UPDATE merchant_currencies SET default_account_id = NULL WHERE merchant_id = $1 AND currency = $2',
            scope,
          )
        }
      }
      await db.query(
        'UPDATE receiving_accounts SET active = $4 WHERE merchant_id = $1 AND currency = $2 AND id = $3',
        [...scope, change.accountId, change.active],
      )
      return change.accountId
    }
    case 'add-rule': {
      requireActiveAccount(current, change.accountId)
      const { minAmount, maxAmount, trust } = change.conditions
      const result = await db.query<{ id: string }>(
        `
        INSERT INTO routing_rules (merchant_id, currency, account_id, priority, min_minor, max_minor, trust)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id
      `,
        [
          ...scope,
          change.accountId,
          current.rules.length + 1,
          minAmount,
          maxAmount,
          trust,
        ],
      )
      return result.rows[0].id
    }
    case 'edit-rule': {
      requireRecord(current.rules, change.ruleId)
      const { minAmount, maxAmount, trust } = change.conditions
      await db.query(
        `
        UPDATE routing_rules SET min_minor = $4, max_minor = $5, trust = $6
        WHERE merchant_id = $1 AND currency = $2 AND id = $3
      `,
        [...scope, change.ruleId, minAmount, maxAmount, trust],
      )
      return change.ruleId
    }
    case 'rule-status': {
      const rule = requireRecord(current.rules, change.ruleId)
      if (change.active) requireActiveAccount(current, rule.accountId)
      await db.query(
        'UPDATE routing_rules SET active = $4 WHERE merchant_id = $1 AND currency = $2 AND id = $3',
        [...scope, change.ruleId, change.active],
      )
      return change.ruleId
    }
    case 'rule-order':
      if (
        change.ruleIds.length !== current.rules.length ||
        current.rules.some((rule) => !change.ruleIds.includes(rule.id))
      )
        throw new ConflictException(
          'The priority order must include every rule for this currency',
        )
      await db.query(
        `
        UPDATE routing_rules AS r SET priority = ordered.position
        FROM unnest($3::uuid[]) WITH ORDINALITY AS ordered(id, position)
        WHERE r.merchant_id = $1 AND r.currency = $2 AND r.id = ordered.id
      `,
        [...scope, change.ruleIds],
      )
      return null
  }
}
