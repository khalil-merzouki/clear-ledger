import { useEffect, useRef, useState, type FormEvent } from 'react'
import { startAuthentication } from '@simplewebauthn/browser'
import { X } from 'lucide-react'
import {
  assertionOptions,
  deliverySchema,
  grantSchema,
  message,
  post,
  stepEmailSchema,
  type Operation,
} from './api'
import { useSession } from './session'

export type VerifiedAction = {
  title: string
  operation: Operation
  execute: (grant: string) => Promise<void>
}

export function StepUp({
  action,
  onClose,
}: {
  action: VerifiedAction
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const isDemo = useSession((state) => state.user?.isDemo ?? false)
  const [challenge, setChallenge] = useState('')
  const [demoCode, setDemoCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const element = dialog.current
    const opener = document.activeElement
    element?.showModal()
    return () => {
      element?.close()
      if (opener instanceof HTMLElement) opener.focus()
    }
  }, [])

  useEffect(() => {
    if (!isDemo) return
    let active = true
    void post(
      'auth/step-up/start',
      { operation: action.operation, method: 'email' },
      stepEmailSchema,
    )
      .then((result) => {
        if (!active) return
        setChallenge(result.id)
        setDemoCode(result.demoCode ?? '')
      })
      .catch((failure) => {
        if (active) setError(message(failure))
      })
    return () => {
      active = false
    }
  }, [action.operation, isDemo])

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

  async function verified(grant: string) {
    try {
      await action.execute(grant)
      onClose()
    } catch (failure) {
      setChallenge('')
      await post('auth/step-up/cancel', { grant }).catch(() => undefined)
      throw failure
    }
  }

  async function cancel() {
    if (challenge) await post('auth/step-up/cancel', { id: challenge })
    onClose()
  }

  function verifyEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    void run(async () => {
      const { grant } = await post(
        'auth/step-up/email',
        { id: challenge, code: data.get('code') },
        grantSchema,
      )
      await verified(grant)
    })
  }

  return (
    <dialog
      ref={dialog}
      className="identity-dialog"
      aria-labelledby="step-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) void run(cancel)
      }}
    >
      <div className="identity-dialog-heading">
        <h2 id="step-title">
          {isDemo ? 'Demo confirmation — simulated' : 'Verify your identity'}
        </h2>
        <button
          className="icon-button"
          aria-label="Close verification"
          disabled={busy}
          onClick={() => void run(cancel)}
        >
          <X size={20} />
        </button>
      </div>
      <p>{action.title}</p>
      {isDemo && (
        <p>
          This action would normally be confirmed by email. This demo code is
          simulated; no email is sent and your identity is not verified.
        </p>
      )}
      {challenge ? (
        <form className="identity-form" onSubmit={verifyEmail}>
          <label>
            Email code
            <input
              name="code"
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              value={isDemo ? demoCode : undefined}
              readOnly={isDemo}
            />
          </label>
          <button className="button primary" disabled={busy}>
            {isDemo ? 'Confirm demo action' : 'Verify and continue'}
          </button>
          {!isDemo && (
            <button
              className="button"
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const result = await post(
                    'auth/step-up/resend',
                    { id: challenge },
                    deliverySchema,
                  )
                  setNotice(
                    result.delivery === 'sent'
                      ? 'A replacement code was sent.'
                      : 'Code unavailable. Wait 60 seconds or start verification again.',
                  )
                })
              }
            >
              Resend code
            </button>
          )}
        </form>
      ) : isDemo ? (
        <p role="status">Preparing simulated confirmation…</p>
      ) : (
        <div className="identity-form">
          <button
            className="button primary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const result = await post(
                  'auth/step-up/start',
                  { operation: action.operation, method: 'email' },
                  stepEmailSchema,
                )
                setChallenge(result.id)
                setNotice(
                  result.delivery === 'sent'
                    ? 'Check your email for the code.'
                    : 'The code could not be delivered. You can resend it.',
                )
              })
            }
          >
            Send email code
          </button>
          <button
            className="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const result = await post(
                  'auth/step-up/start',
                  { operation: action.operation, method: 'passkey' },
                  assertionOptions,
                )
                let credential
                try {
                  credential = await startAuthentication({
                    optionsJSON: result.options,
                  })
                } catch (failure) {
                  await post('auth/step-up/cancel', { id: result.id }).catch(
                    () => undefined,
                  )
                  throw failure
                }
                const { grant } = await post(
                  'auth/step-up/passkey',
                  { id: result.id, credential },
                  grantSchema,
                )
                await verified(grant)
              })
            }
          >
            Verify with a passkey
          </button>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <button
        className="text-button"
        disabled={busy}
        onClick={() => void run(cancel)}
      >
        Cancel
      </button>
    </dialog>
  )
}
