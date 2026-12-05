import type { AuthUser } from '@/auth/types'
import type { AppointmentStatus } from '@/booking/model'
import { isIsoInstant } from '@/checkout/model'
import {
  formatVndCurrency,
  validBigIntId,
  validCanonicalVnd,
} from '@/service-catalog/model'

export const PAYMENT_PROVIDERS = ['MOCK', 'PAYOS'] as const
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number]

export const PAYMENT_STATUSES = ['PENDING', 'PAID'] as const
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number]

export const PAYMENT_OPERATION_STATUSES = [
  'NEW',
  'IN_FLIGHT',
  'READY',
  'UNKNOWN',
  'FAILED',
] as const
export type PaymentOperationStatus = (typeof PAYMENT_OPERATION_STATUSES)[number]

export const PAYMENT_REVIEW_REASONS = [
  'LATE_PAYMENT',
  'AMOUNT_MISMATCH',
  'UNKNOWN_ORDER',
  'REFERENCE_CONFLICT',
  'PROVIDER_MISMATCH',
  'VERIFICATION_REQUIRED',
] as const
export type PaymentReviewReason = (typeof PAYMENT_REVIEW_REASONS)[number]

export interface PaymentOrder {
  id: string
  appointmentId: string
  orderCode: string
  provider: PaymentProvider
  status: PaymentStatus
  operationStatus: PaymentOperationStatus
  amountVnd: string
  receivedVnd: string
  qrCode: string | null
  checkoutUrl: string | null
  appointmentStatus: AppointmentStatus
  holdExpiresAt: string | null
  serverNow: string
  paidAt: string | null
  reviewReason: PaymentReviewReason | null
  createdAt: string
  version: number
}

export interface PaymentPage {
  items: PaymentOrder[]
  page: number
  size: number
  totalElements: number
  totalPages: number
}

export interface PaymentListQuery {
  page: number
  size: number
  status?: PaymentStatus | ''
  appointmentId?: string
}

export interface PaymentReconciliationRequest {
  expectedVersion: number
}

export interface PaymentReconciliationResult {
  paymentId: string
  accepted: boolean
}

export interface PaymentGateway {
  mode: 'pending' | 'mock' | 'real'
  getByAppointment(
    appointmentId: string,
    signal?: AbortSignal,
  ): Promise<PaymentOrder>
  get(id: string, signal?: AbortSignal): Promise<PaymentOrder>
  list(query: PaymentListQuery, signal?: AbortSignal): Promise<PaymentPage>
  requestReconciliation(
    id: string,
    payload: PaymentReconciliationRequest,
    signal?: AbortSignal,
  ): Promise<PaymentReconciliationResult>
}

export class PaymentError extends Error {
  readonly code: string
  readonly status: number
  readonly retryAfterSeconds: number | null
  constructor(
    code: string,
    status = 0,
    retryAfterSeconds: number | null = null,
  ) {
    super(code)
    this.name = 'PaymentError'
    this.code = code
    this.status = status
    this.retryAfterSeconds = retryAfterSeconds
  }
}

export const canAccessPayments = (user: AuthUser | null) =>
  user?.role === 'PATIENT' ||
  user?.role === 'RECEPTIONIST' ||
  user?.role === 'ADMIN'

export const canRequestReconciliation = (user: AuthUser | null) =>
  user?.role === 'ADMIN'

/**
 * Synchronizes checkout and payment gates so deposit bookings are never created
 * through the UI when online payment is not yet enabled for the environment.
 */
export function canSubmitDepositCheckout(
  checkoutEnabled: boolean,
  paymentEnabled: boolean,
  depositVnd: string,
): boolean {
  if (!checkoutEnabled) return false
  if (!validCanonicalVnd(depositVnd)) return false
  if (BigInt(depositVnd) === 0n) return true
  return paymentEnabled
}

/** Canonical non-negative integer string of arbitrary precision (supports receivedVnd aggregate sums > BIGINT). */
export const validArbitraryVnd = (value: unknown): value is string =>
  typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value)

/** Formats any canonical non-negative VND decimal string with Vietnamese thousand separators without Number. */
export function formatExactVndCurrency(canonical: string): string {
  if (!validArbitraryVnd(canonical)) return formatVndCurrency(canonical)
  return `${canonical.replace(/\B(?=(\d{3})+(?!\d))/g, '.')} ₫`
}

/** Exact BigInt comparison for canonical VND strings (arbitrary precision). */
export function compareVnd(a: string, b: string): -1 | 0 | 1 {
  const bigA = validArbitraryVnd(a) ? BigInt(a) : 0n
  const bigB = validArbitraryVnd(b) ? BigInt(b) : 0n
  if (bigA < bigB) return -1
  if (bigA > bigB) return 1
  return 0
}

