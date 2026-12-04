import { getAuthSnapshot } from '@/auth/session-store'
import type { CancellationType } from '@/booking/model'
import type {
  BillListQuery,
  BillPage,
  BillRecord,
  BillSettlementStatus,
  BillingGateway,
  CreateManualReceiptInput,
  ReceiptRecord,
} from '@/billing/model'
import {
  FinanceError,
  dateRangeError,
  validFinanceReference,
  type DateRange,
  type FinanceGateway,
  type FinancialReport,
  type FinancialReportDaily,
} from '@/finance/model'
import type {
  CancellationPreview,
  ReceiptRefundInput,
  ReconciliationQueueItem,
  ReconciliationQueuePage,
  RefundApprovalInput,
  RefundCompletionInput,
  RefundEligibility,
  RefundEligibilityBlockedReason,
  RefundGateway,
  RefundListQuery,
  RefundPage,
  RefundRecord,
  RefundReviewInput,
} from '@/refunds/model'
import { validBigIntId, validCanonicalVnd } from '@/service-catalog/model'

// DEV/TEST-ONLY SYNTHETIC FIXTURE: aligns with S4-06 shared frozen contract. Never bundled in production builds.
interface OwnedRefund {
  ownerUserId: string
  refund: RefundRecord
  transferReference?: string
}

interface OwnedBill {
  ownerUserId: string
  bill: BillRecord
}

interface OwnedReceipt {
  ownerUserId: string
  receipt: ReceiptRecord
  reconciliationStatus: 'APPLIED' | 'REVIEW'
  reference?: string | null
  reservedRefundVnd: bigint
}

export interface FinanceMockBundle {
  refunds: RefundGateway
  billing: BillingGateway
  finance: FinanceGateway
  reset(): void
}

function deriveSettlement(
  amountVnd: string,
  allocatedVnd: string,
): BillSettlementStatus {
  const amt = BigInt(amountVnd)
  const alloc = BigInt(allocatedVnd)
  if (amt === 0n || alloc >= amt) return 'PAID'
  if (alloc > 0n) return 'PARTIALLY_PAID'
  return 'UNPAID'
}

