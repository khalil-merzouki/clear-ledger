import { investigateWithAgent } from '../src/deposit/reconciliation-agent'
import { AiGovernanceController } from '../src/ai-governance/controller'
import { PaidAiExecution } from '../src/ai-governance/execution'
import {
  admitAiExecution,
  aiOperatorStatistics,
  aiWorkspaceUsage,
  monthlyBudgetNanos,
  recoverExpiredAiExecutions,
  settleAiExecution,
  updateAiQuotas,
} from '../src/ai-governance/ledger'
import { aiGovernanceMigration } from '../src/ai-governance/migration'
import { openAiPlan } from '../src/ai-governance/models'
import { processReconciliationInvestigation } from '../src/deposit/reconciliation-investigations'
import { reconciliationMigration } from '../src/deposit/reconciliation-migration'
import { merchantOnboardingMigration } from '../src/user-management/migrations/0007-merchant-onboarding'
import {
  openBankingMigration,
  sandboxDemoMigration,
} from '../src/open-banking/migration'
import { BankConnections } from '../src/open-banking/connections'
import { OpenBankingController } from '../src/open-banking/controller'
import { PlaidSandbox } from '../src/open-banking/plaid'
import { BankSync } from '../src/open-banking/sync'
import {
  SandboxDemo,
  SandboxDemoController,
} from '../src/open-banking/sandbox-demo'
import { firstValueFrom } from 'rxjs'
import {
  DepositOperationsController,
  MerchantDepositController,
} from '../src/deposit/controllers'
import { MerchantCredentials } from '../src/deposit/credentials'
import { DepositService } from '../src/deposit/deposit.service'
import { ProofService } from '../src/deposit/proofs'
import {
  ReconciliationService,
  classifyReceipt,
} from '../src/deposit/reconciliation'
import {
  defaultPolicy,
  type DepositPolicy,
  type SensitiveChange,
} from '../src/deposit/schemas'
import { depositById, type ReceiptRow } from '../src/deposit/store'
import {
  dispatchDepositJobs,
  handleDepositJob,
  handleInvestigationJob,
} from '../src/deposit/worker'
import { assessProof } from '../src/deposit/proof-assessment'
import { depositMigration } from '../src/deposit/migration'
import { demoMigration } from '../src/demo/migration'
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
} from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { expect, test } from '@playwright/test'
import { isoCBOR } from '@simplewebauthn/server/helpers'
import type { QueryResultRow } from 'pg'
import {
  migrateIdentity,
  transaction,
  type IdentityDatabase,
} from '../src/user-management/database'
import { IdentityController } from '../src/user-management/identity.controller'
import { IdentityService } from '../src/user-management/identity.service'
import { ConfigurationController } from '../src/merchant-configuration/configuration.controller'
import {
  ConfigurationService,
  resolveReceivingAccount,
} from '../src/merchant-configuration/configuration.service'
import { configurationChangeSchema } from '../src/merchant-configuration/schemas'
import type { z } from 'zod'
import {
  activeReceivingAccountMigration,
  currencyReceivingAccountMigration,
  merchantConfigurationMigration,
} from '../src/merchant-configuration/migration'
import { userManagementMigration } from '../src/user-management/migrations/0001-user-management'
import { OnboardingService } from '../src/user-management/onboarding.service'
import { provisionFirstAdmin } from '../src/user-management/provision'
import type { Operation } from '../src/user-management/schemas'
import {
  authConfiguration,
  digest,
  equalDigest,
  token,
} from '../src/user-management/security'

const origin = 'http://localhost:8080'
const email = 'owner@merchant.example'
const staffEmail = 'agent@merchant.example'
const otherEmail = 'owner@second.example'
const password = 'solstice route paperclip'
const nextPassword = 'frosted paper and string'
const request = { headers: { origin }, ip: 'test-client' }
const merchant = { slug: 'merchant', name: 'First merchant' }
let service: IdentityService
let controller: IdentityController
let db: IdentityDatabase
let links: { kind: string; email: string; raw: string }[]
let codes: { kind: string; email: string; code: string }[]
let linkDelivery: 'sent' | 'retry'

function inboxLink(kind: string, recipient: string) {
  const message = [...links]
    .reverse()
    .find((entry) => entry.kind === kind && entry.email === recipient)
  if (!message) throw new Error('Missing link for ' + recipient)
  return message.raw
}

function inboxCode(kind: string, recipient: string) {
  const message = [...codes]
    .reverse()
    .find((entry) => entry.kind === kind && entry.email === recipient)
  if (!message) throw new Error('Missing code for ' + recipient)
  return message.code
}

function cookieJar() {
  let value = ''
  return {
    request: () => ({
      ...request,
      headers: { origin, cookie: 'other=1; clearledger_session=' + value },
    }),
    token: () => value,
    response: {
      cookie(
        name: string,
        token: string,
        options: { httpOnly: boolean; sameSite: string },
      ) {
        expect(name).toBe('clearledger_session')
        expect(options).toMatchObject({ httpOnly: true, sameSite: 'strict' })
        value = token
      },
      clearCookie() {
        value = ''
      },
    },
  }
}

function signupCookieJar() {
  const values = new Map<string, string>()
  return {
    request: () => ({
      ...request,
      headers: {
        origin,
        cookie: [...values].map(([key, value]) => key + '=' + value).join('; '),
      },
    }),
    response: {
      cookie(
        name: string,
        value: string,
        options: { httpOnly: boolean; sameSite: string },
      ) {
        expect(options).toMatchObject({ httpOnly: true, sameSite: 'strict' })
        values.set(name, value)
      },
      clearCookie(name: string) {
        values.delete(name)
      },
    },
  }
}

async function signIn(recipient = email, secret = password) {
  const { id } = await controller.startPassword(request, {
    email: recipient,
    password: secret,
  })
  const session = cookieJar()
  await controller.verifyLogin(request, session.response, {
    id,
    code: inboxCode('login', recipient),
  })
  return session
}

async function grant(
  session: ReturnType<typeof cookieJar>,
  operation:
    | Exclude<Operation, { kind: 'merchant-configuration' }>
    | { kind: 'merchant-configuration'; change: ConfigurationInput },
  recipient = email,
) {
  const { id } = await controller.step(session.request(), {
    operation,
    method: 'email',
  })
  return (
    await controller.verifyStepEmail(session.request(), {
      id,
      code: inboxCode('step', recipient),
    })
  ).grant
}

test.beforeEach(async () => {
  const engine = new PGlite()
  const query: IdentityDatabase['query'] = async <T extends QueryResultRow>(
    sql: string,
    args?: unknown[],
  ) => {
    if (
      sql === userManagementMigration ||
      sql === merchantConfigurationMigration ||
      sql === activeReceivingAccountMigration ||
      sql === depositMigration ||
      sql === merchantOnboardingMigration ||
      sql === demoMigration ||
      sql === currencyReceivingAccountMigration ||
      sql === openBankingMigration ||
      sql === sandboxDemoMigration ||
      sql === reconciliationMigration ||
      sql === aiGovernanceMigration
    ) {
      await engine.exec(sql)
      return { rows: [], rowCount: 0 }
    }
    const result = await engine.query<T>(sql, args)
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
  links = []
  codes = []
  linkDelivery = 'sent'
  const onboarding = new OnboardingService(db, {
    async onboarding(kind, email, raw) {
      links.push({ kind, email, raw: raw ?? '' })
      return linkDelivery
    },
    async code(kind, email, code) {
      codes.push({ kind, email, code })
      return 'sent'
    },
  })
  service = new IdentityService(
    db,
    {
      async link(kind, email, raw) {
        links.push({ kind, email, raw })
        return linkDelivery
      },
      async code(kind, email, code) {
        codes.push({ kind, email, code })
        return 'sent'
      },
    },
    onboarding,
  )
  controller = new IdentityController(service)
  await service.onModuleInit()
})

test.afterEach(async () => service.onModuleDestroy())

const signupMerchant = {
  name: 'Fictional Merchant',
  businessRegistrationNumber: 'SIM-100',
  accounts: [
    {
      currency: 'EUR',
      iban: 'NL87CLDG0000000001',
      bic: 'CLDGNL00',
      label: null,
    },
    {
      currency: 'USD',
      iban: 'NL60CLDG0000000002',
      bic: 'CLDGNL00',
      label: null,
    },
  ],
}

test('self-service signup verifies email, provisions the tenant, and enables invitations', async () => {
  const signup = signupCookieJar()
  const otherBrowser = signupCookieJar()
  await expect(
    controller.signup(
      { headers: { origin: 'https://untrusted.example' } },
      signup.response,
      { email, password },
    ),
  ).rejects.toThrow('Untrusted request origin')
  expect(
    await controller.signup(signup.request(), signup.response, {
      email: email.toUpperCase(),
      password,
    }),
  ).toEqual({ accepted: true })
  expect((await db.query('SELECT id FROM merchants')).rowCount).toBe(0)
  await expect(
    controller.createMerchant(
      signup.request(),
      signup.response,
      signupMerchant,
    ),
  ).rejects.toThrow()

  const initial = inboxLink('confirm', email)
  await db.query('UPDATE merchant_signups SET confirmation_expires_at = now()')
  await expect(
    controller.confirmSignup(signup.request(), signup.response, {
      token: initial,
    }),
  ).rejects.toThrow()
  await controller.resendSignup(request, { email })
  const replaced = inboxLink('confirm', email)
  await controller.resendSignup(request, { email })
  const current = inboxLink('confirm', email)
  expect(current).not.toBe(replaced)
  await expect(
    controller.confirmSignup(signup.request(), signup.response, {
      token: replaced,
    }),
  ).rejects.toThrow()
  expect(
    await controller.confirmSignup(
      otherBrowser.request(),
      otherBrowser.response,
      { token: current },
    ),
  ).toEqual({ passwordRequired: true })
  await expect(
    controller.confirmSignup(otherBrowser.request(), otherBrowser.response, {
      token: current,
      password: nextPassword,
    }),
  ).rejects.toThrow()
  expect(
    await controller.confirmSignup(signup.request(), signup.response, {
      token: current,
    }),
  ).toEqual({ passwordRequired: false })
  await expect(
    controller.confirmSignup(signup.request(), signup.response, {
      token: current,
    }),
  ).rejects.toThrow()
  expect(await controller.signupSetup(signup.request())).toEqual({ email })
  await expect(controller.current(signup.request())).rejects.toThrow()
  await expect(
    controller.createMerchant(signup.request(), signup.response, {
      ...signupMerchant,
      accounts: signupMerchant.accounts.slice(1),
    }),
  ).rejects.toThrow()
  await expect(
    controller.createMerchant(signup.request(), signup.response, {
      ...signupMerchant,
      accounts: [signupMerchant.accounts[0], signupMerchant.accounts[0]],
    }),
  ).rejects.toThrow()
  expect((await db.query('SELECT id FROM merchants')).rowCount).toBe(0)

  // A failure after the EUR account was written must roll back the entire workspace.
  await db.query(
    "ALTER TABLE receiving_accounts ADD CONSTRAINT test_reject_usd CHECK (currency <> 'USD')",
  )
  await expect(
    controller.createMerchant(
      signup.request(),
      signup.response,
      signupMerchant,
    ),
  ).rejects.toThrow('test_reject_usd')
  expect((await db.query('SELECT id FROM merchants')).rowCount).toBe(0)
  expect((await db.query('SELECT id FROM merchant_users')).rowCount).toBe(0)
  expect((await db.query('SELECT id FROM receiving_accounts')).rowCount).toBe(0)
  await db.query(
    'ALTER TABLE receiving_accounts DROP CONSTRAINT test_reject_usd',
  )

  const setupRequest = signup.request()
  expect(
    await controller.createMerchant(
      setupRequest,
      signup.response,
      signupMerchant,
    ),
  ).toEqual({ authenticated: true })
  await expect(
    controller.createMerchant(setupRequest, signup.response, signupMerchant),
  ).rejects.toThrow()
  const admin = await controller.current(signup.request())
  expect(admin).toMatchObject({
    email,
    status: 'active',
    role: 'admin',
    merchant: { name: signupMerchant.name },
  })
  expect(
    await resolveReceivingAccount(db, admin.merchant.id, 'USD'),
  ).toMatchObject(signupMerchant.accounts[1])
  expect(
    await resolveReceivingAccount(db, admin.merchant.id, 'CHF'),
  ).toMatchObject(signupMerchant.accounts[0])
  expect(
    (await db.query('SELECT business_registration_number FROM merchants')).rows,
  ).toEqual([{ business_registration_number: 'SIM-100' }])
  expect(
    await controller.invite(signup.request(), {
      email: staffEmail,
      role: 'agent',
    }),
  ).toMatchObject({ user: { status: 'pending', email: staffEmail } })
  expect(
    await controller.signup(otherBrowser.request(), otherBrowser.response, {
      email,
      password,
    }),
  ).toEqual({ accepted: true })
  expect(links.at(-1)).toMatchObject({ kind: 'existing', email })
})

test('verified signup resumes through sign-in, recovers its password, and expires', async () => {
  const signup = signupCookieJar()
  const resumed = signupCookieJar()
  await controller.signup(signup.request(), signup.response, {
    email,
    password,
  })
  expect(
    await controller.confirmSignup(resumed.request(), resumed.response, {
      token: inboxLink('confirm', email),
      password,
    }),
  ).toEqual({ passwordRequired: false })
  const expiry = async () =>
    (
      await db.query<{ expires_at: Date }>(
        'SELECT expires_at FROM merchant_signups WHERE email = $1',
        [email],
      )
    ).rows[0].expires_at
  const deadline = await expiry()
  expect(deadline.getTime() - Date.now()).toBeGreaterThan(23 * 60 * 60 * 1000)
  expect(deadline.getTime() - Date.now()).toBeLessThanOrEqual(
    24 * 60 * 60 * 1000,
  )
  await controller.requestReset(request, { email })
  const recovery = inboxLink('recover', email)
  await controller.recoverSignup(resumed.request(), resumed.response, {
    token: recovery,
    password: nextPassword,
  })
  expect(await expiry()).toEqual(deadline)
  await expect(
    controller.recoverSignup(resumed.request(), resumed.response, {
      token: recovery,
      password,
    }),
  ).rejects.toThrow()
  await expect(controller.signupSetup(resumed.request())).rejects.toThrow()

  const { id } = await controller.startPassword(request, {
    email,
    password: nextPassword,
  })
  await db.query(
    "UPDATE auth_challenges SET issued_at = now() - interval '61 seconds' WHERE id = $1",
    [id],
  )
  const priorCodes = codes.length
  await controller.resendLogin(request, { id })
  expect(codes.length).toBe(priorCodes + 1)
  expect(
    await controller.verifyLogin(request, resumed.response, {
      id,
      code: inboxCode('login', email),
    }),
  ).toEqual({ authenticated: false, setupRequired: true })
  expect(await controller.signupSetup(resumed.request())).toEqual({ email })
  await expect(controller.current(resumed.request())).rejects.toThrow()
  await db.query(
    'UPDATE merchant_signups SET expires_at = now() WHERE email = $1',
    [email],
  )
  await expect(controller.signupSetup(resumed.request())).rejects.toThrow()
  await expect(
    controller.createMerchant(
      resumed.request(),
      resumed.response,
      signupMerchant,
    ),
  ).rejects.toThrow()
  await controller.signup(signup.request(), signup.response, {
    email,
    password,
  })
  expect(
    await controller.confirmSignup(signup.request(), signup.response, {
      token: inboxLink('confirm', email),
    }),
  ).toEqual({ passwordRequired: false })
})

test('a team invitation takes precedence over a verified but incomplete signup', async () => {
  const initial = await provisionFirstAdmin(db, merchant, email)
  await controller.activate(request, { token: initial?.raw, password })
  const teamAdmin = await signIn()
  const signup = signupCookieJar()
  await controller.signup(signup.request(), signup.response, {
    email: staffEmail,
    password,
  })
  await controller.confirmSignup(signup.request(), signup.response, {
    token: inboxLink('confirm', staffEmail),
  })
  await controller.invite(teamAdmin.request(), {
    email: staffEmail,
    role: 'agent',
  })
  await expect(
    controller.createMerchant(
      signup.request(),
      signup.response,
      signupMerchant,
    ),
  ).rejects.toThrow()
  expect((await db.query('SELECT id FROM merchants')).rowCount).toBe(1)
  await controller.activate(request, {
    token: inboxLink('activation', staffEmail),
    password,
  })
  const agent = await signIn(staffEmail)
  expect(await controller.current(agent.request())).toMatchObject({
    role: 'agent',
    merchant: { name: merchant.name },
  })
})

test('invitation, activation, password and code sign-in, expiry and sign-out', async () => {
  await migrateIdentity(db)
  const first = await provisionFirstAdmin(db, merchant, email)
  const replacement = await provisionFirstAdmin(db, merchant, email)
  expect(first?.raw).not.toEqual(replacement?.raw)
  await expect(
    controller.activate(request, { token: first?.raw, password }),
  ).rejects.toThrow()
  await expect(
    controller.activate(request, {
      token: replacement?.raw,
      password: 'short',
    }),
  ).rejects.toThrow()
  await expect(
    controller.activate(
      { headers: { origin: 'https://untrusted.example' } },
      { token: replacement?.raw, password },
    ),
  ).rejects.toThrow('Untrusted request origin')
  await controller.activate(request, { token: replacement?.raw, password })
  await expect(
    controller.activate(request, { token: replacement?.raw, password }),
  ).rejects.toThrow()
  expect(await provisionFirstAdmin(db, merchant, email)).toBeNull()
  await expect(provisionFirstAdmin(db, merchant, otherEmail)).rejects.toThrow()
  await expect(
    provisionFirstAdmin(db, { ...merchant, slug: 'other' }, email),
  ).rejects.toThrow()

  for (const credentials of [
    { email: 'unknown@merchant.example', password },
    { email, password: nextPassword },
  ]) {
    await expect(
      controller.startPassword(request, credentials),
    ).rejects.toMatchObject({
      status: 401,
      message: 'Incorrect email or password.',
    })
  }
  expect(codes).toHaveLength(0)
  expect(
    (
      await db.query(
        "SELECT id FROM auth_challenges WHERE kind = 'login-email'",
      )
    ).rows,
  ).toHaveLength(0)
  expect(await controller.resendLogin(request, { id: randomUUID() })).toEqual({
    accepted: true,
  })
  const { id } = await controller.startPassword(request, {
    email: email.toUpperCase(),
    password,
  })
  const previous = inboxCode('login', email)
  await controller.resendLogin(request, { id })
  expect(codes).toHaveLength(1)
  await db.query(
    "UPDATE auth_challenges SET issued_at = now() - interval '61 seconds' WHERE id = $1",
    [id],
  )
  await controller.resendLogin(request, { id })
  expect(codes).toHaveLength(2)
  const code = inboxCode('login', email)
  const invalid =
    code === previous ? (code === '123456' ? '123457' : '123456') : previous
  const session = cookieJar()
  await expect(
    controller.verifyLogin(request, session.response, { id, code: invalid }),
  ).rejects.toThrow()
  await controller.verifyLogin(request, session.response, { id, code })
  await expect(
    controller.verifyLogin(request, session.response, { id, code }),
  ).rejects.toThrow()
  expect(await controller.current(session.request())).toMatchObject({
    email,
    role: 'admin',
  })
  const idle = await signIn()
  await db.query(
    "UPDATE user_sessions SET last_seen_at = now() - interval '16 minutes' WHERE digest = $1",
    [digest(idle.token())],
  )
  await expect(controller.current(idle.request())).rejects.toThrow()
  const old = await signIn()
  await db.query(
    "UPDATE user_sessions SET created_at = now() - interval '9 hours' WHERE digest = $1",
    [digest(old.token())],
  )
  await expect(controller.current(old.request())).rejects.toThrow()
  const saved = session.request()
  await controller.logout(saved, session.response)
  expect(session.token()).toBe('')
  await expect(controller.current(saved)).rejects.toThrow()
  await controller.logout(request, session.response)
  await expect(controller.current(request)).rejects.toThrow()

  const locked = await controller.startPassword(request, { email, password })
  const validCode = inboxCode('login', email)
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await expect(
      controller.verifyLogin(request, session.response, {
        id: locked.id,
        code: validCode === '123456' ? '123457' : '123456',
      }),
    ).rejects.toThrow()
  }
  await expect(
    controller.verifyLogin(request, session.response, {
      id: locked.id,
      code: validCode,
    }),
  ).rejects.toThrow()
})

