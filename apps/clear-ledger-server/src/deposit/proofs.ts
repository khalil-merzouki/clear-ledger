import { createHash, randomUUID } from 'node:crypto'
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common'
import {
  DATABASE,
  transaction,
  type IdentityDatabase,
  type IdentityQuery,
} from '../user-management/database'
import { lockSession, type Session } from '../user-management/identity-store'
import { PaidAiExecution } from '../ai-governance/execution'
import {
  admitAiExecution,
  settleAiExecution,
  type Reservation,
} from '../ai-governance/ledger'
import {
  openAiPlan,
  recoveryGraceMs,
  type OpenAiPlan,
} from '../ai-governance/models'
import { assessProof } from './proof-assessment'
import {
  detectProof,
  PrivateProofStorage,
  scanProof,
  type ProofStorage,
  type ProofType,
} from './proof-storage'
import {
  depositById,
  logEvent,
  principalLock,
  readPolicy,
  transition,
  type Principal,
} from './store'
import { trust } from './schemas'

export const PROOF_STORAGE = Symbol('Proof object storage')
interface ProofRow {
  id: string
  deposit_id: string
  fingerprint: string
  content_type: ProofType
  status: string
  outcome: string | null
  attempts: number
  ai_attempt: number
  created_at: Date
  merchant_id: string
}

const proofObject = (id: string) => `proofs/${id}`
const publicProof = (row: ProofRow) => ({
  id: row.id,
  status: row.status,
  createdAt: row.created_at,
  outcome: row.outcome,
})

async function newestClean(db: IdentityQuery, deposit: string) {
  const result = await db.query<{ id: string }>(
    `
    SELECT id FROM deposit_proofs WHERE deposit_id = $1 AND status IN ('clean','assessed','assessment-error')
    ORDER BY created_at DESC, id DESC LIMIT 1
  `,
    [deposit],
  )
  return result.rows[0]?.id
}

@Injectable()
export class ProofService {
  constructor(
    @Inject(DATABASE) private readonly db: IdentityDatabase,
    @Inject(PROOF_STORAGE) private readonly storage: ProofStorage,
  ) {}

