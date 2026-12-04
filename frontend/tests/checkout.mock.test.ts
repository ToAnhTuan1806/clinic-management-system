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
      medicalServiceId: '3', // PEDIATRIC_VISIT deposit 0, specialty 4, 30m
      scheduleId: '101',
      startAt: '2026-12-05T02:00:00Z',
      requestKey: 'rk-zero-1',
    })
    expect(zero.replayed).toBe(false)
    expect(zero.snapshot.status).toBe('PENDING')
    expect(zero.snapshot.holdExpiresAt).toBeNull()
    expect(zero.snapshot.depositVnd).toBe('0')

    // Positive deposit -> AWAITING_PAYMENT, 10m holdExpiresAt
    const pos = await gw.create({
      medicalServiceId: '1', // GENERAL_CHECKUP deposit 50000, specialty 1, 30m
      scheduleId: '100',
      startAt: '2026-12-05T02:00:00Z',
      requestKey: 'rk-pos-1',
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
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', status: 409 })

    // Slot contention while hold is active -> 409 SLOT_ALREADY_BOOKED
    await expect(
      gw.create({
        medicalServiceId: '1',
        scheduleId: '100',
        startAt: '2026-12-05T02:00:00Z',
        requestKey: 'rk-other-key',
      }),
    ).rejects.toMatchObject({ code: 'SLOT_ALREADY_BOOKED', status: 409 })

    // Specialty mismatch & duration mismatch & inactive service
    await expect(
      gw.create({
        medicalServiceId: '1', // specialty 1
        scheduleId: '102', // specialty 2
        startAt: '2026-12-05T03:00:00Z',
        requestKey: 'rk-sp-mismatch',
      }),
    ).rejects.toMatchObject({ code: 'SERVICE_SPECIALTY_MISMATCH', status: 409 })

    await expect(
      gw.create({
        medicalServiceId: '1', // 30m
        scheduleId: '103', // 60m
        startAt: '2026-12-05T03:00:00Z',
        requestKey: 'rk-dur-mismatch',
      }),
    ).rejects.toMatchObject({ code: 'SERVICE_DURATION_MISMATCH', status: 409 })

    await expect(
      gw.create({
        medicalServiceId: '6', // inactive
        scheduleId: '100',
        startAt: '2026-12-05T03:00:00Z',
        requestKey: 'rk-inactive',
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
    })
    expect(rebooked.snapshot.status).toBe('AWAITING_PAYMENT')
  })

  it('enforces RBAC, financial ownership, and fault error codes (CHECKOUT_NOT_AVAILABLE, BOOKING_FLOW_CHANGED)', async () => {
    const gw = createCheckoutMock({ latency: 0 })

    login('PATIENT', '50')
    const created = await gw.create({
      medicalServiceId: '1',
      scheduleId: '100',
      startAt: '2099-12-05T02:00:00Z',
      requestKey: 'rk-owner-1',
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
