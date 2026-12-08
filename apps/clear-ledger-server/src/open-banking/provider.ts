import { z } from 'zod'
import type { Currency } from '../merchant-configuration/schemas'

export const BANK_PROVIDER = Symbol('Open banking provider')

export type BankItem = { id: string; token: string }
export type BankAccount = { id: string; iban: string; currency: string | null }
export type BankCredit = {
  id: string | null
  references: string[]
  amountMinor: number
  currency: Currency
  date: string
}
export type BankPage = {
  credits: BankCredit[]
  removed: string[]
  cursor: string
  more: boolean
  historyReady: boolean
}

export interface BankProvider {
  readonly name: string
  supports(account: { iban: string; currency: Currency }): boolean
  link(user: string, days: number, item?: BankItem): Promise<string>
  exchange(publicToken: string): Promise<BankItem>
  accounts(item: BankItem): Promise<BankAccount[]>
  check(item: BankItem): Promise<void>
  page(
    item: BankItem,
    account: string,
    cursor: string | null,
  ): Promise<BankPage>
  remove(item: BankItem): Promise<void>
  seal(token: string): string
  unseal(token: string): string
}

export class BankProviderError extends Error {
  constructor(
    readonly kind: 'temporary' | 'reauthorize' | 'missing' | 'permanent',
    readonly retryAfter = 0,
  ) {
    super('Bank provider request could not be completed')
  }
}

export const bankOperation = z.strictObject({
  action: z.enum(['connect', 'reconnect', 'disconnect']),
  accountId: z.uuid(),
})
