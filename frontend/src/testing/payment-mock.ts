import { getAuthSnapshot } from '@/auth/session-store'
import type { AppointmentStatus } from '@/booking/model'
import {
  PaymentError,
  type PaymentGateway,
  type PaymentListQuery,
  type PaymentOperationStatus,
  type PaymentOrder,
  type PaymentPage,
  type PaymentProvider,
  type PaymentReconciliationRequest,
  type PaymentReviewReason,
  type PaymentStatus,
} from '@/payment/model'
import { validBigIntId } from '@/service-catalog/model'

// DEV/TEST-ONLY SYNTHETIC FIXTURE: aligns with S4-05 frozen payment contract. Never bundled in production builds.
export interface MockPaymentEntry {
  payment: PaymentOrder
  ownerUserId: string
}

export interface PaymentMockController {
  registerFromCheckout(input: {
    appointmentId: string
    ownerUserId: string
    amountVnd: string
    appointmentStatus: AppointmentStatus
    holdExpiresAt: string | null
    nowMs: number
    provider?: PaymentProvider
  }): PaymentOrder
  syncAppointmentStatus(
    appointmentId: string,
    appointmentStatus: AppointmentStatus,
  ): void
  mutate(
    paymentId: string,
    patch: Partial<
      Pick<
        PaymentOrder,
        | 'status'
        | 'operationStatus'
        | 'receivedVnd'
        | 'qrCode'
        | 'checkoutUrl'
        | 'appointmentStatus'
        | 'holdExpiresAt'
        | 'paidAt'
        | 'reviewReason'
        | 'provider'
      >
    >,
  ): PaymentOrder | null
  getByAppointmentRaw(appointmentId: string): PaymentOrder | null
  reset(): void
}

