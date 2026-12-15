import {
  reconciliationLabel,
  ReconciliationFindings,
} from './ReconciliationFindings'
import { Check, ChevronLeft, ChevronRight, Copy, X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { AiSupportLink } from '../ai-governance/AiUsage'
import {
  api,
  message,
  post,
  type DepositSensitive,
} from '../user-management/api'
import { useSession } from '../user-management/session'
import { StepUp, type VerifiedAction } from '../user-management/StepUp'
import {
  decisionSchema,
  detailSchema,
  leaseSchema,
  type DepositDetailData,
  type DepositState,
} from './deposit-schema'
import { useDepositUpdates } from './deposit-store'
import { formatDate, formatMoney, formatTime, states } from './deposits'

export function Status({ state }: { state: DepositState }) {
  const { icon: Icon, label } = states[state]
  return (
    <span className={`status status-${state}`}>
      <Icon size={15} />
      {label}
    </span>
  )
}

const ordinary = {
  'pre-confirm': 'Pre-confirm proof',
  reject: 'Reject deposit',
  fail: 'Mark failed',
  'follow-up': 'Record follow-up',
} as const
type Ordinary = keyof typeof ordinary
const dispositions = {
  'shortfall-accepted': 'Accept shortfall',
  'excess-retained': 'Excess accepted by merchant',
  'refund-handled-externally': 'Refund handled externally',
  'late-receipt-logged': 'Log late receipt',
  'mismatch-dismissed': 'Dismiss mismatch',
} as const
type Disposition = keyof typeof dispositions
type Action = (
  | { action: Ordinary | 'manual-confirm'; title: string }
  | {
      action:
        | 'reconcile-transaction'
        | 'reverse-reconciliation'
        | 'record-late-payment'
      receiptId: string
      evidenceRevision: number
      title: string
    }
  | {
      action: 'resolve-receipt'
      receiptId: string
      disposition: Disposition
      title: string
    }
) & { version: number }

function Field({
  title,
  value,
  onCopy,
  copied,
}: {
  title: string
  value: string
  onCopy?: (title: string, value: string) => void
  copied?: boolean
}) {
  return (
    <div className="field">
      <dt>{title}</dt>
      <dd className={onCopy ? 'copy-field-value' : undefined}>
        <span>{value}</span>
        {onCopy && (
          <button
            className="copy-button"
            type="button"
            aria-label={`Copy ${title}`}
            onClick={() => onCopy(title, value)}
          >
            {copied ? (
              <Check size={15} aria-hidden="true" />
            ) : (
              <Copy size={15} aria-hidden="true" />
            )}
          </button>
        )}
      </dd>
      {copied && (
        <small className="copy-feedback" aria-hidden="true">
          Copied
        </small>
      )}
    </div>
  )
}

export function DepositDetail({
  id,
  onClose,
  previous,
  next,
}: {
  id: string
  onClose: () => void
  previous?: () => void
  next?: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const leaseRef = useRef('')
  const [view, setView] = useState<DepositDetailData>()
  const [lease, setLease] = useState('')
  const [tab, setTab] = useState('Details')
  const [reasonForTakeover, setReasonForTakeover] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState('')
  const [action, setAction] = useState<Action | null>(null)
  const [verify, setVerify] = useState<VerifiedAction | null>(null)
  const copyTimer = useRef<number | null>(null)
  const { change, invalidate } = useDepositUpdates()
  const role = useSession((state) => state.user?.role)
  const isDemo = useSession((state) => state.user?.isDemo ?? false)
  const elevated = role === 'supervisor' || role === 'admin'
  const endpoint = `operations/deposits/${id}`

  useEffect(
    () => () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
    },
    [],
  )

  async function copyField(title: string, value: string) {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(title)
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopied(''), 1800)
    } catch {
      setError(`Could not copy ${title.toLowerCase()}.`)
    }
  }

  useEffect(() => {
    const node = dialog.current
    const opener = document.activeElement
    node?.showModal()
    closeButton.current?.focus()
    return () => {
      node?.close()
      if (opener instanceof HTMLElement) opener.focus()
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    api(endpoint, { schema: detailSchema, signal: controller.signal })
      .then((detail) => {
        setView(detail)
        if (!detail.lease?.mine) {
          leaseRef.current = ''
          setLease('')
        }
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(message(failure))
      })
    return () => controller.abort()
  }, [change, endpoint])

  useEffect(() => {
    if (!lease) return
    const heartbeat = window.setInterval(() => {
      post(
        `${endpoint}/lease`,
        { action: 'renew', token: lease },
        leaseSchema,
      ).catch((failure) => {
        if (leaseRef.current !== lease) return
        leaseRef.current = ''
        setLease('')
        setError(message(failure))
        invalidate()
      })
    }, 60_000)
    return () => window.clearInterval(heartbeat)
  }, [endpoint, lease, invalidate])

  useEffect(
    () => () => {
      const token = leaseRef.current
      leaseRef.current = ''
      if (token)
        void post(`${endpoint}/lease`, { action: 'release', token }).catch(
          () => undefined,
        )
    },
    [endpoint],
  )

  async function run(operation: () => Promise<void>) {
    setError('')
    setBusy(true)
    try {
      await operation()
    } catch (failure) {
      setError(message(failure))
      invalidate()
    } finally {
      setBusy(false)
    }
  }

  async function takeLease() {
    const takeover =
      view?.lease && !view.lease.mine
        ? decisionSchema.safeParse(reasonForTakeover)
        : undefined
    if (takeover && !takeover.success) {
      setError('Enter a takeover reason between 3 and 500 characters.')
      return
    }
    const result = await post(
      `${endpoint}/lease`,
      { action: 'take', takeoverReason: takeover?.data },
      leaseSchema,
    )
    leaseRef.current = result.token
    setLease(result.token)
    invalidate()
  }

  async function release() {
    await post(`${endpoint}/lease`, { action: 'release', token: lease })
    leaseRef.current = ''
    setLease('')
    setAction(null)
    invalidate()
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!action || !view) return
    const reason = decisionSchema.safeParse(
      new FormData(event.currentTarget).get('reason'),
    )
    if (!reason.success) {
      setError('Enter a reason between 3 and 500 characters.')
      return
    }
    const base = {
      depositId: id,
      version: action.version,
      reason: reason.data,
    }
    if ('evidenceRevision' in action) {
      const fields = {
        ...base,
        receiptId: action.receiptId,
        evidenceRevision: action.evidenceRevision,
      }
      const sensitive: DepositSensitive =
        action.action === 'record-late-payment'
          ? {
              ...fields,
              action: action.action,
              disposition: 'other-external-resolution',
            }
          : { ...fields, action: action.action }
      setVerify({
        title: action.title,
        operation: { kind: 'deposit-sensitive', change: sensitive },
        execute: async (grant) => {
          await post('operations/deposit-changes', { change: sensitive, grant })
          invalidate()
          setAction(null)
        },
      })
      return
    }
    if (
      action.action === 'manual-confirm' ||
      action.action === 'resolve-receipt'
    ) {
      const sensitive: DepositSensitive =
        'receiptId' in action
          ? {
              action: action.action,
              ...base,
              receiptId: action.receiptId,
              disposition: action.disposition,
            }
          : { action: 'manual-confirm', ...base }
      setVerify({
        title: action.title,
        operation: { kind: 'deposit-sensitive', change: sensitive },
        execute: async (grant) => {
          await post('operations/deposit-changes', {
            change: sensitive,
            grant,
            lease: lease || undefined,
          })
          invalidate()
          setAction(null)
        },
      })
      return
    }
    void run(async () => {
      await post(`${endpoint}/decisions`, {
        decision: {
          action: action.action,
          reason: reason.data,
          version: base.version,
        },
        lease,
      })
      setAction(null)
      invalidate()
    })
  }

  const deposit = view?.deposit
  const open =
    deposit && ['created', 'pre-confirmed', 'to-claim'].includes(deposit.state)
  const actions: Ordinary[] = []
  if (deposit?.state === 'created') {
    if (
      view?.proofs.some(({ status }) =>
        ['clean', 'assessed', 'assessment-error'].includes(status),
      )
    )
      actions.push('pre-confirm')
    actions.push('reject', 'fail')
  }
  if (deposit?.state === 'to-claim') actions.push('follow-up', 'fail')

  return (
    <dialog
      ref={dialog}
      className="drawer"
      aria-labelledby="drawer-title"
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="drawer-inner">
        <header className="drawer-header">
          <div className="drawer-toolbar">
            <span>Deposit details</span>
            <div className="drawer-navigation">
              <button
                className="icon-button"
                aria-label="Previous deposit"
                disabled={!previous}
                onClick={previous}
              >
                <ChevronLeft size={18} />
              </button>
              <button
                className="icon-button"
                aria-label="Next deposit"
                disabled={!next}
                onClick={next}
              >
                <ChevronRight size={18} />
              </button>
              <button
                ref={closeButton}
                className="icon-button"
                aria-label="Close details"
                onClick={onClose}
              >
                <X size={20} />
              </button>
            </div>
          </div>
          <div className="drawer-title">
            <h2 id="drawer-title">
              {deposit?.instructions.reference ?? 'Deposit'}
            </h2>
            {deposit && <Status state={deposit.state} />}
          </div>
          {open && (
            <div className="drawer-actions">
              {lease ? (
                <>
                  {actions.map((item) => (
                    <button
                      className="button"
                      key={item}
                      onClick={() => {
                        setError('')
                        setAction({
                          action: item,
                          title: ordinary[item],
                          version: deposit.version,
                        })
                      }}
                    >
                      {ordinary[item]}
                    </button>
                  ))}
                  {elevated && (
                    <button
                      className="button primary"
                      onClick={() =>
                        setAction({
                          action: 'manual-confirm',
                          version: deposit.version,
                          title: 'Confirm by supervisor exception',
                        })
                      }
                    >
                      Manual confirmation
                    </button>
                  )}
                  <button
                    className="text-button"
                    disabled={busy}
                    onClick={() => void run(release)}
                  >
                    Release review
                  </button>
                </>
              ) : (
                <>
                  {view?.lease && !view.lease.mine && (
                    <span>Review held by {view.lease.owner}</span>
                  )}
                  {view?.lease && !view.lease.mine && elevated && (
                    <input
                      aria-label="Takeover reason"
                      maxLength={500}
                      value={reasonForTakeover}
                      onChange={(event) =>
                        setReasonForTakeover(event.target.value)
                      }
                    />
                  )}
                  {(!view?.lease || view.lease.mine || elevated) && (
                    <button
                      className="button primary"
                      disabled={busy}
                      onClick={() => void run(takeLease)}
                    >
                      {view?.lease && !view.lease.mine
                        ? 'Take over review'
                        : 'Start review'}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
          <div className="drawer-tabs" aria-label="Deposit sections">
            {['Details', 'Activity'].map((label) => (
              <button
                key={label}
                className={label === tab ? 'active' : ''}
                aria-pressed={label === tab}
                onClick={() => setTab(label)}
              >
                {label}
              </button>
            ))}
          </div>
        </header>
        <div className="drawer-scroll">
          {error && (
            <p className="error detail-section" role="alert">
              {error}
            </p>
          )}
          {action && (
            <form
              className="decision identity-form"
              key={action.title}
              onSubmit={submit}
            >
              <h3>{action.title}</h3>
              <label>
                Decision reason
                <textarea
                  name="reason"
                  minLength={3}
                  maxLength={500}
                  required
                />
              </label>
              <div className="button-row">
                <button
                  type="button"
                  className="button"
                  onClick={() => setAction(null)}
                >
                  Cancel
                </button>
                <button className="button primary" disabled={busy}>
                  Submit decision
                </button>
              </div>
            </form>
          )}
          {!view || !deposit ? (
            !error && <p role="status">Loading deposit…</p>
          ) : tab === 'Activity' ? (
            <section className="detail-section">
              <h3>Activity</h3>
              <ol className="timeline">
                {view.events.map((event, index) => (
                  <li key={index}>
                    <div>
                      <strong>{event.action.replaceAll('-', ' ')}</strong>
                      <p>{event.detail}</p>
                      <small>
                        {event.actor} · {formatDate(event.createdAt)}{' '}
                        {formatTime(event.createdAt)}
                      </small>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          ) : (
            <>
              <section className="detail-section detail-amount">
                <h3>Expected amount</h3>
                <strong>{formatMoney(deposit.amount, deposit.currency)}</strong>
                {deposit.state === 'pre-confirmed' && (
                  <p>Provisionally accepted · awaiting bank receipt</p>
                )}
                {deposit.reconciliationStatus && (
                  <p>
                    Bank reconciliation ·{' '}
                    {reconciliationLabel(deposit.reconciliationStatus)}
                  </p>
                )}
                {deposit.confirmationKind && (
                  <p>Confirmation · {deposit.confirmationKind}</p>
                )}
                {deposit.claimDueAt && (
                  <p>
                    Claim eligibility · {formatDate(deposit.claimDueAt)}{' '}
                    {formatTime(deposit.claimDueAt)}
                  </p>
                )}
                {deposit.failureReason && <p>{deposit.failureReason}</p>}
              </section>
              <section className="detail-section">
                <h3>Original payment instructions</h3>
                <dl className="detail-grid">
                  <Field
                    title="Deposit ID"
                    value={deposit.id}
                    onCopy={copyField}
                    copied={copied === 'Deposit ID'}
                  />
                  <Field
                    title="Transfer reference"
                    value={deposit.instructions.reference}
                    onCopy={copyField}
                    copied={copied === 'Transfer reference'}
                  />
                  <Field title="IBAN" value={deposit.instructions.iban} />
                  <Field title="BIC / SWIFT" value={deposit.instructions.bic} />
                  <Field
                    title="Receiving account currency"
                    value={deposit.instructions.accountCurrency}
                  />
                  <Field
                    title="Trust supplied"
                    value={deposit.trust ?? 'Unspecified'}
                  />
                  {deposit.replacesDepositId && (
                    <Field
                      title="Replaces deposit"
                      value={deposit.replacesDepositId}
                    />
                  )}
                </dl>
                <p className="sr-only" role="status" aria-live="polite">
                  {copied ? `${copied} copied to clipboard` : ''}
                </p>
              </section>
              <section className="detail-section">
                <h3>Payment proofs</h3>
                {!view.proofs.length && <p>No proof submitted.</p>}
                {view.proofs.map((proof) => (
                  <div key={proof.id} className="assessment">
                    <strong>
                      {proof.aiBlockReason
                        ? 'AI proof assessment paused'
                        : (proof.outcome ?? proof.status)}
                    </strong>
                    <p>{proof.assessment}</p>
                    {proof.aiBlockReason && <AiSupportLink />}
                    <small>
                      {formatDate(proof.createdAt)}{' '}
                      {formatTime(proof.createdAt)}
                    </small>
                    {['clean', 'assessed', 'assessment-error'].includes(
                      proof.status,
                    ) && (
                      <p>
                        <a
                          className="text-button"
                          href={`/api/${endpoint}/proofs/${proof.id}/download${isDemo ? '?demo=1' : ''}`}
                        >
                          Download proof
                        </a>
                      </p>
                    )}
                    {['scan-error', 'assessment-error'].includes(
                      proof.status,
                    ) && (
                      <button
                        className="button"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await post(
                              `${endpoint}/proofs/${proof.id}/retry`,
                              {},
                            )
                            invalidate()
                          })
                        }
                      >
                        Retry proof processing
                      </button>
                    )}
                  </div>
                ))}
              </section>
              {view.reconciliation && (
                <ReconciliationFindings
                  key={view.reconciliation.id}
                  id={view.reconciliation.id}
                  initial={view.reconciliation}
                />
              )}
              <section className="detail-section">
                <h3>Bank receipts</h3>
                {!view.receipts.length && <p>No incoming receipt matched.</p>}
                {view.receipts.map((receipt) => {
                  const options: Disposition[] =
                    receipt.status === 'shortfall' && lease
                      ? ['shortfall-accepted']
                      : receipt.status === 'overpayment' && lease
                        ? ['excess-retained', 'refund-handled-externally']
                        : receipt.status === 'late'
                          ? ['late-receipt-logged']
                          : receipt.status === 'mismatch'
                            ? ['mismatch-dismissed']
                            : []
                  const revision = receipt.evidenceRevision
                  const allocated = receipt.allocatedDepositId === deposit.id
                  const closed =
                    deposit.state === 'failed' || deposit.state === 'rejected'
                  const operation = allocated
                    ? ({
                        action: 'reverse-reconciliation',
                        title: 'Reverse reconciliation',
                      } as const)
                    : receipt.bankStatus === 'booked' &&
                        receipt.status !== 'resolved' &&
                        !receipt.allocatedDepositId
                      ? closed && receipt.status === 'late'
                        ? ({
                            action: 'record-late-payment',
                            title: 'Record late-payment disposition',
                          } as const)
                        : !closed &&
                            receipt.reliableIdentity &&
                            !receipt.reviewReason
                          ? ({
                              action: 'reconcile-transaction',
                              title: 'Reconcile with this transaction',
                            } as const)
                          : null
                      : null
                  return (
                    <div className="assessment" key={receipt.id}>
                      <strong>{receipt.externalId}</strong>
                      <p>
                        {formatMoney(receipt.amount, receipt.currency)} ·{' '}
                        {receipt.bankStatus && receipt.bankStatus !== 'booked'
                          ? receipt.bankStatus
                          : receipt.status}
                      </p>
                      {receipt.reviewReason && <p>{receipt.reviewReason}</p>}
                      {elevated && !isDemo && revision && operation && (
                        <button
                          className="button"
                          type="button"
                          onClick={() =>
                            setAction({
                              ...operation,
                              version: deposit.version,
                              receiptId: receipt.id,
                              evidenceRevision: revision,
                            })
                          }
                        >
                          {operation.title}
                        </button>
                      )}
                      {elevated &&
                        options.map((disposition) => (
                          <button
                            className="button"
                            key={disposition}
                            onClick={() =>
                              setAction({
                                action: 'resolve-receipt',
                                version: deposit.version,
                                receiptId: receipt.id,
                                disposition,
                                title: dispositions[disposition],
                              })
                            }
                          >
                            {dispositions[disposition]}
                          </button>
                        ))}
                    </div>
                  )
                })}
              </section>
            </>
          )}
        </div>
      </div>
      {verify && <StepUp action={verify} onClose={() => setVerify(null)} />}
    </dialog>
  )
}