test('admin operations are tenant and operation scoped and preserve the last active admin', async () => {
  const owner = await provisionFirstAdmin(db, merchant, email)
  await controller.activate(request, { token: owner?.raw, password })
  const other = await provisionFirstAdmin(
    db,
    { slug: 'second', name: 'Second merchant' },
    otherEmail,
  )
  await controller.activate(request, { token: other?.raw, password })
  const admin = await signIn()
  const foreign = await signIn(otherEmail)
  const [ownerUser] = await controller.users(admin.request())
  const [foreignUser] = await controller.users(foreign.request())
  await expect(
    controller.step(admin.request(), {
      operation: { kind: 'disable-user', userId: foreignUser.id },
      method: 'email',
    }),
  ).rejects.toThrow()
  await expect(
    controller.resendInvitation(admin.request(), foreignUser.id),
  ).rejects.toThrow()

  linkDelivery = 'retry'
  const invited = await controller.invite(admin.request(), {
    email: staffEmail,
    role: 'agent',
  })
  expect(invited.delivery).toBe('retry')
  const obsolete = inboxLink('activation', staffEmail)
  await expect(
    controller.invite(admin.request(), { email: staffEmail, role: 'agent' }),
  ).rejects.toThrow()
  linkDelivery = 'sent'
  expect(
    await controller.resendInvitation(admin.request(), invited.user.id),
  ).toEqual({ delivery: 'sent' })
  await expect(
    controller.activate(request, { token: obsolete, password }),
  ).rejects.toThrow()
  await controller.requestReset(request, { email: staffEmail })
  expect(links.filter((link) => link.kind === 'reset')).toHaveLength(0)
  await controller.activate(request, {
    token: inboxLink('activation', staffEmail),
    password,
  })
  const staff = await signIn(staffEmail)
  await expect(controller.users(staff.request())).rejects.toThrow()
  await expect(
    controller.invite(staff.request(), { email: otherEmail, role: 'agent' }),
  ).rejects.toThrow()
  await expect(
    controller.step(staff.request(), {
      operation: { kind: 'invite-admin', email: otherEmail },
      method: 'email',
    }),
  ).rejects.toThrow()
  await expect(
    controller.resendInvitation(admin.request(), invited.user.id),
  ).rejects.toThrow()

  const promote = {
    kind: 'change-role',
    userId: invited.user.id,
    role: 'supervisor',
  } as const
  const promoteGrant = await grant(admin, promote)
  await expect(
    controller.role(foreign.request(), invited.user.id, {
      grant: promoteGrant,
      role: 'supervisor',
    }),
  ).rejects.toThrow()
  await expect(
    controller.role(admin.request(), invited.user.id, {
      grant: promoteGrant,
      role: 'admin',
    }),
  ).rejects.toThrow()
  await expect(
    controller.role(admin.request(), invited.user.id, {
      grant: promoteGrant,
      role: 'supervisor',
    }),
  ).resolves.toMatchObject({ role: 'supervisor' })
  await expect(
    controller.role(admin.request(), invited.user.id, {
      grant: promoteGrant,
      role: 'supervisor',
    }),
  ).rejects.toThrow()
  expect(await controller.current(staff.request())).toMatchObject({
    role: 'supervisor',
  })

  const keep = await grant(admin, {
    kind: 'change-role',
    userId: ownerUser.id,
    role: 'agent',
  })
  await expect(
    controller.role(admin.request(), ownerUser.id, {
      grant: keep,
      role: 'agent',
    }),
  ).rejects.toThrow('active administrator')
  const keepEnabled = await grant(admin, {
    kind: 'disable-user',
    userId: ownerUser.id,
  })
  await expect(
    controller.status(admin.request(), ownerUser.id, {
      grant: keepEnabled,
      status: 'disabled',
    }),
  ).rejects.toThrow('active administrator')
  const disable = await grant(admin, {
    kind: 'disable-user',
    userId: invited.user.id,
  })
  await controller.status(admin.request(), invited.user.id, {
    grant: disable,
    status: 'disabled',
  })
  await expect(controller.current(staff.request())).rejects.toThrow()
  await expect(
    controller.status(admin.request(), invited.user.id, {
      grant: disable,
      status: 'disabled',
    }),
  ).rejects.toThrow()
  const reactivate = await grant(admin, {
    kind: 'reactivate-user',
    userId: invited.user.id,
  })
  await controller.status(admin.request(), invited.user.id, {
    grant: reactivate,
    status: 'active',
  })
  await signIn(staffEmail)
  const reset = await grant(admin, {
    kind: 'reset-user',
    userId: invited.user.id,
  })
  await controller.adminReset(admin.request(), invited.user.id, {
    grant: reset,
  })
  await controller.reset(request, cookieJar().response, {
    token: inboxLink('reset', staffEmail),
    password: nextPassword,
  })
  await signIn(staffEmail, nextPassword)
  const adminEmail = 'backup@merchant.example'
  const adminInvite = { kind: 'invite-admin', email: adminEmail } as const
  await expect(
    controller.invite(admin.request(), { email: adminEmail, role: 'admin' }),
  ).rejects.toThrow()
  const adminGrant = await grant(admin, adminInvite)
  await controller.invite(admin.request(), {
    email: adminEmail,
    role: 'admin',
    grant: adminGrant,
  })
  expect(await controller.users(admin.request())).toHaveLength(3)
  expect(await controller.users(foreign.request())).toHaveLength(1)
})

test('fresh verification can be resent or withdrawn and password change rotates sessions', async () => {
  const link = await provisionFirstAdmin(db, merchant, email)
  await controller.activate(request, { token: link?.raw, password })
  const session = await signIn()
  const another = await signIn()
  const operation = { kind: 'change-password' } as const
  const challenge = await controller.step(session.request(), {
    operation,
    method: 'email',
  })
  await expect(
    controller.verifyStepEmail(another.request(), {
      id: challenge.id,
      code: inboxCode('step', email),
    }),
  ).rejects.toThrow()
  expect(
    await controller.resendStep(session.request(), { id: challenge.id }),
  ).toEqual({ delivery: 'retry' })
  await db.query(
    "UPDATE auth_challenges SET issued_at = now() - interval '1 minute' WHERE id = $1",
    [challenge.id],
  )
  expect(
    await controller.resendStep(session.request(), { id: challenge.id }),
  ).toEqual({ delivery: 'sent' })
  await controller.cancelStep(session.request(), { id: challenge.id })
  await expect(
    controller.verifyStepEmail(session.request(), {
      id: challenge.id,
      code: inboxCode('step', email),
    }),
  ).rejects.toThrow()
  const withdrawn = await grant(session, operation)
  await controller.cancelStep(session.request(), { grant: withdrawn })
  await expect(
    controller.changePassword(session.request(), session.response, {
      grant: withdrawn,
      password: nextPassword,
    }),
  ).rejects.toThrow()
  const allowed = await grant(session, operation)
  const before = session.request()
  await controller.changePassword(before, session.response, {
    grant: allowed,
    password: nextPassword,
  })
  await expect(controller.current(before)).rejects.toThrow()
  await expect(controller.current(another.request())).rejects.toThrow()
  await controller.current(session.request())
  await controller.requestReset(request, { email })
  const reset = inboxLink('reset', email)
  await db.query(
    "UPDATE user_links SET expires_at = now() - interval '1 second' WHERE digest = $1",
    [digest(reset)],
  )
  await expect(
    controller.reset(request, session.response, { token: reset, password }),
  ).rejects.toThrow()
  expect(
    authConfiguration({
      APP_ORIGIN: 'https://merchant.example',
      AUTH_CODE_SECRET: 'x'.repeat(32),
    }),
  ).toMatchObject({ rpId: 'merchant.example', secure: true })
  expect(() =>
    authConfiguration({ APP_ORIGIN: 'https://merchant.example' }),
  ).toThrow()
  expect(equalDigest('00', '0011')).toBe(false)
})