function buildDefaultFixtures(baseNowMs: number): MockPaymentEntry[] {
  const iso = (offsetMs: number) => new Date(baseNowMs + offsetMs).toISOString()
  return [
    {
      ownerUserId: '50',
      payment: {
        id: '101',
        appointmentId: '1001',
        orderCode: '100001',
        provider: 'MOCK',
        status: 'PENDING',
        operationStatus: 'READY',
        amountVnd: '50000',
        receivedVnd: '0',
        qrCode: 'CLINICOS-MOCK-100001',
        checkoutUrl: null,
        appointmentStatus: 'AWAITING_PAYMENT',
        holdExpiresAt: iso(9 * 60_000),
        serverNow: iso(0),
        paidAt: null,
        reviewReason: null,
        createdAt: iso(-60_000),
        version: 0,
      },
    },
    {
      ownerUserId: '50',
      payment: {
        id: '102',
        appointmentId: '1002',
        orderCode: '100002',
        provider: 'PAYOS',
        status: 'PENDING',
        operationStatus: 'READY',
        amountVnd: '100000',
        receivedVnd: '0',
        qrCode:
          '00020101021238570010A000000727012700069704220113CLINICOS100002',
        checkoutUrl: 'https://pay.payos.vn/web/synthetic-order-100002',
        appointmentStatus: 'AWAITING_PAYMENT',
        holdExpiresAt: iso(8 * 60_000),
        serverNow: iso(0),
        paidAt: null,
        reviewReason: null,
        createdAt: iso(-120_000),
        version: 0,
      },
    },
    {
      ownerUserId: '50',
      payment: {
        id: '103',
        appointmentId: '1003',
        orderCode: '100003',
        provider: 'MOCK',
        status: 'PAID',
        operationStatus: 'READY',
        amountVnd: '50000',
        receivedVnd: '50000',
        qrCode: 'CLINICOS-MOCK-100003',
        checkoutUrl: null,
        appointmentStatus: 'PENDING',
        holdExpiresAt: null,
        serverNow: iso(0),
        paidAt: iso(-180_000),
        reviewReason: null,
        createdAt: iso(-240_000),
        version: 2,
      },
    },
    {
      ownerUserId: '50',
      payment: {
        id: '104',
        appointmentId: '1004',
        orderCode: '100004',
        provider: 'MOCK',
        status: 'PENDING',
        operationStatus: 'NEW',
        amountVnd: '50000',
        receivedVnd: '0',
        qrCode: null,
        checkoutUrl: null,
        appointmentStatus: 'AWAITING_PAYMENT',
        holdExpiresAt: iso(9 * 60_000),
        serverNow: iso(0),
        paidAt: null,
        reviewReason: null,
        createdAt: iso(-30_000),
        version: 0,
      },
    },
    {
      ownerUserId: '50',
      payment: {
        id: '105',
        appointmentId: '1005',
        orderCode: '100005',
        provider: 'PAYOS',
        status: 'PENDING',
        operationStatus: 'IN_FLIGHT',
        amountVnd: '75000',
        receivedVnd: '0',
        qrCode: null,
        checkoutUrl: null,
        appointmentStatus: 'AWAITING_PAYMENT',
        holdExpiresAt: iso(9 * 60_000),
        serverNow: iso(0),
        paidAt: null,
        reviewReason: null,
        createdAt: iso(-45_000),
        version: 0,
      },
    },
    {
      ownerUserId: '50',
      payment: {
        id: '106',
        appointmentId: '1006',
        orderCode: '100006',
        provider: 'PAYOS',
        status: 'PENDING',
        operationStatus: 'UNKNOWN',
        amountVnd: '100000',
        receivedVnd: '0',
        qrCode: null,
        checkoutUrl: null,
        appointmentStatus: 'AWAITING_PAYMENT',
        holdExpiresAt: iso(7 * 60_000),
        serverNow: iso(0),
        paidAt: null,
        reviewReason: null,
        createdAt: iso(-180_000),
        version: 1,
      },
    },
    {
      ownerUserId: '50',
      payment: {
        id: '107',
        appointmentId: '1007',
        orderCode: '100007',
        provider: 'PAYOS',
        status: 'PENDING',
        operationStatus: 'FAILED',
        amountVnd: '100000',
        receivedVnd: '0',
        qrCode: null,
        checkoutUrl: null,
        appointmentStatus: 'AWAITING_PAYMENT',
        holdExpiresAt: iso(6 * 60_000),
        serverNow: iso(0),
        paidAt: null,
        reviewReason: null,
        createdAt: iso(-240_000),
        version: 1,
      },
    },
    {
      ownerUserId: '50',
      payment: {
        id: '108',
        appointmentId: '1008',
        orderCode: '100008',
        provider: 'PAYOS',
        status: 'PENDING',
        operationStatus: 'READY',
        amountVnd: '100000',
        receivedVnd: '100000',
        qrCode: 'CLINICOS-LATE-100008',
        checkoutUrl: null,
        appointmentStatus: 'CANCELLED',
        holdExpiresAt: iso(-300_000),
        serverNow: iso(0),
        paidAt: null,
        reviewReason: 'LATE_PAYMENT',
        createdAt: iso(-900_000),
        version: 2,
      },
    },
    {
      ownerUserId: '50',
      payment: {
        id: '109',
        appointmentId: '1009',
        orderCode: '100009',
        provider: 'PAYOS',
        status: 'PENDING',
        operationStatus: 'READY',
        amountVnd: '100000',
        receivedVnd: '40000',
        qrCode: 'CLINICOS-SHORT-100009',
        checkoutUrl: null,
        appointmentStatus: 'AWAITING_PAYMENT',
        holdExpiresAt: iso(5 * 60_000),
        serverNow: iso(0),
        paidAt: null,
        reviewReason: 'AMOUNT_MISMATCH',
        createdAt: iso(-300_000),
        version: 1,
      },
    },
    {
      ownerUserId: '50',
      payment: {
        id: '110',
        appointmentId: '1010',
        orderCode: '100010',
        provider: 'PAYOS',
        status: 'PAID',
        operationStatus: 'READY',
        amountVnd: '100000',
        receivedVnd: '150000',
        qrCode: 'CLINICOS-OVER-100010',
        checkoutUrl: null,
        appointmentStatus: 'PENDING',
        holdExpiresAt: null,
        serverNow: iso(0),
        paidAt: iso(-200_000),
        reviewReason: 'AMOUNT_MISMATCH',
        createdAt: iso(-360_000),
        version: 2,
      },
    },
    {
      ownerUserId: '51',
      payment: {
        id: '111',
        appointmentId: '1011',
        orderCode: '100011',
        provider: 'MOCK',
        status: 'PENDING',
        operationStatus: 'READY',
        amountVnd: '300000',
        receivedVnd: '0',
        qrCode: 'CLINICOS-MOCK-100011',
        checkoutUrl: null,
        appointmentStatus: 'AWAITING_PAYMENT',
        holdExpiresAt: iso(8 * 60_000),
        serverNow: iso(0),
        paidAt: null,
        reviewReason: null,
        createdAt: iso(-120_000),
        version: 0,
      },
    },
  ]
}

