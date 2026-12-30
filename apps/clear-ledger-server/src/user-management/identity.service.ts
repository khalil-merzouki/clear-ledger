import { randomUUID } from 'node:crypto'
import {
  BadRequestException,
  ConflictException,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import {
  initializeIdentitySchema,
  openIdentityDatabase,
  transaction,
  type IdentityClient,
  type IdentityDatabase,
} from './database'
import { IdentityMail } from './mail'
import { OnboardingService } from './onboarding.service'
import {
  checkGrant,
  findChallenge,
  forbidden,
  getSession,
  invalidSignIn,
  issueChallenge,
  issueLink,
  lockSession,
  lockUser,
  newGrant,
  newSession,
  operationKey,
  passkeys,
  publicUser,
  requireActive,
  requireAdmin,
  revokeSessions,
  throttle,
  unavailable,
  userByEmail,
  type Challenge,
  type Session,
  type User,
} from './identity-store'
import type { Operation, Role } from './schemas'
import {
  authConfiguration,
  digest,
  emailCode,
  equalDigest,
  hashPassword,
  otpDigest,
  policy,
  verifyPassword,
} from './security'

@Injectable()
export class IdentityService implements OnModuleInit, OnModuleDestroy {
  private readonly config = authConfiguration()
  constructor(
    private readonly pool: IdentityDatabase = openIdentityDatabase(),
    private readonly mail: Pick<
      IdentityMail,
      'link' | 'code'
    > = new IdentityMail(),
    readonly onboarding = new OnboardingService(pool),
  ) {}

  onModuleInit() {
    return initializeIdentitySchema(this.pool)
  }

  onModuleDestroy() {
    return this.pool.end()
  }

  session(token?: string, touch = true) {
    return getSession(this.pool, token, touch)
  }

  async signOut(token?: string) {
    if (token)
      await this.pool.query('DELETE FROM user_sessions WHERE digest = $1', [
        digest(token),
      ])
  }

  private async publicThrottle(kind: string, email: string, ip: string) {
    await throttle(this.pool, `${kind}:ip:${ip}`, 60, 900)
    await throttle(this.pool, `${kind}:email:${email}`, 12, 900)
  }

  private async issueCode(
    kind: 'login' | 'step',
    user?: User,
    session?: Session,
    operation?: string,
  ) {
    const id = randomUUID()
    const code = emailCode()
    await issueChallenge(this.pool, {
      id,
      kind: `${kind}-email`,
      user,
      session,
      operation,
      secret: otpDigest(this.config.otpSecret, id, code),
    })
    if (kind === 'login') {
      if (user) void this.mail.code(kind, user.email, code)
      return { id }
    }
    if (session?.is_demo)
      return { id, delivery: 'sent' as const, demoCode: code }
    return {
      id,
      delivery: user ? await this.mail.code(kind, user.email, code) : 'retry',
    }
  }

  async startPassword(email: string, password: string, ip: string) {
    await this.publicThrottle('password', email, ip)
    const user = await userByEmail(this.pool, email)
    const signup = user ? undefined : await this.onboarding.pending(email)
    const valid = await verifyPassword(
      password,
      user?.password_hash ?? signup?.password_hash,
    )
    if (valid && signup) return this.onboarding.startResume(signup)
    if (!valid || user?.status !== 'active')
      throw invalidSignIn('Incorrect email or password.')
    const { id } = await this.issueCode('login', user)
    return { id }
  }

  async resendCode(
    id: string,
    kind: 'login' | 'step',
    ip: string,
    session?: Session,
  ) {
    await throttle(this.pool, `resend:${ip}`, 60, 900)
    if (kind === 'login' && (await this.onboarding.isResumeChallenge(id))) {
      await this.onboarding.resendResume(id)
      return { accepted: true }
    }
    const code = emailCode()
    const user = await transaction(this.pool, async (db) => {
      const initial = await findChallenge(db, id, `${kind}-email`)
      if (!initial) return
      const actor = session
        ? await lockSession(db, session)
        : await lockUser(db, initial.user_id)
      const challenge = await findChallenge(db, id, `${kind}-email`, true)
      if (
        !this.matchesChallenge(challenge, actor, session) ||
        !challenge ||
        challenge.attempts >= policy.attempts
      )
        return
      const updated = await db.query(
        `
        UPDATE auth_challenges SET secret = $2, attempts = 0, issued_at = now(),
          expires_at = now() + $3 * interval '1 minute'
          WHERE id = $1 AND issued_at <= now() - $4 * interval '1 second'
      `,
        [
          id,
          otpDigest(this.config.otpSecret, id, code),
          policy.codeMinutes,
          policy.resendSeconds,
        ],
      )
      return updated.rowCount ? actor : undefined
    })
    if (kind === 'login') {
      if (user) void this.mail.code(kind, user.email, code)
      return { accepted: true }
    }
    return {
      delivery: user ? await this.mail.code(kind, user.email, code) : 'retry',
    }
  }

  private matchesChallenge(
    challenge: Challenge | undefined,
    user?: User,
    session?: Session,
  ) {
    return Boolean(
      challenge &&
      user?.status === 'active' &&
      challenge.user_id === user.id &&
      challenge.auth_version === user.auth_version &&
      challenge.session_digest === (session?.session_digest ?? null),
    )
  }

  async verifyCode(
    id: string,
    code: string,
    kind: 'login' | 'step',
    session?: Session,
  ) {
    const result = await transaction(this.pool, async (db) => {
      const initial = await findChallenge(db, id, `${kind}-email`)
      if (!initial) return
      const user = session
        ? await lockSession(db, session)
        : await lockUser(db, initial.user_id)
      const challenge = await findChallenge(db, id, `${kind}-email`, true)
      if (
        !challenge ||
        challenge.attempts >= policy.attempts ||
        challenge.session_digest !== (session?.session_digest ?? null)
      )
        return
      if (
        !this.matchesChallenge(challenge, user, session) ||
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
      await db.query('DELETE FROM auth_challenges WHERE id = $1', [id])
      return session && challenge.operation
        ? newGrant(db, session, challenge.operation)
        : newSession(db, requireActive(user))
    })
    if (!result) throw invalidSignIn()
    return result
  }

  async requestReset(email: string, ip: string) {
    await this.publicThrottle('reset', email, ip)
    const link = await transaction(this.pool, async (db) => {
      const owner = await userByEmail(db, email)
      const user = owner && (await lockUser(db, owner.id))
      if (user && user.status !== 'pending') return issueLink(db, user, 'reset')
    })
    if (link) void this.mail.link('reset', link.email, link.raw)
    else await this.onboarding.requestRecovery(email)
  }

  async consumeLink(
    kind: 'activation' | 'reset',
    raw: string,
    password: string,
  ) {
    const hash = await hashPassword(password)
    await transaction(this.pool, async (db) => {
      const id = digest(raw)
      const link = await db.query<{ user_id: string }>(
        'SELECT user_id FROM user_links WHERE digest = $1 AND kind = $2 AND expires_at > now()',
        [id, kind],
      )
      const candidate = link.rows[0]
      if (!candidate) throw unavailable()
      const user = await lockUser(db, candidate.user_id)
      if (
        !user ||
        (kind === 'activation'
          ? user.status !== 'pending'
          : user.status === 'pending')
      )
        throw unavailable()
      const used = await db.query(
        'DELETE FROM user_links WHERE digest = $1 AND expires_at > now()',
        [id],
      )
      if (!used.rowCount) throw unavailable()
      await db.query(
        `
        UPDATE merchant_users SET password_hash = $2, auth_version = auth_version + 1,
        status = CASE WHEN $3 = 'activation' THEN 'active' ELSE status END WHERE id = $1
      `,
        [user.id, hash, kind],
      )
      await revokeSessions(db, user.id)
      if (kind === 'reset')
        await db.query('DELETE FROM user_passkeys WHERE user_id = $1', [
          user.id,
        ])
    })
  }

  async listUsers(session: Session) {
    requireAdmin(session)
    const result = await this.pool.query<User>(
      'SELECT * FROM merchant_users WHERE merchant_id = $1 ORDER BY email',
      [session.merchant_id],
    )
    return result.rows.map(publicUser)
  }

  private async adminTransaction<T>(
    session: Session,
    operation: (db: IdentityClient, actor: Session) => Promise<T>,
  ) {
    return transaction(this.pool, async (db) => {
      await db.query('SELECT 1 FROM merchants WHERE id = $1 FOR UPDATE', [
        session.merchant_id,
      ])
      const actor = await lockSession(db, session)
      requireAdmin(actor)
      if (actor.is_demo) throw forbidden()
      return operation(db, actor)
    })
  }

  private async target(db: IdentityClient, actor: Session, userId: string) {
    const user = await lockUser(db, userId)
    if (!user || user.merchant_id !== actor.merchant_id) throw forbidden()
    return user
  }

  private async preserveAdmin(db: IdentityClient, user: User) {
    if (user.status !== 'active' || user.role !== 'admin') return
    const other = await db.query(
      `
      SELECT 1 FROM merchant_users WHERE merchant_id = $1 AND role = 'admin'
      AND status = 'active' AND id <> $2 LIMIT 1
    `,
      [user.merchant_id, user.id],
    )
    if (!other.rowCount)
      throw new ConflictException(
        'The merchant must retain an active administrator',
      )
  }

  async invite(session: Session, email: string, role: Role, grant?: string) {
    const { user, link } = await this.adminTransaction(
      session,
      async (db, actor) => {
        if (role === 'admin')
          await checkGrant(
            db,
            grant ?? '',
            actor,
            operationKey({ kind: 'invite-admin', email }),
          )
        const result = await db.query<User>(
          `
        INSERT INTO merchant_users (merchant_id, email, role) VALUES ($1, $2, $3)
        ON CONFLICT (email) DO NOTHING RETURNING *
      `,
          [actor.merchant_id, email, role],
        )
        const user = result.rows[0]
        if (!user) throw new ConflictException('This email is unavailable')
        return { user, link: await issueLink(db, user, 'activation') }
      },
    )
    return {
      user: publicUser(user),
      delivery: await this.mail.link('activation', link.email, link.raw),
    }
  }

  async sendUserLink(
    session: Session,
    id: string,
    kind: 'activation' | 'reset',
    grant?: string,
  ) {
    const link = await this.adminTransaction(session, async (db, actor) => {
      const user = await this.target(db, actor, id)
      if (
        kind === 'activation'
          ? user.status !== 'pending'
          : user.status === 'pending'
      )
        throw new ConflictException(
          'This operation is unavailable for the current account status',
        )
      if (kind === 'reset')
        await checkGrant(
          db,
          grant ?? '',
          actor,
          operationKey({ kind: 'reset-user', userId: id }),
        )
      return issueLink(db, user, kind)
    })
    return { delivery: await this.mail.link(kind, link.email, link.raw) }
  }

  async changeRole(session: Session, id: string, role: Role, grant: string) {
    return this.adminTransaction(session, async (db, actor) => {
      const user = await this.target(db, actor, id)
      await checkGrant(
        db,
        grant,
        actor,
        operationKey({ kind: 'change-role', userId: id, role }),
      )
      if (role !== 'admin') await this.preserveAdmin(db, user)
      const result = await db.query<User>(
        'UPDATE merchant_users SET role = $2 WHERE id = $1 RETURNING *',
        [id, role],
      )
      return publicUser(result.rows[0])
    })
  }

  async changeStatus(
    session: Session,
    id: string,
    status: 'active' | 'disabled',
    grant: string,
  ) {
    return this.adminTransaction(session, async (db, actor) => {
      const user = await this.target(db, actor, id)
      if (user.status !== (status === 'disabled' ? 'active' : 'disabled'))
        throw new ConflictException(
          'This operation is unavailable for the current account status',
        )
      await checkGrant(
        db,
        grant,
        actor,
        operationKey({
          kind: status === 'disabled' ? 'disable-user' : 'reactivate-user',
          userId: id,
        }),
      )
      if (status === 'disabled') await this.preserveAdmin(db, user)
      const updated = await db.query<User>(
        'UPDATE merchant_users SET status = $2, auth_version = auth_version + 1 WHERE id = $1 RETURNING *',
        [id, status],
      )
      await revokeSessions(db, id)
      return publicUser(updated.rows[0])
    })
  }

  async changePassword(session: Session, password: string, grant: string) {
    const hash = await hashPassword(password)
    return transaction(this.pool, async (db) => {
      const actor = await lockSession(db, session)
      if (actor.is_demo) throw forbidden()
      await checkGrant(db, grant, actor, 'change-password')
      await db.query(
        'UPDATE merchant_users SET password_hash = $2, auth_version = auth_version + 1 WHERE id = $1',
        [actor.id, hash],
      )
      await db.query(
        "DELETE FROM user_links WHERE user_id = $1 AND kind = 'reset'",
        [actor.id],
      )
      await revokeSessions(db, actor.id)
      return newSession(db, actor)
    })
  }

  private async authorizeOperation(session: Session, operation: Operation) {
    if (session.is_demo) {
      if (operation.kind === 'demo-role') {
        // A demo role switch is an intentional sandbox action, not a stored user change.
      } else if (
        operation.kind === 'deposit-sensitive' &&
        ['resolve-receipt', 'manual-confirm'].includes(operation.change.action)
      ) {
        if (session.role === 'agent') throw forbidden()
      } else throw forbidden()
    } else if (operation.kind === 'demo-role') {
      throw forbidden()
    }
    if (operation.kind === 'deposit-sensitive') {
      if (
        'depositId' in operation.change ||
        operation.change.action === 'dismiss-unmatched'
      ) {
        if (session.role === 'agent') throw forbidden()
      } else requireAdmin(session)
    }
    switch (operation.kind) {
      case 'open-banking': {
        requireAdmin(session)
        const account = await this.pool.query(
          'SELECT 1 FROM receiving_accounts WHERE id = $1 AND merchant_id = $2',
          [operation.change.accountId, session.merchant_id],
        )
        if (!account.rowCount) throw forbidden()
        break
      }
      case 'merchant-configuration':
      case 'invite-admin':
      case 'change-role':
      case 'disable-user':
      case 'reactivate-user':
      case 'reset-user':
        requireAdmin(session)
        if ('userId' in operation) {
          const result = await this.pool.query(
            'SELECT 1 FROM merchant_users WHERE id = $1 AND merchant_id = $2',
            [operation.userId, session.merchant_id],
          )
          if (!result.rowCount) throw forbidden()
        }
    }
    await throttle(this.pool, `step:${session.id}`, 24, 900)
    return operationKey(operation)
  }

  async cancelStep(session: Session, id?: string, grant?: string) {
    await transaction(this.pool, async (db) => {
      if (id)
        await db.query(
          "DELETE FROM auth_challenges WHERE id = $1 AND session_digest = $2 AND kind IN ('step-email', 'step-passkey')",
          [id, session.session_digest],
        )
      if (grant)
        await db.query(
          'DELETE FROM auth_grants WHERE digest = $1 AND session_digest = $2',
          [digest(grant), session.session_digest],
        )
    })
  }

  async startStep(
    session: Session,
    operation: Operation,
    method: 'email' | 'passkey',
  ) {
    const scope = await this.authorizeOperation(session, operation)
    if (session.is_demo && method !== 'email') throw forbidden()
    return method === 'email'
      ? this.issueCode('step', session, session, scope)
      : this.authenticationOptions('step-passkey', session, session, scope)
  }

  async startPasskeyLogin(email: string, ip: string) {
    await this.publicThrottle('passkey', email, ip)
    const user = await userByEmail(this.pool, email)
    return this.authenticationOptions(
      'login-passkey',
      user?.status === 'active' ? user : undefined,
    )
  }

  private async authenticationOptions(
    kind: 'login-passkey' | 'step-passkey',
    user?: User,
    session?: Session,
    operation?: string,
  ) {
    // The entered email binds the challenge on the server. Identical browser options avoid revealing enrolled credentials.
    const options = await generateAuthenticationOptions({
      rpID: this.config.rpId,
      userVerification: 'required',
    })
    const id = await issueChallenge(this.pool, {
      id: randomUUID(),
      kind,
      secret: options.challenge,
      user,
      session,
      operation,
    })
    return { id, options }
  }

  async verifyPasskey(
    id: string,
    response: AuthenticationResponseJSON,
    session?: Session,
  ) {
    const kind = session ? 'step-passkey' : 'login-passkey'
    const result = await transaction(this.pool, async (db) => {
      const initial = await findChallenge(db, id, kind)
      if (!initial) return
      const user = session
        ? await lockSession(db, session)
        : await lockUser(db, initial.user_id)
      const challenge = await findChallenge(db, id, kind, true)
      if (
        !challenge ||
        challenge.session_digest !== (session?.session_digest ?? null)
      )
        return
      await db.query('DELETE FROM auth_challenges WHERE id = $1', [id])
      if (!this.matchesChallenge(challenge, user, session) || !user) return
      const key = (await passkeys(db, user.id)).find(
        (item) => item.id === response.id,
      )
      if (!key) return
      const result = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge.secret,
        expectedOrigin: this.config.origin,
        expectedRPID: this.config.rpId,
        requireUserVerification: true,
        credential: {
          id: key.id,
          publicKey: new Uint8Array(key.public_key),
          counter: Number(key.counter),
        },
      }).catch(() => null)
      if (!result?.verified) return
      await db.query('UPDATE user_passkeys SET counter = $2 WHERE id = $1', [
        key.id,
        result.authenticationInfo.newCounter,
      ])
      return session && challenge.operation
        ? newGrant(db, session, challenge.operation)
        : newSession(db, user)
    })
    if (!result) throw invalidSignIn()
    return result
  }

  async listPasskeys(session: Session) {
    return (await passkeys(this.pool, session.id)).map(
      ({ id, label, created_at }) => ({ id, label, createdAt: created_at }),
    )
  }

  async registrationOptions(session: Session, label: string, grant: string) {
    if (session.is_demo) throw forbidden()
    const scope = operationKey({ kind: 'add-passkey', label })
    await checkGrant(this.pool, grant, session, scope, false)
    const keys = await passkeys(this.pool, session.id)
    if (keys.length >= policy.passkeys)
      throw new ConflictException('You can register up to 10 passkeys')
    const options = await generateRegistrationOptions({
      rpName: 'ClearLedger',
      rpID: this.config.rpId,
      userName: session.email,
      userID: new TextEncoder().encode(session.id),
      attestationType: 'none',
      authenticatorSelection: {
        residentKey: 'required',
        userVerification: 'required',
      },
      excludeCredentials: keys.map(({ id }) => ({ id })),
    })
    const id = await issueChallenge(this.pool, {
      id: randomUUID(),
      kind: 'register-passkey',
      secret: options.challenge,
      user: session,
      session,
      operation: `${scope}:${digest(grant)}`,
    })
    return { id, options }
  }

  async registerPasskey(
    session: Session,
    id: string,
    response: RegistrationResponseJSON,
    label: string,
    grant: string,
  ) {
    const pending = await findChallenge(this.pool, id, 'register-passkey')
    const scope = operationKey({ kind: 'add-passkey', label })
    if (
      !pending ||
      !this.matchesChallenge(pending, session, session) ||
      pending.operation !== `${scope}:${digest(grant)}`
    )
      throw forbidden()
    const result = await verifyRegistrationResponse({
      response,
      expectedChallenge: pending.secret,
      expectedOrigin: this.config.origin,
      expectedRPID: this.config.rpId,
      requireUserVerification: true,
    }).catch(() => null)
    if (!result?.verified)
      throw new BadRequestException('The passkey could not be registered')
    const { credential } = result.registrationInfo
    return transaction(this.pool, async (db) => {
      const actor = await lockSession(db, session)
      if (actor.is_demo) throw forbidden()
      const challenge = await findChallenge(db, id, 'register-passkey', true)
      if (!this.matchesChallenge(challenge, actor, session)) throw forbidden()
      if ((await passkeys(db, actor.id)).length >= policy.passkeys)
        throw new ConflictException('You can register up to 10 passkeys')
      await checkGrant(db, grant, actor, scope)
      await db.query('DELETE FROM auth_challenges WHERE id = $1', [id])
      const inserted = await db.query<{
        id: string
        label: string
        created_at: Date
      }>(
        `
        INSERT INTO user_passkeys (id, user_id, label, public_key, counter, transports)
        VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING
        RETURNING id, label, created_at
      `,
        [
          credential.id,
          actor.id,
          label,
          Buffer.from(credential.publicKey),
          credential.counter,
          credential.transports ?? [],
        ],
      )
      const key = inserted.rows[0]
      if (!key)
        throw new ConflictException('That passkey is already registered')
      return { id: key.id, label: key.label, createdAt: key.created_at }
    })
  }

  async removePasskey(session: Session, credentialId: string, grant: string) {
    await transaction(this.pool, async (db) => {
      const actor = await lockSession(db, session)
      if (actor.is_demo) throw forbidden()
      await checkGrant(
        db,
        grant,
        actor,
        operationKey({ kind: 'remove-passkey', credentialId }),
      )
      const removed = await db.query(
        'DELETE FROM user_passkeys WHERE user_id = $1 AND id = $2',
        [actor.id, credentialId],
      )
      if (!removed.rowCount) throw forbidden()
    })
  }
}
