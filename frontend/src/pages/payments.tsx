import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import {
  AlertCircle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  RefreshCw,
  Search,
  ShieldAlert,
} from 'lucide-react'
import { useAuth } from '@/auth/context'
import { appointmentStatusLabels } from '@/booking/model'
import { EmptyState, LoadingState } from '@/components/page-states'
import { AdminReconciliationQueue } from '@/components/payment/admin-reconciliation-queue'
import { isFinanceEnabled } from '@/finance/model'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { isPaymentEnabled, paymentGateway } from '@/payment/gateway'
import {
  formatExactVndCurrency,
  formatVndCurrency,
  paymentErrorMessage,
  paymentProviderLabels,
  paymentReviewReasonLabels,
  paymentStatusLabels,
  validBigIntId,
  type PaymentPage,
  type PaymentStatus,
} from '@/payment/model'
import { formatVnDateFull, fromUtcIsoToVnParts } from '@/schedule/model'

const PAGE_SIZE = 20

const selectClass =
  'h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

function formatCreatedAt(iso: string): string {
  const parts = fromUtcIsoToVnParts(iso)
  return `${parts.time} · ${formatVnDateFull(parts.date)}`
}

export default function PaymentsPage() {
  const { version } = useAuth()
  return <PaymentsWorkspace key={version} />
}

