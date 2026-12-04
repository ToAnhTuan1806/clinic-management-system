import axios from 'axios'
import { afterEach, describe, expect, it } from 'vitest'
import {
  beginAuthentication,
  clearSession,
  establishSession,
} from '@/auth/session-store'
import { createBookingApi } from '@/booking/api'
import { BookingError } from '@/booking/model'
import {
  createBillingApi,
  decodeBillEnvelope,
  decodeBillPageEnvelope,
  decodeReceiptEnvelope,
} from '@/billing/api'
import { validateManualReceiptDraft } from '@/billing/model'
import { createFinanceApi, decodeFinancialReportEnvelope } from '@/finance/api'
import {
  FinanceError,
  canReadExistingCheckout,
  financeErrorMessage,
  formatSignedVndCurrency,
  isNegativeVnd,
  resolveCancellationGateState,
  validFinanceReference,
  validSignedArbitraryVnd,
} from '@/finance/model'
import {
  createRefundApi,
  decodeCancellationPreviewEnvelope,
  decodeReconciliationQueueEnvelope,
  decodeRefundEligibilityEnvelope,
  decodeRefundEnvelope,
} from '@/refunds/api'
import {
  canApproveRefund,
  canCompleteRefund,
  canMarkRefundReview,
} from '@/refunds/model'
import { createFinanceMockBundle } from '@/testing/finance-mock'

function loginAs(
  role: 'ADMIN' | 'RECEPTIONIST' | 'DOCTOR' | 'PATIENT',
  id = '50',
) {
  establishSession(beginAuthentication(), `tok-${role}-${id}`, {
    id,
    email: `${role.toLowerCase()}@example.invalid`,
    fullName: `Synthetic ${role}`,
    role,
  })
}

afterEach(() => {
  clearSession()
})

