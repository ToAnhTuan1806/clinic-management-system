import { Link } from 'react-router'
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Info,
  Loader2,
  QrCode,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react'
import { appointmentStatusLabels } from '@/booking/model'
import type { HoldCountdownState } from '@/checkout/use-hold-countdown'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  formatExactVndCurrency,
  formatVndCurrency,
  isAllowedPayosCheckoutUrl,
  paymentOperationStatusLabels,
  paymentProviderLabels,
  paymentReviewReasonLabels,
  paymentStatusLabels,
  paymentVarianceVnd,
  shouldDisplayPaymentQr,
  type PaymentOrder,
} from '@/payment/model'
import { formatVnDateFull, fromUtcIsoToVnParts } from '@/schedule/model'
import { LocalQrCode } from './local-qr-code'

interface PaymentStatusPanelProps {
  payment: PaymentOrder
  countdown: HoldCountdownState
  verifyingExpiry?: boolean
  verifyingReturn?: boolean
  refreshing?: boolean
  onRefresh?: () => void
  /** Blocks QR visibility until the user explicitly acknowledges a server-side price change. */
  priceAckRequired?: boolean
  onAcknowledgePrice?: () => void
  /** Show link to open full payment detail page (used on Checkout page). */
  showDetailLink?: boolean
  /** Show DEV-only mock indicator badge when gateway is running in mock mode. */
  isMockGateway?: boolean
}

function formatVnInstant(iso: string | null): string {
  if (!iso) return '—'
  const parts = fromUtcIsoToVnParts(iso)
  return `${parts.time} · ${formatVnDateFull(parts.date)}`
}

