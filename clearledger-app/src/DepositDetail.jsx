import React, { useEffect, useRef, useState } from 'react'
import {
  Banknote, Building2, Check, ChevronDown, ChevronLeft, ChevronRight, Clock3,
  FileText, History, ShieldAlert, X,
} from 'lucide-react'
import {
  accounts, allowedActions, formatDate, formatMoney, formatTime, states,
} from './deposits'

export function Status({ state }) {
  const { icon: Icon, label } = states[state]
  return <span className={`status status-${state}`}><Icon size={14} />{label}</span>
}

function Field({ label, children }) {
  return <div className="field"><dt>{label}</dt><dd>{children}</dd></div>
}

function Timeline({ events }) {
  return <ol className="timeline">{events.map((event, index) => (
    <li key={`${event.at}-${index}`}>
      <span className="timeline-icon"><History size={14} /></span>
      <div><strong>{event.text}</strong><small>{event.actor} · {formatDate(event.at)} at {formatTime(event.at)}</small>
        {event.detail && <p>{event.detail}</p>}
      </div>
    </li>
  ))}</ol>
}

function DecisionForm({ action, onCancel, onSubmit }) {
  const [reason, setReason] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  return (
    <form className="decision" onSubmit={event => {
      event.preventDefault()
      if (!reason.trim()) return setError('Enter a reason to continue.')
      if (action.verify && code !== '481206') return setError('Enter the displayed demo code.')
      onSubmit(action.id, reason, code)
    }}>
      <strong>{action.label}</strong>
      <label>{action.reason}<textarea required autoFocus maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /></label>
      {action.verify && <label>Fresh verification · Demo code <b>481206</b>
        <input required inputMode="numeric" autoComplete="off" maxLength={6} value={code} onChange={event => setCode(event.target.value)} />
      </label>}
      {error && <p role="alert" className="error">{error}</p>}
      <div className="button-row">
        <button type="button" className="button" onClick={onCancel}>Cancel</button>
        <button className={`button ${action.danger ? 'danger-button' : 'primary'}`}>Submit decision</button>
      </div>
    </form>
  )
}

function Proof({ deposit, currency }) {
  if (!deposit.proof) return <p className="muted">No proof submitted.</p>
  const { amount, filename, outcome, reason } = deposit.proof
  return <>
    <details className="receipt">
      <summary><span className="file-icon"><FileText size={16} /></span><span>{filename}<small>Sample transfer receipt</small></span><ChevronDown size={16} /></summary>
      <dl className="receipt-fields">
        <Field label="Amount">{formatMoney(amount, currency)}</Field>
        <Field label="Destination">{accounts[deposit.account].name}</Field>
        <Field label="Transfer reference">{outcome === 'Inconclusive' ? deposit.reference.replace(/..$/, '••') : deposit.reference}</Field>
      </dl>
    </details>
    <div className="assessment">
      <div><strong>AI assessment</strong> <span className={`assessment-tag assessment-${outcome.toLowerCase()}`}>{outcome}</span></div>
      <p>{reason}</p>
    </div>
  </>
}

