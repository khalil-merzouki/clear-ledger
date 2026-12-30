import {
  dueInvestigations,
  processReconciliationInvestigation,
} from './reconciliation-investigations'
import { Queue, Worker, type Job } from 'bullmq'
import { z } from 'zod'
import { redisConnection } from '../config'
import { createBankProvider } from '../open-banking/plaid'
import { BankSync } from '../open-banking/sync'
import {
  initializeIdentitySchema,
  openIdentityDatabase,
  type IdentityDatabase,
} from '../user-management/database'
import { createProofStorage, ProofService } from './proofs'
import { ReconciliationService } from './reconciliation'
import { recoverExpiredAiExecutions } from '../ai-governance/ledger'

const queueName = 'clearledger-deposits'
const investigationQueueName = 'clearledger-reconciliation-investigations'
const jobIdInput = z.object({ id: z.uuid() })
type AvailableJob = { id: string; attempts: number; status: string }

export async function dispatchDepositJobs(
  db: IdentityDatabase,
  queue: Pick<Queue, 'addBulk'>,
) {
  await recoverExpiredAiExecutions(db)
  const [proofs, receipts] = await Promise.all([
    db.query<AvailableJob>(`SELECT id, attempts, status FROM deposit_proofs WHERE status IN ('quarantined','clean') AND next_attempt_at <= now()
      ORDER BY next_attempt_at LIMIT 100`),
    db.query<AvailableJob>(`SELECT id, attempts, status FROM bank_receipts WHERE status = 'pending' AND attempts < 5
      AND next_attempt_at <= now() ORDER BY next_attempt_at LIMIT 100`),
  ])
  const jobs = [
    ...proofs.rows.map((row) => ({
      name: 'proof',
      data: { id: row.id },
      opts: { jobId: `proof-${row.id}-${row.status}-${row.attempts}` },
    })),
    ...receipts.rows.map((row) => ({
      name: 'receipt',
      data: { id: row.id },
      opts: { jobId: `receipt-${row.id}-${row.attempts}` },
    })),
  ]
  if (jobs.length)
    await queue.addBulk(
      jobs.map((job) => ({
        ...job,
        opts: { ...job.opts, removeOnComplete: true, removeOnFail: true },
      })),
    )
}

export async function handleDepositJob(
  job: Pick<Job, 'name' | 'data'>,
  db: IdentityDatabase,
  queue: Pick<Queue, 'addBulk'>,
  proofs: Pick<ProofService, 'process'>,
  receipts: Pick<ReconciliationService, 'process' | 'claims' | 'checkDeposits'>,
  banking?: BankSync,
) {
  if (job.name === 'dispatch') {
    await Promise.all([
      dispatchDepositJobs(db, queue),
      banking?.dispatch(queue),
    ])
    return
  }
  if (job.name === 'claims') return receipts.claims()
  if (job.name === 'reconciliation-check') return receipts.checkDeposits()
  const { id } = jobIdInput.parse(job.data)
  if (job.name === 'bank-sync') return banking?.sync(id)
  if (job.name === 'bank-remove') return banking?.remove(id)
  if (job.name === 'proof') return proofs.process(id)
  if (job.name !== 'receipt') throw new Error('Unsupported deposit job')
  try {
    await receipts.process(id)
  } catch {
    await db.query(
      `UPDATE bank_receipts SET attempts = attempts + 1, next_attempt_at = now() + (attempts + 1) * interval '30 seconds'
      WHERE id = $1 AND status = 'pending' AND attempts < 5`,
      [id],
    )
    console.error('Receipt processing failed', id)
  }
}

export async function handleInvestigationJob(
  job: Pick<Job, 'name' | 'data'>,
  db: IdentityDatabase,
  queue: Pick<Queue, 'addBulk'>,
) {
  if (job.name === 'dispatch') {
    const due = await dueInvestigations(db)
    if (due.length)
      await queue.addBulk(
        due.map(({ id }) => ({
          name: 'investigate',
          data: { id },
          opts: {
            jobId: `reconciliation-investigation-${id}`,
            removeOnComplete: true,
            removeOnFail: true,
          },
        })),
      )
    return
  }
  if (job.name !== 'investigate')
    throw new Error('Unsupported reconciliation investigation job')
  const { id } = jobIdInput.parse(job.data)
  return processReconciliationInvestigation(db, id)
}

export async function startDepositWorker() {
  const db = openIdentityDatabase()
  await initializeIdentitySchema(db)
  const queue = new Queue(queueName, { connection: redisConnection() })
  const investigationQueue = new Queue(investigationQueueName, {
    connection: redisConnection(),
  })
  const proofs = new ProofService(db, createProofStorage())
  const receipts = new ReconciliationService(db)
  const provider = createBankProvider()
  const banking = provider ? new BankSync(db, provider) : undefined
  const worker = new Worker(
    queueName,
    (job) => handleDepositJob(job, db, queue, proofs, receipts, banking),
    { connection: redisConnection(), concurrency: 4 },
  )
  worker.on('error', () => console.error('Deposit worker connection error'))
  worker.on('failed', (job) =>
    console.error('Deposit worker job failed', job?.name, job?.id),
  )
  const investigationWorker = new Worker(
    investigationQueueName,
    (job) => handleInvestigationJob(job, db, investigationQueue),
    { connection: redisConnection(), concurrency: 2 },
  )
  investigationWorker.on('error', () =>
    console.error('Reconciliation investigation worker connection error'),
  )
  investigationWorker.on('failed', (job) =>
    console.error(
      'Reconciliation investigation job failed',
      job?.name,
      job?.id,
    ),
  )
  await Promise.all([
    investigationQueue.upsertJobScheduler(
      'reconciliation-investigation-dispatch',
      { every: 5000 },
      {
        name: 'dispatch',
        opts: { removeOnComplete: true, removeOnFail: true },
      },
    ),
    queue.upsertJobScheduler(
      'deposit-reconciliation-check',
      { every: 60_000 },
      {
        name: 'reconciliation-check',
        opts: { removeOnComplete: true, removeOnFail: true },
      },
    ),
    queue.upsertJobScheduler(
      'deposit-dispatch',
      { every: 5000 },
      {
        name: 'dispatch',
        opts: { removeOnComplete: true, removeOnFail: true },
      },
    ),
    queue.upsertJobScheduler(
      'deposit-claims',
      { every: 60000 },
      { name: 'claims', opts: { removeOnComplete: true, removeOnFail: true } },
    ),
  ])
  return async () => {
    await Promise.all([worker.close(), investigationWorker.close()])
    await Promise.all([queue.close(), investigationQueue.close(), db.end()])
  }
}
