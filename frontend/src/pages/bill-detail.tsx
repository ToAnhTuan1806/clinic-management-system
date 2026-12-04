import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  FileCheck2,
  Loader2,
  Printer,
  Receipt,
  RefreshCw,
} from 'lucide-react'
import { useAuth } from '@/auth/context'
import { useSubmission } from '@/auth/use-submission'
import { billingGateway } from '@/billing/gateway'
import {
  billChargeTypeLabels,
  billSettlementLabels,
  billStatusLabels,
  financeErrorMessage,
  formatVndCurrency,
  receiptMethodLabels,
  validateManualReceiptDraft,
  type BillRecord,
  type ManualReceiptMethod,
  type ReceiptRecord,
} from '@/billing/model'
import { LoadingState } from '@/components/page-states'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  canManageBillsAndReceipts,
  generateFinanceRequestKey,
  isFinanceEnabled,
} from '@/finance/model'
import { formatVnDateFull, fromUtcIsoToVnParts } from '@/schedule/model'
import { parseVndInput } from '@/service-catalog/model'

function formatInstant(iso: string | null): string {
  if (!iso) return '—'
  const parts = fromUtcIsoToVnParts(iso)
  return `${parts.time} · ${formatVnDateFull(parts.date)}`
}

export default function BillDetailPage() {
  const { version } = useAuth()
  const { id = '' } = useParams()
  return <BillDetailWorkspace key={`${version}:${id}`} billId={id} />
}