function authenticator() {
  const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = key.publicKey.export({ format: 'jwk' })
  const cred = randomBytes(32)
  const id = cred.toString('base64url')
  const base = { id, rawId: id, type: 'public-key', clientExtensionResults: {} }
  const hash = (value: string | Buffer) =>
    createHash('sha256').update(value).digest()
  const rp = hash('localhost')
  const client = (type: string, challenge: string, clientOrigin = origin) =>
    Buffer.from(
      JSON.stringify({
        type,
        challenge,
        origin: clientOrigin,
        crossOrigin: false,
      }),
    )
  return {
    id,
    registration(challenge: string, clientOrigin = origin) {
      const cose = isoCBOR.encode(
        new Map<number, number | Uint8Array>([
          [1, 2],
          [3, -7],
          [-1, 1],
          [-2, new Uint8Array(Buffer.from(jwk.x ?? '', 'base64url'))],
          [-3, new Uint8Array(Buffer.from(jwk.y ?? '', 'base64url'))],
        ]),
      )
      const authData = new Uint8Array(
        Buffer.concat([
          rp,
          Buffer.of(0x45),
          Buffer.alloc(20),
          Buffer.of(0, cred.length),
          cred,
          cose,
        ]),
      )
      const attestation = isoCBOR.encode(
        new Map<string, string | Uint8Array | Map<string, never>>([
          ['fmt', 'none'],
          ['authData', authData],
          ['attStmt', new Map<string, never>()],
        ]),
      )
      return {
        ...base,
        response: {
          clientDataJSON: client(
            'webauthn.create',
            challenge,
            clientOrigin,
          ).toString('base64url'),
          attestationObject: Buffer.from(attestation).toString('base64url'),
          transports: ['internal'],
        },
      }
    },
    assertion(challenge: string, counter: number) {
      const clientData = client('webauthn.get', challenge)
      const count = Buffer.alloc(4)
      count.writeUInt32BE(counter)
      const data = Buffer.concat([rp, Buffer.of(5), count])
      return {
        ...base,
        response: {
          clientDataJSON: clientData.toString('base64url'),
          authenticatorData: data.toString('base64url'),
          signature: sign(
            'sha256',
            Buffer.concat([data, hash(clientData)]),
            key.privateKey,
          ).toString('base64url'),
        },
      }
    },
  }
}

test('email-first passkeys are verified against the selected account and revoked by reset', async () => {
  const link = await provisionFirstAdmin(db, merchant, email)
  await controller.activate(request, { token: link?.raw, password })
  const session = await signIn()
  const key = authenticator()
  const label = 'Notebook'
  const operation = { kind: 'add-passkey', label } as const
  await expect(
    controller.registerOptions(session.request(), { label, grant: token() }),
  ).rejects.toThrow()
  const setup = await grant(session, operation)
  const options = await controller.registerOptions(session.request(), {
    label,
    grant: setup,
  })
  expect(options.options.rp.id).toBe('localhost')
  const enrollment = { id: options.id, label, grant: setup }
  await expect(
    controller.register(session.request(), {
      ...enrollment,
      credential: key.registration(
        options.options.challenge,
        'https://unexpected.example',
      ),
    }),
  ).rejects.toThrow('could not be registered')
  await expect(
    controller.register(session.request(), {
      ...enrollment,
      credential: key.registration(options.options.challenge),
    }),
  ).resolves.toMatchObject({ label, id: key.id })
  await expect(
    controller.register(session.request(), {
      ...enrollment,
      credential: key.registration(options.options.challenge),
    }),
  ).rejects.toThrow()
  expect(await controller.listPasskeys(session.request())).toHaveLength(1)

  const unknown = await controller.startPasskey(request, {
    email: 'missing@merchant.example',
  })
  const login = await controller.startPasskey(request, { email })
  expect(unknown.options.allowCredentials).toEqual(
    login.options.allowCredentials,
  )
  const signed = cookieJar()
  await expect(
    controller.verifyPasskey(request, signed.response, {
      id: unknown.id,
      credential: key.assertion(unknown.options.challenge, 1),
    }),
  ).rejects.toThrow()
  await controller.verifyPasskey(request, signed.response, {
    id: login.id,
    credential: key.assertion(login.options.challenge, 1),
  })
  expect(await controller.current(signed.request())).toMatchObject({ email })
  const step = await controller.step(signed.request(), {
    operation: { kind: 'change-password' },
    method: 'passkey',
  })
  if (!('options' in step)) throw new Error('Missing passkey challenge')
  const passwordChange = await controller.verifyStepPasskey(signed.request(), {
    id: step.id,
    credential: key.assertion(step.options.challenge, 2),
  })
  await controller.changePassword(signed.request(), signed.response, {
    grant: passwordChange.grant,
    password: nextPassword,
  })
  expect(await controller.listPasskeys(signed.request())).toHaveLength(1)
  const removal = await grant(signed, {
    kind: 'remove-passkey',
    credentialId: key.id,
  })
  await controller.removePasskey(signed.request(), key.id, { grant: removal })
  expect(await controller.listPasskeys(signed.request())).toHaveLength(0)
  const enrollAgain = await grant(signed, operation)
  const again = await controller.registerOptions(signed.request(), {
    label,
    grant: enrollAgain,
  })
  await controller.register(signed.request(), {
    id: again.id,
    grant: enrollAgain,
    label,
    credential: key.registration(again.options.challenge),
  })
  await controller.requestReset(request, { email })
  const before = signed.request()
  await controller.reset(request, signed.response, {
    token: inboxLink('reset', email),
    password,
  })
  await expect(controller.current(before)).rejects.toThrow()
  const recovered = await signIn()
  expect(await controller.listPasskeys(recovered.request())).toHaveLength(0)
})

type ConfigurationInput = z.input<typeof configurationChangeSchema>
type ChangeForTest<T = ConfigurationInput> = T extends { revision: number }
  ? Omit<T, 'revision' | 'currency'>
  : never

function openConfiguration() {
  return new ConfigurationController(new ConfigurationService(db), service)
}

async function activateOwner() {
  const link = await provisionFirstAdmin(db, merchant, email)
  await controller.activate(request, { token: link?.raw, password })
  return signIn()
}

const firstBank = {
  iban: 'nl91 abna 0417 1643 00',
  bic: 'abna nl 2a',
  label: 'Main account',
}
const secondBank = {
  iban: 'GB82WEST12345698765432',
  bic: 'WESTGB22',
  label: 'Routing account',
}

async function changeAccount(
  admin: Owner,
  currency: ConfigurationInput['currency'],
  details: ChangeForTest,
) {
  const cfg = openConfiguration()
  const request = admin.request()
  const configuration = (await cfg.list(request)).find(
    (entry) => entry.currency === currency,
  )!
  const change = { ...details, currency, revision: configuration.revision }
  const proof = await grant(admin, { kind: 'merchant-configuration', change })
  const body = { change, grant: proof }
  return change.kind === 'add-account'
    ? cfg.addAccount(request, currency, body)
    : cfg.updateAccount(request, currency, change.accountId, body)
}

test('verifies one current account per currency, retires non-EUR accounts, and replaces EUR atomically', async () => {
  const admin = await activateOwner()
  const { merchant_id: merchantId } = await service.session(admin.token())
  const apply = (
    currency: ConfigurationInput['currency'],
    details: ChangeForTest,
  ) => changeAccount(admin, currency, details)
  const resolve = (currency: ConfigurationInput['currency']) =>
    resolveReceivingAccount(db, merchantId, currency)
  const [chf] = (await apply('CHF', { kind: 'add-account', ...secondBank }))
    .accounts
  expect(await resolve('CHF')).toBeUndefined()
  const [eur] = (await apply('EUR', { kind: 'add-account', ...firstBank }))
    .accounts
  expect(eur).toMatchObject({
    iban: 'NL91ABNA0417164300',
    bic: 'ABNANL2A',
    active: true,
  })
  expect(await resolve('CHF')).toMatchObject({ id: chf.id, currency: 'CHF' })
  expect(await resolve('USD')).toMatchObject({ id: eur.id, currency: 'EUR' })
  await expect(
    apply('EUR', { kind: 'add-account', ...secondBank }),
  ).rejects.toThrow('already has a current')
  await expect(
    apply('EUR', { kind: 'retire-account', accountId: eur.id }),
  ).rejects.toThrow('Replace the current EUR')
  await expect(
    apply('EUR', { kind: 'replace-account', accountId: eur.id, ...firstBank }),
  ).rejects.toThrow('already registered')
  expect(await resolve('EUR')).toMatchObject({ id: eur.id })
  await expect(
    db.query(
      'INSERT INTO receiving_accounts (merchant_id, currency, iban, bic) VALUES ($1, $2, $3, $4)',
      [merchantId, 'EUR', secondBank.iban, secondBank.bic],
    ),
  ).rejects.toThrow('one_current_receiving_account')

  const replacement = await apply('EUR', {
    kind: 'replace-account',
    accountId: eur.id,
    ...secondBank,
  })
  expect(replacement.accounts).toMatchObject([
    { iban: secondBank.iban, active: true },
    { id: eur.id, active: false },
  ])
  await apply('CHF', { kind: 'retire-account', accountId: chf.id })
  expect(await resolve('CHF')).toMatchObject({
    id: replacement.accounts[0].id,
    currency: 'EUR',
  })
  await apply('EUR', { kind: 'select-account', accountId: eur.id })
  const updated = await apply('EUR', {
    kind: 'relabel-account',
    accountId: eur.id,
    label: 'Updated label',
  })
  expect(await resolve('EUR')).toMatchObject({
    id: eur.id,
    label: 'Updated label',
  })
  const events = await db.query(
    "SELECT actor_id, revision FROM merchant_configuration_events WHERE currency = 'EUR' ORDER BY revision",
  )
  expect(events.rows).toHaveLength(updated.revision)
  expect(events.rows.at(-1)).toMatchObject({
    actor_id: (await controller.current(admin.request())).id,
    revision: updated.revision,
  })
})

test('migrates only enabled defaults and retains historical deposit instructions and retired accounts', async () => {
  const engine = new PGlite()
  try {
    await engine.exec(userManagementMigration)
    await engine.exec(merchantConfigurationMigration)
    await engine.exec(activeReceivingAccountMigration)
    await engine.exec(depositMigration)
    const merchantId = randomUUID()
    const eur = randomUUID()
    const otherEur = randomUUID()
    const usd = randomUUID()
    const rule = randomUUID()
    await engine.query(
      "INSERT INTO merchants (id, slug, name) VALUES ($1, 'legacy', 'Legacy')",
      [merchantId],
    )
    await engine.query(
      "INSERT INTO merchant_currencies (merchant_id, currency) VALUES ($1, 'EUR'), ($1, 'USD')",
      [merchantId],
    )
    await engine.query(
      `INSERT INTO receiving_accounts (id, merchant_id, currency, iban, bic) VALUES
        ($2, $1, 'EUR', $5, $6), ($3, $1, 'EUR', $7, $8), ($4, $1, 'USD', $5, $6)`,
      [
        merchantId,
        eur,
        otherEur,
        usd,
        'NL91ABNA0417164300',
        'ABNANL2A',
        secondBank.iban,
        secondBank.bic,
      ],
    )
    await engine.query(
      "UPDATE merchant_currencies SET enabled = true, default_account_id = $1 WHERE currency = 'EUR'",
      [eur],
    )
    await engine.query(
      "UPDATE merchant_currencies SET default_account_id = $1 WHERE currency = 'USD'",
      [usd],
    )
    await engine.query(
      "INSERT INTO routing_rules (id, merchant_id, currency, account_id, active, priority, trust) VALUES ($1, $2, 'EUR', $3, true, 1, 'high')",
      [rule, merchantId, otherEur],
    )
    await engine.query(
      `INSERT INTO deposits (merchant_id, order_reference, customer_reference, amount_minor, currency, receiving_account_id, iban, bic, routing_rule_id, transfer_reference)
       VALUES ($1, 'old-order', 'customer', 100, 'EUR', $2, $3, $4, $5, 'CL-LEGACY')`,
      [merchantId, otherEur, secondBank.iban, secondBank.bic, rule],
    )
    await engine.exec(currencyReceivingAccountMigration)
    expect(
      (await engine.query('SELECT id FROM receiving_accounts WHERE active'))
        .rows,
    ).toEqual([{ id: eur }])
    expect(
      (await engine.query('SELECT id FROM receiving_accounts')).rows,
    ).toHaveLength(3)
    expect(
      (await engine.query('SELECT id FROM legacy_routing_rules')).rows,
    ).toEqual([{ id: rule }])
    expect(
      (
        await engine.query(
          'SELECT receiving_account_id, iban, currency, account_currency, routing_rule_id FROM deposits',
        )
      ).rows,
    ).toEqual([
      {
        receiving_account_id: otherEur,
        iban: secondBank.iban,
        currency: 'EUR',
        account_currency: 'EUR',
        routing_rule_id: rule,
      },
    ])
  } finally {
    await engine.close()
  }
})

