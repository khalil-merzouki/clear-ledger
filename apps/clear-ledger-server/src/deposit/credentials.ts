import { lockReconciliation } from './reconciliation-engine'
import {
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common'
import {
  DATABASE,
  transaction,
  type IdentityDatabase,
} from '../user-management/database'
import {
  checkGrant,
  forbidden,
  lockSession,
  operationKey,
  requireAdmin,
  throttle,
  type Session,
} from '../user-management/identity-store'
import { digest, token } from '../user-management/security'
import {
  logEvent,
  readPolicy,
  simulationEnabled,
  type Principal,
} from './store'
import type { Scope, SensitiveChange } from './schemas'

type AdminChange = Exclude<
  SensitiveChange,
  { depositId: string } | { action: 'dismiss-unmatched' }
>

@Injectable()
export class MerchantCredentials {
  constructor(@Inject(DATABASE) private readonly db: IdentityDatabase) {}

  async authorize(header: string | undefined, scope: Scope, address: string) {
    if (!/^Bearer cl_[A-Za-z0-9_-]{43}$/.test(header ?? ''))
      throw new UnauthorizedException('Merchant credentials required')
    if (scope === 'simulation:receipt' && !simulationEnabled())
      throw new ForbiddenException('Simulation is disabled')
    const hash = digest((header ?? '').slice(7))
    const result = await this.db.query<Principal>(
      `
      SELECT id, merchant_id, scopes FROM merchant_api_keys WHERE digest = $1 AND revoked_at IS NULL
    `,
      [hash],
    )
    const principal = result.rows[0]
    if (!principal) {
      await throttle(this.db, `merchant-api-invalid:${address}`, 120, 60)
      throw new UnauthorizedException('Merchant credentials required')
    }
    if (!principal.scopes.includes(scope))
      throw new ForbiddenException('Credential lacks the required scope')
    await throttle(
      this.db,
      `merchant-api:${principal.id}:${scope}`,
      scope === 'proof:upload' ? 30 : 180,
      60,
    )
    return principal
  }

  async settings(session: Session) {
    requireAdmin(session)
    if (session.is_demo) throw forbidden()
    const [keys, policy] = await Promise.all([
      this.db.query<{
        id: string
        label: string
        scopes: Scope[]
        createdAt: Date
        revokedAt: Date | null
      }>(
        `
        SELECT id, label, scopes, created_at AS "createdAt", revoked_at AS "revokedAt"
        FROM merchant_api_keys WHERE merchant_id = $1 ORDER BY created_at DESC
      `,
        [session.merchant_id],
      ),
      readPolicy(this.db, session.merchant_id),
    ])
    return { keys: keys.rows, policy, simulationEnabled: simulationEnabled() }
  }

  async change(session: Session, change: AdminChange, grant: string) {
    return transaction(this.db, async (db) => {
      const actor = await lockSession(db, session)
      requireAdmin(actor)
      if (actor.is_demo) throw forbidden()
      await checkGrant(
        db,
        grant,
        actor,
        operationKey({ kind: 'deposit-sensitive', change }),
      )
      let result: { secret?: string; id?: string } = {}
      if (change.action === 'set-policy') {
        await lockReconciliation(db, actor.merchant_id)
        await db.query(
          `
          INSERT INTO merchant_deposit_policies (merchant_id, policy) VALUES ($1, $2)
          ON CONFLICT (merchant_id) DO UPDATE SET policy = EXCLUDED.policy
        `,
          [actor.merchant_id, JSON.stringify(change.policy)],
        )
        await db.query(
          "UPDATE deposits SET reconciliation_checked_at = NULL WHERE merchant_id = $1 AND state NOT IN ('failed', 'rejected')",
          [actor.merchant_id],
        )
      } else {
        let settings: { label: string; scopes: Scope[] }
        if (change.action === 'create-key') settings = change
        else {
          const revoked = await db.query<{ label: string; scopes: Scope[] }>(
            `
            UPDATE merchant_api_keys SET revoked_at = now()
              WHERE merchant_id = $1 AND id = $2 AND revoked_at IS NULL RETURNING label, scopes
          `,
            [actor.merchant_id, change.keyId],
          )
          if (!revoked.rows[0])
            throw new ForbiddenException('Credential unavailable')
          settings = revoked.rows[0]
          result = { id: change.keyId }
        }
        if (change.action !== 'revoke-key') {
          if (
            settings.scopes.includes('simulation:receipt') &&
            !simulationEnabled()
          )
            throw new ForbiddenException('Simulation is disabled')
          const secret = 'cl_' + token()
          const created = await db.query<{ id: string }>(
            `
            INSERT INTO merchant_api_keys (merchant_id, label, scopes, digest, created_by)
              VALUES ($1, $2, $3, $4, $5) RETURNING id
          `,
            [
              actor.merchant_id,
              settings.label,
              settings.scopes,
              digest(secret),
              actor.id,
            ],
          )
          result = { secret, id: created.rows[0].id }
        }
      }
      await logEvent(
        db,
        actor.merchant_id,
        null,
        actor.email,
        change.action,
        result.id,
      )
      return result
    })
  }
}
