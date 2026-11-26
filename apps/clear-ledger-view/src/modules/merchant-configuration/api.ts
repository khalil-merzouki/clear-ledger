import { getCountrySpecifications, isValidIBAN } from 'ibantools'
import { z } from 'zod'
import { api, post } from '../user-management/api'

export const currencySchema = z.enum(['USD', 'EUR', 'CHF', 'GBP'])
export type Currency = z.infer<typeof currencySchema>
export const trustSchema = z.enum(['low', 'medium', 'high', 'vip'])
export const accountLabel = z
  .string()
  .trim()
  .max(80, 'Use at most 80 characters')
  .transform((value) => value || null)
const countrySpecifications = getCountrySpecifications()
const bankCode = z
  .string()
  .max(80)
  .transform((value) => value.replace(/\s/g, '').toUpperCase())
export const accountFields = z.object({
  iban: bankCode.refine(
    (value) =>
      countrySpecifications[value.slice(0, 2)]?.IBANRegistry &&
      isValidIBAN(value),
    'Enter a valid IBAN for a country in the Swift IBAN registry.',
  ),
  bic: bankCode.refine(
    (value) =>
      /^[A-Z0-9]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(value) &&
      Object.hasOwn(countrySpecifications, value.slice(4, 6)),
    'Enter a valid 8 or 11 character BIC/SWIFT.',
  ),
  label: accountLabel,
})

const amount = z
  .string()
  .trim()
  .regex(
    /^(0|[1-9]\d{0,9})(\.\d{1,2})?$/,
    'Enter an amount with up to 10 whole digits and 2 decimal places.',
  )
const optionalAmount = z
  .string()
  .trim()
  .transform((value) => value || null)
  .pipe(amount.nullable())
const optionalTrust = z.union([
  trustSchema,
  z.literal('').transform(() => null),
])
export const ruleConditions = z
  .object({
    minAmount: optionalAmount,
    maxAmount: optionalAmount,
    trust: optionalTrust,
  })
  .refine(
    ({ minAmount, maxAmount, trust }) =>
      minAmount !== null || maxAmount !== null || trust !== null,
    {
      message: 'Enter an amount boundary or select a trust level.',
      path: ['minAmount'],
    },
  )
  .refine(
    ({ minAmount, maxAmount }) =>
      minAmount === null ||
      maxAmount === null ||
      Number(minAmount) <= Number(maxAmount),
    {
      message: 'Maximum amount must be at least the minimum.',
      path: ['maxAmount'],
    },
  )

export const routingFields = z.object({
  amount: amount.refine(
    (value) => Number(value) > 0,
    'Amount must be greater than zero.',
  ),
  trust: optionalTrust,
})

const accountSchema = z.object({
  id: z.uuid(),
  iban: z.string(),
  bic: z.string(),
  label: z.string().nullable(),
  active: z.boolean(),
})
const ruleSchema = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  priority: z.int(),
  active: z.boolean(),
  minMinor: z.int().nullable(),
  maxMinor: z.int().nullable(),
  trust: trustSchema.nullable(),
})
const configurationSchema = z.object({
  currency: currencySchema,
  enabled: z.boolean(),
  revision: z.int(),
  defaultAccountId: z.uuid().nullable(),
  accounts: z.array(accountSchema),
  rules: z.array(ruleSchema),
})
const routingResult = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('rule'),
    priority: z.int(),
    ruleId: z.uuid(),
    account: accountSchema,
  }),
  z.object({ kind: z.literal('default'), account: accountSchema }),
  z.object({ kind: z.enum(['currency-disabled', 'no-eligible-account']) }),
])
export type Account = z.infer<typeof accountSchema>
export type Rule = z.infer<typeof ruleSchema>
export type Configuration = z.infer<typeof configurationSchema>
export type RoutingResult = z.infer<typeof routingResult>
type Conditions = z.infer<typeof ruleConditions>
export type ChangeDetails =
  | { kind: 'currency-status'; enabled: boolean }
  | { kind: 'set-default'; accountId: string }
  | ({ kind: 'add-account' } & z.infer<typeof accountFields>)
  | { kind: 'relabel-account'; accountId: string; label: string | null }
  | { kind: 'account-status'; accountId: string; active: boolean }
  | { kind: 'add-rule'; accountId: string; conditions: Conditions }
  | { kind: 'edit-rule'; ruleId: string; conditions: Conditions }
  | { kind: 'rule-status'; ruleId: string; active: boolean }
  | { kind: 'rule-order'; ruleIds: string[] }

export type ConfigurationChange = ChangeDetails & {
  currency: Currency
  revision: number
}
export type ProposeChange = (title: string, change: ChangeDetails) => void

const resource = 'merchant-configuration'
export const listConfiguration = (signal?: AbortSignal) =>
  api(resource, { schema: z.array(configurationSchema), signal })

export const testRouting = (
  currency: Currency,
  fields: z.infer<typeof routingFields>,
) =>
  post(
    `${resource}/routing-test`,
    { currency, amount: fields.amount, trust: fields.trust ?? undefined },
    routingResult,
  )

export function saveConfiguration(change: ConfigurationChange, grant: string) {
  const base = `${resource}/currencies/${change.currency}`
  const body = { change, grant }
  const patch = (path: string) =>
    api(path, { method: 'PATCH', body, schema: configurationSchema })
  const put = (path: string) =>
    api(path, { method: 'PUT', body, schema: configurationSchema })
  switch (change.kind) {
    case 'currency-status':
      return patch(base)
    case 'set-default':
      return put(`${base}/default`)
    case 'add-account':
      return post(`${base}/accounts`, body, configurationSchema)
    case 'relabel-account':
    case 'account-status':
      return patch(`${base}/accounts/${change.accountId}`)
    case 'add-rule':
      return post(`${base}/rules`, body, configurationSchema)
    case 'edit-rule':
    case 'rule-status':
      return patch(`${base}/rules/${change.ruleId}`)
    case 'rule-order':
      return put(`${base}/rule-order`)
  }
}