test('rejects invalid, stale, cross-merchant, and unverified configuration mutations', async () => {
  const admin = await activateOwner()
  const cfg = openConfiguration()
  const session = admin.request()
  const scope = { currency: 'USD', revision: 0 } as const
  const change = { ...scope, kind: 'add-account', ...firstBank } as const
  const operation = { kind: 'merchant-configuration', change } as const
  const foreignLink = await provisionFirstAdmin(
    db,
    { slug: 'second', name: 'Second merchant' },
    otherEmail,
  )
  await controller.activate(request, { token: foreignLink?.raw, password })
  const foreign = await signIn(otherEmail)
  await controller.invite(session, { email: staffEmail, role: 'supervisor' })
  await controller.activate(request, {
    token: inboxLink('activation', staffEmail),
    password,
  })
  const staff = await signIn(staffEmail)

  await expect(cfg.list(request)).rejects.toThrow()
  await expect(cfg.list(staff.request())).rejects.toThrow()
  await expect(
    controller.step(staff.request(), { operation, method: 'email' }),
  ).rejects.toThrow()
  await expect(
    cfg.addAccount(session, 'JPY', {
      change: { ...change, currency: 'JPY' },
      grant: token(),
    }),
  ).rejects.toThrow()
  await expect(
    cfg.addAccount(session, 'USD', {
      change: { ...change, iban: 'NL92ABNA0417164300' },
      grant: token(),
    }),
  ).rejects.toThrow('IBAN')
  await expect(
    cfg.addAccount(session, 'USD', {
      change: { ...change, bic: 'ABNA' },
      grant: token(),
    }),
  ).rejects.toThrow('BIC')
  await expect(
    cfg.addAccount(session, 'USD', { change, grant: token() }),
  ).rejects.toThrow('Fresh verification')
  const disposable = await grant(admin, operation)
  await controller.cancelStep(session, { grant: disposable })
  await expect(
    cfg.addAccount(session, 'USD', { change, grant: disposable }),
  ).rejects.toThrow('Fresh verification')
  const proof = await grant(admin, operation)
  const stale = await grant(admin, operation)
  await expect(
    cfg.addAccount(foreign.request(), 'USD', { change, grant: proof }),
  ).rejects.toThrow('Fresh verification')
  await expect(
    cfg.addAccount(session, 'EUR', { change, grant: proof }),
  ).rejects.toThrow('match the URL')
  await expect(
    cfg.addAccount(
      { headers: { ...session.headers, origin: 'https://untrusted.example' } },
      'USD',
      { change, grant: proof },
    ),
  ).rejects.toThrow('Untrusted request origin')
  await expect(
    cfg.addAccount(session, 'USD', {
      change: { ...change, label: 'Substituted label' },
      grant: proof,
    }),
  ).rejects.toThrow('Fresh verification')
  const saved = await cfg.addAccount(session, 'USD', { change, grant: proof })
  expect(saved).toMatchObject({
    revision: 1,
    accounts: [{ iban: 'NL91ABNA0417164300' }],
  })
  await expect(
    cfg.addAccount(session, 'USD', { change, grant: stale }),
  ).rejects.toThrow('Reload')
  expect((await cfg.list(foreign.request()))[0].accounts).toEqual([])
  const accountId = saved.accounts[0].id
  const foreignEdit = {
    ...scope,
    kind: 'relabel-account',
    accountId,
    label: 'Foreign edit',
  } as const
  const foreignProof = await grant(
    foreign,
    { kind: 'merchant-configuration', change: foreignEdit },
    otherEmail,
  )
  await expect(
    cfg.updateAccount(foreign.request(), 'USD', accountId, {
      change: foreignEdit,
      grant: foreignProof,
    }),
  ).rejects.toThrow()
  await expect(
    cfg.updateAccount(session, 'USD', accountId, {
      grant: token(),
      change: { ...foreignEdit, revision: 1, iban: secondBank.iban },
    }),
  ).rejects.toThrow()
  expect((await cfg.list(session))[0].accounts[0]).toMatchObject({
    label: 'Main account',
  })
})

type Owner = ReturnType<typeof cookieJar>
const pdf = Buffer.from('%PDF-1.7\nfixture document\n%%EOF')
const depositRequest = {
  orderReference: 'order-001',
  customerReference: 'private-customer-id',
  currency: 'EUR',
  amount: '125.00',
  trust: 'high',
}

async function depositFixture(admin: Owner, withEuroAccount = true) {
  const session = await service.session(admin.token())
  if (withEuroAccount) {
    await db.query(
      "INSERT INTO merchant_currencies (merchant_id,currency) VALUES ($1,'EUR')",
      [session.merchant_id],
    )
    await db.query(
      `
      INSERT INTO receiving_accounts (merchant_id,currency,iban,bic,label) VALUES ($1,'EUR','NL91ABNA0417164300','ABNANL2A','Collections')
      `,
      [session.merchant_id],
    )
  }
  const objects = new Map<string, Buffer>()
  const deposit = new DepositService(db)
  const keys = new MerchantCredentials(db)
  const reconciliation = new ReconciliationService(db)
  const proofs = new ProofService(db, {
    async put(key, bytes) {
      objects.set(key, bytes)
    },
    async get(key) {
      const bytes = objects.get(key)
      if (!bytes) throw new Error('Object missing')
      return bytes
    },
    async remove(key) {
      objects.delete(key)
    },
  })
  const operations = new DepositOperationsController(
    db,
    service,
    deposit,
    keys,
    proofs,
    reconciliation,
  )
  const merchantApi = new MerchantDepositController(
    keys,
    deposit,
    proofs,
    reconciliation,
  )
  async function verified(
    change: SensitiveChange,
    owner = admin,
    lease?: string,
  ) {
    const proof = await grant(owner, { kind: 'deposit-sensitive', change })
    return operations.change(owner.request(), { change, grant: proof, lease })
  }
  return {
    session,
    objects,
    keys,
    deposit,
    operations,
    merchantApi,
    proofs,
    reconciliation,
    verified,
  }
}

function machine(
  secret: string | undefined,
  key = 'order-key-01',
  bytes?: Buffer,
  declared = 'application/pdf',
) {
  return {
    headers: {
      authorization: secret ? 'Bearer ' + secret : undefined,
      'idempotency-key': key,
      'content-type': declared,
    },
    async *[Symbol.asyncIterator]() {
      if (bytes) yield bytes
    },
  }
}

function httpStatus() {
  let code = 0
  return {
    status: (value: number) => {
      code = value
    },
    code: () => code,
  }
}

test('merchant API binds credentials to one tenant, stores immutable instructions, and creates linked replacements', async () => {
  const admin = await activateOwner()
  const app = await depositFixture(admin, false)
  const key = await app.verified({
    action: 'create-key',
    label: 'Order service',
    scopes: ['deposit:create', 'deposit:read'],
  })
  if (!('secret' in key)) throw new Error('Missing API key')
  const status = httpStatus()
  const requestData = { ...depositRequest, currency: 'CHF' }
  await expect(
    app.merchantApi.create(machine(undefined), depositRequest, status),
  ).rejects.toThrow('Merchant credentials required')
  await expect(
    app.merchantApi.create(
      machine(key.secret, 'invalid key'),
      requestData,
      status,
    ),
  ).rejects.toThrow()
  await expect(
    app.merchantApi.create(
      machine(key.secret),
      { ...depositRequest, amount: '125.001' },
      status,
    ),
  ).rejects.toThrow()
  await expect(
    app.merchantApi.create(
      machine(key.secret),
      { ...depositRequest, currency: 'JPY' },
      status,
    ),
  ).rejects.toThrow()
  await expect(
    app.merchantApi.create(machine(key.secret), requestData, status),
  ).rejects.toThrow('current EUR receiving account')
  await changeAccount(admin, 'EUR', {
    kind: 'add-account',
    ...firstBank,
    label: 'Collections',
  })
  const original = await app.merchantApi.create(
    machine(key.secret),
    requestData,
    status,
  )
  expect(status.code()).toBe(201)
  expect(original).toMatchObject({
    state: 'created',
    currency: 'CHF',
    amount: '125.00',
    instructions: {
      iban: 'NL91ABNA0417164300',
      currency: 'CHF',
      accountCurrency: 'EUR',
      reference: expect.stringMatching(/^CL[A-F0-9]+$/),
    },
  })
  const pinned = original.instructions.receivingAccountId
  await db.query(
    "UPDATE receiving_accounts SET label = 'Changed label' WHERE id = $1",
    [pinned],
  )
  const replay = await app.merchantApi.create(
    machine(key.secret),
    { ...requestData, amount: '125' },
    status,
  )
  expect(replay.instructions.label).toBe('Collections')
  expect(status.code()).toBe(200)
  await expect(
    app.merchantApi.create(
      machine(key.secret),
      { ...requestData, amount: '124' },
      status,
    ),
  ).rejects.toThrow('different data')
  await expect(
    app.merchantApi.create(
      machine(key.secret, 'another-key'),
      requestData,
      status,
    ),
  ).rejects.toThrow('Order already exists')
  await expect(
    app.merchantApi.create(
      machine(key.secret, 'another-key'),
      { ...requestData, replacesDepositId: original.id },
      status,
    ),
  ).rejects.toThrow('failed deposit')
  await expect(
    app.merchantApi.upload(
      machine(key.secret, 'order-key-01', pdf),
      original.id,
    ),
  ).rejects.toThrow('scope')
  expect(
    (await app.merchantApi.read(machine(key.secret), original.id)).id,
  ).toBe(original.id)
  const search = await app.operations.list(admin.request(), {
    reference: original.instructions.reference,
    currency: 'CHF',
    minAmount: '125',
    maxAmount: '125',
    sort: 'amount',
  })
  expect(search).toMatchObject({
    total: 1,
    items: [
      {
        id: original.id,
        lastUpdatedBy: `api:${key.id}`,
        lastUpdatedAt: expect.any(Date),
      },
    ],
    counts: { all: 1 },
  })
  const merchantList = await app.merchantApi.list(machine(key.secret), {
    customerReference: depositRequest.customerReference,
  })
  expect(merchantList.total).toBe(1)
  expect(merchantList.items[0]).not.toHaveProperty('lastUpdatedBy')
  const second = await provisionFirstAdmin(
    db,
    { slug: 'foreign', name: 'Foreign' },
    otherEmail,
  )
  await controller.activate(request, { token: second?.raw, password })
  const outsider = await signIn(otherEmail)
  await expect(
    app.operations.detail(outsider.request(), original.id),
  ).rejects.toThrow('unavailable')
  await expect(
    app.operations.settings({ headers: { origin } }),
  ).rejects.toThrow()
  expect(
    await firstValueFrom(await app.operations.events(admin.request())),
  ).toMatchObject({ type: 'revision' })

  const lease = await app.operations.lease(admin.request(), original.id, {
    action: 'take',
  })
  if (!('token' in lease)) throw new Error('Expected lease')
  const renewed = await app.operations.lease(admin.request(), original.id, {
    action: 'renew',
    token: lease.token,
  })
  expect(renewed).toMatchObject({ token: lease.token })
  await expect(
    app.operations.decision(admin.request(), original.id, {
      lease: token(),
      decision: {
        action: 'fail',
        reason: 'Incorrect order amount',
        version: 0,
      },
    }),
  ).rejects.toThrow('lease')
  const failed = await app.operations.decision(admin.request(), original.id, {
    lease: lease.token,
    decision: { action: 'fail', reason: 'Incorrect order amount', version: 0 },
  })
  expect(failed).toMatchObject({
    state: 'failed',
    failureReason: 'Incorrect order amount',
  })
  const [chf] = (
    await changeAccount(admin, 'CHF', { kind: 'add-account', ...secondBank })
  ).accounts
  const afterAccountChange = await app.merchantApi.create(
    machine(key.secret),
    requestData,
    status,
  )
  expect(afterAccountChange.instructions).toEqual(original.instructions)

  const replacementInput = {
    ...requestData,
    trust: 'low',
    replacesDepositId: original.id,
  }
  const replacement = await app.merchantApi.create(
    machine(key.secret, 'order-key-02'),
    replacementInput,
    status,
  )
  expect(replacement).toMatchObject({
    replacesDepositId: original.id,
    trust: 'low',
    state: 'created',
    instructions: { receivingAccountId: chf.id, accountCurrency: 'CHF' },
  })
  expect(replacement.instructions.reference).not.toBe(
    original.instructions.reference,
  )
  await expect(
    app.merchantApi.create(
      machine(key.secret, 'order-key-03'),
      replacementInput,
      status,
    ),
  ).rejects.toThrow('replacement')
  const current = await app.operations.settings(admin.request())
  expect(current.keys).toMatchObject([
    { id: key.id, label: 'Order service', revokedAt: null },
  ])
  expect(JSON.stringify(current)).not.toContain(String(key.secret))
  const rotated = await app.verified({ action: 'rotate-key', keyId: key.id! })
  if (!('secret' in rotated)) throw new Error('Missing rotated key')
  await expect(
    app.merchantApi.read(machine(key.secret), original.id),
  ).rejects.toThrow('credentials')
  expect(
    await app.merchantApi.read(machine(rotated.secret), original.id),
  ).toMatchObject({ state: 'failed' })
  await app.verified({ action: 'revoke-key', keyId: rotated.id! })
  await expect(
    app.merchantApi.read(machine(rotated.secret), original.id),
  ).rejects.toThrow('credentials')
})

