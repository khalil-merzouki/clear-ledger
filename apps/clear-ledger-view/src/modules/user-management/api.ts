import { z } from 'zod'
import type { ConfigurationChange } from '../merchant-configuration/api'
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser'

export const roleSchema = z.enum(['agent', 'supervisor', 'admin'])
export type Role = z.infer<typeof roleSchema>
export const emailSchema = z
  .string()
  .trim()
  .max(254)
  .email()
  .transform((value) => value.toLowerCase())
export const passwordSchema = z
  .string()
  .max(128)
  .refine((value) => [...value].length >= 15, 'Use at least 15 characters')
export const merchantUser = z.object({
  id: z.uuid(),
  email: z.email(),
  role: roleSchema,
  status: z.enum(['pending', 'active', 'disabled']),
})
export type MerchantUser = z.infer<typeof merchantUser>
export const sessionSchema = merchantUser.extend({
  merchant: z.object({ id: z.uuid(), name: z.string() }),
  isDemo: z.boolean().default(false),
  demoExpiresAt: z.string().nullable().optional(),
})
export type Session = z.infer<typeof sessionSchema>

export const deliverySchema = z.object({ delivery: z.enum(['sent', 'retry']) })
export const challengeSchema = z.object({ id: z.uuid() })
export const stepEmailSchema = challengeSchema.extend({
  delivery: deliverySchema.shape.delivery,
  demoCode: z
    .string()
    .regex(/^[0-9]{6}$/)
    .optional(),
})
const isBrowserOptions = (value: unknown) =>
  typeof value === 'object' &&
  value !== null &&
  'challenge' in value &&
  typeof value.challenge === 'string'
export const assertionOptions = challengeSchema.extend({
  options: z.custom<PublicKeyCredentialRequestOptionsJSON>(isBrowserOptions),
})
export const registrationOptions = challengeSchema.extend({
  options: z.custom<PublicKeyCredentialCreationOptionsJSON>(isBrowserOptions),
})
export const grantSchema = z.object({ grant: z.string() })
export const passkeySchema = z.object({
  id: z.string(),
  label: z.string(),
  createdAt: z.string(),
})

export type DepositScope =
  'deposit:create' | 'deposit:read' | 'proof:upload' | 'simulation:receipt'
export type DepositCurrency = 'USD' | 'EUR' | 'CHF' | 'GBP'
export type DepositTrust = 'low' | 'medium' | 'high' | 'vip'
export type DepositPolicy = {
  timezone: string
  auto: Partial<
    Record<DepositCurrency, { maxMinor: number; trust: DepositTrust[] }>
  >
  fees: Partial<Record<DepositCurrency, number>>
  fx: { from: DepositCurrency; to: DepositCurrency }[]
}
type DepositDecision = { depositId: string; version: number; reason: string }
type ReconciliationDecision = DepositDecision & {
  receiptId: string
  evidenceRevision: number
}
export type ReconciliationChange =
  | (ReconciliationDecision & {
      action: 'reconcile-transaction' | 'reverse-reconciliation'
    })
  | (ReconciliationDecision & {
      action: 'record-late-payment'
      disposition: 'refund-handled-externally' | 'other-external-resolution'
    })
export type DepositSensitive =
  | ReconciliationChange
  | { action: 'dismiss-unmatched'; receiptId: string; reason: string }
  | { action: 'create-key'; label: string; scopes: DepositScope[] }
  | { action: 'rotate-key' | 'revoke-key'; keyId: string }
  | { action: 'set-policy'; policy: DepositPolicy }
  | (DepositDecision & { action: 'manual-confirm' })
  | (DepositDecision & {
      action: 'resolve-receipt'
      receiptId: string
      disposition:
        | 'shortfall-accepted'
        | 'excess-retained'
        | 'refund-handled-externally'
        | 'late-receipt-logged'
        | 'mismatch-dismissed'
    })

export type Operation =
  | {
      kind: 'open-banking'
      change: {
        action: 'connect' | 'reconnect' | 'disconnect'
        accountId: string
      }
    }
  | { kind: 'deposit-sensitive'; change: DepositSensitive }
  | { kind: 'demo-role'; role: Role }
  | { kind: 'merchant-configuration'; change: ConfigurationChange }
  | { kind: 'invite-admin'; email: string }
  | { kind: 'change-role'; userId: string; role: Role }
  | { kind: 'disable-user' | 'reactivate-user' | 'reset-user'; userId: string }
  | { kind: 'change-password' }
  | { kind: 'add-passkey'; label: string }
  | { kind: 'remove-passkey'; credentialId: string }

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export async function api<T = unknown>(
  path: string,
  options: {
    method?: string
    body?: unknown
    schema?: z.ZodType<T>
    signal?: AbortSignal
  } = {},
): Promise<T> {
  const headers = new Headers()
  if (options.body !== undefined)
    headers.set('Content-Type', 'application/json')
  if (
    typeof window !== 'undefined' &&
    window.sessionStorage.getItem('clearledger_demo_mode') === 'true'
  )
    headers.set('X-ClearLedger-Demo-Session', 'true')
  const response = await fetch(`/api/${path}`, {
    method: options.method ?? 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    signal: options.signal,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const error = z.object({ message: z.string() }).safeParse(body)
    throw new ApiError(
      response.status,
      error.success
        ? error.data.message
        : 'ClearLedger could not complete the request',
    )
  }
  return options.schema ? options.schema.parse(body) : (body as T)
}

export const post = <T = unknown>(
  path: string,
  body: unknown,
  schema?: z.ZodType<T>,
) => api(path, { method: 'POST', body, schema })

export function message(error: unknown) {
  if (error instanceof ApiError) return error.message
  if (error instanceof Error && error.name === 'NotAllowedError')
    return 'The passkey request was cancelled or unavailable.'
  return 'ClearLedger could not complete the request. Try again.'
}
