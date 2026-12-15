import { z } from 'zod'

export const depositStateSchema = z.enum([
  'created',
  'pre-confirmed',
  'confirmed',
  'to-claim',
  'failed',
  'rejected',
])
export const currencies = ['USD', 'EUR', 'CHF', 'GBP'] as const
const currency = z.enum(currencies)
const timestamp = z.iso.datetime({ offset: true })
const money = z.string().regex(/^\d+\.\d{2}$/)
const depositSchema = z.object({
  id: z.uuid(),
  orderReference: z.string(),
  customerReference: z.string(),
  trust: z.string().nullable(),
  amount: money,
  currency,
  state: depositStateSchema,
  version: z.int(),
  createdAt: timestamp,
  claimDueAt: timestamp.nullable(),
  replacesDepositId: z.uuid().nullable(),
  failureReason: z.string().nullable(),
  confirmationKind: z.string().nullable(),
  reconciliationStatus: z.string().optional(),
  reviewReady: z.boolean().optional(),
  lastUpdatedAt: timestamp.optional(),
  lastUpdatedBy: z.string().optional(),
  instructions: z.object({
    receivingAccountId: z.uuid(),
    accountCurrency: currency,
    iban: z.string(),
    bic: z.string(),
    label: z.string().nullable(),
    reference: z.string(),
  }),
})
export const queuesSchema = z.object({
  all: z.int(),
  review: z.int(),
  waiting: z.int(),
  claims: z.int(),
})
export const depositsSchema = z.object({
  items: z.array(depositSchema),
  hasNext: z.boolean(),
  total: z.int(),
  counts: queuesSchema,
})
export const receiptSchema = z.object({
  reviewReason: z.string().nullable().optional(),
  id: z.uuid(),
  externalId: z.string(),
  reference: z.string(),
  ibanLastFour: z.string(),
  amount: money,
  currency,
  status: z.string(),
  candidateId: z.uuid().nullable(),
  allocatedDepositId: z.uuid().nullable(),
  receivedAt: timestamp,
  bankStatus: z.string().optional(),
  direction: z.string().optional(),
  source: z.string().optional(),
  evidenceRevision: z.int().optional(),
  reliableIdentity: z.boolean().optional(),
})
export const receiptsSchema = z.object({
  items: z.array(receiptSchema),
  hasNext: z.boolean(),
  simulationEnabled: z.boolean(),
})
const findingSchema = z.object({
  assessment: z.string(),
  summary: z.string(),
  recommendation: z.string(),
  evidence: z.array(z.object({ record: z.string(), version: z.string() })),
})
const investigationSchema = z.object({
  id: z.uuid(),
  status: z.string(),
  evidenceVersion: z.string(),
  usedAgent: z.boolean(),
  dueAt: timestamp,
  createdAt: timestamp,
  result: findingSchema.nullable(),
  aiBlockReason: z.enum(['budget', 'quota']).nullish(),
  trace: z
    .array(z.object({ tool: z.string(), result: z.unknown() }))
    .optional(),
  evidence: z.unknown().optional(),
})
const reconciliationCaseSchema = z.object({
  id: z.uuid(),
  depositId: z.uuid().nullable(),
  receiptId: z.uuid().nullable(),
  reasons: z.array(z.string()),
  evidenceVersion: z.string(),
  resolvedAt: timestamp.nullable(),
  evidence: z.object({
    deposit: z
      .object({ reference: z.string(), amountMinor: z.string(), currency })
      .nullable(),
    transactions: z.array(
      z.object({
        id: z.uuid(),
        revision: z.int(),
        amountMinor: z.string(),
        currency,
        bookingStatus: z.string(),
        direction: z.string().optional(),
        references: z.array(z.string()),
        reviewReason: z.string().nullable(),
      }),
    ),
  }),
})
export const reconciliationDetailSchema = reconciliationCaseSchema.extend({
  investigations: z.array(investigationSchema),
  hasMoreInvestigations: z.boolean().optional(),
  revisions: z
    .array(
      z.object({
        receiptId: z.uuid(),
        revision: z.int(),
        recordedAt: timestamp,
        evidence: z.unknown(),
      }),
    )
    .optional(),
})
export const reconciliationOverviewSchema = z.object({
  cases: z.array(reconciliationCaseSchema),
  deposits: z.array(
    z.object({
      id: z.uuid(),
      version: z.int(),
      reference: z.string(),
      amountMinor: z.string(),
      currency,
      status: z.string(),
      state: depositStateSchema,
      receivingAccountId: z.uuid(),
    }),
  ),
  transactions: z.array(
    receiptSchema.extend({ receivingAccountId: z.uuid().nullable() }),
  ),
  hasNext: z.boolean(),
  next: z
    .object({
      cases: z.boolean(),
      deposits: z.boolean(),
      transactions: z.boolean(),
    })
    .optional(),
  stats: z.object({
    openExceptions: z.int().optional(),
    statuses: z.array(z.object({ status: z.string(), count: z.int() })),
    exceptionReasons: z.array(z.object({ reason: z.string(), count: z.int() })),
    activity: z.array(z.object({ action: z.string(), count: z.int() })),
    unmatchedTransactions: z.int(),
  }),
})
export type ReconciliationOverview = z.infer<
  typeof reconciliationOverviewSchema
>
export type ReconciliationDetailData = z.infer<
  typeof reconciliationDetailSchema
>
export const detailSchema = z.object({
  deposit: depositSchema,
  events: z.array(
    z.object({
      action: z.string(),
      actor: z.string(),
      detail: z.string().nullable(),
      createdAt: timestamp,
    }),
  ),
  proofs: z.array(
    z.object({
      id: z.uuid(),
      status: z.string(),
      contentType: z.string(),
      outcome: z.string().nullable(),
      assessment: z.string().nullable(),
      aiBlockReason: z.enum(['budget', 'quota']).nullish(),
      createdAt: timestamp,
    }),
  ),
  receipts: z.array(receiptSchema),
  reconciliation: reconciliationDetailSchema.nullable().optional(),
  lease: z
    .object({ owner: z.string(), mine: z.boolean(), expiresAt: timestamp })
    .nullable(),
})
export const leaseSchema = z.object({ token: z.string(), expiresAt: timestamp })
export const decisionSchema = z.string().trim().min(3).max(500)
export type Deposit = z.infer<typeof depositSchema>
export type DepositState = z.infer<typeof depositStateSchema>
export type DepositDetailData = z.infer<typeof detailSchema>
