import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import {
  AlertCircle,
  CalendarDays,
  CheckCircle2,
  CreditCard,
  RefreshCw,
} from 'lucide-react'
import { useAuth } from '@/auth/context'
import { appointmentStatusLabels } from '@/booking/model'
import { LoadingState } from '@/components/page-states'
import { PaymentStatusPanel } from '@/components/payment/payment-status-panel'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { checkoutGateway, isCheckoutEnabled } from '@/checkout/gateway'
import {
  checkoutErrorMessage,
  checkoutRemainingVnd,
  formatVndCurrency,
  hasDeposit,
  type CheckoutSnapshot,
} from '@/checkout/model'
import { useHoldCountdown } from '@/checkout/use-hold-countdown'
import { canReadExistingCheckout, isFinanceEnabled } from '@/finance/model'
import { isPaymentEnabled, paymentGateway } from '@/payment/gateway'
import {
  acknowledgePendingPriceAck,
  getPendingPriceAck,
  hasUntrustedReturnParams,
  paymentErrorMessage,
  recordPendingPriceAck,
  shouldPollPayment,
  type PaymentOrder,
} from '@/payment/model'
import { usePaymentPolling } from '@/payment/use-payment-polling'
import {
  formatVnDateFull,
  formatVnTimeRange,
  fromUtcIsoToVnParts,
} from '@/schedule/model'

const canReadCheckout = canReadExistingCheckout(
  isCheckoutEnabled,
  isPaymentEnabled,
  isFinanceEnabled,
)

export default function BookingCheckoutPage() {
  const { version } = useAuth()
  const { appointmentId = '' } = useParams()
  return (
    <BookingCheckoutWorkspace
      key={`${version}:${appointmentId}`}
      appointmentId={appointmentId}
    />
  )
}

