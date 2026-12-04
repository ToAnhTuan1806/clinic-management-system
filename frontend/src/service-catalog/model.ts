import type { AuthUser } from '@/auth/types'

export const MAX_SIGNED_BIGINT = 9223372036854775807n
export const ALLOWED_SLOT_MINUTES = [15, 30, 60] as const
export type SlotMinutes = (typeof ALLOWED_SLOT_MINUTES)[number]

export interface MedicalService {
  id: string
  code: string
  name: string
  specialtyId: string
  priceVnd: string
  depositVnd: string
  slotMinutes: SlotMinutes
  isActive: boolean
  version: number
}

export interface MedicalServicePage {
  items: MedicalService[]
  page: number
  size: number
  totalElements: number
  totalPages: number
}

export interface MedicalServiceQuery {
  q: string
  specialtyId: string
  active: 'all' | 'active' | 'inactive'
  page: number
  size: number
}

export interface MedicalServiceDraft {
  code: string
  name: string
  specialtyId: string
  priceVnd: string
  depositVnd: string
  slotMinutes: number
  isActive: boolean
}

export interface MedicalServicePatch {
  code?: string
  name?: string
  specialtyId?: string
  priceVnd?: string
  depositVnd?: string
  slotMinutes?: SlotMinutes
  isActive?: boolean
  expectedVersion: number
}

export type MedicalServiceField =
  'code' | 'name' | 'specialtyId' | 'priceVnd' | 'depositVnd' | 'slotMinutes'

export type MedicalServiceFieldErrors = Partial<
  Record<MedicalServiceField, string>
>

export interface MedicalServiceGateway {
  mode: 'pending' | 'mock' | 'real'
  list(
    query: MedicalServiceQuery,
    signal?: AbortSignal,
  ): Promise<MedicalServicePage>
  get(id: string, signal?: AbortSignal): Promise<MedicalService>
  create(
    draft: MedicalServiceDraft,
    signal?: AbortSignal,
  ): Promise<MedicalService>
  patch(
    id: string,
    payload: MedicalServicePatch,
    signal?: AbortSignal,
  ): Promise<MedicalService>
}

export const canManageMedicalServices = (user: AuthUser | null) =>
  user?.role === 'ADMIN'

export const canViewMedicalServicesAdmin = (user: AuthUser | null) =>
  user?.role === 'ADMIN' || user?.role === 'RECEPTIONIST'

export const validBigIntId = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return false
  if (value.length > 19) return false
  return BigInt(value) <= MAX_SIGNED_BIGINT
}

export const validCanonicalVnd = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) return false
  if (value.length > 19) return false
  return BigInt(value) <= MAX_SIGNED_BIGINT
}

export const isAllowedSlotMinutes = (value: unknown): value is SlotMinutes =>
  typeof value === 'number' && (value === 15 || value === 30 || value === 60)

export const normalizeServiceCode = (value: string) =>
  value.trim().toUpperCase()

/**
 * Parses a user-entered VND amount into a canonical non-negative signed BIGINT string.
 * Accepts plain digits ("0", "300000") or standard 3-digit grouped values ("300.000", "300,000", "300 000").
 * Rejects negatives, decimals ("300.5"), non-digits, and values exceeding signed BIGINT max.
 */
export function parseVndInput(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  let digits: string
  if (/^\d+$/.test(trimmed)) {
    digits = trimmed
  } else if (/^\d{1,3}(?:[.,\s]\d{3})+$/.test(trimmed)) {
    digits = trimmed.replace(/[.,\s]/g, '')
  } else {
    return null
  }
  const canonical = digits.replace(/^0+(?=\d)/, '')
  if (canonical.length > 19) return null
  const parsed = BigInt(canonical)
  if (parsed < 0n || parsed > MAX_SIGNED_BIGINT) return null
  return parsed.toString()
}

/** Formats an exact canonical integer string with Vietnamese thousand separators without Number precision loss. */
export function formatVndGrouped(canonical: string): string {
  if (!validCanonicalVnd(canonical)) return canonical
  return canonical.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
}

export function formatVndCurrency(canonical: string): string {
  return `${formatVndGrouped(canonical)} ₫`
}

/** Computes exact priceVnd - depositVnd using BigInt; returns null if inputs are invalid or deposit > price. */
export function calculateRemainingVnd(
  priceVnd: string,
  depositVnd: string,
): string | null {
  if (!validCanonicalVnd(priceVnd) || !validCanonicalVnd(depositVnd))
    return null
  const diff = BigInt(priceVnd) - BigInt(depositVnd)
  return diff < 0n ? null : diff.toString()
}

