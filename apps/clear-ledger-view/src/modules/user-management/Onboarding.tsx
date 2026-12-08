import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { Eye, EyeOff } from 'lucide-react'
import { z } from 'zod'
import { accountFields, type Currency } from '../merchant-configuration/api'
import { api, emailSchema, message, passwordSchema, post } from './api'
import { AuthCard } from './AuthPages'
import { onboardingInviteKey, useSession } from './session'

const optionalCurrencies = ['USD', 'CHF', 'GBP'] as const
const sampleAccounts: Record<Currency, string> = {
  EUR: 'NL87CLDG0000000001',
  USD: 'NL60CLDG0000000002',
  CHF: 'NL33CLDG0000000003',
  GBP: 'NL06CLDG0000000004',
}

function SignupPasswordField({
  name,
  hint,
}: {
  name: 'password' | 'confirmation'
  hint?: string
}) {
  const id = useId()
  const [visible, setVisible] = useState(false)
  const Icon = visible ? EyeOff : Eye
  const confirmation = name === 'confirmation'

  return (
    <div className="signup-password-field">
      <label htmlFor={id}>
        {confirmation ? 'Confirm password' : 'Password'}
      </label>
      <div className="signup-password-input">
        <input
          id={id}
          name={name}
          type={visible ? 'text' : 'password'}
          autoComplete="new-password"
          aria-describedby={hint ? id + '-hint' : undefined}
          minLength={15}
          maxLength={128}
          required
        />
        <button
          type="button"
          className="icon-button"
          aria-controls={id}
          aria-label={
            (visible ? 'Hide ' : 'Show ') +
            (confirmation ? 'password confirmation' : 'password')
          }
          onClick={() => setVisible((current) => !current)}
        >
          <Icon size={17} aria-hidden="true" />
        </button>
      </div>
      {hint && <small id={id + '-hint'}>{hint}</small>}
    </div>
  )
}

