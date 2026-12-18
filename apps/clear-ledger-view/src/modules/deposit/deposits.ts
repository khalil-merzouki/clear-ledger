import {
  CircleX,
  CircleCheck,
  Clock3,
  Flag,
  ScanSearch,
  CircleDot,
} from 'lucide-react'
import type { DepositState } from './deposit-schema'

export const states = {
  created: { label: 'Created', icon: CircleDot },
  'pre-confirmed': { label: 'Pre-confirmed', icon: Clock3 },
  confirmed: { label: 'Confirmed', icon: CircleCheck },
  'to-claim': { label: 'To claim', icon: Flag },
  failed: { label: 'Failed', icon: CircleX },
  rejected: { label: 'Rejected', icon: CircleX },
} satisfies Record<DepositState, { label: string; icon: typeof ScanSearch }>

export const queues = {
  all: { label: 'All deposits', description: 'All transfer requests' },
  review: { label: 'Proof review', description: 'Payment proofs to inspect' },
  waiting: { label: 'Waiting for bank', description: 'Provisionally accepted' },
  claims: { label: 'Claims', description: 'Recovery follow-up' },
} as const
export type Queue = keyof typeof queues

export const formatMoney = (amount: string, currency: string) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(
    Number(amount),
  )
export const formatMinorMoney = (amount: string, currency: string) =>
  formatMoney(String(Number(amount) / 100), currency)

export const formatTableMoney = (amount: string, currency: string) =>
  new Intl.NumberFormat('en-GB', {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
  }).format(Number(amount))
export const formatDate = (timestamp: string) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(timestamp))
export const formatTime = (timestamp: string) =>
  new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(timestamp))