function BillDetailWorkspace({ billId }: { billId: string }) {
  const { user } = useAuth()
  const canManage = canManageBillsAndReceipts(user)

  const [bill, setBill] = useState<BillRecord | null>(null)
  const [receipts, setReceipts] = useState<ReceiptRecord[]>([])
  const [loading, setLoading] = useState(isFinanceEnabled)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [actionNotice, setActionNotice] = useState('')
  const [actionError, setActionError] = useState('')

  const [issueOpen, setIssueOpen] = useState(false)
  const [receiptAmount, setReceiptAmount] = useState('')
  const [receiptMethod, setReceiptMethod] =
    useState<ManualReceiptMethod>('CASH')
  const [receiptRef, setReceiptRef] = useState('')
  const [receiptConfirmed, setReceiptConfirmed] = useState(false)
  const [receiptFieldErrors, setReceiptFieldErrors] = useState<
    Record<string, string>
  >({})

  const receiptKeyRef = useRef<{ sig: string; key: string }>({
    sig: '',
    key: generateFinanceRequestKey(),
  })
  const controllerRef = useRef<AbortController | null>(null)
  const seqRef = useRef(0)
  const { pending: submitting, run: runMutation } = useSubmission()

  const fetchBillAndReceipts = useCallback(
    async (background = false) => {
      if (!isFinanceEnabled) return
      controllerRef.current?.abort()
      const controller = new AbortController()
      controllerRef.current = controller
      const seq = ++seqRef.current
      if (background) setRefreshing(true)
      else setLoading(true)
      setError('')

      try {
        const freshBill = await billingGateway.get(billId, controller.signal)
        if (controller.signal.aborted || seq !== seqRef.current) return
        setBill(freshBill)
        setReceiptAmount((prev) =>
          prev === '' && BigInt(freshBill.outstandingVnd) > 0n
            ? freshBill.outstandingVnd
            : prev,
        )
        const freshReceipts = await billingGateway.listBillReceipts(
          billId,
          controller.signal,
        )
        if (controller.signal.aborted || seq !== seqRef.current) return
        setReceipts(freshReceipts)
      } catch (err) {
        if (controller.signal.aborted || seq !== seqRef.current) return
        setError(financeErrorMessage(err))
      } finally {
        if (!controller.signal.aborted && seq === seqRef.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [billId],
  )

  useEffect(() => {
    if (!isFinanceEnabled) return
    const controller = new AbortController()
    controllerRef.current = controller
    const seq = ++seqRef.current
    void billingGateway
      .get(billId, controller.signal)
      .then(async (freshBill) => {
        if (controller.signal.aborted || seq !== seqRef.current) return
        setBill(freshBill)
        if (BigInt(freshBill.outstandingVnd) > 0n) {
          setReceiptAmount(freshBill.outstandingVnd)
        }
        const list = await billingGateway.listBillReceipts(
          billId,
          controller.signal,
        )
        if (!controller.signal.aborted && seq === seqRef.current) {
          setReceipts(list)
          setLoading(false)
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted && seq === seqRef.current) {
          setError(financeErrorMessage(err))
          setLoading(false)
        }
      })
    return () => controller.abort()
  }, [billId])

  const handleIssueBill = async () => {
    if (!bill || !canManage) return
    setActionError('')
    setActionNotice('')
    await runMutation(async (signal) => {
      try {
        const issued = await billingGateway.issueForAppointment(
          bill.appointmentId,
          bill.version,
          signal,
        )
        setBill(issued)
        setIssueOpen(false)
        setReceiptAmount(
          BigInt(issued.outstandingVnd) > 0n ? issued.outstandingVnd : '',
        )
        setActionNotice(
          `Đã phát hành hóa đơn nội bộ ${issued.billCode}. Số tiền đã cố định và tiền cọc hợp lệ đã được phân bổ tự động.`,
        )
        const list = await billingGateway.listBillReceipts(bill.id, signal)
        setReceipts(list)
      } catch (err) {
        setActionError(financeErrorMessage(err))
        void fetchBillAndReceipts(true)
      }
    })
  }

  const handleRecordReceipt = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!bill || !canManage) return
    setActionError('')
    setActionNotice('')

    const parsedAmount = parseVndInput(receiptAmount) ?? ''
    const errors = validateManualReceiptDraft(
      {
        amountVnd: parsedAmount,
        method: receiptMethod,
        reference: receiptRef,
      },
      bill.outstandingVnd,
    )
    if (!receiptConfirmed) {
      errors.confirm = 'Vui lòng xác nhận đã thực nhận khoản tiền này.'
    }
    setReceiptFieldErrors(errors)
    if (Object.keys(errors).length > 0) return

    const sig = `${bill.id}:${bill.version}:${parsedAmount}:${receiptMethod}:${receiptRef.trim()}`
    if (receiptKeyRef.current.sig !== sig) {
      receiptKeyRef.current = { sig, key: generateFinanceRequestKey() }
    }

    await runMutation(async (signal) => {
      try {
        const res = await billingGateway.recordBillReceipt(
          bill.id,
          {
            amountVnd: parsedAmount,
            method: receiptMethod,
            reference: receiptRef.trim() || null,
            requestKey: receiptKeyRef.current.key,
            expectedVersion: bill.version,
          },
          signal,
        )
        setActionNotice(
          `Đã ghi nhận phiếu thu nội bộ #${res.receipt.id} (${formatVndCurrency(res.receipt.amountVnd)} · ${receiptMethodLabels[res.receipt.method]}).`,
        )
        setReceiptRef('')
        setReceiptConfirmed(false)
        setReceiptFieldErrors({})
        const updatedBill = await billingGateway.get(bill.id, signal)
        const updatedReceipts = await billingGateway.listBillReceipts(
          bill.id,
          signal,
        )
        setBill(updatedBill)
        setReceipts(updatedReceipts)
        setReceiptAmount(
          BigInt(updatedBill.outstandingVnd) > 0n
            ? updatedBill.outstandingVnd
            : '',
        )
      } catch (err) {
        // Never auto-retry receipt mutation on conflict; refresh authoritative balance and require reconfirmation.
        setActionError(financeErrorMessage(err))
        setReceiptConfirmed(false)
        void fetchBillAndReceipts(true)
      }
    })
  }

  if (!isFinanceEnabled) {
    return (
      <Card className="space-y-4 p-6">
        <h1 className="text-xl font-semibold">
          Hóa đơn nội bộ chưa được kích hoạt
        </h1>
        <Button asChild variant="outline">
          <Link to="/appointments">Quay lại lịch hẹn</Link>
        </Button>
      </Card>
    )
  }

  if (loading && !bill) {
    return <LoadingState demo={billingGateway.mode === 'mock'} />
  }

  if (!bill) {
    return (
      <div className="space-y-4">
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription>
            {error || 'Không tìm thấy hóa đơn nội bộ.'}
          </AlertDescription>
        </Alert>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => void fetchBillAndReceipts(false)}
          >
            Thử lại
          </Button>
          <Button asChild variant="outline">
            <Link to="/bills">Danh sách hóa đơn nội bộ</Link>
          </Button>
        </div>
      </div>
    )
  }

  const isIssued = bill.status === 'ISSUED'
  const hasOutstanding = BigInt(bill.outstandingVnd) > 0n
  const isZeroPaid =
    isIssued &&
    BigInt(bill.amountVnd) === 0n &&
    bill.settlementStatus === 'PAID'

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3 print:hidden">
        <div>
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="-ml-2 mb-1 gap-1 text-muted-foreground"
          >
            <Link to="/bills">
              <ChevronLeft className="size-4" aria-hidden="true" />
              Danh sách hóa đơn nội bộ
            </Link>
          </Button>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Hóa đơn nội bộ {bill.billCode}
          </h1>
          <p className="mt-1 text-xs text-muted-foreground">
            Phiếu thu nội bộ phòng khám (không phải hóa đơn thuế điện tử) · Lịch
            hẹn #{bill.appointmentId} · v{bill.version}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => window.print()}
            className="gap-1.5"
          >
            <Printer className="size-3.5" aria-hidden="true" />
            In phiếu nội bộ
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={refreshing}
            onClick={() => void fetchBillAndReceipts(true)}
            className="gap-1.5"
          >
            <RefreshCw
              className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            Làm mới
          </Button>
        </div>
      </div>

      {error && (
        <Alert variant="destructive" role="alert" className="print:hidden">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {actionNotice && (
        <Alert role="status" className="print:hidden">
          <CheckCircle2
            className="size-4 text-emerald-600"
            aria-hidden="true"
          />
          <AlertDescription className="text-xs leading-relaxed">
            {actionNotice}
          </AlertDescription>
        </Alert>
      )}

      {/* Printable Internal Bill Summary */}
      <Card className="space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-2 border-b pb-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              ClinicOS · Hóa đơn nội bộ / Phiếu thu nội bộ
            </p>
            <h2 className="mt-0.5 font-mono text-lg font-bold">
              {bill.billCode}
            </h2>
            <p className="text-xs text-muted-foreground">
              {bill.serviceName} · {billChargeTypeLabels[bill.chargeType]}
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Badge variant={isIssued ? 'default' : 'secondary'}>
              {billStatusLabels[bill.status]}
            </Badge>
            <Badge variant="outline">
              {billSettlementLabels[bill.settlementStatus]}
            </Badge>
          </div>
        </div>

        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="rounded-lg border bg-muted/30 p-3">
            <dt className="text-xs text-muted-foreground">
              Tổng phí (snapshot bất biến)
            </dt>
            <dd className="mt-1 text-xl font-bold tabular-nums">
              {formatVndCurrency(bill.amountVnd)}
            </dd>
          </div>
          <div className="rounded-lg border bg-muted/30 p-3">
            <dt className="text-xs text-muted-foreground">
              Đã phân bổ (cọc & phiếu thu)
            </dt>
            <dd className="mt-1 text-xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
              {formatVndCurrency(bill.allocatedVnd)}
            </dd>
          </div>
          <div className="rounded-lg border bg-primary/5 p-3">
            <dt className="text-xs text-muted-foreground">
              Còn phải thu tại phòng khám
            </dt>
            <dd className="mt-1 text-xl font-bold text-primary tabular-nums">
              {formatVndCurrency(bill.outstandingVnd)}
            </dd>
          </div>
        </dl>

        <dl className="grid grid-cols-1 gap-2 text-xs text-muted-foreground sm:grid-cols-2">
          <div>
            <dt>Lịch hẹn tham chiếu</dt>
            <dd className="font-mono font-medium text-foreground">
              #{bill.appointmentId}
            </dd>
          </div>
          <div>
            <dt>Ngày phát hành</dt>
            <dd className="font-medium text-foreground">
              {formatInstant(bill.issuedAt)}
            </dd>
          </div>
        </dl>

        {isZeroPaid && (
          <Alert role="status">
            <CheckCircle2
              className="size-4 text-emerald-600"
              aria-hidden="true"
            />
            <AlertDescription className="text-xs">
              Hóa đơn nội bộ giá trị 0 ₫ đã hoàn tất thanh toán (không phát sinh
              phiếu thu tiền mặt/chuyển khoản).
            </AlertDescription>
          </Alert>
        )}

        {/* DRAFT: ADMIN / RECEPTIONIST issuance action (ISSUED has ZERO edit/delete controls!) */}
        {!isIssued && canManage && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4 print:hidden">
            <p className="text-xs text-muted-foreground">
              Bản nháp xem trước chi phí từ snapshot máy chủ. Sau khi phát hành,
              số tiền hóa đơn sẽ cố định và tiền cọc hợp lệ sẽ tự động phân bổ.
            </p>
            <Button
              type="button"
              size="sm"
              disabled={submitting}
              onClick={() => {
                setActionError('')
                setIssueOpen(true)
              }}
              className="gap-1.5"
            >
              <FileCheck2 className="size-4" aria-hidden="true" />
              Phát hành hóa đơn nội bộ
            </Button>
          </div>
        )}
      </Card>

      {/* Manual Receipt Form (ADMIN / RECEPTIONIST only, ISSUED with outstanding > 0) */}
      {isIssued && hasOutstanding && canManage && (
        <Card className="space-y-4 p-5 print:hidden">
          <div className="flex items-center gap-2">
            <Receipt className="size-4 text-primary" aria-hidden="true" />
            <h2 className="text-base font-semibold">
              Ghi nhận phiếu thu phần còn lại tại phòng khám
            </h2>
          </div>
          <p className="text-xs text-muted-foreground">
            Số dư còn phải thu:{' '}
            <strong className="text-foreground tabular-nums">
              {formatVndCurrency(bill.outstandingVnd)}
            </strong>
            . Tiền đặt cọc trước đó đã được phân bổ tự động — không thu lại tiền
            đặt cọc.
          </p>

          {actionError && (
            <Alert variant="destructive" role="alert">
              <AlertCircle className="size-4" aria-hidden="true" />
              <AlertDescription className="text-xs">
                {actionError}
              </AlertDescription>
            </Alert>
          )}

          <form
            onSubmit={(e) => void handleRecordReceipt(e)}
            className="grid grid-cols-1 gap-3 sm:grid-cols-12"
          >
            <div className="space-y-1.5 sm:col-span-4">
              <Label htmlFor="receipt-amount">Số tiền thu (VND) *</Label>
              <Input
                id="receipt-amount"
                inputMode="numeric"
                value={receiptAmount}
                onChange={(e) => {
                  setReceiptAmount(e.target.value)
                  setReceiptFieldErrors((p) => ({ ...p, amountVnd: '' }))
                }}
                aria-invalid={Boolean(receiptFieldErrors.amountVnd)}
              />
              {receiptFieldErrors.amountVnd && (
                <p className="text-xs text-destructive">
                  {receiptFieldErrors.amountVnd}
                </p>
              )}
            </div>

            <div className="space-y-1.5 sm:col-span-4">
              <Label htmlFor="receipt-method">Phương thức thu *</Label>
              <select
                id="receipt-method"
                value={receiptMethod}
                onChange={(e) => {
                  setReceiptMethod(e.target.value as ManualReceiptMethod)
                  setReceiptFieldErrors((p) => ({ ...p, reference: '' }))
                }}
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="CASH">{receiptMethodLabels.CASH}</option>
                <option value="BANK_MANUAL">
                  {receiptMethodLabels.BANK_MANUAL}
                </option>
              </select>
            </div>

            <div className="space-y-1.5 sm:col-span-4">
              <Label htmlFor="receipt-ref">
                Mã tham chiếu{' '}
                {receiptMethod === 'BANK_MANUAL'
                  ? '(bắt buộc) *'
                  : '(không bắt buộc)'}
              </Label>
              <Input
                id="receipt-ref"
                value={receiptRef}
                onChange={(e) => {
                  setReceiptRef(e.target.value)
                  setReceiptFieldErrors((p) => ({ ...p, reference: '' }))
                }}
                maxLength={128}
                placeholder={
                  receiptMethod === 'BANK_MANUAL'
                    ? 'Mã giao dịch ngân hàng'
                    : 'Số phiếu thu (nếu có)'
                }
                aria-invalid={Boolean(receiptFieldErrors.reference)}
              />
              {receiptFieldErrors.reference && (
                <p className="text-xs text-destructive">
                  {receiptFieldErrors.reference}
                </p>
              )}
            </div>

            <div className="space-y-1 sm:col-span-12">
              <label className="flex items-start gap-2 text-xs leading-relaxed">
                <input
                  type="checkbox"
                  checked={receiptConfirmed}
                  onChange={(e) => {
                    setReceiptConfirmed(e.target.checked)
                    setReceiptFieldErrors((p) => ({ ...p, confirm: '' }))
                  }}
                  className="mt-0.5 size-4 rounded border"
                />
                <span>
                  Tôi xác nhận phòng khám đã thực nhận khoản tiền này (hệ thống
                  chỉ ghi nhận phiếu thu nội bộ, không khởi tạo chuyển khoản
                  ngân hàng).
                </span>
              </label>
              {receiptFieldErrors.confirm && (
                <p className="text-xs text-destructive">
                  {receiptFieldErrors.confirm}
                </p>
              )}
            </div>

            <div className="sm:col-span-12">
              <Button
                type="submit"
                size="sm"
                disabled={submitting}
                className="gap-1.5"
              >
                {submitting ? (
                  <>
                    <Loader2
                      className="size-3.5 animate-spin"
                      aria-hidden="true"
                    />
                    <span>Đang ghi nhận phiếu thu...</span>
                  </>
                ) : (
                  <span>Ghi nhận phiếu thu nội bộ</span>
                )}
              </Button>
            </div>
          </form>
        </Card>
      )}

      {/* Allocated Receipts List (PAYOS / MOCK / CASH / BANK_MANUAL) */}
      <Card className="space-y-3 p-5">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          Biên nhận & phiếu thu đã phân bổ ({receipts.length})
        </h2>
        {receipts.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Chưa có biên nhận thanh toán nào được phân bổ vào hóa đơn này.
          </p>
        ) : (
          <ul
            aria-label="Danh sách phiếu thu của hóa đơn"
            className="space-y-2.5"
          >
            {receipts.map((rec) => (
              <li
                key={rec.id}
                className="flex flex-col gap-2 rounded-lg border p-3 text-xs sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold text-foreground">
                      Biên nhận #{rec.id}
                    </span>
                    <Badge variant="outline">
                      {receiptMethodLabels[rec.method]}
                    </Badge>
                  </div>
                  <p className="text-muted-foreground">
                    Thực nhận lúc: {formatInstant(rec.receivedAt)}
                  </p>
                </div>
                <div className="flex flex-wrap gap-4 text-right">
                  <div>
                    <p className="text-[11px] text-muted-foreground">Số tiền</p>
                    <p className="font-semibold tabular-nums">
                      {formatVndCurrency(rec.amountVnd)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-muted-foreground">
                      Đã phân bổ
                    </p>
                    <p className="font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                      {formatVndCurrency(rec.allocatedVnd)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-muted-foreground">Đã hoàn</p>
                    <p className="font-medium tabular-nums">
                      {formatVndCurrency(rec.refundedVnd)}
                    </p>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {/* Dialog: Confirm Issue Bill */}
      {canManage && (
        <Dialog
          open={issueOpen}
          onOpenChange={(open) => !submitting && setIssueOpen(open)}
        >
          <DialogContent className="max-w-md" closeDisabled={submitting}>
            <DialogTitle>Phát hành hóa đơn nội bộ {bill.billCode}</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Tổng phí: <strong>{formatVndCurrency(bill.amountVnd)}</strong> ·
              expectedVersion = {bill.version}
            </DialogDescription>
            {actionError && (
              <Alert variant="destructive" role="alert" className="my-2">
                <AlertDescription className="text-xs">
                  {actionError}
                </AlertDescription>
              </Alert>
            )}
            <p className="my-3 text-xs leading-relaxed text-muted-foreground">
              Sau khi phát hành, tổng số tiền và loại phí của hóa đơn nội bộ sẽ
              cố định (bất biến). Mọi khoản tiền đặt cọc đã xác minh hợp lệ sẽ
              được phân bổ tự động.
            </p>
            <div className="flex justify-end gap-2 border-t pt-3">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={submitting}
                onClick={() => setIssueOpen(false)}
              >
                Hủy
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={submitting}
                onClick={() => void handleIssueBill()}
              >
                {submitting ? 'Đang phát hành...' : 'Xác nhận phát hành'}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}
