import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react'
import { useSubmission } from '@/auth/use-submission'
import { billingGateway } from '@/billing/gateway'
import { receiptMethodLabels, type ReceiptRecord } from '@/billing/model'
import { EmptyState, LoadingState } from '@/components/page-states'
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
import { FinanceError, generateFinanceRequestKey } from '@/finance/model'
import { paymentReviewReasonLabels } from '@/payment/model'
import { refundGateway } from '@/refunds/gateway'
import {
  MANUAL_RECEIPT_REFUND_REASONS,
  financeErrorMessage,
  formatExactVndCurrency,
  formatVndCurrency,
  reconciliationRecordTypeLabels,
  refundEligibilityBlockedLabels,
  refundReasonLabels,
  type ManualReceiptRefundReason,
  type ReconciliationQueueItem,
  type ReconciliationQueuePage,
  type RefundEligibility,
} from '@/refunds/model'
import { formatVnDateFull, fromUtcIsoToVnParts } from '@/schedule/model'
import { parseVndInput } from '@/service-catalog/model'

function formatVnTime(iso: string) {
  const parts = fromUtcIsoToVnParts(iso)
  return `${parts.time} · ${formatVnDateFull(parts.date)}`
}

function initialReasonFromContext(
  reviewReason: string | null,
): ManualReceiptRefundReason | '' {
  if (reviewReason === 'LATE_PAYMENT') return 'LATE_PAYMENT'
  if (reviewReason === 'AMOUNT_MISMATCH') return 'AMOUNT_MISMATCH'
  // Do not auto-assign a reason when Backend review context is ambiguous (e.g., UNKNOWN_ORDER / null).
  return ''
}

