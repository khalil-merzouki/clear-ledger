import { randomUUID } from 'node:crypto'
import {
  ForbiddenException,
  Inject,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common'
import {
  checkGrant,
  getSession,
  lockSession,
  operationKey,
  throttle,
  type Session,
} from '../user-management/identity-store'
import {
  DATABASE,
  transaction,
  type IdentityClient,
  type IdentityDatabase,
} from '../user-management/database'
import { digest, token } from '../user-management/security'
import type { Role } from '../user-management/schemas'

const demoIdleMinutes = 30
const demoStartLimit = 10
const demoStartWindowSeconds = 60 * 60
const fakeEurIban = 'ZZ00DEMO00000000000001'
const fakeUsdIban = 'ZZ00DEMO00000000000002'
const fakeBic = 'DEMOZZ00'

export type DemoStart = { token: string; session: Session }

@Injectable()
export class DemoService implements OnModuleInit, OnModuleDestroy {
  private cleanupTimer?: ReturnType<typeof setInterval>

  constructor(@Inject(DATABASE) private readonly db: IdentityDatabase) {}

  onModuleInit() {
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpired().catch(() => undefined)
    }, 60_000)
    this.cleanupTimer.unref?.()
  }

  onModuleDestroy() {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer)
  }

  async start(
    rawToken: string | undefined,
    address: string,
  ): Promise<DemoStart> {
    await this.cleanupExpired()
    if (rawToken) {
      try {
        const session = await getSession(this.db, rawToken)
        if (session.is_demo) return { token: rawToken, session }
      } catch {
        // Expired or unrelated cookies start a fresh workspace below.
      }
    }
    await throttle(
      this.db,
      `demo-start:${address}`,
      demoStartLimit,
      demoStartWindowSeconds,
    )
    const raw = token()
    const session = await transaction(this.db, async (db) => {
      const suffix = randomUUID()
      const merchant = await db.query<{ id: string }>(
        'INSERT INTO merchants (slug, name) VALUES ($1, $2) RETURNING id',
        [`demo-${suffix}`, 'ClearLedger Demo'],
      )
      const merchantId = merchant.rows[0].id
      const user = await db.query<{
        id: string
        merchant_id: string
        email: string
        role: Role
        status: 'active'
        password_hash: null
        auth_version: number
      }>(
        `INSERT INTO merchant_users (merchant_id, email, role, status)
         VALUES ($1, $2, 'admin', 'active')
         RETURNING id, merchant_id, email, role, status, password_hash, auth_version`,
        [merchantId, `demo-${suffix}@clearledger.invalid`],
      )
      const digestValue = digest(raw)
      await db.query(
        `INSERT INTO user_sessions (digest, user_id, is_demo, demo_role)
         VALUES ($1, $2, true, 'admin')`,
        [digestValue, user.rows[0].id],
      )
      await db.query(
        'INSERT INTO demo_workspaces (session_digest, merchant_id) VALUES ($1, $2)',
        [digestValue, merchantId],
      )
      await seedWorkspace(db, merchantId)
      const merchantName = 'ClearLedger Demo'
      return {
        ...user.rows[0],
        merchant_name: merchantName,
        session_digest: digestValue,
        is_demo: true,
        demo_expires_at: new Date(Date.now() + demoIdleMinutes * 60_000),
      }
    })
    return { token: raw, session }
  }

  async switchRole(session: Session, role: Role, grant: string) {
    return transaction(this.db, async (db) => {
      const actor = await lockSession(db, session)
      if (!actor.is_demo) throw new ForbiddenException('Demo session required')
      await checkGrant(
        db,
        grant,
        actor,
        operationKey({ kind: 'demo-role', role }),
      )
      await db.query(
        'UPDATE user_sessions SET demo_role = $2 WHERE digest = $1 AND is_demo',
        [actor.session_digest, role],
      )
      return {
        ...actor,
        role,
        demo_expires_at: new Date(Date.now() + demoIdleMinutes * 60_000),
      }
    })
  }

  async restart(session: Session) {
    return transaction(this.db, async (db) => {
      const actor = await lockSession(db, session)
      if (!actor.is_demo) throw new ForbiddenException('Demo session required')
      await deleteWorkspaceData(db, actor.merchant_id)
      await seedWorkspace(db, actor.merchant_id)
      await db.query(
        'UPDATE user_sessions SET demo_role = $2, last_seen_at = now() WHERE digest = $1 AND is_demo',
        [actor.session_digest, 'admin'],
      )
      return {
        ...actor,
        role: 'admin' as const,
        demo_expires_at: new Date(Date.now() + demoIdleMinutes * 60_000),
      }
    })
  }

  async end(session: Session) {
    if (!session.is_demo) return
    await transaction(this.db, (db) =>
      removeWorkspace(db, session.session_digest),
    )
  }

  async cleanupExpired() {
    const expired = await this.db.query<{ session_digest: string }>(
      `SELECT w.session_digest FROM demo_workspaces w
       JOIN user_sessions s ON s.digest = w.session_digest
       WHERE s.last_seen_at <= now() - $1 * interval '1 minute'`,
      [demoIdleMinutes],
    )
    for (const { session_digest } of expired.rows)
      await transaction(this.db, (db) => removeWorkspace(db, session_digest))
  }
}

