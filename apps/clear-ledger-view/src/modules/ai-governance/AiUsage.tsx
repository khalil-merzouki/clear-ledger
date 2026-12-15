import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react'
import { z } from 'zod'
import { api, type Role } from '../user-management/api'

const percentage = z.int().min(0).max(100).nullable()
const usageSchema = z.object({
  warning: z.boolean(),
  exhausted: z.boolean(),
  supportEmail: z.email().nullable(),
  percentages: z
    .object({
      global: percentage,
      reconciliation: percentage,
      proof: percentage,
    })
    .optional(),
})
type Usage = z.infer<typeof usageSchema>
const AiUsageContext = createContext<Usage | undefined>(undefined)

export function AiUsageProvider({
  children,
  role,
}: {
  children: ReactNode
  role: Role
}) {
  const [usage, setUsage] = useState<Usage>()
  useEffect(() => {
    const controller = new AbortController()
    async function refresh() {
      try {
        const value = await api('operations/ai-usage', {
          schema: usageSchema,
          signal: controller.signal,
        })
        if (!controller.signal.aborted) setUsage(value)
      } catch {
        if (!controller.signal.aborted) setUsage(undefined)
      }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), 15_000)
    window.addEventListener('focus', refresh)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [role])
  return (
    <AiUsageContext.Provider value={usage}>{children}</AiUsageContext.Provider>
  )
}

export function AiSupportLink() {
  const email = useContext(AiUsageContext)?.supportEmail
  return email ? (
    <a className="text-button" href={`mailto:${email}`}>
      Contact customer service for more AI usage
    </a>
  ) : null
}

export function AiBudgetWarning() {
  const usage = useContext(AiUsageContext)
  if (!usage?.warning) return null
  return (
    <section className="ai-budget-warning" role="alert" aria-label="AI budget">
      <strong>
        {usage.exhausted
          ? 'Automatic AI investigations are paused.'
          : 'Automatic AI investigations are nearing their monthly limit.'}
      </strong>
      <p>
        Please notify your merchant administrator. You can still reconcile
        manually.
      </p>
      {usage.exhausted && <AiSupportLink />}
    </section>
  )
}

export function AiUsagePercentages() {
  const percentages = useContext(AiUsageContext)?.percentages
  if (!percentages) return null
  const format = (value: number | null) =>
    value === null ? 'Unavailable' : `${value}%`
  return (
    <section className="configuration-panel" aria-label="AI usage">
      <h2>AI usage</h2>
      <dl className="ai-usage-percentages">
        <div>
          <dt>Global monthly budget used</dt>
          <dd>{format(percentages.global)}</dd>
        </div>
        <div>
          <dt>Workspace reconciliation allowance used today</dt>
          <dd>{format(percentages.reconciliation)}</dd>
        </div>
        <div>
          <dt>Workspace proof assessment allowance used today</dt>
          <dd>{format(percentages.proof)}</dd>
        </div>
      </dl>
    </section>
  )
}
