import axios from 'axios'
import { afterEach, describe, expect, it } from 'vitest'
import {
  beginAuthentication,
  clearSession,
  establishSession,
} from '@/auth/session-store'
import {
  createPaymentApi,
  decodePaymentEnvelope,
  decodePaymentPage,
  decodePaymentRow,
  decodeReconciliationResponse,
  parseRetryAfterSeconds,
} from '@/payment/api'
import {
  PaymentError,
  acknowledgePendingPriceAck,
  canSubmitDepositCheckout,
  clearPendingPriceAcks,
  compareVnd,
  formatExactVndCurrency,
  getPendingPriceAck,
  hasUntrustedReturnParams,
  isAllowedPayosCheckoutUrl,
  paymentErrorMessage,
  paymentVarianceVnd,
  recordPendingPriceAck,
  shouldDisplayPaymentQr,
  shouldPollPayment,
  type PaymentOrder,
} from '@/payment/model'
import {
  computeNextPollDelayMs,
  isFatalPollingError,
} from '@/payment/use-payment-polling'
import { createPaymentMock } from '@/testing/payment-mock'

function samplePayment(overrides: Partial<PaymentOrder> = {}): PaymentOrder {
  return {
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
    holdExpiresAt: '2026-12-04T11:10:00Z',
    serverNow: '2026-12-04T11:00:00Z',
    paidAt: null,
    reviewReason: null,
    createdAt: '2026-12-04T11:00:00Z',
    version: 0,
    ...overrides,
  }
}

function loginAs(
  role: 'ADMIN' | 'RECEPTIONIST' | 'DOCTOR' | 'PATIENT',
  id = '50',
) {
  establishSession(beginAuthentication(), `token-${role}-${id}`, {
    id,
    email: `${role.toLowerCase()}@example.invalid`,
    fullName: `Synthetic ${role}`,
    role,
  })
}

afterEach(() => {
  clearSession()
})

describe('FE-PAY01: Feature gate synchronization', () => {
  it('blocks positive-deposit checkout when payment gate is OFF while preserving zero-deposit & legacy OFF', () => {
    expect(canSubmitDepositCheckout(false, false, '0')).toBe(false)
    expect(canSubmitDepositCheckout(false, true, '50000')).toBe(false)
    expect(canSubmitDepositCheckout(true, false, '0')).toBe(true)
    expect(canSubmitDepositCheckout(true, false, '50000')).toBe(false)
    expect(canSubmitDepositCheckout(true, true, '50000')).toBe(true)
    expect(canSubmitDepositCheckout(true, true, '-1')).toBe(false)
  })
})

describe('FE-PAY02: Strict 17-field Payment DTO decoding', () => {
  it('decodes exact 17-field DTO, PageResponse, and 202 reconciliation response', () => {
    const valid = samplePayment({
      provider: 'PAYOS',
      checkoutUrl: 'https://pay.payos.vn/web/abc123',
      reviewReason: 'LATE_PAYMENT',
      paidAt: '2026-12-04T11:12:00Z',
    })
    expect(decodePaymentEnvelope({ data: valid })).toEqual(valid)

    const page = decodePaymentPage({
      data: {
        items: [valid],
        page: 0,
        size: 20,
        totalElements: 1,
        totalPages: 1,
      },
    })
    expect(page.items).toHaveLength(1)
    expect(page.totalElements).toBe(1)

    expect(
      decodeReconciliationResponse({
        data: { paymentId: '101', accepted: true },
      }),
    ).toEqual({ paymentId: '101', accepted: true })
  })

  it('rejects extra fields, missing fields, numeric money, zero amount, or unknown enums', () => {
    const extra = { ...samplePayment(), extraField: true }
    expect(() => decodePaymentRow(extra)).toThrow(PaymentError)

    const { version: _omitted, ...missing } = samplePayment()
    void _omitted
    expect(() => decodePaymentRow(missing)).toThrow(PaymentError)

    expect(() =>
      decodePaymentRow({ ...samplePayment(), amountVnd: 50000 }),
    ).toThrow(PaymentError)
    expect(() =>
      decodePaymentRow({ ...samplePayment(), amountVnd: '0' }),
    ).toThrow(PaymentError)
    expect(() =>
      decodePaymentRow({ ...samplePayment(), provider: 'VNPAY' }),
    ).toThrow(PaymentError)
    expect(() =>
      decodePaymentRow({ ...samplePayment(), status: 'CANCELLED' }),
    ).toThrow(PaymentError)
    expect(() =>
      decodePaymentRow({ ...samplePayment(), reviewReason: 'UNKNOWN_X' }),
    ).toThrow(PaymentError)
    expect(() =>
      decodePaymentPage({
        data: {
          items: [],
          page: 0,
          size: 101,
          totalElements: 0,
          totalPages: 0,
        },
      }),
    ).toThrow(PaymentError)
  })
})

