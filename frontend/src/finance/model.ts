import type { AuthUser } from '@/auth/types'
import { isIsoInstant } from '@/checkout/model'
import { dateRangeError, type DateRange } from '@/operations/api'
import { formatExactVndCurrency, validArbitraryVnd } from '@/payment/model'
import {
  formatVndCurrency,
  validBigIntId,
  validCanonicalVnd,
} from '@/service-catalog/model'

export const isFinanceEnabled = import.meta.env.VITE_FINANCE_ENABLED === 'true'

// DEV/test explicit opt-in only; never enabled or bundled in production builds.
export const isFinanceMock =
  import.meta.env.DEV && import.meta.env.VITE_FINANCE_MOCK === 'true'

/** FIN-FINAL-03: Existing checkout snapshots remain safely readable when creation gate is OFF if payment or finance is ON. */
export function canReadExistingCheckout(
  checkoutEnabled: boolean,
  paymentEnabled: boolean,
  financeEnabled: boolean,
): boolean {
  return checkoutEnabled || paymentEnabled || financeEnabled
}

export interface CancellationGateState {
  needsPreview: boolean
  blockedByFinanceFlag: boolean
  blockedByPreviewError: boolean
  canSubmit: boolean
}

/**
 * FIN-FINAL-03: Never rely on checkout creation flag to protect existing SERVICE appointments.
 * Whenever booking & refund gateways are aligned on a live/mock backend, probe cancellation-preview
 * so SERVICE appointments fail closed instead of sending a legacy cancellation payload when VITE_FINANCE_ENABLED=false.
 */
export function resolveCancellationGateState(options: {
  financeEnabled: boolean
  bookingGatewayMode: 'pending' | 'mock' | 'real'
  refundGatewayMode: 'pending' | 'mock' | 'real'
  previewLoaded: boolean
  previewError: boolean
  previewPolicyVersion: string | null
  previewCanCancel: boolean
}): CancellationGateState {
  const gatewaysAligned =
    options.refundGatewayMode !== 'pending' &&
    options.bookingGatewayMode === options.refundGatewayMode
  const needsPreview = options.financeEnabled || gatewaysAligned
  const blockedByFinanceFlag = Boolean(
    !options.financeEnabled &&
    options.previewLoaded &&
    options.previewPolicyVersion !== null,
  )
  const blockedByPreviewError = Boolean(
    needsPreview && !options.previewLoaded && options.previewError,
  )
  const canSubmit = !needsPreview
    ? true
    : options.financeEnabled
      ? options.previewLoaded &&
        !options.previewError &&
        options.previewCanCancel
      : options.previewLoaded &&
        !options.previewError &&
        options.previewPolicyVersion === null
  return {
    needsPreview,
    blockedByFinanceFlag,
    blockedByPreviewError,
    canSubmit,
  }
}

/** Signed canonical integer VND string (only netCashFlowVnd may be negative). */
export const validSignedArbitraryVnd = (value: unknown): value is string =>
  typeof value === 'string' && /^-?(0|[1-9]\d*)$/.test(value) && value !== '-0'

/** Backend FinancialService.reference regex: starts alphanumeric, followed by alphanumeric or ._:/- (max 128 chars). */
export const validFinanceReference = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(value)

/** Exact formatting for signed or unsigned arbitrary-precision VND strings without Number. */
export function formatSignedVndCurrency(canonical: string): string {
  if (!validSignedArbitraryVnd(canonical)) return canonical
  if (canonical.startsWith('-')) {
    return `-${formatExactVndCurrency(canonical.slice(1))}`
  }
  return formatExactVndCurrency(canonical)
}

export function isNegativeVnd(canonical: string): boolean {
  return validSignedArbitraryVnd(canonical) && canonical.startsWith('-')
}

export interface FinancialReportSummary {
  // Reporting-period flows (within [from, to] in Asia/Ho_Chi_Minh)
  grossReceivedVnd: string
  completedRefundVnd: string
  netCashFlowVnd: string
  serviceRevenueVnd: string
  cancellationFeeVnd: string
  noShowFeeVnd: string
  // Current point-in-time balances as of asOf (not historical end-of-period balances)
  heldDepositVnd: string
  pendingRefundVnd: string
  outstandingVnd: string
  reconciliationVnd: string
  completedUnbilledCount: number
}

export interface FinancialReportDaily {
  date: string
  receivedVnd: string
  refundedVnd: string
  netCashFlowVnd: string
  serviceRevenueVnd: string
}

export interface FinancialReportByService {
  medicalServiceId: string
  serviceName: string
  serviceRevenueVnd: string
  billCount: number
}

export interface FinancialReport {
  from: string
  to: string
  timezone: 'Asia/Ho_Chi_Minh'
  asOf: string
  summary: FinancialReportSummary
  daily: FinancialReportDaily[]
  byService: FinancialReportByService[]
}

export interface FinanceGateway {
  mode: 'pending' | 'mock' | 'real'
  getFinancialReport(
    range: DateRange,
    signal?: AbortSignal,
  ): Promise<FinancialReport>
}

