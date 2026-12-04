import type { AppointmentStatus } from '@/booking/model'
import {
  calculateRemainingVnd,
  formatVndCurrency,
  isAllowedSlotMinutes,
  validBigIntId,
  validCanonicalVnd,
  type SlotMinutes,
} from '@/service-catalog/model'

export interface CheckoutCreateInput {
  medicalServiceId: string
  scheduleId: string
  startAt: string
  requestKey: string
  expectedPriceVnd: string
  expectedDepositVnd: string
  reason?: string
  patientId?: string
}

export interface CheckoutSnapshot {
  appointmentId: string
  patientId: string
  doctorId: string
  scheduleId: string
  medicalServiceId: string
  serviceCode: string
  serviceName: string
  priceVnd: string
  depositVnd: string
  slotMinutes: SlotMinutes
  startAt: string
  endAt: string
  status: AppointmentStatus
  holdExpiresAt: string | null
  serverNow: string
  version: number
}

export interface CheckoutCreateResult {
  snapshot: CheckoutSnapshot
  replayed: boolean
}

export interface CheckoutGateway {
  mode: 'pending' | 'mock' | 'real'
  create(
    input: CheckoutCreateInput,
    signal?: AbortSignal,
  ): Promise<CheckoutCreateResult>
  get(appointmentId: string, signal?: AbortSignal): Promise<CheckoutSnapshot>
}

export class CheckoutError extends Error {
  readonly code: string
  readonly status: number
  constructor(code: string, status = 0) {
    super(code)
    this.name = 'CheckoutError'
    this.code = code
    this.status = status
  }
}

export const isIsoInstant = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
    value,
  ) &&
  Number.isFinite(Date.parse(value))

export function checkoutIntentSignature(input: {
  medicalServiceId: string
  scheduleId: string
  startAt: string
  expectedPriceVnd: string
  expectedDepositVnd: string
  patientId?: string
  reason?: string
}): string {
  return JSON.stringify([
    input.medicalServiceId.trim(),
    input.scheduleId.trim(),
    input.startAt.trim(),
    input.expectedPriceVnd.trim(),
    input.expectedDepositVnd.trim(),
    (input.patientId ?? '').trim(),
    (input.reason ?? '').trim(),
  ])
}

