import { Queue, QueueEvents } from 'bullmq'
import { redisConnection } from './config'
import { smokeJob, smokeQueue } from './queue'

type SmokeClients = {
  waitForEvents: () => Promise<unknown>
  waitForPong: () => Promise<unknown>
  close: () => Promise<unknown>
}

export async function smoke(clients: SmokeClients) {
  try {
    await clients.waitForEvents()
    const result = await clients.waitForPong()
    if (result !== 'pong')
      throw new Error('Unexpected response from the queue worker')
    console.log('BullMQ worker responded with pong')
  } finally {
    await clients.close()
  }
}

if (require.main === module) {
  const connection = {
    ...redisConnection(),
    connectTimeout: 1500,
    retryStrategy: () => null,
  }
  const queue = new Queue(smokeQueue, {
    connection: { ...connection, maxRetriesPerRequest: 1 },
  })
  const events = new QueueEvents(smokeQueue, { connection })

  smoke({
    waitForEvents: () => events.waitUntilReady(),
    waitForPong: async () => {
      const job = await queue.add(
        smokeJob,
        {},
        { removeOnComplete: 20, removeOnFail: 20 },
      )
      return job.waitUntilFinished(events, 5000)
    },
    close: () => Promise.all([events.close(), queue.close()]),
  }).catch((error: unknown) => {
    console.error(error)
    process.exitCode = 1
  })
}