test('scan and assessment are asynchronous, only the newest clean proof can pre-confirm, and claim timing is durable', async () => {
  const admin = await activateOwner()
  const app = await depositFixture(admin)
  const key = await app.verified({
    action: 'create-key',
    label: 'Proof app',
    scopes: ['deposit:create', 'deposit:read', 'proof:upload'],
  })
  if (!('secret' in key)) throw new Error('Missing API key')
  await app.verified({
    action: 'set-policy',
    policy: {
      ...defaultPolicy,
      auto: { EUR: { maxMinor: 15000, trust: ['high'] } },
    },
  })
  const created = await app.merchantApi.create(
    machine(key.secret),
    depositRequest,
    httpStatus(),
  )
  const upload = (bytes: Buffer) =>
    app.merchantApi.upload(machine(key.secret, 'anything', bytes), created.id)
  await expect(upload(Buffer.from('not a document'))).rejects.toThrow(
    'valid JPEG',
  )
  await expect(
    app.merchantApi.upload(
      machine(key.secret, 'anything', pdf, 'text/plain'),
      created.id,
    ),
  ).rejects.toThrow('Send JPEG')
  const first = await upload(pdf)
  expect(first.status).toBe('quarantined')
  expect(await upload(pdf)).toEqual(first)
  expect(app.objects.size).toBe(1)
  await expect(
    app.operations.download(admin.request(), created.id, first.id),
  ).rejects.toThrow('unavailable')
  await app.proofs.process(first.id, async () => true)
  expect(
    (await app.merchantApi.proof(machine(key.secret), created.id, first.id))
      .status,
  ).toBe('clean')
  const second = await upload(Buffer.from('%PDF-1.7\nother document\n%%EOF'))
  await app.proofs.process(second.id, async () => true)
  const credible = async () =>
    ({ outcome: 'credible', reason: 'Required fields match' }) as const
  await app.proofs.process(first.id, async () => true, credible)
  expect(
    (await app.operations.detail(admin.request(), created.id)).deposit.state,
  ).toBe('created')
  const rejected = await upload(
    Buffer.from('%PDF-1.7\nuntrusted document\n%%EOF'),
  )
  await app.proofs.process(rejected.id, async () => false)
  expect(
    (await app.merchantApi.proof(machine(key.secret), created.id, rejected.id))
      .status,
  ).toBe('rejected')
  const ready = await app.operations.download(
    admin.request(),
    created.id,
    second.id,
  )
  expect(ready.getHeaders()).toMatchObject({ type: 'application/pdf' })
  await app.proofs.process(second.id, async () => true, credible)
  const pending = await app.operations.detail(admin.request(), created.id)
  expect(pending.deposit.state).toBe('pre-confirmed')
  expect(Date.parse(String(pending.deposit.claimDueAt))).toBeGreaterThan(
    Date.now() + 2 * 86_400_000,
  )
  await expect(
    upload(Buffer.from('%PDF-1.7\nnew after acceptance\n%%EOF')),
  ).rejects.toThrow('created deposit')
  await db.query(
    "UPDATE deposits SET claim_due_at = now() - interval '1 second' WHERE id = $1",
    [created.id],
  )
  await app.reconciliation.claims()
  expect(
    (await app.operations.list(admin.request(), { queue: 'claims' })).items,
  ).toMatchObject([{ state: 'to-claim' }])
  const review = await app.operations.lease(admin.request(), created.id, {
    action: 'take',
  })
  if (!('token' in review)) throw new Error('Expected lease')
  const claimed = await app.operations.detail(admin.request(), created.id)
  await app.operations.decision(admin.request(), created.id, {
    lease: review.token,
    decision: {
      action: 'follow-up',
      version: claimed.deposit.version,
      reason: 'Contacted customer',
    },
  })
  expect(
    (await app.operations.detail(admin.request(), created.id)).events,
  ).toContainEqual(expect.objectContaining({ action: 'follow-up' }))
  await app.operations.lease(admin.request(), created.id, {
    action: 'release',
    token: review.token,
  })
  await expect(
    app.operations.lease(admin.request(), created.id, {
      action: 'renew',
      token: review.token,
    }),
  ).rejects.toThrow('no longer active')
})

test('reconciliation deduplicates receipts, proceeds during operator review, and requires verification for exceptions', async () => {
  const initial = process.env.DEPOSIT_SIMULATION
  process.env.DEPOSIT_SIMULATION = 'true'
  try {
    const admin = await activateOwner()
    const app = await depositFixture(admin)
    const key = await app.verified({
      action: 'create-key',
      label: 'Merchant deposit API',
      scopes: ['deposit:create', 'deposit:read'],
    })
    const simulator = await app.verified({
      action: 'create-key',
      label: 'Simulator',
      scopes: ['simulation:receipt'],
    })
    if (!('secret' in key) || !('secret' in simulator))
      throw new Error('Missing API key')
    const create = (orderReference: string) =>
      app.merchantApi.create(
        machine(key.secret, 'key-' + orderReference),
        { ...depositRequest, orderReference },
        httpStatus(),
      )
    const deposit = await create('order-reconcile')
    const receipt = {
      externalId: 'bank-1',
      reference: deposit.instructions.reference,
      iban: deposit.instructions.iban,
      amount: '125',
      currency: 'EUR',
      receivedAt: new Date().toISOString(),
    }
    await expect(
      app.merchantApi.simulate(machine(key.secret), receipt),
    ).rejects.toThrow('scope')
    const lease = await app.operations.lease(admin.request(), deposit.id, {
      action: 'take',
    })
    if (!('token' in lease)) throw new Error('Expected lease')
    const imported = await app.merchantApi.simulate(
      machine(simulator.secret),
      receipt,
    )
    expect(
      (await app.merchantApi.simulate(machine(simulator.secret), receipt)).id,
    ).toBe(imported.id)
    await expect(
      app.merchantApi.simulate(machine(simulator.secret), {
        ...receipt,
        amount: '100',
      }),
    ).rejects.toThrow('different data')
    await app.reconciliation.process(imported.id)
    await app.reconciliation.process(imported.id)
    expect(
      (await app.operations.detail(admin.request(), deposit.id)).deposit,
    ).toMatchObject({ state: 'confirmed', confirmationKind: 'exact' })
    await expect(
      app.operations.decision(admin.request(), deposit.id, {
        lease: lease.token,
        decision: { action: 'reject', reason: 'Stale operation', version: 0 },
      }),
    ).rejects.toThrow('changed')
    const late = await app.operations.importReceipt(admin.request(), {
      ...receipt,
      externalId: 'bank-2',
    })
    await app.reconciliation.process(late.id)
    const confirmed = await app.operations.detail(admin.request(), deposit.id)
    expect(
      confirmed.receipts.find((item) => item.id === late.id),
    ).toMatchObject({ status: 'mismatch' })
    expect(confirmed.deposit.reconciliationStatus).toBe('review-required')
    expect(confirmed.reconciliation?.reasons).toContain('competing-credit')
    await app.verified({
      action: 'resolve-receipt',
      depositId: deposit.id,
      version: confirmed.deposit.version,
      receiptId: late.id,
      disposition: 'mismatch-dismissed',
      reason: 'Reported duplicate payment',
    })
    const short = await create('order-short')
    const discrepancy = await app.operations.importReceipt(admin.request(), {
      ...receipt,
      externalId: 'bank-3',
      reference: short.instructions.reference,
      amount: '120',
      receivedAt: new Date().toISOString(),
    })
    await app.reconciliation.process(discrepancy.id)
    const review = await app.operations.lease(admin.request(), short.id, {
      action: 'take',
    })
    if (!('token' in review)) throw new Error('Expected lease')
    const decision = {
      action: 'resolve-receipt',
      depositId: short.id,
      receiptId: discrepancy.id,
      version: 0,
      reason: 'Merchant accepted the documented exception',
      disposition: 'shortfall-accepted',
    } as const
    await expect(
      app.operations.change(admin.request(), {
        change: decision,
        grant: token(),
        lease: review.token,
      }),
    ).rejects.toThrow('Fresh verification')
    expect(await app.verified(decision, admin, review.token)).toMatchObject({
      state: 'confirmed',
      confirmationKind: 'exception',
    })
    const unknown = await app.operations.importReceipt(admin.request(), {
      ...receipt,
      externalId: 'bank-4',
      reference: 'NOTFOUND',
    })
    await app.reconciliation.process(unknown.id)
    expect(
      (await app.operations.receipts(admin.request(), {})).items,
    ).toContainEqual(
      expect.objectContaining({ id: unknown.id, status: 'unmatched' }),
    )
    await app.operations.retryReceipt(admin.request(), unknown.id)
    const tasks: string[] = []
    const queue = {
      async addBulk(jobs: { name: string }[]) {
        tasks.push(...jobs.map((job) => job.name))
        return []
      },
    }
    await dispatchDepositJobs(db, queue)
    expect(tasks).toContain('receipt')
    await handleDepositJob(
      { name: 'receipt', data: { id: unknown.id } },
      db,
      queue,
      app.proofs,
      app.reconciliation,
    )
    expect(
      await app.verified({
        action: 'dismiss-unmatched',
        receiptId: unknown.id,
        reason: 'Fixture has no merchant order',
      }),
    ).toMatchObject({ status: 'resolved' })
    await handleDepositJob(
      { name: 'claims', data: {} },
      db,
      queue,
      app.proofs,
      app.reconciliation,
    )
  } finally {
    if (initial === undefined) delete process.env.DEPOSIT_SIMULATION
    else process.env.DEPOSIT_SIMULATION = initial
  }
})

test('routes converted EUR fallback receipts through the existing FX policy', async () => {
  const initial = process.env.DEPOSIT_SIMULATION
  process.env.DEPOSIT_SIMULATION = 'true'
  try {
    const admin = await activateOwner()
    const app = await depositFixture(admin)
    const key = await app.verified({
      action: 'create-key',
      label: 'FX fixture',
      scopes: ['deposit:create'],
    })
    if (!('secret' in key)) throw new Error('Missing API key')
    const pay = async (orderReference: string) => {
      const deposit = await app.merchantApi.create(
        machine(key.secret, 'key-' + orderReference),
        { ...depositRequest, currency: 'GBP', orderReference },
        httpStatus(),
      )
      expect(deposit.instructions).toMatchObject({
        amount: '125.00',
        currency: 'GBP',
        accountCurrency: 'EUR',
      })
      const receipt = await app.operations.importReceipt(admin.request(), {
        externalId: orderReference,
        reference: deposit.instructions.reference,
        iban: deposit.instructions.iban,
        currency: 'EUR',
        amount: '100',
        executedRate: '1.25',
        receivedAt: new Date().toISOString(),
      })
      await app.reconciliation.process(receipt.id)
      return app.operations.detail(admin.request(), deposit.id)
    }
    const reviewed = await pay('unconfigured-pair')
    expect(reviewed.deposit.state).toBe('created')
    expect(reviewed.receipts).toMatchObject([{ status: 'mismatch' }])

    await app.verified({
      action: 'set-policy',
      policy: { ...defaultPolicy, fx: [{ from: 'EUR', to: 'GBP' }] },
    })
    const matched = await pay('configured-pair')
    expect(matched.deposit).toMatchObject({
      state: 'confirmed',
      confirmationKind: 'fx',
    })
    expect(matched.receipts).toMatchObject([{ status: 'matched' }])
  } finally {
    if (initial === undefined) delete process.env.DEPOSIT_SIMULATION
    else process.env.DEPOSIT_SIMULATION = initial
  }
})

test('documented fee and FX exceptions are exact and cannot combine automatically', async () => {
  const admin = await activateOwner()
  const app = await depositFixture(admin)
  const key = await app.verified({
    action: 'create-key',
    label: 'Payment fixture',
    scopes: ['deposit:create'],
  })
  if (!('secret' in key)) throw new Error('Missing API key')
  const created = await app.merchantApi.create(
    machine(key.secret),
    depositRequest,
    httpStatus(),
  )
  const deposit = await depositById(db, app.session.merchant_id, created.id)
  const policy: DepositPolicy = {
    ...defaultPolicy,
    fees: { EUR: 200 },
    fx: [{ from: 'GBP', to: 'EUR' }],
  }
  const receipt: ReceiptRow = {
    id: randomUUID(),
    merchant_id: app.session.merchant_id,
    external_id: 'bank-1',
    reference: created.instructions.reference,
    iban: created.instructions.iban,
    amount_minor: '12300',
    currency: 'EUR',
    fee_minor: '200',
    fx_rate: null,
    candidate_id: null,
    allocated_id: null,
    attempts: 0,
    received_at: new Date(),
    fingerprint: 'fixture',
    status: 'pending',
    bank_status: 'booked',
    bank_direction: 'credit',
    bank_references: [created.instructions.reference],
    bank_date: null,
    bank_timestamp: null,
    bank_authorized_at: null,
    reliable_identity: true,
    evidence_revision: 1,
    allocated_revision: null,
    provider_item_id: null,
  }
  expect(classifyReceipt(deposit, receipt, policy)).toBe('fee')
  expect(
    classifyReceipt(deposit, { ...receipt, fee_minor: '199' }, policy),
  ).toBe('shortfall')
  expect(
    classifyReceipt(deposit, { ...receipt, amount_minor: '13000' }, policy),
  ).toBe('overpayment')
  expect(
    classifyReceipt(deposit, { ...receipt, iban: 'unrelated' }, policy),
  ).toBe('mismatch')
  const converted = {
    ...receipt,
    currency: 'GBP' as const,
    fee_minor: null,
    fx_rate: '1.25',
    amount_minor: '10000',
  }
  expect(classifyReceipt(deposit, converted, policy)).toBe('fx')
  expect(
    classifyReceipt(deposit, { ...converted, fee_minor: '1' }, policy),
  ).toBe('mismatch')
  expect(
    classifyReceipt(deposit, { ...converted, fx_rate: null }, policy),
  ).toBe('mismatch')
  const previous = process.env.PROOF_AI_PROVIDER
  process.env.PROOF_AI_PROVIDER = 'simulator'
  try {
    expect(await assessProof(pdf, 'application/pdf', deposit)).toMatchObject({
      outcome: 'inconclusive',
    })
  } finally {
    if (previous === undefined) delete process.env.PROOF_AI_PROVIDER
    else process.env.PROOF_AI_PROVIDER = previous
  }
})