  async upload(key: Principal, id: string, bytes: Buffer, declared?: string) {
    const type = detectProof(bytes)
    if (!type || type !== declared)
      throw new BadRequestException(
        'Upload a valid JPEG, PNG, or PDF up to 10 MiB',
      )
    await depositById(this.db, key.merchant_id, id)
    const fingerprint = createHash('sha256').update(bytes).digest('hex')
    const prior = await this.db.query<ProofRow>(
      'SELECT * FROM deposit_proofs WHERE deposit_id = $1 AND fingerprint = $2',
      [id, fingerprint],
    )
    if (prior.rows[0]) return publicProof(prior.rows[0])
    const proof = randomUUID()
    try {
      await this.storage.put(proofObject(proof), bytes, type)
    } catch {
      throw new ServiceUnavailableException(
        'Proof storage is temporarily unavailable',
      )
    }
    try {
      const saved = await transaction(this.db, async (db) => {
        await principalLock(db, key, 'proof:upload')
        const row = await depositById(db, key.merchant_id, id, true)
        const previous = await db.query<ProofRow>(
          'SELECT * FROM deposit_proofs WHERE deposit_id = $1 AND fingerprint = $2',
          [id, fingerprint],
        )
        if (previous.rows[0]) return previous.rows[0]
        if (row.state !== 'created')
          throw new ConflictException(
            'Proof can only be submitted for a created deposit',
          )
        const count = await db.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM deposit_proofs WHERE deposit_id = $1 AND status <> 'rejected'",
          [id],
        )
        if (count.rows[0].count >= 3)
          throw new ConflictException('This deposit already has three proofs')
        const inserted = await db.query<ProofRow>(
          `
          INSERT INTO deposit_proofs (id,deposit_id,fingerprint,content_type,size_bytes) VALUES ($1,$2,$3,$4,$5) RETURNING *
        `,
          [proof, id, fingerprint, type, bytes.length],
        )
        await logEvent(
          db,
          key.merchant_id,
          id,
          `api:${key.id}`,
          'proof-quarantined',
        )
        return inserted.rows[0]
      })
      if (saved.id !== proof) await this.discard(proof)
      return publicProof(saved)
    } catch (error) {
      await this.discard(proof)
      throw error
    }
  }

  private async discard(id: string) {
    try {
      await this.storage.remove(proofObject(id))
    } catch {
      console.error('Proof cleanup failed', id)
    }
  }

  async lookup(merchant: string, deposit: string, proof: string) {
    const result = await this.db.query<ProofRow>(
      `
      SELECT p.* FROM deposit_proofs p JOIN deposits d ON d.id = p.deposit_id
      WHERE d.merchant_id = $1 AND d.id = $2 AND p.id = $3
    `,
      [merchant, deposit, proof],
    )
    if (!result.rows[0]) throw new NotFoundException('Proof unavailable')
    return publicProof(result.rows[0])
  }

  async download(session: Session, deposit: string, proof: string) {
    const result = await this.db.query<ProofRow>(
      `
      SELECT p.* FROM deposit_proofs p JOIN deposits d ON d.id = p.deposit_id
      WHERE d.merchant_id = $1 AND d.id = $2 AND p.id = $3 AND p.status IN ('clean','assessed','assessment-error')
    `,
      [session.merchant_id, deposit, proof],
    )
    if (!result.rows[0]) throw new NotFoundException('Proof unavailable')
    if (session.is_demo) {
      return {
        type: 'application/pdf',
        bytes: Buffer.from(
          '%PDF-1.1\n1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 120] /Contents 4 0 R >>endobj\n4 0 obj<< /Length 76 >>stream\nBT /F1 14 Tf 24 72 Td (SYNTHETIC CLEARLEDGER DEMO) Tj 0 -24 Td (No payment was made.) Tj ET\nendstream endobj\ntrailer<< /Root 1 0 R >>\n%%EOF',
        ),
      }
    }
    return {
      type: result.rows[0].content_type,
      bytes: await this.storage.get(proofObject(proof)),
    }
  }

  async retry(session: Session, deposit: string, proof: string) {
    return transaction(this.db, async (db) => {
      const actor = await lockSession(db, session)
      if (actor.is_demo)
        throw new ForbiddenException('Proof retry is unavailable in the demo')
      await depositById(db, actor.merchant_id, deposit, true)
      const result = await db.query(
        `
        UPDATE deposit_proofs SET status = CASE WHEN status = 'scan-error' THEN 'quarantined' ELSE 'clean' END,
            attempts = 0, next_attempt_at = now(), ai_attempt = ai_attempt + 1,
            ai_block_reason = NULL, assessment = NULL
        WHERE deposit_id = $1 AND id = $2 AND status IN ('scan-error','assessment-error')
      `,
        [deposit, proof],
      )
      if (!result.rowCount)
        throw new NotFoundException('Proof unavailable for retry')
      await logEvent(
        db,
        actor.merchant_id,
        deposit,
        actor.email,
        'proof-requeued',
      )
      return { queued: true }
    })
  }

  private reserveAssessment(proof: ProofRow, plan: OpenAiPlan) {
    return transaction(this.db, async (db) => {
      await depositById(db, proof.merchant_id, proof.deposit_id, true)
      const { rowCount } = await db.query(
        `SELECT 1 FROM deposit_proofs WHERE id = $1 AND status = 'clean'
         AND ai_attempt = $2 AND next_attempt_at <= now() FOR UPDATE`,
        [proof.id, proof.ai_attempt],
      )
      if (!rowCount) return
      const admission = await admitAiExecution(
        db,
        proof.merchant_id,
        'proof',
        proof.id,
        proof.ai_attempt,
        plan,
      )
      switch (admission.kind) {
        case 'admitted':
          await db.query(
            'UPDATE deposit_proofs SET next_attempt_at = $2 WHERE id = $1',
            [
              proof.id,
              new Date(
                admission.reservation.deadline.getTime() + recoveryGraceMs,
              ),
            ],
          )
          return admission.reservation
        case 'busy':
          await db.query(
            'UPDATE deposit_proofs SET next_attempt_at = $2 WHERE id = $1',
            [proof.id, admission.retryAt],
          )
          return
        case 'budget':
        case 'quota':
          await db.query(
            `UPDATE deposit_proofs SET status = 'assessment-error', ai_block_reason = $2,
              assessment = 'Automatic AI proof assessment is paused. You can review this proof manually.'
             WHERE id = $1`,
            [proof.id, admission.kind],
          )
          await logEvent(
            db,
            proof.merchant_id,
            proof.deposit_id,
            'proof-assessment',
            'proof-assessment-paused',
          )
          return
        case 'unavailable':
        case 'duplicate':
          await db.query(
            `UPDATE deposit_proofs SET status = 'assessment-error',
              assessment = 'AI proof assessment could not finish. You can review the proof or retry.'
             WHERE id = $1`,
            [proof.id],
          )
          await logEvent(
            db,
            proof.merchant_id,
            proof.deposit_id,
            'proof-worker',
            'proof-processing-error',
          )
      }
    })
  }

  async process(id: string, scan = scanProof, assess = assessProof) {
    const result = await this.db.query<ProofRow>(
      `
      SELECT p.*, d.merchant_id FROM deposit_proofs p JOIN deposits d ON d.id = p.deposit_id
      WHERE p.id = $1 AND p.status IN ('quarantined','clean') AND next_attempt_at <= now()
    `,
      [id],
    )
    const proof = result.rows[0]
    if (!proof) return
    let reservation: Reservation | undefined
    try {
      const bytes = await this.storage.get(proofObject(id))
      if (
        detectProof(bytes) !== proof.content_type ||
        createHash('sha256').update(bytes).digest('hex') !== proof.fingerprint
      )
        throw new Error('Stored proof does not match the accepted upload')
      const deposit = await depositById(
        this.db,
        proof.merchant_id,
        proof.deposit_id,
      )
      if (proof.status === 'quarantined') {
        const clean = await scan(bytes)
        const accepted = await transaction(this.db, async (db) => {
          const row = await depositById(
            db,
            proof.merchant_id,
            proof.deposit_id,
            true,
          )
          const changed = await db.query(
            `
            UPDATE deposit_proofs SET status = $2, attempts = 0, next_attempt_at = now()
            WHERE id = $1 AND status = 'quarantined' AND attempts = $3
          `,
            [id, clean ? 'clean' : 'rejected', proof.attempts],
          )
          if (!changed.rowCount) return false
          if (
            clean &&
            row.state === 'created' &&
            (await newestClean(db, row.id)) === id
          )
            await db.query(
              'UPDATE deposits SET version = version + 1 WHERE id = $1',
              [row.id],
            )
          await logEvent(
            db,
            row.merchant_id,
            row.id,
            'proof-scanner',
            clean ? 'proof-clean' : 'proof-rejected',
          )
          return true
        })
        if (!clean && accepted) await this.discard(id)
        return
      }
      const plan =
        process.env.PROOF_AI_PROVIDER === 'openai' && openAiPlan('proof')
      if (plan) {
        reservation = await this.reserveAssessment(proof, plan)
        if (!reservation) return
      }
      const execution = reservation && new PaidAiExecution(this.db, reservation)
      const outcome = await assess(
        bytes,
        proof.content_type,
        deposit,
        execution,
      )
      execution?.checkDeadline()
      if (reservation)
        await settleAiExecution(this.db, reservation.id, 'complete')
      await transaction(this.db, async (db) => {
        const row = await depositById(
          db,
          proof.merchant_id,
          proof.deposit_id,
          true,
        )
        const changed = await db.query(
          `UPDATE deposit_proofs SET status = 'assessed', outcome = $2, assessment = $3
           WHERE id = $1 AND status = 'clean' AND attempts = $4 AND ai_attempt = $5`,
          [
            id,
            outcome.outcome,
            outcome.reason,
            proof.attempts,
            proof.ai_attempt,
          ],
        )
        if (!changed.rowCount) return
        await logEvent(
          db,
          row.merchant_id,
          row.id,
          'proof-assessment',
          'proof-assessed',
          outcome.outcome,
        )
        if (
          outcome.outcome !== 'credible' ||
          row.state !== 'created' ||
          row.version !== deposit.version ||
          (await newestClean(db, row.id)) !== id
        )
          return
        const policy = (await readPolicy(db, row.merchant_id)).auto[
          row.currency
        ]
        const trusted = trust.safeParse(row.trust)
        if (
          policy &&
          trusted.success &&
          policy.trust.includes(trusted.data) &&
          Number(row.amount_minor) <= policy.maxMinor
        )
          await transition(
            db,
            row,
            'pre-confirmed',
            'proof-assessment',
            'Credible proof under the merchant policy',
          )
      })
    } catch {
      if (reservation) {
        await settleAiExecution(this.db, reservation.id, 'failed')
        await transaction(this.db, async (db) => {
          await depositById(db, proof.merchant_id, proof.deposit_id, true)
          const { rowCount } = await db.query(
            `UPDATE deposit_proofs SET status = 'assessment-error',
              assessment = 'AI proof assessment could not finish. You can review the proof or retry.'
             WHERE id = $1 AND status = 'clean' AND ai_attempt = $2`,
            [id, proof.ai_attempt],
          )
          if (rowCount)
            await logEvent(
              db,
              proof.merchant_id,
              proof.deposit_id,
              'proof-worker',
              'proof-processing-error',
            )
        })
        return
      }
      await transaction(this.db, async (db) => {
        const failed = await db.query(
          `
          UPDATE deposit_proofs SET attempts = attempts + 1, next_attempt_at = now() + (attempts + 1) * interval '30 seconds',
            status = CASE WHEN attempts >= 4 THEN $3 ELSE status END
          WHERE id = $1 AND status = $2 AND attempts = $4 AND ai_attempt = $5
        `,
          [
            id,
            proof.status,
            proof.status === 'quarantined' ? 'scan-error' : 'assessment-error',
            proof.attempts,
            proof.ai_attempt,
          ],
        )
        if (failed.rowCount && proof.attempts >= 4)
          await logEvent(
            db,
            proof.merchant_id,
            proof.deposit_id,
            'proof-worker',
            'proof-processing-error',
          )
      })
      console.error('Proof processing failed', id, proof.status)
    }
  }
}

export function createProofStorage() {
  return new PrivateProofStorage()
}