export function Signup() {
  const [email, setEmail] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const parsed = emailSchema.safeParse(email)
    if (!parsed.success)
      return setError('Enter an email address you can access.')
    const data = new FormData(event.currentTarget)
    const password = data.get('password')
    if (!submitted && !passwordSchema.safeParse(password).success)
      return setError('Use at least 15 characters for your password.')
    if (!submitted && password !== data.get('confirmation'))
      return setError('Passwords must match.')
    setBusy(true)
    setError('')
    try {
      await post(
        submitted ? 'auth/signup/resend' : 'auth/signup',
        submitted ? { email: parsed.data } : { email: parsed.data, password },
      )
      setSubmitted(true)
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthCard title={submitted ? 'Check your email' : 'Create a new account'}>
      <form className="identity-form" onSubmit={submit}>
        <p role={submitted ? 'status' : undefined}>
          {submitted
            ? 'Check your inbox for a message from ClearLedger. Confirmation links expire after one hour.'
            : 'Use an email address you can access. You’ll enter fictional business and bank details after confirming it.'}
        </p>
        <label>
          Email address
          <input
            type="email"
            name="email"
            autoComplete="email"
            maxLength={254}
            required
            readOnly={submitted || busy}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        {!submitted && (
          <>
            <SignupPasswordField
              name="password"
              hint="Use at least 15 characters."
            />
            <SignupPasswordField name="confirmation" />
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="button primary" disabled={busy}>
          {submitted ? 'Resend confirmation' : 'Sign up'}
        </button>
        <Link className="text-button" to="/login">
          Sign in
        </Link>
      </form>
    </AuthCard>
  )
}

export function ConfirmSignup() {
  const [token] = useState(() =>
    new URLSearchParams(location.hash.slice(1)).get('token'),
  )
  const [passwordRequired, setPasswordRequired] = useState(false)
  const [busy, setBusy] = useState(Boolean(token))
  const [error, setError] = useState('')
  const started = useRef(false)
  const navigate = useNavigate()

  const confirm = useCallback(
    async (password?: FormDataEntryValue | null) => {
      setBusy(true)
      setError('')
      try {
        const result = await post(
          'auth/signup/confirm',
          { token, password: password ?? undefined },
          z.object({ passwordRequired: z.boolean() }),
        )
        if (result.passwordRequired) setPasswordRequired(true)
        else await navigate({ to: '/merchant-setup', replace: true })
      } catch (failure) {
        setError(message(failure))
      } finally {
        setBusy(false)
      }
    },
    [navigate, token],
  )

  useEffect(() => {
    if (!token || started.current) return
    started.current = true
    void confirm()
  }, [confirm, token])

  return (
    <AuthCard title="Confirm your email">
      {busy && !passwordRequired ? (
        <p role="status">Confirming your email…</p>
      ) : token ? (
        <form
          className="identity-form"
          onSubmit={(event) => {
            event.preventDefault()
            void confirm(new FormData(event.currentTarget).get('password'))
          }}
        >
          <p>
            {passwordRequired
              ? 'Enter your signup password to continue on this browser.'
              : 'Confirm your email to continue setting up your merchant workspace.'}
          </p>
          {passwordRequired && (
            <label>
              Password
              <input
                type="password"
                name="password"
                autoComplete="current-password"
                maxLength={128}
                required
              />
            </label>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="button primary" disabled={busy}>
            Confirm email
          </button>
          {passwordRequired && (
            <Link className="text-button" to="/forgot-password">
              Forgot password?
            </Link>
          )}
        </form>
      ) : (
        <p role="alert">
          Open the confirmation link from your ClearLedger email.
        </p>
      )}
      <Link className="text-button" to="/signup">
        Back to signup
      </Link>
    </AuthCard>
  )
}

function ReceivingAccountFields({ currency }: { currency: Currency }) {
  const [iban, setIban] = useState('')
  const [bic, setBic] = useState('')

  return (
    <fieldset className="signup-bank">
      <legend>{currency} receiving account</legend>
      <label>
        IBAN
        <input
          name={`${currency}-iban`}
          value={iban}
          onChange={(event) => setIban(event.target.value)}
          maxLength={80}
          required
        />
      </label>
      <label>
        BIC/SWIFT
        <input
          name={`${currency}-bic`}
          value={bic}
          onChange={(event) => setBic(event.target.value)}
          maxLength={80}
          required
        />
      </label>
      <button
        className="text-button"
        type="button"
        onClick={() => {
          setIban(sampleAccounts[currency])
          setBic('CLDGNL00')
        }}
      >
        Use sample {currency} account
      </button>
    </fieldset>
  )
}

export function MerchantSetup() {
  const [email, setEmail] = useState('')
  const [accessError, setAccessError] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [accounts, setAccounts] = useState<Currency[]>(['EUR'])
  const navigate = useNavigate()
  const refresh = useSession((state) => state.refresh)

  useEffect(() => {
    const controller = new AbortController()
    void api('auth/signup/setup', {
      schema: z.object({ email: z.email() }),
      signal: controller.signal,
    })
      .then((result) => setEmail(result.email))
      .catch(() => {
        if (!controller.signal.aborted)
          setAccessError(
            'Sign in to resume setup, or start a new signup if your setup window has expired.',
          )
      })
    return () => controller.abort()
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const receivingAccounts = []
    for (const currency of accounts) {
      const parsed = accountFields.safeParse({
        iban: data.get(`${currency}-iban`),
        bic: data.get(`${currency}-bic`),
        label: '',
      })
      if (!parsed.success)
        return setError(
          `${currency} account. ${parsed.error.issues[0]?.message ?? 'Check the account details.'}`,
        )
      receivingAccounts.push({ currency, ...parsed.data })
    }
    setBusy(true)
    setError('')
    try {
      await post('auth/signup/setup', {
        name: data.get('name'),
        businessRegistrationNumber: data.get('businessRegistrationNumber'),
        accounts: receivingAccounts,
      })
      sessionStorage.removeItem('clearledger_demo_mode')
      const user = await refresh()
      if (!user) throw new Error('No authenticated session')
      sessionStorage.setItem(onboardingInviteKey(user.merchant.id), 'true')
      await navigate({ to: '/deposits', replace: true })
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthCard title="Set up your merchant">
      {email ? (
        <form className="identity-form" onSubmit={submit}>
          <p>
            Signed up as {email}. Use fictional business and bank details for
            this simulation.
          </p>
          <label>
            Merchant display name
            <input
              name="name"
              placeholder="Example Merchant"
              maxLength={120}
              required
            />
          </label>
          <label>
            Business registration number
            <input
              name="businessRegistrationNumber"
              placeholder="SIM-123456"
              maxLength={100}
              required
            />
          </label>
          <ReceivingAccountFields currency="EUR" />
          {optionalCurrencies.map((currency) => (
            <div className="signup-optional-account" key={currency}>
              <label>
                <input
                  type="checkbox"
                  checked={accounts.includes(currency)}
                  onChange={(event) => {
                    const checked = event.target.checked
                    setAccounts((current) =>
                      checked
                        ? [...current, currency]
                        : current.filter((entry) => entry !== currency),
                    )
                  }}
                />
                Add {currency} receiving account
              </label>
              {accounts.includes(currency) && (
                <ReceivingAccountFields currency={currency} />
              )}
            </div>
          ))}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="button primary" disabled={busy}>
            Create workspace
          </button>
        </form>
      ) : accessError ? (
        <>
          <p role="alert">{accessError}</p>
          <Link className="text-button" to="/login">
            Sign in
          </Link>
          <Link className="text-button" to="/signup">
            Start signup
          </Link>
        </>
      ) : (
        <p role="status">Checking your signup…</p>
      )}
    </AuthCard>
  )
}
