/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string
  readonly VITE_AUTH_MOCK?: string
  readonly VITE_DIRECTORY_MOCK?: string
  readonly VITE_SCHEDULE_MOCK?: string
  readonly VITE_BOOKING_MOCK?: string
  readonly VITE_PATIENT_MOCK?: string
  readonly VITE_SERVICE_CATALOG_MOCK?: string
  readonly VITE_CHECKOUT_ENABLED?: string
  readonly VITE_CHECKOUT_MOCK?: string
  readonly VITE_PAYMENT_ENABLED?: string
  readonly VITE_PAYMENT_MOCK?: string
  readonly VITE_FINANCE_ENABLED?: string
  readonly VITE_FINANCE_MOCK?: string
  readonly VITE_D13_API_READY?: string
}