async function seedWorkspace(db: IdentityClient, merchantId: string) {
  await db.query(
    `INSERT INTO merchant_currencies (merchant_id, currency)
     VALUES ($1, 'EUR'), ($1, 'USD')`,
    [merchantId],
  )
  const accounts = await db.query<{ id: string; currency: 'EUR' | 'USD' }>(
    `INSERT INTO receiving_accounts (merchant_id, currency, iban, bic, label)
     VALUES ($1, 'EUR', $2, $4, 'Synthetic EUR account'),
            ($1, 'USD', $3, $4, 'Synthetic USD account')
     RETURNING id, currency`,
    [merchantId, fakeEurIban, fakeUsdIban, fakeBic],
  )
  const accountByCurrency = new Map(
    accounts.rows.map((account) => [account.currency, account.id]),
  )
  const eurAccount = accountByCurrency.get('EUR')
  const usdAccount = accountByCurrency.get('USD')
  if (!eurAccount || !usdAccount)
    throw new Error('Demo accounts were not seeded')
  await db.query(
    `UPDATE merchant_currencies SET enabled = true, default_account_id = account.id
     FROM receiving_accounts account
     WHERE merchant_currencies.merchant_id = $1
       AND merchant_currencies.merchant_id = account.merchant_id
       AND merchant_currencies.currency = account.currency`,
    [merchantId],
  )
  await db.query(
    `INSERT INTO merchant_deposit_policies (merchant_id, policy)
     VALUES ($1, '{"timezone":"Europe/Madrid","auto":{},"fees":{},"fx":[]}')`,
    [merchantId],
  )

  const pending = await addDeposit(db, {
    merchantId,
    currency: 'EUR',
    accountId: eurAccount,
    amount: 12500,
    orderReference: 'DEMO-EUR-REVIEW',
    customerReference: 'SYNTHETIC-EUR-001',
    state: 'created',
  })
  const matched = await addDeposit(db, {
    merchantId,
    currency: 'USD',
    accountId: usdAccount,
    amount: 8400,
    orderReference: 'DEMO-USD-MATCHED',
    customerReference: 'SYNTHETIC-USD-002',
    state: 'confirmed',
  })
  const discrepancy = await addDeposit(db, {
    merchantId,
    currency: 'USD',
    accountId: usdAccount,
    amount: 11900,
    orderReference: 'DEMO-USD-DISCREPANCY',
    customerReference: 'SYNTHETIC-USD-003',
    state: 'pre-confirmed',
  })

  await db.query(
    `INSERT INTO deposit_proofs
       (id, deposit_id, fingerprint, content_type, size_bytes, status, outcome, assessment)
     VALUES ($1, $2, $3, 'application/pdf', 190, 'assessed', 'credible', $4)`,
    [
      randomUUID(),
      pending.id,
      '0'.repeat(64),
      'Synthetic demo proof. No payment was made.',
    ],
  )
  await addReceipt(db, {
    merchantId,
    deposit: matched,
    accountIban: fakeUsdIban,
    amount: 8400,
    status: 'matched',
    allocated: true,
  })
  await addReceipt(db, {
    merchantId,
    deposit: discrepancy,
    accountIban: fakeUsdIban,
    amount: 10900,
    status: 'shortfall',
    allocated: false,
  })
}

