import { getAuthSnapshot } from '@/auth/session-store'
import {
  CheckoutError,
  checkoutIntentSignature,
  validateCheckoutInput,
  type CheckoutCreateInput,
  type CheckoutGateway,
  type CheckoutSnapshot,
} from '@/checkout/model'
import { validBigIntId, type SlotMinutes } from '@/service-catalog/model'

// DEV-ONLY SYNTHETIC FIXTURE: aligns with S4-04 frozen checkout contract. Never bundled in production builds.
interface MockServiceDef {
  id: string
  code: string
  name: string
  specialtyId: string
  priceVnd: string
  depositVnd: string
  slotMinutes: SlotMinutes
  isActive: boolean
}

const DEFAULT_SERVICES: MockServiceDef[] = [
  {
    id: '1',
    code: 'GENERAL_CHECKUP',
    name: 'Khám nội tổng quát',
    specialtyId: '1',
    priceVnd: '300000',
    depositVnd: '50000',
    slotMinutes: 30,
    isActive: true,
  },
  {
    id: '2',
    code: 'CARDIO_CONSULT',
    name: 'Khám chuyên khoa Tim mạch',
    specialtyId: '2',
    priceVnd: '450000',
    depositVnd: '100000',
    slotMinutes: 30,
    isActive: true,
  },
  {
    id: '3',
    code: 'PEDIATRIC_VISIT',
    name: 'Khám Nhi khoa định kỳ',
    specialtyId: '4',
    priceVnd: '250000',
    depositVnd: '0',
    slotMinutes: 30,
    isActive: true,
  },
  {
    id: '4',
    code: 'DERM_FOLLOWUP',
    name: 'Tái khám Da liễu',
    specialtyId: '4',
    priceVnd: '200000',
    depositVnd: '50000',
    slotMinutes: 15,
    isActive: true,
  },
  {
    id: '5',
    code: 'FULL_SCREENING_60',
    name: 'Tư vấn tầm soát chuyên sâu',
    specialtyId: '1',
    priceVnd: '1200000',
    depositVnd: '300000',
    slotMinutes: 60,
    isActive: true,
  },
  {
    id: '6',
    code: 'LEGACY_ENT_FREE',
    name: 'Tư vấn sức khỏe cộng đồng',
    specialtyId: '1',
    priceVnd: '0',
    depositVnd: '0',
    slotMinutes: 15,
    isActive: false,
  },
  {
    id: '7',
    code: 'ZERO_DEPOSIT_30',
    name: 'Khám nội tổng quát không cọc',
    specialtyId: '1',
    priceVnd: '200000',
    depositVnd: '0',
    slotMinutes: 30,
    isActive: true,
  },
]

interface MockScheduleDef {
  id: string
  doctorId: string
  specialtyId: string
  slotMinutes: SlotMinutes
  blocked?: boolean
}

const HOLD_DURATION_MS = 10 * 60 * 1000

interface StoredCheckout {
  snapshot: CheckoutSnapshot
  ownerUserId: string
  intentSignature: string
}

