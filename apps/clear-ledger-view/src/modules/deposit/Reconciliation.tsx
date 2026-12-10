import { ReconciliationCases } from './ReconciliationCases'
import { StepUp, type VerifiedAction } from '../user-management/StepUp'
import { useEffect, useState, type FormEvent } from 'react'
import { z } from 'zod'
import { PageHeading } from '../../shared/PageHeading'
import { api, message, post } from '../user-management/api'
import { useSession } from '../user-management/session'
import { DepositDetail } from './DepositDetail'
import { currencies, decisionSchema, receiptsSchema } from './deposit-schema'
import { useDepositUpdates } from './deposit-store'
import { formatDate, formatMoney } from './deposits'
import { BankConnectionsOverview } from './BankConnectionsOverview'

const decimal = z.string().regex(/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/)
const receiptForm = z.object({
  externalId: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[A-Za-z0-9_.:/-]+$/),
  reference: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[A-Za-z0-9_.:/-]+$/),
  iban: z
    .string()
    .transform((value) => value.replace(/\s/g, '').toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/)),
  currency: z.enum(currencies),
  amount: decimal.refine((value) => Number(value) > 0),
  documentedFee: z.union([z.literal(''), decimal]),
  executedRate: z.union([
    z.literal(''),
    z
      .string()
      .regex(/^(0|[1-9]\d{0,5})(\.\d{1,8})?$/)
      .refine((value) => Number(value) > 0),
  ]),
  receivedAt: z.string().refine((value) => Number.isFinite(Date.parse(value))),
})