export function PaymentStatusPanel({
  payment,
  countdown,
  verifyingExpiry = false,
  verifyingReturn = false,
  refreshing = false,
  onRefresh,
  priceAckRequired = false,
  onAcknowledgePrice,
  showDetailLink = false,
  isMockGateway = false,
}: PaymentStatusPanelProps) {
  const isPaid = payment.status === 'PAID'
  const isCancelled = payment.appointmentStatus === 'CANCELLED'
  const isAwaiting = payment.appointmentStatus === 'AWAITING_PAYMENT'
  const isPreparing =
    payment.status === 'PENDING' &&
    !isCancelled &&
    (payment.operationStatus === 'NEW' ||
      payment.operationStatus === 'IN_FLIGHT')
  const isUnknown =
    payment.status === 'PENDING' &&
    !isCancelled &&
    payment.operationStatus === 'UNKNOWN'
  const isFailed =
    payment.status === 'PENDING' &&
    !isCancelled &&
    payment.operationStatus === 'FAILED'
  const hasReview = payment.reviewReason !== null
  const qrEligible = shouldDisplayPaymentQr(payment, countdown.expired)
  const canShowQr = qrEligible && !priceAckRequired
  const isNullableQrRecovered =
    payment.status === 'PENDING' &&
    payment.operationStatus === 'READY' &&
    isAwaiting &&
    !countdown.expired &&
    !hasReview &&
    !payment.qrCode
  const allowedPayosUrl =
    (canShowQr || (isNullableQrRecovered && !priceAckRequired)) &&
    payment.provider === 'PAYOS' &&
    isAllowedPayosCheckoutUrl(payment.checkoutUrl)
      ? payment.checkoutUrl
      : null
  const variance = paymentVarianceVnd(payment)
  const isMockProvider = payment.provider === 'MOCK'

  return (
    <div className="space-y-4">
      {/* Untrusted return URL verification banner (FE-PAY14) */}
      {verifyingReturn && (
        <Alert role="status">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          <AlertDescription>
            Đang xác minh trạng thái thanh toán từ máy chủ. Hệ thống không xác
            nhận kết quả chỉ dựa trên đường dẫn chuyển hướng.
          </AlertDescription>
        </Alert>
      )}

      {/* Verified PAID state (FE-PAY12) */}
      {isPaid && (
        <Alert
          role="status"
          className="border-emerald-500/40 bg-emerald-500/10 text-emerald-950 dark:text-emerald-100"
        >
          <CheckCircle2
            className="size-4 text-emerald-600 dark:text-emerald-400"
            aria-hidden="true"
          />
          <AlertDescription className="space-y-1">
            <p className="font-semibold">Đã thanh toán tiền đặt cọc</p>
            <p className="text-xs leading-relaxed">
              {payment.appointmentStatus === 'PENDING'
                ? 'Lịch khám đang chờ lễ tân xác nhận. Thanh toán đặt cọc đã hoàn tất nhưng chưa đồng nghĩa lịch khám đã được xác nhận.'
                : `Trạng thái lịch khám hiện tại: ${appointmentStatusLabels[payment.appointmentStatus] || payment.appointmentStatus}.`}
            </p>
          </AlertDescription>
        </Alert>
      )}

      {/* Review / Discrepancy warning — works for both PENDING (late/short) and PAID (overpayment/review) */}
      {hasReview && payment.reviewReason && (
        <Alert
          variant={isPaid ? 'default' : 'destructive'}
          role="alert"
          className={
            isPaid
              ? 'border-amber-500/50 bg-amber-500/10 text-amber-950 dark:text-amber-100'
              : undefined
          }
        >
          <ShieldAlert className="size-4" aria-hidden="true" />
          <AlertDescription className="space-y-1.5 text-xs leading-relaxed">
            <p className="font-semibold">
              Cần đối soát giao dịch:{' '}
              {paymentReviewReasonLabels[payment.reviewReason]}
            </p>
            {payment.reviewReason === 'LATE_PAYMENT' ? (
              <p>
                Giao dịch phát sinh sau khi thời gian giữ chỗ đã kết thúc và
                đang được bộ phận quản trị đối soát. Lịch khám cũ không được
                khôi phục tự động và hệ thống không tự xác nhận hoàn tiền tại
                bước này.
              </p>
            ) : isPaid ? (
              <p>
                Tiền đặt cọc đã được ghi nhận, tuy nhiên phát sinh chênh lệch
                hoặc tín hiệu cần đối soát riêng (đã nhận{' '}
                <strong className="tabular-nums">
                  {formatExactVndCurrency(payment.receivedVnd)}
                </strong>{' '}
                so với mức cọc{' '}
                <strong className="tabular-nums">
                  {formatVndCurrency(payment.amountVnd)}
                </strong>
                {BigInt(variance.excessVnd) > 0n
                  ? `, dư ${formatExactVndCurrency(variance.excessVnd)}`
                  : ''}
                ). Quản trị viên sẽ đối soát giao dịch này.
              </p>
            ) : (
              <p>
                Hệ thống chưa xác nhận thanh toán thành công dù đã có số tiền
                nhận trên máy chủ (đã nhận{' '}
                <strong className="tabular-nums">
                  {formatExactVndCurrency(payment.receivedVnd)}
                </strong>{' '}
                / yêu cầu{' '}
                <strong className="tabular-nums">
                  {formatVndCurrency(payment.amountVnd)}
                </strong>
                ). Vui lòng không chuyển khoản lặp lại và liên hệ phòng khám để
                đối soát.
              </p>
            )}
          </AlertDescription>
        </Alert>
      )}

      {/* Server-anchored Countdown when PENDING & AWAITING_PAYMENT */}
      {!isPaid && isAwaiting && payment.holdExpiresAt && (
        <Card
          className={`p-4 sm:p-5 ${
            countdown.expired
              ? 'border-destructive/50 bg-destructive/5'
              : countdown.warning
                ? 'border-amber-500/50 bg-amber-500/5'
                : 'border-primary/40 bg-primary/5'
          }`}
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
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
                  ? 'Mã QR đã được ẩn để tránh chuyển khoản muộn. Đang chờ máy chủ xác nhận trạng thái cuối cùng.'
                  : 'Thời gian giữ chỗ đồng bộ từ máy chủ và không bị gia hạn khi tải lại trang.'}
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
        </Card>
      )}

      {/* Expired / Cancelled appointment banner (FE-PAY13) */}
      {!isPaid && isCancelled && (
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription className="space-y-2">
            <p>
              Phiên giữ chỗ thanh toán đã hết hạn hoặc lịch khám đã bị hủy. Mã
              QR đã bị vô hiệu hóa; khung giờ cũ không thể khôi phục.
            </p>
            <Button asChild size="sm" variant="outline">
              <Link to="/booking">Chọn lại khung giờ</Link>
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {/* Provider preparation states: NEW / IN_FLIGHT (FE-PAY06) */}
      {isPreparing && (
        <Card className="space-y-3 p-5" role="status" aria-live="polite">
          <div className="flex items-center gap-2.5 text-sm font-semibold">
            <Loader2
              className="size-4 animate-spin text-primary"
              aria-hidden="true"
            />
            <span>Đang tạo yêu cầu thanh toán</span>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Hệ thống đang khởi tạo mã thanh toán từ máy chủ (
            {paymentOperationStatusLabels[payment.operationStatus]}). Trang sẽ
            tự động cập nhật mà không cần tạo lại lịch khám.
          </p>
        </Card>
      )}

      {/* UNKNOWN provider status (FE-PAY06) */}
      {isUnknown && (
        <Alert role="status">
          <AlertTriangle className="size-4 text-amber-600" aria-hidden="true" />
          <AlertDescription className="space-y-1 text-xs leading-relaxed">
            <p className="font-semibold">Đang xác minh trạng thái thanh toán</p>
            <p>
              Hệ thống đang chờ phản hồi đồng bộ từ cổng thanh toán. Không tạo
              lại đơn thanh toán mới; vui lòng chờ cập nhật hoặc bấm Làm mới
              trạng thái.
            </p>
          </AlertDescription>
        </Alert>
      )}

      {/* FAILED provider creation (FE-PAY06) */}
      {isFailed && (
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription className="space-y-2 text-xs leading-relaxed">
            <p className="font-semibold">
              Không thể khởi tạo mã QR từ cổng thanh toán
            </p>
            <p>
              Cổng thanh toán tạm thời gián đoạn. Hệ thống không tự tạo lại đơn
              đặt lịch; bạn có thể làm mới trạng thái hoặc liên hệ lễ tân phòng
              khám để được hỗ trợ.
            </p>
            {onRefresh && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={refreshing}
                onClick={onRefresh}
                className="gap-1.5"
              >
                <RefreshCw
                  className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                Làm mới trạng thái
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}

      {/* Price change explicit acknowledgment gate before revealing QR or checkout link */}
      {(qrEligible || isNullableQrRecovered) && priceAckRequired && (
        <Card className="space-y-3 border-amber-500/50 bg-amber-500/5 p-5">
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 size-4 shrink-0 text-amber-600"
              aria-hidden="true"
            />
            <div className="space-y-1 text-xs leading-relaxed">
              <p className="text-sm font-semibold text-foreground">
                Xác nhận mức tiền đặt cọc mới trước khi thanh toán
              </p>
              <p className="text-muted-foreground">
                Số tiền đặt cọc xác nhận từ máy chủ là{' '}
                <strong className="text-foreground tabular-nums">
                  {formatVndCurrency(payment.amountVnd)}
                </strong>
                . Vui lòng xác nhận bạn đã xem mức phí cập nhật trước khi hiển
                thị mã QR thanh toán.
              </p>
            </div>
          </div>
          {onAcknowledgePrice && (
            <Button
              type="button"
              size="sm"
              onClick={onAcknowledgePrice}
              className="gap-1.5"
            >
              <QrCode className="size-4" aria-hidden="true" />
              Tôi đã kiểm tra mức phí mới — Hiển thị mã thanh toán
            </Button>
          )}
        </Card>
      )}

      {/* Recovered READY payment where provider lookup returned qrCode=null (never fabricate QR or report PAID) */}
      {isNullableQrRecovered && !priceAckRequired && (
        <Alert role="status">
          <Info className="size-4" aria-hidden="true" />
          <AlertDescription className="space-y-2 text-xs leading-relaxed">
            <p className="font-semibold">
              Không có mã QR khả dụng cho phiên thanh toán đã khôi phục
            </p>
            <p>
              Đơn thanh toán <strong>#{payment.orderCode}</strong> đang chờ xác
              nhận thanh toán ({formatVndCurrency(payment.amountVnd)}) nhưng
              cổng thanh toán không trả về dữ liệu mã QR để hiển thị lại. Hệ
              thống không tự tạo mã QR thay thế và chưa xác nhận đã thanh toán;
              bạn có thể làm mới trạng thái hoặc liên hệ lễ tân để được hỗ trợ.
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {allowedPayosUrl && (
                <Button asChild variant="outline" size="sm" className="gap-1.5">
                  <a
                    href={allowedPayosUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <span>Mở trang thanh toán payOS</span>
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                  </a>
                </Button>
              )}
              {onRefresh && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={refreshing}
                  onClick={onRefresh}
                  className="gap-1.5"
                >
                  <RefreshCw
                    className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  Làm mới trạng thái
                </Button>
              )}
            </div>
          </AlertDescription>
        </Alert>
      )}

      {/* Active QR Payment Panel (FE-PAY07, FE-PAY08) */}
      {canShowQr && payment.qrCode && (
        <Card className="p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b pb-3">
            <div className="flex items-center gap-2">
              <QrCode className="size-4 text-primary" aria-hidden="true" />
              <h2 className="text-sm font-semibold">
                {isMockProvider
                  ? 'Thanh toán mô phỏng (Không chuyển tiền thật)'
                  : 'Quét mã VietQR để thanh toán đặt cọc'}
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant={isMockProvider ? 'secondary' : 'outline'}>
                {paymentProviderLabels[payment.provider]}
              </Badge>
              {isMockGateway && (
                <Badge variant="outline" className="text-[11px]">
                  DEMO · PAYMENT MOCK
                </Badge>
              )}
            </div>
          </div>

          {isMockProvider && (
            <Alert role="note" className="mb-4">
              <Info className="size-4" aria-hidden="true" />
              <AlertDescription className="text-xs leading-relaxed">
                <strong>Thanh toán mô phỏng:</strong> Đây là mã mô phỏng cho môi
                trường kiểm thử, không phải mã QR chuyển khoản ngân hàng thật và
                không yêu cầu người dùng chuyển tiền thật. Trạng thái chỉ chuyển
                sang đã thanh toán khi máy chủ xác nhận.
              </AlertDescription>
            </Alert>
          )}

          <div className="grid grid-cols-1 items-center gap-6 sm:grid-cols-12">
            <div className="flex flex-col items-center justify-center gap-2 sm:col-span-5">
              <LocalQrCode
                payload={payment.qrCode}
                label={
                  isMockProvider
                    ? `Mã QR thanh toán mô phỏng cho đơn ${payment.orderCode}`
                    : `Mã VietQR thanh toán đặt cọc ${formatVndCurrency(payment.amountVnd)} cho đơn ${payment.orderCode}`
                }
              />
              <span className="text-[11px] text-muted-foreground">
                Mã đơn:{' '}
                <strong className="font-mono text-foreground">
                  {payment.orderCode}
                </strong>
              </span>
            </div>

            <div className="space-y-4 sm:col-span-7">
              <div className="rounded-xl border bg-muted/30 p-3.5">
                <p className="text-xs text-muted-foreground">
                  Số tiền đặt cọc cần thanh toán
                </p>
                <p className="mt-1 text-2xl font-bold tracking-tight text-primary tabular-nums">
                  {formatVndCurrency(payment.amountVnd)}
                </p>
              </div>

              <ol className="list-decimal space-y-1.5 pl-4 text-xs leading-relaxed text-muted-foreground">
                {isMockProvider ? (
                  <>
                    <li>
                      Đơn thanh toán đang ở chế độ{' '}
                      <strong className="text-foreground">
                        Thanh toán mô phỏng
                      </strong>{' '}
                      (không quét bằng ứng dụng ngân hàng thật).
                    </li>
                    <li>
                      Trạng thái sẽ tự động đồng bộ khi máy chủ ghi nhận giao
                      dịch hoặc khi bạn bấm <strong>Làm mới trạng thái</strong>.
                    </li>
                  </>
                ) : (
                  <>
                    <li>
                      Mở ứng dụng ngân hàng hoặc ví điện tử hỗ trợ{' '}
                      <strong className="text-foreground">VietQR</strong>.
                    </li>
                    <li>
                      Quét mã QR bên trái và kiểm tra đúng số tiền đặt cọc{' '}
                      <strong className="text-foreground tabular-nums">
                        {formatVndCurrency(payment.amountVnd)}
                      </strong>
                      .
                    </li>
                    <li>
                      Giữ nguyên trang này; hệ thống sẽ tự động xác minh trạng
                      thái từ máy chủ sau khi giao dịch hoàn tất.
                    </li>
                  </>
                )}
              </ol>

              {allowedPayosUrl && (
                <div className="pt-1">
                  <Button
                    asChild
                    variant="outline"
                    size="sm"
                    className="gap-1.5"
                  >
                    <a
                      href={allowedPayosUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <span>Mở trang thanh toán payOS</span>
                      <ExternalLink className="size-3.5" aria-hidden="true" />
                    </a>
                  </Button>
                </div>
              )}
            </div>
          </div>
        </Card>
      )}

      {/* Payment Ledger Snapshot Card */}
      <Card className="p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Chi tiết đơn thanh toán #{payment.id}
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={isPaid ? 'default' : 'outline'}>
              {paymentStatusLabels[payment.status]}
            </Badge>
            <Badge variant="secondary">
              {paymentOperationStatusLabels[payment.operationStatus]}
            </Badge>
          </div>
        </div>

        <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted-foreground">Mã đơn thanh toán</dt>
            <dd className="font-mono font-semibold">{payment.orderCode}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">
              Nhà cung cấp thanh toán
            </dt>
            <dd className="font-medium">
              {paymentProviderLabels[payment.provider]}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">
              Tiền đặt cọc yêu cầu
            </dt>
            <dd className="font-semibold text-primary tabular-nums">
              {formatVndCurrency(payment.amountVnd)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">
              Số tiền đã ghi nhận
            </dt>
            <dd className="font-semibold tabular-nums">
              {formatExactVndCurrency(payment.receivedVnd)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Thời điểm tạo đơn</dt>
            <dd className="text-xs font-medium">
              {formatVnInstant(payment.createdAt)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">
              Thời điểm thanh toán
            </dt>
            <dd className="text-xs font-medium">
              {formatVnInstant(payment.paidAt)}
            </dd>
          </div>
        </dl>

        {showDetailLink && (
          <div className="mt-4 border-t pt-3">
            <Button asChild size="sm" variant="outline">
              <Link to={`/payments/${payment.id}`}>
                Xem chi tiết giao dịch #{payment.id}
              </Link>
            </Button>
          </div>
        )}
      </Card>
    </div>
  )
}
