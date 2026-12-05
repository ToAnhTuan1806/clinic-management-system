import axios, { AxiosError } from 'axios'
import { afterEach, describe, expect, it } from 'vitest'
import {
  beginAuthentication,
  clearSession,
  establishSession,
} from '@/auth/session-store'
import { decodeAppointment } from '@/booking/api'
import {
  appointmentStatusLabels,
  canChangeOrCancelAppointment,
  canCheckInAppointment,
  canConfirmAppointment,
  canMarkNoShowAppointment,
  type Appointment,
} from '@/booking/model'
import { createCheckoutApi, decodeCheckoutSnapshot } from '@/checkout/api'
import { isCheckoutEnabled, isCheckoutMock } from '@/checkout/gateway'
import {
  CheckoutError,
  checkoutErrorMessage,
  checkoutIntentSignature,
  checkoutRemainingVnd,
  slotDurationMinutes,
} from '@/checkout/model'
import {
  computeHoldRemainingMs,
  formatHoldCountdown,
} from '@/checkout/use-hold-countdown'

const awaitingDto = {
  appointmentId: '1001',
  patientId: '50',
  doctorId: '10',
  scheduleId: '100',
  medicalServiceId: '1',
  serviceCode: 'GENERAL_CHECKUP',
  serviceName: 'Khám tổng quát',
  priceVnd: '300000',
  depositVnd: '50000',
  slotMinutes: 30,
  startAt: '2026-12-05T02:00:00Z',
  endAt: '2026-12-05T02:30:00Z',
  status: 'AWAITING_PAYMENT',
  holdExpiresAt: '2026-12-04T09:40:00Z',
  serverNow: '2026-12-04T09:30:00Z',
  version: 0,
}

function login(
  role: 'ADMIN' | 'RECEPTIONIST' | 'DOCTOR' | 'PATIENT' = 'PATIENT',
  id = '50',
) {
  establishSession(beginAuthentication(), 'synthetic-token', {
    id,
    role,
    fullName: `Synthetic ${role}`,
    email: `${role.toLowerCase()}@example.invalid`,
  })
}

afterEach(() => {
  clearSession()
})

