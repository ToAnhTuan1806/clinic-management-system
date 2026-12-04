import { apiClient } from '@/lib/api-client'
import { createPaymentApi } from './api'
import { PaymentError, type PaymentGateway } from './model'

export const isPaymentEnabled = import.meta.env.VITE_PAYMENT_ENABLED === 'true'

// DEV/test explicit opt-in only; never enabled or bundled in production builds.
export const isPaymentMock =
  import.meta.env.DEV && import.meta.env.VITE_PAYMENT_MOCK === 'true'

// Only an unconfigured API origin is pending. A failed real request never falls back to mock.
const unavailable = async (): Promise<never> => {
  throw new PaymentError('API_NOT_CONFIGURED', 0)
}

export const pendingPaymentGateway: PaymentGateway = {
  mode: 'pending',
  getByAppointment: unavailable,
  get: unavailable,
  list: unavailable,
  requestReconciliation: unavailable,
}

export const paymentGateway: PaymentGateway = isPaymentMock
  ? (await import('@/testing/payment-mock')).createPaymentMock()
  : apiClient.defaults.baseURL
    ? createPaymentApi(apiClient)
    : pendingPaymentGateway
