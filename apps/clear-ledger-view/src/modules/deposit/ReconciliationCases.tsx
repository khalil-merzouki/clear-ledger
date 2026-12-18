import { useEffect, useState, type FormEvent } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { api, message } from '../user-management/api'
import {
  reconciliationOverviewSchema,
  type ReconciliationOverview,
} from './deposit-schema'
import { useDepositUpdates } from './deposit-store'
import { formatMinorMoney } from './deposits'
import {
  reconciliationLabel,
  ReconciliationFindings,
} from './ReconciliationFindings'
import {
  ReconciliationPages,
  ReconciliationSearch,
} from './ReconciliationListControls'
import { ReconciliationMatching } from './ReconciliationMatching'

const views = ['Exceptions', 'Unmatched items', 'Activity'] as const
const firstPage = { search: '', page: 1 }
const activityNames = [
  ['reconciliation-allocated-automatic', 'Automatic matches'],
  ['reconciliation-allocated-manual', 'Manual matches'],
  ['reconciliation-reversed', 'Reversals'],
] as const

function ExceptionCard({
  item,
  expanded,
  onToggle,
  openDeposit,
  reviewTransaction,
}: {
  item: ReconciliationOverview['cases'][number]
  expanded: boolean
  onToggle: () => void
  openDeposit: (id: string) => void
  reviewTransaction?: (id: string) => void
}) {
  const { depositId, receiptId, evidence } = item
  const [reason, ...otherReasons] = item.reasons
  const booked = evidence.transactions.filter(
    ({ bookingStatus, direction }) =>
      bookingStatus === 'booked' && direction !== 'debit',
  )
  const [credit] = booked
  const [bankRecord] = evidence.transactions
  const expected = evidence.deposit
  const difference =
    booked.length === 1 && expected?.currency === credit.currency
      ? Number(credit.amountMinor) - Number(expected.amountMinor)
      : 0
  const headline = reason ? reconciliationLabel(reason) : 'Review required'
  const reference =
    expected?.reference ?? bankRecord?.references[0] ?? 'Bank transaction'

  return (
    <article className="reconciliation-exception">
      <div className="reconciliation-exception-body">
        <div className="reconciliation-exception-title">
          <h3>{headline}</h3>
          <p className="reconciliation-reference">{reference}</p>
          {otherReasons.length > 0 && (
            <small>{otherReasons.map(reconciliationLabel).join(' · ')}</small>
          )}
        </div>
        <dl className="reconciliation-amounts">
          {expected && (
            <div>
              <dt>Expected</dt>
              <dd>
                {formatMinorMoney(expected.amountMinor, expected.currency)}
              </dd>
            </div>
          )}
          <div>
            <dt>{booked.length > 0 ? 'Received' : 'Bank evidence'}</dt>
            <dd>
              {booked.length === 1
                ? formatMinorMoney(credit.amountMinor, credit.currency)
                : booked.length > 1
                  ? `${booked.length} booked credits`
                  : bankRecord
                    ? reconciliationLabel(bankRecord.bookingStatus)
                    : 'No booked credit'}
            </dd>
            {difference !== 0 && expected && (
              <dd className="reconciliation-warning">
                {formatMinorMoney(
                  String(Math.abs(difference)),
                  expected.currency,
                )}{' '}
                {difference > 0 ? 'over' : 'short'}
              </dd>
            )}
          </div>
        </dl>
        <div className="reconciliation-actions">
          <button
            type="button"
            className="button"
            aria-expanded={expanded}
            onClick={onToggle}
          >
            {expanded ? 'Hide investigation' : 'View investigation'}
            {expanded ? (
              <ChevronUp size={15} aria-hidden="true" />
            ) : (
              <ChevronDown size={15} aria-hidden="true" />
            )}
          </button>
          {depositId && (
            <button
              type="button"
              className="text-button"
              onClick={() => openDeposit(depositId)}
            >
              Open deposit
            </button>
          )}
          {receiptId && reviewTransaction && (
            <button
              type="button"
              className="text-button"
              onClick={() => reviewTransaction(receiptId)}
            >
              Review transaction disposition
            </button>
          )}
        </div>
      </div>
      {expanded && (
        <div className="reconciliation-investigation">
          <ReconciliationFindings id={item.id} />
        </div>
      )}
    </article>
  )
}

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
  const [view, setView] = useState<(typeof views)[number]>('Exceptions')
  const [data, setData] = useState<ReconciliationOverview>()
  const [cases, setCases] = useState(firstPage)
  const [deposits, setDeposits] = useState(firstPage)
  const [transactions, setTransactions] = useState(firstPage)
  const [period, setPeriod] = useState({ from: '', through: '' })
  const [error, setError] = useState('')
  const [dateError, setDateError] = useState('')
  const [selectedCase, setSelectedCase] = useState<string>()
  const [matched, setMatched] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const query = new URLSearchParams({
      page: String(cases.page),
      search: cases.search,
      depositPage: String(deposits.page),
      depositSearch: deposits.search,
      transactionPage: String(transactions.page),
      transactionSearch: transactions.search,
    })
    if (period.from) query.set('from', period.from)
    if (period.through) query.set('through', period.through)
    void api('operations/reconciliation?' + query, {
      schema: reconciliationOverviewSchema,
      signal: controller.signal,
    })
      .then((result) => {
        if (!controller.signal.aborted) {
          setData(result)
          setError('')
        }
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(message(failure))
      })
    return () => controller.abort()
  }, [cases, deposits, transactions, period, change])

  function applyPeriod(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const from = String(fields.get('from'))
    const through = String(fields.get('through'))
    if (from && through && from > through) {
      setDateError('The end date must be on or after the start date.')
      return
    }
    setDateError('')
    setPeriod({ from, through })
  }

  const count = (status: string) =>
    data?.stats.statuses.find((item) => item.status === status)?.count ?? 0

  return (
    <section
      className="table-panel reconciliation-workspace"
      aria-label="Reconciliation workspace"
    >
      <dl className="reconciliation-metrics">
        <div className="reconciliation-metric-open">
          <dt>Open exceptions</dt>
          <dd>
            {data
              ? (data.stats.openExceptions ?? count('review-required'))
              : '—'}
          </dd>
        </div>
        <div>
          <dt>Reconciled deposits</dt>
          <dd>{data ? count('reconciled') : '—'}</dd>
        </div>
        <div>
          <dt>Awaiting funds</dt>
          <dd>{data ? count('awaiting-funds') : '—'}</dd>
        </div>
        <div>
          <dt>Evidence unavailable</dt>
          <dd>{data ? count('evidence-unavailable') : '—'}</dd>
        </div>
        <div>
          <dt>Unmatched credits</dt>
          <dd>{data?.stats.unmatchedTransactions ?? '—'}</dd>
        </div>
      </dl>
      <nav className="reconciliation-views" aria-label="Reconciliation views">
        {views.map((label) => (
          <button
            key={label}
            type="button"
            aria-pressed={view === label}
            onClick={() => {
              setView(label)
              setMatched(false)
            }}
          >
            {label === 'Unmatched items' && elevated
              ? 'Manual matching'
              : label}
          </button>
        ))}
      </nav>
      {error && (
        <p className="reconciliation-message error" role="alert">
          {error}
        </p>
      )}
      {!data && !error && (
        <p className="reconciliation-message" role="status">
          Loading reconciliation…
        </p>
      )}
      {data && (
        <>
          {view === 'Exceptions' && (
            <section
              className="reconciliation-content"
              aria-labelledby="reconciliation-exceptions"
            >
              <div className="reconciliation-heading">
                <h2 id="reconciliation-exceptions">Open exceptions</h2>
                <ReconciliationSearch
                  label="Search exceptions"
                  placeholder="Transfer reference or reason"
                  value={cases.search}
                  onSearch={(search) => {
                    setSelectedCase(undefined)
                    setCases({ search, page: 1 })
                  }}
                />
              </div>
              {!data.cases.length && (
                <p className="reconciliation-empty">
                  {cases.search
                    ? 'No exceptions match this search.'
                    : 'No open exceptions.'}
                </p>
              )}
              {data.cases.map((item) => (
                <ExceptionCard
                  key={item.id}
                  item={item}
                  expanded={selectedCase === item.id}
                  onToggle={() =>
                    setSelectedCase(
                      selectedCase === item.id ? undefined : item.id,
                    )
                  }
                  openDeposit={openDeposit}
                  reviewTransaction={elevated ? reviewTransaction : undefined}
                />
              ))}
              <ReconciliationPages
                label="exceptions"
                page={cases.page}
                hasNext={data.next?.cases ?? data.hasNext}
                onPage={(page) => {
                  setSelectedCase(undefined)
                  setCases({ ...cases, page })
                }}
              />
            </section>
          )}
          <section
            className="reconciliation-content"
            aria-label={elevated ? 'Manual matching' : 'Unmatched items'}
            hidden={view !== 'Unmatched items'}
          >
            {matched && (
              <p role="status" className="reconciliation-success">
                Deposit reconciled.
              </p>
            )}
            <ReconciliationMatching
              data={data}
              elevated={elevated}
              openDeposit={openDeposit}
              depositFilter={deposits}
              transactionFilter={transactions}
              onDepositFilter={setDeposits}
              onTransactionFilter={setTransactions}
              onMatched={() => {
                setMatched(true)
                invalidate()
              }}
            />
          </section>
          {view === 'Activity' && (
            <section
              className="reconciliation-content"
              aria-labelledby="reconciliation-activity"
            >
              <div className="reconciliation-heading">
                <h2 id="reconciliation-activity">Reconciliation activity</h2>
                <form
                  key={period.from + ':' + period.through}
                  className="identity-form reconciliation-period"
                  onSubmit={applyPeriod}
                >
                  <label>
                    From (UTC)
                    <input name="from" type="date" defaultValue={period.from} />
                  </label>
                  <label>
                    Through (UTC)
                    <input
                      name="through"
                      type="date"
                      defaultValue={period.through}
                    />
                  </label>
                  <button type="submit" className="button">
                    Apply dates
                  </button>
                  {(period.from || period.through) && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        setDateError('')
                        setPeriod({ from: '', through: '' })
                      }}
                    >
                      Clear dates
                    </button>
                  )}
                </form>
              </div>
              {dateError && (
                <p className="error" role="alert">
                  {dateError}
                </p>
              )}
              <dl className="reconciliation-metrics reconciliation-activity-metrics">
                {activityNames.map(([name, label]) => (
                  <div key={name}>
                    <dt>{label}</dt>
                    <dd>
                      {data.stats.activity.find((item) => item.action === name)
                        ?.count ?? 0}
                    </dd>
                  </div>
                ))}
              </dl>
              <div className="reconciliation-list">
                <h3>Current deposit exceptions by reason</h3>
                {data.stats.exceptionReasons.length ? (
                  <dl className="reconciliation-tallies">
                    {data.stats.exceptionReasons.map(({ reason, count }) => (
                      <div key={reason}>
                        <dt>{reconciliationLabel(reason)}</dt>
                        <dd>{count}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="reconciliation-empty">
                    No open deposit exceptions.
                  </p>
                )}
              </div>
            </section>
          )}
        </>
      )}
    </section>
  )
}
