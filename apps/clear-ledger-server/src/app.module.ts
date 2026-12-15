import {
  DepositOperationsController,
  MerchantDepositController,
} from './deposit/controllers'
import { MerchantCredentials } from './deposit/credentials'
import { DepositService } from './deposit/deposit.service'
import {
  createProofStorage,
  ProofService,
  PROOF_STORAGE,
} from './deposit/proofs'
import { ReconciliationService } from './deposit/reconciliation'
import {
  Controller,
  Get,
  Inject,
  Injectable,
  Module,
  ServiceUnavailableException,
  type OnApplicationShutdown,
} from '@nestjs/common'
import Redis, { type RedisOptions } from 'ioredis'
import { Pool, type PoolConfig } from 'pg'
import { IdentityController } from './user-management/identity.controller'
import { IdentityService } from './user-management/identity.service'
import {
  DATABASE,
  openIdentityDatabase,
  type IdentityDatabase,
} from './user-management/database'
import { ConfigurationController } from './merchant-configuration/configuration.controller'
import { ConfigurationService } from './merchant-configuration/configuration.service'
import { redisConnection } from './config'
import { DemoController } from './demo/demo.controller'
import { DemoService } from './demo/demo.service'
import { BankConnections } from './open-banking/connections'
import { OpenBankingController } from './open-banking/controller'
import { createBankProvider } from './open-banking/plaid'
import { BANK_PROVIDER } from './open-banking/provider'
import { SandboxDemo, SandboxDemoController } from './open-banking/sandbox-demo'
import { AiGovernanceController } from './ai-governance/controller'

const POSTGRES = Symbol('PostgreSQL')
const CACHE = Symbol('Redis')

type PostgresProbe = {
  query(statement: string): Promise<unknown>
  end(): Promise<void>
}
type RedisProbe = {
  ping(): Promise<string>
  disconnect(): void
}

type ReportsConnectionErrors = {
  on(event: 'error', listener: (error: Error) => void): unknown
}

export function createPostgres(
  connect: (options: PoolConfig) => PostgresProbe & ReportsConnectionErrors = (
    options,
  ) => new Pool(options),
) {
  const database = connect({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 1500,
    query_timeout: 1500,
  })
  database.on('error', (error) =>
    console.error('PostgreSQL connection failed', error.message),
  )
  return database
}

export function createCache(
  connect: (options: RedisOptions) => RedisProbe & ReportsConnectionErrors = (
    options,
  ) => new Redis(options),
) {
  const cache = connect({
    ...redisConnection(),
    connectTimeout: 1500,
    commandTimeout: 1500,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
  })
  cache.on('error', (error) =>
    console.error('Redis connection failed', error.message),
  )
  return cache
}

@Injectable()
export class Dependencies implements OnApplicationShutdown {
  constructor(
    @Inject(POSTGRES) private readonly database: PostgresProbe,
    @Inject(CACHE) private readonly cache: RedisProbe,
  ) {}

  async health() {
    const [postgres, redis] = await Promise.allSettled([
      this.database.query('SELECT 1'),
      this.cache.ping(),
    ])
    const checks = {
      postgres: postgres.status === 'fulfilled',
      redis: redis.status === 'fulfilled' && redis.value === 'PONG',
    }
    if (!checks.postgres || !checks.redis) {
      throw new ServiceUnavailableException({ status: 'unavailable', checks })
    }
    return { status: 'ok', checks }
  }

  async onApplicationShutdown() {
    this.cache.disconnect()
    await this.database.end()
  }
}

@Controller('health')
export class HealthController {
  constructor(
    @Inject(Dependencies) private readonly dependencies: Dependencies,
  ) {}

  @Get()
  health() {
    return this.dependencies.health()
  }
}

@Module({
  controllers: [
    HealthController,
    IdentityController,
    ConfigurationController,
    DepositOperationsController,
    MerchantDepositController,
    DemoController,
    OpenBankingController,
    SandboxDemoController,
    AiGovernanceController,
  ],
  providers: [
    Dependencies,
    ConfigurationService,
    DepositService,
    MerchantCredentials,
    ProofService,
    ReconciliationService,
    { provide: PROOF_STORAGE, useFactory: createProofStorage },
    { provide: DATABASE, useFactory: openIdentityDatabase },
    {
      provide: IdentityService,
      inject: [DATABASE],
      useFactory: (pool: IdentityDatabase) => new IdentityService(pool),
    },
    DemoService,
    BankConnections,
    SandboxDemo,
    { provide: BANK_PROVIDER, useFactory: createBankProvider },
    { provide: POSTGRES, useFactory: createPostgres },
    { provide: CACHE, useFactory: createCache },
  ],
})
export class AppModule {}
