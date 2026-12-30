import { ConflictException } from '@nestjs/common'
import {
  initializeIdentitySchema,
  openIdentityDatabase,
  transaction,
  type IdentityDatabase,
} from './database'
import { issueLink, type User } from './identity-store'
import { IdentityMail } from './mail'

export async function provisionFirstAdmin(
  pool: IdentityDatabase,
  merchant: { slug: string; name: string },
  email: string,
) {
  return transaction(pool, async (db) => {
    const inserted = await db.query<{ id: string }>(
      `
      INSERT INTO merchants (slug, name) VALUES ($1, $2)
      ON CONFLICT (slug) DO UPDATE SET slug = EXCLUDED.slug
      RETURNING id
    `,
      [merchant.slug, merchant.name],
    )
    const merchantId = inserted.rows[0].id
    const existing = await db.query<User>(
      "SELECT * FROM merchant_users WHERE merchant_id = $1 AND role = 'admin' ORDER BY created_at LIMIT 1 FOR UPDATE",
      [merchantId],
    )
    const admin = existing.rows[0]
    if (admin) {
      if (admin.email !== email)
        throw new ConflictException(
          'This merchant already has an administrator',
        )
      return admin.status === 'pending'
        ? issueLink(db, admin, 'activation')
        : null
    }
    const result = await db.query<User>(
      `
      INSERT INTO merchant_users (email, merchant_id, role) VALUES ($1, $2, 'admin')
      ON CONFLICT (email) DO NOTHING RETURNING *
    `,
      [email, merchantId],
    )
    if (!result.rowCount)
      throw new ConflictException('This email is unavailable')
    return issueLink(db, result.rows[0], 'activation')
  })
}

async function provisionDemo() {
  const pool = openIdentityDatabase()
  try {
    await initializeIdentitySchema(pool)
    const link = await provisionFirstAdmin(
      pool,
      { slug: 'northstar-demo', name: 'Northstar Commerce' },
      'admin@northstar.example',
    )
    const delivery =
      link &&
      (await new IdentityMail().link('activation', link.email, link.raw))
    if (delivery === 'retry')
      throw new Error(
        'Activation email failed. Rerun the support command to resend.',
      )
    console.log(
      link
        ? 'Activation email sent for admin@northstar.example'
        : 'The Northstar test administrator is already provisioned',
    )
  } finally {
    await pool.end()
  }
}

if (require.main === module) {
  provisionDemo().catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : 'Provisioning failed',
    )
    process.exitCode = 1
  })
}
