import { createRequire } from 'node:module'
import { z } from 'zod'

export const currencies = ['USD', 'EUR', 'CHF', 'GBP'] as const
const currencySchema = z.enum(currencies)
export type Currency = z.infer<typeof currencySchema>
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

export const receivingAccountDetails = { iban, bic, label: label.nullable() }

export const configurationChangeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...base,
    kind: z.literal('add-account'),
    ...receivingAccountDetails,
  }),
  z.strictObject({
    ...base,
    kind: z.literal('replace-account'),
    accountId: id,
    ...receivingAccountDetails,
  }),
  z.strictObject({
    ...base,
    kind: z.literal('relabel-account'),
    accountId: id,
    label: label.nullable(),
  }),
  z.strictObject({ ...base, kind: z.literal('retire-account'), accountId: id }),
  z.strictObject({ ...base, kind: z.literal('select-account'), accountId: id }),
])
export type ConfigurationChange = z.output<typeof configurationChangeSchema>
