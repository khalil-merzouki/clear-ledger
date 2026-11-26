import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { AppModule } from './app.module'

type HttpApplication = {
  setGlobalPrefix(prefix: string): unknown
  enableShutdownHooks(): unknown
  listen(port: number, host: string): Promise<unknown>
}

export async function configureHttp(app: HttpApplication) {
  app.setGlobalPrefix('api')
  app.enableShutdownHooks()
  await app.listen(
    Number(process.env.PORT ?? '3000'),
    process.env.HOST ?? '127.0.0.1',
  )
}

if (require.main === module) {
  NestFactory.create(AppModule)
    .then(configureHttp)
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
}
