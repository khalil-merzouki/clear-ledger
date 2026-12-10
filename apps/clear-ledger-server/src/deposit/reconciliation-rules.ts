import type { DepositPolicy } from './schemas'
import { type DepositRow, type ReceiptRow } from './store'

export function classifyReceipt(
  deposit: DepositRow,
  receipt: ReceiptRow,
  policy: DepositPolicy,
) {
  if (receipt.review_reason) return 'mismatch'
  if (deposit.state === 'failed' || deposit.state === 'rejected') return 'late'
  if (deposit.iban !== receipt.iban) return 'mismatch'
  if (
    receipt.bank_account_id &&
    deposit.receiving_account_id !== receipt.bank_account_id
  )
    return 'mismatch'
  const expected = BigInt(deposit.amount_minor)
  const received = BigInt(receipt.amount_minor)
  const fee = BigInt(receipt.fee_minor ?? 0)
  if (deposit.currency !== receipt.currency) {
    const allowed = policy.fx.some(
      ({ from, to }) => from === receipt.currency && to === deposit.currency,
    )
    if (!allowed || !receipt.fx_rate || fee > 0) return 'mismatch'
    const [whole, fraction = ''] = receipt.fx_rate.split('.')
    const divisor = 10n ** BigInt(fraction.length)
    const converted =
      (received * BigInt(whole + fraction) + divisor / 2n) / divisor
    return converted === expected ? 'fx' : 'mismatch'
  }
  if (received === expected) return 'exact'
  if (received > expected) return 'overpayment'
  const limit = BigInt(policy.fees[deposit.currency] ?? 0)
  if (
    fee > 0n &&
    fee <= limit &&
    received + fee === expected &&
    !receipt.fx_rate
  )
    return 'fee'
  return 'shortfall'
}