describe('FE-PAY03: Exact BigInt money math without Number precision loss', () => {
  it('handles values larger than Number.MAX_SAFE_INTEGER accurately', () => {
    const hugeExpected = '9007199254740993'
    const hugeReceived = '9007199254740999'
    expect(compareVnd(hugeExpected, hugeReceived)).toBe(-1)
    expect(compareVnd(hugeReceived, hugeExpected)).toBe(1)
    expect(compareVnd(hugeExpected, hugeExpected)).toBe(0)
    expect(
      paymentVarianceVnd({
        amountVnd: hugeExpected,
        receivedVnd: hugeReceived,
      }),
    ).toEqual({ shortfallVnd: '0', excessVnd: '6' })
    expect(
      paymentVarianceVnd({ amountVnd: '100000', receivedVnd: '40000' }),
    ).toEqual({ shortfallVnd: '60000', excessVnd: '0' })
  })
})

describe('FE-PAY07 & FE-PAY08: QR visibility gate and safe payOS checkout URL allowlist', () => {
  it('renders QR only when all 6 conditions hold simultaneously', () => {
    const ready = samplePayment()
    expect(shouldDisplayPaymentQr(ready, false)).toBe(true)
    expect(shouldDisplayPaymentQr(ready, true)).toBe(false)
    expect(
      shouldDisplayPaymentQr(samplePayment({ status: 'PAID' }), false),
    ).toBe(false)
    expect(
      shouldDisplayPaymentQr(
        samplePayment({ operationStatus: 'IN_FLIGHT' }),
        false,
      ),
    ).toBe(false)
    expect(
      shouldDisplayPaymentQr(
        samplePayment({ appointmentStatus: 'CANCELLED' }),
        false,
      ),
    ).toBe(false)
    expect(
      shouldDisplayPaymentQr(
        samplePayment({ reviewReason: 'AMOUNT_MISMATCH' }),
        false,
      ),
    ).toBe(false)
    expect(shouldDisplayPaymentQr(samplePayment({ qrCode: null }), false)).toBe(
      false,
    )
    expect(
      shouldDisplayPaymentQr(
        samplePayment({
          holdExpiresAt: '2026-12-04T11:00:00Z',
          serverNow: '2026-12-04T11:00:00Z',
        }),
        false,
      ),
    ).toBe(false)
  })

  it('strictly allows only HTTPS payOS hosts and blocks arbitrary schemes/domains', () => {
    expect(isAllowedPayosCheckoutUrl('https://pay.payos.vn/web/123')).toBe(true)
    expect(isAllowedPayosCheckoutUrl('https://my.payos.vn/order/1')).toBe(true)
    expect(isAllowedPayosCheckoutUrl('http://pay.payos.vn/web/123')).toBe(false)
    expect(isAllowedPayosCheckoutUrl('javascript:alert(1)')).toBe(false)
    expect(isAllowedPayosCheckoutUrl('https://evil-payos.vn/web/123')).toBe(
      false,
    )
    expect(
      isAllowedPayosCheckoutUrl('https://pay.payos.vn.attacker.com/x'),
    ).toBe(false)
    expect(
      isAllowedPayosCheckoutUrl('https://user:pass@pay.payos.vn/web/1'),
    ).toBe(false)
    expect(isAllowedPayosCheckoutUrl(null)).toBe(false)
  })
})

