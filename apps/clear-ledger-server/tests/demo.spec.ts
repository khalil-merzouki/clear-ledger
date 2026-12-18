import { aiGovernanceMigration } from '../src/ai-governance/migration'
import { reconciliationMigration } from '../src/deposit/reconciliation-migration'
import { merchantOnboardingMigration } from '../src/user-management/migrations/0007-merchant-onboarding'
import { randomUUID } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import {
  openBankingMigration,
  sandboxDemoMigration,
} from '../src/open-banking/migration'
import { expect, test } from '@playwright/test'
import type { QueryResultRow } from 'pg'
import { demoMigration } from '../src/demo/migration'
import { DemoController } from '../src/demo/demo.controller'
import { DemoService } from '../src/demo/demo.service'
import {
  activeReceivingAccountMigration,
  currencyReceivingAccountMigration,
  merchantConfigurationMigration,
} from '../src/merchant-configuration/migration'
import { ConfigurationService } from '../src/merchant-configuration/configuration.service'
import { depositMigration } from '../src/deposit/migration'
import {
  migrateIdentity,
  type IdentityDatabase,
} from '../src/user-management/database'
import { IdentityService } from '../src/user-management/identity.service'
import { userManagementMigration } from '../src/user-management/migrations/0001-user-management'
import { digest } from '../src/user-management/security'
import type { Operation, Role } from '../src/user-management/schemas'

const origin = 'http://localhost:8080'
let db: IdentityDatabase
let identity: IdentityService
let demo: DemoService
let controller: DemoController

function demoRequest(raw?: string) {
  return {
    headers: {
      origin,
      cookie: raw ? `clearledger_demo_session=${raw}` : '',
      'x-clearledger-demo-session': 'true',
    },
    ip: 'demo-client',
  }
}

function cookieResponse() {
  let value = ''
  return {
    value: () => value,
    response: {
      cookie(
        name: string,
        token: string,
        options: { httpOnly: boolean; sameSite: string },
      ) {
        expect(name).toBe('clearledger_demo_session')
        expect(options).toMatchObject({ httpOnly: true, sameSite: 'strict' })
        value = token
      },
      clearCookie(name: string) {
        expect(name).toBe('clearledger_demo_session')
        value = ''
      },
    },
  }
}

async function createSession() {
  const jar = cookieResponse()
  const user = await controller.start(demoRequest(), jar.response)
  return { user, raw: jar.value() }
}

async function completeDemoStep(
  session: Awaited<ReturnType<IdentityService['session']>>,
  operation: Operation,
) {
  const challenge = (await identity.startStep(session, operation, 'email')) as {
    id: string
    demoCode: string
  }
  expect(challenge.demoCode).toMatch(/^\d{6}$/)
  return identity.verifyCode(challenge.id, challenge.demoCode, 'step', session)
}

test.beforeEach(async () => {
  const engine = new PGlite()
  const query: IdentityDatabase['query'] = async <T extends QueryResultRow>(
    sql: string,
    parameters?: unknown[],
  ) => {
    if (
      sql === userManagementMigration ||
      sql === merchantConfigurationMigration ||
      sql === activeReceivingAccountMigration ||
      sql === depositMigration ||
      sql === merchantOnboardingMigration ||
      sql === currencyReceivingAccountMigration ||
      sql === demoMigration ||
      sql === openBankingMigration ||
      sql === sandboxDemoMigration ||
      sql === reconciliationMigration ||
      sql === aiGovernanceMigration
    ) {
      await engine.exec(sql)
      return { rows: [], rowCount: 0 }
    }
    const result = await engine.query<T>(sql, parameters)
    return {
      rows: result.rows,
      rowCount: result.rows.length || result.affectedRows || 0,
    }
  }
  db = {
    query,
    connect: async () => ({ query, release() {} }),
    end: () => engine.close(),
  }
  identity = new IdentityService(db, {
    async link() {
      return 'sent'
    },
    async code() {
      return 'sent'
    },
  })
  await migrateIdentity(db)
  demo = new DemoService(db)
  controller = new DemoController(demo, identity)
})

test.afterEach(async () => {
  demo.onModuleDestroy()
  await db.end()
})