describe('S4-04-B Checkout Contract, Feature Gate, Money, Countdown & Lifecycle', () => {
  it('FE-CO01 keeps checkout and checkout mock disabled by default', () => {
    expect(isCheckoutEnabled).toBe(false)
    expect(isCheckoutMock).toBe(false)
  })

  it('decodes frozen 16-key DTO for AWAITING_PAYMENT and zero-deposit PENDING, rejecting invalid payloads', () => {
    expect(decodeCheckoutSnapshot({ data: awaitingDto })).toEqual(awaitingDto)
    const zeroPending = {
      ...awaitingDto,
      depositVnd: '0',
      status: 'PENDING',
      holdExpiresAt: null,
    }
    expect(decodeCheckoutSnapshot({ data: zeroPending })).toEqual(zeroPending)

    // Reject numeric money, deposit > price, missing holdExpiresAt when AWAITING_PAYMENT, extra keys
    expect(() =>
      decodeCheckoutSnapshot({ data: { ...awaitingDto, priceVnd: 300000 } }),
    ).toThrow(CheckoutError)
    expect(() =>
      decodeCheckoutSnapshot({
        data: { ...awaitingDto, depositVnd: '400000' },
      }),
    ).toThrow(CheckoutError)
    expect(() =>
      decodeCheckoutSnapshot({ data: { ...awaitingDto, holdExpiresAt: null } }),
    ).toThrow(CheckoutError)
    expect(() =>
      decodeCheckoutSnapshot({ data: { ...awaitingDto, extraField: 'x' } }),
    ).toThrow(CheckoutError)
  })

  it('FE-CO08 computes exact BigInt remaining amount and slot durations without precision loss', () => {
    expect(
      checkoutRemainingVnd({
        priceVnd: '9223372036854775807',
        depositVnd: '9223372036854775800',
      }),
    ).toBe('7')
    expect(checkoutRemainingVnd({ priceVnd: '0', depositVnd: '0' })).toBe('0')
    expect(
      slotDurationMinutes('2026-12-05T02:00:00Z', '2026-12-05T02:30:00Z'),
    ).toBe(30)
    expect(
      slotDurationMinutes('2026-12-05T02:00:00Z', '2026-12-05T03:00:00Z'),
    ).toBe(60)
  })

  it('FE-CO11 anchors countdown strictly to (holdExpiresAt - serverNow) regardless of client clock skew', () => {
    const serverNow = '2026-12-04T09:30:00Z'
    const holdExpiresAt = '2026-12-04T09:40:00Z' // exactly 10m = 600_000ms
    // Client clock is 3 hours ahead of server: still starts at 10:00!
    const skewedReceivedAt = Date.parse('2026-12-04T12:30:00Z')
    expect(
      computeHoldRemainingMs(
        serverNow,
        holdExpiresAt,
        skewedReceivedAt,
        skewedReceivedAt,
      ),
    ).toBe(600_000)
    expect(
      formatHoldCountdown(
        computeHoldRemainingMs(
          serverNow,
          holdExpiresAt,
          skewedReceivedAt,
          skewedReceivedAt + 95_000,
        ),
      ),
    ).toBe('08:25')
    // Expired
    expect(
      computeHoldRemainingMs(
        serverNow,
        holdExpiresAt,
        skewedReceivedAt,
        skewedReceivedAt + 700_000,
      ),
    ).toBe(0)
    expect(formatHoldCountdown(0)).toBe('00:00')
  })

  it('FE-CO02/03/14 sends strictly frozen POST payloads (no forbidden fields) and handles 201 vs 200 replay', async () => {
    const captured: {
      method?: string
      url?: string
      body?: Record<string, unknown>
    }[] = []
    let nextStatus = 201
    const client = axios.create({
      adapter: async (config) => {
        captured.push({
          method: config.method,
          url: config.url,
          body: config.data ? JSON.parse(config.data) : undefined,
        })
        return {
          status: nextStatus,
          statusText: nextStatus === 201 ? 'Created' : 'OK',
          headers: {},
          config,
          data: { data: awaitingDto },
        }
      },
    })
    const api = createCheckoutApi(client)

    // PATIENT request includes required expectedPriceVnd/expectedDepositVnd and omits patientId and all forbidden fields
    login('PATIENT', '50')
    const r1 = await api.create({
      medicalServiceId: '1',
      scheduleId: '100',
      startAt: '2026-12-05T02:00:00Z',
      requestKey: 'req-uuid-1',
      expectedPriceVnd: '300000',
      expectedDepositVnd: '50000',
      reason: ' Khám tổng quát ',
    })
    expect(r1.replayed).toBe(false)
    expect(captured[0].url).toBe('/api/v1/appointment-checkouts')
    expect(captured[0].body).toEqual({
      medicalServiceId: '1',
      scheduleId: '100',
      startAt: '2026-12-05T02:00:00Z',
      requestKey: 'req-uuid-1',
      expectedPriceVnd: '300000',
      expectedDepositVnd: '50000',
      reason: 'Khám tổng quát',
    })
    for (const forbidden of [
      'patientId',
      'doctorId',
      'endAt',
      'priceVnd',
      'depositVnd',
      'status',
      'holdExpiresAt',
      'financialOwnerUserId',
    ]) {
      expect(captured[0].body).not.toHaveProperty(forbidden)
    }

    // Zero-deposit checkout also requires both expectedPriceVnd and expectedDepositVnd ("0")
    await api.create({
      medicalServiceId: '3',
      scheduleId: '101',
      startAt: '2026-12-05T03:00:00Z',
      requestKey: 'req-uuid-zero',
      expectedPriceVnd: '250000',
      expectedDepositVnd: '0',
    })
    expect(captured[1].body).toEqual({
      medicalServiceId: '3',
      scheduleId: '101',
      startAt: '2026-12-05T03:00:00Z',
      requestKey: 'req-uuid-zero',
      expectedPriceVnd: '250000',
      expectedDepositVnd: '0',
    })

    // Rejects missing, partial, malformed, numeric, or deposit > price quotes client-side (400 VALIDATION_FAILED)
    for (const badQuote of [
      { expectedPriceVnd: '', expectedDepositVnd: '' },
      { expectedPriceVnd: '300000', expectedDepositVnd: '' },
      { expectedPriceVnd: '', expectedDepositVnd: '50000' },
      { expectedPriceVnd: '300000', expectedDepositVnd: '400000' },
      { expectedPriceVnd: '0300000', expectedDepositVnd: '50000' },
      {
        expectedPriceVnd: 300000 as unknown as string,
        expectedDepositVnd: '50000',
      },
    ]) {
      await expect(
        api.create({
          medicalServiceId: '1',
          scheduleId: '100',
          startAt: '2026-12-05T02:00:00Z',
          requestKey: 'req-bad-quote',
          ...badQuote,
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', status: 400 })
    }

    // Idempotent replay 200 OK
    nextStatus = 200
    const r2 = await api.create({
      medicalServiceId: '1',
      scheduleId: '100',
      startAt: '2026-12-05T02:00:00Z',
      requestKey: 'req-uuid-1',
      expectedPriceVnd: '300000',
      expectedDepositVnd: '50000',
    })
    expect(r2.replayed).toBe(true)

    // RECEPTIONIST includes patientId string
    login('RECEPTIONIST', '20')
    nextStatus = 201
    await api.create({
      medicalServiceId: '1',
      scheduleId: '100',
      startAt: '2026-12-05T02:00:00Z',
      requestKey: 'req-uuid-2',
      expectedPriceVnd: '300000',
      expectedDepositVnd: '50000',
      patientId: '50',
    })
    expect(captured[3].body).toMatchObject({
      patientId: '50',
      expectedPriceVnd: '300000',
      expectedDepositVnd: '50000',
    })

    // Stable intent signature reflects slot and confirmed quote changes
    expect(
      checkoutIntentSignature({
        medicalServiceId: '1',
        scheduleId: '100',
        startAt: '2026-12-05T02:00:00Z',
        expectedPriceVnd: '300000',
        expectedDepositVnd: '50000',
        reason: 'Test',
      }),
    ).not.toBe(
      checkoutIntentSignature({
        medicalServiceId: '1',
        scheduleId: '100',
        startAt: '2026-12-05T02:30:00Z',
        expectedPriceVnd: '300000',
        expectedDepositVnd: '50000',
        reason: 'Test',
      }),
    )
    expect(
      checkoutIntentSignature({
        medicalServiceId: '1',
        scheduleId: '100',
        startAt: '2026-12-05T02:00:00Z',
        expectedPriceVnd: '300000',
        expectedDepositVnd: '50000',
        reason: 'Test',
      }),
    ).not.toBe(
      checkoutIntentSignature({
        medicalServiceId: '1',
        scheduleId: '100',
        startAt: '2026-12-05T02:00:00Z',
        expectedPriceVnd: '350000',
        expectedDepositVnd: '50000',
        reason: 'Test',
      }),
    )
  })

  it('FE-CO15 maps all 8 new checkout error codes and aborts stale session responses (FE-CO17)', async () => {
    login('PATIENT', '50')
    const codes: [number, string][] = [
      [503, 'CHECKOUT_NOT_AVAILABLE'],
      [409, 'CHECKOUT_PRICE_CHANGED'],
      [409, 'BOOKING_FLOW_CHANGED'],
      [409, 'MEDICAL_SERVICE_INACTIVE'],
      [409, 'SERVICE_SPECIALTY_MISMATCH'],
      [409, 'SERVICE_DURATION_MISMATCH'],
      [409, 'PAYMENT_HOLD_TOO_CLOSE'],
      [409, 'PAYMENT_HOLD_EXPIRED'],
      [409, 'PAYMENT_REQUIRED'],
      [409, 'SLOT_ALREADY_BOOKED'],
      [409, 'IDEMPOTENCY_CONFLICT'],
    ]
    for (const [status, code] of codes) {
      const client = axios.create({
        adapter: async (config) => {
          throw new AxiosError('Err', 'ERR_BAD_REQUEST', config, undefined, {
            status,
            statusText: 'Err',
            headers: {},
            config,
            data: { type: 'about:blank', title: 'Err', status, code },
          })
        },
      })
      const api = createCheckoutApi(client)
      try {
        await api.get('1001')
        expect.unreachable('should throw')
      } catch (err) {
        expect(err).toBeInstanceOf(CheckoutError)
        expect((err as CheckoutError).code).toBe(code)
        expect(checkoutErrorMessage(err).length).toBeGreaterThan(15)
      }
    }

    // Stale session mid-flight
    const switchingClient = axios.create({
      adapter: async (config) => {
        login('RECEPTIONIST', '99')
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: { data: awaitingDto },
        }
      },
    })
    await expect(
      createCheckoutApi(switchingClient).get('1001'),
    ).rejects.toThrow(/Session changed/)
  })

  it('FE-CO16 enforces AWAITING_PAYMENT badge label, blocks confirm/check-in/no-show/reschedule, and aligns cancellation eligibility', () => {
    expect(appointmentStatusLabels.AWAITING_PAYMENT).toBe('Chờ thanh toán')
    const decoded = decodeAppointment({
      id: '1001',
      appointmentCode: 'APT-1001',
      patientId: '50',
      doctorId: '10',
      scheduleId: '100',
      startAt: '2099-12-05T02:00:00Z',
      endAt: '2099-12-05T02:30:00Z',
      status: 'AWAITING_PAYMENT',
      version: 0,
    })
    expect(decoded.status).toBe('AWAITING_PAYMENT')
    const app: Appointment = decoded
    expect(canConfirmAppointment(app, 'RECEPTIONIST').allowed).toBe(false)
    expect(canCheckInAppointment(app, 'RECEPTIONIST').allowed).toBe(false)
    expect(canMarkNoShowAppointment(app, 'RECEPTIONIST').allowed).toBe(false)
    expect(canChangeOrCancelAppointment(app, 'PATIENT')).toMatchObject({
      canChange: false,
      canCancel: true,
    })
    expect(canChangeOrCancelAppointment(app, 'RECEPTIONIST')).toMatchObject({
      canChange: false,
      canCancel: true,
    })
    expect(canChangeOrCancelAppointment(app, 'DOCTOR')).toMatchObject({
      canChange: false,
      canCancel: false,
    })
    expect(canChangeOrCancelAppointment(app, 'ADMIN')).toMatchObject({
      canChange: false,
      canCancel: false,
    })
  })
})
