import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import {
  AlertCircle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  FileText,
  Plus,
  RefreshCw,
  Search,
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
  validBigIntId,
  type BillPage,
  type BillSettlementStatus,
  type BillStatus,
} from '@/billing/model'
import { EmptyState, LoadingState } from '@/components/page-states'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  canManageBillsAndReceipts,
  generateFinanceRequestKey,
  isFinanceEnabled,
} from '@/finance/model'
import { formatVnDateFull, fromUtcIsoToVnParts } from '@/schedule/model'

const selectClass =
  'h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

function formatVnInstant(iso: string): string {
  const parts = fromUtcIsoToVnParts(iso)
  return `${parts.time} · ${formatVnDateFull(parts.date)}`
}

export default function BillsPage() {
  const { version } = useAuth()
  const { search } = useLocation()
  const initialAppId = new URLSearchParams(search).get('appointmentId') ?? ''
  return <BillsWorkspace key={version} initialAppId={initialAppId} />
}

function BillsWorkspace({ initialAppId }: { initialAppId: string }) {
  const { user } = useAuth()
  const navigate = useNavigate()
  const canManage = canManageBillsAndReceipts(user)

  const [statusFilter, setStatusFilter] = useState<BillStatus | ''>('')
  const [settlementFilter, setSettlementFilter] = useState<
    BillSettlementStatus | ''
  >('')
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
    data?: BillPage
    error?: string
  } | null>(null)

  const [createAppId, setCreateAppId] = useState(
    validBigIntId(initialAppId) ? initialAppId : '',
  )
  const [createError, setCreateError] = useState('')
  const createKeyRef = useRef<{ appId: string; key: string }>({
    appId: '',
    key: generateFinanceRequestKey(),
  })
  const { pending: creating, run: runCreate } = useSubmission()
  const seqRef = useRef(0)

  const queryKey = `${page}|${statusFilter}|${settlementFilter}|${appliedAppId}|${revision}`
  const current = result?.key === queryKey ? result : null
  const loading = isFinanceEnabled && current === null
  const data = current?.data ?? null
  const error = current?.error ?? ''

  useEffect(() => {
    if (!isFinanceEnabled) return
    const controller = new AbortController()
    const seq = ++seqRef.current
    void billingGateway
      .list(
        {
          page,
          size: 20,
          status: statusFilter,
          settlementStatus: settlementFilter,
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
  }, [page, statusFilter, settlementFilter, appliedAppId, queryKey])

  if (!isFinanceEnabled) {
    return (
      <Card className="space-y-4 p-6">
        <div className="flex items-center gap-2 text-primary">
          <FileText className="size-5" aria-hidden="true" />
          <h1 className="text-xl font-semibold text-foreground">
            Hóa đơn nội bộ chưa được kích hoạt
          </h1>
        </div>
        <p className="text-sm text-muted-foreground">
          Chức năng hóa đơn nội bộ và phiếu thu hiện đang tắt trên môi trường
          này.
        </p>
        <Button asChild variant="outline">
          <Link to="/appointments">Quay lại lịch hẹn</Link>
        </Button>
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
    setAppliedAppId(trimmed)
  }

  const handleCreateBill = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!canManage) return
    const trimmed = createAppId.trim()
    if (!validBigIntId(trimmed)) {
      setCreateError('Vui lòng nhập mã lịch hẹn hợp lệ để lập hóa đơn nội bộ.')
      return
    }
    setCreateError('')
    if (createKeyRef.current.appId !== trimmed) {
      createKeyRef.current = {
        appId: trimmed,
        key: generateFinanceRequestKey(),
      }
    }
    await runCreate(async (signal) => {
      try {
        const res = await billingGateway.createForAppointment(
          trimmed,
          createKeyRef.current.key,
          signal,
        )
        void navigate(`/bills/${res.bill.id}`)
      } catch (err) {
        setCreateError(financeErrorMessage(err))
      }
    })
  }

  const isMock = billingGateway.mode === 'mock'
  const items = data?.items ?? []

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Chứng từ nội bộ phòng khám (không phải hóa đơn thuế điện tử)
            </span>
            {isMock && (
              <Badge variant="outline" className="text-[11px]">
                DEMO · FINANCE MOCK
              </Badge>
            )}
          </div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Hóa đơn nội bộ
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {canManage
              ? 'Lập, phát hành hóa đơn nội bộ và ghi nhận phiếu thu phần còn lại tại phòng khám.'
              : 'Xem hóa đơn nội bộ và lịch sử thanh toán đặt cọc / phần còn lại của bạn.'}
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

      {/* Staff Bill Creation bar (ADMIN / RECEPTIONIST only; Backend calculates authoritative charge) */}
      {canManage && (
        <Card className="p-4">
          <form
            onSubmit={(e) => void handleCreateBill(e)}
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
          >
            <div className="flex-1 space-y-1.5">
              <Label htmlFor="create-bill-appointment-id">
                Lập hóa đơn nội bộ từ mã lịch hẹn đủ điều kiện (máy chủ tự tính
                phí theo snapshot)
              </Label>
              <Input
                id="create-bill-appointment-id"
                inputMode="numeric"
                value={createAppId}
                onChange={(e) => {
                  setCreateAppId(e.target.value)
                  setCreateError('')
                }}
                placeholder="Nhập mã lịch hẹn (VD: 1009)"
              />
            </div>
            <Button
              type="submit"
              disabled={creating}
              className="h-9 gap-1.5 shrink-0"
            >
              <Plus className="size-4" aria-hidden="true" />
              {creating ? 'Đang lập hóa đơn...' : 'Lập hóa đơn nội bộ'}
            </Button>
          </form>
          {createError && (
            <Alert variant="destructive" role="alert" className="mt-3">
              <AlertCircle className="size-4" aria-hidden="true" />
              <AlertDescription className="text-xs">
                {createError}
              </AlertDescription>
            </Alert>
          )}
        </Card>
      )}

      {/* Filters */}
      <Card className="p-4">
        <form
          onSubmit={handleApplyFilter}
          className="grid grid-cols-1 gap-3 sm:grid-cols-12"
        >
          <div className="space-y-1.5 sm:col-span-3">
            <Label htmlFor="bill-status-filter">Trạng thái phát hành</Label>
            <select
              id="bill-status-filter"
              className={selectClass}
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as BillStatus | '')
                setPage(0)
              }}
            >
              <option value="">Tất cả</option>
              <option value="DRAFT">{billStatusLabels.DRAFT}</option>
              <option value="ISSUED">{billStatusLabels.ISSUED}</option>
            </select>
          </div>
          <div className="space-y-1.5 sm:col-span-3">
            <Label htmlFor="bill-settlement-filter">
              Tình trạng thanh toán
            </Label>
            <select
              id="bill-settlement-filter"
              className={selectClass}
              value={settlementFilter}
              onChange={(e) => {
                setSettlementFilter(e.target.value as BillSettlementStatus | '')
                setPage(0)
              }}
            >
              <option value="">Tất cả</option>
              <option value="UNPAID">{billSettlementLabels.UNPAID}</option>
              <option value="PARTIALLY_PAID">
                {billSettlementLabels.PARTIALLY_PAID}
              </option>
              <option value="PAID">{billSettlementLabels.PAID}</option>
            </select>
          </div>
          <div className="space-y-1.5 sm:col-span-3">
            <Label htmlFor="bill-appointment-filter">Mã lịch hẹn</Label>
            <Input
              id="bill-appointment-filter"
              inputMode="numeric"
              value={appointmentInput}
              onChange={(e) => {
                setAppointmentInput(e.target.value)
                setFilterError('')
              }}
              placeholder="VD: 1002"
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
            {(statusFilter || settlementFilter || appliedAppId) && (
              <Button
                type="button"
                variant="outline"
                className="h-9"
                onClick={() => {
                  setStatusFilter('')
                  setSettlementFilter('')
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
          title="Chưa có hóa đơn nội bộ nào"
          description="Không tìm thấy hóa đơn nội bộ nào khớp với bộ lọc hiện tại."
        />
      ) : !error ? (
        <div className="space-y-4">
          <ul aria-label="Danh sách hóa đơn nội bộ" className="space-y-3">
            {items.map((bill) => (
              <li key={bill.id}>
                <Card className="p-4 transition hover:border-primary/40">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-semibold">
                          {bill.billCode}
                        </span>
                        <Badge
                          variant={
                            bill.status === 'ISSUED' ? 'default' : 'secondary'
                          }
                        >
                          {billStatusLabels[bill.status]}
                        </Badge>
                        <Badge variant="outline">
                          {billSettlementLabels[bill.settlementStatus]}
                        </Badge>
                        <Badge variant="secondary" className="text-[11px]">
                          {billChargeTypeLabels[bill.chargeType]}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        <span className="font-medium text-foreground">
                          {bill.serviceName}
                        </span>
                        <span>Lịch hẹn #{bill.appointmentId}</span>
                        <span>Tạo lúc: {formatVnInstant(bill.createdAt)}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-4 border-t pt-3 sm:border-t-0 sm:pt-0">
                      <div className="flex gap-4 text-right">
                        <div>
                          <p className="text-[11px] text-muted-foreground">
                            Tổng phí
                          </p>
                          <p className="text-sm font-semibold tabular-nums">
                            {formatVndCurrency(bill.amountVnd)}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] text-muted-foreground">
                            Còn phải thu
                          </p>
                          <p className="text-sm font-bold text-primary tabular-nums">
                            {formatVndCurrency(bill.outstandingVnd)}
                          </p>
                        </div>
                      </div>
                      <Button
                        asChild
                        size="sm"
                        variant="outline"
                        className="gap-1.5"
                      >
                        <Link to={`/bills/${bill.id}`}>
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
                {data.totalElements} hóa đơn)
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
