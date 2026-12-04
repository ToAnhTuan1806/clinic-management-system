import type { AxiosInstance } from 'axios'
import { runFinanceTask } from '@/finance/api'
import { validFinanceReference } from '@/finance/model'
import {
  BILL_CHARGE_TYPES,
  BILL_SETTLEMENT_STATUSES,
  BILL_STATUSES,
  FinanceError,
  RECEIPT_METHODS,
  isIsoInstant,
  validBigIntId,
  validCanonicalVnd,
  type BillChargeType,
  type BillListQuery,
  type BillPage,
  type BillRecord,
  type BillSettlementStatus,
  type BillStatus,
  type BillingGateway,
  type CreateManualReceiptInput,
  type ReceiptMethod,
  type ReceiptRecord,
} from './model'

const ALLOWED_BILL_STATUSES: ReadonlySet<string> = new Set(BILL_STATUSES)
const ALLOWED_CHARGE_TYPES: ReadonlySet<string> = new Set(BILL_CHARGE_TYPES)
const ALLOWED_SETTLEMENTS: ReadonlySet<string> = new Set(
  BILL_SETTLEMENT_STATUSES,
)
const ALLOWED_METHODS: ReadonlySet<string> = new Set(RECEIPT_METHODS)

const BILL_KEYS = [
  'allocatedVnd',
  'amountVnd',
  'appointmentId',
  'billCode',
  'chargeType',
  'createdAt',
  'id',
  'issuedAt',
  'outstandingVnd',
  'serviceName',
  'settlementStatus',
  'status',
  'version',
].sort()

const RECEIPT_KEYS = [
  'allocatedVnd',
  'amountVnd',
  'appointmentId',
  'billId',
  'createdAt',
  'id',
  'method',
  'paymentId',
  'receivedAt',
  'refundedVnd',
].sort()

