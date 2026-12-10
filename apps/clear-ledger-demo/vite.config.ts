import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { demoApi, demoPort } from './server/api'

export default defineConfig(({ mode }) => {
  const listener = {
    host: process.env.DEMO_HOST || '127.0.0.1',
    port: demoPort,
    strictPort: true,
  }
  return {
    plugins: [react(), demoApi(loadEnv(mode, process.cwd(), 'DEMO_'))],
    server: listener,
    preview: listener,
  }
})