describe('FE-FIN02 & FE-FIN03: Strict S4-06 DTO decoders & exact signed/unsigned money', () => {
  it('formats signed and arbitrary-precision VND strings without Number precision loss', () => {
    expect(formatSignedVndCurrency('-50000')).toBe('-50.000 ₫')
    expect(formatSignedVndCurrency('0')).toBe('0 ₫')
    expect(formatSignedVndCurrency('9007199254740993')).toBe(
      '9.007.199.254.740.993 ₫',
    )
    expect(formatSignedVndCurrency('-99999999999999999999')).toBe(
      '-99.999.999.999.999.999.999 ₫',
    )
    expect(isNegativeVnd('-1')).toBe(true)
    expect(isNegativeVnd('0')).toBe(false)
    expect(validSignedArbitraryVnd('-0')).toBe(false)
  })

  it('decodes valid CancellationPreview, Refund, ReconciliationQueue, Bill, Receipt & FinancialReport DTOs and rejects malformed payloads', () => {
    const preview = decodeCancellationPreviewEnvelope({
      data: {
        appointmentId: '1001',
        appointmentStatus: 'CONFIRMED',
        appointmentVersion: 3,
        cancellationType: 'PATIENT_REQUEST',
        policyVersion: 'S4-V1',
        refundAnchorStartAt: '2026-12-06T02:00:00Z',
        serverNow: '2026-12-04T12:00:00Z',
        eligibleDepositVnd: '100000',
        refundPercent: 100,
        refundAmountVnd: '100000',
        retainedAmountVnd: '0',
        canCancel: true,
        blockedReason: null,
      },
    })
    expect(preview.refundAmountVnd).toBe('100000')

    // Rejects disallowed refund statuses outside frozen 4-state machine
    expect(() =>
      decodeRefundEnvelope({
        data: {
          id: '201',
          receiptId: '301',
          appointmentId: '1001',
          paymentId: '101',
          amountVnd: '50000',
          status: 'PROCESSING',
          reason: 'PATIENT_CANCELLATION',
          policyVersion: 'S4-V1',
          reviewReason: null,
          requestedAt: '2026-12-04T12:00:00Z',
          approvedAt: null,
          completedAt: null,
          createdAt: '2026-12-04T12:00:00Z',
          version: 0,
        },
      }),
    ).toThrow(FinanceError)

    const recon = decodeReconciliationQueueEnvelope({
      data: {
        items: [
          {
            recordType: 'RECEIPT',
            recordId: '305',
            paymentId: '108',
            reviewReason: 'LATE_PAYMENT',
            createdAt: '2026-12-04T12:00:00Z',
          },
        ],
        page: 0,
        size: 20,
        totalElements: 1,
        totalPages: 1,
      },
    })
    expect(recon.items[0].recordType).toBe('RECEIPT')

    const bill = decodeBillEnvelope({
      data: {
        id: '401',
        appointmentId: '1001',
        billCode: 'BILL000401',
        status: 'ISSUED',
        chargeType: 'SERVICE',
        serviceName: 'Khám tổng quát',
        amountVnd: '300000',
        allocatedVnd: '50000',
        outstandingVnd: '250000',
        settlementStatus: 'PARTIALLY_PAID',
        issuedAt: '2026-12-04T12:00:00Z',
        createdAt: '2026-12-04T12:00:00Z',
        version: 1,
      },
    })
    expect(bill.outstandingVnd).toBe('250000')

    // Rejects inconsistent allocated + outstanding !== amount
    expect(() =>
      decodeBillPageEnvelope({
        data: {
          items: [{ ...bill, outstandingVnd: '100000' }],
          page: 0,
          size: 20,
          totalElements: 1,
          totalPages: 1,
        },
      }),
    ).toThrow(FinanceError)

    const rec = decodeReceiptEnvelope({
      data: {
        id: '301',
        billId: '401',
        appointmentId: '1001',
        paymentId: '101',
        method: 'PAYOS',
        amountVnd: '50000',
        allocatedVnd: '50000',
        refundedVnd: '0',
        receivedAt: '2026-12-04T12:00:00Z',
        createdAt: '2026-12-04T12:00:00Z',
      },
    })
    expect(rec.method).toBe('PAYOS')

    // Strictly enforces 10-key ReceiptDto (rejects undocumented availableVnd)
    expect(() =>
      decodeReceiptEnvelope({
        data: { ...rec, availableVnd: '0' },
      }),
    ).toThrow(FinanceError)

    // Strict 8-field RefundEligibilityResponse decoder & FIN-FINAL-02 conservation invariants
    const eligOk = decodeRefundEligibilityEnvelope({
      data: {
        receiptId: '301',
        amountVnd: '100000',
        allocatedVnd: '20000',
        reservedRefundVnd: '30000',
        completedRefundVnd: '10000',
        refundableVnd: '40000',
        canRefund: true,
        blockedReason: null,
      },
    })
    expect(eligOk.refundableVnd).toBe('40000')
    expect(eligOk.canRefund).toBe(true)

    // FIN-FINAL-02: policy-capped refundableVnd < available (sum <= amount) is VALID!
    const eligCapped = decodeRefundEligibilityEnvelope({
      data: {
        receiptId: '302',
        amountVnd: '100000',
        allocatedVnd: '0',
        reservedRefundVnd: '0',
        completedRefundVnd: '0',
        refundableVnd: '50000',
        canRefund: true,
        blockedReason: null,
      },
    })
    expect(eligCapped.refundableVnd).toBe('50000')
    expect(eligCapped.canRefund).toBe(true)

    // FIN-FINAL-02: arbitrary precision (> Number.MAX_SAFE_INTEGER) exact string conservation
    const eligBig = decodeRefundEligibilityEnvelope({
      data: {
        receiptId: '303',
        amountVnd: '90071992547409999999',
        allocatedVnd: '10000000000000000000',
        reservedRefundVnd: '20000000000000000000',
        completedRefundVnd: '30000000000000000000',
        refundableVnd: '25000000000000000000',
        canRefund: true,
        blockedReason: null,
      },
    })
    expect(eligBig.refundableVnd).toBe('25000000000000000000')

    for (const reason of [
      'FINANCIAL_ALLOCATION_CONFLICT',
      'REFUND_NOT_ELIGIBLE',
      'REFUND_AMOUNT_EXCEEDED',
    ] as const) {
      const blocked = decodeRefundEligibilityEnvelope({
        data: {
          receiptId: '301',
          amountVnd: '100000',
          allocatedVnd: '100000',
          reservedRefundVnd: '0',
          completedRefundVnd: '0',
          refundableVnd: '0',
          canRefund: false,
          blockedReason: reason,
        },
      })
      expect(blocked.canRefund).toBe(false)
      expect(blocked.blockedReason).toBe(reason)
    }

    // Rejects extra keys, over-allocation (> amount), unknown blockedReason, or inconsistent canRefund/refundableVnd
    expect(() =>
      decodeRefundEligibilityEnvelope({ data: { ...eligOk, extra: 1 } }),
    ).toThrow(FinanceError)
    expect(() =>
      decodeRefundEligibilityEnvelope({
        data: { ...eligOk, refundableVnd: '50000' },
      }),
    ).toThrow(FinanceError)
    expect(() =>
      decodeRefundEligibilityEnvelope({
        data: {
          ...eligBig,
          refundableVnd: '30071992547410000000',
        },
      }),
    ).toThrow(FinanceError)
    expect(() =>
      decodeRefundEligibilityEnvelope({
        data: { ...eligOk, canRefund: false, blockedReason: null },
      }),
    ).toThrow(FinanceError)
    expect(() =>
      decodeRefundEligibilityEnvelope({
        data: { ...eligOk, refundableVnd: '0', canRefund: true },
      }),
    ).toThrow(FinanceError)
    expect(() =>
      decodeRefundEligibilityEnvelope({
        data: {
          ...eligOk,
          canRefund: false,
          refundableVnd: '0',
          blockedReason: 'UNKNOWN_BLOCK',
        },
      }),
    ).toThrow(FinanceError)

    // FIN-FINAL-03: Feature gate compatibility across flag combinations
    expect(canReadExistingCheckout(false, false, false)).toBe(false)
    expect(canReadExistingCheckout(false, true, false)).toBe(true)
    expect(canReadExistingCheckout(false, false, true)).toBe(true)
    expect(canReadExistingCheckout(true, false, false)).toBe(true)

    // Even when checkout creation OFF & finance OFF on real API, SERVICE appointments are blocked (never legacy cancel!)
    expect(
      resolveCancellationGateState({
        financeEnabled: false,
        bookingGatewayMode: 'real',
        refundGatewayMode: 'real',
        previewLoaded: true,
        previewError: false,
        previewPolicyVersion: 'S4-V1',
        previewCanCancel: true,
      }),
    ).toEqual({
      needsPreview: true,
      blockedByFinanceFlag: true,
      blockedByPreviewError: false,
      canSubmit: false,
    })
    // Preview error fails closed (never guesses legacy)
    expect(
      resolveCancellationGateState({
        financeEnabled: false,
        bookingGatewayMode: 'real',
        refundGatewayMode: 'real',
        previewLoaded: false,
        previewError: true,
        previewPolicyVersion: null,
        previewCanCancel: false,
      }),
    ).toEqual({
      needsPreview: true,
      blockedByFinanceFlag: false,
      blockedByPreviewError: true,
      canSubmit: false,
    })
    // Confirmed legacy appointment (policyVersion === null) can cancel safely when finance OFF
    expect(
      resolveCancellationGateState({
        financeEnabled: false,
        bookingGatewayMode: 'real',
        refundGatewayMode: 'real',
        previewLoaded: true,
        previewError: false,
        previewPolicyVersion: null,
        previewCanCancel: true,
      }),
    ).toEqual({
      needsPreview: true,
      blockedByFinanceFlag: false,
      blockedByPreviewError: false,
      canSubmit: true,
    })
    // Booking mock without finance mock (default mock E2E) does not probe unreachable real backend
    expect(
      resolveCancellationGateState({
        financeEnabled: false,
        bookingGatewayMode: 'mock',
        refundGatewayMode: 'real',
        previewLoaded: false,
        previewError: false,
        previewPolicyVersion: null,
        previewCanCancel: false,
      }),
    ).toEqual({
      needsPreview: false,
      blockedByFinanceFlag: false,
      blockedByPreviewError: false,
      canSubmit: true,
    })
    // Pending gateway does not block legacy cancellation
    expect(
      resolveCancellationGateState({
        financeEnabled: false,
        bookingGatewayMode: 'pending',
        refundGatewayMode: 'pending',
        previewLoaded: false,
        previewError: false,
        previewPolicyVersion: null,
        previewCanCancel: false,
      }),
    ).toEqual({
      needsPreview: false,
      blockedByFinanceFlag: false,
      blockedByPreviewError: false,
      canSubmit: true,
    })
    expect(validFinanceReference('FT2633801928374_A:1/2-3.4')).toBe(true)
    expect(validFinanceReference(' bad ref with spaces')).toBe(false)
    expect(validFinanceReference('-starts-with-dash')).toBe(false)

    // FinancialReport supports negative netCashFlowVnd and arbitrary-precision aggregates
    const report = decodeFinancialReportEnvelope({
      data: {
        from: '2026-12-01',
        to: '2026-12-02',
        timezone: 'Asia/Ho_Chi_Minh',
        asOf: '2026-12-04T12:00:00Z',
        summary: {
          grossReceivedVnd: '50000',
          completedRefundVnd: '100000',
          netCashFlowVnd: '-50000',
          heldDepositVnd: '0',
          pendingRefundVnd: '0',
          serviceRevenueVnd: '300000',
          cancellationFeeVnd: '0',
          noShowFeeVnd: '0',
          outstandingVnd: '250000',
          reconciliationVnd: '0',
          completedUnbilledCount: 0,
        },
        daily: [
          {
            date: '2026-12-01',
            receivedVnd: '50000',
            refundedVnd: '100000',
            netCashFlowVnd: '-50000',
            serviceRevenueVnd: '300000',
          },
        ],
        byService: [
          {
            medicalServiceId: '1',
            serviceName: 'Khám tổng quát',
            serviceRevenueVnd: '300000',
            billCount: 1,
          },
        ],
      },
    })
    expect(report.summary.netCashFlowVnd).toBe('-50000')
  })

  it('enforces allowed refund transition helpers and maps all 12 shared S4-06 error codes safely', () => {
    expect(canApproveRefund('REQUESTED')).toBe(true)
    expect(canApproveRefund('APPROVED')).toBe(false)
    expect(canCompleteRefund('APPROVED')).toBe(true)
    expect(canCompleteRefund('REVIEW')).toBe(true)
    expect(canCompleteRefund('REQUESTED')).toBe(false)
    expect(canMarkRefundReview('APPROVED')).toBe(true)
    expect(canMarkRefundReview('COMPLETED')).toBe(false)

    for (const code of [
      'REFUND_PREVIEW_CHANGED',
      'REFUND_AMOUNT_EXCEEDED',
      'REFUND_NOT_ELIGIBLE',
      'REFUND_INVALID_STATE',
      'REFUND_REFERENCE_EXISTS',
      'BILL_ALREADY_EXISTS',
      'BILL_NOT_ELIGIBLE',
      'BILL_ALREADY_ISSUED',
      'BILL_NOT_ISSUED',
      'RECEIPT_AMOUNT_EXCEEDED',
      'RECEIPT_REFERENCE_EXISTS',
      'FINANCIAL_ALLOCATION_CONFLICT',
    ]) {
      expect(financeErrorMessage(new FinanceError(code, 409))).not.toContain(
        code,
      )
    }
  })

  it('validates manual receipt draft rules (BANK_MANUAL reference required, amount <= outstanding)', () => {
    expect(
      validateManualReceiptDraft(
        { amountVnd: '300000', method: 'CASH', reference: '' },
        '250000',
      ).amountVnd,
    ).toBeTruthy()
    expect(
      validateManualReceiptDraft(
        { amountVnd: '100000', method: 'BANK_MANUAL', reference: '   ' },
        '250000',
      ).reference,
    ).toBeTruthy()
    expect(
      Object.keys(
        validateManualReceiptDraft(
          { amountVnd: '250000', method: 'CASH', reference: '' },
          '250000',
        ),
      ),
    ).toHaveLength(0)
  })
})