export function Reconciliation() {
  const role = useSession((state) => state.user?.role)
  const isDemo = useSession((state) => state.user?.isDemo ?? false)
  const { change, invalidate } = useDepositUpdates()
  const [data, setData] = useState<ReturnType<typeof receiptsSchema.parse>>()
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<string>()
  const [show, setShow] = useState(false)
  const [dismiss, setDismiss] = useState<string>()
  const [verify, setVerify] = useState<VerifiedAction | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    api('operations/receipts?page=' + page, {
      schema: receiptsSchema,
      signal: controller.signal,
    })
      .then(setData)
      .catch((failure) => {
        if (!controller.signal.aborted) setError(message(failure))
      })
    return () => controller.abort()
  }, [page, change])

  async function run(callback: () => Promise<unknown>) {
    setError('')
    setBusy(true)
    try {
      await callback()
      invalidate()
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const result = receiptForm.safeParse(
      Object.fromEntries(new FormData(event.currentTarget)),
    )
    if (!result.success) {
      setError(`Check ${result.error.issues[0]?.path.join(' ')}.`)
      return
    }
    const { receivedAt, documentedFee, executedRate, ...fields } = result.data
    void run(async () => {
      await post('operations/receipts', {
        ...fields,
        receivedAt: new Date(receivedAt).toISOString(),
        documentedFee: documentedFee || undefined,
        executedRate: executedRate || undefined,
      })
      setShow(false)
    })
  }

  function reviewDismissal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const reason = decisionSchema.safeParse(
      new FormData(event.currentTarget).get('reason'),
    )
    if (!dismiss || !reason.success) {
      setError('Enter a reason between 3 and 500 characters.')
      return
    }
    const change = {
      action: 'dismiss-unmatched',
      receiptId: dismiss,
      reason: reason.data,
    } as const
    setVerify({
      title: 'Record an unmatched transaction disposition',
      operation: { kind: 'deposit-sensitive', change },
      execute: async (grant) => {
        await post('operations/deposit-changes', { grant, change })
        setDismiss(undefined)
        invalidate()
      },
    })
  }

  return (
    <>
      <PageHeading
        title="Reconciliation"
        description="Review incoming bank receipts and transfer exceptions."
      >
        {role !== 'agent' && (data?.simulationEnabled || isDemo) && (
          <div className="demo-disabled-action">
            <button
              className="button primary"
              disabled={isDemo}
              title={isDemo ? 'Not available in demo' : undefined}
              onClick={() => setShow(!show)}
            >
              {show ? 'Close import' : 'Import simulated receipt'}
            </button>
            {isDemo && <small>Not available in demo</small>}
          </div>
        )}
      </PageHeading>
      <BankConnectionsOverview enabled={Boolean(role) && !isDemo} />
      <ReconciliationCases
        elevated={(role === 'admin' || role === 'supervisor') && !isDemo}
        openDeposit={setSelected}
        reviewTransaction={setDismiss}
      />
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {show && (
        <form
          className="table-panel identity-panel identity-form configuration-form"
          onSubmit={submit}
        >
          <label>
            Receipt ID
            <input name="externalId" required maxLength={100} />
          </label>
          <label>
            Transfer reference
            <input name="reference" required maxLength={100} />
          </label>
          <label>
            Receiving IBAN
            <input name="iban" required maxLength={80} />
          </label>
          <label>
            Received amount
            <input name="amount" inputMode="decimal" required />
          </label>
          <label>
            Currency
            <select name="currency">
              {currencies.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
          <label>
            Received at (local time)
            <input name="receivedAt" type="datetime-local" required />
          </label>
          <label>
            Documented bank fee
            <input name="documentedFee" inputMode="decimal" />
          </label>
          <label>
            Execution FX rate
            <input name="executedRate" inputMode="decimal" />
          </label>
          <button className="button primary" disabled={busy}>
            Queue receipt
          </button>
        </form>
      )}
      {dismiss && (
        <form
          className="table-panel identity-panel identity-form"
          onSubmit={reviewDismissal}
        >
          <label>
            Unmatched receipt review reason
            <textarea name="reason" required minLength={3} maxLength={500} />
          </label>
          <div className="configuration-actions">
            <button className="button primary">Review dismissal</button>
            <button
              className="button"
              type="button"
              onClick={() => setDismiss(undefined)}
            >
              Cancel dismissal
            </button>
          </div>
        </form>
      )}
      <section className="table-panel" aria-label="Bank receipts">
        <div className="table-scroll">
          <table className="deposit-table">
            <thead>
              <tr>
                <th>Receipt</th>
                <th>Transfer reference</th>
                <th>Received</th>
                <th>Status</th>
                <th>Review</th>
              </tr>
            </thead>
            <tbody>
              {data?.items.map((receipt) => (
                <tr key={receipt.id}>
                  <td>
                    {receipt.externalId}
                    <span className="cell-sub">
                      {formatDate(receipt.receivedAt)}
                    </span>
                  </td>
                  <td>
                    {receipt.reference}
                    <span className="cell-sub">
                      IBAN ending {receipt.ibanLastFour}
                    </span>
                  </td>
                  <td>{formatMoney(receipt.amount, receipt.currency)}</td>
                  <td>
                    {receipt.bankStatus && receipt.bankStatus !== 'booked'
                      ? receipt.bankStatus
                      : receipt.status}
                    {receipt.source && (
                      <span className="cell-sub">
                        {receipt.source === 'plaid-sandbox'
                          ? 'Plaid Sandbox'
                          : 'Simulator'}
                      </span>
                    )}
                    {receipt.reviewReason && <p>{receipt.reviewReason}</p>}
                  </td>
                  <td>
                    {receipt.candidateId && (
                      <button
                        className="button"
                        onClick={() =>
                          setSelected(receipt.candidateId ?? undefined)
                        }
                      >
                        Open deposit
                      </button>
                    )}
                    {role !== 'agent' &&
                      receipt.source !== 'plaid-sandbox' &&
                      ['unmatched', 'processing-error'].includes(
                        receipt.status,
                      ) && (
                        <button
                          className="button"
                          disabled={busy}
                          onClick={() =>
                            void run(() =>
                              post(
                                `operations/receipts/${receipt.id}/retry`,
                                {},
                              ),
                            )
                          }
                        >
                          Retry match
                        </button>
                      )}
                    {role !== 'agent' && receipt.status === 'unmatched' && (
                      <button
                        className="button"
                        onClick={() => setDismiss(receipt.id)}
                      >
                        Review unmatched receipt
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!data?.items.length && (
          <p className="identity-panel">
            {data ? 'No incoming receipts.' : 'Loading receipts…'}
          </p>
        )}
        <footer className="table-footer">
          <button
            className="button"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            Previous receipts
          </button>
          <button
            className="button"
            disabled={!data?.hasNext}
            onClick={() => setPage(page + 1)}
          >
            Next receipts
          </button>
        </footer>
      </section>
      {selected && (
        <DepositDetail
          key={selected}
          id={selected}
          onClose={() => setSelected(undefined)}
        />
      )}
      {verify && <StepUp action={verify} onClose={() => setVerify(null)} />}
    </>
  )
}
