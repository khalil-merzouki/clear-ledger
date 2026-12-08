import { z } from 'zod'
import {
  currencies,
  receivingAccountDetails,
} from '../merchant-configuration/schemas'

export const merchantSetupSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  businessRegistrationNumber: z.string().trim().min(1).max(100),
  accounts: z
    .array(
      z.strictObject({
        ...receivingAccountDetails,
        currency: z.enum(currencies),
      }),
    )
    .min(1)
    .max(currencies.length)
    .refine(
      (accounts) =>
        accounts.some((account) => account.currency === 'EUR') &&
        new Set(accounts.map((account) => account.currency)).size ===
          accounts.length,
      'Enter a EUR receiving account and at most one account for each currency',
    ),
})

export type MerchantSetup = z.output<typeof merchantSetupSchema>
