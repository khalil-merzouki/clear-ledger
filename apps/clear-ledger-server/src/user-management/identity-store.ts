import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  UnauthorizedException,
} from '@nestjs/common'
import type { IdentityClient, IdentityQuery } from './database'
import { digest, policy, token } from './security'
import type { Operation, Role } from './schemas'

type Db = IdentityQuery
export type User = {
  id: string
  merchant_id: string
  email: string
  role: Role
  status: 'active' | 'disabled' | 'pending'
  password_hash: string | null
  auth_version: number
}
export type Session = User & {
  merchant_name: string
  session_digest: string
  is_demo: boolean
  demo_expires_at: Date | null
}
export type Challenge = {
  id: string
  kind: string
  user_id: string | null
  auth_version: number
  session_digest: string | null
  operation: string | null
  secret: string
  attempts: number
  issued_at: Date
  expires_at: Date
}
export type Passkey = {
  id: string
  label: string
  public_key: Buffer
  counter: string
  transports: string[]
  created_at: Date
}

export const publicUser = ({ id, email, role, status }: User) => ({
  id,
  email,
  role,
  status,
})
export const publicSession = (user: Session) => ({
  ...publicUser(user),
  merchant: { id: user.merchant_id, name: user.merchant_name },
  isDemo: user.is_demo,
  demoExpiresAt: user.demo_expires_at?.toISOString() ?? null,
})
export const invalidSignIn = (message = 'Sign-in could not be verified') =>
  new UnauthorizedException(message)
export const unavailable = () =>
  new BadRequestException('This link is invalid or expired')
export const forbidden = () =>
  new ForbiddenException('This operation is unavailable')

export async function userByEmail(db: Db, email: string) {
  return (
    await db.query<User>('SELECT * FROM merchant_users WHERE email = $1', [
      email,
    ])
  ).rows[0]
}

export async function lockUser(db: Db, userId: string | null) {
  return (
    await db.query<User>(
      'SELECT * FROM merchant_users WHERE id = $1 FOR UPDATE',
      [userId],
    )
  ).rows[0]
}

export function requireActive(user: User | undefined): User {
  if (user?.status !== 'active') throw invalidSignIn()
  return user
}

export async function getSession(db: Db, rawToken?: string, touch = true) {
  if (!rawToken || !/^[A-Za-z0-9_-]{43}$/.test(rawToken)) throw invalidSignIn()
  const result = await db.query<
    Omit<Session, 'role'> & { role: Role; demo_role: Role | null }
  >(
    `
    WITH touched AS (
      ${touch ? 'UPDATE user_sessions s SET last_seen_at = now() FROM merchant_users u WHERE' : 'SELECT s.user_id, s.digest, s.is_demo, s.demo_role, s.last_seen_at, s.created_at FROM user_sessions s JOIN merchant_users u ON u.id = s.user_id WHERE'}
       s.digest = $1 AND u.id = s.user_id AND u.status = 'active'
         AND s.last_seen_at > now() - CASE WHEN s.is_demo THEN 30 ELSE $2 END * interval '1 minute'
         AND (s.is_demo OR s.created_at > now() - $3 * interval '1 hour')
       ${touch ? 'RETURNING s.user_id, s.digest, s.is_demo, s.demo_role, s.last_seen_at, s.created_at' : ''}
    )
    SELECT u.id, u.merchant_id, u.email,
      CASE WHEN touched.is_demo THEN COALESCE(touched.demo_role, u.role) ELSE u.role END AS role,
      u.status, u.password_hash, u.auth_version,
      m.name AS merchant_name, touched.digest AS session_digest,
      touched.is_demo,
      CASE WHEN touched.is_demo THEN touched.last_seen_at + interval '30 minutes' END AS demo_expires_at
      FROM touched JOIN merchant_users u ON u.id = touched.user_id
      JOIN merchants m ON m.id = u.merchant_id
  `,
    [digest(rawToken), policy.idleMinutes, policy.sessionHours],
  )
  const row = result.rows[0]
  if (!row) throw invalidSignIn()
  return row
}

export async function newSession(db: Db, user: User) {
  const raw = token()
  await db.query(
    'INSERT INTO user_sessions (digest, user_id) VALUES ($1, $2)',
    [digest(raw), user.id],
  )
  return raw
}

export async function findChallenge(
  db: Db,
  id: string,
  kind: string,
  lock = false,
) {
  return (
    await db.query<Challenge>(
      `SELECT * FROM auth_challenges WHERE id = $1 AND kind = $2 AND expires_at > now()${lock ? ' FOR UPDATE' : ''}`,
      [id, kind],
    )
  ).rows[0]
}