export function AdminReconciliationQueue() {
  const [page, setPage] = useState(0)
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<{
    key: string
    data?: ReconciliationQueuePage
    error?: string
  } | null>(null)

  const [inspectingItem, setInspectingItem] =
    useState<ReconciliationQueueItem | null>(null)
  const [receipt, setReceipt] = useState<ReceiptRecord | null>(null)
  const [eligibility, setEligibility] = useState<RefundEligibility | null>(null)
  const [inspectError, setInspectError] = useState('')
  const [loadingInspect, setLoadingInspect] = useState(false)

  const [amountInput, setAmountInput] = useState('')
  const [reason, setReason] = useState<ManualReceiptRefundReason | ''>('')
  const [refundError, setRefundError] = useState('')
  const [reconfirmNotice, setReconfirmNotice] = useState('')
  const [reconfirmChecked, setReconfirmChecked] = useState(false)
  const [refundSuccess, setRefundSuccess] = useState<{
    refundId: string
    message: string
  } | null>(null)

  const inspectControllerRef = useRef<AbortController | null>(null)
  const inspectSeqRef = useRef(0)
  const requestKeyRef = useRef<{ sig: string; key: string }>({
    sig: '',
    key: generateFinanceRequestKey(),
  })
  const { pending: submittingRefund, run: runRefund } = useSubmission()

  const queryKey = `${page}|${revision}`
  const current = state?.key === queryKey ? state : null
  const loading = current === null
  const data = current?.data ?? null
  const error = current?.error ?? ''

  useEffect(() => {
    const controller = new AbortController()
    void refundGateway
      .listReconciliationQueue(page, 20, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setState({ key: queryKey, data: res })
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setState({ key: queryKey, error: financeErrorMessage(err) })
        }
      })
    return () => controller.abort()
  }, [page, queryKey])

  useEffect(() => {
    return () => inspectControllerRef.current?.abort()
  }, [])

  const loadReceiptAndEligibility = useCallback(
    async (
      receiptId: string,
      options: { initializeAmount: boolean } = { initializeAmount: false },
    ): Promise<RefundEligibility | null> => {
      inspectControllerRef.current?.abort()
      const controller = new AbortController()
      inspectControllerRef.current = controller
      const seq = ++inspectSeqRef.current
      setLoadingInspect(true)
      setInspectError('')

      try {
        const [rec, elig] = await Promise.all([
          billingGateway.getReceipt(receiptId, controller.signal),
          refundGateway.getReceiptRefundEligibility(
            receiptId,
            controller.signal,
          ),
        ])
        if (controller.signal.aborted || seq !== inspectSeqRef.current) {
          return null
        }
        setReceipt(rec)
        setEligibility(elig)
        if (options.initializeAmount) {
          setAmountInput(elig.canRefund ? elig.refundableVnd : '')
        }
        return elig
      } catch (err) {
        if (!controller.signal.aborted && seq === inspectSeqRef.current) {
          // Fail-closed: clear eligibility on error so no manual refund form can submit.
          setEligibility(null)
          setInspectError(financeErrorMessage(err))
        }
        return null
      } finally {
        if (!controller.signal.aborted && seq === inspectSeqRef.current) {
          setLoadingInspect(false)
        }
      }
    },
    [],
  )

  const openReceiptDialog = (item: ReconciliationQueueItem) => {
    setInspectingItem(item)
    setReceipt(null)
    setEligibility(null)
    setInspectError('')
    setRefundError('')
    setReconfirmNotice('')
    setReconfirmChecked(false)
    setRefundSuccess(null)
    setAmountInput('')
    setReason(initialReasonFromContext(item.reviewReason))
    requestKeyRef.current = { sig: '', key: generateFinanceRequestKey() }
    void loadReceiptAndEligibility(item.recordId, { initializeAmount: true })
  }

  const handleSubmitReceiptRefund = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!receipt || !eligibility || !eligibility.canRefund) return

    setRefundError('')
    if (!reason) {
      setRefundError('Vui lòng chọn lý do hoàn tiền hợp lệ.')
      return
    }
    const parsed = parseVndInput(amountInput)
    if (!parsed || BigInt(parsed) <= 0n) {
      setRefundError('Số tiền hoàn phải là số nguyên dương hợp lệ.')
      return
    }
    if (BigInt(parsed) > BigInt(eligibility.refundableVnd)) {
      setRefundError(
        `Số tiền yêu cầu hoàn không được vượt quá số tiền đủ điều kiện hoàn từ máy chủ (${formatExactVndCurrency(eligibility.refundableVnd)}).`,
      )
      return
    }
    if (reconfirmNotice && !reconfirmChecked) {
      setRefundError(
        'Vui lòng xác nhận lại sau khi số tiền đủ điều kiện hoàn vừa thay đổi.',
      )
      return
    }

    const sig = `${receipt.id}:${parsed}:${reason}`
    if (requestKeyRef.current.sig !== sig) {
      requestKeyRef.current = { sig, key: generateFinanceRequestKey() }
    }

    await runRefund(async (signal) => {
      try {
        const res = await refundGateway.createFromReceipt(
          receipt.id,
          {
            amountVnd: parsed,
            reason,
            requestKey: requestKeyRef.current.key,
          },
          signal,
        )
        setReconfirmNotice('')
        setReconfirmChecked(false)
        setRefundError('')
        setRefundSuccess({
          refundId: res.refund.id,
          message: `Đã tạo yêu cầu hoàn tiền #${res.refund.id} (${formatVndCurrency(res.refund.amountVnd)}) từ biên nhận #${receipt.id} ở trạng thái Chờ duyệt hoàn tiền.`,
        })
        // Reload authoritative receipt, eligibility, and reconciliation queue after creation.
        setRevision((v) => v + 1)
        await loadReceiptAndEligibility(receipt.id, { initializeAmount: true })
      } catch (err) {
        const message = financeErrorMessage(err)
        setRefundError(message)
        if (err instanceof FinanceError && err.status === 409) {
          // Never auto-reduce amount and never auto-retry on 409; reload authoritative eligibility and require reconfirmation.
          setReconfirmChecked(false)
          const fresh = await loadReceiptAndEligibility(receipt.id, {
            initializeAmount: false,
          })
          if (fresh) {
            setReconfirmNotice(
              fresh.canRefund
                ? `Số tiền đủ điều kiện hoàn trên máy chủ đã cập nhật thành ${formatExactVndCurrency(fresh.refundableVnd)}. Vui lòng kiểm tra số tiền và xác nhận lại.`
                : `Biên nhận hiện không còn đủ điều kiện hoàn (${fresh.blockedReason ? refundEligibilityBlockedLabels[fresh.blockedReason] : '0 ₫'}).`,
            )
          }
        }
      }
    })
  }

  return (
    <Card className="space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <div>
          <div className="flex items-center gap-2">
            <ShieldAlert className="size-4 text-primary" aria-hidden="true" />
            <h2 className="text-base font-semibold">
              Hàng đợi đối soát thanh toán & biên nhận (ADMIN)
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Hiển thị bản ghi cần đối soát từ máy chủ (không hiển thị webhook thô
            hoặc dữ liệu ngân hàng nhạy cảm). Mọi số tiền đủ điều kiện hoàn đều
            lấy trực tiếp từ API <code>refund-eligibility</code> của máy chủ.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={loading}
          onClick={() => setRevision((v) => v + 1)}
          className="gap-1.5"
        >
          <RefreshCw
            className={`size-3.5 ${loading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          Làm mới hàng đợi
        </Button>
      </div>

      {refundSuccess && (
        <Alert role="status">
          <CheckCircle2
            className="size-4 text-emerald-600"
            aria-hidden="true"
          />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>{refundSuccess.message}</span>
            <Button asChild size="sm" variant="outline">
              <Link to={`/refunds/${refundSuccess.refundId}`}>
                Xem yêu cầu hoàn tiền
              </Link>
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {error && (
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {loading ? (
        <LoadingState demo={refundGateway.mode === 'mock'} />
      ) : !error && (!data || data.items.length === 0) ? (
        <EmptyState
          title="Không có bản ghi chờ đối soát"
          description="Tất cả đơn thanh toán, webhook và biên nhận hiện đã khớp."
        />
      ) : data ? (
        <div className="space-y-2.5">
          <ul aria-label="Hàng đợi đối soát quản trị" className="space-y-2.5">
            {data.items.map((item) => (
              <li
                key={`${item.recordType}:${item.recordId}`}
                className="flex flex-col gap-2 rounded-lg border p-3.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="space-y-1 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">
                      {reconciliationRecordTypeLabels[item.recordType]}
                    </Badge>
                    <span className="font-mono font-semibold text-foreground">
                      #{item.recordId}
                    </span>
                    {item.reviewReason && (
                      <Badge variant="destructive" className="text-[10px]">
                        {paymentReviewReasonLabels[
                          item.reviewReason as keyof typeof paymentReviewReasonLabels
                        ] ?? item.reviewReason}
                      </Badge>
                    )}
                  </div>
                  <p className="text-muted-foreground">
                    {item.paymentId
                      ? `Đơn thanh toán #${item.paymentId}`
                      : 'Chưa gắn đơn thanh toán'}{' '}
                    · {formatVnTime(item.createdAt)}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {item.paymentId && (
                    <Button asChild size="sm" variant="ghost">
                      <Link to={`/payments/${item.paymentId}`}>
                        Xem giao dịch
                      </Link>
                    </Button>
                  )}
                  {item.recordType === 'RECEIPT' && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => openReceiptDialog(item)}
                    >
                      Kiểm tra & Hoàn tiền biên nhận
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>

          {data.totalPages > 1 && (
            <div className="flex items-center justify-between pt-2 text-xs text-muted-foreground">
              <span>
                Trang {data.page + 1} / {data.totalPages}
              </span>
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={data.page <= 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                >
                  Trang trước
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={data.page + 1 >= data.totalPages}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Trang sau
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : null}

      <Dialog
        open={Boolean(inspectingItem)}
        onOpenChange={(open) => {
          if (!open && !submittingRefund) {
            inspectControllerRef.current?.abort()
            setInspectingItem(null)
          }
        }}
      >
        <DialogContent className="max-w-md" closeDisabled={submittingRefund}>
          <div className="space-y-1 border-b pb-3">
            <DialogTitle className="text-lg font-semibold">
              Đối soát biên nhận #{inspectingItem?.recordId}
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Thông tin thực nhận và số tiền đủ điều kiện hoàn được xác định
              trực tiếp bởi máy chủ (GET không giữ chỗ tiền). Không tự động
              chuyển tiền ngân hàng.
            </DialogDescription>
          </div>

          {loadingInspect && !eligibility ? (
            <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              <span>
                Đang tải biên nhận và kiểm tra điều kiện hoàn tiền từ máy chủ...
              </span>
            </div>
          ) : inspectError ? (
            <div className="my-3 space-y-3">
              <Alert variant="destructive" role="alert">
                <AlertCircle className="size-4" aria-hidden="true" />
                <AlertDescription className="text-xs">
                  {inspectError}
                </AlertDescription>
              </Alert>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    inspectingItem &&
                    void loadReceiptAndEligibility(inspectingItem.recordId, {
                      initializeAmount: true,
                    })
                  }
                >
                  Thử lại
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setInspectingItem(null)}
                >
                  Đóng
                </Button>
              </div>
            </div>
          ) : receipt && eligibility ? (
            <form
              onSubmit={(e) => void handleSubmitReceiptRefund(e)}
              className="mt-3 space-y-3"
            >
              <dl className="grid grid-cols-2 gap-1.5 rounded-lg border bg-muted/30 p-3 text-xs">
                <dt className="text-muted-foreground">Phương thức:</dt>
                <dd className="text-right font-medium">
                  {receiptMethodLabels[receipt.method]}
                </dd>
                <dt className="text-muted-foreground">Số tiền thực nhận:</dt>
                <dd className="text-right font-semibold tabular-nums">
                  {formatExactVndCurrency(eligibility.amountVnd)}
                </dd>
                <dt className="text-muted-foreground">Số tiền đã phân bổ:</dt>
                <dd className="text-right tabular-nums">
                  {formatExactVndCurrency(eligibility.allocatedVnd)}
                </dd>
                <dt className="text-muted-foreground">
                  Số tiền đang giữ để hoàn:
                </dt>
                <dd className="text-right text-amber-700 dark:text-amber-400 tabular-nums">
                  {formatExactVndCurrency(eligibility.reservedRefundVnd)}
                </dd>
                <dt className="text-muted-foreground">Số tiền đã hoàn:</dt>
                <dd className="text-right tabular-nums">
                  {formatExactVndCurrency(eligibility.completedRefundVnd)}
                </dd>
                <dt className="font-semibold text-foreground">
                  Số tiền đủ điều kiện hoàn:
                </dt>
                <dd className="text-right font-bold text-primary tabular-nums">
                  {formatExactVndCurrency(eligibility.refundableVnd)}
                </dd>
                <dt className="text-muted-foreground">Thực nhận lúc:</dt>
                <dd className="text-right">
                  {formatVnTime(receipt.receivedAt)}
                </dd>
              </dl>

              {refundSuccess && (
                <Alert role="status">
                  <CheckCircle2
                    className="size-4 text-emerald-600"
                    aria-hidden="true"
                  />
                  <AlertDescription className="space-y-1 text-xs">
                    <p>{refundSuccess.message}</p>
                    <Link
                      to={`/refunds/${refundSuccess.refundId}`}
                      className="font-medium text-primary underline"
                    >
                      Mở chi tiết yêu cầu hoàn tiền #{refundSuccess.refundId}
                    </Link>
                  </AlertDescription>
                </Alert>
              )}

              {reconfirmNotice && (
                <Alert role="status">
                  <ShieldAlert
                    className="size-4 text-amber-600"
                    aria-hidden="true"
                  />
                  <AlertDescription className="text-xs leading-relaxed">
                    {reconfirmNotice}
                  </AlertDescription>
                </Alert>
              )}

              {refundError && (
                <Alert variant="destructive" role="alert">
                  <AlertCircle className="size-4" aria-hidden="true" />
                  <AlertDescription className="text-xs">
                    {refundError}
                  </AlertDescription>
                </Alert>
              )}

              {eligibility.canRefund ? (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="recon-refund-amount">
                      Số tiền yêu cầu hoàn (VND) *
                    </Label>
                    <Input
                      id="recon-refund-amount"
                      inputMode="numeric"
                      value={amountInput}
                      onChange={(e) => {
                        setAmountInput(e.target.value)
                        setRefundError('')
                      }}
                      disabled={submittingRefund}
                      required
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="recon-refund-reason">
                      Lý do hoàn tiền *
                    </Label>
                    <select
                      id="recon-refund-reason"
                      value={reason}
                      onChange={(e) => {
                        setReason(
                          e.target.value as ManualReceiptRefundReason | '',
                        )
                        setRefundError('')
                      }}
                      disabled={submittingRefund}
                      className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                      required
                    >
                      <option value="">-- Chọn lý do hoàn tiền --</option>
                      {MANUAL_RECEIPT_REFUND_REASONS.map((r) => (
                        <option key={r} value={r}>
                          {refundReasonLabels[r]}
                        </option>
                      ))}
                    </select>
                  </div>

                  {reconfirmNotice && (
                    <label className="flex items-start gap-2 text-xs leading-relaxed">
                      <input
                        type="checkbox"
                        checked={reconfirmChecked}
                        onChange={(e) => setReconfirmChecked(e.target.checked)}
                        className="mt-0.5 size-4 rounded border"
                      />
                      <span>
                        Tôi đã kiểm tra lại số tiền đủ điều kiện hoàn mới trên
                        máy chủ và xác nhận gửi lại yêu cầu hoàn tiền.
                      </span>
                    </label>
                  )}

                  <div className="flex justify-end gap-2 border-t pt-3">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={submittingRefund}
                      onClick={() => setInspectingItem(null)}
                    >
                      Đóng
                    </Button>
                    <Button
                      type="submit"
                      size="sm"
                      disabled={
                        submittingRefund ||
                        !reason ||
                        (Boolean(reconfirmNotice) && !reconfirmChecked)
                      }
                    >
                      {submittingRefund
                        ? 'Đang tạo yêu cầu...'
                        : 'Tạo yêu cầu hoàn tiền'}
                    </Button>
                  </div>
                </>
              ) : (
                <div className="space-y-3">
                  <Alert role="status">
                    <ShieldAlert
                      className="size-4 text-amber-600"
                      aria-hidden="true"
                    />
                    <AlertDescription className="text-xs leading-relaxed">
                      <strong>
                        Không đủ điều kiện lập hoàn tiền thủ công:
                      </strong>{' '}
                      {eligibility.blockedReason
                        ? refundEligibilityBlockedLabels[
                            eligibility.blockedReason
                          ]
                        : 'Biên nhận hiện không có số dư đủ điều kiện hoàn.'}
                    </AlertDescription>
                  </Alert>
                  <div className="flex justify-end gap-2 border-t pt-3">
                    <Button asChild size="sm" variant="outline">
                      <Link to="/refunds">Xem danh sách hoàn tiền</Link>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setInspectingItem(null)}
                    >
                      Đóng
                    </Button>
                  </div>
                </div>
              )}
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </Card>
  )
}