const invalid = (): never => {
  throw new FinanceError('INVALID_FINANCE_RESPONSE', 500)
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

const asNullableId = (value: unknown): string | null => {
  if (value === null) return null
  return validBigIntId(value) ? value : invalid()
}

const asNullableIso = (value: unknown): string | null => {
  if (value === null) return null
  return isIsoInstant(value) ? value : invalid()
}

export function decodeBillRow(raw: unknown): BillRecord {
  const row = asObject(raw)
  if (Object.keys(row).sort().join(',') !== BILL_KEYS.join(',')) invalid()

  const id = validBigIntId(row.id) ? row.id : invalid()
  const appointmentId = validBigIntId(row.appointmentId)
    ? row.appointmentId
    : invalid()
  const billCode = asNonEmptyString(row.billCode)
  const status =
    typeof row.status === 'string' && ALLOWED_BILL_STATUSES.has(row.status)
      ? (row.status as BillStatus)
      : invalid()
  const chargeType =
    typeof row.chargeType === 'string' &&
    ALLOWED_CHARGE_TYPES.has(row.chargeType)
      ? (row.chargeType as BillChargeType)
      : invalid()
  const serviceName = asNonEmptyString(row.serviceName)
  const amountVnd = validCanonicalVnd(row.amountVnd) ? row.amountVnd : invalid()
  const allocatedVnd = validCanonicalVnd(row.allocatedVnd)
    ? row.allocatedVnd
    : invalid()
  const outstandingVnd = validCanonicalVnd(row.outstandingVnd)
    ? row.outstandingVnd
    : invalid()
  if (BigInt(allocatedVnd) > BigInt(amountVnd)) invalid()
  if (BigInt(allocatedVnd) + BigInt(outstandingVnd) !== BigInt(amountVnd)) {
    invalid()
  }
  const settlementStatus =
    typeof row.settlementStatus === 'string' &&
    ALLOWED_SETTLEMENTS.has(row.settlementStatus)
      ? (row.settlementStatus as BillSettlementStatus)
      : invalid()
  const issuedAt = asNullableIso(row.issuedAt)
  const createdAt = isIsoInstant(row.createdAt) ? row.createdAt : invalid()
  const version = asNonNegInt(row.version)

  return {
    id,
    appointmentId,
    billCode,
    status,
    chargeType,
    serviceName,
    amountVnd,
    allocatedVnd,
    outstandingVnd,
    settlementStatus,
    issuedAt,
    createdAt,
    version,
  }
}

export function decodeBillEnvelope(body: unknown): BillRecord {
  const envelope = asObject(body)
  return decodeBillRow(envelope.data)
}

export function decodeBillPageEnvelope(body: unknown): BillPage {
  const envelope = asObject(body)
  const data = asObject(envelope.data)
  const items = Array.isArray(data.items) ? data.items : invalid()
  const page = asNonNegInt(data.page)
  const size = asNonNegInt(data.size)
  if (size < 1 || size > 100) invalid()
  return {
    items: items.map(decodeBillRow),
    page,
    size,
    totalElements: asNonNegInt(data.totalElements),
    totalPages: asNonNegInt(data.totalPages),
  }
}

export function decodeReceiptRow(raw: unknown): ReceiptRecord {
  const row = asObject(raw)
  if (Object.keys(row).sort().join(',') !== RECEIPT_KEYS.join(',')) invalid()

  const id = validBigIntId(row.id) ? row.id : invalid()
  const billId = asNullableId(row.billId)
  const appointmentId = asNullableId(row.appointmentId)
  const paymentId = asNullableId(row.paymentId)
  const method =
    typeof row.method === 'string' && ALLOWED_METHODS.has(row.method)
      ? (row.method as ReceiptMethod)
      : invalid()
  const amountVnd =
    validCanonicalVnd(row.amountVnd) && BigInt(row.amountVnd) > 0n
      ? row.amountVnd
      : invalid()
  const allocatedVnd = validCanonicalVnd(row.allocatedVnd)
    ? row.allocatedVnd
    : invalid()
  const refundedVnd = validCanonicalVnd(row.refundedVnd)
    ? row.refundedVnd
    : invalid()
  if (BigInt(allocatedVnd) + BigInt(refundedVnd) > BigInt(amountVnd)) invalid()
  const receivedAt = isIsoInstant(row.receivedAt) ? row.receivedAt : invalid()
  const createdAt = isIsoInstant(row.createdAt) ? row.createdAt : invalid()

  return {
    id,
    billId,
    appointmentId,
    paymentId,
    method,
    amountVnd,
    allocatedVnd,
    refundedVnd,
    receivedAt,
    createdAt,
  }
}

export function decodeReceiptEnvelope(body: unknown): ReceiptRecord {
  const envelope = asObject(body)
  return decodeReceiptRow(envelope.data)
}

export function decodeReceiptArrayEnvelope(body: unknown): ReceiptRecord[] {
  const envelope = asObject(body)
  const items = Array.isArray(envelope.data) ? envelope.data : invalid()
  return items.map(decodeReceiptRow)
}

export function createBillingApi(client: AxiosInstance): BillingGateway {
  return {
    mode: 'real',

    getByAppointment(appointmentId: string, signal?: AbortSignal) {
      return runFinanceTask(signal, async (session) => {
        if (session.user.role === 'DOCTOR') {
          throw new FinanceError('ACCESS_DENIED', 403)
        }
        if (!validBigIntId(appointmentId)) {
          throw new FinanceError('RESOURCE_NOT_FOUND', 404)
        }
        const response = await client.get(
          `/api/v1/appointments/${appointmentId}/bill`,
          { signal },
        )
        return decodeBillEnvelope(response.data)
      })
    },

    createForAppointment(
      appointmentId: string,
      requestKey: string,
      signal?: AbortSignal,
    ) {
      return runFinanceTask(signal, async (session) => {
        if (
          session.user.role !== 'ADMIN' &&
          session.user.role !== 'RECEPTIONIST'
        ) {
          throw new FinanceError('ACCESS_DENIED', 403)
        }
        const key = requestKey.trim()
        if (!validBigIntId(appointmentId) || !key || key.length > 64) {
          throw new FinanceError('VALIDATION_FAILED', 400)
        }
        const response = await client.post(
          `/api/v1/appointments/${appointmentId}/bill`,
          { requestKey: key },
          { signal },
        )
        return {
          bill: decodeBillEnvelope(response.data),
          replayed: response.status === 200,
        }
      })
    },

    issueForAppointment(
      appointmentId: string,
      expectedVersion: number,
      signal?: AbortSignal,
    ) {
      return runFinanceTask(signal, async (session) => {
        if (
          session.user.role !== 'ADMIN' &&
          session.user.role !== 'RECEPTIONIST'
        ) {
          throw new FinanceError('ACCESS_DENIED', 403)
        }
        if (
          !validBigIntId(appointmentId) ||
          !Number.isSafeInteger(expectedVersion) ||
          expectedVersion < 0
        ) {
          throw new FinanceError('VALIDATION_FAILED', 400)
        }
        const response = await client.post(
          `/api/v1/appointments/${appointmentId}/bill/issuance`,
          { expectedVersion },
          { signal },
        )
        return decodeBillEnvelope(response.data)
      })
    },

    list(query: BillListQuery, signal?: AbortSignal) {
      return runFinanceTask(signal, async (session) => {
        if (session.user.role === 'DOCTOR') {
          throw new FinanceError('ACCESS_DENIED', 403)
        }
        const page = Math.max(0, Math.floor(query.page))
        const size = Math.min(100, Math.max(1, Math.floor(query.size || 20)))
        const params: Record<string, string | number> = { page, size }
        if (query.status && ALLOWED_BILL_STATUSES.has(query.status)) {
          params.status = query.status
        }
        if (
          query.settlementStatus &&
          ALLOWED_SETTLEMENTS.has(query.settlementStatus)
        ) {
          params.settlementStatus = query.settlementStatus
        }
        if (query.appointmentId && validBigIntId(query.appointmentId.trim())) {
          params.appointmentId = query.appointmentId.trim()
        }
        const response = await client.get('/api/v1/bills', { params, signal })
        return decodeBillPageEnvelope(response.data)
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
        const response = await client.get(`/api/v1/bills/${id}`, { signal })
        return decodeBillEnvelope(response.data)
      })
    },

    listBillReceipts(billId: string, signal?: AbortSignal) {
      return runFinanceTask(signal, async (session) => {
        if (session.user.role === 'DOCTOR') {
          throw new FinanceError('ACCESS_DENIED', 403)
        }
        if (!validBigIntId(billId)) {
          throw new FinanceError('RESOURCE_NOT_FOUND', 404)
        }
        const response = await client.get(`/api/v1/bills/${billId}/receipts`, {
          signal,
        })
        return decodeReceiptArrayEnvelope(response.data)
      })
    },

    getReceipt(id: string, signal?: AbortSignal) {
      return runFinanceTask(signal, async (session) => {
        if (session.user.role === 'DOCTOR') {
          throw new FinanceError('ACCESS_DENIED', 403)
        }
        if (!validBigIntId(id)) {
          throw new FinanceError('RESOURCE_NOT_FOUND', 404)
        }
        const response = await client.get(`/api/v1/receipts/${id}`, { signal })
        return decodeReceiptEnvelope(response.data)
      })
    },

    recordBillReceipt(
      billId: string,
      input: CreateManualReceiptInput,
      signal?: AbortSignal,
    ) {
      return runFinanceTask(signal, async (session) => {
        if (
          session.user.role !== 'ADMIN' &&
          session.user.role !== 'RECEPTIONIST'
        ) {
          throw new FinanceError('ACCESS_DENIED', 403)
        }
        const key = input.requestKey.trim()
        const ref = input.reference ? input.reference.trim() : null
        if (
          !validBigIntId(billId) ||
          !validCanonicalVnd(input.amountVnd) ||
          BigInt(input.amountVnd) <= 0n ||
          (input.method !== 'CASH' && input.method !== 'BANK_MANUAL') ||
          (input.method === 'BANK_MANUAL' && !ref) ||
          (ref !== null && !validFinanceReference(ref)) ||
          !key ||
          key.length > 64 ||
          !Number.isSafeInteger(input.expectedVersion) ||
          input.expectedVersion < 0
        ) {
          throw new FinanceError('VALIDATION_FAILED', 400)
        }
        const response = await client.post(
          `/api/v1/bills/${billId}/receipts`,
          {
            amountVnd: input.amountVnd,
            method: input.method,
            reference: ref,
            requestKey: key,
            expectedVersion: input.expectedVersion,
          },
          { signal },
        )
        return {
          receipt: decodeReceiptEnvelope(response.data),
          replayed: response.status === 200,
        }
      })
    },
  }
}
