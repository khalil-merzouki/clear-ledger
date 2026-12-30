import { z } from 'zod'
import {
  initializeIdentitySchema,
  openIdentityDatabase,
} from '../user-management/database'
import {
  aiOperatorStatistics,
  recoverExpiredAiExecutions,
  updateAiQuotas,
} from './ledger'

const count = z.string().regex(/^\d+$/).transform(Number)
const argumentsSchema = z.union([
  z.tuple([
    z.literal('stats'),
    z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .optional(),
  ]),
  z.tuple([
    z.literal('set-quota'),
    z.enum(['guest', 'registered']),
    count.pipe(z.number().int().min(0).max(10_000)),
    count.pipe(z.number().int().min(0).max(10_000)),
    count.pipe(z.number().int().min(0).max(100)),
  ]),
])

async function main() {
  const args = argumentsSchema.safeParse(process.argv.slice(2))
  if (!args.success)
    throw new Error(
      'Usage: ai:governance stats [YYYY-MM] | set-quota <guest|registered> <investigations> <proofs> <concurrent>',
    )
  const pool = openIdentityDatabase()
  try {
    await initializeIdentitySchema(pool)
    await recoverExpiredAiExecutions(pool)
    const command = args.data
    const result =
      command[0] === 'stats'
        ? await aiOperatorStatistics(pool, command[1])
        : await updateAiQuotas(pool, command[1], {
            reconciliation: command[2],
            proof: command[3],
            concurrent: command[4],
          })
    console.log(JSON.stringify(result, null, 2))
  } finally {
    await pool.end()
  }
}

if (require.main === module)
  main().catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : 'AI governance command failed',
    )
    process.exitCode = 1
  })
