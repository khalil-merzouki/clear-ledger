import { Check } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { post, type ReconciliationChange } from '../user-management/api'
import { StepUp, type VerifiedAction } from '../user-management/StepUp'
import { decisionSchema, type ReconciliationOverview } from './deposit-schema'
import { formatDate, formatMinorMoney, formatMoney } from './deposits'
import { reconciliationLabel } from './ReconciliationFindings'
import {
  ReconciliationPages,
  ReconciliationSearch,
  type ReconciliationListFilter,
} from './ReconciliationListControls'

type Deposit = ReconciliationOverview['deposits'][number]
type Transaction = ReconciliationOverview['transactions'][number]

export function ReconciliationMatching({
  data,
  elevated,
  openDeposit,
  depositFilter,
  transactionFilter,
  onDepositFilter,
  onTransactionFilter,
  onMatched,
}: {
  data: ReconciliationOverview
  elevated: boolean
  openDeposit: (id: string) => void
  depositFilter: ReconciliationListFilter
  transactionFilter: ReconciliationListFilter
  onDepositFilter: (filter: ReconciliationListFilter) => void
  onTransactionFilter: (filter: ReconciliationListFilter) => void
  onMatched: () => void
}) {
  const [deposit, setDeposit] = useState<Deposit>()
  const [transaction, setTransaction] = useState<Transaction>()
  const [verify, setVerify] = useState<VerifiedAction | null>(null)
  const accountMismatch = Boolean(
    deposit &&
    transaction?.receivingAccountId &&
    transaction.receivingAccountId !== deposit.receivingAccountId,
  )

  const reasonField = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (deposit && transaction && !accountMismatch) reasonField.current?.focus()
  }, [deposit, transaction, accountMismatch])

  function link(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const reason = decisionSchema.safeParse(
      new FormData(event.currentTarget).get('reason'),
    )
    if (
      !deposit ||
      !transaction?.evidenceRevision ||
      accountMismatch ||
      !reason.success
    )
      return
    const action: ReconciliationChange = {
      action: 'reconcile-transaction',
      depositId: deposit.id,
      version: deposit.version,
      receiptId: transaction.id,
      evidenceRevision: transaction.evidenceRevision,
      reason: reason.data,
    }
    setVerify({
      title: 'Reconcile deposit with bank transaction',
      operation: { kind: 'deposit-sensitive', change: action },
      execute: async (grant) => {
        await post('operations/deposit-changes', { grant, change: action })
        setDeposit(undefined)
        setTransaction(undefined)
        onMatched()
      },
    })
  }

  return (
    <>
      {elevated && (
        <div className="reconciliation-selection">
          <div className="reconciliation-heading">
            <h3>Selected match</h3>
            {(deposit || transaction) && (
              <button
                className="text-button"
                type="button"
                onClick={() => {
                  setDeposit(undefined)
                  setTransaction(undefined)
                }}
              >
                Clear selection
              </button>
            )}
          </div>
          <dl className="reconciliation-pair" aria-live="polite">
            <div>
              <dt>Deposit</dt>
              <dd>
                {deposit ? (
                  <>
                    <strong>
                      {formatMinorMoney(deposit.amountMinor, deposit.currency)}
                    </strong>
                    <small>{deposit.reference}</small>
                  </>
                ) : (
                  'Select a deposit'
                )}
              </dd>
            </div>
            <div>
              <dt>Bank credit</dt>
              <dd>
                {transaction ? (
                  <>
                    <strong>
                      {formatMoney(transaction.amount, transaction.currency)}
                    </strong>
                    <small>
                      {transaction.reference || 'Missing reference'}
                    </small>
                  </>
                ) : (
                  'Select a booked credit'
                )}
              </dd>
            </div>
          </dl>
          {accountMismatch && (
            <p className="reconciliation-warning" role="status">
              Choose a bank credit on the deposit’s original receiving account.
            </p>
          )}
          {deposit && transaction && !accountMismatch && (
            <form
              key={deposit.id + transaction.id}
              className="identity-form reconciliation-confirm"
              onSubmit={link}
            >
              <label>
                Reconciliation reason
                <textarea
                  ref={reasonField}
                  name="reason"
                  minLength={3}
                  maxLength={500}
                  required
                  rows={2}
                />
              </label>
              <button className="button primary" type="submit">
                Verify reconciliation
              </button>
            </form>
          )}
        </div>
      )}
      <div className="reconciliation-columns">
        <section
          className="reconciliation-list"
          aria-labelledby="reconciliation-deposits-heading"
        >
          <h3 id="reconciliation-deposits-heading">Unreconciled deposits</h3>
          <ReconciliationSearch
            label="Search deposits"
            placeholder="Transfer reference or deposit ID"
            value={depositFilter.search}
            onSearch={(search) => onDepositFilter({ search, page: 1 })}
          />
          {!data.deposits.length && (
            <p className="reconciliation-empty">
              {depositFilter.search
                ? 'No deposits match this search.'
                : 'No unreconciled deposits.'}
            </p>
          )}
          <ul className="reconciliation-rows">
            {data.deposits.map((item) => (
              <li key={item.id} data-selected={deposit?.id === item.id}>
                <div>
                  <button
                    type="button"
                    className="text-button reconciliation-reference"
                    onClick={() => openDeposit(item.id)}
                  >
                    {item.reference}
                  </button>
                  <small>{reconciliationLabel(item.status)}</small>
                </div>
                <div className="reconciliation-row-actions">
                  <strong>
                    {formatMinorMoney(item.amountMinor, item.currency)}
                  </strong>
                  {elevated && (
                    <button
                      type="button"
                      className="button"
                      aria-label={'Select deposit ' + item.reference}
                      aria-pressed={deposit?.id === item.id}
                      onClick={() =>
                        setDeposit(deposit?.id === item.id ? undefined : item)
                      }
                    >
                      {deposit?.id === item.id ? (
                        <>
                          <Check size={14} />
                          Selected
                        </>
                      ) : (
                        'Select'
                      )}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <ReconciliationPages
            label="deposits"
            page={depositFilter.page}
            hasNext={data.next?.deposits ?? data.hasNext}
            onPage={(page) => onDepositFilter({ ...depositFilter, page })}
          />
        </section>
        <section
          className="reconciliation-list"
          aria-labelledby="reconciliation-transactions-heading"
        >
          <h3 id="reconciliation-transactions-heading">
            Unmatched bank credits
          </h3>
          <ReconciliationSearch
            label="Search bank credits"
            placeholder="Transfer reference or transaction ID"
            value={transactionFilter.search}
            onSearch={(search) => onTransactionFilter({ search, page: 1 })}
          />
          {!data.transactions.length && (
            <p className="reconciliation-empty">
              {transactionFilter.search
                ? 'No bank credits match this search.'
                : 'No unmatched bank credits.'}
            </p>
          )}
          <ul className="reconciliation-rows">
            {data.transactions.map((item) => {
              const selected = transaction?.id === item.id
              const eligible =
                item.bankStatus === 'booked' &&
                item.reliableIdentity &&
                !item.reviewReason &&
                item.evidenceRevision
              return (
                <li key={item.id} data-selected={selected}>
                  <div>
                    <b className="reconciliation-reference">
                      {item.reference || 'Missing reference'}
                    </b>
                    <small>
                      {reconciliationLabel(item.bankStatus ?? item.status)} ·{' '}
                      {formatDate(item.receivedAt)} · Account ending{' '}
                      {item.ibanLastFour}
                    </small>
                    {item.reviewReason && <small>{item.reviewReason}</small>}
                  </div>
                  <div className="reconciliation-row-actions">
                    <strong>{formatMoney(item.amount, item.currency)}</strong>
                    {elevated && Boolean(eligible) && (
                      <button
                        type="button"
                        className="button"
                        aria-pressed={selected}
                        aria-label={`Select bank transaction ${item.externalId}`}
                        onClick={() =>
                          setTransaction(selected ? undefined : item)
                        }
                      >
                        {selected ? (
                          <>
                            <Check size={14} />
                            Selected
                          </>
                        ) : (
                          'Select'
                        )}
                      </button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
          <ReconciliationPages
            label="bank credits"
            page={transactionFilter.page}
            hasNext={data.next?.transactions ?? data.hasNext}
            onPage={(page) =>
              onTransactionFilter({ ...transactionFilter, page })
            }
          />
        </section>
      </div>
      {verify && <StepUp action={verify} onClose={() => setVerify(null)} />}
    </>
  )
}