export async function issueChallenge(
  db: Db,
  args: {
    kind: string
    secret: string
    user?: User
    session?: Session
    operation?: string
    authVersion?: number
    id: string
  },
) {
  await db.query(
    `
    INSERT INTO auth_challenges (id, kind, user_id, auth_version, secret, session_digest, operation, expires_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, now() + $8 * interval '1 minute')
  `,
    [
      args.id,
      args.kind,
      args.user?.id,
      args.user?.auth_version ?? args.authVersion ?? 0,
      args.secret,
      args.session?.session_digest,
      args.operation,
      policy.codeMinutes,
    ],
  )
  return args.id
}

export async function throttle(
  db: Db,
  identity: string,
  limit: number,
  seconds: number,
) {
  const key = digest(identity)
  const result = await db.query<{ attempts: number }>(
    `
    INSERT INTO auth_rate_limits (key, attempts, expires_at)
      VALUES ($1, 1, now() + $2 * interval '1 second')
    ON CONFLICT (key) DO UPDATE SET
      attempts = CASE WHEN auth_rate_limits.expires_at <= now() THEN 1
                      ELSE least(auth_rate_limits.attempts + 1, $3 + 1) END,
      expires_at = CASE WHEN auth_rate_limits.expires_at <= now() THEN EXCLUDED.expires_at
                       ELSE auth_rate_limits.expires_at END
    RETURNING attempts
  `,
    [key, seconds, limit],
  )
  if (result.rows[0].attempts > limit)
    throw new HttpException('Try again later', 429)
}

export async function issueLink(
  db: Db,
  user: User,
  kind: 'activation' | 'reset',
) {
  const raw = token()
  await db.query(
    `
    INSERT INTO user_links (digest, user_id, kind, expires_at)
    VALUES ($1, $2, $3, now() + $4 * interval '1 minute')
    ON CONFLICT (user_id, kind) DO UPDATE SET digest = EXCLUDED.digest, expires_at = EXCLUDED.expires_at
  `,
    [digest(raw), user.id, kind, policy.linkMinutes],
  )
  return { email: user.email, raw }
}

export function operationKey(operation: Operation) {
  switch (operation.kind) {
    case 'open-banking':
    case 'deposit-sensitive':
    case 'merchant-configuration':
      return `${operation.kind}:${digest(JSON.stringify(operation.change))}`
    case 'invite-admin':
      return `${operation.kind}:${operation.email}`
    case 'change-role':
      return `${operation.kind}:${operation.userId}:${operation.role}`
    case 'disable-user':
    case 'reactivate-user':
    case 'reset-user':
      return `${operation.kind}:${operation.userId}`
    case 'add-passkey':
      return `${operation.kind}:${operation.label}`
    case 'remove-passkey':
      return `${operation.kind}:${operation.credentialId}`
    case 'change-password':
      return operation.kind
    case 'demo-role':
      return `${operation.kind}:${operation.role}`
  }
}

export async function newGrant(db: Db, session: Session, operation: string) {
  const grant = token()
  await db.query(
    `
    INSERT INTO auth_grants (digest, session_digest, operation, expires_at)
    VALUES ($1, $2, $3, now() + $4 * interval '1 minute')
  `,
    [digest(grant), session.session_digest, operation, policy.codeMinutes],
  )
  return grant
}

export async function checkGrant(
  db: Db,
  grant: string,
  session: Session,
  operation: string,
  consume = true,
) {
  const clause =
    'auth_grants WHERE digest = $1 AND session_digest = $2 AND operation = $3 AND expires_at > now()'
  const result = await db.query(
    consume ? `DELETE FROM ${clause}` : `SELECT 1 FROM ${clause}`,
    [digest(grant), session.session_digest, operation],
  )
  if (!result.rowCount)
    throw new ForbiddenException(
      'Fresh verification is required for this operation',
    )
}

export async function passkeys(db: Db, userId: string) {
  return (
    await db.query<Passkey>(
      'SELECT * FROM user_passkeys WHERE user_id = $1 ORDER BY created_at, id',
      [userId],
    )
  ).rows
}

export async function revokeSessions(db: Db, userId: string) {
  await db.query('DELETE FROM user_sessions WHERE user_id = $1', [userId])
}

export async function lockSession(
  db: IdentityClient,
  session: Session,
): Promise<Session> {
  const user = requireActive(await lockUser(db, session.id))
  const result = await db.query<{ is_demo: boolean; demo_role: Role | null }>(
    `
    SELECT is_demo, demo_role FROM user_sessions WHERE digest = $1 AND user_id = $2
      AND last_seen_at > now() - CASE WHEN is_demo THEN 30 ELSE $3 END * interval '1 minute'
      AND (is_demo OR created_at > now() - $4 * interval '1 hour')
    FOR UPDATE
  `,
    [session.session_digest, user.id, policy.idleMinutes, policy.sessionHours],
  )
  const active = result.rows[0]
  if (!active) throw invalidSignIn()
  return {
    ...session,
    ...user,
    role: active.is_demo ? (active.demo_role ?? session.role) : user.role,
    is_demo: active.is_demo,
  }
}

export function requireAdmin(user: User) {
  if (user.role !== 'admin' || user.status !== 'active') throw forbidden()
}