export function createFinanceMockBundle({
  latency = 35,
  now = () => Date.now(),
}: {
  latency?: number
  now?: () => number
} = {}): FinanceMockBundle {
  const refundsById = new Map<string, OwnedRefund>()
  const billsById = new Map<string, OwnedBill>()
  const billsByAppointment = new Map<string, OwnedBill>()
  const receiptsById = new Map<string, OwnedReceipt>()
  const reconItems: ReconciliationQueueItem[] = []
  const refundKeys = new Map<string, { payload: string; refundId: string }>()
  const completeKeys = new Map<string, { payload: string; refundId: string }>()
  const billKeys = new Map<string, { payload: string; billId: string }>()
  const receiptKeys = new Map<string, { payload: string; receiptId: string }>()
  const usedRefundRefs = new Set<string>()
  const usedReceiptRefs = new Set<string>()
  let nextRefundId = 220
  let nextBillId = 420
  let nextReceiptId = 320

  function seed() {
    refundsById.clear()
    billsById.clear()
    billsByAppointment.clear()
    receiptsById.clear()
    reconItems.length = 0
    refundKeys.clear()
    completeKeys.clear()
    billKeys.clear()
    receiptKeys.clear()
    usedRefundRefs.clear()
    usedReceiptRefs.clear()

    const base = now()
    const iso = (offsetMs: number) => new Date(base + offsetMs).toISOString()

    // Receipts (verified)
    const initialReceipts: OwnedReceipt[] = [
      {
        ownerUserId: '50',
        reconciliationStatus: 'APPLIED',
        reservedRefundVnd: 100000n,
        receipt: {
          id: '301',
          billId: null,
          appointmentId: '1001',
          paymentId: '101',
          method: 'PAYOS',
          amountVnd: '100000',
          allocatedVnd: '0',
          refundedVnd: '0',
          receivedAt: iso(-7_200_000),
          createdAt: iso(-7_200_000),
        },
      },
      {
        ownerUserId: '50',
        reconciliationStatus: 'APPLIED',
        reservedRefundVnd: 0n,
        receipt: {
          id: '302',
          billId: '402',
          appointmentId: '1002',
          paymentId: '102',
          method: 'PAYOS',
          amountVnd: '50000',
          allocatedVnd: '50000',
          refundedVnd: '0',
          receivedAt: iso(-86_400_000),
          createdAt: iso(-86_400_000),
        },
      },
      {
        ownerUserId: '50',
        reconciliationStatus: 'APPLIED',
        reservedRefundVnd: 37500n,
        receipt: {
          id: '303',
          billId: null,
          appointmentId: '1003',
          paymentId: '103',
          method: 'MOCK',
          amountVnd: '75001',
          allocatedVnd: '0',
          refundedVnd: '0',
          receivedAt: iso(-172_800_000),
          createdAt: iso(-172_800_000),
        },
      },
      {
        ownerUserId: '50',
        reconciliationStatus: 'APPLIED',
        reservedRefundVnd: 0n,
        receipt: {
          id: '304',
          billId: null,
          appointmentId: '1004',
          paymentId: '104',
          method: 'PAYOS',
          amountVnd: '100000',
          allocatedVnd: '0',
          refundedVnd: '100000',
          receivedAt: iso(-259_200_000),
          createdAt: iso(-259_200_000),
        },
      },
      // Reconciliation receipts: 305 (late payment), 306 (wrong amount), 307 (unmatched)
      {
        ownerUserId: '50',
        reconciliationStatus: 'REVIEW',
        reservedRefundVnd: 0n,
        receipt: {
          id: '305',
          billId: null,
          appointmentId: '1008',
          paymentId: '108',
          method: 'PAYOS',
          amountVnd: '100000',
          allocatedVnd: '0',
          refundedVnd: '0',
          receivedAt: iso(-3_600_000),
          createdAt: iso(-3_600_000),
        },
      },
      {
        ownerUserId: '50',
        reconciliationStatus: 'REVIEW',
        reservedRefundVnd: 0n,
        receipt: {
          id: '306',
          billId: null,
          appointmentId: '1009',
          paymentId: '109',
          method: 'PAYOS',
          amountVnd: '40000',
          allocatedVnd: '0',
          refundedVnd: '0',
          receivedAt: iso(-5_400_000),
          createdAt: iso(-5_400_000),
        },
      },
      {
        ownerUserId: '51',
        reconciliationStatus: 'REVIEW',
        reservedRefundVnd: 0n,
        receipt: {
          id: '307',
          billId: null,
          appointmentId: null,
          paymentId: null,
          method: 'PAYOS',
          amountVnd: '80000',
          allocatedVnd: '0',
          refundedVnd: '0',
          receivedAt: iso(-1_800_000),
          createdAt: iso(-1_800_000),
        },
      },
    ]
    for (const r of initialReceipts) receiptsById.set(r.receipt.id, r)

    // Refunds across all 4 frozen states + cross-owner 205
    const initialRefunds: OwnedRefund[] = [
      {
        ownerUserId: '50',
        refund: {
          id: '201',
          receiptId: '301',
          appointmentId: '1001',
          paymentId: '101',
          amountVnd: '50000',
          status: 'REQUESTED',
          reason: 'PATIENT_CANCELLATION',
          policyVersion: 'S4-V1',
          reviewReason: null,
          requestedAt: iso(-3_600_000),
          approvedAt: null,
          completedAt: null,
          createdAt: iso(-3_600_000),
          version: 0,
        },
      },
      {
        ownerUserId: '50',
        refund: {
          id: '202',
          receiptId: '303',
          appointmentId: '1003',
          paymentId: '103',
          amountVnd: '37500', // 50% of 75001 rounded DOWN
          status: 'APPROVED',
          reason: 'PATIENT_CANCELLATION',
          policyVersion: 'S4-V1',
          reviewReason: null,
          requestedAt: iso(-7_200_000),
          approvedAt: iso(-5_400_000),
          completedAt: null,
          createdAt: iso(-7_200_000),
          version: 1,
        },
      },
      {
        ownerUserId: '50',
        transferReference: 'SYNTH-BANK-REF-203',
        refund: {
          id: '203',
          receiptId: '304',
          appointmentId: '1004',
          paymentId: '104',
          amountVnd: '100000',
          status: 'COMPLETED',
          reason: 'CLINIC_CANCELLATION',
          policyVersion: 'S4-V1',
          reviewReason: null,
          requestedAt: iso(-172_800_000),
          approvedAt: iso(-169_200_000),
          completedAt: iso(-86_400_000),
          createdAt: iso(-172_800_000),
          version: 2,
        },
      },
      {
        ownerUserId: '50',
        refund: {
          id: '204',
          receiptId: '301',
          appointmentId: '1001',
          paymentId: '101',
          amountVnd: '50000',
          status: 'REVIEW',
          reason: 'LATE_PAYMENT',
          policyVersion: null,
          reviewReason: 'TRANSFER_RESULT_UNKNOWN',
          requestedAt: iso(-10_800_000),
          approvedAt: iso(-9_000_000),
          completedAt: null,
          createdAt: iso(-10_800_000),
          version: 2,
        },
      },
      {
        ownerUserId: '51',
        refund: {
          id: '205',
          receiptId: '307',
          appointmentId: '1011',
          paymentId: '111',
          amountVnd: '80000',
          status: 'REQUESTED',
          reason: 'OVERPAYMENT',
          policyVersion: null,
          reviewReason: null,
          requestedAt: iso(-1_200_000),
          approvedAt: null,
          completedAt: null,
          createdAt: iso(-1_200_000),
          version: 0,
        },
      },
    ]
    usedRefundRefs.add('SYNTH-BANK-REF-203')
    for (const entry of initialRefunds) refundsById.set(entry.refund.id, entry)

    // Bills: DRAFT 401, ISSUED PARTIALLY_PAID 402, ISSUED ZERO PAID 403, CANCELLATION_FEE 404, cross-owner 405
    const initialBills: OwnedBill[] = [
      {
        ownerUserId: '50',
        bill: {
          id: '401',
          appointmentId: '1005',
          billCode: 'BILL000401',
          status: 'DRAFT',
          chargeType: 'SERVICE',
          serviceName: 'Khám nội tổng quát',
          amountVnd: '300000',
          allocatedVnd: '0',
          outstandingVnd: '300000',
          settlementStatus: 'UNPAID',
          issuedAt: null,
          createdAt: iso(-1_800_000),
          version: 0,
        },
      },
      {
        ownerUserId: '50',
        bill: {
          id: '402',
          appointmentId: '1002',
          billCode: 'BILL000402',
          status: 'ISSUED',
          chargeType: 'SERVICE',
          serviceName: 'Khám nội tổng quát',
          amountVnd: '300000',
          allocatedVnd: '50000',
          outstandingVnd: '250000',
          settlementStatus: 'PARTIALLY_PAID',
          issuedAt: iso(-3_600_000),
          createdAt: iso(-7_200_000),
          version: 1,
        },
      },
      {
        ownerUserId: '50',
        bill: {
          id: '403',
          appointmentId: '1006',
          billCode: 'BILL000403',
          status: 'ISSUED',
          chargeType: 'SERVICE',
          serviceName: 'Tư vấn sức khỏe cộng đồng',
          amountVnd: '0',
          allocatedVnd: '0',
          outstandingVnd: '0',
          settlementStatus: 'PAID',
          issuedAt: iso(-14_400_000),
          createdAt: iso(-14_400_000),
          version: 1,
        },
      },
      {
        ownerUserId: '50',
        bill: {
          id: '404',
          appointmentId: '1007',
          billCode: 'BILL000404',
          status: 'ISSUED',
          chargeType: 'CANCELLATION_FEE',
          serviceName: 'Khám chuyên khoa Tim mạch',
          amountVnd: '50000',
          allocatedVnd: '50000',
          outstandingVnd: '0',
          settlementStatus: 'PAID',
          issuedAt: iso(-28_800_000),
          createdAt: iso(-28_800_000),
          version: 1,
        },
      },
      {
        ownerUserId: '51',
        bill: {
          id: '405',
          appointmentId: '1011',
          billCode: 'BILL000405',
          status: 'ISSUED',
          chargeType: 'SERVICE',
          serviceName: 'Tư vấn tầm soát chuyên sâu',
          amountVnd: '1200000',
          allocatedVnd: '300000',
          outstandingVnd: '900000',
          settlementStatus: 'PARTIALLY_PAID',
          issuedAt: iso(-10_800_000),
          createdAt: iso(-10_800_000),
          version: 1,
        },
      },
    ]
    for (const b of initialBills) {
      billsById.set(b.bill.id, b)
      billsByAppointment.set(b.bill.appointmentId, b)
    }

    // Admin reconciliation queue matching S4-05 PaymentRepository.reviewQueue 5-key DTO
    reconItems.push(
      {
        recordType: 'RECEIPT',
        recordId: '305',
        paymentId: '108',
        reviewReason: 'LATE_PAYMENT',
        createdAt: iso(-3_600_000),
      },
      {
        recordType: 'RECEIPT',
        recordId: '306',
        paymentId: '109',
        reviewReason: 'AMOUNT_MISMATCH',
        createdAt: iso(-5_400_000),
      },
      {
        recordType: 'RECEIPT',
        recordId: '307',
        paymentId: null,
        reviewReason: 'UNKNOWN_ORDER',
        createdAt: iso(-1_800_000),
      },
      {
        recordType: 'PAYMENT',
        recordId: '108',
        paymentId: '108',
        reviewReason: 'LATE_PAYMENT',
        createdAt: iso(-3_700_000),
      },
      {
        recordType: 'WEBHOOK',
        recordId: '901',
        paymentId: null,
        reviewReason: 'VERIFICATION_REQUIRED',
        createdAt: iso(-7_200_000),
      },
    )
  }
  seed()

  async function wait(signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (latency > 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, latency)
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            reject(new DOMException('Aborted', 'AbortError'))
          },
          { once: true },
        )
      })
    }
    signal?.throwIfAborted()
  }

  async function access(signal?: AbortSignal) {
    const initial = getAuthSnapshot()
    await wait(signal)
    if (typeof window !== 'undefined' && window.__financeMockGate) {
      window.__financeMockGate.calls += 1
      await window.__financeMockGate.wait
      signal?.throwIfAborted()
    }
    const current = getAuthSnapshot()
    if (
      current.version !== initial.version ||
      current.user?.id !== initial.user?.id
    ) {
      throw new DOMException('Session changed', 'AbortError')
    }
    const faultOnce =
      typeof window !== 'undefined' ? window.__financeMockFaultOnce : undefined
    if (faultOnce !== undefined && typeof window !== 'undefined') {
      window.__financeMockFaultOnce = undefined
    }
    const fault =
      faultOnce ??
      (typeof window !== 'undefined' ? window.__financeMockFault : undefined)
    if (fault === 401) throw new FinanceError('UNAUTHENTICATED', 401)
    if (fault === 500) throw new FinanceError('SERVER_ERROR', 500)
    if (fault === 0) throw new FinanceError('NETWORK_ERROR', 0)
    if (typeof fault === 'string') {
      const status =
        fault === 'ACCESS_DENIED'
          ? 403
          : fault === 'RESOURCE_NOT_FOUND'
            ? 404
            : fault === 'VALIDATION_FAILED'
              ? 400
              : 409
      throw new FinanceError(fault, status)
    }
    if (current.status !== 'authenticated' || !current.user) {
      throw new FinanceError('UNAUTHENTICATED', 401)
    }
    return current.user
  }

  function computeEligibility(entry: OwnedReceipt): RefundEligibility {
    const amount = BigInt(entry.receipt.amountVnd)
    const allocated = BigInt(entry.receipt.allocatedVnd)
    const reserved = entry.reservedRefundVnd
    const completed = BigInt(entry.receipt.refundedVnd)
    const available = amount - allocated - reserved - completed
    let blockedReason: RefundEligibilityBlockedReason | null = null
    if (available < 0n) {
      blockedReason = 'FINANCIAL_ALLOCATION_CONFLICT'
    } else if (
      entry.reconciliationStatus !== 'REVIEW' ||
      (entry.receipt.method !== 'MOCK' && entry.receipt.method !== 'PAYOS')
    ) {
      blockedReason = 'REFUND_NOT_ELIGIBLE'
    } else if (available === 0n) {
      blockedReason = 'REFUND_AMOUNT_EXCEEDED'
    }
    return {
      receiptId: entry.receipt.id,
      amountVnd: entry.receipt.amountVnd,
      allocatedVnd: entry.receipt.allocatedVnd,
      reservedRefundVnd: reserved.toString(),
      completedRefundVnd: entry.receipt.refundedVnd,
      refundableVnd: blockedReason === null ? available.toString() : '0',
      canRefund: blockedReason === null,
      blockedReason,
    }
  }

  const refunds: RefundGateway = {
    mode: 'mock',

    async getCancellationPreview(
      appointmentId: string,
      cancellationType: CancellationType = 'PATIENT_REQUEST',
      signal?: AbortSignal,
    ): Promise<CancellationPreview> {
      const user = await access(signal)
      if (user.role === 'DOCTOR') throw new FinanceError('ACCESS_DENIED', 403)
      if (user.role === 'PATIENT' && cancellationType !== 'PATIENT_REQUEST') {
        throw new FinanceError('ACCESS_DENIED', 403)
      }
      if (!validBigIntId(appointmentId)) {
        throw new FinanceError('RESOURCE_NOT_FOUND', 404)
      }
      const nowIso = new Date(now()).toISOString()
      const anchor = new Date(now() + 30 * 3_600_000).toISOString()
      // Fixture variants by appointmentId for deterministic preview coverage
      if (appointmentId === '9002') {
        // 50% band (odd VND 75001 -> floor 37500, retained 37501)
        const isClinic = cancellationType === 'CLINIC_INITIATED'
        return {
          appointmentId,
          appointmentStatus: 'CONFIRMED',
          appointmentVersion: 2,
          cancellationType,
          policyVersion: 'S4-V1',
          refundAnchorStartAt: new Date(now() + 6 * 3_600_000).toISOString(),
          serverNow: nowIso,
          eligibleDepositVnd: '75001',
          refundPercent: isClinic ? 100 : 50,
          refundAmountVnd: isClinic ? '75001' : '37500',
          retainedAmountVnd: isClinic ? '0' : '37501',
          canCancel: true,
          blockedReason: null,
        }
      }
      if (appointmentId === '9003') {
        // < 2h band (0% patient refund, 100% clinic refund)
        const isClinic = cancellationType === 'CLINIC_INITIATED'
        return {
          appointmentId,
          appointmentStatus: 'CONFIRMED',
          appointmentVersion: 1,
          cancellationType,
          policyVersion: 'S4-V1',
          refundAnchorStartAt: new Date(now() + 30 * 60_000).toISOString(),
          serverNow: nowIso,
          eligibleDepositVnd: '100000',
          refundPercent: isClinic ? 100 : 0,
          refundAmountVnd: isClinic ? '100000' : '0',
          retainedAmountVnd: isClinic ? '0' : '100000',
          canCancel: true,
          blockedReason: null,
        }
      }
      if (appointmentId === '9004') {
        // No received money (zero deposit or legacy)
        return {
          appointmentId,
          appointmentStatus: 'PENDING',
          appointmentVersion: 0,
          cancellationType,
          policyVersion: null,
          refundAnchorStartAt: null,
          serverNow: nowIso,
          eligibleDepositVnd: '0',
          refundPercent: 0,
          refundAmountVnd: '0',
          retainedAmountVnd: '0',
          canCancel: true,
          blockedReason: null,
        }
      }
      // Default >= 24h: 100% refund
      return {
        appointmentId,
        appointmentStatus: 'CONFIRMED',
        appointmentVersion: 1,
        cancellationType,
        policyVersion: 'S4-V1',
        refundAnchorStartAt: anchor,
        serverNow: nowIso,
        eligibleDepositVnd: '100000',
        refundPercent: 100,
        refundAmountVnd: '100000',
        retainedAmountVnd: '0',
        canCancel: true,
        blockedReason: null,
      }
    },

    async listByAppointment(appointmentId: string, signal?: AbortSignal) {
      const user = await access(signal)
      if (user.role === 'DOCTOR') throw new FinanceError('ACCESS_DENIED', 403)
      if (!validBigIntId(appointmentId)) {
        throw new FinanceError('RESOURCE_NOT_FOUND', 404)
      }
      return Array.from(refundsById.values())
        .filter((e) => e.refund.appointmentId === appointmentId)
        .filter((e) =>
          user.role === 'PATIENT' ? e.ownerUserId === user.id : true,
        )
        .map((e) => ({ ...e.refund }))
    },

    async list(
      query: RefundListQuery,
      signal?: AbortSignal,
    ): Promise<RefundPage> {
      const user = await access(signal)
      if (user.role === 'DOCTOR') throw new FinanceError('ACCESS_DENIED', 403)
      let items = Array.from(refundsById.values())
        .filter((e) =>
          user.role === 'PATIENT' ? e.ownerUserId === user.id : true,
        )
        .map((e) => ({ ...e.refund }))
      if (query.status) {
        items = items.filter((item) => item.status === query.status)
      }
      if (query.appointmentId && query.appointmentId.trim()) {
        const target = query.appointmentId.trim()
        items = items.filter((item) => item.appointmentId === target)
      }
      items.sort((a, b) => {
        const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt)
        if (diff !== 0) return diff
        return Number(BigInt(b.id) - BigInt(a.id))
      })
      const page = Math.max(0, Math.floor(query.page))
      const size = Math.min(100, Math.max(1, Math.floor(query.size || 20)))
      const start = page * size
      return {
        items: items.slice(start, start + size),
        page,
        size,
        totalElements: items.length,
        totalPages: Math.ceil(items.length / size),
      }
    },

    async get(id: string, signal?: AbortSignal) {
      const user = await access(signal)
      if (user.role === 'DOCTOR') throw new FinanceError('ACCESS_DENIED', 403)
      const entry = refundsById.get(id)
      if (!entry) throw new FinanceError('RESOURCE_NOT_FOUND', 404)
      if (user.role === 'PATIENT' && entry.ownerUserId !== user.id) {
        throw new FinanceError('RESOURCE_NOT_FOUND', 404)
      }
      return { ...entry.refund }
    },

    async createFromReceipt(
      receiptId: string,
      input: ReceiptRefundInput,
      signal?: AbortSignal,
    ) {
      const user = await access(signal)
      if (user.role !== 'ADMIN') throw new FinanceError('ACCESS_DENIED', 403)
      const receiptEntry = receiptsById.get(receiptId)
      if (!receiptEntry) throw new FinanceError('RESOURCE_NOT_FOUND', 404)
      const scopedKey = `${user.id}:${receiptId}:${input.requestKey.trim()}`
      const payloadSig = JSON.stringify([input.amountVnd, input.reason])
      const existingKey = refundKeys.get(scopedKey)
      if (existingKey) {
        if (existingKey.payload !== payloadSig) {
          throw new FinanceError('IDEMPOTENCY_CONFLICT', 409)
        }
        const saved = refundsById.get(existingKey.refundId)
        if (!saved) throw new FinanceError('RESOURCE_NOT_FOUND', 404)
        return { refund: { ...saved.refund }, replayed: true }
      }
      const reqAmount = BigInt(input.amountVnd)
      const elig = computeEligibility(receiptEntry)
      if (!elig.canRefund) {
        throw new FinanceError(elig.blockedReason ?? 'REFUND_NOT_ELIGIBLE', 409)
      }
      if (reqAmount <= 0n || reqAmount > BigInt(elig.refundableVnd)) {
        throw new FinanceError('REFUND_AMOUNT_EXCEEDED', 409)
      }
      receiptEntry.reservedRefundVnd += reqAmount
      const nowIso = new Date(now()).toISOString()
      const id = String(nextRefundId++)
      const refund: RefundRecord = {
        id,
        receiptId,
        appointmentId: receiptEntry.receipt.appointmentId,
        paymentId: receiptEntry.receipt.paymentId,
        amountVnd: input.amountVnd,
        status: 'REQUESTED',
        reason: input.reason,
        policyVersion: null,
        reviewReason: null,
        requestedAt: nowIso,
        approvedAt: null,
        completedAt: null,
        createdAt: nowIso,
        version: 0,
      }
      refundsById.set(id, { ownerUserId: receiptEntry.ownerUserId, refund })
      refundKeys.set(scopedKey, { payload: payloadSig, refundId: id })
      return { refund: { ...refund }, replayed: false }
    },

    async approve(
      id: string,
      input: RefundApprovalInput,
      signal?: AbortSignal,
    ) {
      const user = await access(signal)
      if (user.role !== 'ADMIN') throw new FinanceError('ACCESS_DENIED', 403)
      const entry = refundsById.get(id)
      if (!entry) throw new FinanceError('RESOURCE_NOT_FOUND', 404)
      if (entry.refund.version !== input.expectedVersion) {
        throw new FinanceError('VERSION_CONFLICT', 409)
      }
      if (entry.refund.status !== 'REQUESTED') {
        throw new FinanceError('REFUND_INVALID_STATE', 409)
      }
      entry.refund = {
        ...entry.refund,
        status: 'APPROVED',
        approvedAt: new Date(now()).toISOString(),
        version: entry.refund.version + 1,
      }
      return { ...entry.refund }
    },

    async complete(
      id: string,
      input: RefundCompletionInput,
      signal?: AbortSignal,
    ) {
      const user = await access(signal)
      if (user.role !== 'ADMIN') throw new FinanceError('ACCESS_DENIED', 403)
      const entry = refundsById.get(id)
      if (!entry) throw new FinanceError('RESOURCE_NOT_FOUND', 404)
      const ref = input.transferReference.trim()
      if (!validFinanceReference(ref)) {
        throw new FinanceError('VALIDATION_FAILED', 400)
      }
      const scopedKey = `${user.id}:${id}:${input.requestKey.trim()}`
      const payloadSig = JSON.stringify([ref])
      const existing = completeKeys.get(scopedKey)
      if (existing) {
        if (existing.payload !== payloadSig) {
          throw new FinanceError('IDEMPOTENCY_CONFLICT', 409)
        }
        return { ...entry.refund }
      }
      if (entry.refund.version !== input.expectedVersion) {
        throw new FinanceError('VERSION_CONFLICT', 409)
      }
      if (
        entry.refund.status !== 'APPROVED' &&
        entry.refund.status !== 'REVIEW'
      ) {
        throw new FinanceError('REFUND_INVALID_STATE', 409)
      }
      if (usedRefundRefs.has(ref)) {
        throw new FinanceError('REFUND_REFERENCE_EXISTS', 409)
      }
      usedRefundRefs.add(ref)
      entry.transferReference = ref
      entry.refund = {
        ...entry.refund,
        status: 'COMPLETED',
        completedAt: new Date(now()).toISOString(),
        reviewReason: null,
        version: entry.refund.version + 1,
      }
      const rEntry = receiptsById.get(entry.refund.receiptId)
      if (rEntry) {
        const amt = BigInt(entry.refund.amountVnd)
        rEntry.reservedRefundVnd =
          rEntry.reservedRefundVnd >= amt ? rEntry.reservedRefundVnd - amt : 0n
        rEntry.receipt = {
          ...rEntry.receipt,
          refundedVnd: (BigInt(rEntry.receipt.refundedVnd) + amt).toString(),
        }
      }
      completeKeys.set(scopedKey, { payload: payloadSig, refundId: id })
      return { ...entry.refund }
    },

    async markReview(
      id: string,
      input: RefundReviewInput,
      signal?: AbortSignal,
    ) {
      const user = await access(signal)
      if (user.role !== 'ADMIN') throw new FinanceError('ACCESS_DENIED', 403)
      const entry = refundsById.get(id)
      if (!entry) throw new FinanceError('RESOURCE_NOT_FOUND', 404)
      if (input.reason.trim() !== 'TRANSFER_RESULT_UNKNOWN') {
        throw new FinanceError('VALIDATION_FAILED', 400)
      }
      if (entry.refund.version !== input.expectedVersion) {
        throw new FinanceError('VERSION_CONFLICT', 409)
      }
      if (entry.refund.status !== 'APPROVED') {
        throw new FinanceError('REFUND_INVALID_STATE', 409)
      }
      entry.refund = {
        ...entry.refund,
        status: 'REVIEW',
        reviewReason: input.reason.trim(),
        version: entry.refund.version + 1,
      }
      return { ...entry.refund }
    },

    async listReconciliationQueue(
      page: number,
      size: number,
      signal?: AbortSignal,
    ): Promise<ReconciliationQueuePage> {
      const user = await access(signal)
      if (user.role !== 'ADMIN') throw new FinanceError('ACCESS_DENIED', 403)
      const safePage = Math.max(0, Math.floor(page))
      const safeSize = Math.min(100, Math.max(1, Math.floor(size || 20)))
      const start = safePage * safeSize
      return {
        items: reconItems.slice(start, start + safeSize).map((x) => ({ ...x })),
        page: safePage,
        size: safeSize,
        totalElements: reconItems.length,
        totalPages: Math.ceil(reconItems.length / safeSize),
      }
    },

    async getReceiptRefundEligibility(receiptId: string, signal?: AbortSignal) {
      const user = await access(signal)
      if (user.role !== 'ADMIN') throw new FinanceError('ACCESS_DENIED', 403)
      const entry = receiptsById.get(receiptId)
      if (!entry) throw new FinanceError('RESOURCE_NOT_FOUND', 404)
      return computeEligibility(entry)
    },
  }

  const billing: BillingGateway = {
    mode: 'mock',

    async getByAppointment(appointmentId: string, signal?: AbortSignal) {
      const user = await access(signal)
      if (user.role === 'DOCTOR') throw new FinanceError('ACCESS_DENIED', 403)
      const entry = billsByAppointment.get(appointmentId)
      if (!entry) throw new FinanceError('RESOURCE_NOT_FOUND', 404)
      if (user.role === 'PATIENT' && entry.ownerUserId !== user.id) {
        throw new FinanceError('RESOURCE_NOT_FOUND', 404)
      }
      return { ...entry.bill }
    },

    async createForAppointment(
      appointmentId: string,
      requestKey: string,
      signal?: AbortSignal,
    ) {
      const user = await access(signal)
      if (user.role !== 'ADMIN' && user.role !== 'RECEPTIONIST') {
        throw new FinanceError('ACCESS_DENIED', 403)
      }
      const scopedKey = `${user.id}:${appointmentId}:${requestKey.trim()}`
      const savedKey = billKeys.get(scopedKey)
      if (savedKey) {
        const saved = billsById.get(savedKey.billId)
        if (!saved) throw new FinanceError('RESOURCE_NOT_FOUND', 404)
        return { bill: { ...saved.bill }, replayed: true }
      }
      if (billsByAppointment.has(appointmentId)) {
        throw new FinanceError('BILL_ALREADY_EXISTS', 409)
      }
      const id = String(nextBillId++)
      const nowIso = new Date(now()).toISOString()
      const bill: BillRecord = {
        id,
        appointmentId,
        billCode: `BILL${id.padStart(6, '0')}`,
        status: 'DRAFT',
        chargeType: 'SERVICE',
        serviceName: 'Khám nội tổng quát',
        amountVnd: '300000',
        allocatedVnd: '0',
        outstandingVnd: '300000',
        settlementStatus: 'UNPAID',
        issuedAt: null,
        createdAt: nowIso,
        version: 0,
      }
      const entry: OwnedBill = { ownerUserId: '50', bill }
      billsById.set(id, entry)
      billsByAppointment.set(appointmentId, entry)
      billKeys.set(scopedKey, { payload: appointmentId, billId: id })
      return { bill: { ...bill }, replayed: false }
    },

    async issueForAppointment(
      appointmentId: string,
      expectedVersion: number,
      signal?: AbortSignal,
    ) {
      const user = await access(signal)
      if (user.role !== 'ADMIN' && user.role !== 'RECEPTIONIST') {
        throw new FinanceError('ACCESS_DENIED', 403)
      }
      const entry = billsByAppointment.get(appointmentId)
      if (!entry) throw new FinanceError('RESOURCE_NOT_FOUND', 404)
      if (entry.bill.version !== expectedVersion) {
        throw new FinanceError('VERSION_CONFLICT', 409)
      }
      if (entry.bill.status === 'ISSUED') {
        throw new FinanceError('BILL_ALREADY_ISSUED', 409)
      }
      // Allocate eligible deposit if 300k draft 401 -> allocate 50k mock deposit automatically
      const alloc = entry.bill.id === '401' ? '50000' : entry.bill.allocatedVnd
      const out = (BigInt(entry.bill.amountVnd) - BigInt(alloc)).toString()
      entry.bill = {
        ...entry.bill,
        status: 'ISSUED',
        allocatedVnd: alloc,
        outstandingVnd: out,
        settlementStatus: deriveSettlement(entry.bill.amountVnd, alloc),
        issuedAt: new Date(now()).toISOString(),
        version: entry.bill.version + 1,
      }
      return { ...entry.bill }
    },

    async list(query: BillListQuery, signal?: AbortSignal): Promise<BillPage> {
      const user = await access(signal)
      if (user.role === 'DOCTOR') throw new FinanceError('ACCESS_DENIED', 403)
      let items = Array.from(billsById.values())
        .filter((e) =>
          user.role === 'PATIENT' ? e.ownerUserId === user.id : true,
        )
        .map((e) => ({ ...e.bill }))
      if (query.status) {
        items = items.filter((b) => b.status === query.status)
      }
      if (query.settlementStatus) {
        items = items.filter(
          (b) => b.settlementStatus === query.settlementStatus,
        )
      }
      if (query.appointmentId && query.appointmentId.trim()) {
        const target = query.appointmentId.trim()
        items = items.filter((b) => b.appointmentId === target)
      }
      items.sort((a, b) => {
        const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt)
        if (diff !== 0) return diff
        return Number(BigInt(b.id) - BigInt(a.id))
      })
      const page = Math.max(0, Math.floor(query.page))
      const size = Math.min(100, Math.max(1, Math.floor(query.size || 20)))
      const start = page * size
      return {
        items: items.slice(start, start + size),
        page,
        size,
        totalElements: items.length,
        totalPages: Math.ceil(items.length / size),
      }
    },

    async get(id: string, signal?: AbortSignal) {
      const user = await access(signal)
      if (user.role === 'DOCTOR') throw new FinanceError('ACCESS_DENIED', 403)
      const entry = billsById.get(id)
      if (!entry) throw new FinanceError('RESOURCE_NOT_FOUND', 404)
      if (user.role === 'PATIENT' && entry.ownerUserId !== user.id) {
        throw new FinanceError('RESOURCE_NOT_FOUND', 404)
      }
      return { ...entry.bill }
    },

    async listBillReceipts(billId: string, signal?: AbortSignal) {
      const user = await access(signal)
      if (user.role === 'DOCTOR') throw new FinanceError('ACCESS_DENIED', 403)
      const billEntry = billsById.get(billId)
      if (!billEntry) throw new FinanceError('RESOURCE_NOT_FOUND', 404)
      if (user.role === 'PATIENT' && billEntry.ownerUserId !== user.id) {
        throw new FinanceError('RESOURCE_NOT_FOUND', 404)
      }
      return Array.from(receiptsById.values())
        .filter((r) => r.receipt.billId === billId)
        .map((r) => ({ ...r.receipt }))
    },

    async getReceipt(id: string, signal?: AbortSignal) {
      const user = await access(signal)
      if (user.role === 'DOCTOR') throw new FinanceError('ACCESS_DENIED', 403)
      const entry = receiptsById.get(id)
      if (!entry) throw new FinanceError('RESOURCE_NOT_FOUND', 404)
      if (user.role === 'PATIENT' && entry.ownerUserId !== user.id) {
        throw new FinanceError('RESOURCE_NOT_FOUND', 404)
      }
      return { ...entry.receipt }
    },

    async recordBillReceipt(
      billId: string,
      input: CreateManualReceiptInput,
      signal?: AbortSignal,
    ) {
      const user = await access(signal)
      if (user.role !== 'ADMIN' && user.role !== 'RECEPTIONIST') {
        throw new FinanceError('ACCESS_DENIED', 403)
      }
      const billEntry = billsById.get(billId)
      if (!billEntry) throw new FinanceError('RESOURCE_NOT_FOUND', 404)

      const scopedKey = `${user.id}:${billId}:${input.requestKey.trim()}`
      const payloadSig = JSON.stringify([
        input.amountVnd,
        input.method,
        input.reference ?? null,
      ])
      const existing = receiptKeys.get(scopedKey)
      if (existing) {
        if (existing.payload !== payloadSig) {
          throw new FinanceError('IDEMPOTENCY_CONFLICT', 409)
        }
        const saved = receiptsById.get(existing.receiptId)
        if (!saved) throw new FinanceError('RESOURCE_NOT_FOUND', 404)
        return { receipt: { ...saved.receipt }, replayed: true }
      }
      if (billEntry.bill.status !== 'ISSUED') {
        throw new FinanceError('BILL_NOT_ISSUED', 409)
      }
      if (billEntry.bill.version !== input.expectedVersion) {
        throw new FinanceError('VERSION_CONFLICT', 409)
      }
      if (
        !validCanonicalVnd(input.amountVnd) ||
        BigInt(input.amountVnd) <= 0n
      ) {
        throw new FinanceError('VALIDATION_FAILED', 400)
      }
      const reqAmt = BigInt(input.amountVnd)
      const outstanding = BigInt(billEntry.bill.outstandingVnd)
      if (reqAmt > outstanding) {
        throw new FinanceError('RECEIPT_AMOUNT_EXCEEDED', 409)
      }
      const ref = input.reference ? input.reference.trim() : null
      if (input.method === 'BANK_MANUAL' && !ref) {
        throw new FinanceError('VALIDATION_FAILED', 400)
      }
      if (ref && usedReceiptRefs.has(ref)) {
        throw new FinanceError('RECEIPT_REFERENCE_EXISTS', 409)
      }
      if (ref) usedReceiptRefs.add(ref)

      const nowIso = new Date(now()).toISOString()
      const id = String(nextReceiptId++)
      const receipt: ReceiptRecord = {
        id,
        billId,
        appointmentId: billEntry.bill.appointmentId,
        paymentId: null,
        method: input.method,
        amountVnd: input.amountVnd,
        allocatedVnd: input.amountVnd,
        refundedVnd: '0',
        receivedAt: nowIso,
        createdAt: nowIso,
      }
      receiptsById.set(id, {
        ownerUserId: billEntry.ownerUserId,
        reconciliationStatus: 'APPLIED',
        receipt,
        reference: ref,
        reservedRefundVnd: 0n,
      })
      const nextAllocated = (
        BigInt(billEntry.bill.allocatedVnd) + reqAmt
      ).toString()
      const nextOutstanding = (outstanding - reqAmt).toString()
      billEntry.bill = {
        ...billEntry.bill,
        allocatedVnd: nextAllocated,
        outstandingVnd: nextOutstanding,
        settlementStatus: deriveSettlement(
          billEntry.bill.amountVnd,
          nextAllocated,
        ),
        version: billEntry.bill.version + 1,
      }
      receiptKeys.set(scopedKey, { payload: payloadSig, receiptId: id })
      return { receipt: { ...receipt }, replayed: false }
    },
  }

  const finance: FinanceGateway = {
    mode: 'mock',

    async getFinancialReport(
      range: DateRange,
      signal?: AbortSignal,
    ): Promise<FinancialReport> {
      const user = await access(signal)
      if (user.role !== 'ADMIN') throw new FinanceError('ACCESS_DENIED', 403)
      if (dateRangeError(range))
        throw new FinanceError('VALIDATION_FAILED', 400)

      // Zero-fill every Vietnam calendar day in [from, to]
      const daily: FinancialReportDaily[] = []
      const startMs = Date.parse(`${range.from}T00:00:00Z`)
      const endMs = Date.parse(`${range.to}T00:00:00Z`)
      for (let t = startMs; t <= endMs; t += 86_400_000) {
        const d = new Date(t).toISOString().slice(0, 10)
        daily.push({
          date: d,
          receivedVnd: '0',
          refundedVnd: '0',
          netCashFlowVnd: '0',
          serviceRevenueVnd: '0',
        })
      }

      // Synthetic fixtures including a negative net-cash-flow day for FE-FIN20 verification
      let gross = 0n
      let completedRefund = 0n
      let serviceRev = 0n
      if (daily.length >= 1) {
        const last = daily[daily.length - 1]
        last.receivedVnd = '50000'
        last.refundedVnd = '100000'
        last.netCashFlowVnd = '-50000' // Negative net cash flow day!
        last.serviceRevenueVnd = '300000'
        gross += 50000n
        completedRefund += 100000n
        serviceRev += 300000n
      }
      if (daily.length >= 2) {
        const prev = daily[daily.length - 2]
        prev.receivedVnd = '350000'
        prev.refundedVnd = '0'
        prev.netCashFlowVnd = '350000'
        prev.serviceRevenueVnd = '1200000'
        gross += 350000n
        serviceRev += 1200000n
      }

      const net = gross - completedRefund
      return {
        from: range.from,
        to: range.to,
        timezone: 'Asia/Ho_Chi_Minh',
        asOf: new Date(now()).toISOString(),
        summary: {
          grossReceivedVnd: gross.toString(),
          completedRefundVnd: completedRefund.toString(),
          netCashFlowVnd: net.toString(),
          heldDepositVnd: '150000',
          pendingRefundVnd: '137500',
          serviceRevenueVnd: serviceRev.toString(),
          cancellationFeeVnd: '50000',
          noShowFeeVnd: '0',
          outstandingVnd: '1150000',
          reconciliationVnd: '220000',
          completedUnbilledCount: 1,
        },
        daily,
        byService: [
          {
            medicalServiceId: '5',
            serviceName: 'Tư vấn tầm soát chuyên sâu',
            serviceRevenueVnd: '1200000',
            billCount: 1,
          },
          {
            medicalServiceId: '1',
            serviceName: 'Khám nội tổng quát',
            serviceRevenueVnd: '300000',
            billCount: 1,
          },
        ],
      }
    },
  }

  return { refunds, billing, finance, reset: seed }
}