async function addDeposit(
  db: IdentityClient,
  data: {
    merchantId: string
    currency: 'EUR' | 'USD'
    accountId: string
    amount: number
    orderReference: string
    customerReference: string
    state: 'created' | 'confirmed' | 'pre-confirmed'
  },
) {
  const iban = data.currency === 'EUR' ? fakeEurIban : fakeUsdIban
  const id = randomUUID()
  const transferReference = `DEMO-${data.currency}-${id.replaceAll('-', '').slice(0, 12).toUpperCase()}`
  await db.query(
    `INSERT INTO deposits
       (id, merchant_id, order_reference, customer_reference, amount_minor, currency,
        receiving_account_id, iban, bic, account_label, transfer_reference, state,
        preconfirmed_at, confirmation_kind)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
        CASE WHEN $12 = 'pre-confirmed' THEN now() END,
        CASE WHEN $12 = 'confirmed' THEN 'exact' END)`,
    [
      id,
      data.merchantId,
      data.orderReference,
      data.customerReference,
      data.amount,
      data.currency,
      data.accountId,
      iban,
      fakeBic,
      `Synthetic ${data.currency} account`,
      transferReference,
      data.state,
    ],
  )
  await db.query(
    `INSERT INTO deposit_events (merchant_id, deposit_id, actor, action, detail)
     VALUES ($1, $2, 'demo-seed', 'created', 'Synthetic demo deposit')`,
    [data.merchantId, id],
  )
  return { id, transferReference, amount: data.amount }
}

async function addReceipt(
  db: IdentityClient,
  data: {
    merchantId: string
    deposit: { id: string; transferReference: string; amount: number }
    accountIban: string
    amount: number
    status: 'matched' | 'shortfall'
    allocated: boolean
  },
) {
  await db.query(
    `INSERT INTO bank_receipts
       (merchant_id, external_id, fingerprint, reference, iban, amount_minor,
        currency, received_at, candidate_id, allocated_id, status, actor)
     VALUES ($1, $2, $3, $4, $5, $6, 'USD', now() - interval '1 hour', $7, $8, $9, 'demo-simulator')`,
    [
      data.merchantId,
      `DEMO-RECEIPT-${randomUUID()}`,
      randomUUID(),
      data.deposit.transferReference,
      data.accountIban,
      data.amount,
      data.deposit.id,
      data.allocated ? data.deposit.id : null,
      data.status,
    ],
  )
}

async function deleteWorkspaceData(db: IdentityClient, merchantId: string) {
  await db.query(
    `DELETE FROM deposit_review_leases WHERE deposit_id IN
       (SELECT id FROM deposits WHERE merchant_id = $1)`,
    [merchantId],
  )
  await db.query('DELETE FROM deposit_events WHERE merchant_id = $1', [
    merchantId,
  ])
  await db.query('DELETE FROM bank_receipts WHERE merchant_id = $1', [
    merchantId,
  ])
  await db.query(
    `DELETE FROM deposit_proofs WHERE deposit_id IN
       (SELECT id FROM deposits WHERE merchant_id = $1)`,
    [merchantId],
  )
  await db.query('DELETE FROM deposit_requests WHERE merchant_id = $1', [
    merchantId,
  ])
  await db.query('DELETE FROM deposits WHERE merchant_id = $1', [merchantId])
  await db.query('DELETE FROM merchant_api_keys WHERE merchant_id = $1', [
    merchantId,
  ])
  await db.query(
    'DELETE FROM merchant_configuration_events WHERE merchant_id = $1',
    [merchantId],
  )
  await db.query('DELETE FROM routing_rules WHERE merchant_id = $1', [
    merchantId,
  ])
  await db.query(
    'UPDATE merchant_currencies SET default_account_id = NULL, enabled = false WHERE merchant_id = $1',
    [merchantId],
  )
  await db.query('DELETE FROM receiving_accounts WHERE merchant_id = $1', [
    merchantId,
  ])
  await db.query('DELETE FROM merchant_currencies WHERE merchant_id = $1', [
    merchantId,
  ])
  await db.query(
    'DELETE FROM merchant_deposit_policies WHERE merchant_id = $1',
    [merchantId],
  )
}

async function removeWorkspace(db: IdentityClient, sessionDigest: string) {
  const result = await db.query<{ merchant_id: string; user_id: string }>(
    `SELECT w.merchant_id, s.user_id FROM demo_workspaces w
     JOIN user_sessions s ON s.digest = w.session_digest
     WHERE w.session_digest = $1 FOR UPDATE OF w`,
    [sessionDigest],
  )
  const workspace = result.rows[0]
  if (!workspace) return
  await deleteWorkspaceData(db, workspace.merchant_id)
  await db.query('DELETE FROM user_links WHERE user_id = $1', [
    workspace.user_id,
  ])
  await db.query('DELETE FROM user_passkeys WHERE user_id = $1', [
    workspace.user_id,
  ])
  await db.query('DELETE FROM auth_challenges WHERE session_digest = $1', [
    sessionDigest,
  ])
  await db.query('DELETE FROM user_sessions WHERE digest = $1', [sessionDigest])
  await db.query('DELETE FROM merchant_users WHERE id = $1', [
    workspace.user_id,
  ])
  await db.query('DELETE FROM merchants WHERE id = $1', [workspace.merchant_id])
}