describe('FE-PAY10 & FE-PAY14: Polling backoff, Retry-After, stop rules & untrusted return URLs', () => {
  it('computes preparing cadence, exponential backoff, and honors Retry-After', () => {
    expect(
      computeNextPollDelayMs({
        operationStatus: 'NEW',
        consecutiveErrors: 0,
      }),
    ).toBe(2500)
    expect(
      computeNextPollDelayMs({
        operationStatus: 'READY',
        consecutiveErrors: 0,
      }),
    ).toBe(4000)
    expect(
      computeNextPollDelayMs({
        operationStatus: 'READY',
        consecutiveErrors: 1,
      }),
    ).toBe(8000)
    expect(
      computeNextPollDelayMs({
        operationStatus: 'READY',
        consecutiveErrors: 2,
      }),
    ).toBe(16000)
    expect(
      computeNextPollDelayMs({
        operationStatus: 'READY',
        consecutiveErrors: 5,
      }),
    ).toBe(30000)
    expect(
      computeNextPollDelayMs({
        operationStatus: 'READY',
        consecutiveErrors: 1,
        retryAfterSeconds: 12,
      }),
    ).toBe(12000)
    expect(parseRetryAfterSeconds('15')).toBe(15)
    expect(parseRetryAfterSeconds('999')).toBe(60)
    expect(parseRetryAfterSeconds('invalid')).toBeNull()
  })

  it('stops polling on terminal, failed, review, expired, or fatal auth errors', () => {
    expect(shouldPollPayment(samplePayment(), false)).toBe(true)
    expect(shouldPollPayment(samplePayment({ status: 'PAID' }), false)).toBe(
      false,
    )
    expect(
      shouldPollPayment(
        samplePayment({ appointmentStatus: 'CANCELLED' }),
        false,
      ),
    ).toBe(false)
    expect(
      shouldPollPayment(samplePayment({ operationStatus: 'FAILED' }), false),
    ).toBe(false)
    expect(
      shouldPollPayment(
        samplePayment({ reviewReason: 'VERIFICATION_REQUIRED' }),
        false,
      ),
    ).toBe(false)
    expect(shouldPollPayment(samplePayment(), true)).toBe(false)

    expect(isFatalPollingError(new PaymentError('UNAUTHENTICATED', 401))).toBe(
      true,
    )
    expect(isFatalPollingError(new PaymentError('ACCESS_DENIED', 403))).toBe(
      true,
    )
    expect(isFatalPollingError(new PaymentError('SERVER_ERROR', 500))).toBe(
      false,
    )
  })

  it('flags untrusted redirect query params so FE never trusts URL status', () => {
    expect(hasUntrustedReturnParams('?status=PAID&code=00')).toBe(true)
    expect(hasUntrustedReturnParams('?cancel=true')).toBe(true)
    expect(hasUntrustedReturnParams('?success=1')).toBe(true)
    expect(hasUntrustedReturnParams('')).toBe(false)
  })
})

