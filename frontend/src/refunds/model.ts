import type { AppointmentStatus, CancellationType } from '@/booking/model'
import {
  FinanceError,
  financeErrorMessage,
  formatExactVndCurrency,
  formatVndCurrency,
  isIsoInstant,
  validArbitraryVnd,
  validBigIntId,
  validCanonicalVnd,
} from '@/finance/model'

export const REFUND_STATUSES = [
  'REQUESTED',
  'APPROVED',
  'COMPLETED',
  'REVIEW',
] as const
export type RefundStatus = (typeof REFUND_STATUSES)[number]

export const REFUND_REASONS = [
  'PATIENT_CANCELLATION',
  'CLINIC_CANCELLATION',
  'LATE_PAYMENT',
  'AMOUNT_MISMATCH',
  'OVERPAYMENT',
] as const
export type RefundReason = (typeof REFUND_REASONS)[number]

export const MANUAL_RECEIPT_REFUND_REASONS = [
  'LATE_PAYMENT',
  'AMOUNT_MISMATCH',
  'OVERPAYMENT',
] as const
export type ManualReceiptRefundReason =
  (typeof MANUAL_RECEIPT_REFUND_REASONS)[number]

export const REFUND_ELIGIBILITY_BLOCKED_REASONS = [
  'FINANCIAL_ALLOCATION_CONFLICT',
  'REFUND_NOT_ELIGIBLE',
  'REFUND_AMOUNT_EXCEEDED',
] as const
export type RefundEligibilityBlockedReason =
  (typeof REFUND_ELIGIBILITY_BLOCKED_REASONS)[number]

export interface RefundEligibility {
  receiptId: string
  amountVnd: string
  allocatedVnd: string
  reservedRefundVnd: string
  completedRefundVnd: string
  refundableVnd: string
  canRefund: boolean
  blockedReason: RefundEligibilityBlockedReason | null
}

export const RECONCILIATION_RECORD_TYPES = [
  'PAYMENT',
  'WEBHOOK',
  'RECEIPT',
] as const
export type ReconciliationRecordType =
  (typeof RECONCILIATION_RECORD_TYPES)[number]

export interface CancellationPreview {
  appointmentId: string
  appointmentStatus: AppointmentStatus
  appointmentVersion: number
  cancellationType: CancellationType
  policyVersion: string | null
  refundAnchorStartAt: string | null
  serverNow: string
  eligibleDepositVnd: string
  refundPercent: number
  refundAmountVnd: string
  retainedAmountVnd: string
  canCancel: boolean
  blockedReason: string | null
}

export interface RefundRecord {
  id: string
  receiptId: string
  appointmentId: string | null
  paymentId: string | null
  amountVnd: string
  status: RefundStatus
  reason: RefundReason
  policyVersion: string | null
  reviewReason: string | null
  requestedAt: string
  approvedAt: string | null
  completedAt: string | null
  createdAt: string
  version: number
}

export interface RefundPage {
  items: RefundRecord[]
  page: number
  size: number
  totalElements: number
  totalPages: number
}

export interface RefundListQuery {
  page: number
  size: number
  status?: RefundStatus | ''
  appointmentId?: string
}

export interface ReceiptRefundInput {
  amountVnd: string
  reason: ManualReceiptRefundReason
  requestKey: string
}

export interface RefundApprovalInput {
  expectedVersion: number
}

export interface RefundCompletionInput {
  expectedVersion: number
  transferReference: string
  requestKey: string
}

export interface RefundReviewInput {
  expectedVersion: number
  reason: string
}

export interface ReconciliationQueueItem {
  recordType: ReconciliationRecordType
  recordId: string
  paymentId: string | null
  reviewReason: string | null
  createdAt: string
}

export interface ReconciliationQueuePage {
  items: ReconciliationQueueItem[]
  page: number
  size: number
  totalElements: number
  totalPages: number
}