/** Exact BigInt difference between expected deposit and received amount. */
export function paymentVarianceVnd(payment: {
  amountVnd: string
  receivedVnd: string
}): {
  shortfallVnd: string
  excessVnd: string
} {
  const expected = validArbitraryVnd(payment.amountVnd)
    ? BigInt(payment.amountVnd)
    : 0n
  const received = validArbitraryVnd(payment.receivedVnd)
    ? BigInt(payment.receivedVnd)
    : 0n
  return {
    shortfallVnd: received < expected ? (expected - received).toString() : '0',
    excessVnd: received > expected ? (received - expected).toString() : '0',
  }
}

/**
 * Session-scoped in-memory price-change acknowledgment tracker (never persisted to localStorage/sessionStorage).
 * Prevents bypassing price confirmation by navigating between /booking/checkout/:id and /payments/:id.
 */
export interface PendingPriceAck {
  displayedPriceVnd: string
  displayedDepositVnd: string
  snapshotPriceVnd: string
  snapshotDepositVnd: string
  acknowledged: boolean
}

const pendingPriceAckMap = new Map<string, PendingPriceAck>()

function pruneOtherSessions(activeSessionVersion: number) {
  const prefix = `${activeSessionVersion}:`
  for (const key of pendingPriceAckMap.keys()) {
    if (!key.startsWith(prefix)) pendingPriceAckMap.delete(key)
  }
}

export function recordPendingPriceAck(
  sessionVersion: number,
  appointmentId: string,
  entry: Omit<PendingPriceAck, 'acknowledged'>,
) {
  pruneOtherSessions(sessionVersion)
  if (
    entry.displayedPriceVnd === entry.snapshotPriceVnd &&
    entry.displayedDepositVnd === entry.snapshotDepositVnd
  ) {
    return
  }
  pendingPriceAckMap.set(`${sessionVersion}:${appointmentId}`, {
    ...entry,
    acknowledged: false,
  })
}

export function getPendingPriceAck(
  sessionVersion: number,
  appointmentId: string,
): PendingPriceAck | null {
  pruneOtherSessions(sessionVersion)
  return pendingPriceAckMap.get(`${sessionVersion}:${appointmentId}`) ?? null
}

export function acknowledgePendingPriceAck(
  sessionVersion: number,
  appointmentId: string,
) {
  const key = `${sessionVersion}:${appointmentId}`
  const existing = pendingPriceAckMap.get(key)
  if (existing) {
    pendingPriceAckMap.set(key, { ...existing, acknowledged: true })
  }
}

export function clearPendingPriceAcks() {
  pendingPriceAckMap.clear()
}

/**
 * Strict visibility gate for rendering a payment QR code (FE-PAY07).
 * Every single condition must hold simultaneously; otherwise QR is hidden.
 */
export function shouldDisplayPaymentQr(
  payment: PaymentOrder,
  countdownExpired = false,
): boolean {
  if (payment.status !== 'PENDING') return false
  if (payment.operationStatus !== 'READY') return false
  if (payment.appointmentStatus !== 'AWAITING_PAYMENT') return false
  if (countdownExpired) return false
  if (!payment.holdExpiresAt) return false
  if (!isIsoInstant(payment.holdExpiresAt) || !isIsoInstant(payment.serverNow))
    return false
  if (Date.parse(payment.holdExpiresAt) <= Date.parse(payment.serverNow))
    return false
  if (payment.reviewReason !== null) return false
  if (typeof payment.qrCode !== 'string' || payment.qrCode.trim().length === 0)
    return false
  return true
}

/**
 * Only HTTPS URLs hosted on official payOS domains are permitted for external checkout links.
 * Rejects http:, javascript:, data:, credentials-in-URL, and arbitrary hosts.
 */
export function isAllowedPayosCheckoutUrl(
  url: string | null | undefined,
): url is string {
  if (typeof url !== 'string' || !url.trim()) return false
  try {
    const parsed = new URL(url.trim())
    if (parsed.protocol !== 'https:') return false
    if (parsed.username || parsed.password) return false
    const host = parsed.hostname.toLowerCase()
    return host === 'payos.vn' || host.endsWith('.payos.vn')
  } catch {
    return false
  }
}

/**
 * Determines whether polling should continue for a given payment order.
 * Stops cleanly once terminal or failed so unnecessary network traffic ceases.
 */
export function shouldPollPayment(
  payment: PaymentOrder | null,
  countdownExpired = false,
): boolean {
  if (!payment) return false
  if (payment.status === 'PAID') return false
  if (
    payment.appointmentStatus === 'CANCELLED' ||
    payment.appointmentStatus === 'COMPLETED' ||
    payment.appointmentStatus === 'NO_SHOW'
  ) {
    return false
  }
  if (payment.operationStatus === 'FAILED') return false
  if (payment.reviewReason !== null) return false
  if (countdownExpired) return false
  return true
}

