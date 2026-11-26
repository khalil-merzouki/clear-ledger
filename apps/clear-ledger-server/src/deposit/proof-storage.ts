import { connect } from 'node:net'
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'

export const proofLimit = 10 * 1024 * 1024
export type ProofType = 'application/pdf' | 'image/jpeg' | 'image/png'

export function detectProof(buffer: Buffer): ProofType | undefined {
  if (buffer.length < 12 || buffer.length > proofLimit) return
  if (
    buffer.subarray(0, 5).toString() === '%PDF-' &&
    buffer.subarray(-1024).toString().includes('%%EOF')
  )
    return 'application/pdf'
  if (
    buffer.subarray(0, 3).equals(Buffer.from([255, 216, 255])) &&
    buffer.subarray(-2).equals(Buffer.from([255, 217]))
  )
    return 'image/jpeg'
  if (
    buffer
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    buffer.subarray(-8, -4).toString() === 'IEND'
  )
    return 'image/png'
}

export interface ProofStorage {
  put(key: string, bytes: Buffer, type: ProofType): Promise<void>
  get(key: string): Promise<Buffer>
  remove(key: string): Promise<void>
}

export class PrivateProofStorage implements ProofStorage {
  private readonly bucket = process.env.PROOF_S3_BUCKET ?? 'clearledger-proofs'
  private readonly client = new S3Client({
    region: process.env.AWS_REGION ?? 'us-east-1',
    endpoint: process.env.PROOF_S3_ENDPOINT,
    forcePathStyle: Boolean(process.env.PROOF_S3_ENDPOINT),
  })
  private ready?: Promise<unknown>

  private setup() {
    if (process.env.PROOF_CREATE_BUCKET !== 'true') return
    this.ready ??= this.client
      .send(new CreateBucketCommand({ Bucket: this.bucket }), {
        abortSignal: AbortSignal.timeout(10_000),
      })
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === 'BucketAlreadyOwnedByYou')
          return
        this.ready = undefined
        throw error
      })
    return this.ready
  }

  async put(key: string, bytes: Buffer, type: ProofType) {
    await this.setup()
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: bytes,
        ContentType: type,
      }),
      { abortSignal: AbortSignal.timeout(20_000) },
    )
  }

  async get(key: string) {
    const result = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      { abortSignal: AbortSignal.timeout(20_000) },
    )
    if (!result.Body) throw new Error('Proof object is unavailable')
    return Buffer.from(await result.Body.transformToByteArray())
  }

  async remove(key: string) {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
      { abortSignal: AbortSignal.timeout(10_000) },
    )
  }
}

export async function scanProof(bytes: Buffer) {
  const host = process.env.PROOF_SCANNER_HOST
  if (!host) throw new Error('Proof scanner is unconfigured')
  return new Promise<boolean>((resolve, reject) => {
    const socket = connect({
      host,
      port: Number(process.env.PROOF_SCANNER_PORT ?? 3310),
    })
    let response = ''
    socket.setTimeout(25_000)
    socket.on('timeout', () =>
      socket.destroy(new Error('Proof scan timed out')),
    )
    socket.on('error', reject)
    socket.on('data', (chunk) => {
      response += chunk.toString()
      if (response.length > 4096)
        socket.destroy(new Error('Invalid scanner response'))
    })
    socket.on('close', () => {
      const verdict = response.split('\0')[0].trim()
      if (verdict === 'stream: OK') resolve(true)
      else if (/^stream: .+ FOUND$/.test(verdict)) resolve(false)
      else reject(new Error('Proof scanner did not return a verdict'))
    })
    socket.on('connect', () => {
      const length = Buffer.alloc(4)
      length.writeUInt32BE(bytes.length)
      socket.write('zINSTREAM\0')
      socket.write(length)
      socket.write(bytes)
      socket.write(Buffer.alloc(4))
    })
  })
}
