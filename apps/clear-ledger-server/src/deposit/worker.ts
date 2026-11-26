import { Queue, Worker, type Job } from 'bullmq'
import { z } from 'zod'
import { redisConnection } from '../config'
import {
  migrateIdentity,
  openIdentityDatabase,
  type IdentityDatabase,
} from '../user-management/database'
import { createProofStorage, ProofService } from './proofs'
import { ReconciliationService } from './reconciliation'

const queueName = 'clearledger-deposits'
type AvailableJob = { id: string; attempts: number; status: string }

export async function dispatchDepositJobs(
  db: IdentityDatabase,
  queue: Pick<Queue, 'addBulk'>,
) {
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
  receipts: Pick<ReconciliationService, 'process' | 'claims'>,
) {
  if (job.name === 'dispatch') return dispatchDepositJobs(db, queue)
  if (job.name === 'claims') return receipts.claims()
  const { id } = z.object({ id: z.uuid() }).parse(job.data)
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

export async function startDepositWorker() {
  const db = openIdentityDatabase()
  await migrateIdentity(db)
  const queue = new Queue(queueName, { connection: redisConnection() })
  const proofs = new ProofService(db, createProofStorage())
  const receipts = new ReconciliationService(db)
  const worker = new Worker(
    queueName,
    (job) => handleDepositJob(job, db, queue, proofs, receipts),
    { connection: redisConnection(), concurrency: 4 },
  )
  worker.on('error', () => console.error('Deposit worker connection error'))
  worker.on('failed', (job) =>
    console.error('Deposit worker job failed', job?.name, job?.id),
  )
  await Promise.all([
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
    await worker.close()
    await Promise.all([queue.close(), db.end()])
  }
}