export class FinanceError extends Error {
  readonly code: string
  readonly status: number
  constructor(code: string, status = 0) {
    super(code)
    this.name = 'FinanceError'
    this.code = code
    this.status = status
  }
}

export const canViewFinancialReport = (user: AuthUser | null) =>
  user?.role === 'ADMIN'

export const canAccessFinancialRecords = (user: AuthUser | null) =>
  user?.role === 'PATIENT' ||
  user?.role === 'RECEPTIONIST' ||
  user?.role === 'ADMIN'

export const canManageBillsAndReceipts = (user: AuthUser | null) =>
  user?.role === 'ADMIN' || user?.role === 'RECEPTIONIST'

export const canManageRefunds = (user: AuthUser | null) =>
  user?.role === 'ADMIN'

export function generateFinanceRequestKey(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID()
  }
  return `fin-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
}

const financeMessages: Record<string, string> = {
  REFUND_PREVIEW_CHANGED:
    'Mức hoàn tiền dự kiến vừa thay đổi theo mốc thời gian mới trên máy chủ. Hệ thống đã tải lại xem trước — vui lòng kiểm tra và xác nhận lại.',
  REFUND_AMOUNT_EXCEEDED:
    'Số tiền yêu cầu hoàn vượt quá số dư khả dụng hợp lệ trên biên nhận.',
  REFUND_NOT_ELIGIBLE:
    'Giao dịch hoặc lịch khám hiện không đủ điều kiện hoàn tiền theo chính sách.',
  REFUND_INVALID_STATE:
    'Trạng thái yêu cầu hoàn tiền không cho phép thực hiện thao tác này.',
  REFUND_REFERENCE_EXISTS:
    'Mã tham chiếu chuyển khoản hoàn tiền này đã tồn tại trên hệ thống.',
  BILL_ALREADY_EXISTS: 'Lịch khám này đã có hóa đơn nội bộ.',
  BILL_NOT_ELIGIBLE:
    'Lịch khám chưa đủ điều kiện lập hóa đơn nội bộ hoặc là lịch legacy không có snapshot tài chính.',
  BILL_ALREADY_ISSUED:
    'Hóa đơn nội bộ đã được phát hành và không thể chỉnh sửa số tiền.',
  BILL_NOT_ISSUED:
    'Hóa đơn nội bộ cần được phát hành trước khi ghi nhận phiếu thu.',
  RECEIPT_AMOUNT_EXCEEDED:
    'Số tiền thu vượt quá số dư còn phải thu của hóa đơn. Vui lòng làm mới và kiểm tra lại.',
  RECEIPT_REFERENCE_EXISTS:
    'Mã tham chiếu giao dịch thu tiền này đã được ghi nhận trước đó.',
  FINANCIAL_ALLOCATION_CONFLICT:
    'Phát sinh xung đột phân bổ tài chính đồng thời. Vui lòng làm mới dữ liệu và xác nhận lại.',
  VERSION_CONFLICT:
    'Dữ liệu tài chính vừa được cập nhật ở phiên khác. Vui lòng làm mới trước khi thao tác tiếp.',
  IDEMPOTENCY_CONFLICT:
    'Khóa yêu cầu trùng với một thao tác có thông số khác. Vui lòng kiểm tra lại.',
  VALIDATION_FAILED:
    'Thông tin tài chính hoặc bộ lọc chưa hợp lệ. Vui lòng kiểm tra lại.',
  ACCESS_DENIED:
    'Bạn không có quyền truy cập hoặc thực hiện thao tác tài chính này.',
  RESOURCE_NOT_FOUND: 'Không tìm thấy bản ghi tài chính tương ứng.',
  API_NOT_CONFIGURED:
    'Chưa kết nối máy chủ tài chính S4-06 (chế độ pending). Vui lòng quay lại sau.',
  INVALID_FINANCE_RESPONSE:
    'Phản hồi dữ liệu tài chính từ máy chủ không đúng định dạng chuẩn.',
}

export function financeErrorMessage(error: unknown): string {
  if (error instanceof FinanceError) {
    if (financeMessages[error.code]) return financeMessages[error.code]
    if (error.status === 401)
      return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'
    if (error.status === 403)
      return 'Bạn không có quyền truy cập hoặc thực hiện thao tác tài chính này.'
    if (error.status === 404)
      return 'Không tìm thấy bản ghi tài chính tương ứng.'
    if (error.status === 409)
      return 'Trạng thái tài chính vừa thay đổi hoặc xung đột. Vui lòng làm mới và thử lại.'
    if (error.status === 429)
      return 'Bạn gửi quá nhiều yêu cầu. Vui lòng chờ ít phút rồi thử lại.'
    if (error.status >= 500)
      return 'Máy chủ tài chính đang gặp sự cố tạm thời. Vui lòng thử lại sau.'
    if (error.status === 0)
      return 'Không thể kết nối máy chủ tài chính. Kiểm tra mạng và thử lại.'
  }
  return 'Không thể xử lý yêu cầu tài chính. Vui lòng thử lại.'
}

export {
  dateRangeError,
  formatExactVndCurrency,
  formatVndCurrency,
  isIsoInstant,
  validArbitraryVnd,
  validBigIntId,
  validCanonicalVnd,
}
export type { DateRange }
