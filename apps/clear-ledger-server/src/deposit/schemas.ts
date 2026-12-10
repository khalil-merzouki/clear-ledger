import { z } from 'zod'

export const currency = z.enum(['USD', 'EUR', 'CHF', 'GBP'])
export const trust = z.enum(['low', 'medium', 'high', 'vip'])
export const state = z.enum([
  'created',
  'pre-confirmed',
  'confirmed',
  'to-claim',
  'failed',
  'rejected',
])
const id = z.uuid()
const safeText = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((value) => !/\p{Cc}/u.test(value), 'Use printable characters')
const reference = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_.:/-]+$/, 'Use an opaque identifier')
const reason = z
  .string()
  .trim()
  .min(3)
  .max(500)
  .refine(
    (value) => !/\p{Cc}/u.test(value.replace(/\r?\n/g, '')),
    'Use printable characters',
  )
const money = z
  .string()
  .regex(/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/)
  .transform((value) => {
    const [whole, fraction = ''] = value.split('.')
    return Number(whole + fraction.padEnd(2, '0'))
  })
export const positive = money.refine(
  (value) => value > 0,
  'Amount must be positive',
)
export const createDeposit = z.strictObject({
  amount: positive,
  currency,
  orderReference: reference,
  customerReference: reference,
  trust: z
    .string()
    .trim()
    .min(1)
    .max(30)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
  replacesDepositId: id.optional(),
})
export const listDeposits = z
  .strictObject({
    reference: safeText.optional(),
    customerReference: reference.optional(),
    orderReference: reference.optional(),
    status: state.optional(),
    currency: currency.optional(),
    from: z.iso.date().optional(),
    through: z.iso.date().optional(),
    minAmount: money.optional(),
    maxAmount: money.optional(),
    queue: z.enum(['all', 'review', 'waiting', 'claims']).default('all'),
    sort: z
      .enum(['createdAt', 'amount', 'state', 'id', 'customer', 'account'])
      .default('createdAt'),
    direction: z.enum(['asc', 'desc']).default('desc'),
    page: z.coerce.number().int().min(1).max(10000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .refine(
    (data) => !data.from || !data.through || data.from <= data.through,
    'Invalid date range',
  )
  .refine(
    (data) =>
      data.minAmount === undefined ||
      data.maxAmount === undefined ||
      data.minAmount <= data.maxAmount,
    'Invalid amount range',
  )
export const receiptInput = z.strictObject({
  externalId: reference,
  reference: reference.transform((value) => value.toUpperCase()),
  iban: z
    .string()
    .max(80)
    .transform((value) => value.replace(/\s/g, '').toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/)),
  amount: positive,
  currency,
  documentedFee: money.optional(),
  executedRate: z
    .string()
    .regex(/^(0|[1-9]\d{0,5})(\.\d{1,8})?$/)
    .refine((value) => Number(value) > 0)
    .optional(),
  receivedAt: z.iso
    .datetime({ offset: true })
    .transform((value) => new Date(value).toISOString()),
})
export const policyInput = z.strictObject({
  timezone: z
    .string()
    .max(100)
    .refine((value) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: value })
        return /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(value)
      } catch {
        return false
      }
    }, 'Enter an IANA timezone'),
  auto: z.partialRecord(
    currency,
    z.strictObject({
      maxMinor: z.int().min(1).max(999999999999),
      trust: z
        .array(trust)
        .min(1)
        .max(4)
        .refine((values) => new Set(values).size === values.length),
    }),
  ),
  fees: z.partialRecord(currency, z.int().min(1).max(999999999999)),
  fx: z
    .array(z.strictObject({ from: currency, to: currency }))
    .max(12)
    .refine(
      (pairs) =>
        pairs.every(({ from, to }) => from !== to) &&
        new Set(pairs.map(({ from, to }) => from + to)).size === pairs.length,
    ),
})
const scope = z.enum([
  'deposit:create',
  'deposit:read',
  'proof:upload',
  'simulation:receipt',
])
const keyScopes = z
  .array(scope)
  .min(1)
  .max(4)
  .refine(
    (values) =>
      new Set(values).size === values.length &&
      (!values.includes('simulation:receipt') || values.length === 1),
    'Simulator credentials must have their own scope',
  )
const versioned = { depositId: id, version: z.int().min(0), reason }
const versionedReceipt = {
  ...versioned,
  receiptId: id,
  evidenceRevision: z.int().positive(),
}
const reconciliationChanges = [
  z.strictObject({
    action: z.literal('reconcile-transaction'),
    ...versionedReceipt,
  }),
  z.strictObject({
    action: z.literal('reverse-reconciliation'),
    ...versionedReceipt,
  }),
  z.strictObject({
    action: z.literal('record-late-payment'),
    ...versionedReceipt,
    disposition: z.enum([
      'refund-handled-externally',
      'other-external-resolution',
    ]),
  }),
] as const
export type ReconciliationChange = z.output<
  (typeof reconciliationChanges)[number]
>
export function isReconciliationChange(
  change: SensitiveChange,
): change is ReconciliationChange {
  return (
    change.action === 'reconcile-transaction' ||
    change.action === 'reverse-reconciliation' ||
    change.action === 'record-late-payment'
  )
}
export const reconciliationFilter = z
  .strictObject({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    search: z.string().trim().max(120).default(''),
    depositPage: z.coerce.number().int().min(1).max(10_000).optional(),
    transactionPage: z.coerce.number().int().min(1).max(10_000).optional(),
    depositSearch: z.string().trim().max(120).optional(),
    transactionSearch: z.string().trim().max(120).optional(),
    from: z.iso.date().optional(),
    through: z.iso.date().optional(),
  })
  .refine(
    (value) => !value.from || !value.through || value.from <= value.through,
  )
export type ReconciliationFilter = z.output<typeof reconciliationFilter>
export const depositSensitive = z.discriminatedUnion('action', [
  ...reconciliationChanges,
  z.strictObject({
    action: z.literal('dismiss-unmatched'),
    receiptId: id,
    reason,
  }),
  z.strictObject({
    action: z.literal('create-key'),
    label: safeText,
    scopes: keyScopes,
  }),
  z.strictObject({ action: z.enum(['rotate-key', 'revoke-key']), keyId: id }),
  z.strictObject({ action: z.literal('set-policy'), policy: policyInput }),
  z.strictObject({ action: z.literal('manual-confirm'), ...versioned }),
  z.strictObject({
    action: z.literal('resolve-receipt'),
    ...versioned,
    receiptId: id,
    disposition: z.enum([
      'shortfall-accepted',
      'excess-retained',
      'refund-handled-externally',
      'late-receipt-logged',
      'mismatch-dismissed',
    ]),
  }),
])
export const reviewDecision = z.strictObject({
  action: z.enum(['pre-confirm', 'reject', 'fail', 'follow-up']),
  version: z.int().min(0),
  reason,
})
export const leaseRequest = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('take'),
    takeoverReason: reason.optional(),
  }),
  z.strictObject({
    action: z.enum(['renew', 'release']),
    token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  }),
])
export const idempotencyKey = z
  .string()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/)
export const defaultPolicy: z.output<typeof policyInput> = {
  timezone: 'UTC',
  auto: {},
  fees: {},
  fx: [],
}
export type Scope = z.infer<typeof scope>
export type DepositPolicy = z.output<typeof policyInput>
export type SensitiveChange = z.output<typeof depositSensitive>
export type DepositState = z.output<typeof state>
export type DepositInput = z.output<typeof createDeposit>
export type DepositFilter = z.output<typeof listDeposits>
export type ReceiptInput = z.output<typeof receiptInput>
