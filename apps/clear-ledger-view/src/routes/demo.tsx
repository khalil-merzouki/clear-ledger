import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect, useState } from 'react'
import { Landmark, LoaderCircle } from 'lucide-react'
import { message, post, sessionSchema } from '../modules/user-management/api'
import { useSession } from '../modules/user-management/session'
import type { Session } from '../modules/user-management/api'

export const Route = createFileRoute('/demo')({ component: DemoEntry })

let demoStartRequest: Promise<Session> | null = null

function DemoEntry() {
  const navigate = useNavigate()
  const setUser = useSession((state) => state.setUser)
  const [error, setError] = useState('')
  const [starting, setStarting] = useState(false)

  const start = useCallback(async () => {
    setStarting(true)
    setError('')
    const request =
      demoStartRequest ??
      (demoStartRequest = post('demo/session', {}, sessionSchema))
    try {
      const session = await request
      window.sessionStorage.setItem('clearledger_demo_mode', 'true')
      setUser(session)
      await navigate({ to: '/deposits', replace: true })
    } catch (failure) {
      demoStartRequest = null
      setError(message(failure))
      setStarting(false)
    } finally {
      if (demoStartRequest === request) demoStartRequest = null
    }
  }, [navigate, setUser])

  useEffect(() => {
    void start()
  }, [start])

  return (
    <main className="demo-entry">
      <div className="demo-entry-card">
        <span className="landing-brand-icon">
          <Landmark size={22} />
        </span>
        <p className="landing-eyebrow">INTERACTIVE DEMO</p>
        <h1>Explore ClearLedger</h1>
        <p>
          Start with a seeded merchant, EUR and USD receiving accounts, and
          sample deposits. All bank details and activity are synthetic; no real
          money moves.
        </p>
        {starting && (
          <p role="status" className="demo-preparing">
            <LoaderCircle className="spin" size={17} /> Preparing your demo…
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {error && (
          <button
            className="button primary landing-primary"
            onClick={() => void start()}
          >
            Try again
          </button>
        )}
        <a className="landing-secondary" href="/">
          Back to ClearLedger
        </a>
      </div>
    </main>
  )
}
