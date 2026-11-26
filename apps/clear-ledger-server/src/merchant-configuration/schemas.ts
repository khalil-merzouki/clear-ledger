import { createRequire } from 'node:module'
import { z } from 'zod'

export const currencies = ['USD', 'EUR', 'CHF', 'GBP'] as const
const currencySchema = z.enum(currencies)
export type Currency = z.infer<typeof currencySchema>
const trustSchema = z.enum(['low', 'medium', 'high', 'vip'])
type Trust = z.infer<typeof trustSchema>

// The package exports a CommonJS runtime and declares its types as ESM.
const { getCountrySpecifications, isValidIBAN } = createRequire(__filename)(
  'ibantools',
) as typeof import('ibantools', {
  with: { 'resolution-mode': 'import' },
})
const countrySpecifications = getCountrySpecifications()
const bankCode = z
  .string()
  .max(80)
  .transform((value) => value.replace(/\s/g, '').toUpperCase())
const iban = bankCode.refine(
  (value) =>
    countrySpecifications[value.slice(0, 2)]?.IBANRegistry &&
    isValidIBAN(value),
  'Enter a valid IBAN for a country in the Swift IBAN registry',
)
const bic = bankCode.refine(
  (value) =>
    /^[A-Z0-9]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(value) &&
    Object.hasOwn(countrySpecifications, value.slice(4, 6)),
  'Enter a valid 8 or 11 character BIC/SWIFT',
)
const label = z.string().trim().min(1).max(80)
const id = z.uuid()
const base = {
  currency: currencySchema,
  revision: z.int().min(0).max(2147483646),
}

const amountSchema = z
  .string()
  .trim()
  .regex(
    /^(0|[1-9]\d{0,9})(\.\d{1,2})?$/,
    'Enter an amount with up to 10 whole digits and 2 decimal places',
  )
  .transform((value) => {
    const [whole, fraction = ''] = value.split('.')
    return Number(whole + fraction.padEnd(2, '0'))
  })

export interface RuleConditions {
  minAmount: number | null
  maxAmount: number | null
  trust: Trust | null
}

const conditions = z
  .strictObject({
    minAmount: amountSchema.nullable(),
    maxAmount: amountSchema.nullable(),
    trust: trustSchema.nullable(),
  })
  .refine(
    ({ minAmount, maxAmount, trust }) =>
      minAmount !== null || maxAmount !== null || trust !== null,
    'Enter an amount boundary or select a trust level',
  )
  .refine(
    ({ minAmount, maxAmount }) =>
      minAmount === null || maxAmount === null || minAmount <= maxAmount,
    {
      message: 'Maximum amount must be at least the minimum',
      path: ['maxAmount'],
    },
  )

export const configurationChangeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...base,
    kind: z.literal('currency-status'),
    enabled: z.boolean(),
  }),
  z.strictObject({ ...base, kind: z.literal('set-default'), accountId: id }),
  z.strictObject({
    ...base,
    kind: z.literal('add-account'),
    iban,
    bic,
    label: label.nullable(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('relabel-account'),
    accountId: id,
    label: label.nullable(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('account-status'),
    accountId: id,
    active: z.boolean(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('add-rule'),
    accountId: id,
    conditions,
  }),
  z.strictObject({
    ...base,
    kind: z.literal('edit-rule'),
    ruleId: id,
    conditions,
  }),
  z.strictObject({
    ...base,
    kind: z.literal('rule-status'),
    ruleId: id,
    active: z.boolean(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('rule-order'),
    ruleIds: z
      .array(id)
      .min(1)
      .refine(
        (items) => new Set(items).size === items.length,
        'A rule can appear only once in the priority order',
      ),
  }),
])
export type ConfigurationChange = z.output<typeof configurationChangeSchema>

export const routingInputSchema = z.strictObject({
  currency: currencySchema,
  amount: amountSchema.refine(
    (value) => value > 0,
    'Amount must be greater than zero',
  ),
  trust: z.string().max(80).optional(),
})
export type RoutingInput = z.output<typeof routingInputSchema>