export function generateCheckoutRequestKey(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID()
  }
  return `co-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
}

export function validateCheckoutInput(
  input: CheckoutCreateInput,
  role: string,
): Record<string, string> {
  const errors: Record<string, string> = {}
  if (!validBigIntId(input.medicalServiceId)) {
    errors.medicalServiceId = 'Vui lòng chọn dịch vụ khám hợp lệ.'
  }
  if (!validBigIntId(input.scheduleId)) {
    errors.scheduleId = 'Vui lòng chọn lịch làm việc hợp lệ.'
  }
  if (!isIsoInstant(input.startAt)) {
    errors.startAt = 'Vui lòng chọn khung giờ khám hợp lệ.'
  }
  const key = input.requestKey.trim()
  if (!key || key.length > 64) {
    errors.requestKey = 'Khóa yêu cầu không hợp lệ.'
  }
  const priceOk = validCanonicalVnd(input.expectedPriceVnd)
  const depositOk = validCanonicalVnd(input.expectedDepositVnd)
  if (!priceOk) {
    errors.expectedPriceVnd = 'Giá dịch vụ xác nhận không hợp lệ.'
  }
  if (!depositOk) {
    errors.expectedDepositVnd = 'Tiền đặt cọc xác nhận không hợp lệ.'
  }
  if (
    priceOk &&
    depositOk &&
    BigInt(input.expectedDepositVnd) > BigInt(input.expectedPriceVnd)
  ) {
    errors.expectedDepositVnd =
      'Tiền đặt cọc xác nhận không được lớn hơn giá dịch vụ.'
  }
  if (input.reason && input.reason.trim().length > 500) {
    errors.reason = 'Lý do khám tối đa 500 ký tự.'
  }
  if (role === 'RECEPTIONIST') {
    if (!input.patientId || !validBigIntId(input.patientId)) {
      errors.patientId = 'Vui lòng chọn hồ sơ bệnh nhân hợp lệ.'
    }
  } else if (input.patientId !== undefined && input.patientId !== '') {
    errors.patientId = 'Bệnh nhân không thể tự chỉ định mã bệnh nhân khác.'
  }
  return errors
}

/** Exact slot duration in minutes between ISO UTC start and end timestamps. */
export function slotDurationMinutes(startIso: string, endIso: string): number {
  const start = Date.parse(startIso)
  const end = Date.parse(endIso)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0
  return Math.round((end - start) / 60_000)
}

export const checkoutRemainingVnd = (snapshot: {
  priceVnd: string
  depositVnd: string
}) => calculateRemainingVnd(snapshot.priceVnd, snapshot.depositVnd) ?? '0'

export const hasDeposit = (depositVnd: string) =>
  validCanonicalVnd(depositVnd) && BigInt(depositVnd) > 0n

export { formatVndCurrency, isAllowedSlotMinutes }

const checkoutMessages: Record<string, string> = {
  CHECKOUT_NOT_AVAILABLE:
    'Chức năng đặt lịch theo dịch vụ tạm thời chưa sẵn sàng trên máy chủ. Vui lòng thử lại sau.',
  CHECKOUT_PRICE_CHANGED:
    'Giá hoặc tiền đặt cọc của dịch vụ vừa thay đổi trên hệ thống. Chưa có lịch khám nào được tạo — vui lòng xem mức giá mới và xác nhận lại nếu bạn muốn tiếp tục.',
  BOOKING_FLOW_CHANGED:
    'Quy trình đặt lịch đã được cập nhật. Vui lòng tải lại trang để tiếp tục.',
  MEDICAL_SERVICE_INACTIVE:
    'Dịch vụ khám đã ngừng hoạt động. Vui lòng chọn dịch vụ khác.',
  SERVICE_SPECIALTY_MISMATCH:
    'Bác sĩ được chọn không thuộc chuyên khoa của dịch vụ khám này. Vui lòng chọn lại bác sĩ.',
  SERVICE_DURATION_MISMATCH:
    'Thời lượng khung giờ không khớp với dịch vụ khám. Vui lòng chọn khung giờ phù hợp.',
  PAYMENT_HOLD_TOO_CLOSE:
    'Khung giờ quá sát thời điểm khám để giữ chỗ thanh toán. Vui lòng chọn khung giờ muộn hơn.',
  PAYMENT_HOLD_EXPIRED:
    'Thời gian giữ chỗ thanh toán đã hết hạn. Vui lòng chọn lại khung giờ khám mới.',
  PAYMENT_REQUIRED:
    'Lịch khám yêu cầu hoàn tất đặt cọc trước khi thực hiện thao tác tiếp theo.',
  SLOT_ALREADY_BOOKED:
    'Khung giờ này vừa có người khác đặt hoặc giữ chỗ. Danh sách khung giờ sẽ được làm mới để bạn chọn lại.',
  SLOT_UNAVAILABLE:
    'Khung giờ này không còn trống. Vui lòng chọn khung giờ khác.',
  IDEMPOTENCY_CONFLICT:
    'Yêu cầu trùng khóa với thông tin lịch khám khác. Vui lòng kiểm tra lại và gửi yêu cầu mới.',
  VERSION_CONFLICT:
    'Trạng thái lịch khám vừa thay đổi. Vui lòng tải lại để xem thông tin mới nhất.',
  DOCTOR_INACTIVE: 'Bác sĩ hiện đã ngừng hoạt động. Vui lòng chọn bác sĩ khác.',
  SPECIALTY_INACTIVE:
    'Chuyên khoa hiện đã ngừng hoạt động. Vui lòng chọn dịch vụ khác.',
  USER_NOT_ACTIVE:
    'Tài khoản bác sĩ hiện không còn hoạt động. Vui lòng chọn bác sĩ khác.',
  PATIENT_INACTIVE:
    'Hồ sơ bệnh nhân hiện đang ngừng hoạt động và không thể đặt lịch.',
  SCHEDULE_BLOCKED:
    'Ca làm việc của bác sĩ đã bị khóa hoặc thay đổi. Vui lòng chọn khung giờ khác.',
  APPOINTMENT_CONFLICT:
    'Lịch khám xung đột với dữ liệu hiện có. Bạn có thể thử lại với cùng yêu cầu.',
  API_NOT_CONFIGURED:
    'Chưa kết nối máy chủ đặt lịch (chế độ pending). Vui lòng quay lại sau.',
  INVALID_CHECKOUT_RESPONSE:
    'Phản hồi đặt lịch không hợp lệ từ máy chủ. Vui lòng thử lại sau.',
}

export function checkoutErrorMessage(error: unknown): string {
  if (error instanceof CheckoutError) {
    if (checkoutMessages[error.code]) return checkoutMessages[error.code]
    if (error.status === 401)
      return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'
    if (error.status === 403)
      return 'Bạn không có quyền truy cập hoặc thực hiện thao tác đặt lịch này.'
    if (error.status === 404)
      return 'Không tìm thấy phiên giữ chỗ hoặc thông tin lịch khám phù hợp.'
    if (error.status === 400 || error.status === 422)
      return 'Thông tin đặt lịch chưa hợp lệ. Vui lòng kiểm tra lại các trường.'
    if (error.status === 409)
      return 'Thông tin lịch khám xung đột hoặc vừa thay đổi. Vui lòng kiểm tra lại.'
    if (error.status === 429)
      return 'Bạn gửi quá nhiều yêu cầu. Vui lòng chờ ít phút rồi thử lại.'
    if (error.status >= 500)
      return 'Máy chủ đang gặp sự cố. Bạn có thể thử lại mà không tạo trùng lịch.'
    if (error.status === 0)
      return 'Không thể kết nối máy chủ. Kiểm tra mạng và thử lại.'
  }
  return 'Không thể xử lý yêu cầu đặt lịch. Vui lòng thử lại.'
}