let sharedBundle: FinanceMockBundle | null = null

export function getFinanceMockBundle(): FinanceMockBundle {
  if (!sharedBundle) {
    sharedBundle = createFinanceMockBundle()
  }
  return sharedBundle
}

declare global {
  interface Window {
    __financeMockGate?: { wait: Promise<void>; calls: number }
    __financeMockFaultOnce?: Window['__financeMockFault']
    __financeMockFault?:
      | 0
      | 401
      | 500
      | 'REFUND_PREVIEW_CHANGED'
      | 'REFUND_AMOUNT_EXCEEDED'
      | 'REFUND_NOT_ELIGIBLE'
      | 'REFUND_INVALID_STATE'
      | 'REFUND_REFERENCE_EXISTS'
      | 'BILL_ALREADY_EXISTS'
      | 'BILL_NOT_ELIGIBLE'
      | 'BILL_ALREADY_ISSUED'
      | 'BILL_NOT_ISSUED'
      | 'RECEIPT_AMOUNT_EXCEEDED'
      | 'RECEIPT_REFERENCE_EXISTS'
      | 'FINANCIAL_ALLOCATION_CONFLICT'
      | 'VERSION_CONFLICT'
      | 'IDEMPOTENCY_CONFLICT'
      | 'ACCESS_DENIED'
      | 'RESOURCE_NOT_FOUND'
      | 'VALIDATION_FAILED'
  }
}
