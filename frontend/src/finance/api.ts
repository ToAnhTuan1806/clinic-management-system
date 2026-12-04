import type { AxiosInstance } from 'axios'
import { normalizeAuthError } from '@/auth/errors'
import { getAuthSnapshot } from '@/auth/session-store'
import { dateRangeError, type DateRange } from '@/operations/api'
import {
  FinanceError,
  isIsoInstant,
  validArbitraryVnd,
  validBigIntId,
  validSignedArbitraryVnd,
  type FinanceGateway,
  type FinancialReport,
  type FinancialReportByService,
  type FinancialReportDaily,
  type FinancialReportSummary,
} from './model'

const REPORT_KEYS = [
  'asOf',
  'byService',
  'daily',
  'from',
  'summary',
  'timezone',
  'to',
].sort()

const SUMMARY_KEYS = [
  'cancellationFeeVnd',
  'completedRefundVnd',
  'completedUnbilledCount',
  'grossReceivedVnd',
  'heldDepositVnd',
  'netCashFlowVnd',
  'noShowFeeVnd',
  'outstandingVnd',
  'pendingRefundVnd',
  'reconciliationVnd',
  'serviceRevenueVnd',
].sort()

const DAILY_KEYS = [
  'date',
  'netCashFlowVnd',
  'receivedVnd',
  'refundedVnd',
  'serviceRevenueVnd',
].sort()

const BY_SERVICE_KEYS = [
  'billCount',
  'medicalServiceId',
  'serviceName',
  'serviceRevenueVnd',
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

const asDate = (value: unknown) =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? value
    : invalid()

const asUnsignedVnd = (value: unknown) =>
  validArbitraryVnd(value) ? value : invalid()

const asSignedVnd = (value: unknown) =>
  validSignedArbitraryVnd(value) ? value : invalid()

const asNonEmptyString = (value: unknown) =>
  typeof value === 'string' && value.trim().length > 0 ? value : invalid()

function decodeSummary(raw: unknown): FinancialReportSummary {
  const row = asObject(raw)
  if (Object.keys(row).sort().join(',') !== SUMMARY_KEYS.join(',')) invalid()
  return {
    grossReceivedVnd: asUnsignedVnd(row.grossReceivedVnd),
    completedRefundVnd: asUnsignedVnd(row.completedRefundVnd),
    netCashFlowVnd: asSignedVnd(row.netCashFlowVnd),
    heldDepositVnd: asUnsignedVnd(row.heldDepositVnd),
    pendingRefundVnd: asUnsignedVnd(row.pendingRefundVnd),
    serviceRevenueVnd: asUnsignedVnd(row.serviceRevenueVnd),
    cancellationFeeVnd: asUnsignedVnd(row.cancellationFeeVnd),
    noShowFeeVnd: asUnsignedVnd(row.noShowFeeVnd),
    outstandingVnd: asUnsignedVnd(row.outstandingVnd),
    reconciliationVnd: asUnsignedVnd(row.reconciliationVnd),
    completedUnbilledCount: asNonNegInt(row.completedUnbilledCount),
  }
}

function decodeDaily(raw: unknown): FinancialReportDaily {
  const row = asObject(raw)
  if (Object.keys(row).sort().join(',') !== DAILY_KEYS.join(',')) invalid()
  return {
    date: asDate(row.date),
    receivedVnd: asUnsignedVnd(row.receivedVnd),
    refundedVnd: asUnsignedVnd(row.refundedVnd),
    netCashFlowVnd: asSignedVnd(row.netCashFlowVnd),
    serviceRevenueVnd: asUnsignedVnd(row.serviceRevenueVnd),
  }
}

function decodeByService(raw: unknown): FinancialReportByService {
  const row = asObject(raw)
  if (Object.keys(row).sort().join(',') !== BY_SERVICE_KEYS.join(',')) invalid()
  return {
    medicalServiceId: validBigIntId(row.medicalServiceId)
      ? row.medicalServiceId
      : invalid(),
    serviceName: asNonEmptyString(row.serviceName),
    serviceRevenueVnd: asUnsignedVnd(row.serviceRevenueVnd),
    billCount: asNonNegInt(row.billCount),
  }
}

export function decodeFinancialReportEnvelope(body: unknown): FinancialReport {
  const envelope = asObject(body)
  const row = asObject(envelope.data)
  if (Object.keys(row).sort().join(',') !== REPORT_KEYS.join(',')) invalid()
  const from = asDate(row.from)
  const to = asDate(row.to)
  if (dateRangeError({ from, to })) invalid()
  if (row.timezone !== 'Asia/Ho_Chi_Minh') invalid()
  const asOf = isIsoInstant(row.asOf) ? row.asOf : invalid()
  const dailyArr = Array.isArray(row.daily) ? row.daily : invalid()
  const byServiceArr = Array.isArray(row.byService) ? row.byService : invalid()
  return {
    from,
    to,
    timezone: 'Asia/Ho_Chi_Minh',
    asOf,
    summary: decodeSummary(row.summary),
    daily: dailyArr.map(decodeDaily),
    byService: byServiceArr.map(decodeByService),
  }
}

export function ensureFinanceSession(signal?: AbortSignal) {
  signal?.throwIfAborted()
  const session = getAuthSnapshot()
  if (session.status !== 'authenticated' || !session.user) {
    throw new FinanceError('UNAUTHENTICATED', 401)
  }
  return { ...session, user: session.user }
}

export function assertSameFinanceSession(
  initial: ReturnType<typeof ensureFinanceSession>,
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

export function mapFinanceError(error: unknown): FinanceError {
  if (error instanceof FinanceError) return error
  const normalized = normalizeAuthError(error)
  return new FinanceError(normalized.code, normalized.status)
}

export async function runFinanceTask<T>(
  signal: AbortSignal | undefined,
  task: (session: ReturnType<typeof ensureFinanceSession>) => Promise<T>,
): Promise<T> {
  const initial = ensureFinanceSession(signal)
  try {
    const result = await task(initial)
    assertSameFinanceSession(initial, signal)
    return result
  } catch (error) {
    if (
      signal?.aborted ||
      (error instanceof DOMException && error.name === 'AbortError') ||
      (error instanceof Error && error.name === 'CanceledError')
    ) {
      throw new DOMException('Aborted', 'AbortError')
    }
    assertSameFinanceSession(initial, signal)
    throw mapFinanceError(error)
  }
}

export function createFinanceApi(client: AxiosInstance): FinanceGateway {
  return {
    mode: 'real',
    getFinancialReport(range: DateRange, signal?: AbortSignal) {
      return runFinanceTask(signal, async (session) => {
        if (session.user.role !== 'ADMIN') {
          throw new FinanceError('ACCESS_DENIED', 403)
        }
        if (dateRangeError(range)) {
          throw new FinanceError('VALIDATION_FAILED', 400)
        }
        const response = await client.get('/api/v1/reports/financial', {
          params: { from: range.from, to: range.to },
          signal,
        })
        const report = decodeFinancialReportEnvelope(response.data)
        if (report.from !== range.from || report.to !== range.to) invalid()
        return report
      })
    },
  }
}
