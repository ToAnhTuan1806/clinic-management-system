import { defineConfig } from '@playwright/test'
import base from './playwright.config'

export default defineConfig({
  ...base,
  testMatch: '**/google-auth.google.ts',
  use: { ...base.use, baseURL: 'http://127.0.0.1:5182' },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 5182 --strictPort',
    url: 'http://127.0.0.1:5182/login',
    reuseExistingServer: false,
    env: {
      VITE_AUTH_MOCK: 'false',
      VITE_API_BASE_URL: 'http://127.0.0.1:5182',
      VITE_GOOGLE_CLIENT_ID: 'mock-client.apps.googleusercontent.com',
    },
  },
})
