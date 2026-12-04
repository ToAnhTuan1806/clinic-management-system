import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import {
  AlertCircle,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import { useAuth } from '@/auth/context'
import { useSubmission } from '@/auth/use-submission'
import { LoadingState } from '@/components/page-states'
import { PaymentStatusPanel } from '@/components/payment/payment-status-panel'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { useHoldCountdown } from '@/checkout/use-hold-countdown'
import { isPaymentEnabled, paymentGateway } from '@/payment/gateway'
import {
  acknowledgePendingPriceAck,
  canRequestReconciliation,
  formatVndCurrency,
  getPendingPriceAck,
  hasUntrustedReturnParams,
  paymentErrorMessage,
  shouldPollPayment,
  type PaymentOrder,
} from '@/payment/model'
import { usePaymentPolling } from '@/payment/use-payment-polling'

export default function PaymentDetailPage() {
  const { version } = useAuth()
  const { id = '' } = useParams()
  return <PaymentDetailWorkspace key={`${version}:${id}`} paymentId={id} />
}

function PaymentDetailWorkspace({ paymentId }: { paymentId: string }) {
  const { user, version: sessionVersion } = useAuth()
  const location = useLocation()
  const hasReturnParams = hasUntrustedReturnParams(location.search)

  const [payment, setPayment] = useState<PaymentOrder | null>(null)
  const [rev, setRev] = useState(0)
  const [priceAckRev, setPriceAckRev] = useState(0)
  const [loading, setLoading] = useState(isPaymentEnabled)
  const [refreshing, setRefreshing] = useState(false)
  const [verifyingExpiry, setVerifyingExpiry] = useState(false)
  const [verifyingReturn, setVerifyingReturn] = useState(hasReturnParams)
  const [error, setError] = useState('')

  const [reconcileOpen, setReconcileOpen] = useState(false)
  const [reconcileNotice, setReconcileNotice] = useState('')
  const [reconcileError, setReconcileError] = useState('')
  const { pending: reconciling, run: runReconcile } = useSubmission()

  const controllerRef = useRef<AbortController | null>(null)
  const seqRef = useRef(0)

  const fetchPayment = useCallback(
    async ({
      background = false,
      expiryCheck = false,
    }: { background?: boolean; expiryCheck?: boolean } = {}) => {
      if (!isPaymentEnabled) return
      controllerRef.current?.abort()
      const controller = new AbortController()
      controllerRef.current = controller
      const seq = ++seqRef.current

      if (background) setRefreshing(true)
      else setLoading(true)
      if (expiryCheck) setVerifyingExpiry(true)
      setError('')

      try {
        const fresh = await paymentGateway.get(paymentId, controller.signal)
        if (controller.signal.aborted || seq !== seqRef.current) return
        setPayment(fresh)
        setRev((v) => v + 1)
      } catch (err) {
        if (controller.signal.aborted || seq !== seqRef.current) return
        setError(paymentErrorMessage(err))
      } finally {
        if (!controller.signal.aborted && seq === seqRef.current) {
          setLoading(false)
          setRefreshing(false)
          setVerifyingExpiry(false)
          setVerifyingReturn(false)
        }
      }
    },
    [paymentId],
  )

  useEffect(() => {
    if (!isPaymentEnabled) return
    const controller = new AbortController()
    controllerRef.current = controller
    const seq = ++seqRef.current
    void paymentGateway
      .get(paymentId, controller.signal)
      .then((fresh) => {
        if (controller.signal.aborted || seq !== seqRef.current) return
        setPayment(fresh)
        setRev((v) => v + 1)
        setLoading(false)
        setVerifyingReturn(false)
      })
      .catch((err) => {
        if (controller.signal.aborted || seq !== seqRef.current) return
        setError(paymentErrorMessage(err))
        setLoading(false)
        setVerifyingReturn(false)
      })
    return () => controller.abort()
  }, [paymentId])

  const countdown = useHoldCountdown({
    active: Boolean(
      payment &&
      payment.status !== 'PAID' &&
      payment.appointmentStatus === 'AWAITING_PAYMENT' &&
      payment.holdExpiresAt,
    ),
    serverNow: payment?.serverNow ?? null,
    holdExpiresAt: payment?.holdExpiresAt ?? null,
    snapshotKey: `${payment?.id ?? ''}:${payment?.version ?? 0}:${rev}`,
    onExpire: () => {
      void fetchPayment({ background: true, expiryCheck: true })
    },
    onTabVisible: () => {
      if (
        payment &&
        payment.status !== 'PAID' &&
        payment.appointmentStatus === 'AWAITING_PAYMENT'
      ) {
        void fetchPayment({ background: true })
      }
    },
  })

  const pollPayment = useCallback(
    async (signal: AbortSignal) => {
      const fresh = await paymentGateway.get(paymentId, signal)
      if (signal.aborted) return
      setPayment(fresh)
      setError('')
      setRev((v) => v + 1)
    },
    [paymentId],
  )

  usePaymentPolling({
    enabled: Boolean(
      isPaymentEnabled &&
      payment &&
      shouldPollPayment(payment, countdown.expired),
    ),
    operationStatus: payment?.operationStatus,
    pollKey: `${payment?.id ?? ''}:${payment?.operationStatus ?? ''}`,
    onPoll: pollPayment,
  })

  const handleConfirmReconciliation = async () => {
    if (!payment || !canRequestReconciliation(user)) return
    setReconcileError('')
    setReconcileNotice('')

    await runReconcile(async () => {
      try {
        const res = await paymentGateway.requestReconciliation(payment.id, {
          expectedVersion: payment.version,
        })
        setReconcileOpen(false)
        if (res.accepted) {
          // HTTP 202 strictly means reconciliation request was accepted, NEVER mark PAID client-side!
          setReconcileNotice(
            `Yêu cầu đối soát cho giao dịch #${res.paymentId} đã được máy chủ tiếp nhận (HTTP 202). Trạng thái sẽ cập nhật sau khi máy chủ hoàn tất đối soát.`,
          )
        }
        await fetchPayment({ background: true })
      } catch (err) {
        // Never auto-retry mutation on VERSION_CONFLICT or errors.
        setReconcileError(paymentErrorMessage(err))
      }
    })
  }

  if (!isPaymentEnabled) {
    return (
      <Card className="space-y-4 p-6">
        <h1 className="text-xl font-semibold">
          Tính năng thanh toán chưa được kích hoạt
        </h1>
        <Button asChild variant="outline">
          <Link to="/appointments">Quay lại lịch hẹn</Link>
        </Button>
      </Card>
    )
  }

  if (loading && !payment) {
    return <LoadingState demo={paymentGateway.mode === 'mock'} />
  }

  if (!payment) {
    return (
      <div className="space-y-4">
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription>
            {error || 'Không thể tải thông tin giao dịch thanh toán.'}
          </AlertDescription>
        </Alert>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => void fetchPayment({ background: false })}
            className="gap-1.5"
          >
            <RefreshCw className="size-4" aria-hidden="true" />
            Thử lại
          </Button>
          <Button asChild variant="outline">
            <Link to="/payments">Quay lại danh sách thanh toán</Link>
          </Button>
        </div>
      </div>
    )
  }

  const isAdmin = canRequestReconciliation(user)
  const pendingPriceAck =
    priceAckRev >= 0
      ? getPendingPriceAck(sessionVersion, payment.appointmentId)
      : null
  const priceAckRequired = Boolean(
    pendingPriceAck && !pendingPriceAck.acknowledged,
  )

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="-ml-2 mb-1 gap-1 text-muted-foreground"
          >
            <Link to="/payments">
              <ChevronLeft className="size-4" aria-hidden="true" />
              Danh sách thanh toán
            </Link>
          </Button>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Giao dịch #{payment.orderCode}
          </h1>
          <p className="mt-1 text-xs text-muted-foreground">
            Mã thanh toán #{payment.id} · Lịch hẹn #{payment.appointmentId} ·
            Phiên bản v{payment.version}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={refreshing}
            onClick={() => void fetchPayment({ background: true })}
            className="gap-1.5"
          >
            <RefreshCw
              className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            {refreshing ? 'Đang làm mới...' : 'Làm mới trạng thái'}
          </Button>

          {isAdmin && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={reconciling}
              onClick={() => {
                setReconcileError('')
                setReconcileOpen(true)
              }}
              className="gap-1.5"
            >
              <ShieldCheck className="size-4" aria-hidden="true" />
              Yêu cầu đối soát
            </Button>
          )}
        </div>
      </div>

      {error && (
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {reconcileNotice && (
        <Alert role="status">
          <CheckCircle2 className="size-4 text-primary" aria-hidden="true" />
          <AlertDescription className="text-xs leading-relaxed">
            {reconcileNotice}
          </AlertDescription>
        </Alert>
      )}

      {pendingPriceAck && (
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription>
            Giá hoặc tiền đặt cọc của lịch khám #{payment.appointmentId} đã thay
            đổi trên máy chủ so với lúc chọn dịch vụ (Đặt cọc:{' '}
            <strong className="tabular-nums">
              {formatVndCurrency(pendingPriceAck.displayedDepositVnd)} →{' '}
              {formatVndCurrency(payment.amountVnd)}
            </strong>
            ). Vui lòng xác nhận mức phí mới trước khi thanh toán.
          </AlertDescription>
        </Alert>
      )}

      <PaymentStatusPanel
        payment={payment}
        countdown={countdown}
        verifyingExpiry={verifyingExpiry}
        verifyingReturn={verifyingReturn}
        refreshing={refreshing}
        onRefresh={() => void fetchPayment({ background: true })}
        priceAckRequired={priceAckRequired}
        onAcknowledgePrice={() => {
          acknowledgePendingPriceAck(sessionVersion, payment.appointmentId)
          setPriceAckRev((v) => v + 1)
        }}
        isMockGateway={paymentGateway.mode === 'mock'}
      />

      <div className="flex flex-wrap items-center gap-3">
        <Button asChild variant="outline" className="gap-1.5">
          <Link to={`/booking/checkout/${payment.appointmentId}`}>
            Xem trang giữ chỗ lịch hẹn #{payment.appointmentId}
          </Link>
        </Button>
        <Button asChild variant="ghost" className="gap-1.5">
          <Link to="/appointments">
            <CalendarDays className="size-4" aria-hidden="true" />
            Danh sách lịch hẹn
          </Link>
        </Button>
      </div>

      {/* ADMIN Reconciliation Confirmation Dialog (never allows editing amount or manual PAID!) */}
      {isAdmin && (
        <Dialog
          open={reconcileOpen}
          onOpenChange={(open) => {
            if (!reconciling) {
              setReconcileOpen(open)
              if (!open) setReconcileError('')
            }
          }}
        >
          <DialogContent className="max-w-md" closeDisabled={reconciling}>
            <div className="space-y-1 border-b pb-3">
              <DialogTitle className="text-lg font-semibold">
                Xác nhận gửi yêu cầu đối soát
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                Giao dịch #{payment.id} · Mã đơn {payment.orderCode} · Phiên bản
                dữ liệu v{payment.version}
              </DialogDescription>
            </div>

            {reconcileError && (
              <Alert variant="destructive" role="alert" className="my-2">
                <AlertCircle className="size-4" aria-hidden="true" />
                <AlertDescription className="text-xs">
                  {reconcileError}
                </AlertDescription>
              </Alert>
            )}

            <p className="my-3 text-xs leading-relaxed text-muted-foreground">
              Thao tác này chỉ gửi yêu cầu để máy chủ kiểm tra và đối soát lại
              trạng thái giao dịch với cổng thanh toán (
              <code>expectedVersion = {payment.version}</code>). Hệ thống{' '}
              <strong className="text-foreground">
                không đánh dấu đã thanh toán thủ công
              </strong>{' '}
              và không cho phép chỉnh sửa số tiền giao dịch.
            </p>

            <div className="flex items-center justify-end gap-2 border-t pt-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={reconciling}
                onClick={() => setReconcileOpen(false)}
              >
                Hủy
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={reconciling}
                onClick={() => void handleConfirmReconciliation()}
                className="gap-1.5"
              >
                {reconciling ? (
                  <>
                    <Loader2
                      className="size-3.5 animate-spin"
                      aria-hidden="true"
                    />
                    <span>Đang gửi yêu cầu...</span>
                  </>
                ) : (
                  <span>Xác nhận gửi đối soát</span>
                )}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}