/**
 * Detects whether a return/cancel URL carries redirect query params that must NEVER
 * be trusted as authoritative payment proof (FE-PAY14).
 */
export function hasUntrustedReturnParams(search: string): boolean {
  if (!search) return false
  const params = new URLSearchParams(search)
  return (
    params.has('status') ||
    params.has('code') ||
    params.has('cancel') ||
    params.has('success') ||
    params.has('orderCode') ||
    params.has('id')
  )
}

export const paymentStatusLabels: Record<PaymentStatus, string> = {
  PENDING: 'Chờ thanh toán',
  PAID: 'Đã thanh toán cọc',
}

export const paymentOperationStatusLabels: Record<
  PaymentOperationStatus,
  string
> = {
  NEW: 'Đang khởi tạo yêu cầu thanh toán',
  IN_FLIGHT: 'Đang tạo yêu cầu thanh toán',
  READY: 'Sẵn sàng thanh toán',
  UNKNOWN: 'Đang xác minh trạng thái thanh toán',
  FAILED: 'Không thể tạo yêu cầu thanh toán',
}

export const paymentProviderLabels: Record<PaymentProvider, string> = {
  MOCK: 'Thanh toán mô phỏng',
  PAYOS: 'payOS (VietQR)',
}

export const paymentReviewReasonLabels: Record<PaymentReviewReason, string> = {
  LATE_PAYMENT: 'Thanh toán sau khi phiên giữ chỗ đã hết hạn',
  AMOUNT_MISMATCH: 'Số tiền nhận được không khớp với tiền đặt cọc yêu cầu',
  UNKNOWN_ORDER: 'Không tìm thấy đơn thanh toán tương ứng từ cổng thanh toán',
  REFERENCE_CONFLICT: 'Xung đột mã giao dịch hoặc mã tham chiếu',
  PROVIDER_MISMATCH: 'Thông tin nhà cung cấp thanh toán không trùng khớp',
  VERIFICATION_REQUIRED: 'Cần quản trị viên đối soát xác minh giao dịch',
}

const paymentMessages: Record<string, string> = {
  PAYMENT_NOT_AVAILABLE:
    'Chức năng thanh toán trực tuyến tạm thời chưa sẵn sàng trên máy chủ. Vui lòng thử lại sau.',
  PAYMENT_PROVIDER_UNAVAILABLE:
    'Cổng thanh toán tạm thời gián đoạn. Vui lòng làm mới trạng thái hoặc liên hệ lễ tân hỗ trợ.',
  PAYMENT_AMOUNT_UNSUPPORTED:
    'Số tiền đặt cọc không nằm trong hạn mức hỗ trợ của cổng thanh toán.',
  VERSION_CONFLICT:
    'Trạng thái thanh toán vừa thay đổi trên máy chủ. Vui lòng tải lại trước khi thao tác tiếp.',
  ACCESS_DENIED: 'Bạn không có quyền truy cập thông tin thanh toán này.',
  RESOURCE_NOT_FOUND: 'Không tìm thấy thông tin thanh toán tương ứng.',
  VALIDATION_FAILED: 'Tham số truy vấn hoặc yêu cầu đối soát chưa hợp lệ.',
  API_NOT_CONFIGURED:
    'Chưa kết nối máy chủ thanh toán (chế độ pending). Vui lòng quay lại sau.',
  INVALID_PAYMENT_RESPONSE:
    'Phản hồi thanh toán từ máy chủ không đúng định dạng hợp lệ. Vui lòng thử lại sau.',
}

export function paymentErrorMessage(error: unknown): string {
  if (error instanceof PaymentError) {
    if (paymentMessages[error.code]) return paymentMessages[error.code]
    if (error.status === 401)
      return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'
    if (error.status === 403)
      return 'Bạn không có quyền xem hoặc đối soát giao dịch thanh toán này.'
    if (error.status === 404)
      return 'Không tìm thấy giao dịch thanh toán tương ứng.'
    if (error.status === 409)
      return 'Trạng thái thanh toán vừa thay đổi. Vui lòng làm mới để xem dữ liệu mới nhất.'
    if (error.status === 429)
      return 'Bạn gửi quá nhiều yêu cầu. Hệ thống sẽ tạm giãn nhịp kiểm tra.'
    if (error.status >= 500)
      return 'Máy chủ thanh toán đang gặp sự cố tạm thời. Vui lòng làm mới lại sau ít phút.'
    if (error.status === 0)
      return 'Không thể kết nối máy chủ thanh toán. Kiểm tra mạng và thử lại.'
  }
  return 'Không thể tải hoặc xử lý thông tin thanh toán. Vui lòng thử lại.'
}

export { formatVndCurrency, validBigIntId, validCanonicalVnd }
