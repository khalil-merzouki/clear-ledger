import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { expect, test } from '@playwright/test'
import type { QueryResultRow } from 'pg'
import {
  initializeIdentitySchema,
  type IdentityDatabase,
} from '../src/user-management/database'

test('Goose baseline installs all required schema versions and is repeatable', async () => {
  const engine = new PGlite()
  const previous = process.env.DATABASE_MIGRATION_MODE
  const query: IdentityDatabase['query'] = async <T extends QueryResultRow>(
    sql: string,
    parameters?: unknown[],
  ) => {
    const result = await engine.query<T>(sql, parameters)
    return { rows: result.rows, rowCount: result.rows.length }
  }
  const db: IdentityDatabase = {
    query,
    connect: async () => ({ query, release() {} }),
    end: () => engine.close(),
  }
  try {
    process.env.DATABASE_MIGRATION_MODE = 'invalid'
    await expect(initializeIdentitySchema(db)).rejects.toThrow(
      'DATABASE_MIGRATION_MODE',
    )
    process.env.DATABASE_MIGRATION_MODE = 'external'
    await expect(initializeIdentitySchema(db)).rejects.toThrow()
    const baseline = await readFile(
      'migrations/20261218152105_baseline.sql',
      'utf8',
    )
    const up = baseline.split('-- +goose Down')[0]
    await engine.exec(up)
    await expect(initializeIdentitySchema(db)).resolves.toBeUndefined()
    await engine.exec(up)
    await expect(initializeIdentitySchema(db)).resolves.toBeUndefined()
    await engine.exec(
      "DELETE FROM schema_migrations WHERE version = '0011-ai-governance'",
    )
    await expect(initializeIdentitySchema(db)).rejects.toThrow(
      'Database migrations must be applied before startup',
    )
  } finally {
    if (previous === undefined) delete process.env.DATABASE_MIGRATION_MODE
    else process.env.DATABASE_MIGRATION_MODE = previous
    await db.end()
  }
})
