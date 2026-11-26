import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  scrypt,
  timingSafeEqual,
} from 'node:crypto'
import { promisify } from 'node:util'

export const policy = {
  linkMinutes: 60,
  codeMinutes: 10,
  attempts: 5,
  resendSeconds: 60,
  idleMinutes: 15,
  sessionHours: 8,
  passkeys: 10,
} as const

export const sessionCookie = 'clearledger_session'
export const emailCode = () => randomInt(1_000_000).toString().padStart(6, '0')
export const token = () => randomBytes(32).toString('base64url')
export const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex')
const derive = promisify(scrypt)

export function authConfiguration(env = process.env) {
  const origin = new URL(env.APP_ORIGIN ?? 'http://localhost:8080')
  const local = origin.protocol === 'http:' && origin.hostname === 'localhost'
  const secret = env.AUTH_CODE_SECRET
  if (
    !local &&
    (origin.protocol !== 'https:' || !secret || secret.length < 32)
  ) {
    throw new Error(
      'User management requires an HTTPS origin and a 32-character AUTH_CODE_SECRET',
    )
  }
  return {
    origin: origin.origin,
    rpId: origin.hostname,
    secure: origin.protocol === 'https:',
    otpSecret: secret ?? 'clearledger-local-only-auth-code-secret',
    smtpUrl: env.SMTP_URL ?? 'smtp://127.0.0.1:1025',
    mailFrom: env.MAIL_FROM ?? 'ClearLedger <security@clearledger.example>',
  }
}

export function otpDigest(secret: string, id: string, code: string) {
  return createHmac('sha256', secret).update(`${id}:${code}`).digest('hex')
}

export function equalDigest(actual: string, expected: string) {
  const a = Buffer.from(actual, 'hex')
  const b = Buffer.from(expected, 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function hashPassword(
  password: string,
  salt = randomBytes(16).toString('hex'),
) {
  const hash = (await derive(password, salt, 64)) as Buffer
  return `${salt}:${hash.toString('hex')}`
}

export async function verifyPassword(password: string, stored?: string | null) {
  const [salt, expected] = stored?.split(':') ?? [
    '0'.repeat(32),
    '0'.repeat(128),
  ]
  const candidate = await hashPassword(password, salt)
  return Boolean(stored && equalDigest(candidate.split(':')[1], expected))
}
