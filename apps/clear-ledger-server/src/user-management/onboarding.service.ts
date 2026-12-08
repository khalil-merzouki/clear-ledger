import { randomUUID } from 'node:crypto'
import { ConflictException } from '@nestjs/common'
import { provisionReceivingAccount } from '../merchant-configuration/configuration.service'
import {
  transaction,
  type IdentityDatabase,
  type IdentityQuery,
} from './database'
import {
  findChallenge,
  invalidSignIn,
  issueChallenge,
  newSession,
  throttle,
  unavailable,
  userByEmail,
  type User,
} from './identity-store'
import { IdentityMail } from './mail'
import type { MerchantSetup } from './onboarding.schemas'
import {
  authConfiguration,
  digest,
  emailCode,
  equalDigest,
  hashPassword,
  otpDigest,
  policy,
  token,
  verifyPassword,
} from './security'

type Signup = {
  id: string
  email: string
  password_hash: string
  auth_version: number
  browser_digest: string | null
  confirmed_at: Date | null
}

const signupChallenge = 'onboarding-email'
const availableSignup = `s.expires_at > now() AND NOT EXISTS (
  SELECT 1 FROM merchant_users u WHERE u.email = s.email
)`

export class OnboardingService {
  private readonly config = authConfiguration()

  constructor(
    private readonly pool: IdentityDatabase,
    private readonly mail: Pick<
      IdentityMail,
      'onboarding' | 'code'
    > = new IdentityMail(),
  ) {}

  async pending(email: string) {
    return (
      await this.pool.query<Signup>(
        `SELECT s.* FROM merchant_signups s WHERE s.email = $1 AND s.confirmed_at IS NOT NULL AND ${availableSignup}`,
        [email],
      )
    ).rows[0]
  }

  private async throttleEmail(email: string, ip: string) {
    await throttle(this.pool, `signup:ip:${ip}`, 60, 900)
    await throttle(this.pool, `signup:email:${email}`, 8, 900)
  }

  async signUp(email: string, password: string, ip: string, browser = token()) {
    await this.throttleEmail(email, ip)
    const hash = await hashPassword(password)
    const result = await transaction(this.pool, async (db) => {
      await db.query(
        'DELETE FROM merchant_signups WHERE id IN (SELECT id FROM merchant_signups WHERE expires_at <= now() LIMIT 100 FOR UPDATE SKIP LOCKED)',
      )
      if (await userByEmail(db, email)) return 'existing'
      const created = await db.query(
        `INSERT INTO merchant_signups (email, password_hash, browser_digest)
        VALUES ($1, $2, $3)
        ON CONFLICT (email) DO UPDATE SET id = EXCLUDED.id, password_hash = EXCLUDED.password_hash,
          auth_version = 0, browser_digest = EXCLUDED.browser_digest, confirmation_digest = NULL,
          confirmation_expires_at = NULL, reset_digest = NULL, reset_expires_at = NULL,
          setup_digest = NULL, confirmed_at = NULL, expires_at = EXCLUDED.expires_at
        WHERE merchant_signups.expires_at <= now()
        RETURNING id`,
        [email, hash, digest(browser)],
      )
      return created.rowCount ? this.issueConfirmation(db, email) : undefined
    })
    if (result === 'existing') void this.mail.onboarding('existing', email)
    else if (result) void this.mail.onboarding('confirm', email, result)
    return browser
  }

  async resend(email: string, ip: string) {
    await this.throttleEmail(email, ip)
    const raw = await this.issueConfirmation(this.pool, email)
    if (raw) void this.mail.onboarding('confirm', email, raw)
    else if (await userByEmail(this.pool, email))
      void this.mail.onboarding('existing', email)
  }

  private async issueConfirmation(db: IdentityQuery, email: string) {
    const raw = token()
    const result = await db.query(
      `UPDATE merchant_signups s SET confirmation_digest = $2,
        confirmation_expires_at = now() + $3 * interval '1 minute'
        WHERE s.email = $1 AND s.confirmed_at IS NULL AND ${availableSignup}
        RETURNING s.id`,
      [email, digest(raw), policy.linkMinutes],
    )
    return result.rowCount ? raw : undefined
  }

  async confirm(raw: string, ip: string, browser?: string, password?: string) {
    await throttle(this.pool, `signup-confirm:ip:${ip}`, 60, 900)
    await throttle(this.pool, `signup-confirm:link:${digest(raw)}`, 12, 900)
    return transaction(this.pool, async (db) => {
      const row = (
        await db.query<Signup>(
          `SELECT s.* FROM merchant_signups s WHERE s.confirmation_digest = $1
          AND s.confirmation_expires_at > now() AND ${availableSignup} FOR UPDATE`,
          [digest(raw)],
        )
      ).rows[0]
      if (!row) throw unavailable()
      const originalBrowser = browser && row.browser_digest === digest(browser)
      if (!originalBrowser && !password)
        return { passwordRequired: true } as const
      if (
        !originalBrowser &&
        !(await verifyPassword(password ?? '', row.password_hash))
      )
        throw invalidSignIn()
      const setup = token()
      await db.query(
        `UPDATE merchant_signups SET confirmed_at = now(), expires_at = now() + interval '24 hours',
          browser_digest = NULL, confirmation_digest = NULL, confirmation_expires_at = NULL,
          setup_digest = $2 WHERE id = $1`,
        [row.id, digest(setup)],
      )
      return { setup, passwordRequired: false } as const
    })
  }

