import {
  FinanceError,
  financeErrorMessage,
  formatExactVndCurrency,
  formatVndCurrency,
  isIsoInstant,
  validBigIntId,
  validCanonicalVnd,
  validFinanceReference,
} from '@/finance/model'

export const BILL_STATUSES = ['DRAFT', 'ISSUED'] as const
export type BillStatus = (typeof BILL_STATUSES)[number]

export const BILL_CHARGE_TYPES = [
  'SERVICE',
  'CANCELLATION_FEE',
  'NO_SHOW_FEE',
] as const
export type BillChargeType = (typeof BILL_CHARGE_TYPES)[number]

export const BILL_SETTLEMENT_STATUSES = [
  'UNPAID',
  'PARTIALLY_PAID',
  'PAID',
] as const
export type BillSettlementStatus = (typeof BILL_SETTLEMENT_STATUSES)[number]

export const RECEIPT_METHODS = ['PAYOS', 'MOCK', 'CASH', 'BANK_MANUAL'] as const
export type ReceiptMethod = (typeof RECEIPT_METHODS)[number]

export type ManualReceiptMethod = 'CASH' | 'BANK_MANUAL'

export interface BillRecord {
  id: string
  appointmentId: string
  billCode: string
  status: BillStatus
  chargeType: BillChargeType
  serviceName: string
  amountVnd: string
  allocatedVnd: string
  outstandingVnd: string
  settlementStatus: BillSettlementStatus
  issuedAt: string | null
  createdAt: string
  version: number
}

export interface BillPage {
  items: BillRecord[]
  page: number
  size: number
  totalElements: number
  totalPages: number
}

export interface BillListQuery {
  page: number
  size: number
  status?: BillStatus | ''
  settlementStatus?: BillSettlementStatus | ''
  appointmentId?: string
}

export interface ReceiptRecord {
  id: string
  billId: string | null
  appointmentId: string | null
  paymentId: string | null
  method: ReceiptMethod
  amountVnd: string
  allocatedVnd: string
  refundedVnd: string
  receivedAt: string
  createdAt: string
}

export interface CreateManualReceiptInput {
  amountVnd: string
  method: ManualReceiptMethod
  reference: string | null
  requestKey: string
  expectedVersion: number
}

export interface BillingGateway {
  mode: 'pending' | 'mock' | 'real'
  getByAppointment(
    appointmentId: string,
    signal?: AbortSignal,
  ): Promise<BillRecord>
  createForAppointment(
    appointmentId: string,
    requestKey: string,
    signal?: AbortSignal,
  ): Promise<{ bill: BillRecord; replayed: boolean }>
  issueForAppointment(
    appointmentId: string,
    expectedVersion: number,
    signal?: AbortSignal,
  ): Promise<BillRecord>
  list(query: BillListQuery, signal?: AbortSignal): Promise<BillPage>
  get(id: string, signal?: AbortSignal): Promise<BillRecord>
  listBillReceipts(
    billId: string,
    signal?: AbortSignal,
  ): Promise<ReceiptRecord[]>
  getReceipt(id: string, signal?: AbortSignal): Promise<ReceiptRecord>
  recordBillReceipt(
    billId: string,
    input: CreateManualReceiptInput,
    signal?: AbortSignal,
  ): Promise<{ receipt: ReceiptRecord; replayed: boolean }>
}

export const billStatusLabels: Record<BillStatus, string> = {
  DRAFT: 'Bản nháp',
  ISSUED: 'Đã phát hành',
}

export const billChargeTypeLabels: Record<BillChargeType, string> = {
  SERVICE: 'Phí dịch vụ khám',
  CANCELLATION_FEE: 'Phí hủy lịch',
  NO_SHOW_FEE: 'Phí vắng mặt (No-show)',
}

export const billSettlementLabels: Record<BillSettlementStatus, string> = {
  UNPAID: 'Chưa thanh toán',
  PARTIALLY_PAID: 'Thanh toán một phần',
  PAID: 'Đã thanh toán đủ',
}

export const receiptMethodLabels: Record<ReceiptMethod, string> = {
  PAYOS: 'payOS (VietQR)',
  MOCK: 'Mô phỏng (QA)',
  CASH: 'Tiền mặt tại quầy',
  BANK_MANUAL: 'Chuyển khoản ngân hàng (đối soát thủ công)',
}

export function validateManualReceiptDraft(
  draft: {
    amountVnd: string
    method: ManualReceiptMethod
    reference: string
  },
  outstandingVnd: string,
): Record<string, string> {
  const errors: Record<string, string> = {}
  if (!validCanonicalVnd(draft.amountVnd) || BigInt(draft.amountVnd) <= 0n) {
    errors.amountVnd = 'Số tiền thu phải là số nguyên dương hợp lệ.'
  } else if (
    validCanonicalVnd(outstandingVnd) &&
    BigInt(draft.amountVnd) > BigInt(outstandingVnd)
  ) {
    errors.amountVnd = `Số tiền thu không được vượt quá số dư còn phải thu (${formatVndCurrency(outstandingVnd)}).`
  }
  const ref = draft.reference.trim()
  if (draft.method === 'BANK_MANUAL' && !ref) {
    errors.reference =
      'Bắt buộc nhập mã tham chiếu giao dịch khi thu bằng chuyển khoản.'
  } else if (ref && !validFinanceReference(ref)) {
    errors.reference =
      'Mã tham chiếu phải bắt đầu bằng chữ hoặc số và chỉ gồm chữ, số hoặc ._:/- (tối đa 128 ký tự).'
  }
  return errors
}

export {
  FinanceError,
  financeErrorMessage,
  formatExactVndCurrency,
  formatVndCurrency,
  isIsoInstant,
  validBigIntId,
  validCanonicalVnd,
}
