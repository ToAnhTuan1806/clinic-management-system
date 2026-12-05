import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'
import {
  AlertCircle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
} from 'lucide-react'
import { useAuth } from '@/auth/context'
import { EmptyState, LoadingState } from '@/components/page-states'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { isFinanceEnabled } from '@/finance/model'
import { refundGateway } from '@/refunds/gateway'
import {
  financeErrorMessage,
  formatVndCurrency,
  refundReasonLabels,
  refundStatusLabels,
  validBigIntId,
  type RefundPage,
  type RefundStatus,
} from '@/refunds/model'
import { formatVnDateFull, fromUtcIsoToVnParts } from '@/schedule/model'

const selectClass =
  'h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

function formatVnInstant(iso: string): string {
  const parts = fromUtcIsoToVnParts(iso)
  return `${parts.time} · ${formatVnDateFull(parts.date)}`
}

export default function RefundsPage() {
  const { version } = useAuth()
  const { search } = useLocation()
  const initialAppId = new URLSearchParams(search).get('appointmentId') ?? ''
  return <RefundsWorkspace key={version} initialAppId={initialAppId} />
}

function RefundsWorkspace({ initialAppId }: { initialAppId: string }) {
  const { user } = useAuth()
  const role = user?.role ?? 'PATIENT'

  const [statusFilter, setStatusFilter] = useState<RefundStatus | ''>('')
  const [appointmentInput, setAppointmentInput] = useState(
    validBigIntId(initialAppId) ? initialAppId : '',
  )
  const [appliedAppId, setAppliedAppId] = useState(
    validBigIntId(initialAppId) ? initialAppId : '',
  )
  const [filterError, setFilterError] = useState('')
  const [page, setPage] = useState(0)
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{
    key: string
    data?: RefundPage
    error?: string
  } | null>(null)
  const seqRef = useRef(0)

  const queryKey = `${page}|${statusFilter}|${appliedAppId}|${revision}`
  const current = result?.key === queryKey ? result : null
  const loading = isFinanceEnabled && current === null
  const data = current?.data ?? null
  const error = current?.error ?? ''

  useEffect(() => {
    if (!isFinanceEnabled) return
    const controller = new AbortController()
    const seq = ++seqRef.current
    void refundGateway
      .list(
        {
          page,
          size: 20,
          status: statusFilter,
          appointmentId: appliedAppId || undefined,
        },
        controller.signal,
      )
      .then((res) => {
        if (!controller.signal.aborted && seq === seqRef.current) {
          setResult({ key: queryKey, data: res })
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted && seq === seqRef.current) {
          setResult({ key: queryKey, error: financeErrorMessage(err) })
        }
      })
    return () => controller.abort()
  }, [page, statusFilter, appliedAppId, queryKey])

  if (!isFinanceEnabled) {
    return (
      <Card className="space-y-4 p-6">
        <div className="flex items-center gap-2 text-primary">
          <RotateCcw className="size-5" aria-hidden="true" />
          <h1 className="text-xl font-semibold text-foreground">
            Quản lý hoàn tiền chưa được kích hoạt
          </h1>
        </div>
        <p className="text-sm text-muted-foreground">
          Tính năng theo dõi và xử lý hoàn tiền hiện đang tắt trên môi trường
          này.
        </p>
        <Button asChild variant="outline">
          <Link to="/appointments">Quay lại lịch hẹn</Link>
        </Button>
      </Card>
    )
  }

  const handleApply = (event: React.FormEvent) => {
    event.preventDefault()
    const trimmed = appointmentInput.trim()
    if (trimmed && !validBigIntId(trimmed)) {
      setFilterError('Mã lịch hẹn phải là số nguyên dương hợp lệ.')
      return
    }
    setFilterError('')
    setPage(0)
    setAppliedAppId(trimmed)
  }

  const isMock = refundGateway.mode === 'mock'
  const items = data?.items ?? []

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {role === 'PATIENT'
                ? 'Lịch sử hoàn tiền của tôi'
                : role === 'RECEPTIONIST'
                  ? 'Tra cứu hoàn tiền (Chỉ xem)'
                  : 'Quản trị duyệt & hoàn tất hoàn tiền'}
            </span>
            {isMock && (
              <Badge variant="outline" className="text-[11px]">
                DEMO · FINANCE MOCK
              </Badge>
            )}
          </div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Hoàn tiền
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Theo dõi trạng thái hoàn tiền theo chính sách S4-V1. Trạng thái Đã
            duyệt không đồng nghĩa đã hoàn tiền cho đến khi xác nhận chuyển tiền
            thực tế.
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
          Làm mới
        </Button>
      </div>

      <Card className="p-4">
        <form
          onSubmit={handleApply}
          className="grid grid-cols-1 gap-3 sm:grid-cols-12"
        >
          <div className="space-y-1.5 sm:col-span-4">
            <Label htmlFor="refund-status-filter">Trạng thái hoàn tiền</Label>
            <select
              id="refund-status-filter"
              className={selectClass}
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as RefundStatus | '')
                setPage(0)
              }}
            >
              <option value="">Tất cả trạng thái</option>
              <option value="REQUESTED">{refundStatusLabels.REQUESTED}</option>
              <option value="APPROVED">{refundStatusLabels.APPROVED}</option>
              <option value="COMPLETED">{refundStatusLabels.COMPLETED}</option>
              <option value="REVIEW">{refundStatusLabels.REVIEW}</option>
            </select>
          </div>
          <div className="space-y-1.5 sm:col-span-5">
            <Label htmlFor="refund-appointment-filter">
              Lọc theo mã lịch hẹn
            </Label>
            <Input
              id="refund-appointment-filter"
              inputMode="numeric"
              value={appointmentInput}
              onChange={(e) => {
                setAppointmentInput(e.target.value)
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
            {(statusFilter || appliedAppId) && (
              <Button
                type="button"
                variant="outline"
                className="h-9"
                onClick={() => {
                  setStatusFilter('')
                  setAppointmentInput('')
                  setAppliedAppId('')
                  setFilterError('')
                  setPage(0)
                }}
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
          title="Chưa có yêu cầu hoàn tiền nào"
          description="Không tìm thấy yêu cầu hoàn tiền nào khớp với bộ lọc hiện tại."
        />
      ) : !error ? (
        <div className="space-y-4">
          <ul aria-label="Danh sách yêu cầu hoàn tiền" className="space-y-3">
            {items.map((item) => (
              <li key={item.id}>
                <Card className="p-4 transition hover:border-primary/40">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-semibold">
                          Hoàn tiền #{item.id}
                        </span>
                        <Badge
                          variant={
                            item.status === 'COMPLETED'
                              ? 'default'
                              : item.status === 'REVIEW'
                                ? 'destructive'
                                : 'outline'
                          }
                        >
                          {refundStatusLabels[item.status]}
                        </Badge>
                        {item.policyVersion && (
                          <Badge variant="secondary" className="text-[11px]">
                            {item.policyVersion}
                          </Badge>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        <span>
                          Lý do:{' '}
                          <strong className="text-foreground">
                            {refundReasonLabels[item.reason]}
                          </strong>
                        </span>
                        <span>Biên nhận #{item.receiptId}</span>
                        {item.appointmentId && (
                          <span>Lịch hẹn #{item.appointmentId}</span>
                        )}
                        <span>
                          Yêu cầu lúc: {formatVnInstant(item.requestedAt)}
                        </span>
                      </div>
                      {item.reviewReason && (
                        <p className="flex items-center gap-1 text-xs text-destructive">
                          <ShieldAlert
                            className="size-3.5"
                            aria-hidden="true"
                          />
                          Cần đối soát: {item.reviewReason}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-4 border-t pt-3 sm:border-t-0 sm:pt-0">
                      <div className="text-right">
                        <p className="text-[11px] text-muted-foreground">
                          Số tiền hoàn
                        </p>
                        <p className="text-base font-bold text-primary tabular-nums">
                          {formatVndCurrency(item.amountVnd)}
                        </p>
                      </div>
                      <Button
                        asChild
                        size="sm"
                        variant="outline"
                        className="gap-1.5"
                      >
                        <Link to={`/refunds/${item.id}`}>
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

          {data && data.totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-xs text-muted-foreground">
              <span>
                Trang {data.page + 1} / {data.totalPages} (Tổng{' '}
                {data.totalElements} yêu cầu)
              </span>
              <div className="flex gap-2">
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
    </div>
  )
}
