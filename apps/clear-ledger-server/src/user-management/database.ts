import { reconciliationMigration } from '../deposit/reconciliation-migration'
import { aiGovernanceMigration } from '../ai-governance/migration'
import { depositMigration } from '../deposit/migration'
import { Pool, type QueryResultRow } from 'pg'
import {
  activeReceivingAccountMigration,
  currencyReceivingAccountMigration,
  merchantConfigurationMigration,
} from '../merchant-configuration/migration'
import { userManagementMigration } from './migrations/0001-user-management'
import { merchantOnboardingMigration } from './migrations/0007-merchant-onboarding'
import { demoMigration } from '../demo/migration'
import {
  openBankingMigration,
  sandboxDemoMigration,
} from '../open-banking/migration'

export interface IdentityQuery {
  query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    parameters?: unknown[],
  ): Promise<{ rows: T[]; rowCount: number | null }>
}

export interface IdentityClient extends IdentityQuery {
  release(): void
}
export interface IdentityDatabase extends IdentityQuery {
  connect(): Promise<IdentityClient>
  end(): Promise<void>
}

export const DATABASE = Symbol('Identity and configuration database')
const migrations = [
  ['0001-user-management', userManagementMigration],
  ['0002-merchant-configuration', merchantConfigurationMigration],
  [
    '0003-active-receiving-account-constraints',
    activeReceivingAccountMigration,
  ],
  ['0004-deposit-management', depositMigration],
  ['0005-demo-workspaces', demoMigration],
  ['0006-currency-receiving-accounts', currencyReceivingAccountMigration],
  ['0007-merchant-onboarding', merchantOnboardingMigration],
  ['0008-open-banking', openBankingMigration],
  ['0009-sandbox-demo-items', sandboxDemoMigration],
  ['0010-deposit-reconciliation', reconciliationMigration],
  ['0011-ai-governance', aiGovernanceMigration],
] as const

export const openIdentityDatabase = () =>
  new Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 5000,
  })

export async function transaction<T>(
  pool: IdentityDatabase,
  operation: (db: IdentityClient) => Promise<T>,
) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const result = await operation(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    db.release()
  }
}

export async function migrateIdentity(pool: IdentityDatabase) {
  await transaction(pool, async (db) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(hashtext('clearledger-migrations'))",
    )
    await db.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY)',
    )
    for (const [version, migration] of migrations) {
      const existing = await db.query(
        'SELECT 1 FROM schema_migrations WHERE version = $1',
        [version],
      )
      if (!existing.rowCount) {
        await db.query(migration)
        await db.query('INSERT INTO schema_migrations (version) VALUES ($1)', [
          version,
        ])
      }
    }
  })
}

/** Kubernetes runs Goose before rollout; Compose retains startup migration. */
export async function initializeIdentitySchema(pool: IdentityDatabase) {
  const mode = process.env.DATABASE_MIGRATION_MODE ?? 'startup'
  if (mode === 'startup') return migrateIdentity(pool)
  if (mode !== 'external')
    throw new Error('DATABASE_MIGRATION_MODE must be startup or external')
  const result = await pool.query<{ version: string }>(
    'SELECT version FROM schema_migrations',
  )
  const applied = new Set(result.rows.map(({ version }) => version))
  if (migrations.some(([version]) => !applied.has(version)))
    throw new Error('Database migrations must be applied before startup')
}
