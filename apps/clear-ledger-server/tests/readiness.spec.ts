import { EventEmitter } from 'node:events'
import { mock } from 'node:test'
import { expect, test } from '@playwright/test'
import { ServiceUnavailableException } from '@nestjs/common'
import {
  createCache,
  createPostgres,
  Dependencies,
  HealthController,
} from '../src/app.module'

function readiness(query: () => Promise<unknown>, ping: () => Promise<string>) {
  const operations: string[] = []
  const dependencies = new Dependencies(
    {
      query: (statement) => {
        operations.push(statement)
        return query()
      },
      end: async () => {
        operations.push('end')
      },
    },
    {
      ping: () => {
        operations.push('ping')
        return ping()
      },
      disconnect: () => {
        operations.push('disconnect')
      },
    },
  )
  return {
    dependencies,
    controller: new HealthController(dependencies),
    operations,
  }
}

const unavailable = async () => {
  throw new Error('probe failed')
}

test('reports readiness after probing PostgreSQL and Redis', async () => {
  const { controller, operations } = readiness(
    async () => ({}),
    async () => 'PONG',
  )
  await expect(controller.health()).resolves.toEqual({
    status: 'ok',
    checks: { postgres: true, redis: true },
  })
  expect(operations).toEqual(['SELECT 1', 'ping'])
})

for (const example of [
  { postgres: false, redis: true, ping: async () => 'PONG' },
  { postgres: true, redis: false, ping: unavailable },
  { postgres: true, redis: false, ping: async () => 'unexpected response' },
  { postgres: false, redis: false, ping: unavailable },
]) {
  test(`returns 503 with PostgreSQL=${example.postgres}, Redis=${example.redis}, probe=${example.ping.name}`, async () => {
    const { controller } = readiness(
      example.postgres ? async () => ({}) : unavailable,
      example.ping,
    )
    const result = await controller.health().catch((error: unknown) => error)
    expect(result).toBeInstanceOf(ServiceUnavailableException)
    if (!(result instanceof ServiceUnavailableException))
      throw new Error('Expected a readiness error')
    expect(result.getStatus()).toBe(503)
    expect(result.getResponse()).toEqual({
      status: 'unavailable',
      checks: { postgres: example.postgres, redis: example.redis },
    })
  })
}

test('releases both dependencies on shutdown', async () => {
  const { dependencies, operations } = readiness(
    async () => ({}),
    async () => 'PONG',
  )
  await dependencies.onApplicationShutdown()
  expect(operations).toEqual(['disconnect', 'end'])
})

test('configures bounded probes and observes connection errors', () => {
  const database = Object.assign(new EventEmitter(), {
    query: async () => undefined,
    end: async () => undefined,
  })
  const cache = Object.assign(new EventEmitter(), {
    ping: async () => 'PONG',
    disconnect: () => undefined,
  })
  const log = mock.method(console, 'error', () => undefined)
  try {
    expect(
      createPostgres((options) => {
        expect(options).toMatchObject({
          connectionTimeoutMillis: 1500,
          query_timeout: 1500,
        })
        return database
      }),
    ).toBe(database)
    expect(
      createCache((options) => {
        expect(options).toMatchObject({
          connectTimeout: 1500,
          commandTimeout: 1500,
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
        })
        return cache
      }),
    ).toBe(cache)
    const lost = new Error('connection closed')
    database.emit('error', lost)
    cache.emit('error', lost)
    expect(log.mock.calls.map((call) => call.arguments)).toEqual([
      ['PostgreSQL connection failed', 'connection closed'],
      ['Redis connection failed', 'connection closed'],
    ])
  } finally {
    log.mock.restore()
  }
})
