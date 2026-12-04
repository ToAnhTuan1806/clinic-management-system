import type { AxiosInstance } from 'axios'
import { normalizeAuthError } from '@/auth/errors'
import { getAuthSnapshot } from '@/auth/session-store'
import type { AppointmentStatus } from '@/booking/model'
import {
  isAllowedSlotMinutes,
  validBigIntId,
  validCanonicalVnd,
} from '@/service-catalog/model'
import {
  CheckoutError,
  isIsoInstant,
  validateCheckoutInput,
  type CheckoutCreateInput,
  type CheckoutGateway,
  type CheckoutSnapshot,
} from './model'

const ALLOWED_STATUSES: ReadonlySet<AppointmentStatus> = new Set([
  'AWAITING_PAYMENT',
  'PENDING',
  'CONFIRMED',
  'CHECKED_IN',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW',
])

const EXPECTED_KEYS = [
  'appointmentId',
  'patientId',
  'doctorId',
  'scheduleId',
  'medicalServiceId',
  'serviceCode',
  'serviceName',
  'priceVnd',
  'depositVnd',
  'slotMinutes',
  'startAt',
  'endAt',
  'status',
  'holdExpiresAt',
  'serverNow',
  'version',
].sort()

const invalid = (): never => {
  throw new CheckoutError('INVALID_CHECKOUT_RESPONSE', 500)
}

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid()

const asNonEmptyString = (value: unknown) =>
  typeof value === 'string' && value.trim().length > 0 ? value : invalid()

const asNonNegInt = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : invalid()

export function decodeCheckoutSnapshot(body: unknown): CheckoutSnapshot {
  const envelope = asObject(body)
  const row = asObject(envelope.data)
  if (Object.keys(row).sort().join(',') !== EXPECTED_KEYS.join(',')) invalid()

  const appointmentId = validBigIntId(row.appointmentId)
    ? row.appointmentId
    : invalid()
  const patientId = validBigIntId(row.patientId) ? row.patientId : invalid()
  const doctorId = validBigIntId(row.doctorId) ? row.doctorId : invalid()
  const scheduleId = validBigIntId(row.scheduleId) ? row.scheduleId : invalid()
  const medicalServiceId = validBigIntId(row.medicalServiceId)
    ? row.medicalServiceId
    : invalid()
  const serviceCode = asNonEmptyString(row.serviceCode)
  const serviceName = asNonEmptyString(row.serviceName)
  const priceVnd = validCanonicalVnd(row.priceVnd) ? row.priceVnd : invalid()
  const depositVnd = validCanonicalVnd(row.depositVnd)
    ? row.depositVnd
    : invalid()
  if (BigInt(depositVnd) > BigInt(priceVnd)) invalid()
  const slotMinutes = isAllowedSlotMinutes(row.slotMinutes)
    ? row.slotMinutes
    : invalid()
  const startAt = isIsoInstant(row.startAt) ? row.startAt : invalid()
  const endAt = isIsoInstant(row.endAt) ? row.endAt : invalid()
  if (Date.parse(endAt) <= Date.parse(startAt)) invalid()
  const status =
    typeof row.status === 'string' &&
    ALLOWED_STATUSES.has(row.status as AppointmentStatus)
      ? (row.status as AppointmentStatus)
      : invalid()
  const holdExpiresAt =
    row.holdExpiresAt === null
      ? null
      : isIsoInstant(row.holdExpiresAt)
        ? row.holdExpiresAt
        : invalid()
  if (status === 'AWAITING_PAYMENT' && holdExpiresAt === null) invalid()
  const serverNow = isIsoInstant(row.serverNow) ? row.serverNow : invalid()
  const version = asNonNegInt(row.version)

  return {
    appointmentId,
    patientId,
    doctorId,
    scheduleId,
    medicalServiceId,
    serviceCode,
    serviceName,
    priceVnd,
    depositVnd,
    slotMinutes,
    startAt,
    endAt,
    status,
    holdExpiresAt,
    serverNow,
    version,
  }
}

function ensureSession(signal?: AbortSignal) {
  signal?.throwIfAborted()
  const session = getAuthSnapshot()
  if (session.status !== 'authenticated' || !session.user) {
    throw new CheckoutError('UNAUTHENTICATED', 401)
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

function mapCheckoutError(error: unknown): CheckoutError {
  if (error instanceof CheckoutError) return error
  const normalized = normalizeAuthError(error)
  return new CheckoutError(normalized.code, normalized.status)
}

export function createCheckoutApi(client: AxiosInstance): CheckoutGateway {
  async function run<T>(
    signal: AbortSignal | undefined,
    task: (session: ReturnType<typeof ensureSession>) => Promise<T>,
  ): Promise<T> {
    const session = ensureSession(signal)
    try {
      const result = await task(session)
      assertSameSession(session, signal)
      return result
    } catch (error) {
      if (signal?.aborted || error instanceof DOMException) throw error
      throw mapCheckoutError(error)
    }
  }

  return {
    mode: 'real',
    create(input: CheckoutCreateInput, signal?: AbortSignal) {
      return run(signal, async (session) => {
        const errors = validateCheckoutInput(input, session.user.role)
        if (Object.keys(errors).length > 0) {
          throw new CheckoutError('VALIDATION_FAILED', 400)
        }
        // Strictly frozen S4-07 payload: never send doctorId, endAt, priceVnd, depositVnd, status, holdExpiresAt, or financialOwnerUserId.
        const payload: Record<string, string> = {
          medicalServiceId: input.medicalServiceId,
          scheduleId: input.scheduleId,
          startAt: input.startAt,
          requestKey: input.requestKey.trim(),
          expectedPriceVnd: input.expectedPriceVnd,
          expectedDepositVnd: input.expectedDepositVnd,
        }
        const trimmedReason = input.reason?.trim()
        if (trimmedReason) payload.reason = trimmedReason
        if (session.user.role === 'RECEPTIONIST' && input.patientId) {
          payload.patientId = input.patientId
        }
        const response = await client.post(
          '/api/v1/appointment-checkouts',
          payload,
          { signal },
        )
        return {
          snapshot: decodeCheckoutSnapshot(response.data),
          replayed: response.status === 200,
        }
      })
    },
    get(appointmentId: string, signal?: AbortSignal) {
      return run(signal, async () => {
        if (!validBigIntId(appointmentId)) {
          throw new CheckoutError('RESOURCE_NOT_FOUND', 404)
        }
        const response = await client.get(
          `/api/v1/appointment-checkouts/${appointmentId}`,
          { signal },
        )
        return decodeCheckoutSnapshot(response.data)
      })
    },
  }
}
