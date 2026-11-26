import { useEffect, useState, type FormEvent } from 'react'
import { z } from 'zod'
import {
  api,
  message,
  post,
  type DepositPolicy,
  type DepositScope,
  type DepositSensitive,
  type DepositTrust,
} from '../user-management/api'
import { StepUp, type VerifiedAction } from '../user-management/StepUp'
import { currencies } from '../deposit/deposit-schema'
import { formatDate } from '../deposit/deposits'

const currency = z.enum(currencies)
const trusts = ['low', 'medium', 'high', 'vip'] as const
const merchantScopes = [
  'deposit:create',
  'deposit:read',
  'proof:upload',
] as const
const scopes = z.enum([...merchantScopes, 'simulation:receipt'])
const settingsSchema = z.object({
  keys: z.array(
    z.object({
      id: z.uuid(),
      label: z.string(),
      scopes: z.array(scopes),
      createdAt: z.iso.datetime(),
      revokedAt: z.iso.datetime().nullable(),
    }),
  ),
  policy: z.object({
    timezone: z.string(),
    auto: z.partialRecord(
      currency,
      z.object({ maxMinor: z.int(), trust: z.array(z.enum(trusts)) }),
    ),
    fees: z.partialRecord(currency, z.int()),
    fx: z.array(z.object({ from: currency, to: currency })),
  }),
  simulationEnabled: z.boolean(),
})
const scopeLabels: Record<DepositScope, string> = {
  'deposit:create': 'Create deposits',
  'deposit:read': 'Read deposits',
  'proof:upload': 'Upload proofs',
  'simulation:receipt': 'Import simulated receipts',
}

function minor(value: FormDataEntryValue | null) {
  if (value === '') return undefined
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(value)
  )
    throw new Error('Enter a valid decimal amount.')
  const number = Math.round(Number(value) * 100)
  if (number < 1) throw new Error('Amounts must be positive.')
  return number
}