export interface RefundGateway {
  mode: 'pending' | 'mock' | 'real'
  getCancellationPreview(
    appointmentId: string,
    cancellationType?: CancellationType,
    signal?: AbortSignal,
  ): Promise<CancellationPreview>
  listByAppointment(
    appointmentId: string,
    signal?: AbortSignal,
  ): Promise<RefundRecord[]>
  list(query: RefundListQuery, signal?: AbortSignal): Promise<RefundPage>
  get(id: string, signal?: AbortSignal): Promise<RefundRecord>
  createFromReceipt(
    receiptId: string,
    input: ReceiptRefundInput,
    signal?: AbortSignal,
  ): Promise<{ refund: RefundRecord; replayed: boolean }>
  approve(
    id: string,
    input: RefundApprovalInput,
    signal?: AbortSignal,
  ): Promise<RefundRecord>
  complete(
    id: string,
    input: RefundCompletionInput,
    signal?: AbortSignal,
  ): Promise<RefundRecord>
  markReview(
    id: string,
    input: RefundReviewInput,
    signal?: AbortSignal,
  ): Promise<RefundRecord>
  listReconciliationQueue(
    page: number,
    size: number,
    signal?: AbortSignal,
  ): Promise<ReconciliationQueuePage>
  getReceiptRefundEligibility(
    receiptId: string,
    signal?: AbortSignal,
  ): Promise<RefundEligibility>
}

export const refundStatusLabels: Record<RefundStatus, string> = {
  REQUESTED: 'Chờ duyệt hoàn tiền',
  APPROVED: 'Đã duyệt, chờ chuyển tiền',
  COMPLETED: 'Đã hoàn tiền',
  REVIEW: 'Cần đối soát hoàn tiền',
}

export const refundReasonLabels: Record<RefundReason, string> = {
  PATIENT_CANCELLATION: 'Bệnh nhân hủy lịch khám',
  CLINIC_CANCELLATION: 'Phòng khám chủ động hủy lịch',
  LATE_PAYMENT: 'Tiền chuyển muộn sau khi giữ chỗ hết hạn',
  AMOUNT_MISMATCH: 'Số tiền nhận được không khớp đặt cọc',
  OVERPAYMENT: 'Khoản tiền dư cần hoàn trả',
}

export const cancellationTypeLabels: Record<CancellationType, string> = {
  PATIENT_REQUEST: 'Hủy theo yêu cầu bệnh nhân',
  CLINIC_INITIATED: 'Phòng khám chủ động hủy',
}

export const reconciliationRecordTypeLabels: Record<
  ReconciliationRecordType,
  string
> = {
  PAYMENT: 'Đơn thanh toán',
  WEBHOOK: 'Sự kiện webhook',
  RECEIPT: 'Biên nhận đã xác minh',
}

export const refundEligibilityBlockedLabels: Record<
  RefundEligibilityBlockedReason,
  string
> = {
  FINANCIAL_ALLOCATION_CONFLICT:
    'Xung đột phân bổ tài chính trên biên nhận — tạm khóa hoàn tiền để kiểm tra.',
  REFUND_NOT_ELIGIBLE:
    'Biên nhận không thuộc diện hoàn tiền thủ công (chỉ áp dụng cho biên nhận MOCK/PAYOS ở trạng thái REVIEW; không áp dụng cho tiền cọc APPLIED hoặc phiếu thu tiền mặt/chuyển khoản thủ công).',
  REFUND_AMOUNT_EXCEEDED:
    'Biên nhận không còn số dư khả dụng để lập thêm yêu cầu hoàn tiền.',
}

/** Allowed state transitions strictly per S4-06 frozen contract. */
export const canApproveRefund = (status: RefundStatus) => status === 'REQUESTED'
export const canCompleteRefund = (status: RefundStatus) =>
  status === 'APPROVED' || status === 'REVIEW'
export const canMarkRefundReview = (status: RefundStatus) =>
  status === 'APPROVED'

export {
  FinanceError,
  financeErrorMessage,
  formatExactVndCurrency,
  formatVndCurrency,
  isIsoInstant,
  validArbitraryVnd,
  validBigIntId,
  validCanonicalVnd,
}