  async startResume(signup: Signup) {
    const id = randomUUID()
    const code = emailCode()
    await issueChallenge(this.pool, {
      id,
      kind: signupChallenge,
      operation: signup.id,
      authVersion: signup.auth_version,
      secret: otpDigest(this.config.otpSecret, id, code),
    })
    void this.mail.code('login', signup.email, code)
    return { id }
  }

  async isResumeChallenge(id: string) {
    return Boolean(await findChallenge(this.pool, id, signupChallenge))
  }

  async resendResume(id: string) {
    const code = emailCode()
    const result = await this.pool.query<{ email: string }>(
      `UPDATE auth_challenges c SET secret = $2, attempts = 0, issued_at = now(),
        expires_at = now() + $3 * interval '1 minute'
        FROM merchant_signups s WHERE c.id = $1 AND c.kind = $6
        AND s.id::text = c.operation AND s.auth_version = c.auth_version
        AND s.confirmed_at IS NOT NULL AND ${availableSignup}
        AND c.issued_at <= now() - $4 * interval '1 second' AND c.attempts < $5
        RETURNING s.email`,
      [
        id,
        otpDigest(this.config.otpSecret, id, code),
        policy.codeMinutes,
        policy.resendSeconds,
        policy.attempts,
        signupChallenge,
      ],
    )
    if (result.rows[0]) void this.mail.code('login', result.rows[0].email, code)
  }

  async verifyResume(id: string, code: string) {
    const setup = await transaction(this.pool, async (db) => {
      const challenge = await findChallenge(db, id, signupChallenge, true)
      if (!challenge || challenge.attempts >= policy.attempts) return
      if (
        !equalDigest(
          otpDigest(this.config.otpSecret, id, code),
          challenge.secret,
        )
      ) {
        await db.query(
          'UPDATE auth_challenges SET attempts = attempts + 1 WHERE id = $1',
          [id],
        )
        return
      }
      const raw = token()
      const updated = await db.query(
        `UPDATE merchant_signups s SET setup_digest = $3 WHERE s.id = $1
          AND s.auth_version = $2 AND s.confirmed_at IS NOT NULL AND ${availableSignup}`,
        [challenge.operation, challenge.auth_version, digest(raw)],
      )
      await db.query('DELETE FROM auth_challenges WHERE id = $1', [id])
      if (updated.rowCount) return raw
    })
    if (!setup) throw invalidSignIn()
    return setup
  }

  async requestRecovery(email: string) {
    const raw = token()
    const result = await this.pool.query(
      `UPDATE merchant_signups s SET reset_digest = $2,
        reset_expires_at = now() + $3 * interval '1 minute'
        WHERE s.email = $1 AND ${availableSignup} RETURNING s.id`,
      [email, digest(raw), policy.linkMinutes],
    )
    if (result.rowCount) void this.mail.onboarding('recover', email, raw)
  }

  async recover(raw: string, password: string, ip: string) {
    await throttle(this.pool, `signup-recover:ip:${ip}`, 60, 900)
    const hash = await hashPassword(password)
    const browser = token()
    const result = await transaction(this.pool, async (db) => {
      const result = await db.query<Signup>(
        `UPDATE merchant_signups s SET password_hash = $2, auth_version = auth_version + 1,
          reset_digest = NULL, reset_expires_at = NULL, setup_digest = NULL,
          confirmation_digest = NULL, confirmation_expires_at = NULL, browser_digest = $3
          WHERE s.reset_digest = $1 AND s.reset_expires_at > now() AND ${availableSignup}
          RETURNING s.*`,
        [digest(raw), hash, digest(browser)],
      )
      const signup = result.rows[0]
      if (!signup) throw unavailable()
      return {
        signup,
        confirmation: signup.confirmed_at
          ? undefined
          : await this.issueConfirmation(db, signup.email),
      }
    })
    if (result.confirmation)
      void this.mail.onboarding(
        'confirm',
        result.signup.email,
        result.confirmation,
      )
    return browser
  }

  private async setupSignup(db: IdentityQuery, raw?: string, lock = false) {
    if (!raw) throw invalidSignIn()
    const row = (
      await db.query<Signup>(
        `SELECT s.* FROM merchant_signups s WHERE s.setup_digest = $1
        AND s.confirmed_at IS NOT NULL AND ${availableSignup}${lock ? ' FOR UPDATE' : ''}`,
        [digest(raw)],
      )
    ).rows[0]
    if (!row) throw invalidSignIn()
    return row
  }

  async checkSetup(raw?: string) {
    const { email } = await this.setupSignup(this.pool, raw)
    return { email }
  }

  async complete(raw: string | undefined, setup: MerchantSetup) {
    return transaction(this.pool, async (db) => {
      const signup = await this.setupSignup(db, raw, true)
      const slug = setup.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 40)
      const merchant = await db.query<{ id: string }>(
        'INSERT INTO merchants (slug, name, business_registration_number) VALUES ($1, $2, $3) RETURNING id',
        [
          `${slug || 'merchant'}-${randomUUID()}`,
          setup.name,
          setup.businessRegistrationNumber,
        ],
      )
      const users = await db.query<User>(
        `INSERT INTO merchant_users (merchant_id, email, password_hash, role, status)
          VALUES ($1, $2, $3, 'admin', 'active') ON CONFLICT (email) DO NOTHING RETURNING *`,
        [merchant.rows[0].id, signup.email, signup.password_hash],
      )
      const admin = users.rows[0]
      if (!admin)
        throw new ConflictException(
          'This email is already associated with ClearLedger',
        )
      for (const account of setup.accounts)
        await provisionReceivingAccount(db, admin, account)
      await db.query('DELETE FROM merchant_signups WHERE id = $1', [signup.id])
      return newSession(db, admin)
    })
  }
}
