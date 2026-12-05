import type { AxiosInstance } from 'axios'
import type { AppointmentStatus, CancellationType } from '@/booking/model'
import { runFinanceTask } from '@/finance/api'
import { validFinanceReference } from '@/finance/model'
import {
  FinanceError,
  MANUAL_RECEIPT_REFUND_REASONS,
  RECONCILIATION_RECORD_TYPES,
  REFUND_ELIGIBILITY_BLOCKED_REASONS,
  REFUND_REASONS,
  REFUND_STATUSES,
  isIsoInstant,
  validArbitraryVnd,
  validBigIntId,
  validCanonicalVnd,
  type CancellationPreview,
  type ReceiptRefundInput,
  type ReconciliationQueueItem,
  type ReconciliationQueuePage,
  type ReconciliationRecordType,
  type RefundApprovalInput,
  type RefundCompletionInput,
  type RefundEligibility,
  type RefundEligibilityBlockedReason,
  type RefundGateway,
  type RefundListQuery,
  type RefundPage,
  type RefundReason,
  type RefundRecord,
  type RefundReviewInput,
  type RefundStatus,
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

const ALLOWED_CANCELLATION_TYPES: ReadonlySet<string> = new Set([
  'PATIENT_REQUEST',
  'CLINIC_INITIATED',
])
const ALLOWED_REFUND_STATUSES: ReadonlySet<string> = new Set(REFUND_STATUSES)
const ALLOWED_REFUND_REASONS: ReadonlySet<string> = new Set(REFUND_REASONS)
const ALLOWED_MANUAL_REASONS: ReadonlySet<string> = new Set(
  MANUAL_RECEIPT_REFUND_REASONS,
)
const ALLOWED_BLOCKED_REASONS: ReadonlySet<string> = new Set(
  REFUND_ELIGIBILITY_BLOCKED_REASONS,
)
const ALLOWED_RECORD_TYPES: ReadonlySet<string> = new Set(
  RECONCILIATION_RECORD_TYPES,
)

const PREVIEW_KEYS = [
  'appointmentId',
  'appointmentStatus',
  'appointmentVersion',
  'blockedReason',
  'canCancel',
  'cancellationType',
  'eligibleDepositVnd',
  'policyVersion',
  'refundAmountVnd',
  'refundAnchorStartAt',
  'refundPercent',
  'retainedAmountVnd',
  'serverNow',
].sort()

const REFUND_KEYS = [
  'amountVnd',
  'appointmentId',
  'approvedAt',
  'completedAt',
  'createdAt',
  'id',
  'paymentId',
  'policyVersion',
  'reason',
  'receiptId',
  'requestedAt',
  'reviewReason',
  'status',
  'version',
].sort()

const RECON_KEYS = [
  'createdAt',
  'paymentId',
  'recordId',
  'recordType',
  'reviewReason',
].sort()

const ELIGIBILITY_KEYS = [
  'allocatedVnd',
  'amountVnd',
  'blockedReason',
  'canRefund',
  'completedRefundVnd',
  'receiptId',
  'refundableVnd',
  'reservedRefundVnd',
].sort()

const invalid = (): never => {
  throw new FinanceError('INVALID_FINANCE_RESPONSE', 500)
}

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid()

const asNonNegInt = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : invalid()

const asNullableString = (value: unknown): string | null => {
  if (value === null) return null
  return typeof value === 'string' && value.trim().length > 0
    ? value
    : invalid()
}

const asNullableId = (value: unknown): string | null => {
  if (value === null) return null
  return validBigIntId(value) ? value : invalid()
}

const asNullableIso = (value: unknown): string | null => {
  if (value === null) return null
  return isIsoInstant(value) ? value : invalid()
}

export function decodeCancellationPreviewEnvelope(
  body: unknown,
): CancellationPreview {
  const envelope = asObject(body)
  const row = asObject(envelope.data)
  if (Object.keys(row).sort().join(',') !== PREVIEW_KEYS.join(',')) invalid()

  const appointmentId = validBigIntId(row.appointmentId)
    ? row.appointmentId
    : invalid()
  const appointmentStatus =
    typeof row.appointmentStatus === 'string' &&
    ALLOWED_APPOINTMENT_STATUSES.has(row.appointmentStatus as AppointmentStatus)
      ? (row.appointmentStatus as AppointmentStatus)
      : invalid()
  const appointmentVersion = asNonNegInt(row.appointmentVersion)
  const cancellationType =
    typeof row.cancellationType === 'string' &&
    ALLOWED_CANCELLATION_TYPES.has(row.cancellationType)
      ? (row.cancellationType as CancellationType)
      : invalid()
  const policyVersion = asNullableString(row.policyVersion)
  const refundAnchorStartAt = asNullableIso(row.refundAnchorStartAt)
  const serverNow = isIsoInstant(row.serverNow) ? row.serverNow : invalid()
  const eligibleDepositVnd = validCanonicalVnd(row.eligibleDepositVnd)
    ? row.eligibleDepositVnd
    : invalid()
  const refundPercent = asNonNegInt(row.refundPercent)
  if (refundPercent > 100) invalid()
  const refundAmountVnd = validCanonicalVnd(row.refundAmountVnd)
    ? row.refundAmountVnd
    : invalid()
  const retainedAmountVnd = validCanonicalVnd(row.retainedAmountVnd)
    ? row.retainedAmountVnd
    : invalid()
  if (
    BigInt(refundAmountVnd) + BigInt(retainedAmountVnd) >
    BigInt(eligibleDepositVnd)
  ) {
    invalid()
  }
  const canCancel =
    typeof row.canCancel === 'boolean' ? row.canCancel : invalid()
  const blockedReason = asNullableString(row.blockedReason)

  return {
    appointmentId,
    appointmentStatus,
    appointmentVersion,
    cancellationType,
    policyVersion,
    refundAnchorStartAt,
    serverNow,
    eligibleDepositVnd,
    refundPercent,
    refundAmountVnd,
    retainedAmountVnd,
    canCancel,
    blockedReason,
  }
}

export function decodeRefundRow(raw: unknown): RefundRecord {
  const row = asObject(raw)
  if (Object.keys(row).sort().join(',') !== REFUND_KEYS.join(',')) invalid()

  const id = validBigIntId(row.id) ? row.id : invalid()
  const receiptId = validBigIntId(row.receiptId) ? row.receiptId : invalid()
  const appointmentId = asNullableId(row.appointmentId)
  const paymentId = asNullableId(row.paymentId)
  const amountVnd =
    validCanonicalVnd(row.amountVnd) && BigInt(row.amountVnd) > 0n
      ? row.amountVnd
      : invalid()
  const status =
    typeof row.status === 'string' && ALLOWED_REFUND_STATUSES.has(row.status)
      ? (row.status as RefundStatus)
      : invalid()
  const reason =
    typeof row.reason === 'string' && ALLOWED_REFUND_REASONS.has(row.reason)
      ? (row.reason as RefundReason)
      : invalid()
  const policyVersion = asNullableString(row.policyVersion)
  const reviewReason = asNullableString(row.reviewReason)
  const requestedAt = isIsoInstant(row.requestedAt)
    ? row.requestedAt
    : invalid()
  const approvedAt = asNullableIso(row.approvedAt)
  const completedAt = asNullableIso(row.completedAt)
  const createdAt = isIsoInstant(row.createdAt) ? row.createdAt : invalid()
  const version = asNonNegInt(row.version)

  return {
    id,
    receiptId,
    appointmentId,
    paymentId,
    amountVnd,
    status,
    reason,
    policyVersion,
    reviewReason,
    requestedAt,
    approvedAt,
    completedAt,
    createdAt,
    version,
  }
}

export function decodeRefundEnvelope(body: unknown): RefundRecord {
  const envelope = asObject(body)
  return decodeRefundRow(envelope.data)
}

export function decodeRefundArrayEnvelope(body: unknown): RefundRecord[] {
  const envelope = asObject(body)
  const items = Array.isArray(envelope.data) ? envelope.data : invalid()
  return items.map(decodeRefundRow)
}

export function decodeRefundPageEnvelope(body: unknown): RefundPage {
  const envelope = asObject(body)
  const data = asObject(envelope.data)
  const items = Array.isArray(data.items) ? data.items : invalid()
  const page = asNonNegInt(data.page)
  const size = asNonNegInt(data.size)
  if (size < 1 || size > 100) invalid()
  return {
    items: items.map(decodeRefundRow),
    page,
    size,
    totalElements: asNonNegInt(data.totalElements),
    totalPages: asNonNegInt(data.totalPages),
  }
}

export function decodeReconciliationQueueEnvelope(
  body: unknown,
): ReconciliationQueuePage {
  const envelope = asObject(body)
  const data = asObject(envelope.data)
  const items = Array.isArray(data.items) ? data.items : invalid()
  const page = asNonNegInt(data.page)
  const size = asNonNegInt(data.size)
  if (size < 1 || size > 100) invalid()
  const decoded: ReconciliationQueueItem[] = items.map((entry) => {
    const row = asObject(entry)
    if (Object.keys(row).sort().join(',') !== RECON_KEYS.join(',')) invalid()
    const recordType =
      typeof row.recordType === 'string' &&
      ALLOWED_RECORD_TYPES.has(row.recordType)
        ? (row.recordType as ReconciliationRecordType)
        : invalid()
    const recordId = validBigIntId(row.recordId) ? row.recordId : invalid()
    const paymentId = asNullableId(row.paymentId)
    const reviewReason = asNullableString(row.reviewReason)
    const createdAt = isIsoInstant(row.createdAt) ? row.createdAt : invalid()
    return { recordType, recordId, paymentId, reviewReason, createdAt }
  })
  return {
    items: decoded,
    page,
    size,
    totalElements: asNonNegInt(data.totalElements),
    totalPages: asNonNegInt(data.totalPages),
  }
}

export function decodeRefundEligibilityEnvelope(
  body: unknown,
): RefundEligibility {
  const envelope = asObject(body)
  const row = asObject(envelope.data)
  if (Object.keys(row).sort().join(',') !== ELIGIBILITY_KEYS.join(','))
    invalid()

  const receiptId = validBigIntId(row.receiptId) ? row.receiptId : invalid()
  const amountVnd =
    validArbitraryVnd(row.amountVnd) && BigInt(row.amountVnd) > 0n
      ? row.amountVnd
      : invalid()
  const allocatedVnd = validArbitraryVnd(row.allocatedVnd)
    ? row.allocatedVnd
    : invalid()
  const reservedRefundVnd = validArbitraryVnd(row.reservedRefundVnd)
    ? row.reservedRefundVnd
    : invalid()
  const completedRefundVnd = validArbitraryVnd(row.completedRefundVnd)
    ? row.completedRefundVnd
    : invalid()
  const refundableVnd = validArbitraryVnd(row.refundableVnd)
    ? row.refundableVnd
    : invalid()
  const canRefund =
    typeof row.canRefund === 'boolean' ? row.canRefund : invalid()
  const blockedReason =
    row.blockedReason === null
      ? null
      : typeof row.blockedReason === 'string' &&
          ALLOWED_BLOCKED_REASONS.has(row.blockedReason)
        ? (row.blockedReason as RefundEligibilityBlockedReason)
        : invalid()

  if (canRefund) {
    if (BigInt(refundableVnd) <= 0n || blockedReason !== null) invalid()
    const totalUsed =
      BigInt(allocatedVnd) +
      BigInt(reservedRefundVnd) +
      BigInt(completedRefundVnd) +
      BigInt(refundableVnd)
    // FIN-FINAL-02: conservation allows policy-capped refundableVnd <= available, while rejecting over-allocation.
    if (totalUsed > BigInt(amountVnd)) invalid()
  } else {
    if (refundableVnd !== '0' || blockedReason === null) invalid()
  }

  return {
    receiptId,
    amountVnd,
    allocatedVnd,
    reservedRefundVnd,
    completedRefundVnd,
    refundableVnd,
    canRefund,
    blockedReason,
  }
}

export function createRefundApi(client: AxiosInstance): RefundGateway {
  return {
    mode: 'real',

    getCancellationPreview(
      appointmentId: string,
      cancellationType?: CancellationType,
      signal?: AbortSignal,
    ) {
      return runFinanceTask(signal, async (session) => {
        if (session.user.role === 'DOCTOR') {
          throw new FinanceError('ACCESS_DENIED', 403)
        }
        if (
          session.user.role === 'PATIENT' &&
          cancellationType &&
          cancellationType !== 'PATIENT_REQUEST'
        ) {
          throw new FinanceError('ACCESS_DENIED', 403)
        }
        if (!validBigIntId(appointmentId)) {
          throw new FinanceError('RESOURCE_NOT_FOUND', 404)
        }
        const params: Record<string, string> = {}
        if (cancellationType) params.cancellationType = cancellationType
        const response = await client.get(
          `/api/v1/appointments/${appointmentId}/cancellation-preview`,
          { params, signal },
        )
        return decodeCancellationPreviewEnvelope(response.data)
      })
    },

    listByAppointment(appointmentId: string, signal?: AbortSignal) {
      return runFinanceTask(signal, async (session) => {
        if (session.user.role === 'DOCTOR') {
          throw new FinanceError('ACCESS_DENIED', 403)
        }
        if (!validBigIntId(appointmentId)) {
          throw new FinanceError('RESOURCE_NOT_FOUND', 404)
        }
        const response = await client.get(
          `/api/v1/appointments/${appointmentId}/refunds`,
          { signal },
        )
        return decodeRefundArrayEnvelope(response.data)
      })
    },

    list(query: RefundListQuery, signal?: AbortSignal) {
      return runFinanceTask(signal, async (session) => {
        if (session.user.role === 'DOCTOR') {
          throw new FinanceError('ACCESS_DENIED', 403)
        }
        const page = Math.max(0, Math.floor(query.page))
        const size = Math.min(100, Math.max(1, Math.floor(query.size || 20)))
        const params: Record<string, string | number> = { page, size }
        if (query.status && ALLOWED_REFUND_STATUSES.has(query.status)) {
          params.status = query.status
        }
        if (query.appointmentId && validBigIntId(query.appointmentId.trim())) {
          params.appointmentId = query.appointmentId.trim()
        }
        const response = await client.get('/api/v1/refunds', { params, signal })
        return decodeRefundPageEnvelope(response.data)
      })
    },

    get(id: string, signal?: AbortSignal) {
      return runFinanceTask(signal, async (session) => {
        if (session.user.role === 'DOCTOR') {
          throw new FinanceError('ACCESS_DENIED', 403)
        }
        if (!validBigIntId(id)) {
          throw new FinanceError('RESOURCE_NOT_FOUND', 404)
        }
        const response = await client.get(`/api/v1/refunds/${id}`, { signal })
        return decodeRefundEnvelope(response.data)
      })
    },

    createFromReceipt(
      receiptId: string,
      input: ReceiptRefundInput,
      signal?: AbortSignal,
    ) {
      return runFinanceTask(signal, async (session) => {
        if (session.user.role !== 'ADMIN') {
          throw new FinanceError('ACCESS_DENIED', 403)
        }
        if (
          !validBigIntId(receiptId) ||
          !validCanonicalVnd(input.amountVnd) ||
          BigInt(input.amountVnd) <= 0n ||
          !ALLOWED_MANUAL_REASONS.has(input.reason) ||
          !input.requestKey.trim() ||
          input.requestKey.trim().length > 64
        ) {
          throw new FinanceError('VALIDATION_FAILED', 400)
        }
        const response = await client.post(
          `/api/v1/receipts/${receiptId}/refunds`,
          {
            amountVnd: input.amountVnd,
            reason: input.reason,
            requestKey: input.requestKey.trim(),
          },
          { signal },
        )
        return {
          refund: decodeRefundEnvelope(response.data),
          replayed: response.status === 200,
        }
      })
    },

    approve(id: string, input: RefundApprovalInput, signal?: AbortSignal) {
      return runFinanceTask(signal, async (session) => {
        if (session.user.role !== 'ADMIN') {
          throw new FinanceError('ACCESS_DENIED', 403)
        }
        if (
          !validBigIntId(id) ||
          !Number.isSafeInteger(input.expectedVersion) ||
          input.expectedVersion < 0
        ) {
          throw new FinanceError('VALIDATION_FAILED', 400)
        }
        const response = await client.post(
          `/api/v1/refunds/${id}/approval`,
          { expectedVersion: input.expectedVersion },
          { signal },
        )
        return decodeRefundEnvelope(response.data)
      })
    },

    complete(id: string, input: RefundCompletionInput, signal?: AbortSignal) {
      return runFinanceTask(signal, async (session) => {
        if (session.user.role !== 'ADMIN') {
          throw new FinanceError('ACCESS_DENIED', 403)
        }
        const ref = input.transferReference.trim()
        const key = input.requestKey.trim()
        if (
          !validBigIntId(id) ||
          !Number.isSafeInteger(input.expectedVersion) ||
          input.expectedVersion < 0 ||
          !validFinanceReference(ref) ||
          !key ||
          key.length > 64
        ) {
          throw new FinanceError('VALIDATION_FAILED', 400)
        }
        const response = await client.post(
          `/api/v1/refunds/${id}/completion`,
          {
            expectedVersion: input.expectedVersion,
            transferReference: ref,
            requestKey: key,
          },
          { signal },
        )
        return decodeRefundEnvelope(response.data)
      })
    },

    markReview(id: string, input: RefundReviewInput, signal?: AbortSignal) {
      return runFinanceTask(signal, async (session) => {
        if (session.user.role !== 'ADMIN') {
          throw new FinanceError('ACCESS_DENIED', 403)
        }
        const reason = input.reason.trim()
        if (
          !validBigIntId(id) ||
          !Number.isSafeInteger(input.expectedVersion) ||
          input.expectedVersion < 0 ||
          reason !== 'TRANSFER_RESULT_UNKNOWN'
        ) {
          throw new FinanceError('VALIDATION_FAILED', 400)
        }
        const response = await client.post(
          `/api/v1/refunds/${id}/review`,
          {
            expectedVersion: input.expectedVersion,
            reason,
          },
          { signal },
        )
        return decodeRefundEnvelope(response.data)
      })
    },

    listReconciliationQueue(page: number, size: number, signal?: AbortSignal) {
      return runFinanceTask(signal, async (session) => {
        if (session.user.role !== 'ADMIN') {
          throw new FinanceError('ACCESS_DENIED', 403)
        }
        const safePage = Math.max(0, Math.floor(page))
        const safeSize = Math.min(100, Math.max(1, Math.floor(size || 20)))
        const response = await client.get('/api/v1/payment-reconciliation', {
          params: { page: safePage, size: safeSize },
          signal,
        })
        return decodeReconciliationQueueEnvelope(response.data)
      })
    },

    getReceiptRefundEligibility(receiptId: string, signal?: AbortSignal) {
      return runFinanceTask(signal, async (session) => {
        if (session.user.role !== 'ADMIN') {
          throw new FinanceError('ACCESS_DENIED', 403)
        }
        if (!validBigIntId(receiptId)) {
          throw new FinanceError('RESOURCE_NOT_FOUND', 404)
        }
        const response = await client.get(
          `/api/v1/receipts/${receiptId}/refund-eligibility`,
          { signal },
        )
        return decodeRefundEligibilityEnvelope(response.data)
      })
    },
  }
}
