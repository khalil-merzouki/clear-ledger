import {
  ArrowDownLeft,
  ArrowRight,
  Check,
  Copy,
  Landmark,
  Plus,
  RotateCw,
  SquareTerminal,
} from 'lucide-react'
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import { z } from 'zod'
import {
  accounts,
  createdAccount,
  creditResult,
  currencies,
  deposit,
  depositForm,
  profiles,
  today,
  transactionDraft,
  type Account,
  type Deposit,
  type DepositInput,
  type Profile,
  type SandboxAccounts,
  type TransactionDraft,
  type TransactionInput,
} from './contracts'

const errorResponse = z.object({ message: z.string() })
const emptyDeposit: DepositInput = {
  orderReference: '',
  customerReference: '',
  amount: '',
  currency: 'EUR',
}
const statusNames: Record<Account['status'], string> = {
  connected: 'Connected',
  disconnected: 'Disconnected',
  'reconnect-required': 'Reconnect required',
  'awaiting-consent': 'Connection pending',
}

function message(error: unknown) {
  return error instanceof Error
    ? error.message
    : 'Something went wrong. Try again.'
}

async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  {
    form,
    key,
    signal,
  }: { form?: object; key?: string; signal?: AbortSignal } = {},
) {
  const headers: Record<string, string> = {}
  if (form) headers['Content-Type'] = 'application/json'
  if (key) headers['Idempotency-Key'] = key
  const response = await fetch('/api' + path, {
    method: form ? 'POST' : 'GET',
    headers,
    body: form ? JSON.stringify(form) : undefined,
    signal,
  })
  const value: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const error = errorResponse.safeParse(value)
    throw new Error(
      error.success
        ? error.data.message
        : 'The demo app could not complete this request.',
    )
  }
  const parsed = schema.safeParse(value)
  if (!parsed.success)
    throw new Error('ClearLedger returned an unexpected response.')
  return parsed.data
}

function Field({
  label,
  error,
  children,
}: {
  label: string
  error?: string
  children: ReactNode
}) {
  const fieldId = label.toLowerCase().replace(/\s+/g, '-') + '-error'
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {error && (
        <span className="field-error" id={fieldId}>
          {error}
        </span>
      )}
    </label>
  )
}

function Notice({
  children,
  error = false,
}: {
  children: ReactNode
  error?: boolean
}) {
  return (
    <p
      className={error ? 'notice error' : 'notice'}
      role={error ? 'alert' : 'status'}
    >
      {children}
    </p>
  )
}

function CurrencySelect({
  value,
  onChange,
  disabled,
}: {
  value: DepositInput['currency']
  onChange: (value: string) => void
  disabled?: boolean
}) {
  return (
    <select
      value={value}
      onChange={(event) => onChange(event.target.value)}
      required
      disabled={disabled}
    >
      {currencies.map((currency) => (
        <option key={currency}>{currency}</option>
      ))}
    </select>
  )
}

function Status({ name, good }: { name: string; good?: boolean }) {
  return (
    <span className={good ? 'status good' : 'status'}>
      <span aria-hidden="true" />
      {name}
    </span>
  )
}