describe('FE-PAY16 & FE-PAY17: Real API client session safety, error mapping & mock RBAC transitions', () => {
  it('calls exact frozen endpoints, enforces ADMIN-only reconciliation, and rejects stale responses on session change', async () => {
    loginAs('ADMIN', '1')
    const calls: string[] = []
    const client = axios.create({
      baseURL: 'http://127.0.0.1:8080',
      adapter: async (config) => {
        calls.push(`${config.method?.toUpperCase()} ${config.url}`)
        if (config.url === '/api/v1/payments/101/reconciliation') {
          return {
            status: 202,
            statusText: 'Accepted',
            headers: {},
            config,
            data: { data: { paymentId: '101', accepted: true } },
          }
        }
        if (config.url === '/api/v1/appointments/1001/payment') {
          // Simulate session switch mid-flight
          loginAs('PATIENT', '99')
          return {
            status: 200,
            statusText: 'OK',
            headers: {},
            config,
            data: { data: samplePayment() },
          }
        }
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: { data: samplePayment() },
        }
      },
    })

    const api = createPaymentApi(client)
    const detail = await api.get('101')
    expect(detail.id).toBe('101')

    const rec = await api.requestReconciliation('101', { expectedVersion: 0 })
    expect(rec).toEqual({ paymentId: '101', accepted: true })

    await expect(api.getByAppointment('1001')).rejects.toMatchObject({
      name: 'AbortError',
    })

    // PATIENT (now active after session switch) cannot call reconciliation
    await expect(
      api.requestReconciliation('101', { expectedVersion: 0 }),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED', status: 403 })

    expect(calls).toEqual([
      'GET /api/v1/payments/101',
      'POST /api/v1/payments/101/reconciliation',
      'GET /api/v1/appointments/1001/payment',
    ])
  })

  it('maps all frozen payment error codes to safe Vietnamese copy', () => {
    for (const code of [
      'PAYMENT_NOT_AVAILABLE',
      'PAYMENT_PROVIDER_UNAVAILABLE',
      'PAYMENT_AMOUNT_UNSUPPORTED',
      'VERSION_CONFLICT',
      'ACCESS_DENIED',
      'RESOURCE_NOT_FOUND',
      'VALIDATION_FAILED',
    ]) {
      expect(paymentErrorMessage(new PaymentError(code, 400))).not.toContain(
        code,
      )
    }
  })

  it('enforces RBAC, ownership, expiration, and 202 reconciliation + 409 conflict in mock gateway', async () => {
    let clock = Date.parse('2026-12-04T11:00:00Z')
    const mock = createPaymentMock({ latency: 0, now: () => clock })

    // DOCTOR denied
    loginAs('DOCTOR', '10')
    await expect(mock.list({ page: 0, size: 20 })).rejects.toMatchObject({
      code: 'ACCESS_DENIED',
      status: 403,
    })
    await expect(mock.get('101')).rejects.toMatchObject({
      code: 'ACCESS_DENIED',
      status: 403,
    })

    // PATIENT sees only own payments; other patient's payment returns 404
    loginAs('PATIENT', '50')
    const patList = await mock.list({ page: 0, size: 20 })
    expect(patList.items.some((p) => p.id === '111')).toBe(false)
    await expect(mock.get('111')).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
      status: 404,
    })
    await expect(
      mock.requestReconciliation('101', { expectedVersion: 0 }),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED', status: 403 })

    // RECEPTIONIST read-only: sees all payments including 111, denied reconciliation
    loginAs('RECEPTIONIST', '20')
    const recepList = await mock.list({ page: 0, size: 20 })
    expect(recepList.items.some((p) => p.id === '111')).toBe(true)
    await expect(
      mock.requestReconciliation('101', { expectedVersion: 0 }),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED', status: 403 })

    // ADMIN reconciliation accepted (202) and version conflict (409)
    loginAs('ADMIN', '1')
    const accepted = await mock.requestReconciliation('101', {
      expectedVersion: 0,
    })
    expect(accepted).toEqual({ paymentId: '101', accepted: true })
    await expect(
      mock.requestReconciliation('101', { expectedVersion: 99 }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT', status: 409 })

    // Advance clock past holdExpiresAt -> payment appointment transitions to CANCELLED
    clock += 11 * 60_000
    const expired = await mock.get('101')
    expect(expired.appointmentStatus).toBe('CANCELLED')
    expect(expired.status).toBe('PENDING')
  })

  it('accepts arbitrary-precision receivedVnd exceeding signed BIGINT and handles recovered nullable QR/URL', () => {
    const hugeAggregate = '99999999999999999999'
    const decoded = decodePaymentEnvelope({
      data: samplePayment({
        receivedVnd: hugeAggregate,
        qrCode: null,
        checkoutUrl: null,
      }),
    })
    expect(decoded.receivedVnd).toBe(hugeAggregate)
    expect(formatExactVndCurrency(hugeAggregate)).toBe(
      '99.999.999.999.999.999.999 ₫',
    )
    expect(shouldDisplayPaymentQr(decoded, false)).toBe(false)
  })

  it('tracks session-scoped in-memory price acknowledgement without browser storage and clears on session change', () => {
    clearPendingPriceAcks()
    recordPendingPriceAck(1, '5001', {
      displayedPriceVnd: '300000',
      displayedDepositVnd: '50000',
      snapshotPriceVnd: '350000',
      snapshotDepositVnd: '70000',
    })
    expect(getPendingPriceAck(1, '5001')).toMatchObject({
      acknowledged: false,
      snapshotDepositVnd: '70000',
    })
    // Session switch automatically clears prior session entry
    expect(getPendingPriceAck(2, '5001')).toBeNull()
    expect(getPendingPriceAck(1, '5001')).toBeNull()

    recordPendingPriceAck(2, '5002', {
      displayedPriceVnd: '300000',
      displayedDepositVnd: '50000',
      snapshotPriceVnd: '350000',
      snapshotDepositVnd: '70000',
    })
    acknowledgePendingPriceAck(2, '5002')
    expect(getPendingPriceAck(2, '5002')?.acknowledged).toBe(true)
    clearPendingPriceAcks()
  })
})
