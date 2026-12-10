import { z } from 'zod'

export const currencies = ['EUR', 'USD', 'CHF', 'GBP'] as const
const currency = z.enum(currencies)
const amount = z
  .string()
  .regex(/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/, {
    message: 'Enter up to 10 whole digits and 2 decimal places.',
  })
  .refine((value) => Number(value) > 0, 'Enter an amount greater than zero.')
const reference = z
  .string()
  .trim()
  .min(1, 'Enter a reference.')
  .max(100)
  .regex(/^[A-Za-z0-9_.:/-]+$/, 'Use letters, numbers, or _ . : / -.')

export const depositForm = z.strictObject({
  orderReference: reference,
  customerReference: reference,
  amount,
  currency,
})

export function today() {
  return new Date().toISOString().slice(0, 10)
}

const printableDescription = z
  .string()
  .trim()
  .max(200, 'Use up to 200 characters including the transfer reference.')
  .regex(/^[^\p{Cc}]*$/u, 'Use printable characters.')

export const transactionForm = z.strictObject({
  amount,
  currency,
  description: printableDescription.min(
    1,
    'Enter a description or transfer reference.',
  ),
  date: z.iso.date({ message: 'Enter a booking date.' }).refine((value) => {
    const age = Date.parse(today()) - Date.parse(value)
    return age >= 0 && age <= 730 * 86_400_000
  }, 'Choose a date from the past 730 days through today.'),
})

export const transactionDraft = transactionForm
  .extend({
    description: printableDescription,
    transferReference: z
      .string()
      .trim()
      .toUpperCase()
      .regex(
        /^(?:CL[0-9A-F]{24})?$/,
        'Enter the CL… transfer reference from the deposit instructions.',
      ),
  })
  .refine(
    ({ transferReference, description }) =>
      Boolean(transferReference || description),
    {
      path: ['description'],
      message: 'Enter a description or transfer reference.',
    },
  )
  .transform(({ transferReference, description, ...values }) => ({
    ...values,
    description: [transferReference, description].filter(Boolean).join(' '),
  }))
  .pipe(transactionForm)

export const createAccountInput = z.strictObject({ accountId: z.uuid() })
export const createdAccount = z.object({ id: z.uuid() })
export const creditResult = z.object({
  requestId: z.string(),
  syncRequested: z.boolean(),
})
export const profiles = z.array(z.object({ id: z.string(), name: z.string() }))
export const deposit = z.object({
  id: z.uuid(),
  state: z.enum([
    'created',
    'pre-confirmed',
    'confirmed',
    'to-claim',
    'failed',
    'rejected',
  ]),
  amount: z.string(),
  currency,
  instructions: z.object({
    receivingAccountId: z.uuid(),
    accountCurrency: currency,
    iban: z.string(),
    bic: z.string(),
    label: z.string().nullable(),
    reference: z.string(),
  }),
})
const account = z.object({
  id: z.uuid(),
  label: z.string().nullable(),
  currency,
  lastFour: z.string().length(4),
  status: z.enum([
    'connected',
    'disconnected',
    'reconnect-required',
    'awaiting-consent',
  ]),
})
export const accounts = z.object({
  receivingAccount: account.nullable(),
  items: z.array(account.extend({ accountId: z.uuid() })),
})

export type Deposit = z.infer<typeof deposit>
export type Account = z.infer<typeof account>
export type SandboxAccounts = z.infer<typeof accounts>
export type Profile = z.infer<typeof profiles>[number]
export type DepositInput = z.infer<typeof depositForm>
export type TransactionInput = z.infer<typeof transactionForm>
export type TransactionDraft = z.input<typeof transactionDraft>
