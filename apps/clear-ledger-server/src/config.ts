export function redisConnection(env = process.env) {
  const port = Number(env.REDIS_PORT ?? '6379')
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('REDIS_PORT must be a valid TCP port')
  if (env.REDIS_TLS && !['true', 'false'].includes(env.REDIS_TLS))
    throw new Error('REDIS_TLS must be true or false')
  return {
    host: env.REDIS_HOST ?? '127.0.0.1',
    port,
    ...(env.REDIS_USERNAME ? { username: env.REDIS_USERNAME } : {}),
    ...(env.REDIS_PASSWORD ? { password: env.REDIS_PASSWORD } : {}),
    ...(env.REDIS_TLS === 'true' ? { tls: { rejectUnauthorized: true } } : {}),
  }
}
