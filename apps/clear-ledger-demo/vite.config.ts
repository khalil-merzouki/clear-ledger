import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { demoApi, demoPort, demoTestPort } from './server/api'

export default defineConfig(({ mode }) => {
  const port = mode === 'test' ? demoTestPort : demoPort
  const listener = {
    host: process.env.DEMO_HOST || '127.0.0.1',
    port,
    strictPort: true,
    allowedHosts: process.env.DEMO_PUBLIC_HOST
      ? [process.env.DEMO_PUBLIC_HOST]
      : [],
  }
  return {
    plugins: [react(), demoApi(loadEnv(mode, process.cwd(), 'DEMO_'), port)],
    server: listener,
    preview: listener,
  }
})
