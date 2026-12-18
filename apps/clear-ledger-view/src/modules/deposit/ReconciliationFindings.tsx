import { useEffect, useState } from 'react'
import { AiSupportLink } from '../ai-governance/AiUsage'
import { api, message, post } from '../user-management/api'
import { useSession } from '../user-management/session'
import {
  reconciliationDetailSchema,
  type ReconciliationDetailData,
} from './deposit-schema'
import { useDepositUpdates } from './deposit-store'
import { formatTime } from './deposits'

export const reconciliationLabel = (value: string) => {
  const title = value
    .replace(/^reconciliation-allocated-/, '')
    .replaceAll('-', ' ')
  return title.charAt(0).toUpperCase() + title.slice(1)
}

export function ReconciliationFindings({
  id,
  initial,
}: {
  id: string
  initial?: ReconciliationDetailData
}) {
  const role = useSession((state) => state.user?.role)
  const demo = useSession((state) => state.user?.isDemo)
  const elevated = (role === 'admin' || role === 'supervisor') && !demo
  const { change, invalidate } = useDepositUpdates()
  const [detail, setDetail] = useState(initial)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [request, setRequest] = useState(0)
  const [page, setPage] = useState(1)
  const pending = detail?.investigations.filter(
    (run) => run.status === 'queued' || run.status === 'running',
  )
  const canPoll = !pending || pending.length > 0
  const latest = detail?.investigations[0]

  useEffect(() => {
    const controller = new AbortController()
    async function refresh() {
      try {
        const view = await api(
          `operations/reconciliation/${id}${page > 1 ? `?page=${page}` : ''}`,
          {
            schema: reconciliationDetailSchema,
            signal: controller.signal,
          },
        )
        if (!controller.signal.aborted) setDetail(view)
      } catch (failure) {
        if (!controller.signal.aborted) setError(message(failure))
      }
    }
    void refresh()
    const timer = canPoll
      ? window.setInterval(() => void refresh(), 5000)
      : undefined
    return () => {
      controller.abort()
      if (timer !== undefined) window.clearInterval(timer)
    }
  }, [id, change, request, canPoll, page])

  async function investigate() {
    setError('')
    setBusy(true)
    try {
      await post(`operations/reconciliation/${id}/investigations`, {})
      setPage(1)
      setRequest((value) => value + 1)
      invalidate()
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      className="detail-section"
      aria-label="Reconciliation investigation"
    >
      <h3>Reconciliation investigation</h3>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!detail && !error && <p role="status">Loading investigation…</p>}
      {detail && (
        <>
          <p>{detail.reasons.map(reconciliationLabel).join(' · ')}</p>
          {detail.resolvedAt && <p>Exception resolved</p>}
          {elevated && !detail.resolvedAt && (
            <button
              type="button"
              className="button"
              disabled={
                busy || !pending || pending.some((run) => !run.aiBlockReason)
              }
              onClick={() => void investigate()}
            >
              Request another investigation
            </button>
          )}
          {elevated && Boolean(detail.revisions?.length) && (
            <details>
              <summary>Bank evidence revisions</summary>
              {detail.revisions?.map((revision) => (
                <details key={revision.receiptId + revision.revision}>
                  <summary>
                    {revision.receiptId} · version {revision.revision}
                  </summary>
                  <pre
                    style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
                  >
                    {JSON.stringify(revision.evidence, null, 2)}
                  </pre>
                </details>
              ))}
            </details>
          )}
          {detail.investigations.map((run) => (
            <div className="assessment" key={run.id}>
              <strong>
                {run.usedAgent || run.aiBlockReason
                  ? 'AI investigation'
                  : 'Evidence review'}{' '}
                ·{' '}
                {run.aiBlockReason ? 'Paused' : reconciliationLabel(run.status)}
              </strong>
              {run.aiBlockReason &&
                run.id === latest?.id &&
                !detail.resolvedAt && (
                  <p>
                    Automatic AI investigations are paused for this case. You
                    can still reconcile manually. <AiSupportLink />
                  </p>
                )}
              {run.evidenceVersion !== detail.evidenceVersion && (
                <p>Earlier evidence version</p>
              )}
              {run.status === 'queued' &&
                !run.aiBlockReason &&
                Date.parse(run.dueAt) > Date.now() && (
                  <p>Eligible at {formatTime(run.dueAt)}</p>
                )}
              {run.result && (
                <>
                  <p>
                    {reconciliationLabel(run.result.assessment)} ·{' '}
                    {run.result.summary}
                  </p>
                  <p>
                    Suggested action ·{' '}
                    {reconciliationLabel(run.result.recommendation)}
                  </p>
                  {run.result.evidence.length > 0 && (
                    <details>
                      <summary>Supporting evidence</summary>
                      <ul>
                        {run.result.evidence.map(({ record, version }) => (
                          <li key={record + version}>
                            {record} · version {version}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </>
              )}
              {elevated && run.trace && (
                <details>
                  <summary>Tool execution history and evidence</summary>
                  {run.trace.map((entry, index) => (
                    <details key={index}>
                      <summary>{entry.tool.replaceAll('_', ' ')}</summary>
                      <pre
                        style={{
                          whiteSpace: 'pre-wrap',
                          overflowWrap: 'anywhere',
                        }}
                      >
                        {JSON.stringify(entry.result, null, 2)}
                      </pre>
                    </details>
                  ))}
                  <details>
                    <summary>Evidence snapshot</summary>
                    <pre
                      style={{
                        whiteSpace: 'pre-wrap',
                        overflowWrap: 'anywhere',
                      }}
                    >
                      {JSON.stringify(run.evidence, null, 2)}
                    </pre>
                  </details>
                </details>
              )}
            </div>
          ))}
          {(detail.hasMoreInvestigations || page > 1) && (
            <div className="table-footer">
              <button
                type="button"
                className="button"
                disabled={page === 1}
                onClick={() => setPage(page - 1)}
              >
                Newer investigations
              </button>
              <button
                type="button"
                className="button"
                disabled={!detail.hasMoreInvestigations}
                onClick={() => setPage(page + 1)}
              >
                Older investigations
              </button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
