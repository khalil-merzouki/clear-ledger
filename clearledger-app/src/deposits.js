import { CirclePlus, Clock3, CircleCheck, Flag, CircleX, Ban } from 'lucide-react'

export const snapshot = '2026-11-24'
export const states = {
  created: { label: 'Created', icon: CirclePlus, description: 'Deposit initiated. Bank receipt is pending.' },
  'pre-confirmed': { label: 'Pre-confirmed', icon: Clock3, description: 'Proof provisionally accepted. Bank receipt is pending.' },
  confirmed: { label: 'Confirmed', icon: CircleCheck, description: 'Reconciled or confirmed by an authorized exception.' },
  'to-claim': { label: 'To claim', icon: Flag, description: 'The reconciliation window passed. Follow up with the customer.' },
  failed: { label: 'Failed', icon: CircleX, description: 'Recovery ended unsuccessfully.' },
  rejected: { label: 'Rejected', icon: Ban, description: 'The deposit was refused.' },
}

export const accounts = {
  eur: { name: 'Euro collections', bank: 'Northstar Bank', suffix: '4829', currency: 'EUR', iban: 'DE00 0000 0000 0000 0048 29', bic: 'DEMODE00' },
  usd: { name: 'US dollar collections', bank: 'Atlantic Trust', suffix: '1092', currency: 'USD', iban: 'GB00 DEMO 0000 0000 0010 92', bic: 'DEMOGB00' },
  gbp: { name: 'Sterling collections', bank: 'Sterling Bank', suffix: '7614', currency: 'GBP', iban: 'GB00 DEMO 0000 0000 0076 14', bic: 'DEMOGB01' },
}

const examples = [
  [10482, 'ORD-88241', 'Sofia Marin', 'SM', 2450, 'eur', 'created', '24', '10:42', 'proof'],
  [10481, 'ORD-88239', 'Luca Rossi', 'LR', 875, 'eur', 'pre-confirmed', '24', '10:31', 'waiting'],
  [10480, 'ORD-88234', 'Amelia Clarke', 'AC', 1200, 'gbp', 'created', '24', '10:18', 'underpayment', 1160],
  [10479, 'ORD-88228', 'Noah Williams', 'NW', 3200, 'usd', 'confirmed', '24', '09:56', 'matched', 3200],
  [10478, 'ORD-88216', 'Elena Vidal', 'EV', 640, 'eur', 'to-claim', '24', '09:41', 'recovery'],
  [10477, 'ORD-88209', 'Hugo Laurent', 'HL', 1850, 'eur', 'created', '24', '09:24', 'proof'],
  [10476, 'ORD-88202', 'Maya Thompson', 'MT', 425, 'usd', 'pre-confirmed', '24', '09:08', 'waiting'],
  [10475, 'ORD-88196', 'Oliver Hart', 'OH', 990, 'gbp', 'rejected', '24', '08:52', 'closed'],
  [10474, 'ORD-88192', 'Ines Costa', 'IC', 760, 'eur', 'confirmed', '23', '16:30', 'matched', 760],
  [10473, 'ORD-88186', 'James Bennett', 'JB', 1525, 'gbp', 'failed', '23', '14:12', 'closed'],
  [10472, 'ORD-88174', 'Avery Morgan', 'AM', 1100, 'usd', 'created', '23', '13:42', 'overpayment', 1150],
  [10471, 'ORD-88163', 'Nina Fischer', 'NF', 560, 'eur', 'pre-confirmed', '23', '11:27', 'waiting'],
  [10470, 'ORD-88145', 'Sam Taylor', 'ST', 2800, 'gbp', 'created', '20', '10:02', 'unpaid'],
  [10469, 'ORD-88138', 'Mila Dubois', 'MD', 1340, 'eur', 'to-claim', '19', '15:34', 'recovery'],
  [10468, 'ORD-88121', 'Leo Martin', 'LM', 750, 'usd', 'confirmed', '18', '14:42', 'matched', 750],
  [10467, 'ORD-88113', 'Iris van Dijk', 'ID', 390, 'eur', 'created', '13', '09:24', 'proof'],
  [10466, 'ORD-88104', 'Mia Wilson', 'MW', 675, 'gbp', 'pre-confirmed', '11', '10:28', 'waiting'],
  [10465, 'ORD-88097', 'Theo Weber', 'TW', 2100, 'eur', 'confirmed', '08', '08:52', 'matched', 2100],
]

const transferDate = {
  10478: '2026-11-17T09:41:00+01:00',
  10469: '2026-11-13T15:34:00+01:00',
  10466: '2026-11-23T10:28:00+01:00',
}