describe('FE-FIN04–FE-FIN21: Mock fixtures, RBAC, invariants & session safety', () => {
  it('computes 100%, 50% odd-VND rounded down, 0%, clinic 100%, and enforces RBAC on cancellation preview & refunds', async () => {
    const bundle = createFinanceMockBundle({ latency: 0 })

    loginAs('PATIENT', '50')
    const p100 = await bundle.refunds.getCancellationPreview(
      '1001',
      'PATIENT_REQUEST',
    )
    expect(p100.refundPercent).toBe(100)
    expect(p100.refundAmountVnd).toBe('100000')

    const p50Odd = await bundle.refunds.getCancellationPreview(
      '9002',
      'PATIENT_REQUEST',
    )
    expect(p50Odd.refundPercent).toBe(50)
    expect(p50Odd.refundAmountVnd).toBe('37500')
    expect(p50Odd.retainedAmountVnd).toBe('37501')

    await expect(
      bundle.refunds.getCancellationPreview('9002', 'CLINIC_INITIATED'),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED', status: 403 })

    // PATIENT cross-owner refund/bill returns 404
    await expect(bundle.refunds.get('205')).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
      status: 404,
    })
    await expect(bundle.billing.get('405')).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
      status: 404,
    })

    // RECEPTIONIST can preview clinic-initiated 100% refund but cannot approve refund or view financial report
    loginAs('RECEPTIONIST', '20')
    const clinic = await bundle.refunds.getCancellationPreview(
      '9003',
      'CLINIC_INITIATED',
    )
    expect(clinic.refundPercent).toBe(100)
    expect(clinic.refundAmountVnd).toBe('100000')
    await expect(
      bundle.refunds.approve('201', { expectedVersion: 0 }),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED', status: 403 })
    await expect(
      bundle.finance.getFinancialReport({
        from: '2026-12-01',
        to: '2026-12-04',
      }),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED', status: 403 })

    // DOCTOR denied every financial endpoint
    loginAs('DOCTOR', '10')
    await expect(
      bundle.refunds.list({ page: 0, size: 20 }),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED', status: 403 })
    await expect(
      bundle.billing.list({ page: 0, size: 20 }),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED', status: 403 })
    await expect(
      bundle.finance.getFinancialReport({
        from: '2026-12-01',
        to: '2026-12-04',
      }),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED', status: 403 })
  })

  it('enforces refund lifecycle, duplicate reference protection, bill issuance immutability, receipt idempotency & overcollection block', async () => {
    const bundle = createFinanceMockBundle({ latency: 0 })
    loginAs('ADMIN', '1')

    // Approve REQUESTED 201 -> APPROVED v1 -> REVIEW v2 -> COMPLETED v3
    const approved = await bundle.refunds.approve('201', { expectedVersion: 0 })
    expect(approved.status).toBe('APPROVED')
    const reviewed = await bundle.refunds.markReview('201', {
      expectedVersion: 1,
      reason: 'TRANSFER_RESULT_UNKNOWN',
    })
    expect(reviewed.status).toBe('REVIEW')
    // Duplicate reference blocked
    await expect(
      bundle.refunds.complete('201', {
        expectedVersion: 2,
        transferReference: 'SYNTH-BANK-REF-203',
        requestKey: 'req-dup-ref',
      }),
    ).rejects.toMatchObject({ code: 'REFUND_REFERENCE_EXISTS', status: 409 })

    const completed = await bundle.refunds.complete('201', {
      expectedVersion: 2,
      transferReference: 'SYNTH-BANK-REF-201',
      requestKey: 'req-comp-201',
    })
    expect(completed.status).toBe('COMPLETED')
    // Idempotent completion replay returns same COMPLETED record
    const replayedComp = await bundle.refunds.complete('201', {
      expectedVersion: 2,
      transferReference: 'SYNTH-BANK-REF-201',
      requestKey: 'req-comp-201',
    })
    expect(replayedComp.status).toBe('COMPLETED')

    // Manual refund eligibility & creation from reconciliation receipt 305 (100k REVIEW)
    const elig305Before =
      await bundle.refunds.getReceiptRefundEligibility('305')
    expect(elig305Before).toMatchObject({
      receiptId: '305',
      amountVnd: '100000',
      allocatedVnd: '0',
      reservedRefundVnd: '0',
      completedRefundVnd: '0',
      refundableVnd: '100000',
      canRefund: true,
      blockedReason: null,
    })
    // APPLIED deposit receipt #301 is NOT eligible for manual refund
    const elig301 = await bundle.refunds.getReceiptRefundEligibility('301')
    expect(elig301.canRefund).toBe(false)
    expect(elig301.refundableVnd).toBe('0')
    expect(elig301.blockedReason).toBe('REFUND_NOT_ELIGIBLE')
    await expect(
      bundle.refunds.createFromReceipt('301', {
        amountVnd: '1000',
        reason: 'LATE_PAYMENT',
        requestKey: 'req-applied-301',
      }),
    ).rejects.toMatchObject({ code: 'REFUND_NOT_ELIGIBLE', status: 409 })

    const fromRec = await bundle.refunds.createFromReceipt('305', {
      amountVnd: '100000',
      reason: 'LATE_PAYMENT',
      requestKey: 'req-late-305',
    })
    expect(fromRec.replayed).toBe(false)
    const elig305After = await bundle.refunds.getReceiptRefundEligibility('305')
    expect(elig305After).toMatchObject({
      reservedRefundVnd: '100000',
      refundableVnd: '0',
      canRefund: false,
      blockedReason: 'REFUND_AMOUNT_EXCEEDED',
    })
    const fromRecReplay = await bundle.refunds.createFromReceipt('305', {
      amountVnd: '100000',
      reason: 'LATE_PAYMENT',
      requestKey: 'req-late-305',
    })
    expect(fromRecReplay.replayed).toBe(true)
    // Exceeding available balance fails with REFUND_AMOUNT_EXCEEDED
    await expect(
      bundle.refunds.createFromReceipt('305', {
        amountVnd: '1',
        reason: 'LATE_PAYMENT',
        requestKey: 'req-late-305-extra',
      }),
    ).rejects.toMatchObject({ code: 'REFUND_AMOUNT_EXCEEDED', status: 409 })

    // Non-ADMIN blocked from getReceiptRefundEligibility (403 ACCESS_DENIED)
    loginAs('RECEPTIONIST', '20')
    await expect(
      bundle.refunds.getReceiptRefundEligibility('305'),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED', status: 403 })
    loginAs('PATIENT', '50')
    await expect(
      bundle.refunds.getReceiptRefundEligibility('305'),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED', status: 403 })
    loginAs('DOCTOR', '10')
    await expect(
      bundle.refunds.getReceiptRefundEligibility('305'),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED', status: 403 })
    loginAs('ADMIN', '1')

    // Bill 401 DRAFT -> ISSUED (allocates 50k deposit, outstanding 250k)
    const issued = await bundle.billing.issueForAppointment('1005', 0)
    expect(issued.status).toBe('ISSUED')
    expect(issued.allocatedVnd).toBe('50000')
    expect(issued.outstandingVnd).toBe('250000')
    expect(issued.settlementStatus).toBe('PARTIALLY_PAID')

    // Overcollection blocked
    await expect(
      bundle.billing.recordBillReceipt('401', {
        amountVnd: '250001',
        method: 'CASH',
        reference: null,
        requestKey: 'rcpt-over',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'RECEIPT_AMOUNT_EXCEEDED', status: 409 })

    // Exact remaining CASH receipt settles bill to PAID + replay is idempotent
    const paidRec = await bundle.billing.recordBillReceipt('401', {
      amountVnd: '250000',
      method: 'CASH',
      reference: null,
      requestKey: 'rcpt-250k',
      expectedVersion: 1,
    })
    expect(paidRec.replayed).toBe(false)
    const paidRecReplay = await bundle.billing.recordBillReceipt('401', {
      amountVnd: '250000',
      method: 'CASH',
      reference: null,
      requestKey: 'rcpt-250k',
      expectedVersion: 1,
    })
    expect(paidRecReplay.replayed).toBe(true)
    const settledBill = await bundle.billing.get('401')
    expect(settledBill.settlementStatus).toBe('PAID')
    expect(settledBill.outstandingVnd).toBe('0')
  })

  it('aborts in-flight real API calls cleanly on session switch (no stale response updates)', async () => {
    loginAs('ADMIN', '1')
    const client = axios.create({
      baseURL: 'http://127.0.0.1:8080',
      adapter: async (config) => {
        // Switch session before response resolves
        loginAs('PATIENT', '50')
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: { data: [] },
        }
      },
    })
    const refundApi = createRefundApi(client)
    const billingApi = createBillingApi(client)
    const financeApi = createFinanceApi(client)

    await expect(refundApi.listByAppointment('1001')).rejects.toMatchObject({
      name: 'AbortError',
    })
    loginAs('ADMIN', '1')
    await expect(billingApi.listBillReceipts('401')).rejects.toMatchObject({
      name: 'AbortError',
    })
    loginAs('ADMIN', '1')
    await expect(
      financeApi.getFinancialReport({ from: '2026-12-01', to: '2026-12-04' }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('sends exact frozen mutation payloads and query parameters on HTTP wire without undocumented fields', async () => {
    const sent: Array<{
      method: string
      url: string
      data: unknown
      params: unknown
    }> = []
    const sampleRefund = {
      id: '201',
      receiptId: '301',
      appointmentId: '1001',
      paymentId: '101',
      amountVnd: '50000',
      status: 'APPROVED',
      reason: 'PATIENT_CANCELLATION',
      policyVersion: 'S4-V1',
      reviewReason: null,
      requestedAt: '2026-12-04T12:00:00Z',
      approvedAt: '2026-12-04T12:05:00Z',
      completedAt: null,
      createdAt: '2026-12-04T12:00:00Z',
      version: 1,
    }
    const sampleBill = {
      id: '401',
      appointmentId: '1001',
      billCode: 'BILL000401',
      status: 'ISSUED',
      chargeType: 'SERVICE',
      serviceName: 'Khám tổng quát',
      amountVnd: '300000',
      allocatedVnd: '50000',
      outstandingVnd: '250000',
      settlementStatus: 'PARTIALLY_PAID',
      issuedAt: '2026-12-04T12:00:00Z',
      createdAt: '2026-12-04T12:00:00Z',
      version: 1,
    }
    const sampleReceipt = {
      id: '302',
      billId: '401',
      appointmentId: '1001',
      paymentId: null,
      method: 'BANK_MANUAL',
      amountVnd: '250000',
      allocatedVnd: '250000',
      refundedVnd: '0',
      receivedAt: '2026-12-04T12:10:00Z',
      createdAt: '2026-12-04T12:10:00Z',
    }
    const client = axios.create({
      baseURL: 'http://127.0.0.1:8080',
      adapter: async (config) => {
        const body =
          typeof config.data === 'string'
            ? JSON.parse(config.data)
            : config.data
        sent.push({
          method: (config.method || '').toUpperCase(),
          url: config.url || '',
          data: body,
          params: config.params,
        })
        if (config.url === '/api/v1/appointments/1001/cancellation') {
          const err = new axios.AxiosError(
            'Conflict',
            'ERR_BAD_REQUEST',
            config,
            null,
            {
              status: 409,
              statusText: 'Conflict',
              headers: {},
              config,
              data: { status: 409, code: 'REFUND_PREVIEW_CHANGED' },
            },
          )
          throw err
        }
        if (
          config.url?.includes('/refunds') &&
          !config.url.includes('/bills')
        ) {
          return {
            status: config.url.includes('/receipts/') ? 201 : 200,
            statusText: 'OK',
            headers: {},
            config,
            data: { data: sampleRefund },
          }
        }
        if (config.url?.endsWith('/receipts')) {
          return {
            status: 201,
            statusText: 'Created',
            headers: {},
            config,
            data: { data: sampleReceipt },
          }
        }
        if (config.url?.includes('/bill')) {
          return {
            status: config.url.endsWith('/issuance') ? 200 : 201,
            statusText: 'OK',
            headers: {},
            config,
            data: { data: sampleBill },
          }
        }
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: {
            data: {
              from: '2026-12-01',
              to: '2026-12-04',
              timezone: 'Asia/Ho_Chi_Minh',
              asOf: '2026-12-04T12:00:00Z',
              summary: {
                grossReceivedVnd: '50000',
                completedRefundVnd: '0',
                netCashFlowVnd: '50000',
                heldDepositVnd: '0',
                pendingRefundVnd: '0',
                serviceRevenueVnd: '300000',
                cancellationFeeVnd: '0',
                noShowFeeVnd: '0',
                outstandingVnd: '250000',
                reconciliationVnd: '0',
                completedUnbilledCount: 0,
              },
              daily: [],
              byService: [],
            },
          },
        }
      },
    })

    loginAs('ADMIN', '1')
    const bookingApi = createBookingApi(client)
    const refundApi = createRefundApi(client)
    const billingApi = createBillingApi(client)
    const financeApi = createFinanceApi(client)

    // Cancellation confirmed quote + 409 REFUND_PREVIEW_CHANGED mapping
    await expect(
      bookingApi.cancelAppointment({
        appointmentId: '1001',
        reason: 'Bận đột xuất',
        expectedVersion: 3,
        cancellationType: 'PATIENT_REQUEST',
        expectedRefundAmountVnd: '100000',
        expectedRetainedAmountVnd: '0',
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof BookingError &&
        err.code === 'REFUND_PREVIEW_CHANGED' &&
        err.status === 409,
    )

    await refundApi.approve('201', { expectedVersion: 0 })
    await refundApi.complete('201', {
      expectedVersion: 1,
      transferReference: 'SYNTH-REF-001',
      requestKey: 'key-comp-1',
    })
    await refundApi.markReview('201', {
      expectedVersion: 1,
      reason: 'TRANSFER_RESULT_UNKNOWN',
    })
    await refundApi.createFromReceipt('305', {
      amountVnd: '50000',
      reason: 'LATE_PAYMENT',
      requestKey: 'key-rec-1',
    })
    await billingApi.createForAppointment('1001', 'key-bill-1')
    await billingApi.issueForAppointment('1001', 0)
    await billingApi.recordBillReceipt('401', {
      amountVnd: '250000',
      method: 'BANK_MANUAL',
      reference: 'BANK-REF-01',
      requestKey: 'key-rcpt-1',
      expectedVersion: 1,
    })
    await financeApi.getFinancialReport({
      from: '2026-12-01',
      to: '2026-12-04',
    })

    // Verify exact frozen wire payloads
    expect(sent[0]).toMatchObject({
      method: 'POST',
      url: '/api/v1/appointments/1001/cancellation',
      data: {
        reason: 'Bận đột xuất',
        expectedVersion: 3,
        cancellationType: 'PATIENT_REQUEST',
        expectedRefundAmountVnd: '100000',
        expectedRetainedAmountVnd: '0',
      },
    })
    expect(sent[1].data).toEqual({ expectedVersion: 0 })
    expect(sent[2].data).toEqual({
      expectedVersion: 1,
      transferReference: 'SYNTH-REF-001',
      requestKey: 'key-comp-1',
    })
    expect(sent[3].data).toEqual({
      expectedVersion: 1,
      reason: 'TRANSFER_RESULT_UNKNOWN',
    })
    expect(sent[4].data).toEqual({
      amountVnd: '50000',
      reason: 'LATE_PAYMENT',
      requestKey: 'key-rec-1',
    })
    expect(sent[5].data).toEqual({ requestKey: 'key-bill-1' })
    expect(sent[6].data).toEqual({ expectedVersion: 0 })
    expect(sent[7].data).toEqual({
      amountVnd: '250000',
      method: 'BANK_MANUAL',
      reference: 'BANK-REF-01',
      requestKey: 'key-rcpt-1',
      expectedVersion: 1,
    })
    expect(sent[8].params).toEqual({ from: '2026-12-01', to: '2026-12-04' })

    // Client-side RBAC on real getCancellationPreview & >366-day report range guard
    await expect(
      financeApi.getFinancialReport({ from: '2025-01-01', to: '2026-12-31' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', status: 400 })
    loginAs('PATIENT', '50')
    await expect(
      refundApi.getCancellationPreview('1001', 'CLINIC_INITIATED'),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED', status: 403 })
    loginAs('DOCTOR', '10')
    await expect(
      refundApi.getCancellationPreview('1001', 'PATIENT_REQUEST'),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED', status: 403 })
  })
})
