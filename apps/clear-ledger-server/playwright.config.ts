import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './.test-build/tests',
  testMatch: '**/*.spec.js',
  reporter: 'list',
})