function DepositPanel({
  path,
  value,
  onCreated,
  onPrefill,
}: {
  path: string
  value: Deposit | null
  onCreated: (value: Deposit) => void
  onPrefill: (value: Deposit) => void
}) {
  const [form, setForm] = useState(emptyDeposit)
  const [errors, setErrors] = useState<
    Partial<Record<keyof DepositInput, string[]>>
  >({})
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const [copyStatus, setCopyStatus] = useState('')
  const submission = useRef<{ data: string; key: string } | null>(null)

  function update(field: keyof DepositInput, value: string) {
    setForm({ ...form, [field]: value })
    setErrors({ ...errors, [field]: undefined })
  }

  async function create(event: FormEvent) {
    event.preventDefault()
    setFailure('')
    const parsed = depositForm.safeParse(form)
    if (!parsed.success) {
      setErrors(z.flattenError(parsed.error).fieldErrors)
      return
    }
    const data = JSON.stringify(parsed.data)
    if (submission.current?.data !== data)
      submission.current = { data, key: crypto.randomUUID() }
    setBusy(true)
    try {
      onCreated(
        await request(path + '/deposits', deposit, {
          form: parsed.data,
          key: submission.current.key,
        }),
      )
      setCopyStatus('')
    } catch (error) {
      setFailure(message(error))
    } finally {
      setBusy(false)
    }
  }

  async function refresh() {
    if (!value) return
    setFailure('')
    setBusy(true)
    try {
      onCreated(await request(path + '/deposits/' + value.id, deposit))
    } catch (error) {
      setFailure(message(error))
    } finally {
      setBusy(false)
    }
  }

  async function copyReference(reference: string) {
    try {
      await navigator.clipboard.writeText(reference)
      setCopyStatus('Transfer reference copied.')
    } catch {
      setCopyStatus('Select and copy the transfer reference.')
    }
  }

  return (
    <section className="panel" aria-labelledby="deposit-title">
      <header className="panel-header">
        <span className="section-icon">
          <ArrowDownLeft size={21} />
        </span>
        <div>
          <h2 id="deposit-title">Create deposit</h2>
          <p>ClearLedger selects the receiving account by currency.</p>
        </div>
      </header>
      <form onSubmit={create} noValidate className="panel-body">
        <fieldset disabled={busy}>
          <div className="two-fields money-fields">
            <Field label="Deposit amount" error={errors.amount?.[0]}>
              <input
                inputMode="decimal"
                placeholder="125.00"
                required
                maxLength={13}
                value={form.amount}
                onChange={(event) => update('amount', event.target.value)}
                aria-invalid={Boolean(errors.amount)}
                aria-describedby={
                  errors.amount ? 'deposit-amount-error' : undefined
                }
              />
            </Field>
            <Field label="Deposit currency">
              <CurrencySelect
                value={form.currency}
                onChange={(next) => update('currency', next)}
              />
            </Field>
          </div>
          <Field label="Order reference" error={errors.orderReference?.[0]}>
            <input
              required
              maxLength={100}
              placeholder="order-123"
              value={form.orderReference}
              onChange={(event) => update('orderReference', event.target.value)}
              aria-invalid={Boolean(errors.orderReference)}
              aria-describedby={
                errors.orderReference ? 'order-reference-error' : undefined
              }
            />
          </Field>
          <Field
            label="Customer reference"
            error={errors.customerReference?.[0]}
          >
            <input
              required
              maxLength={100}
              placeholder="customer-123"
              value={form.customerReference}
              onChange={(event) =>
                update('customerReference', event.target.value)
              }
              aria-invalid={Boolean(errors.customerReference)}
              aria-describedby={
                errors.customerReference
                  ? 'customer-reference-error'
                  : undefined
              }
            />
          </Field>
          <button className="primary" type="submit">
            <Plus size={17} />
            Create deposit
          </button>
        </fieldset>
        {failure && <Notice error>{failure}</Notice>}
      </form>
      {value && (
        <div className="deposit-result" aria-live="polite">
          <div className="result-title">
            <strong>
              {value.amount} {value.currency}
            </strong>
            <Status
              good={value.state === 'confirmed'}
              name={
                value.state[0].toUpperCase() +
                value.state.slice(1).replace('-', ' ')
              }
            />
          </div>
          <dl>
            <div>
              <dt>Receiving account</dt>
              <dd>
                {value.instructions.label ?? value.instructions.accountCurrency}{' '}
                · •••• {value.instructions.iban.slice(-4)}
              </dd>
            </div>
            <div>
              <dt>Account currency</dt>
              <dd>{value.instructions.accountCurrency}</dd>
            </div>
            <div>
              <dt>Transfer reference</dt>
              <dd className="reference">
                <code>{value.instructions.reference}</code>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Copy transfer reference"
                  onClick={() =>
                    void copyReference(value.instructions.reference)
                  }
                >
                  <Copy size={15} />
                </button>
              </dd>
            </div>
          </dl>
          {copyStatus && (
            <p className="helper" role="status">
              {copyStatus}
            </p>
          )}
          <div className="actions">
            <button
              type="button"
              className="secondary"
              onClick={() => onPrefill(value)}
            >
              Prefill transaction
              <ArrowRight size={16} />
            </button>
            <button
              type="button"
              className="plain"
              disabled={busy}
              onClick={() => void refresh()}
            >
              <RotateCw size={15} />
              Refresh status
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

function TransactionForm({
  value,
  account,
  pending,
  onChange,
  onSubmit,
}: {
  value: TransactionDraft
  account?: Account
  pending: boolean
  onChange: (value: TransactionDraft) => void
  onSubmit: (value: TransactionInput) => Promise<void>
}) {
  const [validate, setValidate] = useState(false)
  const parsed = transactionDraft.safeParse(value)
  const errors: Partial<Record<keyof TransactionDraft, string[]>> =
    validate && !parsed.success ? z.flattenError(parsed.error).fieldErrors : {}
  function update(field: keyof TransactionDraft, next: string) {
    onChange({ ...value, [field]: next })
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    if (parsed.success) {
      void onSubmit(parsed.data)
    } else setValidate(true)
  }
  return (
    <form onSubmit={submit} noValidate aria-label="Add transaction">
      <fieldset disabled={pending}>
        <div className="two-fields money-fields">
          <Field label="Credit amount" error={errors.amount?.[0]}>
            <input
              required
              inputMode="decimal"
              maxLength={13}
              placeholder="125.00"
              value={value.amount}
              onChange={(event) => update('amount', event.target.value)}
              aria-invalid={Boolean(errors.amount)}
              aria-describedby={
                errors.amount ? 'credit-amount-error' : undefined
              }
            />
          </Field>
          <Field label="Transaction currency">
            <CurrencySelect
              value={value.currency}
              onChange={(next) => update('currency', next)}
            />
          </Field>
        </div>
        <div>
          <Field
            label="Transfer reference"
            error={errors.transferReference?.[0]}
          >
            <input
              maxLength={26}
              placeholder="CL…"
              value={value.transferReference}
              onChange={(event) =>
                update('transferReference', event.target.value)
              }
              aria-invalid={Boolean(errors.transferReference)}
              aria-describedby={
                errors.transferReference
                  ? 'transfer-reference-hint transfer-reference-error'
                  : 'transfer-reference-hint'
              }
            />
          </Field>
          <p className="helper" id="transfer-reference-hint">
            To reconcile a deposit, use the CL… reference from its payment
            instructions.
          </p>
        </div>
        <div className="two-fields transaction-fields">
          <Field label="Description" error={errors.description?.[0]}>
            <input
              maxLength={200}
              placeholder="Optional note about this credit"
              value={value.description}
              onChange={(event) => update('description', event.target.value)}
              aria-invalid={Boolean(errors.description)}
              aria-describedby={
                errors.description ? 'description-error' : undefined
              }
            />
          </Field>
          <Field label="Booking date" error={errors.date?.[0]}>
            <input
              required
              type="date"
              max={today()}
              value={value.date}
              onChange={(event) => update('date', event.target.value)}
              aria-invalid={Boolean(errors.date)}
              aria-describedby={errors.date ? 'booking-date-error' : undefined}
            />
          </Field>
        </div>
        <button className="primary" type="submit" disabled={!account}>
          <ArrowDownLeft size={17} />
          Post booked credit
        </button>
      </fieldset>
    </form>
  )
}

type Prefill = { accountId: string }

function SandboxPanel({
  path,
  merchant,
  form,
  setForm,
  prefill,
}: {
  path: string
  merchant: Profile
  form: TransactionDraft
  setForm: (value: TransactionDraft) => void
  prefill?: Prefill
}) {
  const [result, setResult] = useState<SandboxAccounts>()
  const [selection, setSelection] = useState<{
    id: string
    prefill?: Prefill
  }>()
  const [failure, setFailure] = useState('')
  const [feedback, setFeedback] = useState('')
  const [pending, setPending] = useState(false)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const controller = new AbortController()
    request(path + '/accounts', accounts, { signal: controller.signal })
      .then(setResult)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setFailure(message(error))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [path])

  const current = result?.receivingAccount
  const managed = result?.items.some(
    (account) =>
      account.accountId === current?.id && account.status !== 'disconnected',
  )
  const connected =
    result?.items.filter((account) => account.status === 'connected') ?? []
  const selected =
    selection?.prefill === prefill &&
    connected.find((account) => account.id === selection?.id)
  const target =
    selected ||
    (prefill
      ? connected.find((account) => account.accountId === prefill.accountId)
      : connected[0])

  async function refresh() {
    setLoading(true)
    setFailure('')
    try {
      setResult(await request(path + '/accounts', accounts))
    } catch (error) {
      setFailure(message(error))
    } finally {
      setLoading(false)
    }
  }

  async function create() {
    if (!current) return
    setPending(true)
    setFailure('')
    setFeedback('')
    try {
      const { id } = await request(path + '/accounts', createdAccount, {
        form: { accountId: current.id },
      })
      setSelection({ id, prefill })
      setFeedback('Sandbox account created and connected.')
      await refresh()
    } catch (error) {
      setFailure(message(error))
    } finally {
      setPending(false)
    }
  }

  async function post(value: TransactionInput) {
    if (!target) return
    setPending(true)
    setFailure('')
    setFeedback('')
    try {
      const posted = await request(
        path + '/accounts/' + target.id + '/transactions',
        creditResult,
        { form: value },
      )
      setFeedback(
        posted.syncRequested
          ? 'Credit posted. ClearLedger will sync the account shortly.'
          : 'Credit posted. The account connection ended before ClearLedger could request a sync.',
      )
    } catch (error) {
      setFailure(message(error))
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="panel" aria-labelledby="plaid-title">
      <header className="panel-header">
        <span className="section-icon">
          <Landmark size={21} />
        </span>
        <div>
          <h2 id="plaid-title">Plaid Sandbox</h2>
          <p>Create test accounts and post credits.</p>
        </div>
      </header>
      <div className="panel-body sandbox">
        <div className="account-heading">
          <h3>Sandbox accounts</h3>
          <button
            className="icon-button"
            type="button"
            aria-label="Refresh Sandbox accounts"
            disabled={loading || pending}
            onClick={() => void refresh()}
          >
            <RotateCw size={16} />
          </button>
        </div>
        {loading && !result && (
          <p className="helper" role="status">
            Loading accounts…
          </p>
        )}
        {result && !managed && (
          <div className="account-setup">
            <div>
              {current ? (
                <>
                  <strong>{current.label ?? 'EUR receiving account'}</strong>
                  <p>
                    {current.currency} · •••• {current.lastFour}
                  </p>
                </>
              ) : (
                <p>
                  Configure a synthetic Spanish EUR receiving account in
                  ClearLedger.
                </p>
              )}
            </div>
            {current &&
              (current.status === 'disconnected' ? (
                <button
                  className="secondary"
                  type="button"
                  disabled={pending || loading}
                  onClick={() => void create()}
                >
                  <Plus size={16} />
                  Create Sandbox account
                </button>
              ) : (
                <Status
                  good={current.status === 'connected'}
                  name={statusNames[current.status]}
                />
              ))}
          </div>
        )}
        {result && result.items.length === 0 && (
          <p className="helper">No accounts created through this app.</p>
        )}
        {result?.items.length ? (
          <ul className="account-list">
            {result.items.map((account) => (
              <li key={account.id}>
                <div>
                  <strong>{account.label ?? 'Sandbox checking'}</strong>
                  <p>
                    {merchant.name} · {account.currency} · ••••{' '}
                    {account.lastFour}
                  </p>
                </div>
                <Status
                  good={account.status === 'connected'}
                  name={statusNames[account.status]}
                />
              </li>
            ))}
          </ul>
        ) : null}
        {connected.length > 0 && (
          <div className="transaction-section">
            <h3>Add transaction</h3>
            <Field label="Sandbox account">
              <select
                value={target?.id ?? ''}
                onChange={(event) =>
                  setSelection({ id: event.target.value, prefill })
                }
                required
                disabled={pending}
              >
                {!target && (
                  <option value="" disabled>
                    Select a Sandbox account
                  </option>
                )}
                {connected.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.label ?? 'Sandbox checking'} · {account.currency} ·
                    •••• {account.lastFour}
                  </option>
                ))}
              </select>
            </Field>
            <TransactionForm
              value={form}
              account={target}
              pending={pending}
              onChange={setForm}
              onSubmit={post}
            />
          </div>
        )}
        {failure && <Notice error>{failure}</Notice>}
        {feedback && (
          <Notice>
            <Check size={16} />
            {feedback}
          </Notice>
        )}
      </div>
    </section>
  )
}

function Workspace({ merchant }: { merchant: Profile }) {
  const [created, setCreated] = useState<Deposit | null>(null)
  const [credit, setCredit] = useState<TransactionDraft>({
    amount: '',
    currency: 'EUR',
    description: '',
    transferReference: '',
    date: today(),
  })
  const [prefilledAccount, setPrefilledAccount] = useState<Prefill>()
  const path = '/profiles/' + merchant.id

  function prefill(value: Deposit) {
    setCredit({
      amount: value.amount,
      currency: value.currency,
      description: '',
      transferReference: value.instructions.reference,
      date: today(),
    })
    setPrefilledAccount({ accountId: value.instructions.receivingAccountId })
    document.getElementById('plaid-title')?.scrollIntoView({ block: 'nearest' })
  }

  return (
    <div className="work-grid">
      <DepositPanel
        path={path}
        value={created}
        onCreated={setCreated}
        onPrefill={prefill}
      />
      <SandboxPanel
        path={path}
        merchant={merchant}
        form={credit}
        setForm={setCredit}
        prefill={prefilledAccount}
      />
    </div>
  )
}

export function App() {
  const [available, setAvailable] = useState<Profile[]>()
  const [selection, setSelection] = useState('')
  const [failure, setFailure] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    request('/profiles', profiles, { signal: controller.signal })
      .then(setAvailable)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setFailure(message(error))
      })
    return () => controller.abort()
  }, [])
  const merchant =
    available?.find((profile) => profile.id === selection) ?? available?.[0]

  return (
    <>
      <header className="top">
        <div className="shell top-inner">
          <span className="brand-icon">
            <SquareTerminal size={20} />
          </span>
          <span>
            ClearLedger <span className="brand-secondary">/ Demo</span>
          </span>
          <span className="environment">
            <span aria-hidden="true" />
            Local environment
          </span>
        </div>
      </header>
      <main className="shell">
        <div className="intro">
          <div>
            <h1>Testing workspace</h1>
            <p>Create deposits and test bank reconciliation.</p>
          </div>
          {merchant && (
            <Field label="Merchant">
              <select
                value={merchant.id}
                onChange={(event) => setSelection(event.target.value)}
                required
              >
                {available?.map((profile) => (
                  <option value={profile.id} key={profile.id}>
                    {profile.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
        {failure && <Notice error>{failure}</Notice>}
        {!available && !failure && <Notice>Loading merchants…</Notice>}
        {available?.length === 0 && (
          <Notice>
            Configure a merchant profile in <code>DEMO_MERCHANTS</code> to get
            started.
          </Notice>
        )}
        {merchant && <Workspace key={merchant.id} merchant={merchant} />}
      </main>
    </>
  )
}