test('OpenAI proof assessment sends structured image and PDF requests without customer identifiers', async () => {
  const admin = await activateOwner()
  const app = await depositFixture(admin)
  const key = await app.verified({
    action: 'create-key',
    label: 'Assessment fixture',
    scopes: ['deposit:create'],
  })
  if (!('secret' in key)) throw new Error('Missing API key')
  const created = await app.merchantApi.create(
    machine(key.secret),
    depositRequest,
    httpStatus(),
  )
  const row = await depositById(db, app.session.merchant_id, created.id)
  const names = [
    'PROOF_AI_PROVIDER',
    'OPENAI_API_KEY',
    'OPENAI_PROOF_MODEL',
  ] as const
  const previous = names.map((name) => [name, process.env[name]] as const)
  process.env.PROOF_AI_PROVIDER = 'openai'
  process.env.OPENAI_API_KEY = 'test-only'
  process.env.OPENAI_PROOF_MODEL = 'gpt-4o-mini'
  try {
    await updateAiQuotas(db, 'registered', {
      reconciliation: 3,
      proof: 4,
      concurrent: 1,
    })
    const plan = openAiPlan('proof')
    if (!plan) throw new Error('Missing vision execution plan')
    async function run(
      type: 'application/pdf' | 'image/png',
      fetchResponse: typeof fetch,
    ) {
      const admission = await transaction(db, (client) =>
        admitAiExecution(
          client,
          row.merchant_id,
          'proof',
          randomUUID(),
          0,
          plan!,
        ),
      )
      if (admission.kind !== 'admitted')
        throw new Error('Proof admission failed')
      const execution = new PaidAiExecution(db, admission.reservation)
      try {
        const result = await assessProof(
          pdf,
          type,
          row,
          execution,
          fetchResponse,
        )
        await settleAiExecution(db, admission.reservation.id, 'complete')
        return result
      } catch (error) {
        await settleAiExecution(db, admission.reservation.id, 'failed')
        throw error
      }
    }
    const evaluate = (
      type: 'application/pdf' | 'image/png',
      reference: 'match' | 'mismatch',
    ) =>
      run(type, async (url, options) => {
        expect(url).toBe('https://api.openai.com/v1/responses')
        const serialized = String(options?.body)
        expect(serialized).not.toContain(row.customer_reference)
        expect(serialized).not.toContain(row.order_reference)
        expect(JSON.parse(serialized)).toMatchObject({
          model: 'gpt-4o-mini-2024-07-18',
          store: false,
          max_output_tokens: 800,
          input: [
            {
              content: [
                expect.objectContaining({ type: 'input_text' }),
                expect.objectContaining({
                  type: type === 'image/png' ? 'input_image' : 'input_file',
                }),
              ],
            },
          ],
          text: { format: { type: 'json_schema', strict: true } },
        })
        return Response.json({
          usage: {
            input_tokens: 100,
            input_tokens_details: { cached_tokens: 10 },
            output_tokens: 20,
          },
          output: [
            {
              content: [
                {
                  type: 'output_text',
                  text: JSON.stringify({
                    amount: 'match',
                    currency: 'match',
                    account: 'match',
                    reference,
                    date: 'absent',
                    reason: 'Compared the visible fields.',
                  }),
                },
              ],
            },
          ],
        })
      })
    await expect(evaluate('application/pdf', 'match')).resolves.toMatchObject({
      outcome: 'credible',
    })
    await expect(evaluate('image/png', 'mismatch')).resolves.toMatchObject({
      outcome: 'inconsistent',
    })
    await expect(
      run('application/pdf', async () => new Response('', { status: 503 })),
    ).rejects.toThrow('request failed')
    await expect(
      run('application/pdf', async () => Response.json({ output: [] })),
    ).rejects.toThrow('structured output')
    const stats = await aiOperatorStatistics(db)
    expect(stats.usage).toEqual([
      expect.objectContaining({
        executions: 4,
        input_tokens: '200',
        output_tokens: '40',
        estimated_cost_nanos: '52500',
        calls_without_cost: '2',
      }),
    ])
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})

const spanishAccount = {
  iban: 'ES8999990000150000000001',
  bic: 'TESTESMM',
  label: 'Sandbox collections',
}

async function setupBanking() {
  const admin = await activateOwner()
  const configuration = await changeAccount(admin, 'EUR', {
    kind: 'add-account',
    ...spanishAccount,
  })
  const accountId = configuration.accounts[0].id
  const app = await depositFixture(admin, false)
  const key = await app.verified({
    action: 'create-key',
    label: 'Order service',
    scopes: ['deposit:create'],
  })
  if (!('secret' in key)) throw new Error('Missing API key')
  const create = async (order: string) => {
    const data = await app.merchantApi.create(
      machine(key.secret, 'banking-' + order),
      { ...depositRequest, orderReference: order },
      httpStatus(),
    )
    return data
  }
  return { admin, accountId, app, create, apiKey: key.secret }
}

function sandboxProvider(
  handler: (
    path: string,
    payload: Record<string, unknown>,
  ) => Response | Promise<Response>,
) {
  return new PlaidSandbox(
    'sandbox-id',
    'sandbox-secret',
    'http://localhost:8080/merchant-settings',
    Buffer.alloc(32, 7),
    async (url, init) => {
      const parsed = new URL(String(url))
      expect(parsed.origin).toBe('https://sandbox.plaid.com')
      return handler(
        parsed.pathname,
        JSON.parse(String(init?.body)) as Record<string, unknown>,
      )
    },
  )
}

const authAccounts = (iban = spanishAccount.iban) =>
  Response.json({
    accounts: [
      { account_id: 'p-account', balances: { iso_currency_code: 'EUR' } },
    ],
    numbers: { international: [{ account_id: 'p-account', iban }] },
  })

const ledgerPage = (added: unknown[], next_cursor: string, has_more = false) =>
  Response.json({
    added,
    modified: [],
    removed: [],
    next_cursor,
    has_more,
    transactions_update_status: 'HISTORICAL_UPDATE_COMPLETE',
  })

function sandboxCredit(
  reference: string,
  transaction_id: string | null,
  fields: Record<string, unknown> = {},
) {
  return {
    transaction_id,
    account_id: 'p-account',
    amount: -125,
    date: new Date().toISOString().slice(0, 10),
    pending: false,
    iso_currency_code: 'EUR',
    original_description: 'SEPA ' + reference,
    ...fields,
  }
}

async function bankGrant(
  admin: Owner,
  accountId: string,
  action: 'connect' | 'reconnect' | 'disconnect',
) {
  return grant(admin, { kind: 'open-banking', change: { action, accountId } })
}

test('creates and lists a demo Item, preserves a sync requested during a run, and reconciles its credit', async () => {
  const { admin, app, accountId, apiKey, create } = await setupBanking()
  const deposit = await create('demo-credit')
  const secret = 's'.repeat(32)
  const settings = {
    DEPOSIT_SIMULATION: 'true',
    PLAID_DEMO_BRIDGE_SECRET: secret,
    PLAID_DEMO_INSTITUTION_ID: 'ins_test',
  }
  const previous = Object.entries(settings).map(
    ([key]) => [key, process.env[key]] as const,
  )
  Object.assign(process.env, settings)
  let releasePage = () => {}
  let readPage = () => {}
  const waiting = new Promise<void>((resolve) => {
    releasePage = resolve
  })
  const started = new Promise<void>((resolve) => {
    readPage = resolve
  })
  let postCount = 0
  const date = new Date().toISOString().slice(0, 10)
  const plaid = sandboxProvider(async (path, payload) => {
    switch (path) {
      case '/sandbox/public_token/create': {
        expect(payload).toMatchObject({
          institution_id: 'ins_test',
          initial_products: ['auth', 'transactions'],
          options: { override_username: 'user_custom' },
        })
        const options = payload.options as { override_password: string }
        expect(JSON.parse(options.override_password)).toMatchObject({
          override_accounts: [
            {
              type: 'depository',
              subtype: 'checking',
              currency: 'EUR',
              transactions: [],
              numbers: {
                international_iban: spanishAccount.iban,
                international_bic: spanishAccount.bic,
              },
            },
          ],
        })
        return Response.json({ public_token: 'demo-public-token' })
      }
      case '/item/public_token/exchange':
        return Response.json({
          item_id: 'demo-sandbox-item',
          access_token: 'sandbox-demo-token',
        })
      case '/auth/get':
        return authAccounts()
      case '/sandbox/transactions/create':
        expect(payload).toEqual({
          access_token: 'sandbox-demo-token',
          transactions: [
            {
              account_id: 'p-account',
              amount: -125,
              iso_currency_code: 'EUR',
              description: deposit.instructions.reference,
              date_transacted: date,
              date_posted: date,
            },
          ],
        })
        postCount++
        return Response.json({ request_id: 'sandbox-request' })
      case '/transactions/sync':
        if (!payload.cursor) {
          readPage()
          await waiting
          return ledgerPage([], 'initial')
        }
        return ledgerPage(
          [
            sandboxCredit(
              deposit.instructions.reference,
              'sandbox-transaction',
            ),
          ],
          'updated',
        )
      default:
        throw new Error('Unexpected Plaid request ' + path)
    }
  })
  const sandbox = new SandboxDemo(db, plaid)
  const api = new SandboxDemoController(sandbox, new MerchantCredentials(db))
  const banking = new OpenBankingController(
    new BankConnections(db, plaid),
    service,
  )
  const headers = {
    authorization: 'Bearer ' + apiKey,
    'x-clearledger-demo-secret': secret,
  }
  const credit = {
    amount: '125.00',
    currency: 'EUR',
    description: deposit.instructions.reference,
    date,
  }
  try {
    delete process.env.PLAID_DEMO_BRIDGE_SECRET
    await expect(api.list({ headers })).rejects.toThrow('Not Found')
    process.env.PLAID_DEMO_BRIDGE_SECRET = secret
    await expect(
      api.list({
        headers: { ...headers, 'x-clearledger-demo-secret': 'incorrect' },
      }),
    ).rejects.toThrow('Sandbox demo credentials required')
    await expect(
      api.create({ headers }, { accountId: randomUUID() }),
    ).rejects.toThrow('current Spanish EUR')
    expect(await api.list({ headers })).toMatchObject({
      receivingAccount: { id: accountId, status: 'disconnected' },
      items: [],
    })
    const item = await api.create({ headers }, { accountId })
    await expect(api.create({ headers }, { accountId })).rejects.toThrow(
      'already has a connection',
    )
    expect((await api.list({ headers })).items).toEqual([
      {
        id: item.id,
        accountId,
        label: spanishAccount.label,
        currency: 'EUR',
        lastFour: spanishAccount.iban.slice(-4),
        status: 'connected',
      },
    ])
    expect(await sandbox.list(randomUUID())).toEqual({
      receivingAccount: null,
      items: [],
    })
    await expect(
      api.post({ headers }, item.id, { ...credit, amount: '0' }),
    ).rejects.toThrow('Amount must be positive')
    expect(postCount).toBe(0)

    const bank = new BankSync(db, plaid)
    const initial = bank.sync(accountId)
    try {
      await started
      expect(await api.post({ headers }, item.id, credit)).toEqual({
        requestId: 'sandbox-request',
        syncRequested: true,
      })
    } finally {
      releasePage()
      await initial
    }
    const followup = await db.query<{ scheduled: boolean }>(
      "SELECT next_sync_at <= now() + interval '5 seconds' AS scheduled FROM bank_connections WHERE account_id = $1",
      [accountId],
    )
    expect(followup.rows[0].scheduled).toBe(true)
    await db.query(
      'UPDATE bank_connections SET next_sync_at = now() WHERE account_id = $1',
      [accountId],
    )
    await bank.sync(accountId)
    const receipt = (
      await db.query<{ id: string }>('SELECT id FROM bank_receipts')
    ).rows[0]
    expect(receipt).toBeDefined()
    await handleDepositJob(
      { name: 'receipt', data: { id: receipt.id } },
      db,
      {
        async addBulk() {
          return []
        },
      },
      app.proofs,
      app.reconciliation,
      bank,
    )
    expect(
      (await depositById(db, app.session.merchant_id, deposit.id)).state,
    ).toBe('confirmed')

    await banking.disconnect(admin.request(), accountId, {
      grant: await bankGrant(admin, accountId, 'disconnect'),
    })
    expect((await api.list({ headers })).items[0]).toMatchObject({
      id: item.id,
      status: 'disconnected',
    })
    await expect(api.post({ headers }, item.id, credit)).rejects.toThrow(
      'no longer connected',
    )
    expect(postCount).toBe(1)
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('reconciles Plaid booked credits once, safely resumes a throttled batch, and reauthorizes the same receiving account', async () => {
  const { admin, app, accountId, create } = await setupBanking()
  const deposit = await create('exact-credit')
  const exception = await create('unknown-identity')
  const pending = await create('pending-credit')
  const shortfall = await create('shortfall-credit')
  const first = sandboxCredit(deposit.instructions.reference, 'exact-credit')
  const requests: (string | null)[] = []
  let throttle = true
  let consentLost = false
  let removalCalls = 0
  let itemNumber = 1
  let rejectOldItem = false
  const plaid = sandboxProvider((path, payload) => {
    switch (path) {
      case '/link/token/create':
        expect(payload.country_codes).toEqual(['ES'])
        if (payload.access_token) {
          expect(payload.access_token).toBe('sandbox-access-1')
          if (rejectOldItem)
            return Response.json(
              { error_code: 'ITEM_NOT_FOUND' },
              { status: 400 },
            )
          expect(payload.products).toBeUndefined()
        } else expect(payload.products).toEqual(['auth', 'transactions'])
        return Response.json({ link_token: 'sandbox-link' })
      case '/item/public_token/exchange':
        return Response.json({
          item_id: 'sandbox-item-' + itemNumber,
          access_token: 'sandbox-access-' + itemNumber,
        })
      case '/auth/get':
        return authAccounts()
      case '/item/get':
        return Response.json({ item: { error: null } })
      case '/transactions/sync': {
        expect(payload.options).toEqual({
          account_id: 'p-account',
          include_original_description: true,
        })
        const cursor =
          typeof payload.cursor === 'string' ? payload.cursor : null
        requests.push(cursor)
        if (consentLost)
          return Response.json(
            { error_code: 'ITEM_LOGIN_REQUIRED' },
            { status: 400 },
          )
        if (itemNumber === 2)
          return ledgerPage(
            [{ ...first, transaction_id: 'same-credit-new-item' }],
            'new-item-cursor',
          )
        if (cursor === null) return ledgerPage([first], 'page-one', true)
        if (cursor === 'page-one' && throttle)
          return Response.json(
            { error_code: 'RATE_LIMIT_EXCEEDED' },
            { status: 429, headers: { 'Retry-After': '300' } },
          )
        return ledgerPage(
          [
            first,
            sandboxCredit(exception.instructions.reference, null),
            sandboxCredit(pending.instructions.reference, 'pending', {
              pending: true,
            }),
            sandboxCredit(shortfall.instructions.reference, 'shortfall', {
              amount: -100,
            }),
            sandboxCredit(pending.instructions.reference, 'other-account', {
              account_id: 'other',
            }),
            sandboxCredit('unrelated', 'unrelated'),
            sandboxCredit(pending.instructions.reference, 'debit', {
              amount: 125,
            }),
          ],
          'saved-cursor',
        )
      }
      case '/item/remove':
        removalCalls++
        return removalCalls === 1
          ? Response.json({ error_code: 'INSTITUTION_DOWN' }, { status: 503 })
          : Response.json({ request_id: 'removed' })
      default:
        throw new Error('Unexpected Plaid request ' + path)
    }
  })
  const api = new OpenBankingController(new BankConnections(db, plaid), service)
  const jobs: { name: string; data: { id: string } }[] = []
  const queue = {
    async addBulk(entries: typeof jobs) {
      jobs.push(...entries)
      return []
    },
  }
  const bank = new BankSync(db, plaid)
  const job = (name: string, id = accountId) =>
    handleDepositJob(
      { name, data: { id } },
      db,
      queue,
      app.proofs,
      app.reconciliation,
      bank,
    )
  const due = () =>
    db.query(
      'UPDATE bank_connections SET next_sync_at = now() WHERE account_id = $1',
      [accountId],
    )

  await expect(
    api.begin(admin.request(), accountId, {
      action: 'connect',
      grant: token(),
    }),
  ).rejects.toThrow('Fresh verification')
  const attempt = await api.begin(admin.request(), accountId, {
    action: 'connect',
    grant: await bankGrant(admin, accountId, 'connect'),
  })
  expect((await api.list(admin.request())).accounts[0].status).toBe(
    'awaiting-consent',
  )
  await api.complete(admin.request(), accountId, {
    attemptId: attempt.attemptId,
    publicToken: 'sandbox-public',
  })
  const stored = await db.query<{ access_token: string }>(
    'SELECT access_token FROM bank_connections',
  )
  expect(stored.rows[0].access_token).not.toContain('sandbox-access-1')
  expect(plaid.unseal(stored.rows[0].access_token)).toBe('sandbox-access-1')
  await job('dispatch')
  expect(jobs).toContainEqual({
    name: 'bank-sync',
    data: { id: accountId },
    opts: expect.any(Object),
  })

  await job('bank-sync')
  expect((await api.list(admin.request())).accounts[0]).toMatchObject({
    status: 'connected',
    lastSyncAt: null,
    nextCheckAt: expect.any(Date),
    syncDelayed: true,
  })
  expect((await db.query('SELECT id FROM bank_receipts')).rows).toHaveLength(0)
  expect(requests).toEqual([null, 'page-one'])
  throttle = false
  await due()
  await job('bank-sync')
  expect(requests).toEqual([null, 'page-one', null, 'page-one'])
  expect((await api.list(admin.request())).accounts[0]).toMatchObject({
    status: 'connected',
    lastSyncAt: expect.any(Date),
    nextCheckAt: expect.any(Date),
    syncDelayed: false,
  })
  const imported = await db.query<{ id: string; status: string }>(
    'SELECT id, status FROM bank_receipts',
  )
  expect(imported.rows).toHaveLength(5)
  for (const receipt of imported.rows) {
    if (receipt.status === 'pending') await job('receipt', receipt.id)
  }
  expect(
    (await depositById(db, app.session.merchant_id, deposit.id)).state,
  ).toBe('confirmed')
  expect(
    (await depositById(db, app.session.merchant_id, pending.id)).state,
  ).toBe('created')
  const statuses = (await app.reconciliation.list(app.session, 1)).items
  expect(statuses).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        candidateId: exception.id,
        status: 'mismatch',
        reviewReason: expect.stringContaining('transaction ID'),
      }),
      expect.objectContaining({
        candidateId: shortfall.id,
        status: 'shortfall',
      }),
    ]),
  )

  // The old account remains eligible following replacement, since it still has open deposits.
  await changeAccount(admin, 'EUR', {
    kind: 'replace-account',
    accountId,
    ...firstBank,
  })
  consentLost = true
  await due()
  await job('bank-sync')
  expect(requests.at(-1)).toBe('saved-cursor')
  expect((await api.list(admin.request())).accounts[0]).toMatchObject({
    status: 'reconnect-required',
    nextCheckAt: null,
    active: false,
  })
  consentLost = false
  const renewal = await api.begin(admin.request(), accountId, {
    action: 'reconnect',
    grant: await bankGrant(admin, accountId, 'reconnect'),
  })
  await api.complete(admin.request(), accountId, {
    attemptId: renewal.attemptId,
  })
  await job('bank-sync')
  expect(requests.at(-1)).toBe('saved-cursor')
  expect((await db.query('SELECT id FROM bank_receipts')).rows).toHaveLength(5)

  consentLost = true
  await due()
  await job('bank-sync')
  consentLost = false
  rejectOldItem = true
  const newLink = await api.begin(admin.request(), accountId, {
    action: 'reconnect',
    grant: await bankGrant(admin, accountId, 'reconnect'),
  })
  itemNumber = 2
  await api.complete(admin.request(), accountId, {
    attemptId: newLink.attemptId,
    publicToken: 'new-public-token',
  })
  await job('bank-sync')
  expect((await db.query('SELECT id FROM bank_receipts')).rows).toHaveLength(6)

  await api.disconnect(admin.request(), accountId, {
    grant: await bankGrant(admin, accountId, 'disconnect'),
  })
  expect((await api.list(admin.request())).accounts[0]).toMatchObject({
    status: 'disconnected',
    nextCheckAt: null,
    revocation: 'pending',
  })
  const priorRequests = requests.length
  await job('bank-sync')
  expect(requests).toHaveLength(priorRequests)
  const removal = await db.query<{ id: string }>(
    'SELECT id FROM bank_connection_removals ORDER BY item_id',
  )
  expect(removal.rows).toHaveLength(2)
  await job('bank-remove', removal.rows[0].id)
  expect((await api.list(admin.request())).accounts[0].revocation).toBe(
    'pending',
  )
  await db.query('UPDATE bank_connection_removals SET due_at = now()')
  for (const { id } of removal.rows) await job('bank-remove', id)
  expect((await api.list(admin.request())).accounts[0].revocation).toBeNull()
  expect((await db.query('SELECT id FROM bank_receipts')).rows).toHaveLength(6)
})