export function DepositIntegration() {
  const [settings, setSettings] =
    useState<ReturnType<typeof settingsSchema.parse>>()
  const [verify, setVerify] = useState<VerifiedAction | null>(null)
  const [secret, setSecret] = useState('')
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')
  const [policyOpen, setPolicyOpen] = useState(false)

  useEffect(() => {
    const abort = new AbortController()
    api('operations/deposit-policy', {
      schema: settingsSchema,
      signal: abort.signal,
    })
      .then(setSettings)
      .catch((failure) => {
        if (!abort.signal.aborted) setError(message(failure))
      })
    return () => abort.abort()
  }, [revision])

  function propose(title: string, change: DepositSensitive) {
    setError('')
    setSecret('')
    setVerify({
      title,
      operation: { kind: 'deposit-sensitive', change },
      execute: async (grant) => {
        const result = await post(
          'operations/deposit-changes',
          { change, grant },
          z.object({ secret: z.string().optional() }),
        )
        if (result.secret) setSecret(result.secret)
        setRevision((current) => current + 1)
      },
    })
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const label = z.string().trim().min(1).max(100).safeParse(data.get('label'))
    const chosen = z.array(scopes).min(1).safeParse(data.getAll('scope'))
    if (
      !label.success ||
      !chosen.success ||
      (chosen.data.includes('simulation:receipt') && chosen.data.length !== 1)
    ) {
      setError(
        'Enter a label and choose merchant scopes or the standalone simulation scope.',
      )
      return
    }
    propose(`Create the ${label.data} API key`, {
      action: 'create-key',
      label: label.data,
      scopes: chosen.data,
    })
  }

  function savePolicy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    try {
      const zone = String(data.get('timezone')).trim()
      new Intl.DateTimeFormat('en', { timeZone: zone })
      const policy: DepositPolicy = {
        timezone: zone,
        auto: {},
        fees: {},
        fx: [],
      }
      for (const currency of currencies) {
        const maxMinor = minor(data.get(`limit-${currency}`))
        const chosen = data.getAll(`trust-${currency}`) as DepositTrust[]
        if ((maxMinor && !chosen.length) || (!maxMinor && chosen.length))
          throw new Error(
            `Choose both an amount limit and eligible trust levels for ${currency}.`,
          )
        if (maxMinor) policy.auto[currency] = { maxMinor, trust: chosen }
        const fee = minor(data.get(`fee-${currency}`))
        if (fee) policy.fees[currency] = fee
        for (const target of currencies)
          if (currency !== target && data.has(`fx-${currency}-${target}`))
            policy.fx.push({ from: currency, to: target })
      }
      propose('Save proof and reconciliation policies', {
        action: 'set-policy',
        policy,
      })
    } catch (error) {
      setError(
        error instanceof RangeError
          ? 'Enter an IANA timezone.'
          : error instanceof Error
            ? error.message
            : 'Check policy inputs.',
      )
    }
  }

  return (
    <div className="configuration-workspace identity-panel">
      <section
        className="table-panel identity-panel configuration-panel"
        aria-label="Merchant API keys"
      >
        <h2>Merchant API keys</h2>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {settings && (
          <>
            <form className="identity-form" onSubmit={create}>
              <label>
                API key label
                <input name="label" required maxLength={100} />
              </label>
              <fieldset>
                <legend>Allowed operations</legend>
                <div className="configuration-actions">
                  {(settings.simulationEnabled
                    ? scopes.options
                    : merchantScopes
                  ).map((scope) => (
                    <label className="inline-check" key={scope}>
                      <input type="checkbox" name="scope" value={scope} />
                      {scopeLabels[scope]}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div>
                <button className="button primary">Review new API key</button>
              </div>
            </form>
            {secret && (
              <section className="assessment" aria-label="New API key">
                <p>Copy this secret now. It is shown once.</p>
                <code className="secret-value">{secret}</code>
                <div className="configuration-actions">
                  <button
                    className="button"
                    onClick={() =>
                      void navigator.clipboard
                        .writeText(secret)
                        .catch(() =>
                          setError('Select the secret and copy it manually.'),
                        )
                    }
                  >
                    Copy secret
                  </button>
                  <button className="button" onClick={() => setSecret('')}>
                    Hide secret
                  </button>
                </div>
              </section>
            )}
            <ul className="configuration-list">
              {settings.keys.map((key) => (
                <li key={key.id} className="configuration-item">
                  <div>
                    <strong>{key.label}</strong> ·{' '}
                    {key.revokedAt ? 'Revoked' : 'Active'}
                    <p>
                      {key.scopes.map((scope) => scopeLabels[scope]).join(', ')}{' '}
                      · {formatDate(key.createdAt)}
                    </p>
                  </div>
                  {!key.revokedAt && (
                    <div className="configuration-actions">
                      <button
                        className="button"
                        onClick={() =>
                          propose(
                            `Rotate ${key.label} and revoke its old secret`,
                            { action: 'rotate-key', keyId: key.id },
                          )
                        }
                      >
                        Rotate key
                      </button>
                      <button
                        className="button"
                        onClick={() =>
                          propose(`Revoke ${key.label}`, {
                            action: 'revoke-key',
                            keyId: key.id,
                          })
                        }
                      >
                        Revoke key
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      {settings && (
        <section
          className="table-panel identity-panel configuration-panel"
          aria-label="Deposit policies"
        >
          <div className="configuration-section-heading">
            <h2>Deposit policies</h2>
            <button
              className="button"
              onClick={() => setPolicyOpen(!policyOpen)}
            >
              {policyOpen ? 'Close policy editor' : 'Edit deposit policies'}
            </button>
          </div>
          {policyOpen && (
            <form
              key={revision}
              className="identity-form"
              onSubmit={savePolicy}
            >
              <label>
                Claim timezone
                <input
                  name="timezone"
                  defaultValue={settings.policy.timezone}
                  required
                  maxLength={100}
                />
              </label>
              {currencies.map((currency) => (
                <fieldset key={currency}>
                  <legend>{currency}</legend>
                  <div className="configuration-form">
                    <label>
                      Automatic pre-confirmation limit
                      <input
                        name={`limit-${currency}`}
                        inputMode="decimal"
                        defaultValue={
                          settings.policy.auto[currency]
                            ? (
                                settings.policy.auto[currency].maxMinor / 100
                              ).toFixed(2)
                            : ''
                        }
                      />
                    </label>
                    <label>
                      Documented fee tolerance
                      <input
                        name={`fee-${currency}`}
                        inputMode="decimal"
                        defaultValue={
                          settings.policy.fees[currency]
                            ? (settings.policy.fees[currency] / 100).toFixed(2)
                            : ''
                        }
                      />
                    </label>
                  </div>
                  <div className="configuration-actions">
                    {trusts.map((level) => (
                      <label key={level} className="inline-check">
                        <input
                          type="checkbox"
                          name={`trust-${currency}`}
                          value={level}
                          defaultChecked={settings.policy.auto[
                            currency
                          ]?.trust.includes(level)}
                        />
                        {level} trust
                      </label>
                    ))}
                  </div>
                  <div className="configuration-actions">
                    {currencies
                      .filter((target) => target !== currency)
                      .map((target) => (
                        <label key={target} className="inline-check">
                          <input
                            type="checkbox"
                            name={`fx-${currency}-${target}`}
                            defaultChecked={settings.policy.fx.some(
                              (pair) =>
                                pair.from === currency && pair.to === target,
                            )}
                          />
                          Convert {currency} to {target}
                        </label>
                      ))}
                  </div>
                </fieldset>
              ))}
              <div>
                <button className="button primary">
                  Review policy changes
                </button>
              </div>
            </form>
          )}
        </section>
      )}
      {verify && <StepUp action={verify} onClose={() => setVerify(null)} />}
    </div>
  )
}
