import axios, { type AxiosInstance } from 'axios'
import { normalizeAuthError } from '@/auth/errors'
import { getAuthSnapshot } from '@/auth/session-store'
import type { AppointmentStatus } from '@/booking/model'
import { isIsoInstant } from '@/checkout/model'
import { validBigIntId, validCanonicalVnd } from '@/service-catalog/model'
import {
  PAYMENT_OPERATION_STATUSES,
  PAYMENT_PROVIDERS,
  PAYMENT_REVIEW_REASONS,
  PAYMENT_STATUSES,
  PaymentError,
  validArbitraryVnd,
  type PaymentGateway,
  type PaymentListQuery,
  type PaymentOperationStatus,
  type PaymentOrder,
  type PaymentPage,
  type PaymentProvider,
  type PaymentReconciliationRequest,
  type PaymentReconciliationResult,
  type PaymentReviewReason,
  type PaymentStatus,
} from './model'

const ALLOWED_APPOINTMENT_STATUSES: ReadonlySet<AppointmentStatus> = new Set([
  'AWAITING_PAYMENT',
  'PENDING',
  'CONFIRMED',
  'CHECKED_IN',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW',
])

const ALLOWED_PROVIDERS: ReadonlySet<string> = new Set(PAYMENT_PROVIDERS)
const ALLOWED_STATUSES: ReadonlySet<string> = new Set(PAYMENT_STATUSES)
const ALLOWED_OPERATIONS: ReadonlySet<string> = new Set(
  PAYMENT_OPERATION_STATUSES,
)
const ALLOWED_REVIEW_REASONS: ReadonlySet<string> = new Set(
  PAYMENT_REVIEW_REASONS,
)

// Frozen S4-05 Payment DTO — strictly 17 keys.
const EXPECTED_PAYMENT_KEYS = [
  'id',
  'appointmentId',
  'orderCode',
  'provider',
  'status',
  'operationStatus',
  'amountVnd',
  'receivedVnd',
  'qrCode',
  'checkoutUrl',
  'appointmentStatus',
  'holdExpiresAt',
  'serverNow',
  'paidAt',
  'reviewReason',
  'createdAt',
  'version',
].sort()

const invalid = (): never => {
  throw new PaymentError('INVALID_PAYMENT_RESPONSE', 500)
}

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid()

const asNonNegInt = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : invalid()

const asNullableNonEmptyString = (value: unknown): string | null => {
  if (value === null) return null
  return typeof value === 'string' && value.trim().length > 0
    ? value
    : invalid()
}

const asNullableIsoInstant = (value: unknown): string | null => {
  if (value === null) return null
  return isIsoInstant(value) ? value : invalid()
}

export function decodePaymentRow(raw: unknown): PaymentOrder {
  const row = asObject(raw)
  if (Object.keys(row).sort().join(',') !== EXPECTED_PAYMENT_KEYS.join(',')) {
    invalid()
  }

  const id = validBigIntId(row.id) ? row.id : invalid()
  const appointmentId = validBigIntId(row.appointmentId)
    ? row.appointmentId
    : invalid()
  const orderCode = validBigIntId(row.orderCode) ? row.orderCode : invalid()
  const provider =
    typeof row.provider === 'string' && ALLOWED_PROVIDERS.has(row.provider)
      ? (row.provider as PaymentProvider)
      : invalid()
  const status =
    typeof row.status === 'string' && ALLOWED_STATUSES.has(row.status)
      ? (row.status as PaymentStatus)
      : invalid()
  const operationStatus =
    typeof row.operationStatus === 'string' &&
    ALLOWED_OPERATIONS.has(row.operationStatus)
      ? (row.operationStatus as PaymentOperationStatus)
      : invalid()
  const amountVnd =
    validCanonicalVnd(row.amountVnd) && BigInt(row.amountVnd) > 0n
      ? row.amountVnd
      : invalid()
  // API_CONTRACT.md: receivedVnd sums linked verified receipts with arbitrary precision (may exceed BIGINT).
  const receivedVnd = validArbitraryVnd(row.receivedVnd)
    ? row.receivedVnd
    : invalid()
  const qrCode = asNullableNonEmptyString(row.qrCode)
  const checkoutUrl = asNullableNonEmptyString(row.checkoutUrl)
  const appointmentStatus =
    typeof row.appointmentStatus === 'string' &&
    ALLOWED_APPOINTMENT_STATUSES.has(row.appointmentStatus as AppointmentStatus)
      ? (row.appointmentStatus as AppointmentStatus)
      : invalid()
  const holdExpiresAt = asNullableIsoInstant(row.holdExpiresAt)
  const serverNow = isIsoInstant(row.serverNow) ? row.serverNow : invalid()
  const paidAt = asNullableIsoInstant(row.paidAt)
  const reviewReason =
    row.reviewReason === null
      ? null
      : typeof row.reviewReason === 'string' &&
          ALLOWED_REVIEW_REASONS.has(row.reviewReason)
        ? (row.reviewReason as PaymentReviewReason)
        : invalid()
  const createdAt = isIsoInstant(row.createdAt) ? row.createdAt : invalid()
  const version = asNonNegInt(row.version)

  return {
    id,
    appointmentId,
    orderCode,
    provider,
    status,
    operationStatus,
    amountVnd,
    receivedVnd,
    qrCode,
    checkoutUrl,
    appointmentStatus,
    holdExpiresAt,
    serverNow,
    paidAt,
    reviewReason,
    createdAt,
    version,
  }
}

export function decodePaymentEnvelope(body: unknown): PaymentOrder {
  const envelope = asObject(body)
  return decodePaymentRow(envelope.data)
}

