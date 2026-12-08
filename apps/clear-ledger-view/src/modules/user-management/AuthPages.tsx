import { useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { startAuthentication } from '@simplewebauthn/browser'
import { Landmark } from 'lucide-react'
import { z } from 'zod'
import {
  assertionOptions,
  challengeSchema,
  emailSchema,
  message,
  passwordSchema,
  post,
} from './api'
import { useSession } from './session'

export function AuthCard({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  return (
    <main className="auth-layout">
      <section className="auth-card">
        <div className="auth-brand">
          <span className="brand-icon">
            <Landmark size={23} />
          </span>
          ClearLedger
        </div>
        <h1>{title}</h1>
        {children}
      </section>
    </main>
  )
}

export function Login() {
  const [email, setEmail] = useState('')
  const [id, setId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const navigate = useNavigate()
  const refresh = useSession((state) => state.refresh)

  async function complete() {
    sessionStorage.removeItem('clearledger_demo_mode')
    if (!(await refresh())) throw new Error('No authenticated session')
    await navigate({ to: '/deposits' })
  }

  async function run(operation: () => Promise<void>) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await operation()
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    void run(async () => {
      if (id) {
        const result = await post(
          'auth/password/verify',
          { id, code: data.get('code') },
          z.object({ setupRequired: z.boolean().optional() }),
        )
        if (result.setupRequired) await navigate({ to: '/merchant-setup' })
        else await complete()
      } else {
        const parsed = emailSchema.safeParse(email)
        if (!parsed.success) return setError('Enter your work email.')
        const challenge = await post(
          'auth/password/start',
          { email: parsed.data, password: data.get('password') },
          challengeSchema,
        )
        setId(challenge.id)
      }
    })
  }

  function passkey() {
    void run(async () => {
      const parsed = emailSchema.safeParse(email)
      if (!parsed.success)
        return setError('Enter your work email before using a passkey.')
      const challenge = await post(
        'auth/passkey/options',
        { email: parsed.data },
        assertionOptions,
      )
      const credential = await startAuthentication({
        optionsJSON: challenge.options,
      })
      await post('auth/passkey/verify', { id: challenge.id, credential })
      await complete()
    })
  }

  return (
    <AuthCard title={id ? 'Verify your sign-in' : 'Sign in'}>
      <form
        className="identity-form"
        onSubmit={submit}
        key={id ? 'code' : 'password'}
      >
        {id ? (
          <>
            <p>
              If the sign-in details are valid, a six-digit code will arrive by
              email.
            </p>
            <label>
              Email code
              <input
                name="code"
                required
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
              />
            </label>
            <button className="button primary" disabled={busy}>
              Verify and sign in
            </button>
            <button
              className="button"
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await post('auth/password/resend', { id })
                  setNotice(
                    'If eligible, a replacement code will arrive by email. Resend is available after 60 seconds.',
                  )
                })
              }
            >
              Resend code
            </button>
            <button
              className="text-button"
              type="button"
              disabled={busy}
              onClick={() => {
                setId('')
                setError('')
                setNotice('')
              }}
            >
              Back to sign in
            </button>
          </>
        ) : (
          <>
            <label>
              Work email
              <input
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            <label>
              Password
              <input
                type="password"
                name="password"
                autoComplete="current-password"
                required
                maxLength={128}
              />
            </label>
            <button className="button primary" disabled={busy}>
              Continue with password
            </button>
            <button
              className="button"
              type="button"
              disabled={busy}
              onClick={passkey}
            >
              Sign in with a passkey
            </button>
            <Link className="text-button" to="/forgot-password">
              Forgot password?
            </Link>
            <Link className="text-button" to="/signup">
              Create a new account
            </Link>
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
      </form>
    </AuthCard>
  )
}

export function PasswordLink({
  kind,
}: {
  kind: 'activation' | 'reset' | 'signup-recovery'
}) {
  const [token] = useState(() =>
    new URLSearchParams(window.location.hash.slice(1)).get('token'),
  )
  const [error, setError] = useState('')
  const [complete, setComplete] = useState(false)
  const [busy, setBusy] = useState(false)
  const refresh = useSession((state) => state.refresh)
  const activate = kind === 'activation'
  const recoveringSignup = kind === 'signup-recovery'
  const endpoint = activate
    ? 'auth/activate'
    : recoveringSignup
      ? 'auth/signup/recover'
      : 'auth/reset/complete'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const password = data.get('password')
    if (password !== data.get('confirmation'))
      return setError('Passwords must match.')
    const parsed = passwordSchema.safeParse(password)
    if (!parsed.success) return setError('Use at least 15 characters.')
    setBusy(true)
    setError('')
    try {
      await post(endpoint, {
        token,
        password,
      })
      history.replaceState(history.state, '', window.location.pathname)
      if (kind === 'reset') await refresh()
      setComplete(true)
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthCard
      title={activate ? 'Activate your account' : 'Reset your password'}
    >
      {complete ? (
        <p role="status">
          {activate
            ? 'Your account is active.'
            : recoveringSignup
              ? 'Your password was reset. Sign in to resume setup if your email is confirmed. Otherwise, check your inbox for a new confirmation link.'
              : 'Your password was reset.'}
        </p>
      ) : !token ? (
        <p role="alert">Open the link from your ClearLedger email.</p>
      ) : (
        <form className="identity-form" onSubmit={submit}>
          <p>Choose a password with at least 15 characters.</p>
          <label>
            New password
            <input
              type="password"
              name="password"
              required
              autoComplete="new-password"
              maxLength={128}
            />
          </label>
          <label>
            Confirm password
            <input
              type="password"
              name="confirmation"
              required
              autoComplete="new-password"
              maxLength={128}
            />
          </label>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="button primary" disabled={busy}>
            {activate ? 'Activate account' : 'Reset password'}
          </button>
        </form>
      )}
      <Link className="text-button" to="/login">
        Back to sign in
      </Link>
    </AuthCard>
  )
}

export function ForgotPassword() {
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      await post('auth/reset/request', { email: data.get('email') })
      setSent(true)
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthCard title="Forgot password">
      {sent ? (
        <p role="status">
          If the account is eligible, a reset link will arrive by email.
        </p>
      ) : (
        <form className="identity-form" onSubmit={submit}>
          <label>
            Work email
            <input type="email" name="email" autoComplete="email" required />
          </label>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="button primary" disabled={busy}>
            Request reset link
          </button>
        </form>
      )}
      <p>Lost access to your work email? Contact ClearLedger support.</p>
      <Link className="text-button" to="/login">
        Back to sign in
      </Link>
    </AuthCard>
  )
}