export function validateMedicalServiceDraft(
  draft: MedicalServiceDraft,
): MedicalServiceFieldErrors {
  const errors: MedicalServiceFieldErrors = {}
  const code = normalizeServiceCode(draft.code)
  if (!/^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(code)) {
    errors.code =
      'Mã gồm 1–32 ký tự A–Z, 0–9, _ hoặc -; bắt đầu bằng chữ hoặc số.'
  }
  const name = draft.name.trim()
  if (!name || name.length > 120) {
    errors.name = 'Vui lòng nhập tên dịch vụ, từ 1 đến 120 ký tự.'
  }
  if (!validBigIntId(draft.specialtyId)) {
    errors.specialtyId = 'Vui lòng chọn chuyên khoa hợp lệ.'
  }
  const price = parseVndInput(draft.priceVnd)
  if (price === null) {
    errors.priceVnd = 'Giá dịch vụ phải là số nguyên VND không âm hợp lệ.'
  }
  const deposit = parseVndInput(draft.depositVnd)
  if (deposit === null) {
    errors.depositVnd = 'Tiền đặt cọc phải là số nguyên VND không âm hợp lệ.'
  }
  if (price !== null && deposit !== null && BigInt(deposit) > BigInt(price)) {
    errors.depositVnd = 'Tiền đặt cọc không được vượt quá giá dịch vụ.'
  }
  if (!isAllowedSlotMinutes(draft.slotMinutes)) {
    errors.slotMinutes = 'Thời lượng khám chỉ hỗ trợ 15, 30 hoặc 60 phút.'
  }
  return errors
}

/** Builds a minimal PATCH payload with only changed fields + expectedVersion. Returns null when nothing changed. */
export function buildMedicalServicePatch(
  original: MedicalService,
  draft: MedicalServiceDraft,
): MedicalServicePatch | null {
  const code = normalizeServiceCode(draft.code)
  const name = draft.name.trim()
  const price = parseVndInput(draft.priceVnd)
  const deposit = parseVndInput(draft.depositVnd)
  if (
    price === null ||
    deposit === null ||
    !isAllowedSlotMinutes(draft.slotMinutes)
  ) {
    return null
  }
  const patch: MedicalServicePatch = { expectedVersion: original.version }
  let changed = false
  if (code !== original.code) {
    patch.code = code
    changed = true
  }
  if (name !== original.name) {
    patch.name = name
    changed = true
  }
  if (draft.specialtyId !== original.specialtyId) {
    patch.specialtyId = draft.specialtyId
    changed = true
  }
  if (price !== original.priceVnd) {
    patch.priceVnd = price
    changed = true
  }
  if (deposit !== original.depositVnd) {
    patch.depositVnd = deposit
    changed = true
  }
  if (draft.slotMinutes !== original.slotMinutes) {
    patch.slotMinutes = draft.slotMinutes
    changed = true
  }
  if (draft.isActive !== original.isActive) {
    patch.isActive = draft.isActive
    changed = true
  }
  return changed ? patch : null
}

export class MedicalServiceError extends Error {
  readonly code: string
  readonly status: number
  readonly fields: MedicalServiceFieldErrors
  constructor(
    code: string,
    status = 0,
    fields: MedicalServiceFieldErrors = {},
  ) {
    super(code)
    this.name = 'MedicalServiceError'
    this.code = code
    this.status = status
    this.fields = fields
  }
}

const serviceConflicts: Record<string, [MedicalServiceField | null, string]> = {
  MEDICAL_SERVICE_CODE_EXISTS: ['code', 'Mã dịch vụ đã được sử dụng.'],
  SERVICE_CODE_EXISTS: ['code', 'Mã dịch vụ đã được sử dụng.'],
  MEDICAL_SERVICE_CONFLICT: [
    null,
    'Dịch vụ xung đột với dữ liệu hiện có. Vui lòng kiểm tra lại.',
  ],
  SPECIALTY_INACTIVE: [
    'specialtyId',
    'Chuyên khoa đã ngừng hoạt động. Vui lòng chọn chuyên khoa khác.',
  ],
  VERSION_CONFLICT: [
    null,
    'Dữ liệu dịch vụ vừa được người khác cập nhật. Vui lòng tải lại để xem bản mới nhất trước khi lưu.',
  ],
  SPECIALTY_HAS_ACTIVE_SERVICES: [
    null,
    'Chuyên khoa còn dịch vụ khám đang hoạt động. Hãy ngừng hoạt động các dịch vụ đó trước.',
  ],
  NO_CHANGES: [null, 'Không có thay đổi nào để cập nhật.'],
}

export function serviceConflictFields(code: string): MedicalServiceFieldErrors {
  const match = serviceConflicts[code]
  return match?.[0] ? { [match[0]]: match[1] } : {}
}

export function medicalServiceMessage(error: unknown): string {
  if (error instanceof MedicalServiceError) {
    if (serviceConflicts[error.code]) return serviceConflicts[error.code][1]
    if (error.code === 'API_NOT_CONFIGURED')
      return 'Danh mục dịch vụ khám chưa được kết nối máy chủ. Vui lòng quay lại sau.'
    if (error.code === 'INVALID_SERVICE_RESPONSE')
      return 'Phản hồi dữ liệu dịch vụ khám không hợp lệ. Vui lòng thử lại sau.'
    if (error.status === 401)
      return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'
    if (error.status === 403)
      return 'Bạn không có quyền thực hiện thao tác này.'
    if (error.status === 404)
      return 'Dịch vụ khám không còn tồn tại hoặc ngoài phạm vi được xem.'
    if (error.status === 400 || error.status === 422)
      return 'Thông tin dịch vụ chưa hợp lệ. Vui lòng kiểm tra các trường được đánh dấu.'
    if (error.status === 409)
      return 'Dữ liệu xung đột hoặc vừa thay đổi. Vui lòng tải lại và kiểm tra.'
    if (error.status === 429)
      return 'Bạn gửi quá nhiều yêu cầu. Vui lòng thử lại sau ít phút.'
  }
  return 'Không thể kết nối danh mục dịch vụ khám. Vui lòng thử lại.'
}
