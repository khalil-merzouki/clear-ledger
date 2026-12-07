import { getCountrySpecifications, isValidIBAN } from 'ibantools'
import { z } from 'zod'
import { api, post } from '../user-management/api'

export const currencySchema = z.enum(['USD', 'EUR', 'CHF', 'GBP'])
export type Currency = z.infer<typeof currencySchema>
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

const accountSchema = z.object({
  id: z.uuid(),
  iban: z.string(),
  bic: z.string(),
  label: z.string().nullable(),
  active: z.boolean(),
})
const configurationSchema = z.object({
  currency: currencySchema,
  revision: z.int(),
  accounts: z.array(accountSchema),
})

export type Account = z.infer<typeof accountSchema>
export type Configuration = z.infer<typeof configurationSchema>
type BankDetails = z.infer<typeof accountFields>
export type ChangeDetails =
  | ({ kind: 'add-account' } & BankDetails)
  | ({ kind: 'replace-account'; accountId: string } & BankDetails)
  | { kind: 'relabel-account'; accountId: string; label: string | null }
  | { kind: 'retire-account' | 'select-account'; accountId: string }

export type ConfigurationChange = ChangeDetails & {
  currency: Currency
  revision: number
}
export type ProposeChange = (title: string, change: ChangeDetails) => void

const resource = 'merchant-configuration'
export const listConfiguration = (signal?: AbortSignal) =>
  api(resource, { schema: z.array(configurationSchema), signal })

export function saveConfiguration(change: ConfigurationChange, grant: string) {
  const path = `${resource}/currencies/${change.currency}/accounts`
  const body = { change, grant }
  if (change.kind === 'add-account')
    return post(path, body, configurationSchema)
  return api(`${path}/${change.accountId}`, {
    method: 'PATCH',
    body,
    schema: configurationSchema,
  })
}