function BookingCheckoutWorkspace({
  appointmentId,
}: {
  appointmentId: string
}) {
  const { version: sessionVersion } = useAuth()
  const location = useLocation()
  const navState = location.state as {
    snapshot?: CheckoutSnapshot
    replayed?: boolean
    displayedPriceVnd?: string
    displayedDepositVnd?: string
  } | null
  const initialSnapshot =
    navState?.snapshot?.appointmentId === appointmentId
      ? navState.snapshot
      : null
  if (
    initialSnapshot &&
    navState?.displayedPriceVnd &&
    navState?.displayedDepositVnd
  ) {
    recordPendingPriceAck(sessionVersion, appointmentId, {
      displayedPriceVnd: navState.displayedPriceVnd,
      displayedDepositVnd: navState.displayedDepositVnd,
      snapshotPriceVnd: initialSnapshot.priceVnd,
      snapshotDepositVnd: initialSnapshot.depositVnd,
    })
  }
  const storedPriceAck = getPendingPriceAck(sessionVersion, appointmentId)
  const priceChangedSinceSelection = Boolean(storedPriceAck)
  const hasReturnParams = hasUntrustedReturnParams(location.search)

  const [snapshot, setSnapshot] = useState<CheckoutSnapshot | null>(
    initialSnapshot,
  )
  const [snapshotRev, setSnapshotRev] = useState(0)
  const [payment, setPayment] = useState<PaymentOrder | null>(null)
  const [paymentError, setPaymentError] = useState('')
  const [priceAcknowledged, setPriceAcknowledged] = useState(
    !storedPriceAck || storedPriceAck.acknowledged,
  )
  const [loading, setLoading] = useState(!initialSnapshot)
  const [refreshing, setRefreshing] = useState(false)
  const [verifyingExpiry, setVerifyingExpiry] = useState(false)
  const [verifyingReturn, setVerifyingReturn] = useState(hasReturnParams)
  const [error, setError] = useState('')

  const controllerRef = useRef<AbortController | null>(null)
  const seqRef = useRef(0)

  const fetchAll = useCallback(
    async ({
      background = false,
      expiryCheck = false,
      knownPaymentId,
    }: {
      background?: boolean
      expiryCheck?: boolean
      knownPaymentId?: string
    } = {}) => {
      if (!canReadCheckout) return
      controllerRef.current?.abort()
      const controller = new AbortController()
      controllerRef.current = controller
      const seq = ++seqRef.current

      if (background) setRefreshing(true)
      else setLoading(true)
      if (expiryCheck) setVerifyingExpiry(true)
      setError('')

      try {
        const fresh = await checkoutGateway.get(
          appointmentId,
          controller.signal,
        )
        if (controller.signal.aborted || seq !== seqRef.current) return
        setSnapshot(fresh)
        setSnapshotRev((v) => v + 1)

        if (isPaymentEnabled && hasDeposit(fresh.depositVnd)) {
          setPaymentError('')
          try {
            const freshPayment = knownPaymentId
              ? await paymentGateway.get(knownPaymentId, controller.signal)
              : await paymentGateway.getByAppointment(
                  appointmentId,
                  controller.signal,
                )
            if (controller.signal.aborted || seq !== seqRef.current) return
            setPayment(freshPayment)
            setSnapshotRev((v) => v + 1)
          } catch (payErr) {
            if (controller.signal.aborted || seq !== seqRef.current) return
            setPaymentError(paymentErrorMessage(payErr))
          }
        }
      } catch (err) {
        if (controller.signal.aborted || seq !== seqRef.current) return
        setError(checkoutErrorMessage(err))
      } finally {
        if (!controller.signal.aborted && seq === seqRef.current) {
          setLoading(false)
          setRefreshing(false)
          setVerifyingExpiry(false)
          setVerifyingReturn(false)
        }
      }
    },
    [appointmentId],
  )

  // Always recover checkout snapshot via GET on reload or return URL (never re-POST!)
  useEffect(() => {
    if (!canReadCheckout) return
    if (initialSnapshot && !hasReturnParams) return
    const controller = new AbortController()
    controllerRef.current = controller
    const seq = ++seqRef.current
    void checkoutGateway
      .get(appointmentId, controller.signal)
      .then((fresh) => {
        if (controller.signal.aborted || seq !== seqRef.current) return
        setSnapshot(fresh)
        setSnapshotRev((v) => v + 1)
        setLoading(false)
      })
      .catch((err) => {
        if (controller.signal.aborted || seq !== seqRef.current) return
        setError(checkoutErrorMessage(err))
        setLoading(false)
        setVerifyingReturn(false)
      })
    return () => {
      controller.abort()
    }
  }, [appointmentId, initialSnapshot, hasReturnParams])

  // Load atomic backend-created PaymentOrder for positive-deposit checkouts (GET only; never creates orders!)
  const needsPayment = Boolean(
    canReadCheckout &&
    isPaymentEnabled &&
    snapshot &&
    hasDeposit(snapshot.depositVnd),
  )
  const paymentLoading = needsPayment && !payment && !paymentError

  useEffect(() => {
    if (!needsPayment) return
    const controller = new AbortController()
    void paymentGateway
      .getByAppointment(appointmentId, controller.signal)
      .then((order) => {
        if (controller.signal.aborted) return
        setPayment(order)
        setPaymentError('')
        setSnapshotRev((v) => v + 1)
        setVerifyingReturn(false)
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        setPaymentError(paymentErrorMessage(err))
        setVerifyingReturn(false)
      })
    return () => {
      controller.abort()
    }
  }, [appointmentId, needsPayment])

  const effectiveStatus = payment?.appointmentStatus ?? snapshot?.status
  const effectiveServerNow = payment?.serverNow ?? snapshot?.serverNow ?? null
  const effectiveHoldExpiresAt =
    payment?.holdExpiresAt ?? snapshot?.holdExpiresAt ?? null
  const isAwaitingPayment = effectiveStatus === 'AWAITING_PAYMENT'

  const countdown = useHoldCountdown({
    active: Boolean(
      isAwaitingPayment && effectiveHoldExpiresAt && payment?.status !== 'PAID',
    ),
    serverNow: effectiveServerNow,
    holdExpiresAt: effectiveHoldExpiresAt,
    snapshotKey: `${snapshot?.appointmentId ?? ''}:${payment?.id ?? ''}:${payment?.version ?? snapshot?.version ?? 0}:${snapshotRev}`,
    onExpire: () => {
      void fetchAll({
        background: true,
        expiryCheck: true,
        knownPaymentId: payment?.id,
      })
    },
    onTabVisible: () => {
      if (isAwaitingPayment && payment?.status !== 'PAID') {
        void fetchAll({ background: true, knownPaymentId: payment?.id })
      }
    },
  })

  // Non-overlapping GET /payments/{id} polling with backoff & visibility awareness
  const activePaymentId = payment?.id ?? ''
  const pollPayment = useCallback(
    async (signal: AbortSignal) => {
      if (!activePaymentId) return
      const freshPayment = await paymentGateway.get(activePaymentId, signal)
      if (signal.aborted) return
      setPayment(freshPayment)
      setPaymentError('')
      setSnapshotRev((v) => v + 1)
      setSnapshot((prev) =>
        prev && freshPayment.appointmentStatus !== prev.status
          ? {
              ...prev,
              status: freshPayment.appointmentStatus,
              holdExpiresAt: freshPayment.holdExpiresAt,
              serverNow: freshPayment.serverNow,
            }
          : prev,
      )
    },
    [activePaymentId],
  )

  usePaymentPolling({
    enabled: Boolean(
      needsPayment &&
      payment?.id &&
      shouldPollPayment(payment, countdown.expired),
    ),
    operationStatus: payment?.operationStatus,
    pollKey: `${payment?.id ?? ''}:${payment?.operationStatus ?? ''}`,
    onPoll: pollPayment,
  })

  if (!canReadCheckout) {
    return (
      <Card className="space-y-4 p-6">
        <h1 className="text-xl font-semibold">
          Quy trình giữ chỗ đặt cọc chưa được kích hoạt
        </h1>
        <p className="text-sm text-muted-foreground">
          Hệ thống đang sử dụng quy trình đặt lịch tiêu chuẩn. Bạn có thể quay
          lại trang đặt lịch hoặc xem danh sách lịch hẹn.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button asChild>
            <Link to="/booking">Quay lại đặt lịch</Link>
          </Button>
          <Button asChild variant="outline">
            <Link to="/appointments">Xem lịch hẹn</Link>
          </Button>
        </div>
      </Card>
    )
  }

  if (loading && !snapshot) {
    return <LoadingState demo={checkoutGateway.mode === 'mock'} />
  }

  if (!snapshot) {
    return (
      <div className="space-y-4">
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription>
            {error || 'Không thể tải thông tin phiên giữ chỗ.'}
          </AlertDescription>
        </Alert>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => void fetchAll({ background: false })}
            className="gap-1.5"
          >
            <RefreshCw className="size-4" aria-hidden="true" />
            Thử lại
          </Button>
          <Button asChild>
            <Link to="/booking">Chọn lại khung giờ</Link>
          </Button>
        </div>
      </div>
    )
  }

  const vnDate = fromUtcIsoToVnParts(snapshot.startAt).date
  const remainingVnd = checkoutRemainingVnd(snapshot)
  const isZeroDepositPending =
    snapshot.status === 'PENDING' && !hasDeposit(snapshot.depositVnd)
  const isPaid = payment?.status === 'PAID'
  const isCancelledOrExpired = effectiveStatus === 'CANCELLED' && !isPaid

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="mb-1 text-xs font-medium text-muted-foreground">
            PHIÊN ĐẶT LỊCH #{snapshot.appointmentId}
          </p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            {isZeroDepositPending
              ? 'Đặt lịch thành công'
              : isPaid
                ? 'Đã thanh toán tiền đặt cọc'
                : isAwaitingPayment
                  ? 'Đang giữ chỗ — Thanh toán đặt cọc'
                  : isCancelledOrExpired
                    ? 'Phiên giữ chỗ đã hết hạn hoặc đã hủy'
                    : 'Chi tiết phiên đặt lịch'}
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant={
              isZeroDepositPending || isPaid
                ? 'default'
                : isAwaitingPayment
                  ? 'outline'
                  : 'secondary'
            }
          >
            {appointmentStatusLabels[effectiveStatus ?? snapshot.status] ||
              effectiveStatus ||
              snapshot.status}
          </Badge>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={refreshing}
            onClick={() =>
              void fetchAll({ background: true, knownPaymentId: payment?.id })
            }
            className="gap-1.5"
          >
            <RefreshCw
              className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            {refreshing ? 'Đang làm mới...' : 'Làm mới trạng thái'}
          </Button>
        </div>
      </div>

      {error && (
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {/* Explicit price-change alert before showing payment instructions */}
      {priceChangedSinceSelection && storedPriceAck && (
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription>
            Giá hoặc tiền đặt cọc đã thay đổi trên máy chủ so với lúc chọn dịch
            vụ (Giá:{' '}
            <strong className="tabular-nums">
              {formatVndCurrency(storedPriceAck.displayedPriceVnd)} →{' '}
              {formatVndCurrency(snapshot.priceVnd)}
            </strong>
            , Đặt cọc:{' '}
            <strong className="tabular-nums">
              {formatVndCurrency(storedPriceAck.displayedDepositVnd)} →{' '}
              {formatVndCurrency(snapshot.depositVnd)}
            </strong>
            ). Hệ thống không tự xác nhận thanh toán; vui lòng kiểm tra lại mức
            phí mới hoặc hủy phiên giữ chỗ nếu không đồng ý.
          </AlertDescription>
        </Alert>
      )}

      {/* Zero-deposit PENDING confirmation (FE-PAY04) */}
      {isZeroDepositPending && (
        <Alert role="status">
          <CheckCircle2
            className="size-4 text-emerald-600"
            aria-hidden="true"
          />
          <AlertDescription>
            Yêu cầu đặt lịch đã được ghi nhận ở trạng thái{' '}
            <strong>Chờ xác nhận</strong> (không yêu cầu đặt cọc). Lễ tân sẽ xác
            nhận lịch khám của bạn.
          </AlertDescription>
        </Alert>
      )}

      {/* Positive-deposit QR Payment Section (FE-PAY05–FE-PAY14) */}
      {hasDeposit(snapshot.depositVnd) && !isPaymentEnabled && (
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription>
            Chức năng thanh toán đặt cọc trực tuyến chưa được kích hoạt trên môi
            trường này. Vui lòng liên hệ lễ tân để được hỗ trợ hoàn tất lịch
            khám.
          </AlertDescription>
        </Alert>
      )}

      {needsPayment && (
        <div className="space-y-4">
          {paymentLoading && !payment && (
            <LoadingState demo={paymentGateway.mode === 'mock'} />
          )}

          {paymentError && (
            <Alert variant="destructive" role="alert">
              <AlertCircle className="size-4" aria-hidden="true" />
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>{paymentError}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={refreshing}
                  onClick={() =>
                    void fetchAll({
                      background: true,
                      knownPaymentId: payment?.id,
                    })
                  }
                >
                  Thử lại
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {payment && (
            <PaymentStatusPanel
              payment={payment}
              countdown={countdown}
              verifyingExpiry={verifyingExpiry}
              verifyingReturn={verifyingReturn}
              refreshing={refreshing}
              onRefresh={() =>
                void fetchAll({
                  background: true,
                  knownPaymentId: payment.id,
                })
              }
              priceAckRequired={
                priceChangedSinceSelection && !priceAcknowledged
              }
              onAcknowledgePrice={() => {
                acknowledgePendingPriceAck(sessionVersion, appointmentId)
                setPriceAcknowledged(true)
              }}
              showDetailLink
              isMockGateway={paymentGateway.mode === 'mock'}
            />
          )}
        </div>
      )}

      {/* Fallback Expired / Cancelled Hold notice when no payment object is loaded */}
      {isCancelledOrExpired && !payment && (
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription className="space-y-2">
            <p>
              Phiên giữ chỗ thanh toán đã hết hạn hoặc lịch khám đã bị hủy.
              Khung giờ cũ không thể khôi phục; vui lòng chọn lại khung giờ khám
              mới.
            </p>
            <Button asChild size="sm" variant="outline">
              <Link to="/booking">Chọn lại khung giờ</Link>
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {/* Authoritative Service & Price Snapshot */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Card className="space-y-3 p-5 lg:col-span-7">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            Thông tin dịch vụ & lịch khám
          </h2>
          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted-foreground">Dịch vụ khám</dt>
              <dd className="mt-0.5 font-medium">
                {snapshot.serviceName} ({snapshot.serviceCode})
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Thời lượng</dt>
              <dd className="mt-0.5 font-medium tabular-nums">
                {snapshot.slotMinutes} phút
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Ngày khám</dt>
              <dd className="mt-0.5 font-medium">{formatVnDateFull(vnDate)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Khung giờ</dt>
              <dd className="mt-0.5 font-medium tabular-nums">
                {formatVnTimeRange(snapshot.startAt, snapshot.endAt)}
              </dd>
            </div>
          </dl>
        </Card>

        <Card className="space-y-3 p-5 lg:col-span-5">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            Chi tiết chi phí (Snapshot)
          </h2>
          <dl className="space-y-2 text-sm">
            <div className="flex items-center justify-between gap-2">
              <dt className="text-muted-foreground">Giá dịch vụ</dt>
              <dd className="font-medium tabular-nums">
                {formatVndCurrency(snapshot.priceVnd)}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-muted-foreground">Tiền đặt cọc</dt>
              <dd className="font-semibold text-primary tabular-nums">
                {formatVndCurrency(snapshot.depositVnd)}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 border-t pt-2">
              <dt className="font-medium">Còn lại tại phòng khám</dt>
              <dd className="font-semibold tabular-nums">
                {formatVndCurrency(remainingVnd)}
              </dd>
            </div>
          </dl>
        </Card>
      </div>

      {/* Navigation Actions */}
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild variant="outline" className="gap-1.5">
          <Link to="/appointments">
            <CalendarDays className="size-4" aria-hidden="true" />
            Xem danh sách lịch hẹn
          </Link>
        </Button>
        {isPaymentEnabled && (
          <Button asChild variant="outline" className="gap-1.5">
            <Link to="/payments">
              <CreditCard className="size-4" aria-hidden="true" />
              Lịch sử thanh toán
            </Link>
          </Button>
        )}
        <Button asChild variant={isCancelledOrExpired ? 'default' : 'ghost'}>
          <Link to="/booking">
            {isCancelledOrExpired ? 'Chọn lại khung giờ' : 'Đặt thêm lịch khám'}
          </Link>
        </Button>
      </div>
    </div>
  )
}
