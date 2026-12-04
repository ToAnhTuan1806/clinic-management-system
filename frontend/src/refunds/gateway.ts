import { apiClient } from '@/lib/api-client'
import { FinanceError } from '@/finance/model'
import { createRefundApi } from './api'
import type { RefundGateway } from './model'

const unavailable = async (): Promise<never> => {
  throw new FinanceError('API_NOT_CONFIGURED', 0)
}

export const pendingRefundGateway: RefundGateway = {
  mode: 'pending',
  getCancellationPreview: unavailable,
  listByAppointment: unavailable,
  list: unavailable,
  get: unavailable,
  createFromReceipt: unavailable,
  approve: unavailable,
  complete: unavailable,
  markReview: unavailable,
  listReconciliationQueue: unavailable,
  getReceiptRefundEligibility: unavailable,
}

export const refundGateway: RefundGateway =
  import.meta.env.DEV && import.meta.env.VITE_FINANCE_MOCK === 'true'
    ? (await import('@/testing/finance-mock')).getFinanceMockBundle().refunds
    : apiClient.defaults.baseURL
      ? createRefundApi(apiClient)
      : pendingRefundGateway