test('holds competing credits across pages, investigates a version once, and flags and reverses a removed allocation', async () => {
  const { admin, app, accountId, create } = await setupBanking()
  const competing = await create('competing-credit')
  const funded = await create('removed-credit')
  const missing = await create('missing-credit')
  const merchant = app.session.merchant_id
  await db.query(
    "UPDATE deposits SET created_at = now() - interval '8 days' WHERE id = $1",
    [missing.id],
  )
  let remove = false
  const plaid = sandboxProvider((path, payload) => {
    switch (path) {
      case '/link/token/create':
        return Response.json({ link_token: 'sandbox-link' })
      case '/item/public_token/exchange':
        return Response.json({
          item_id: 'sandbox-item',
          access_token: 'sandbox-access',
        })
      case '/auth/get':
        return authAccounts()
      case '/transactions/sync': {
        if (!payload.cursor)
          return ledgerPage(
            [sandboxCredit(competing.instructions.reference, 'first')],
            'one',
            true,
          )
        if (payload.cursor === 'one')
          return ledgerPage(
            [
              sandboxCredit(competing.instructions.reference, 'second'),
              sandboxCredit(funded.instructions.reference, 'funded'),
              sandboxCredit('', 'blank-reference'),
            ],
            'two',
          )
        return Response.json({
          added: [],
          modified: [],
          removed: remove
            ? [{ account_id: 'p-account', transaction_id: 'funded' }]
            : [],
          next_cursor: 'two',
          has_more: false,
          transactions_update_status: 'HISTORICAL_UPDATE_COMPLETE',
        })
      }
      default:
        throw new Error('Unexpected Plaid request ' + path)
    }
  })
  const api = new OpenBankingController(new BankConnections(db, plaid), service)
  const attempt = await api.begin(admin.request(), accountId, {
    action: 'connect',
    grant: await bankGrant(admin, accountId, 'connect'),
  })
  await api.complete(admin.request(), accountId, {
    attemptId: attempt.attemptId,
    publicToken: 'public-token',
  })
  const bank = new BankSync(db, plaid)
  async function sync() {
    await db.query(
      'UPDATE bank_connections SET next_sync_at = now() WHERE account_id = $1',
      [accountId],
    )
    await bank.sync(accountId)
  }
  await sync()
  expect(await depositById(db, merchant, competing.id)).toMatchObject({
    state: 'created',
    reconciliation_status: 'review-required',
  })
  expect(await depositById(db, merchant, funded.id)).toMatchObject({
    state: 'confirmed',
    reconciliation_status: 'reconciled',
  })
  const overview = await app.operations.reconciliationOverview(
    admin.request(),
    {},
  )
  const ambiguity = overview.cases.find(
    (entry) => entry.depositId === competing.id,
  )
  if (!ambiguity) throw new Error('Missing competing credit case')
  expect(ambiguity.reasons).toEqual(['ambiguous-match'])
  const filtered = await app.operations.reconciliationOverview(
    admin.request(),
    {
      search: 'ambiguous match',
      depositSearch: missing.instructions.reference,
      transactionSearch: competing.instructions.reference,
      transactionPage: '2',
    },
  )
  expect(filtered.cases.map((entry) => entry.id)).toEqual([ambiguity.id])
  expect(filtered.deposits).toEqual([
    expect.objectContaining({ id: missing.id }),
  ])
  expect(filtered.transactions).toEqual([])
  expect(filtered.stats.openExceptions).toBe(overview.cases.length)

  expect(
    overview.cases.find((entry) => entry.depositId === missing.id)?.reasons,
  ).toEqual(['funds-missing'])
  expect(overview.transactions).toContainEqual(
    expect.objectContaining({ reference: '', bankStatus: 'booked' }),
  )
  const firstVersion = await app.operations.reconciliationDetails(
    admin.request(),
    ambiguity.id,
  )
  expect(firstVersion.investigations).toHaveLength(1)
  const jobs: { name: string; data: { id: string } }[] = []
  await handleInvestigationJob({ name: 'dispatch', data: {} }, db, {
    async addBulk(entries: typeof jobs) {
      jobs.push(...entries)
      return []
    },
  })
  expect(jobs).toContainEqual(
    expect.objectContaining({
      name: 'investigate',
      data: { id: firstVersion.investigations[0].id },
    }),
  )

  await sync()
  expect(
    (await app.operations.reconciliationDetails(admin.request(), ambiguity.id))
      .investigations,
  ).toHaveLength(1)

  const keys = ['OPENAI_RECONCILIATION_MODEL', 'OPENAI_API_KEY'] as const
  const previous = keys.map((name) => [name, process.env[name]] as const)
  process.env.OPENAI_RECONCILIATION_MODEL = 'gpt-4o-mini'
  process.env.OPENAI_API_KEY = 'test-key'
  try {
    let calls = 0
    const id = String(firstVersion.investigations[0].id)
    const disabled = { reconciliation: 0, proof: 1, concurrent: 1 }
    const enabled = { ...disabled, reconciliation: 3 }
    await updateAiQuotas(db, 'registered', disabled)
    const unexpectedExecution = async () => {
      calls++
      throw new Error('A blocked investigation started')
    }
    await processReconciliationInvestigation(db, id, unexpectedExecution)
    expect(calls).toBe(0)
    expect(
      (
        await app.operations.reconciliationDetails(
          admin.request(),
          ambiguity.id,
        )
      ).investigations[0],
    ).toMatchObject({
      status: 'queued',
      aiBlockReason: 'quota',
      usedAgent: false,
    })
    await updateAiQuotas(db, 'registered', enabled)
    await processReconciliationInvestigation(
      db,
      id,
      (database, tenant, evidence, version, audit, execution) =>
        investigateWithAgent(
          database,
          tenant,
          evidence,
          version,
          audit,
          execution,
          async (_url, init) => {
            const input = JSON.parse(String(init?.body)) as {
              store: boolean
              input: unknown[]
            }
            expect(input.store).toBe(false)
            calls++
            if (calls === 1)
              return Response.json({
                output: [
                  {
                    type: 'function_call',
                    name: 'get_deposit',
                    call_id: 'deposit-facts',
                    arguments: '{}',
                  },
                ],
              })
            expect(input.input).toContainEqual(
              expect.objectContaining({
                type: 'function_call_output',
                call_id: 'deposit-facts',
              }),
            )
            return Response.json({
              output: [
                {
                  type: 'message',
                  content: [
                    {
                      type: 'output_text',
                      text: JSON.stringify({
                        assessment: 'contradictory-evidence',
                        summary: 'Two booked credits match the deposit.',
                        recommendation: 'review-duplicate',
                        evidence: [{ record: competing.id, version }],
                      }),
                    },
                  ],
                },
              ],
            })
          },
        ),
    )
    expect(calls).toBe(2)
    const details = await app.operations.reconciliationDetails(
      admin.request(),
      ambiguity.id,
    )
    expect(details.investigations[0]).toMatchObject({
      status: 'complete',
      usedAgent: true,
      trace: [expect.objectContaining({ tool: 'get_deposit' })],
      result: { recommendation: 'review-duplicate' },
    })
    const manual = await app.operations.investigate(
      admin.request(),
      ambiguity.id,
    )
    await expect(
      app.operations.investigate(admin.request(), ambiguity.id),
    ).rejects.toThrow('already pending')
    await updateAiQuotas(db, 'registered', disabled)
    await processReconciliationInvestigation(db, manual.id, unexpectedExecution)
    expect(calls).toBe(2)
    expect(
      (
        await app.operations.reconciliationDetails(
          admin.request(),
          ambiguity.id,
        )
      ).investigations[0],
    ).toMatchObject({ id: manual.id, status: 'failed', aiBlockReason: 'quota' })
    await updateAiQuotas(db, 'registered', enabled)
    await expect(
      app.operations.investigate(admin.request(), ambiguity.id),
    ).resolves.toMatchObject({ queued: true })
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }

  const competingDeposit = await app.operations.detail(
    admin.request(),
    competing.id,
  )
  const candidate = competingDeposit.receipts[0]
  expect(
    await app.verified({
      action: 'reconcile-transaction',
      depositId: competing.id,
      version: competingDeposit.deposit.version,
      receiptId: candidate.id,
      evidenceRevision: candidate.evidenceRevision,
      reason: 'Reviewed the original transfer details',
    }),
  ).toMatchObject({ state: 'created', reconciliationStatus: 'review-required' })

  remove = true
  await sync()
  const disputed = await app.operations.detail(admin.request(), funded.id)
  const receipt = disputed.receipts.find(
    (entry) => entry.allocatedDepositId === funded.id,
  )
  if (!receipt) throw new Error('Missing reserved allocation')
  expect(disputed.deposit).toMatchObject({
    state: 'confirmed',
    reconciliationStatus: 'review-required',
  })
  expect(disputed.reconciliation?.reasons).toEqual(['transaction-removed'])
  expect(receipt.bankStatus).toBe('removed')
  expect(
    await app.verified({
      action: 'reverse-reconciliation',
      depositId: funded.id,
      version: disputed.deposit.version,
      receiptId: receipt.id,
      evidenceRevision: receipt.evidenceRevision,
      reason: 'The booked credit was removed',
    }),
  ).toMatchObject({ state: 'confirmed' })
  await sync()
  expect(
    (await app.operations.detail(admin.request(), funded.id)).receipts.find(
      (entry) => entry.id === receipt.id,
    ),
  ).toMatchObject({
    allocatedDepositId: null,
    bankStatus: 'removed',
  })
  expect(
    (await app.operations.reconciliationOverview(admin.request(), {})).stats
      .activity,
  ).toContainEqual({ action: 'reconciliation-reversed', count: 1 })
})