export function DepositDetail({ deposit, role, onClose, onAction, previous, next }) {
  const dialog = useRef(null)
  const closeButton = useRef(null)
  const [action, setAction] = useState(null)

  useEffect(() => {
    const node = dialog.current
    const opener = document.activeElement
    node.showModal()
    closeButton.current.focus()
    return () => {
      node.close()
      opener?.focus()
    }
  }, [])

  const [tab, setTab] = useState('details')
  const account = accounts[deposit.account]
  const actions = allowedActions(deposit, role)
  const difference = deposit.received === undefined ? null : deposit.received - deposit.amount
  const exception = deposit.review === 'exception'

  return <dialog
    ref={dialog} className="drawer" aria-labelledby="drawer-title"
    onCancel={event => { event.preventDefault(); onClose() }}
    onClick={event => { if (event.target === event.currentTarget) onClose() }}
  >
    <div className="drawer-inner">
      <header className="drawer-header">
        <div className="drawer-toolbar">
          <span>Deposit details</span>
          <div className="drawer-navigation">
            <button className="icon-button" aria-label="Previous deposit" disabled={!previous} onClick={() => { setAction(null); previous() }}><ChevronLeft size={18} /></button>
            <button className="icon-button" aria-label="Next deposit" disabled={!next} onClick={() => { setAction(null); next() }}><ChevronRight size={18} /></button>
            <button ref={closeButton} className="icon-button" aria-label="Close details" onClick={onClose}><X size={20} /></button>
          </div>
        </div>
        <div className="drawer-title"><h2 id="drawer-title">{deposit.id}</h2><Status state={deposit.state} /></div>
        <p className="drawer-customer">{deposit.customer} <span>·</span> {deposit.order}</p>
        {actions.length > 0 && <div className="drawer-actions">
          {actions.map((item, index) => <button key={item.id} className={`button ${index === 0 ? 'primary' : ''} ${item.danger ? 'danger-text' : ''}`}
            aria-pressed={action?.id === item.id} onClick={() => setAction(item)}>
            {item.verify && <ShieldAlert size={15} />}{item.label}
          </button>)}
        </div>}
        <div className="drawer-tabs" aria-label="Deposit sections">
          <button aria-pressed={tab === 'details'} onClick={() => setTab('details')}>Overview</button>
          <button aria-pressed={tab === 'activity'} onClick={() => setTab('activity')}>Activity <span>{deposit.events.length}</span></button>
        </div>
      </header>
      <div className="drawer-scroll" key={deposit.id}>
        {action && <DecisionForm key={action.id} action={action} onCancel={() => setAction(null)} onSubmit={(id, reason, code) => {
          onAction(id, reason, code)
          setAction(null)
        }} />}
        {tab === 'activity' ? <section className="detail-section"><h3><History size={18} /> Activity history</h3><Timeline events={deposit.events} /></section> : <>
          <section className="detail-section detail-amount">
            <div><span>Expected amount</span><strong>{formatMoney(deposit.amount, account.currency)} <small>{account.currency}</small></strong></div>
            <p>{states[deposit.state].description}</p>
          </section>
          <section className="detail-section">
            <h3><Building2 size={18} /> Transfer instructions</h3>
            <dl className="detail-grid">
              <Field label="Receiving account">{account.name}</Field><Field label="Payment reference"><code>{deposit.reference}</code></Field>
              <Field label="IBAN">{account.iban}</Field><Field label="BIC / SWIFT">{account.bic}</Field>
              <Field label="Created">{formatDate(deposit.createdAt)} · {formatTime(deposit.createdAt)}</Field>
              <Field label="Account currency">{account.currency}</Field>
            </dl>
          </section>
          <section className="detail-section">
            <h3><FileText size={18} /> Payment proof</h3>
            <Proof deposit={deposit} currency={account.currency} />
          </section>
          <section className="detail-section">
            <h3><Banknote size={18} /> Bank reconciliation</h3>
            {difference === null ? <p className="reconciliation-note">
              {exception ? <Check size={16} /> : <Clock3 size={16} />}
              {exception ? 'Manually confirmed by an authorized reviewer. No bank receipt linked.' : 'No bank receipt linked.'}
            </p> : <>
              <dl className="detail-grid">
                <Field label="Bank amount received">{formatMoney(deposit.received, account.currency)}</Field>
                <Field label="Difference">{formatMoney(difference, account.currency)}</Field>
              </dl>
              <p className="reconciliation-note">
                {difference === 0 || exception ? <Check size={16} /> : <ShieldAlert size={16} />}
                {exception ? 'Amount exception approved.' : difference === 0 ? 'Matched incoming transaction.' : `${difference < 0 ? 'Underpayment' : 'Overpayment'} requires supervisor review.`}
              </p>
            </>}
          </section>
          <button className="drawer-activity-link" onClick={() => { setTab('activity'); dialog.current.querySelector('.drawer-scroll').scrollTop = 0 }}>View activity history</button>
        </>}
      </div>
    </div>
  </dialog>
}
