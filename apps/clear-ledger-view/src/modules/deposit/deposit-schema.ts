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
const receiptSchema = z.object({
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
})
export const receiptsSchema = z.object({
  items: z.array(receiptSchema),
  hasNext: z.boolean(),
  simulationEnabled: z.boolean(),
})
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
      createdAt: timestamp,
    }),
  ),
  receipts: z.array(receiptSchema),
  lease: z
    .object({ owner: z.string(), mine: z.boolean(), expiresAt: timestamp })
    .nullable(),
})
export const leaseSchema = z.object({ token: z.string(), expiresAt: timestamp })
export const decisionSchema = z.string().trim().min(3).max(500)
export type Deposit = z.infer<typeof depositSchema>
export type DepositState = z.infer<typeof depositStateSchema>
export type DepositDetailData = z.infer<typeof detailSchema>