export const initialDeposits = examples.map(([id, order, customer, initials, amount, account, state, day, time, review, received], index) => {
  const timestamp = `2026-11-${day}T${time}:00+01:00`
  const createdAt = state === 'to-claim' ? transferDate[id] : timestamp
  const hasProof = ['proof', 'waiting', 'recovery', 'underpayment', 'overpayment'].includes(review)
  const assessment = review === 'proof' ? {
    outcome: 'Inconclusive',
    reason: 'The amount and destination match the deposit. The payment reference is partly obscured.',
  } : ['underpayment', 'overpayment'].includes(review) ? {
    outcome: 'Inconsistent',
    reason: 'The amount shown on the proof differs from the expected deposit amount.',
  } : {
    outcome: 'Credible',
    reason: 'The proof displays the expected amount, currency, destination and transfer reference.',
  }
  return {
    id: `DEP-${id}`, order, reference: `CL-${id}-${['KT', 'MR', 'PX', 'AN', 'EB', 'JW'][index % 6]}`,
    customer, initials, amount, account, state, review, received, createdAt,
    proof: hasProof ? { ...assessment, amount: received ?? amount, filename: 'transfer-receipt.pdf' } : null,
    events: [
      ...(state === 'created' && review === 'unpaid' ? [] : [{
        text: ({
          proof: 'Proof queued for manual review', waiting: 'Proof provisionally accepted',
          underpayment: 'Underpayment flagged', overpayment: 'Overpayment flagged',
          matched: 'Incoming transfer reconciled', recovery: 'Moved to recovery queue',
          closed: state === 'rejected' ? 'Deposit rejected' : 'Recovery marked unsuccessful',
        })[review],
        at: review === 'waiting' ? transferDate[id] || timestamp : timestamp, actor: 'ClearLedger',
      }]),
      { text: 'Deposit created', at: createdAt, actor: 'Merchant application' },
    ],
  }
})

export const queues = {
  all: { label: 'All deposits', description: 'Every deposit in this workspace' },
  review: { label: 'Needs review', description: 'Proof checks and amount exceptions' },
  waiting: { label: 'Awaiting bank', description: 'Provisionally accepted payments' },
  claims: { label: 'To claim', description: 'Unreconciled deposits in recovery' },
  reconciliation: { label: 'Reconciliation', description: 'Matched receipts and exceptions' },
}

export function inQueue(deposit, queue) {
  switch (queue) {
    case 'review': return ['proof', 'underpayment', 'overpayment'].includes(deposit.review) && deposit.state === 'created'
    case 'waiting': return deposit.state === 'pre-confirmed'
    case 'claims': return deposit.state === 'to-claim'
    case 'reconciliation': return deposit.received !== undefined && deposit.review !== 'exception'
    default: return true
  }
}

export const roles = {
  agent: { label: 'Agent', person: 'Alex Morgan', initials: 'AM' },
  supervisor: { label: 'Supervisor', person: 'Jordan Lee', initials: 'JL' },
  admin: { label: 'Admin', person: 'Riley Chen', initials: 'RC' },
}

const actions = {
  provisional: { label: 'Pre-confirm', reason: 'Record what you verified in the submitted proof.', state: 'pre-confirmed', review: 'waiting' },
  exception: { label: 'Confirm exception', reason: 'Explain why the amount discrepancy is acceptable.', state: 'confirmed', review: 'exception', verify: true },
  manual: { label: 'Confirm manually', reason: 'Explain why the deposit can be confirmed without an ordinary match.', state: 'confirmed', review: 'exception', verify: true },
  followup: { label: 'Log follow-up', reason: 'Record the customer contact or next recovery step.' },
  retry: { label: 'Return to created', reason: 'Record the customer agreement to retry the transfer.', state: 'created', review: 'unpaid' },
  failed: { label: 'Mark failed', reason: 'Explain why the recovery attempt was unsuccessful.', state: 'failed', review: 'closed', danger: true },
}

export function allowedActions(deposit, role) {
  const ids = []
  const elevated = role === 'supervisor' || role === 'admin'
  if (deposit.state === 'created' && deposit.review === 'proof') ids.push('provisional')
  if (deposit.state === 'to-claim') ids.push('followup', 'retry', 'failed')
  if (elevated && ['created', 'pre-confirmed', 'to-claim'].includes(deposit.state)) {
    ids.push(['underpayment', 'overpayment'].includes(deposit.review) ? 'exception' : 'manual')
  }
  return ids.map(id => ({ id, ...actions[id] }))
}

export function applyAction(deposit, actionId, role, reason, verification) {
  const action = allowedActions(deposit, role).find(item => item.id === actionId)
  if (!action || !reason.trim() || (action.verify && verification !== '481206')) return deposit
  return {
    ...deposit,
    state: action.state || deposit.state,
    review: action.review || deposit.review,
    events: [{ text: action.label, detail: reason.trim(), actor: roles[role].person, at: new Date().toISOString() }, ...deposit.events],
  }
}

export const formatMoney = (amount, currency) => new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(amount)
const dateOptions = { timeZone: 'Europe/Madrid', day: 'numeric', month: 'short', year: 'numeric' }
export const formatDate = timestamp => new Date(timestamp).toLocaleDateString('en-GB', dateOptions)
export const formatTime = timestamp => new Date(timestamp).toLocaleTimeString('en-GB', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit' })