export function decodePaymentPage(body: unknown): PaymentPage {
  const envelope = asObject(body)
  const data = asObject(envelope.data)
  const items = Array.isArray(data.items) ? data.items : invalid()
  const page = asNonNegInt(data.page)
  const size = asNonNegInt(data.size)
  if (size < 1 || size > 100) invalid()
  const totalElements = asNonNegInt(data.totalElements)
  const totalPages = asNonNegInt(data.totalPages)
  return {
    items: items.map(decodePaymentRow),
    page,
    size,
    totalElements,
    totalPages,
  }
}

export function decodeReconciliationResponse(
  body: unknown,
): PaymentReconciliationResult {
  const envelope = asObject(body)
  const data = asObject(envelope.data)
  const paymentId = validBigIntId(data.paymentId) ? data.paymentId : invalid()
  const accepted =
    typeof data.accepted === 'boolean' ? data.accepted : invalid()
  return { paymentId, accepted }
}

/** Parses standard Retry-After header (seconds or HTTP-date) into positive seconds. */
export function parseRetryAfterSeconds(header: unknown): number | null {
  if (typeof header !== 'string' || !header.trim()) return null
  const trimmed = header.trim()
  if (/^\d+$/.test(trimmed)) {
    const secs = Number(trimmed)
    return Number.isFinite(secs) && secs > 0 ? Math.min(secs, 60) : null
  }
  const ts = Date.parse(trimmed)
  if (!Number.isFinite(ts)) return null
  const diffSec = Math.ceil((ts - Date.now()) / 1000)
  return diffSec > 0 ? Math.min(diffSec, 60) : null
}

function ensureSession(signal?: AbortSignal) {
  signal?.throwIfAborted()
  const session = getAuthSnapshot()
  if (session.status !== 'authenticated' || !session.user) {
    throw new PaymentError('UNAUTHENTICATED', 401)
  }
  return { ...session, user: session.user }
}

function assertSameSession(
  initial: ReturnType<typeof ensureSession>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const current = getAuthSnapshot()
  if (
    current.version !== initial.version ||
    current.user?.id !== initial.user.id
  ) {
    throw new DOMException('Session changed', 'AbortError')
  }
}

function mapPaymentError(error: unknown): PaymentError {
  if (error instanceof PaymentError) return error
  const retryAfter = axios.isAxiosError(error)
    ? parseRetryAfterSeconds(error.response?.headers?.['retry-after'])
    : null
  const normalized = normalizeAuthError(error)
  return new PaymentError(normalized.code, normalized.status, retryAfter)
}

export function createPaymentApi(client: AxiosInstance): PaymentGateway {
  async function run<T>(
    signal: AbortSignal | undefined,
    task: (session: ReturnType<typeof ensureSession>) => Promise<T>,
  ): Promise<T> {
    const initial = ensureSession(signal)
    try {
      const result = await task(initial)
      assertSameSession(initial, signal)
      return result
    } catch (error) {
      if (
        signal?.aborted ||
        (error instanceof DOMException && error.name === 'AbortError') ||
        (error instanceof Error && error.name === 'CanceledError')
      ) {
        throw new DOMException('Aborted', 'AbortError')
      }
      assertSameSession(initial, signal)
      throw mapPaymentError(error)
    }
  }

  return {
    mode: 'real',

    getByAppointment(appointmentId: string, signal?: AbortSignal) {
      return run(signal, async () => {
        if (!validBigIntId(appointmentId)) {
          throw new PaymentError('RESOURCE_NOT_FOUND', 404)
        }
        const response = await client.get(
          `/api/v1/appointments/${appointmentId}/payment`,
          { signal },
        )
        return decodePaymentEnvelope(response.data)
      })
    },

    get(id: string, signal?: AbortSignal) {
      return run(signal, async () => {
        if (!validBigIntId(id)) {
          throw new PaymentError('RESOURCE_NOT_FOUND', 404)
        }
        const response = await client.get(`/api/v1/payments/${id}`, { signal })
        return decodePaymentEnvelope(response.data)
      })
    },

    list(query: PaymentListQuery, signal?: AbortSignal) {
      return run(signal, async () => {
        const page = Math.max(0, Math.floor(query.page))
        const size = Math.min(100, Math.max(1, Math.floor(query.size || 20)))
        const params: Record<string, string | number> = { page, size }
        if (query.status === 'PENDING' || query.status === 'PAID') {
          params.status = query.status
        }
        if (query.appointmentId && validBigIntId(query.appointmentId.trim())) {
          params.appointmentId = query.appointmentId.trim()
        }
        const response = await client.get('/api/v1/payments', {
          params,
          signal,
        })
        return decodePaymentPage(response.data)
      })
    },

    requestReconciliation(
      id: string,
      payload: PaymentReconciliationRequest,
      signal?: AbortSignal,
    ) {
      return run(signal, async (session) => {
        if (session.user.role !== 'ADMIN') {
          throw new PaymentError('ACCESS_DENIED', 403)
        }
        if (
          !validBigIntId(id) ||
          !Number.isSafeInteger(payload.expectedVersion) ||
          payload.expectedVersion < 0
        ) {
          throw new PaymentError('VALIDATION_FAILED', 400)
        }
        const response = await client.post(
          `/api/v1/payments/${id}/reconciliation`,
          { expectedVersion: payload.expectedVersion },
          { signal },
        )
        if (response.status !== 202 && response.status !== 200) {
          invalid()
        }
        return decodeReconciliationResponse(response.data)
      })
    },
  }
}
