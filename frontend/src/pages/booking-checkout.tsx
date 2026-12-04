import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import {
  AlertCircle,
  CalendarDays,
  CheckCircle2,
  Clock,
  Info,
  RefreshCw,
} from 'lucide-react'
import { useAuth } from '@/auth/context'
import { appointmentStatusLabels } from '@/booking/model'
import { LoadingState } from '@/components/page-states'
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
import {
  formatVnDateFull,
  formatVnTimeRange,
  fromUtcIsoToVnParts,
} from '@/schedule/model'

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
  const priceChangedSinceSelection = Boolean(
    initialSnapshot &&
    navState?.displayedPriceVnd &&
    navState?.displayedDepositVnd &&
    (navState.displayedPriceVnd !== initialSnapshot.priceVnd ||
      navState.displayedDepositVnd !== initialSnapshot.depositVnd),
  )

  const [snapshot, setSnapshot] = useState<CheckoutSnapshot | null>(
    initialSnapshot,
  )
  const [snapshotRev, setSnapshotRev] = useState(0)
  const [loading, setLoading] = useState(!initialSnapshot)
  const [refreshing, setRefreshing] = useState(false)
  const [verifyingExpiry, setVerifyingExpiry] = useState(false)
  const [error, setError] = useState('')
  const controllerRef = useRef<AbortController | null>(null)
  const seqRef = useRef(0)

  const fetchSnapshot = useCallback(
    async ({
      background = false,
      expiryCheck = false,
    }: { background?: boolean; expiryCheck?: boolean } = {}) => {
      if (!isCheckoutEnabled) return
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
      } catch (err) {
        if (controller.signal.aborted || seq !== seqRef.current) return
        setError(checkoutErrorMessage(err))
      } finally {
        if (!controller.signal.aborted && seq === seqRef.current) {
          setLoading(false)
          setRefreshing(false)
          setVerifyingExpiry(false)
        }
      }
    },
    [appointmentId],
  )

  // Always recover via GET on reload (no initialSnapshot); never re-POST!
  useEffect(() => {
    if (!isCheckoutEnabled || initialSnapshot) return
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
      })
    return () => {
      controller.abort()
    }
  }, [appointmentId, initialSnapshot])

  const isAwaitingPayment = snapshot?.status === 'AWAITING_PAYMENT'
  const countdown = useHoldCountdown({
    active: Boolean(isAwaitingPayment && snapshot?.holdExpiresAt),
    serverNow: snapshot?.serverNow ?? null,
    holdExpiresAt: snapshot?.holdExpiresAt ?? null,
    snapshotKey: `${snapshot?.appointmentId ?? ''}:${snapshot?.version ?? 0}:${snapshotRev}`,
    onExpire: () => {
      void fetchSnapshot({ background: true, expiryCheck: true })
    },
    onTabVisible: () => {
      if (isAwaitingPayment) {
        void fetchSnapshot({ background: true })
      }
    },
  })

  if (!isCheckoutEnabled) {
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
            onClick={() => void fetchSnapshot({ background: false })}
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
  const isCancelledOrExpired = snapshot.status === 'CANCELLED'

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
              : isAwaitingPayment
                ? 'Đang giữ chỗ — Chờ thanh toán'
                : isCancelledOrExpired
                  ? 'Phiên giữ chỗ đã hết hạn hoặc đã hủy'
                  : 'Chi tiết phiên đặt lịch'}
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant={
              isZeroDepositPending
                ? 'default'
                : isAwaitingPayment
                  ? 'outline'
                  : 'secondary'
            }
          >
            {appointmentStatusLabels[snapshot.status] || snapshot.status}
          </Badge>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={refreshing}
            onClick={() => void fetchSnapshot({ background: true })}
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

      {/* INT-CO07: Explicit notice when authoritative checkout snapshot differs from previously displayed price */}
      {priceChangedSinceSelection &&
        navState?.displayedPriceVnd &&
        navState?.displayedDepositVnd && (
          <Alert variant="destructive" role="alert">
            <AlertCircle className="size-4" aria-hidden="true" />
            <AlertDescription>
              Giá hoặc tiền đặt cọc đã thay đổi trên máy chủ so với lúc chọn
              dịch vụ (Giá:{' '}
              <strong className="tabular-nums">
                {formatVndCurrency(navState.displayedPriceVnd)} →{' '}
                {formatVndCurrency(snapshot.priceVnd)}
              </strong>
              , Đặt cọc:{' '}
              <strong className="tabular-nums">
                {formatVndCurrency(navState.displayedDepositVnd)} →{' '}
                {formatVndCurrency(snapshot.depositVnd)}
              </strong>
              ). Hệ thống không tự xác nhận thanh toán; vui lòng kiểm tra lại
              mức phí mới hoặc hủy phiên giữ chỗ nếu không đồng ý.
            </AlertDescription>
          </Alert>
        )}

      {/* Zero-deposit PENDING confirmation (FE-CO09) */}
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

      {/* Positive-deposit AWAITING_PAYMENT hold panel (FE-CO10, FE-CO11, FE-CO13) */}
      {isAwaitingPayment && (
        <Card
          className={`p-5 ${
            countdown.expired
              ? 'border-destructive/50 bg-destructive/5'
              : countdown.warning
                ? 'border-amber-500/50 bg-amber-500/5'
                : 'border-primary/40 bg-primary/5'
          }`}
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <Clock className="size-4" aria-hidden="true" />
                <span>
                  {countdown.expired
                    ? verifyingExpiry
                      ? 'Đang xác minh trạng thái giữ chỗ từ máy chủ...'
                      : 'Thời gian giữ chỗ trên bộ đếm đã kết thúc'
                    : 'Thời gian giữ chỗ còn lại'}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                {countdown.expired
                  ? 'Hệ thống đang chờ máy chủ xác nhận trạng thái mới nhất. Vui lòng làm mới hoặc chọn lại khung giờ nếu giữ chỗ đã hết hạn.'
                  : 'Khung giờ đang được tạm giữ cho bạn. Không làm mới thời gian giữ chỗ khi tải lại trang.'}
              </p>
            </div>
            <div
              role="timer"
              aria-live="polite"
              aria-label="Thời gian giữ chỗ còn lại"
              className="rounded-xl border bg-background px-4 py-2 text-center font-mono text-2xl font-bold tabular-nums"
            >
              {countdown.formatted}
            </div>
          </div>

          <div className="mt-4 flex items-start gap-2.5 rounded-lg border bg-background/80 p-3 text-xs leading-relaxed text-muted-foreground">
            <Info
              className="mt-0.5 size-4 shrink-0 text-primary"
              aria-hidden="true"
            />
            <p>
              <strong>Hướng dẫn thanh toán (S4-05):</strong> Cổng thanh toán QR
              sẽ được tích hợp ở giai đoạn tiếp theo. Ở giai đoạn hiện tại, lịch
              khám giữ nguyên trạng thái <strong>Chờ thanh toán</strong> và hệ
              thống không tự xác nhận thanh toán khi chưa có phản hồi từ máy
              chủ.
            </p>
          </div>
        </Card>
      )}

      {/* Expired / Cancelled Hold notice (FE-CO13) */}
      {isCancelledOrExpired && (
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
        <Button asChild variant={isCancelledOrExpired ? 'default' : 'ghost'}>
          <Link to="/booking">
            {isCancelledOrExpired ? 'Chọn lại khung giờ' : 'Đặt thêm lịch khám'}
          </Link>
        </Button>
      </div>
    </div>
  )
}
