import { apiClient } from '@/lib/api-client'
import { FinanceError } from '@/finance/model'
import { createBillingApi } from './api'
import type { BillingGateway } from './model'

const unavailable = async (): Promise<never> => {
  throw new FinanceError('API_NOT_CONFIGURED', 0)
}

export const pendingBillingGateway: BillingGateway = {
  mode: 'pending',
  getByAppointment: unavailable,
  createForAppointment: unavailable,
  issueForAppointment: unavailable,
  list: unavailable,
  get: unavailable,
  listBillReceipts: unavailable,
  getReceipt: unavailable,
  recordBillReceipt: unavailable,
}

export const billingGateway: BillingGateway =
  import.meta.env.DEV && import.meta.env.VITE_FINANCE_MOCK === 'true'
    ? (await import('@/testing/finance-mock')).getFinanceMockBundle().billing
    : apiClient.defaults.baseURL
      ? createBillingApi(apiClient)
      : pendingBillingGateway
