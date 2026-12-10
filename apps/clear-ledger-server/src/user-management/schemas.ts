import { depositSensitive } from '../deposit/schemas'
import { BadRequestException } from '@nestjs/common'
import { z } from 'zod'
import { configurationChangeSchema } from '../merchant-configuration/schemas'
import { bankOperation } from '../open-banking/provider'

export const roleSchema = z.enum(['agent', 'supervisor', 'admin'])
export type Role = z.infer<typeof roleSchema>
export const emailSchema = z
  .string()
  .trim()
  .max(254)
  .email()
  .transform((email) => email.toLowerCase())
export const idSchema = z.uuid()
export const secretSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
export const codeSchema = z.string().regex(/^\d{6}$/)
export const passwordSchema = z
  .string()
  .max(128)
  .refine(
    (password) => [...password].length >= 15,
    'Use at least 15 characters',
  )
export const labelSchema = z.string().trim().min(1).max(80)
export const credentialId = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(1024)
const body64 = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(32768)
const credential = {
  id: credentialId,
  rawId: credentialId,
  type: z.literal('public-key'),
  clientExtensionResults: z.object({}),
}
export const assertion = z.object({
  ...credential,
  response: z.object({
    clientDataJSON: body64,
    authenticatorData: body64,
    signature: body64,
    userHandle: body64.optional(),
  }),
})
export const attestation = z.object({
  ...credential,
  response: z.object({
    clientDataJSON: body64,
    attestationObject: body64,
    transports: z
      .array(
        z.enum([
          'usb',
          'nfc',
          'ble',
          'smart-card',
          'hybrid',
          'internal',
          'cable',
        ]),
      )
      .max(10)
      .optional(),
  }),
})
export const operationSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('open-banking'), change: bankOperation }),
  z.strictObject({
    kind: z.literal('deposit-sensitive'),
    change: depositSensitive,
  }),
  z.strictObject({
    kind: z.literal('merchant-configuration'),
    change: configurationChangeSchema,
  }),
  z.object({ kind: z.literal('invite-admin'), email: emailSchema }),
  z.object({
    kind: z.literal('change-role'),
    userId: idSchema,
    role: roleSchema,
  }),
  z.object({
    kind: z.enum(['disable-user', 'reactivate-user', 'reset-user']),
    userId: idSchema,
  }),
  z.object({ kind: z.literal('change-password') }),
  z.object({ kind: z.literal('demo-role'), role: roleSchema }),
  z.object({ kind: z.literal('add-passkey'), label: labelSchema }),
  z.object({ kind: z.literal('remove-passkey'), credentialId }),
])
export type Operation = z.infer<typeof operationSchema>

export function input<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success)
    throw new BadRequestException(
      result.error.issues[0]?.message ?? 'Invalid request',
    )
  return result.data
}
