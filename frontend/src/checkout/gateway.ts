import { apiClient } from '@/lib/api-client'
import { createCheckoutApi } from './api'
import { CheckoutError, type CheckoutGateway } from './model'

export const isCheckoutEnabled =
  import.meta.env.VITE_CHECKOUT_ENABLED === 'true'

// DEV/test explicit opt-in only; never enabled in production builds.
export const isCheckoutMock =
  import.meta.env.DEV && import.meta.env.VITE_CHECKOUT_MOCK === 'true'

// Only an unconfigured API origin is pending. A failed real request never falls back to mock.
const unavailable = async (): Promise<never> => {
  throw new CheckoutError('API_NOT_CONFIGURED', 0)
}

export const pendingCheckoutGateway: CheckoutGateway = {
  mode: 'pending',
  create: unavailable,
  get: unavailable,
}

export const checkoutGateway: CheckoutGateway = isCheckoutMock
  ? (await import('@/testing/checkout-mock')).createCheckoutMock()
  : apiClient.defaults.baseURL
    ? createCheckoutApi(apiClient)
    : pendingCheckoutGateway