export function createPaymentMock({
  latency = 40,
  now = () => Date.now(),
  initialFixtures,
}: {
  latency?: number
  now?: () => number
  initialFixtures?: MockPaymentEntry[]
} = {}): PaymentGateway & { controller: PaymentMockController } {
  const byId = new Map<string, MockPaymentEntry>()
  const byAppointmentId = new Map<string, MockPaymentEntry>()
  let nextPaymentId = 200
  let nextOrderCode = 200001

  function getNowMs(): number {
    const offset =
      typeof window !== 'undefined' && window.__paymentMockTimeOffsetMs
        ? window.__paymentMockTimeOffsetMs
        : typeof window !== 'undefined' && window.__checkoutMockTimeOffsetMs
          ? window.__checkoutMockTimeOffsetMs
          : 0
    return now() + offset
  }

  function seed() {
    byId.clear()
    byAppointmentId.clear()
    const list = initialFixtures ?? buildDefaultFixtures(getNowMs())
    for (const entry of list) {
      const clone: MockPaymentEntry = {
        ownerUserId: entry.ownerUserId,
        payment: { ...entry.payment },
      }
      byId.set(clone.payment.id, clone)
      byAppointmentId.set(clone.payment.appointmentId, clone)
    }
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
    if (typeof window !== 'undefined' && window.__paymentMockGate) {
      window.__paymentMockGate.calls += 1
      await window.__paymentMockGate.wait
      signal?.throwIfAborted()
    }
    const current = getAuthSnapshot()
    if (
      current.version !== initial.version ||
      current.user?.id !== initial.user?.id
    ) {
      throw new DOMException('Session changed', 'AbortError')
    }
    const fault =
      typeof window !== 'undefined' ? window.__paymentMockFault : undefined
    if (fault === 401) throw new PaymentError('UNAUTHENTICATED', 401)
    if (fault === 429) throw new PaymentError('RATE_LIMITED', 429, 2)
    if (fault === 500) throw new PaymentError('SERVER_ERROR', 500)
    if (fault === 0) throw new PaymentError('NETWORK_ERROR', 0)
    if (typeof fault === 'string') {
      const status =
        fault === 'PAYMENT_NOT_AVAILABLE' ||
        fault === 'PAYMENT_PROVIDER_UNAVAILABLE'
          ? 503
          : fault === 'VERSION_CONFLICT'
            ? 409
            : fault === 'ACCESS_DENIED'
              ? 403
              : 400
      throw new PaymentError(fault, status)
    }
    if (current.status !== 'authenticated' || !current.user) {
      throw new PaymentError('UNAUTHENTICATED', 401)
    }
    return current.user
  }

  function expireIfNeeded(entry: MockPaymentEntry, currentMs: number) {
    const p = entry.payment
    if (
      p.status === 'PENDING' &&
      p.appointmentStatus === 'AWAITING_PAYMENT' &&
      p.holdExpiresAt &&
      Date.parse(p.holdExpiresAt) <= currentMs
    ) {
      entry.payment = {
        ...p,
        appointmentStatus: 'CANCELLED',
        serverNow: new Date(currentMs).toISOString(),
        version: p.version + 1,
      }
    }
  }

  function snapshotOf(
    entry: MockPaymentEntry,
    currentMs: number,
  ): PaymentOrder {
    expireIfNeeded(entry, currentMs)
    return {
      ...entry.payment,
      serverNow: new Date(currentMs).toISOString(),
    }
  }

  const controller: PaymentMockController = {
    registerFromCheckout(input) {
      const existing = byAppointmentId.get(input.appointmentId)
      if (existing) return { ...existing.payment }
      const id = String(nextPaymentId++)
      const orderCode = String(nextOrderCode++)
      const provider: PaymentProvider = input.provider ?? 'MOCK'
      const nowIso = new Date(input.nowMs).toISOString()
      const payment: PaymentOrder = {
        id,
        appointmentId: input.appointmentId,
        orderCode,
        provider,
        status: 'PENDING',
        operationStatus: 'READY',
        amountVnd: input.amountVnd,
        receivedVnd: '0',
        qrCode:
          provider === 'MOCK'
            ? `CLINICOS-MOCK-${orderCode}`
            : `00020101021238570010A000000727012700069704220113CLINICOS${orderCode}`,
        checkoutUrl:
          provider === 'PAYOS'
            ? `https://pay.payos.vn/web/synthetic-${orderCode}`
            : null,
        appointmentStatus: input.appointmentStatus,
        holdExpiresAt: input.holdExpiresAt,
        serverNow: nowIso,
        paidAt: null,
        reviewReason: null,
        createdAt: nowIso,
        version: 0,
      }
      const entry: MockPaymentEntry = {
        ownerUserId: input.ownerUserId,
        payment,
      }
      byId.set(id, entry)
      byAppointmentId.set(input.appointmentId, entry)
      return { ...payment }
    },
    syncAppointmentStatus(appointmentId, appointmentStatus) {
      const entry = byAppointmentId.get(appointmentId)
      if (!entry) return
      entry.payment = {
        ...entry.payment,
        appointmentStatus,
        version: entry.payment.version + 1,
      }
    },
    mutate(paymentId, patch) {
      const entry = byId.get(paymentId)
      if (!entry) return null
      entry.payment = {
        ...entry.payment,
        ...patch,
        serverNow: new Date(getNowMs()).toISOString(),
        version: entry.payment.version + 1,
      }
      return { ...entry.payment }
    },
    getByAppointmentRaw(appointmentId) {
      const entry = byAppointmentId.get(appointmentId)
      return entry ? { ...entry.payment } : null
    },
    reset: seed,
  }

  if (typeof window !== 'undefined') {
    window.__paymentMockController = controller
  }

  return {
    mode: 'mock',
    controller,

    async getByAppointment(appointmentId: string, signal?: AbortSignal) {
      const user = await access(signal)
      if (user.role === 'DOCTOR') {
        throw new PaymentError('ACCESS_DENIED', 403)
      }
      if (!validBigIntId(appointmentId)) {
        throw new PaymentError('RESOURCE_NOT_FOUND', 404)
      }
      const entry = byAppointmentId.get(appointmentId)
      if (!entry) {
        throw new PaymentError('RESOURCE_NOT_FOUND', 404)
      }
      if (user.role === 'PATIENT' && entry.ownerUserId !== user.id) {
        throw new PaymentError('RESOURCE_NOT_FOUND', 404)
      }
      return snapshotOf(entry, getNowMs())
    },

    async get(id: string, signal?: AbortSignal) {
      const user = await access(signal)
      if (user.role === 'DOCTOR') {
        throw new PaymentError('ACCESS_DENIED', 403)
      }
      if (!validBigIntId(id)) {
        throw new PaymentError('RESOURCE_NOT_FOUND', 404)
      }
      const entry = byId.get(id)
      if (!entry) {
        throw new PaymentError('RESOURCE_NOT_FOUND', 404)
      }
      if (user.role === 'PATIENT' && entry.ownerUserId !== user.id) {
        throw new PaymentError('RESOURCE_NOT_FOUND', 404)
      }
      return snapshotOf(entry, getNowMs())
    },

    async list(
      query: PaymentListQuery,
      signal?: AbortSignal,
    ): Promise<PaymentPage> {
      const user = await access(signal)
      if (user.role === 'DOCTOR') {
        throw new PaymentError('ACCESS_DENIED', 403)
      }
      const currentMs = getNowMs()
      let items = Array.from(byId.values())
        .filter((entry) =>
          user.role === 'PATIENT' ? entry.ownerUserId === user.id : true,
        )
        .map((entry) => snapshotOf(entry, currentMs))

      if (query.status === 'PENDING' || query.status === 'PAID') {
        items = items.filter((item) => item.status === query.status)
      }
      if (query.appointmentId && query.appointmentId.trim()) {
        const target = query.appointmentId.trim()
        items = items.filter((item) => item.appointmentId === target)
      }
      // Sort: createdAt DESC, id DESC
      items.sort((a, b) => {
        const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt)
        if (diff !== 0) return diff
        return Number(BigInt(b.id) - BigInt(a.id))
      })

      const page = Math.max(0, Math.floor(query.page))
      const size = Math.min(100, Math.max(1, Math.floor(query.size || 20)))
      const totalElements = items.length
      const totalPages = Math.ceil(totalElements / size)
      const start = page * size
      return {
        items: items.slice(start, start + size),
        page,
        size,
        totalElements,
        totalPages,
      }
    },

    async requestReconciliation(
      id: string,
      payload: PaymentReconciliationRequest,
      signal?: AbortSignal,
    ) {
      const user = await access(signal)
      if (user.role !== 'ADMIN') {
        throw new PaymentError('ACCESS_DENIED', 403)
      }
      const entry = byId.get(id)
      if (!entry) {
        throw new PaymentError('RESOURCE_NOT_FOUND', 404)
      }
      if (entry.payment.version !== payload.expectedVersion) {
        throw new PaymentError('VERSION_CONFLICT', 409)
      }
      // HTTP 202 accepted: requests backend reconciliation, never marks PAID synchronously!
      return { paymentId: id, accepted: true }
    },
  }
}

declare global {
  interface Window {
    __paymentMockController?: PaymentMockController
    __paymentMockTimeOffsetMs?: number
    __paymentMockGate?: { wait: Promise<void>; calls: number }
    __paymentMockFault?:
      | 0
      | 401
      | 429
      | 500
      | 'PAYMENT_NOT_AVAILABLE'
      | 'PAYMENT_PROVIDER_UNAVAILABLE'
      | 'PAYMENT_AMOUNT_UNSUPPORTED'
      | 'VERSION_CONFLICT'
      | 'ACCESS_DENIED'
      | 'RESOURCE_NOT_FOUND'
      | 'VALIDATION_FAILED'
  }
}

export type { PaymentOperationStatus, PaymentReviewReason, PaymentStatus }
