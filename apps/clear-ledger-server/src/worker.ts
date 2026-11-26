import { startDepositWorker } from './deposit/worker'
import { Worker, type Job } from 'bullmq'
import { redisConnection } from './config'
import { smokeJob, smokeQueue } from './queue'

export async function handleJob(job: Pick<Job, 'name'>) {
  if (job.name !== smokeJob) throw new Error(`Unsupported job: ${job.name}`)
  return 'pong'
}

export function attachWorkerLifecycle(
  worker: {
    on(event: 'error', listener: (error: Error) => void): unknown
    on(
      event: 'failed',
      listener: (job: { id?: string } | undefined, error: Error) => void,
    ): unknown
    on(event: 'ready', listener: () => void): unknown
    close(): Promise<void>
  },
  signals: {
    once(signal: 'SIGINT' | 'SIGTERM', listener: () => void): unknown
  },
) {
  worker.on('error', (error) => console.error('Worker error', error.message))
  worker.on('failed', (job, error) =>
    console.error('Job failed', job?.id, error.message),
  )
  worker.on('ready', () => console.log('ClearLedger queue worker is ready'))

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    signals.once(signal, () => {
      worker.close().catch((error: unknown) => {
        console.error(error)
        process.exitCode = 1
      })
    })
  }
}

if (require.main === module) {
  const worker = new Worker(smokeQueue, handleJob, {
    connection: redisConnection(),
  })
  attachWorkerLifecycle(worker, process)
  const deposits = startDepositWorker()
  deposits.catch(() => {
    console.error('Deposit worker startup failed')
    process.exit(1)
  })
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => {
      void deposits
        .then((close) => close())
        .catch(() => {
          process.exitCode = 1
        })
    })
}