test('creates an isolated seeded merchant and resumes the browser demo session', async () => {
  const first = await createSession()
  const firstAgain = cookieResponse()
  const resumed = await controller.start(
    demoRequest(first.raw),
    firstAgain.response,
  )
  const second = await createSession()

  expect(first.user).toMatchObject({
    isDemo: true,
    role: 'admin',
    merchant: { name: 'ClearLedger Demo' },
  })
  expect(resumed.merchant.id).toBe(first.user.merchant.id)
  expect(firstAgain.value()).toBe(first.raw)
  expect(second.user.merchant.id).not.toBe(first.user.merchant.id)

  const deposits = await db.query<{
    order_reference: string
    currency: string
    state: string
  }>(
    'SELECT order_reference, currency, state FROM deposits WHERE merchant_id = $1 ORDER BY order_reference',
    [first.user.merchant.id],
  )
  expect(deposits.rows).toHaveLength(3)
  expect(deposits.rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        order_reference: 'DEMO-EUR-REVIEW',
        currency: 'EUR',
        state: 'created',
      }),
      expect.objectContaining({
        order_reference: 'DEMO-USD-MATCHED',
        currency: 'USD',
        state: 'confirmed',
      }),
      expect.objectContaining({
        order_reference: 'DEMO-USD-DISCREPANCY',
        currency: 'USD',
        state: 'pre-confirmed',
      }),
    ]),
  )
  const accounts = await db.query<{ currency: string; iban: string }>(
    'SELECT currency, iban FROM receiving_accounts WHERE merchant_id = $1 ORDER BY currency',
    [first.user.merchant.id],
  )
  expect(accounts.rows).toEqual([
    { currency: 'EUR', iban: 'ZZ00DEMO00000000000001' },
    { currency: 'USD', iban: 'ZZ00DEMO00000000000002' },
  ])
})

test('rate limits repeated anonymous demo session creation by address', async () => {
  for (let index = 0; index < 10; index += 1) await createSession()
  const jar = cookieResponse()
  await expect(
    controller.start(demoRequest(), jar.response),
  ).rejects.toMatchObject({ status: 429 })
})

test('switches effective role with an operation-scoped simulated code only for that session', async () => {
  const first = await createSession()
  const second = await createSession()
  const firstSession = await identity.session(first.raw)
  const grant = await completeDemoStep(firstSession, {
    kind: 'demo-role',
    role: 'agent',
  })
  const updated = await controller.switchRole(demoRequest(first.raw), {
    role: 'agent',
    grant,
  })

  expect(updated.role).toBe('agent')
  expect((await identity.session(second.raw)).role).toBe('admin')
  const storedUser = await db.query<{ role: Role }>(
    'SELECT role FROM merchant_users WHERE id = $1',
    [firstSession.id],
  )
  expect(storedUser.rows[0].role).toBe('admin')
  await expect(
    controller.switchRole(demoRequest(first.raw), { role: 'agent', grant }),
  ).rejects.toThrow()
  await expect(
    identity.startStep(
      firstSession,
      {
        kind: 'change-role',
        userId: firstSession.id,
        role: 'supervisor',
      },
      'email',
    ),
  ).rejects.toThrow()
})

test('blocks demo writes to user and merchant configuration records', async () => {
  const workspace = await createSession()
  const session = await identity.session(workspace.raw)
  const configuration = new ConfigurationService(db)

  await expect(
    identity.invite(session, `new-${randomUUID()}@example.test`, 'agent'),
  ).rejects.toThrow()
  await expect(
    configuration.change(
      session,
      {
        kind: 'retire-account',
        currency: 'EUR',
        accountId: randomUUID(),
        revision: 0,
      },
      'invalid-grant',
    ),
  ).rejects.toThrow()
  const users = await db.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM merchant_users WHERE merchant_id = $1',
    [session.merchant_id],
  )
  expect(users.rows[0].count).toBe(1)
})

test('restart restores seeded data and admin role, and expiration removes the workspace', async () => {
  const workspace = await createSession()
  const session = await identity.session(workspace.raw)
  const grant = await completeDemoStep(session, {
    kind: 'demo-role',
    role: 'supervisor',
  })
  await controller.switchRole(demoRequest(workspace.raw), {
    role: 'supervisor',
    grant,
  })
  await db.query(
    "UPDATE deposits SET state = 'failed' WHERE merchant_id = $1",
    [session.merchant_id],
  )

  const restarted = await controller.restart(demoRequest(workspace.raw))
  expect(restarted.role).toBe('admin')
  const states = await db.query<{ state: string }>(
    'SELECT state FROM deposits WHERE merchant_id = $1',
    [session.merchant_id],
  )
  expect(states.rows.map(({ state }) => state).sort()).toEqual([
    'confirmed',
    'created',
    'pre-confirmed',
  ])

  await db.query(
    "UPDATE user_sessions SET last_seen_at = now() - interval '31 minutes' WHERE digest = $1",
    [digest(workspace.raw)],
  )
  await demo.cleanupExpired()
  await expect(identity.session(workspace.raw)).rejects.toThrow()
  const deleted = await db.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM merchants WHERE id = $1',
    [session.merchant_id],
  )
  expect(deleted.rows[0].count).toBe(0)
})
