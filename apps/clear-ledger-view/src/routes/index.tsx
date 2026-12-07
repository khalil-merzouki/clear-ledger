import { createFileRoute, Link } from '@tanstack/react-router'
import { ArrowRight, Check, Landmark, ShieldCheck } from 'lucide-react'

export const Route = createFileRoute('/')({ component: LandingPage })

function LandingPage() {
  return (
    <main className="landing-page">
      <header className="landing-header">
        <Link className="landing-brand" to="/" aria-label="ClearLedger home">
          <span className="landing-brand-icon">
            <Landmark size={22} />
          </span>
          <span>ClearLedger</span>
        </Link>
        <Link className="landing-signin" to="/login">
          Sign in <ArrowRight size={16} />
        </Link>
      </header>

      <section className="landing-hero">
        <div className="landing-copy">
          <p className="landing-eyebrow">MERCHANT OPERATIONS</p>
          <h1>A clearer view of every incoming transfer.</h1>
          <p className="landing-description">
            Review deposits, payment evidence, and reconciliation in one
            workspace—with the right actions available to each role.
          </p>
          <div className="landing-actions">
            <Link className="button primary landing-primary" to="/demo">
              Try the demo <ArrowRight size={17} />
            </Link>
            <Link className="landing-secondary" to="/login">
              Sign in to ClearLedger
            </Link>
          </div>
          <p className="landing-note">
            The interactive demo uses synthetic data. No real money moves.
          </p>
        </div>
        <div
          className="landing-preview"
          aria-label="ClearLedger workflow preview"
        >
          <div className="landing-preview-head">
            <span className="landing-preview-mark">
              <Landmark size={18} />
            </span>
            <span>
              <strong>Deposit workspace</strong>
              <small>Merchant operations</small>
            </span>
            <span className="landing-preview-status">SIMULATED</span>
          </div>
          <div className="landing-preview-row">
            <span className="landing-preview-icon">
              <Check size={16} />
            </span>
            <span>
              <strong>Evidence review</strong>
              <small>Proofs and deposit details</small>
            </span>
            <span className="landing-preview-state">Ready</span>
          </div>
          <div className="landing-preview-row">
            <span className="landing-preview-icon">
              <Check size={16} />
            </span>
            <span>
              <strong>Receipt matching</strong>
              <small>Incoming bank activity</small>
            </span>
            <span className="landing-preview-state">Matched</span>
          </div>
          <div className="landing-preview-footer">
            <ShieldCheck size={17} /> Role-based review and decisions
          </div>
        </div>
      </section>

      <section className="landing-features" aria-label="ClearLedger workflows">
        <article>
          <span className="landing-feature-number">01</span>
          <h2>Review with context</h2>
          <p>See deposit details, evidence, and operator activity together.</p>
        </article>
        <article>
          <span className="landing-feature-number">02</span>
          <h2>Reconcile with evidence</h2>
          <p>
            Inspect simulated receipts and resolve exceptions with the right
            role.
          </p>
        </article>
        <article>
          <span className="landing-feature-number">03</span>
          <h2>Explore access by role</h2>
          <p>Try the agent, supervisor, and admin experience in the demo.</p>
        </article>
      </section>

      <footer className="landing-footer">
        <span>ClearLedger</span>
        <span>
          Interactive demo uses synthetic bank details and transactions.
        </span>
      </footer>
    </main>
  )
}
