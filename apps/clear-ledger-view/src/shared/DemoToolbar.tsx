import { useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import {
  post,
  message,
  sessionSchema,
  type Role,
} from '../modules/user-management/api'
import { StepUp, type VerifiedAction } from '../modules/user-management/StepUp'
import { roleLabels, useSession } from '../modules/user-management/session'
import { useDepositUpdates } from '../modules/deposit/deposit-store'

const roles: Role[] = ['agent', 'supervisor', 'admin']
const idleMs = 30 * 60_000
const warningMs = 25 * 60_000

export function DemoToolbar() {
  const navigate = useNavigate()
  const user = useSession((state) => state.user)
  const [verify, setVerify] = useState<VerifiedAction | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(Date.now())
  const lastActivity = useRef(Date.now())
  const lastServerTouch = useRef(Date.now())
  const idleFor = now - lastActivity.current
  const expired = Boolean(user?.isDemo && idleFor >= idleMs)
  const warn = Boolean(user?.isDemo && idleFor >= warningMs && !expired)

  useEffect(() => {
    const activity = () => {
      const current = Date.now()
      lastActivity.current = current
      setNow(current)
      if (current - lastServerTouch.current >= 60_000) {
        lastServerTouch.current = current
        void useSession.getState().refresh()
      }
    }
    const timer = window.setInterval(() => setNow(Date.now()), 5_000)
    window.addEventListener('pointerdown', activity)
    window.addEventListener('keydown', activity)
    window.addEventListener('scroll', activity, true)
    window.addEventListener('touchstart', activity)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('pointerdown', activity)
      window.removeEventListener('keydown', activity)
      window.removeEventListener('scroll', activity, true)
      window.removeEventListener('touchstart', activity)
    }
  }, [])

  useEffect(() => {
    if (!expired) return
    void navigate({ to: '/demo', replace: true })
  }, [expired, navigate])

  if (!user?.isDemo) return null

  function chooseRole(role: Role) {
    if (role === user?.role) return
    setVerify({
      title: `Switch the demo session to ${roleLabels[role]} permissions`,
      operation: { kind: 'demo-role', role },
      execute: async (grant) => {
        const updated = await post('demo/role', { role, grant }, sessionSchema)
        useSession.getState().setUser(updated)
        useDepositUpdates.getState().invalidate()
      },
    })
  }

  async function restart() {
    setBusy(true)
    setError('')
    try {
      const updated = await post('demo/restart', {}, sessionSchema)
      useSession.getState().setUser(updated)
      useDepositUpdates.getState().invalidate()
      lastActivity.current = Date.now()
      lastServerTouch.current = Date.now()
      setNow(Date.now())
      setNotice('Demo data restored.')
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  async function continueDemo() {
    try {
      const current = await useSession.getState().refresh()
      if (!current) {
        await navigate({ to: '/demo', replace: true })
        return
      }
      lastActivity.current = Date.now()
      lastServerTouch.current = Date.now()
      setNow(Date.now())
      setNotice('Demo session extended.')
    } catch (failure) {
      setError(message(failure))
    }
  }

  async function exitDemo() {
    setBusy(true)
    setError('')
    try {
      await post('demo/exit', {})
    } catch {
      // The server expires abandoned sessions; clearing this tab still exits the demo.
    }
    window.sessionStorage.removeItem('clearledger_demo_mode')
    useSession.getState().clearUser()
    await navigate({ to: '/login' })
  }

  return (
    <>
      <div className="demo-toolbar">
        <div className="demo-toolbar-copy">
          <strong>Interactive demo</strong>
          <span>Synthetic data · no real payments</span>
        </div>
        <label className="demo-role-switch">
          <span>Try role</span>
          <select
            aria-label="Try role"
            value={user.role}
            onChange={(event) => chooseRole(event.target.value as Role)}
          >
            {roles.map((role) => (
              <option key={role} value={role}>
                {roleLabels[role]}
              </option>
            ))}
          </select>
        </label>
        <button
          className="button"
          disabled={busy}
          onClick={() => void restart()}
        >
          Restart demo
        </button>
        <button
          className="demo-toolbar-link"
          disabled={busy}
          onClick={() => void exitDemo()}
        >
          Sign in
        </button>
        {notice && (
          <span className="demo-toolbar-notice" role="status">
            {notice}
          </span>
        )}
        {error && (
          <span className="demo-toolbar-error" role="alert">
            {error}
          </span>
        )}
      </div>
      {warn && (
        <div
          className="demo-idle-warning"
          role="alertdialog"
          aria-labelledby="demo-idle-title"
        >
          <div>
            <strong id="demo-idle-title">Your demo will reset soon</strong>
            <span>
              Continue to keep exploring. Otherwise the session resets after 30
              minutes idle.
            </span>
          </div>
          <button
            className="button primary"
            onClick={() => void continueDemo()}
          >
            Continue demo
          </button>
        </div>
      )}
      {verify && <StepUp action={verify} onClose={() => setVerify(null)} />}
    </>
  )
}
