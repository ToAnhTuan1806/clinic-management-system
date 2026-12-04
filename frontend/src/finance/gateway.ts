import { apiClient } from '@/lib/api-client'
import { createFinanceApi } from './api'
import {
  FinanceError,
  isFinanceEnabled,
  isFinanceMock,
  type FinanceGateway,
} from './model'

const unavailable = async (): Promise<never> => {
  throw new FinanceError('API_NOT_CONFIGURED', 0)
}

export const pendingFinanceGateway: FinanceGateway = {
  mode: 'pending',
  getFinancialReport: unavailable,
}

export const financeGateway: FinanceGateway =
  import.meta.env.DEV && import.meta.env.VITE_FINANCE_MOCK === 'true'
    ? (await import('@/testing/finance-mock')).getFinanceMockBundle().finance
    : apiClient.defaults.baseURL
      ? createFinanceApi(apiClient)
      : pendingFinanceGateway

export { isFinanceEnabled, isFinanceMock }