test('rejects mismatched consent, enforces tenant and role boundaries, and discards results from a disconnected run', async () => {
  const { admin, app, accountId, create } = await setupBanking()
  const deposit = await create('racing-credit')
  let mismatch = true
  let entered!: () => void
  let respond!: (result: Response) => void
  const started = new Promise<void>((resolve) => {
    entered = resolve
  })
  const delayed = new Promise<Response>((resolve) => {
    respond = resolve
  })
  const plaid = sandboxProvider((path) => {
    switch (path) {
      case '/link/token/create':
        return Response.json({ link_token: 'link' })
      case '/item/public_token/exchange':
        return Response.json({
          item_id: mismatch ? 'mismatched-item' : 'matching-item',
          access_token: 'sandbox-access',
        })
      case '/auth/get':
        return authAccounts(mismatch ? firstBank.iban : spanishAccount.iban)
      case '/transactions/sync':
        entered()
        return delayed
      case '/item/remove':
        return Response.json({ request_id: 'removed' })
      default:
        throw new Error('Unexpected route ' + path)
    }
  })
  const api = new OpenBankingController(new BankConnections(db, plaid), service)
  const other = await provisionFirstAdmin(
    db,
    { slug: 'banking-other-merchant', name: 'Other merchant' },
    otherEmail,
  )
  await controller.activate(request, { token: other?.raw, password })
  const foreign = await signIn(otherEmail)
  await expect(
    api.begin(foreign.request(), accountId, {
      action: 'connect',
      grant: token(),
    }),
  ).rejects.toThrow('Receiving account unavailable')
  expect((await api.list(foreign.request())).accounts).toEqual([])
  await service.invite(app.session, staffEmail, 'agent')
  await controller.activate(request, {
    token: inboxLink('activation', staffEmail),
    password,
  })
  const operator = await signIn(staffEmail)
  await expect(
    api.begin(operator.request(), accountId, {
      action: 'connect',
      grant: token(),
    }),
  ).rejects.toThrow('unavailable')
  expect((await api.list(operator.request())).accounts[0].id).toBe(accountId)

  const connect = async () =>
    api.begin(admin.request(), accountId, {
      action: 'connect',
      grant: await bankGrant(admin, accountId, 'connect'),
    })
  const cancellation = await connect()
  await api.cancel(admin.request(), accountId, {
    attemptId: cancellation.attemptId,
  })
  await expect(
    api.complete(admin.request(), accountId, {
      attemptId: cancellation.attemptId,
      publicToken: 'public',
    }),
  ).rejects.toThrow('attempt ended')
  const wrongAccount = await connect()
  await expect(
    api.complete(admin.request(), accountId, {
      attemptId: wrongAccount.attemptId,
      publicToken: 'public',
    }),
  ).rejects.toThrow('same IBAN and currency')
  expect((await api.list(admin.request())).accounts[0].status).toBe(
    'disconnected',
  )
  mismatch = false
  const attempt = await connect()
  await api.complete(admin.request(), accountId, {
    attemptId: attempt.attemptId,
    publicToken: 'public',
  })
  const bank = new BankSync(db, plaid)
  const running = bank.sync(accountId)
  await started
  await api.disconnect(admin.request(), accountId, {
    grant: await bankGrant(admin, accountId, 'disconnect'),
  })
  respond(
    ledgerPage(
      [sandboxCredit(deposit.instructions.reference, 'racing-credit')],
      'cursor',
    ),
  )
  await running
  expect((await db.query('SELECT id FROM bank_receipts')).rows).toEqual([])
  expect(
    (await depositById(db, app.session.merchant_id, deposit.id)).state,
  ).toBe('created')
})

test('AI admissions honor the shared UTC budget, per-workspace quota and concurrency', async () => {
  const previous = {
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    OPENAI_PROOF_MODEL: process.env.OPENAI_PROOF_MODEL,
    OPENAI_RECONCILIATION_MODEL: process.env.OPENAI_RECONCILIATION_MODEL,
    AI_SUPPORT_EMAIL: process.env.AI_SUPPORT_EMAIL,
  }
  process.env.OPENAI_API_KEY = 'test'
  process.env.OPENAI_PROOF_MODEL = 'gpt-4o-mini'
  process.env.OPENAI_RECONCILIATION_MODEL = 'gpt-4o-mini'
  process.env.AI_SUPPORT_EMAIL = 'help@example.test'
  try {
    const owner = await activateOwner()
    const auth = await service.session(owner.token())
    const {
      rows: [other],
    } = await db.query<{ id: string }>(
      "INSERT INTO merchants (slug, name) VALUES ('second-ai-workspace', 'Second') RETURNING id",
    )
    const proof = openAiPlan('proof')
    const recon = openAiPlan('reconciliation')
    if (!proof || !recon) throw new Error('Missing execution plans')
    const admit = (
      workspace: string,
      feature: 'proof' | 'reconciliation',
      id: string,
    ) =>
      transaction(db, (client) =>
        admitAiExecution(
          client,
          workspace,
          feature,
          id,
          0,
          feature === 'proof' ? proof : recon,
        ),
      )

    const workId = randomUUID()
    const first = await admit(auth.merchant_id, 'proof', workId)
    if (first.kind !== 'admitted')
      throw new Error('Missing initial reservation')
    expect(await admit(auth.merchant_id, 'proof', workId)).toEqual({
      kind: 'duplicate',
    })
    expect(
      await admit(auth.merchant_id, 'reconciliation', randomUUID()),
    ).toMatchObject({ kind: 'busy' })

    const execution = new PaidAiExecution(db, first.reservation)
    await expect(
      execution.call({}, async () => {
        throw new Error('Provider response lost')
      }),
    ).rejects.toThrow('response lost')
    await expect(
      execution.call({}, async () => Response.json({})),
    ).rejects.toThrow('model call limit')
    await settleAiExecution(db, first.reservation.id, 'failed')
    expect(await admit(auth.merchant_id, 'proof', randomUUID())).toMatchObject({
      kind: 'quota',
    })
    expect(await aiOperatorStatistics(db)).toMatchObject({
      usage: [
        expect.objectContaining({
          accounted_nanos: proof.perCallBound.toString(),
          reserved_nanos: '0',
          calls_without_cost: '1',
        }),
      ],
    })

    await db.query(
      'UPDATE ai_executions SET accounted_nanos = $1 WHERE id = $2',
      [
        (
          monthlyBudgetNanos -
          recon.perCallBound * BigInt(recon.limits.modelCalls)
        ).toString(),
        first.reservation.id,
      ],
    )
    const otherRun = await admit(other.id, 'proof', randomUUID())
    if (otherRun.kind !== 'admitted')
      throw new Error('Missing cross-workspace reservation')
    expect(
      await admit(auth.merchant_id, 'reconciliation', randomUUID()),
    ).toMatchObject({ kind: 'budget' })
    const controller = new AiGovernanceController(db, service)
    await expect(controller.status(owner.request())).resolves.toMatchObject({
      warning: true,
      exhausted: false,
      supportEmail: 'help@example.test',
      percentages: { proof: 100 },
    })
    expect(await aiWorkspaceUsage(db, other.id, false, false)).toEqual({
      warning: true,
      exhausted: false,
    })
    await expect(controller.status({ headers: {} })).rejects.toThrow()

    await db.query(
      "UPDATE ai_executions SET deadline_at = clock_timestamp() - interval '1 minute' WHERE id = $1",
      [otherRun.reservation.id],
    )
    await recoverExpiredAiExecutions(db)
    expect(
      await admit(auth.merchant_id, 'reconciliation', randomUUID()),
    ).toMatchObject({ kind: 'admitted' })

    await db.query(
      "UPDATE ai_executions SET budget_month = date '2000-01-01', quota_day = date '2000-01-01', settled_at = now(), accounted_nanos = 0",
    )
    expect(
      await aiWorkspaceUsage(db, auth.merchant_id, true, false),
    ).toMatchObject({
      warning: false,
      percentages: { global: 0, reconciliation: 0, proof: 0 },
    })
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})

test('paused paid proof assessment preserves manual review and can be retried explicitly', async () => {
  const admin = await activateOwner()
  const app = await depositFixture(admin)
  const key = await app.verified({
    action: 'create-key',
    label: 'Paid proof fixture',
    scopes: ['deposit:create', 'proof:upload'],
  })
  if (!('secret' in key)) throw new Error('Missing API key')
  const created = await app.merchantApi.create(
    machine(key.secret),
    depositRequest,
    httpStatus(),
  )
  const proof = await app.merchantApi.upload(
    machine(key.secret, 'paid-proof', pdf),
    created.id,
  )
  await app.proofs.process(proof.id, async () => true)

  const keys = [
    'PROOF_AI_PROVIDER',
    'OPENAI_API_KEY',
    'OPENAI_PROOF_MODEL',
  ] as const
  const previous = keys.map((name) => [name, process.env[name]] as const)
  process.env.PROOF_AI_PROVIDER = 'openai'
  process.env.OPENAI_API_KEY = 'test'
  process.env.OPENAI_PROOF_MODEL = 'gpt-4o-mini'
  let paidCalls = 0
  const assess: typeof assessProof = (bytes, type, deposit, execution) =>
    assessProof(bytes, type, deposit, execution, async () => {
      paidCalls++
      return Response.json({
        usage: { input_tokens: 110, output_tokens: 25 },
        output: [
          {
            content: [
              {
                type: 'output_text',
                text: JSON.stringify({
                  amount: 'match',
                  currency: 'match',
                  account: 'match',
                  reference: 'match',
                  date: 'absent',
                  reason: 'Reviewed the payment proof.',
                }),
              },
            ],
          },
        ],
      })
    })
  try {
    await updateAiQuotas(db, 'registered', {
      reconciliation: 3,
      proof: 0,
      concurrent: 1,
    })
    await app.proofs.process(proof.id, async () => true, assess)
    expect(paidCalls).toBe(0)
    const detail = await app.operations.detail(admin.request(), created.id)
    expect(detail.proofs[0]).toMatchObject({
      status: 'assessment-error',
      aiBlockReason: 'quota',
    })
    await expect(
      app.operations.download(admin.request(), created.id, proof.id),
    ).resolves.toBeTruthy()

    await updateAiQuotas(db, 'registered', {
      reconciliation: 3,
      proof: 1,
      concurrent: 1,
    })
    await app.proofs.retry(app.session, created.id, proof.id)
    await app.proofs.process(proof.id, async () => true, assess)
    await app.proofs.process(proof.id, async () => true, assess)
    expect(paidCalls).toBe(1)
    expect(
      (await app.operations.detail(admin.request(), created.id)).proofs[0],
    ).toMatchObject({
      status: 'assessed',
      outcome: 'credible',
      aiBlockReason: null,
    })
    expect((await aiOperatorStatistics(db)).usage).toEqual([
      expect.objectContaining({
        feature: 'proof',
        executions: 1,
        input_tokens: '110',
        output_tokens: '25',
      }),
    ])
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})
