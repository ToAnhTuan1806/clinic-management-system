import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  beginAuthentication,
  clearSession,
  establishSession,
} from '@/auth/session-store'
import { createCheckoutMock } from '@/testing/checkout-mock'

function login(
  role: 'ADMIN' | 'RECEPTIONIST' | 'DOCTOR' | 'PATIENT',
  id = '50',
) {
  establishSession(beginAuthentication(), 'synthetic-mock-token', {
    id,
    role,
    fullName: `Synthetic ${role}`,
    email: `${role.toLowerCase()}@example.invalid`,
  })
}

afterEach(() => {
  clearSession()
  vi.unstubAllGlobals()
})

describe('S4-04-B Checkout Mock Gateway (Zero/Positive Deposit, Expiration, Idempotency, RBAC)', () => {
  it('handles zero-deposit PENDING vs positive-deposit AWAITING_PAYMENT, idempotent replay, and expiration without hold extension', async () => {
    let clock = Date.parse('2026-12-04T09:00:00Z')
    const gw = createCheckoutMock({
      latency: 0,
      now: () => clock,
      schedules: [
        { id: '100', doctorId: '1', specialtyId: '1', slotMinutes: 30 },
        { id: '101', doctorId: '4', specialtyId: '4', slotMinutes: 30 },
        { id: '102', doctorId: '2', specialtyId: '2', slotMinutes: 30 },
        { id: '103', doctorId: '1', specialtyId: '1', slotMinutes: 60 },
      ],
    })

    // Zero deposit -> PENDING, holdExpiresAt null
    login('PATIENT', '50')
    const zero = await gw.create({
      medicalServiceId: '3', // PEDIATRIC_VISIT price 250000, deposit 0, specialty 4, 30m
      scheduleId: '101',
      startAt: '2026-12-05T02:00:00Z',
      requestKey: 'rk-zero-1',
      expectedPriceVnd: '250000',
      expectedDepositVnd: '0',
    })
    expect(zero.replayed).toBe(false)
    expect(zero.snapshot.status).toBe('PENDING')
    expect(zero.snapshot.holdExpiresAt).toBeNull()
    expect(zero.snapshot.depositVnd).toBe('0')

    // Positive deposit -> AWAITING_PAYMENT, 10m holdExpiresAt
    const pos = await gw.create({
      medicalServiceId: '1', // GENERAL_CHECKUP price 300000, deposit 50000, specialty 1, 30m
      scheduleId: '100',
      startAt: '2026-12-05T02:00:00Z',
      requestKey: 'rk-pos-1',
      expectedPriceVnd: '300000',
      expectedDepositVnd: '50000',
    })
    expect(pos.replayed).toBe(false)
    expect(pos.snapshot.status).toBe('AWAITING_PAYMENT')
    expect(pos.snapshot.holdExpiresAt).toBe('2026-12-04T09:10:00.000Z')

    // Advance 3 minutes -> idempotent replay & GET do NOT extend holdExpiresAt
    clock += 3 * 60_000
    const replayed = await gw.create({
      medicalServiceId: '1',
      scheduleId: '100',
      startAt: '2026-12-05T02:00:00Z',
      requestKey: 'rk-pos-1',
      expectedPriceVnd: '300000',
      expectedDepositVnd: '50000',
    })
    expect(replayed.replayed).toBe(true)
    expect(replayed.snapshot.holdExpiresAt).toBe('2026-12-04T09:10:00.000Z')
    expect(replayed.snapshot.serverNow).toBe('2026-12-04T09:03:00.000Z')

    const fetched = await gw.get(pos.snapshot.appointmentId)
    expect(fetched.holdExpiresAt).toBe('2026-12-04T09:10:00.000Z')
    expect(fetched.status).toBe('AWAITING_PAYMENT')

    // Different payload with same requestKey -> 409 IDEMPOTENCY_CONFLICT
    await expect(
      gw.create({
        medicalServiceId: '1',
        scheduleId: '100',
        startAt: '2026-12-05T02:30:00Z',
        requestKey: 'rk-pos-1',
        expectedPriceVnd: '300000',
        expectedDepositVnd: '50000',
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', status: 409 })

    // Same requestKey with different expectedPriceVnd/expectedDepositVnd -> 409 IDEMPOTENCY_CONFLICT
    await expect(
      gw.create({
        medicalServiceId: '1',
        scheduleId: '100',
        startAt: '2026-12-05T02:00:00Z',
        requestKey: 'rk-pos-1',
        expectedPriceVnd: '350000',
        expectedDepositVnd: '50000',
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', status: 409 })

    // Slot contention while hold is active -> 409 SLOT_ALREADY_BOOKED
    await expect(
      gw.create({
        medicalServiceId: '1',
        scheduleId: '100',
        startAt: '2026-12-05T02:00:00Z',
        requestKey: 'rk-other-key',
        expectedPriceVnd: '300000',
        expectedDepositVnd: '50000',
      }),
    ).rejects.toMatchObject({ code: 'SLOT_ALREADY_BOOKED', status: 409 })

    // Specialty mismatch & duration mismatch & inactive service
    await expect(
      gw.create({
        medicalServiceId: '1', // specialty 1
        scheduleId: '102', // specialty 2
        startAt: '2026-12-05T03:00:00Z',
        requestKey: 'rk-sp-mismatch',
        expectedPriceVnd: '300000',
        expectedDepositVnd: '50000',
      }),
    ).rejects.toMatchObject({ code: 'SERVICE_SPECIALTY_MISMATCH', status: 409 })

    await expect(
      gw.create({
        medicalServiceId: '1', // 30m
        scheduleId: '103', // 60m
        startAt: '2026-12-05T03:00:00Z',
        requestKey: 'rk-dur-mismatch',
        expectedPriceVnd: '300000',
        expectedDepositVnd: '50000',
      }),
    ).rejects.toMatchObject({ code: 'SERVICE_DURATION_MISMATCH', status: 409 })

    await expect(
      gw.create({
        medicalServiceId: '6', // inactive
        scheduleId: '100',
        startAt: '2026-12-05T03:00:00Z',
        requestKey: 'rk-inactive',
        expectedPriceVnd: '0',
        expectedDepositVnd: '0',
      }),
    ).rejects.toMatchObject({ code: 'MEDICAL_SERVICE_INACTIVE', status: 409 })

    // Advance past 10m hold -> expires to CANCELLED & releases slot
    clock += 8 * 60_000
    const expired = await gw.get(pos.snapshot.appointmentId)
    expect(expired.status).toBe('CANCELLED')
    expect(expired.version).toBe(1)

    // Slot is now free for a new booking!
    const rebooked = await gw.create({
      medicalServiceId: '1',
      scheduleId: '100',
      startAt: '2026-12-05T02:00:00Z',
      requestKey: 'rk-after-expire',
      expectedPriceVnd: '300000',
      expectedDepositVnd: '50000',
    })
    expect(rebooked.snapshot.status).toBe('AWAITING_PAYMENT')
  })

  it('PAY-FINAL-01 enforces CHECKOUT_PRICE_CHANGED without side effects and preserves snapshot on replay after catalog change', async () => {
    const gw = createCheckoutMock({ latency: 0 })
    login('PATIENT', '50')

    // Stale quote rejected with 409 CHECKOUT_PRICE_CHANGED before creating appointment or blocking slot
    await expect(
      gw.create({
        medicalServiceId: '1',
        scheduleId: '100',
        startAt: '2099-12-05T02:00:00Z',
        requestKey: 'rk-stale-price',
        expectedPriceVnd: '280000',
        expectedDepositVnd: '50000',
      }),
    ).rejects.toMatchObject({ code: 'CHECKOUT_PRICE_CHANGED', status: 409 })

    // Same slot is still unbooked and can be booked with authoritative price/deposit
    const booked = await gw.create({
      medicalServiceId: '1',
      scheduleId: '100',
      startAt: '2099-12-05T02:00:00Z',
      requestKey: 'rk-fresh-price',
      expectedPriceVnd: '300000',
      expectedDepositVnd: '50000',
    })
    expect(booked.replayed).toBe(false)
    expect(booked.snapshot.priceVnd).toBe('300000')
    expect(booked.snapshot.depositVnd).toBe('50000')

    // Catalog price changes AFTER checkout succeeded -> replay with original requestKey & original quote returns original snapshot unchanged!
    vi.stubGlobal('window', {
      __serviceCatalogMockOverrides: {
        '1': { priceVnd: '380000', depositVnd: '90000' },
      },
    })
    const replayedAfterChange = await gw.create({
      medicalServiceId: '1',
      scheduleId: '100',
      startAt: '2099-12-05T02:00:00Z',
      requestKey: 'rk-fresh-price',
      expectedPriceVnd: '300000',
      expectedDepositVnd: '50000',
    })
    expect(replayedAfterChange.replayed).toBe(true)
    expect(replayedAfterChange.snapshot.priceVnd).toBe('300000')
    expect(replayedAfterChange.snapshot.depositVnd).toBe('50000')

    // New checkout for another slot with old quote fails 409 CHECKOUT_PRICE_CHANGED, then succeeds with new quote
    await expect(
      gw.create({
        medicalServiceId: '1',
        scheduleId: '100',
        startAt: '2099-12-05T02:30:00Z',
        requestKey: 'rk-old-quote-2',
        expectedPriceVnd: '300000',
        expectedDepositVnd: '50000',
      }),
    ).rejects.toMatchObject({ code: 'CHECKOUT_PRICE_CHANGED', status: 409 })

    const updated = await gw.create({
      medicalServiceId: '1',
      scheduleId: '100',
      startAt: '2099-12-05T02:30:00Z',
      requestKey: 'rk-new-quote-2',
      expectedPriceVnd: '380000',
      expectedDepositVnd: '90000',
    })
    expect(updated.snapshot.priceVnd).toBe('380000')
    expect(updated.snapshot.depositVnd).toBe('90000')
    expect(updated.snapshot.status).toBe('AWAITING_PAYMENT')
  })

  it('enforces RBAC, financial ownership, and fault error codes (CHECKOUT_NOT_AVAILABLE, BOOKING_FLOW_CHANGED)', async () => {
    const gw = createCheckoutMock({ latency: 0 })

    login('PATIENT', '50')
    const created = await gw.create({
      medicalServiceId: '1',
      scheduleId: '100',
      startAt: '2099-12-05T02:00:00Z',
      requestKey: 'rk-owner-1',
      expectedPriceVnd: '300000',
      expectedDepositVnd: '50000',
    })

    // Another PATIENT cannot view someone else's checkout (404)
    login('PATIENT', '51')
    await expect(gw.get(created.snapshot.appointmentId)).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
      status: 404,
    })

    // DOCTOR denied financial checkout (403)
    login('DOCTOR', '10')
    await expect(gw.get(created.snapshot.appointmentId)).rejects.toMatchObject({
      code: 'ACCESS_DENIED',
      status: 403,
    })
    await expect(
      gw.create({
        medicalServiceId: '1',
        scheduleId: '100',
        startAt: '2099-12-05T03:00:00Z',
        requestKey: 'rk-doc-denied',
        expectedPriceVnd: '300000',
        expectedDepositVnd: '50000',
      }),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED', status: 403 })

    // RECEPTIONIST can view checkout and create with patientId
    login('RECEPTIONIST', '20')
    expect((await gw.get(created.snapshot.appointmentId)).appointmentId).toBe(
      created.snapshot.appointmentId,
    )
    const recepCreated = await gw.create({
      medicalServiceId: '1',
      scheduleId: '100',
      startAt: '2099-12-05T04:00:00Z',
      requestKey: 'rk-recep-1',
      expectedPriceVnd: '300000',
      expectedDepositVnd: '50000',
      patientId: '77',
    })
    expect(recepCreated.snapshot.patientId).toBe('77')

    // Faults
    vi.stubGlobal('window', { __checkoutMockFault: 'CHECKOUT_NOT_AVAILABLE' })
    await expect(gw.get(created.snapshot.appointmentId)).rejects.toMatchObject({
      code: 'CHECKOUT_NOT_AVAILABLE',
      status: 503,
    })
    vi.stubGlobal('window', { __checkoutMockFault: 'BOOKING_FLOW_CHANGED' })
    await expect(gw.get(created.snapshot.appointmentId)).rejects.toMatchObject({
      code: 'BOOKING_FLOW_CHANGED',
      status: 409,
    })
  })
})
