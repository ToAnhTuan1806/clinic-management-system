import { defineConfig } from '@playwright/test'
import base from './playwright.config'

export default defineConfig({
  ...base,
  testMatch: '**/checkout.checkout.ts',
  use: { ...base.use, baseURL: 'http://127.0.0.1:5183' },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 5183 --strictPort',
    url: 'http://127.0.0.1:5183/login',
    reuseExistingServer: false,
    env: {
      VITE_AUTH_MOCK: 'true',
      VITE_DIRECTORY_MOCK: 'true',
      VITE_SCHEDULE_MOCK: 'true',
      VITE_BOOKING_MOCK: 'true',
      VITE_PATIENT_MOCK: 'true',
      VITE_SERVICE_CATALOG_MOCK: 'true',
      VITE_CHECKOUT_ENABLED: 'true',
      VITE_CHECKOUT_MOCK: 'true',
      VITE_PAYMENT_ENABLED: 'true',
      VITE_PAYMENT_MOCK: 'true',
      VITE_FINANCE_ENABLED: 'true',
      VITE_FINANCE_MOCK: 'true',
      VITE_D13_API_READY: 'false',
    },
  },
})