export function createCheckoutMock({
  latency = 60,
  now = () => Date.now(),
  services = DEFAULT_SERVICES,
  schedules,
  holdDurationMs = HOLD_DURATION_MS,
}: {
  latency?: number
  now?: () => number
  services?: MockServiceDef[]
  schedules?: MockScheduleDef[]
  holdDurationMs?: number
} = {}): CheckoutGateway {
  const byId = new Map<string, StoredCheckout>()
  const byRequestKey = new Map<string, StoredCheckout>()
  const bookedSlots = new Set<string>()
  const scheduleMap = new Map<string, MockScheduleDef>(
    (schedules ?? []).map((s) => [s.id, s]),
  )
  let nextAppointmentId = 5001

  function getNowMs(): number {
    const offset =
      typeof window !== 'undefined' && window.__checkoutMockTimeOffsetMs
        ? window.__checkoutMockTimeOffsetMs
        : 0
    return now() + offset
  }

  function getHoldMs(): number {
    if (
      typeof window !== 'undefined' &&
      typeof window.__checkoutMockHoldDurationMs === 'number'
    ) {
      return window.__checkoutMockHoldDurationMs
    }
    return holdDurationMs
  }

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
    if (typeof window !== 'undefined' && window.__checkoutMockGate) {
      window.__checkoutMockGate.calls++
      await window.__checkoutMockGate.wait
    }
    signal?.throwIfAborted()
  }

  async function access(signal?: AbortSignal) {
    const initial = getAuthSnapshot()
    await wait(signal)
    const current = getAuthSnapshot()
    if (
      current.version !== initial.version ||
      current.user?.id !== initial.user?.id
    ) {
      throw new DOMException('Session changed', 'AbortError')
    }
    if (current.status !== 'authenticated' || !current.user) {
      throw new CheckoutError('UNAUTHENTICATED', 401)
    }
    if (typeof window !== 'undefined' && window.__checkoutMockFault) {
      const fault = window.__checkoutMockFault
      if (fault === 'CHECKOUT_NOT_AVAILABLE')
        throw new CheckoutError('CHECKOUT_NOT_AVAILABLE', 503)
      if (fault === 'CHECKOUT_PRICE_CHANGED')
        throw new CheckoutError('CHECKOUT_PRICE_CHANGED', 409)
      if (fault === 'BOOKING_FLOW_CHANGED')
        throw new CheckoutError('BOOKING_FLOW_CHANGED', 409)
      if (fault === 'SLOT_ALREADY_BOOKED')
        throw new CheckoutError('SLOT_ALREADY_BOOKED', 409)
      if (fault === 'PAYMENT_HOLD_TOO_CLOSE')
        throw new CheckoutError('PAYMENT_HOLD_TOO_CLOSE', 409)
      if (fault === 'NETWORK_TIMEOUT')
        throw new CheckoutError('NETWORK_ERROR', 0)
      if (fault === 401) throw new CheckoutError('UNAUTHENTICATED', 401)
      if (fault === 500) throw new CheckoutError('INTERNAL_ERROR', 500)
    }
    return current.user
  }

  function expireIfNeeded(stored: StoredCheckout, currentMs: number): void {
    const snap = stored.snapshot
    if (
      snap.status === 'AWAITING_PAYMENT' &&
      snap.holdExpiresAt &&
      Date.parse(snap.holdExpiresAt) <= currentMs
    ) {
      stored.snapshot = {
        ...snap,
        status: 'CANCELLED',
        version: snap.version + 1,
      }
      bookedSlots.delete(`${snap.scheduleId}:${snap.startAt}`)
      if (typeof window !== 'undefined') {
        window.__paymentMockController?.syncAppointmentStatus(
          snap.appointmentId,
          'CANCELLED',
        )
      }
    }
  }

  function resolveSchedule(
    scheduleId: string,
    service: MockServiceDef,
  ): MockScheduleDef {
    const explicit = scheduleMap.get(scheduleId)
    if (explicit) return explicit
    // Compatible with schedule-mock.ts IDs when no explicit schedules map is supplied.
    return {
      id: scheduleId,
      doctorId: service.specialtyId,
      specialtyId: service.specialtyId,
      slotMinutes: service.slotMinutes,
    }
  }

  function resolveService(id: string): MockServiceDef | undefined {
    const base = services.find((s) => s.id === id)
    if (!base) return undefined
    if (
      typeof window !== 'undefined' &&
      window.__serviceCatalogMockOverrides?.[id]
    ) {
      return { ...base, ...window.__serviceCatalogMockOverrides[id] }
    }
    return base
  }

  return {
    mode: 'mock',
    async create(input: CheckoutCreateInput, signal?: AbortSignal) {
      if (typeof window !== 'undefined') {
        window.__checkoutMockObservedKeys = [
          ...(window.__checkoutMockObservedKeys ?? []),
          input.requestKey.trim(),
        ]
      }
      const user = await access(signal)
      if (user.role !== 'PATIENT' && user.role !== 'RECEPTIONIST') {
        throw new CheckoutError('ACCESS_DENIED', 403)
      }
      const errors = validateCheckoutInput(input, user.role)
      if (Object.keys(errors).length > 0) {
        throw new CheckoutError('VALIDATION_FAILED', 400)
      }

      const currentMs = getNowMs()
      const signature = checkoutIntentSignature({
        medicalServiceId: input.medicalServiceId,
        scheduleId: input.scheduleId,
        startAt: input.startAt,
        expectedPriceVnd: input.expectedPriceVnd,
        expectedDepositVnd: input.expectedDepositVnd,
        patientId: user.role === 'RECEPTIONIST' ? input.patientId : undefined,
        reason: input.reason,
      })

      // Idempotency check FIRST (scoped per actor): replay returns original snapshot unchanged even if catalog changed later.
      const scopedKey = `${user.id}:${input.requestKey.trim()}`
      const existing = byRequestKey.get(scopedKey)
      if (existing) {
        if (existing.intentSignature !== signature) {
          throw new CheckoutError('IDEMPOTENCY_CONFLICT', 409)
        }
        // Never extend holdExpiresAt on idempotent replay; only refresh serverNow & expiration state.
        expireIfNeeded(existing, currentMs)
        return {
          snapshot: {
            ...existing.snapshot,
            serverNow: new Date(currentMs).toISOString(),
          },
          replayed: true,
        }
      }

      const service = resolveService(input.medicalServiceId)
      if (!service) throw new CheckoutError('RESOURCE_NOT_FOUND', 404)
      if (!service.isActive) {
        throw new CheckoutError('MEDICAL_SERVICE_INACTIVE', 409)
      }
      // PAY-FINAL-01 durable price confirmation: compare expected quote against authoritative catalog BEFORE mutating state.
      if (
        input.expectedPriceVnd !== service.priceVnd ||
        input.expectedDepositVnd !== service.depositVnd
      ) {
        throw new CheckoutError('CHECKOUT_PRICE_CHANGED', 409)
      }

      const schedule = resolveSchedule(input.scheduleId, service)
      if (schedule.blocked) throw new CheckoutError('SCHEDULE_BLOCKED', 409)
      if (schedule.specialtyId !== service.specialtyId) {
        throw new CheckoutError('SERVICE_SPECIALTY_MISMATCH', 409)
      }
      if (schedule.slotMinutes !== service.slotMinutes) {
        throw new CheckoutError('SERVICE_DURATION_MISMATCH', 409)
      }

      const startMs = Date.parse(input.startAt)
      if (!Number.isFinite(startMs) || startMs <= currentMs) {
        throw new CheckoutError('VALIDATION_FAILED', 400)
      }

      const normalizedStartIso = new Date(startMs).toISOString()
      const slotKey = `${input.scheduleId}:${normalizedStartIso}`
      // Expire any stale holds before contention check
      for (const stored of byId.values()) expireIfNeeded(stored, currentMs)
      if (bookedSlots.has(slotKey)) {
        throw new CheckoutError('SLOT_ALREADY_BOOKED', 409)
      }

      const depositBig = BigInt(service.depositVnd)
      const holdMs = getHoldMs()
      if (depositBig > 0n && startMs - currentMs < Math.min(holdMs, 60_000)) {
        throw new CheckoutError('PAYMENT_HOLD_TOO_CLOSE', 409)
      }

      const appointmentId = String(nextAppointmentId++)
      const endIso = new Date(
        startMs + service.slotMinutes * 60_000,
      ).toISOString()
      const snapshot: CheckoutSnapshot = {
        appointmentId,
        patientId:
          user.role === 'RECEPTIONIST' && input.patientId
            ? input.patientId
            : user.id,
        doctorId: schedule.doctorId,
        scheduleId: schedule.id,
        medicalServiceId: service.id,
        serviceCode: service.code,
        serviceName: service.name,
        priceVnd: service.priceVnd,
        depositVnd: service.depositVnd,
        slotMinutes: service.slotMinutes,
        startAt: normalizedStartIso,
        endAt: endIso,
        status: depositBig > 0n ? 'AWAITING_PAYMENT' : 'PENDING',
        holdExpiresAt:
          depositBig > 0n ? new Date(currentMs + holdMs).toISOString() : null,
        serverNow: new Date(currentMs).toISOString(),
        version: 0,
      }
      const stored: StoredCheckout = {
        snapshot,
        ownerUserId: user.id,
        intentSignature: signature,
      }
      byId.set(appointmentId, stored)
      byRequestKey.set(scopedKey, stored)
      bookedSlots.add(slotKey)
      if (depositBig > 0n && typeof window !== 'undefined') {
        window.__paymentMockController?.registerFromCheckout({
          appointmentId,
          ownerUserId: user.id,
          amountVnd: snapshot.depositVnd,
          appointmentStatus: snapshot.status,
          holdExpiresAt: snapshot.holdExpiresAt,
          nowMs: currentMs,
        })
      }

      return { snapshot: { ...snapshot }, replayed: false }
    },

    async get(appointmentId: string, signal?: AbortSignal) {
      const user = await access(signal)
      if (!validBigIntId(appointmentId)) {
        throw new CheckoutError('RESOURCE_NOT_FOUND', 404)
      }
      const stored = byId.get(appointmentId)
      if (!stored) {
        throw new CheckoutError('RESOURCE_NOT_FOUND', 404)
      }
      // Financial ownership & RBAC: PATIENT only sees own checkout; DOCTOR cannot access financial checkout.
      if (user.role === 'DOCTOR') {
        throw new CheckoutError('ACCESS_DENIED', 403)
      }
      if (user.role === 'PATIENT' && stored.ownerUserId !== user.id) {
        throw new CheckoutError('RESOURCE_NOT_FOUND', 404)
      }
      const currentMs = getNowMs()
      expireIfNeeded(stored, currentMs)
      if (typeof window !== 'undefined') {
        const linked = window.__paymentMockController?.getByAppointmentRaw(
          stored.snapshot.appointmentId,
        )
        if (linked && linked.appointmentStatus !== stored.snapshot.status) {
          stored.snapshot = {
            ...stored.snapshot,
            status: linked.appointmentStatus,
            holdExpiresAt:
              linked.appointmentStatus === 'AWAITING_PAYMENT'
                ? stored.snapshot.holdExpiresAt
                : null,
            version: Math.max(stored.snapshot.version, linked.version),
          }
        }
      }
      // Never extend holdExpiresAt on GET refresh!
      return {
        ...stored.snapshot,
        serverNow: new Date(currentMs).toISOString(),
      }
    },
  }
}

declare global {
  interface Window {
    __checkoutMockFault?:
      | 0
      | 401
      | 500
      | 'CHECKOUT_NOT_AVAILABLE'
      | 'CHECKOUT_PRICE_CHANGED'
      | 'BOOKING_FLOW_CHANGED'
      | 'SLOT_ALREADY_BOOKED'
      | 'PAYMENT_HOLD_TOO_CLOSE'
      | 'NETWORK_TIMEOUT'
    __checkoutMockTimeOffsetMs?: number
    __checkoutMockHoldDurationMs?: number
    __checkoutMockObservedKeys?: string[]
    __checkoutMockGate?: { wait: Promise<void>; calls: number }
  }
}
