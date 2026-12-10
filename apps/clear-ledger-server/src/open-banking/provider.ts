import { z } from 'zod'
import type { Currency } from '../merchant-configuration/schemas'

export const BANK_PROVIDER = Symbol('Open banking provider')

export type BankItem = { id: string; token: string }
export type BankAccount = { id: string; iban: string; currency: string | null }
export type ImportedBankTransaction = {
  id: string | null
  references: string[]
  reportedReference?: string
  amountMinor: number
  currency: Currency
  date: string
  timestamp: string | null
  authorizedAt: string | null
  pending: boolean
  direction: 'credit' | 'debit'
  pendingId?: string
  reversesId?: string
  documentedFeeMinor?: number
  executedRate?: string
}
export type BankPage = {
  transactions: ImportedBankTransaction[]
  removed: string[]
  invalidated: string[]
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

export type SandboxCredit = {
  amount: number
  currency: Currency
  description: string
  date: string
}

export interface SandboxBankProvider extends BankProvider {
  createSandboxItem(
    institution: string,
    account: { iban: string; bic: string; currency: Currency },
  ): Promise<BankItem>
  postSandboxCredit(
    item: BankItem,
    accountId: string,
    credit: SandboxCredit,
  ): Promise<string>
}

export function sandboxBankProvider(
  provider: BankProvider | null,
): SandboxBankProvider | undefined {
  if (
    provider &&
    'createSandboxItem' in provider &&
    typeof provider.createSandboxItem === 'function' &&
    'postSandboxCredit' in provider &&
    typeof provider.postSandboxCredit === 'function'
  )
    return provider as SandboxBankProvider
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