function PaymentsWorkspace() {
  const { user } = useAuth()
  const role = user?.role ?? 'PATIENT'

  const [statusFilter, setStatusFilter] = useState<PaymentStatus | ''>('')
  const [appointmentInput, setAppointmentInput] = useState('')
  const [appliedAppointmentId, setAppliedAppointmentId] = useState('')
  const [filterError, setFilterError] = useState('')
  const [page, setPage] = useState(0)
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{
    key: string
    data?: PaymentPage
    error?: string
  } | null>(null)

  const seqRef = useRef(0)
  const queryKey = `${page}|${statusFilter}|${appliedAppointmentId}|${revision}`
  const currentResult = result?.key === queryKey ? result : null
  const loading = isPaymentEnabled && currentResult === null
  const data = currentResult?.data ?? null
  const error = currentResult?.error ?? ''

  useEffect(() => {
    if (!isPaymentEnabled) return
    const controller = new AbortController()
    const seq = ++seqRef.current
    void paymentGateway
      .list(
        {
          page,
          size: PAGE_SIZE,
          status: statusFilter,
          appointmentId: appliedAppointmentId || undefined,
        },
        controller.signal,
      )
      .then((pageData) => {
        if (controller.signal.aborted || seq !== seqRef.current) return
        setResult({ key: queryKey, data: pageData })
      })
      .catch((err) => {
        if (controller.signal.aborted || seq !== seqRef.current) return
        setResult({ key: queryKey, error: paymentErrorMessage(err) })
      })
    return () => controller.abort()
  }, [page, statusFilter, appliedAppointmentId, revision, queryKey])

  if (!isPaymentEnabled) {
    return (
      <Card className="space-y-4 p-6">
        <div className="flex items-center gap-2 text-primary">
          <CreditCard className="size-5" aria-hidden="true" />
          <h1 className="text-xl font-semibold text-foreground">
            Quản lý thanh toán chưa được kích hoạt
          </h1>
        </div>
        <p className="text-sm text-muted-foreground">
          Tính năng theo dõi giao dịch đặt cọc trực tuyến hiện đang tắt trên môi
          trường này.
        </p>
        <div>
          <Button asChild variant="outline">
            <Link to="/appointments">Xem danh sách lịch hẹn</Link>
          </Button>
        </div>
      </Card>
    )
  }

  const handleApplyFilter = (event: React.FormEvent) => {
    event.preventDefault()
    const trimmed = appointmentInput.trim()
    if (trimmed && !validBigIntId(trimmed)) {
      setFilterError('Mã lịch hẹn phải là số nguyên dương hợp lệ.')
      return
    }
    setFilterError('')
    setPage(0)
    setAppliedAppointmentId(trimmed)
  }

  const handleResetFilters = () => {
    setStatusFilter('')
    setAppointmentInput('')
    setAppliedAppointmentId('')
    setFilterError('')
    setPage(0)
  }

  const isMock = paymentGateway.mode === 'mock'
  const items = data?.items ?? []

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {role === 'PATIENT'
                ? 'Lịch sử đặt cọc của tôi'
                : role === 'RECEPTIONIST'
                  ? 'Tra cứu giao dịch (Chỉ xem)'
                  : 'Quản trị giao dịch & đối soát'}
            </span>
            {isMock && (
              <Badge variant="outline" className="text-[11px]">
                DEMO · PAYMENT MOCK
              </Badge>
            )}
          </div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Thanh toán
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {role === 'PATIENT'
              ? 'Theo dõi các đơn đặt cọc lịch khám, trạng thái xác minh và mã thanh toán.'
              : role === 'RECEPTIONIST'
                ? 'Tra cứu trạng thái đặt cọc và cảnh báo đối soát cho lịch khám.'
                : 'Theo dõi toàn bộ giao dịch đặt cọc và gửi yêu cầu đối soát lên máy chủ khi cần.'}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={() => setRevision((v) => v + 1)}
          className="gap-1.5"
        >
          <RefreshCw
            className={`size-3.5 ${loading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          Làm mới
        </Button>
      </div>

      {/* Filters */}
      <Card className="p-4">
        <form
          onSubmit={handleApplyFilter}
          className="grid grid-cols-1 gap-3 sm:grid-cols-12"
        >
          <div className="space-y-1.5 sm:col-span-4">
            <Label htmlFor="payment-status-filter">Trạng thái thanh toán</Label>
            <select
              id="payment-status-filter"
              className={selectClass}
              value={statusFilter}
              onChange={(event) => {
                setStatusFilter(event.target.value as PaymentStatus | '')
                setPage(0)
              }}
            >
              <option value="">Tất cả trạng thái</option>
              <option value="PENDING">Chờ thanh toán</option>
              <option value="PAID">Đã thanh toán cọc</option>
            </select>
          </div>

          <div className="space-y-1.5 sm:col-span-5">
            <Label htmlFor="payment-appointment-filter">
              Lọc theo mã lịch hẹn
            </Label>
            <Input
              id="payment-appointment-filter"
              inputMode="numeric"
              value={appointmentInput}
              onChange={(event) => {
                setAppointmentInput(event.target.value)
                setFilterError('')
              }}
              placeholder="VD: 1001"
              aria-invalid={Boolean(filterError)}
            />
            {filterError && (
              <p className="text-xs text-destructive">{filterError}</p>
            )}
          </div>

          <div className="flex items-end gap-2 sm:col-span-3">
            <Button type="submit" className="h-9 flex-1 gap-1.5">
              <Search className="size-4" aria-hidden="true" />
              Lọc
            </Button>
            {(statusFilter || appliedAppointmentId) && (
              <Button
                type="button"
                variant="outline"
                className="h-9"
                onClick={handleResetFilters}
              >
                Xóa lọc
              </Button>
            )}
          </div>
        </form>
      </Card>

      {error && (
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{error}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setRevision((v) => v + 1)}
            >
              Thử lại
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {loading ? (
        <LoadingState demo={isMock} />
      ) : !error && items.length === 0 ? (
        <EmptyState
          title="Chưa có giao dịch thanh toán nào"
          description="Không tìm thấy đơn thanh toán đặt cọc nào phù hợp với bộ lọc hiện tại."
        />
      ) : !error ? (
        <div className="space-y-4">
          <ul className="space-y-3" aria-label="Danh sách giao dịch thanh toán">
            {items.map((item) => (
              <li key={item.id}>
                <Card className="p-4 transition hover:border-primary/40">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-semibold">
                          Đơn #{item.orderCode}
                        </span>
                        <Badge
                          variant={
                            item.status === 'PAID' ? 'default' : 'outline'
                          }
                        >
                          {paymentStatusLabels[item.status]}
                        </Badge>
                        <Badge variant="secondary" className="text-[11px]">
                          {appointmentStatusLabels[item.appointmentStatus] ||
                            item.appointmentStatus}
                        </Badge>
                        {item.reviewReason && (
                          <Badge
                            variant="destructive"
                            className="gap-1 text-[11px]"
                          >
                            <ShieldAlert
                              className="size-3"
                              aria-hidden="true"
                            />
                            Cần đối soát
                          </Badge>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        <span>
                          Lịch hẹn:{' '}
                          <strong className="font-mono text-foreground">
                            #{item.appointmentId}
                          </strong>
                        </span>
                        <span>
                          Cổng:{' '}
                          <strong className="text-foreground">
                            {paymentProviderLabels[item.provider]}
                          </strong>
                        </span>
                        <span>Tạo lúc: {formatCreatedAt(item.createdAt)}</span>
                      </div>

                      {item.reviewReason && (
                        <p className="text-xs text-destructive">
                          {paymentReviewReasonLabels[item.reviewReason]}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-4 border-t pt-3 sm:border-t-0 sm:pt-0">
                      <div className="flex gap-5 text-right">
                        <div>
                          <p className="text-[11px] text-muted-foreground">
                            Cọc yêu cầu
                          </p>
                          <p className="text-sm font-semibold text-primary tabular-nums">
                            {formatVndCurrency(item.amountVnd)}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] text-muted-foreground">
                            Đã nhận
                          </p>
                          <p className="text-sm font-semibold tabular-nums">
                            {formatExactVndCurrency(item.receivedVnd)}
                          </p>
                        </div>
                      </div>

                      <Button
                        asChild
                        size="sm"
                        variant="outline"
                        className="gap-1.5"
                      >
                        <Link to={`/payments/${item.id}`}>
                          <span>Chi tiết</span>
                          <ArrowRight className="size-3.5" aria-hidden="true" />
                        </Link>
                      </Button>
                    </div>
                  </div>
                </Card>
              </li>
            ))}
          </ul>

          {/* Pagination */}
          {data && data.totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-xs text-muted-foreground">
              <span>
                Trang {data.page + 1} / {data.totalPages} (Tổng{' '}
                {data.totalElements} giao dịch)
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={data.page <= 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  className="gap-1"
                >
                  <ChevronLeft className="size-3.5" aria-hidden="true" />
                  Trang trước
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={data.page + 1 >= data.totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  className="gap-1"
                >
                  Trang sau
                  <ChevronRight className="size-3.5" aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : null}

      {role === 'ADMIN' && isFinanceEnabled && <AdminReconciliationQueue />}
    </div>
  )
}
