import { useEffect, useState, type FormEvent } from 'react'
import { z } from 'zod'
import {
  api,
  message,
  post,
  type ReconciliationChange,
} from '../user-management/api'
import { StepUp, type VerifiedAction } from '../user-management/StepUp'
import { decisionSchema, reconciliationOverviewSchema } from './deposit-schema'
import { useDepositUpdates } from './deposit-store'
import { formatMoney } from './deposits'
import {
  reconciliationLabel,
  ReconciliationFindings,
} from './ReconciliationFindings'

type Overview = z.infer<typeof reconciliationOverviewSchema>
type DepositChoice = Overview['deposits'][number]
type TransactionChoice = Overview['transactions'][number]

const visibleStatuses = [
  'reconciled',
  'awaiting-funds',
  'evidence-unavailable',
  'review-required',
]
const activityNames = [
  'reconciliation-allocated-automatic',
  'reconciliation-allocated-manual',
  'reconciliation-reversed',
]

export function ReconciliationCases({
  elevated,
  openDeposit,
  reviewTransaction,
}: {
  elevated: boolean
  openDeposit: (id: string) => void
  reviewTransaction: (id: string) => void
}) {
  const { change, invalidate } = useDepositUpdates()
  const [data, setData] = useState<Overview>()
  const [filter, setFilter] = useState({ search: '', from: '', through: '' })
  const [page, setPage] = useState(1)
  const [error, setError] = useState('')
  const [selectedCase, setSelectedCase] = useState<string>()
  const [deposit, setDeposit] = useState<DepositChoice>()
  const [receipt, setReceipt] = useState<TransactionChoice>()
  const [verify, setVerify] = useState<VerifiedAction | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    const query = new URLSearchParams({
      page: String(page),
      search: filter.search,
    })
    if (filter.from) query.set('from', filter.from)
    if (filter.through) query.set('through', filter.through)
    void api('operations/reconciliation?' + query, {
      schema: reconciliationOverviewSchema,
      signal: controller.signal,
    })
      .then((view) => {
        if (!controller.signal.aborted) {
          setData(view)
          setError('')
        }
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(message(failure))
      })
    return () => controller.abort()
  }, [page, filter, change])

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    setPage(1)
    setFilter({
      search: String(fields.get('search')),
      from: String(fields.get('from')),
      through: String(fields.get('through')),
    })
  }

  function link(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const reason = decisionSchema.safeParse(
      new FormData(event.currentTarget).get('reason'),
    )
    if (!deposit || !receipt?.evidenceRevision || !reason.success) return
    const action: ReconciliationChange = {
      action: 'reconcile-transaction',
      depositId: deposit.id,
      version: deposit.version,
      receiptId: receipt.id,
      evidenceRevision: receipt.evidenceRevision,
      reason: reason.data,
    }
    setVerify({
      title: 'Reconcile deposit with bank transaction',
      operation: { kind: 'deposit-sensitive', change: action },
      execute: async (grant) => {
        await post('operations/deposit-changes', { grant, change: action })
        setDeposit(undefined)
        setReceipt(undefined)
        invalidate()
      },
    })
  }

  return (
    <section
      className="table-panel identity-panel"
      aria-label="Reconciliation workspace"
    >
      <h2>Reconciliation workspace</h2>
      <form
        className="identity-form configuration-form"
        onSubmit={applyFilters}
      >
        <label>
          Search deposits, references, or exceptions
          <input name="search" maxLength={120} />
        </label>
        <label>
          Activity from (UTC)
          <input name="from" type="date" />
        </label>
        <label>
          Activity through (UTC)
          <input name="through" type="date" />
        </label>
        <button className="button" type="submit">
          Apply filters
        </button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {data && (
        <>
          <dl className="detail-grid">
            {visibleStatuses.map((status) => (
              <div key={status}>
                <dt>{reconciliationLabel(status)}</dt>
                <dd>
                  {data.stats.statuses.find((row) => row.status === status)
                    ?.count ?? 0}
                </dd>
              </div>
            ))}
            <div>
              <dt>Unmatched bank transactions</dt>
              <dd>{data.stats.unmatchedTransactions}</dd>
            </div>
          </dl>
          <details>
            <summary>Exception counts and period activity</summary>
            <ul>
              {data.stats.exceptionReasons.map(({ reason, count }) => (
                <li key={reason}>
                  {reconciliationLabel(reason)} · {count}
                </li>
              ))}
            </ul>
            <ul>
              {activityNames.map((name) => (
                <li key={name}>
                  {reconciliationLabel(name)} ·{' '}
                  {data.stats.activity.find((item) => item.action === name)
                    ?.count ?? 0}
                </li>
              ))}
            </ul>
          </details>
          <h3>Open exceptions</h3>
          {!data.cases.length && <p>No open exceptions match these filters.</p>}
          {data.cases.map((item) => (
            <div className="assessment" key={item.id}>
              <strong>
                {item.evidence.deposit?.reference ?? 'Bank transaction'} ·{' '}
                {item.reasons.map(reconciliationLabel).join(' · ')}
              </strong>
              <p>
                {item.evidence.transactions
                  .map((transaction) =>
                    formatMoney(
                      String(Number(transaction.amountMinor) / 100),
                      transaction.currency,
                    ),
                  )
                  .join(' · ')}
              </p>
              <button
                type="button"
                className="button"
                aria-expanded={selectedCase === item.id}
                onClick={() =>
                  setSelectedCase(
                    selectedCase === item.id ? undefined : item.id,
                  )
                }
              >
                Investigation details
              </button>
              {item.depositId && (
                <button
                  type="button"
                  className="button"
                  onClick={() => openDeposit(item.depositId!)}
                >
                  Open deposit
                </button>
              )}
              {elevated && item.receiptId && (
                <button
                  type="button"
                  className="button"
                  onClick={() => reviewTransaction(item.receiptId!)}
                >
                  Review transaction disposition
                </button>
              )}
              {selectedCase === item.id && (
                <ReconciliationFindings key={item.id} id={item.id} />
              )}
            </div>
          ))}
          <h3>Unreconciled deposits</h3>
          {!data.deposits.length && (
            <p>No unreconciled deposits match these filters.</p>
          )}
          <ul>
            {data.deposits.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="button"
                  onClick={() => openDeposit(item.id)}
                >
                  {item.reference}
                </button>{' '}
                {formatMoney(
                  String(Number(item.amountMinor) / 100),
                  item.currency,
                )}{' '}
                · {reconciliationLabel(item.status)}
                {elevated && (
                  <button
                    type="button"
                    className="button"
                    onClick={() => setDeposit(item)}
                  >
                    Select deposit {item.reference}
                  </button>
                )}
              </li>
            ))}
          </ul>
          <h3>Unmatched bank transactions</h3>
          {!data.transactions.length && (
            <p>No unmatched transactions match these filters.</p>
          )}
          <ul>
            {data.transactions.map((item) => (
              <li key={item.id}>
                {item.reference || 'Missing reference'} ·{' '}
                {formatMoney(item.amount, item.currency)} ·{' '}
                {reconciliationLabel(item.bankStatus ?? item.status)}
                {item.reviewReason && <span> · {item.reviewReason}</span>}
                {elevated &&
                  item.bankStatus === 'booked' &&
                  item.reliableIdentity &&
                  !item.reviewReason && (
                    <button
                      type="button"
                      className="button"
                      onClick={() => setReceipt(item)}
                      aria-label={`Select bank transaction ${item.externalId}`}
                    >
                      Select transaction
                    </button>
                  )}
              </li>
            ))}
          </ul>
          {elevated && (deposit || receipt) && (
            <form className="identity-form" onSubmit={link}>
              <h3>Manual reconciliation</h3>
              <p>
                {deposit?.reference ?? 'Select a deposit'} ·{' '}
                {receipt?.reference ||
                  (receipt && formatMoney(receipt.amount, receipt.currency)) ||
                  'Select a bank transaction'}
              </p>
              <label>
                Reconciliation reason
                <textarea
                  name="reason"
                  minLength={3}
                  maxLength={500}
                  required
                />
              </label>
              <button
                className="button primary"
                type="submit"
                disabled={!deposit || !receipt}
              >
                Verify reconciliation
              </button>
              <button
                className="button"
                type="button"
                onClick={() => {
                  setDeposit(undefined)
                  setReceipt(undefined)
                }}
              >
                Clear selection
              </button>
            </form>
          )}
          <footer className="table-footer">
            <button
              type="button"
              className="button"
              disabled={page === 1}
              onClick={() => setPage(page - 1)}
            >
              Previous cases and transactions
            </button>
            <button
              type="button"
              className="button"
              disabled={!data.hasNext}
              onClick={() => setPage(page + 1)}
            >
              Next cases and transactions
            </button>
          </footer>
        </>
      )}
      {verify && <StepUp action={verify} onClose={() => setVerify(null)} />}
    </section>
  )
}
