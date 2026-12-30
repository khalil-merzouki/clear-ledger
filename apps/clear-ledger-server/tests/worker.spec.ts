import { EventEmitter } from 'node:events'
import { mock } from 'node:test'
import { expect, test } from '@playwright/test'
import { configureHttp } from '../src/main'
import { redisConnection } from '../src/config'
import { smoke } from '../src/smoke-queue'
import { attachWorkerLifecycle, handleJob } from '../src/worker'

test('answers the smoke job and rejects unknown jobs', async () => {
  await expect(handleJob({ name: 'ping' })).resolves.toBe('pong')
  await expect(handleJob({ name: 'unknown' })).rejects.toThrow(
    'Unsupported job: unknown',
  )
})

test('logs worker events and closes for both shutdown signals', async () => {
  const worker = Object.assign(new EventEmitter(), {
    close: mock.fn(async () => undefined),
  })
  const signals = new EventEmitter()
  const log = mock.method(console, 'log', () => undefined)
  const errorLog = mock.method(console, 'error', () => undefined)
  try {
    attachWorkerLifecycle(worker, signals)
    worker.emit('ready')
    worker.emit('error', new Error('lost connection'))
    worker.emit('failed', { id: 'job-1' }, new Error('job rejected'))
    worker.emit('failed', undefined, new Error('job unavailable'))
    signals.emit('SIGINT')
    signals.emit('SIGTERM')
    expect(worker.close.mock.callCount()).toBe(2)
    expect(log.mock.calls[0]?.arguments).toEqual([
      'ClearLedger queue worker is ready',
    ])
    expect(errorLog.mock.calls.map((call) => call.arguments)).toEqual([
      ['Worker error', 'lost connection'],
      ['Job failed', 'job-1', 'job rejected'],
      ['Job failed', undefined, 'job unavailable'],
    ])
  } finally {
    log.mock.restore()
    errorLog.mock.restore()
  }
})

test('closes both smoke clients on success and on a failed reply', async () => {
  const ready = mock.fn(async () => undefined)
  const close = mock.fn(async () => undefined)
  const log = mock.method(console, 'log', () => undefined)
  try {
    await smoke({
      waitForEvents: ready,
      waitForPong: async () => 'pong',
      close,
    })
    await expect(
      smoke({ waitForEvents: ready, waitForPong: async () => 'bad', close }),
    ).rejects.toThrow('Unexpected response')
    expect(ready.mock.callCount()).toBe(2)
    expect(close.mock.callCount()).toBe(2)
  } finally {
    log.mock.restore()
  }
})

test('stops the smoke check if event readiness fails', async () => {
  const waitForPong = mock.fn(async () => undefined)
  const close = mock.fn(async () => undefined)
  await expect(
    smoke({
      waitForEvents: async () => {
        throw new Error('Redis not ready')
      },
      waitForPong,
      close,
    }),
  ).rejects.toThrow('Redis not ready')
  expect(waitForPong.mock.callCount()).toBe(0)
  expect(close.mock.callCount()).toBe(1)
})

test('uses default and overridden process addresses', async () => {
  const keys = ['PORT', 'HOST', 'REDIS_HOST', 'REDIS_PORT'] as const
  const previous = keys.map((key) => process.env[key])
  const app = {
    setGlobalPrefix: mock.fn<(prefix: string) => void>(),
    enableShutdownHooks: mock.fn(),
    listen: mock.fn<(port: number, host: string) => Promise<void>>(
      async () => undefined,
    ),
  }
  try {
    for (const key of keys) delete process.env[key]
    expect(redisConnection()).toEqual({ host: '127.0.0.1', port: 6379 })
    await configureHttp(app)
    process.env.PORT = '4000'
    process.env.HOST = '192.0.2.4'
    process.env.REDIS_HOST = 'cache.test'
    process.env.REDIS_PORT = '6380'
    expect(redisConnection()).toEqual({ host: 'cache.test', port: 6380 })
    await configureHttp(app)
    expect(app.listen.mock.calls.map((call) => call.arguments)).toEqual([
      [3000, '127.0.0.1'],
      [4000, '192.0.2.4'],
    ])
    expect(app.setGlobalPrefix.mock.calls[0]?.arguments).toEqual(['api'])
    expect(app.enableShutdownHooks.mock.callCount()).toBe(2)
  } finally {
    keys.forEach((key, index) => {
      const value = previous[index]
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    })
  }
})

test('supports authenticated TLS Redis and validates connection settings', () => {
  expect(
    redisConnection({
      REDIS_HOST: 'cache.example',
      REDIS_PORT: '6380',
      REDIS_USERNAME: 'default',
      REDIS_PASSWORD: 'local-test',
      REDIS_TLS: 'true',
    }),
  ).toEqual({
    host: 'cache.example',
    port: 6380,
    username: 'default',
    password: 'local-test',
    tls: { rejectUnauthorized: true },
  })
  expect(() => redisConnection({ REDIS_PORT: 'invalid' })).toThrow('REDIS_PORT')
  expect(() => redisConnection({ REDIS_TLS: 'invalid' })).toThrow('REDIS_TLS')
})
